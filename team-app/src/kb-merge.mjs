import {createHash, randomBytes} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {Store, terms} from './store.mjs';
import {Auth} from './auth.mjs';
import {TagService, UNIFIED_PROJECT_ID, normalizeCustomTagId, normalizeTopicTags, scopeTagId} from './tags.mjs';

const fail = (message, status = 400) => Object.assign(new Error(message), {status});
const digest = value => createHash('sha256').update(value).digest('hex');

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

function checkIntegrity(db, label) {
  const row = db.prepare('PRAGMA integrity_check').get();
  const status = row?.integrity_check ?? Object.values(row ?? {})[0];
  if (status !== 'ok') throw fail(`${label} 完整性校验失败：${status}`, 500);
}

function firstTitleLine(text) {
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('<!--')) continue;
    return line.replace(/^#+\s*/, '').trim();
  }
  return '';
}

export function extractKbKey(text) {
  const match = /<!--\s*(?:kb-key|sync-doc-key):\s*([^\s>]+)\s*-->/.exec(String(text || ''));
  return match ? match[1].trim() : null;
}

/**
 * Extract free-form business topic tags from record title, kb-key, category header, and source scope name.
 * Topic tags are strictly for business classification and retrieval filtering; they never affect access control.
 */
export function extractBusinessTopicTags(text, sourceScopeName = '') {
  const raw = String(text || '');
  const title = firstTitleLine(raw);
  const kbKey = extractKbKey(raw) || '';
  const combined = `${title}\n${kbKey}\n${sourceScopeName}`;
  const tags = [];

  const rules = [
    [/经营日报|日报对比|daily_/i, '经营日报'],
    [/运营月报|monthly_/i, '运营月报'],
    [/周报对比|weekly_/i, '经营周报'],
    [/红线客诉|差评预警|:alert:/i, '客诉预警'],
    [/口碑.*周报|口碑周度诊断|weekly-diag|cross-weekly/i, '口碑周报'],
    [/畅销菜品|菜品.*销售|菜品.*对比|dish_sales/i, '菜品分析'],
    [/退菜|赠菜|退赠菜|sensitive/i, '退赠审计'],
    [/备料预测|备菜预测|prep_forecast|prep_quota/i, '备料预测'],
    [/盘点明细|盘点.*台账|stocktake/i, '盘点库存'],
    [/成本卡|配方.*手册|配方.*核对|recipe|cost_cards/i, '配方成本'],
    [/标准\s*SOP|制度与规范|操作规范|管理规范|_sop_/i, '制度SOP'],
    [/绩效考核|kpi_review/i, '绩效考核'],
    [/供应商|送货单|supplier/i, '供应商'],
    [/CRM|会员复购|优惠券|支付构成|crm_coupon/i, 'CRM与支付'],
    [/桌台翻台|KDS|慢菜|沽清|table_kds|peak_kds/i, 'KDS与客流'],
    [/全景总目录|master_index/i, '总目录'],
    [/采购|收货|入库|procurement/i, '采购收货'],
    [/治理巡检|curation_report/i, '知识治理'],
    [/全年.*总览|全周期经营总览|annual_|full_overview/i, '经营总览'],
  ];

  for (const [pattern, label] of rules) {
    if (pattern.test(combined)) tags.push(label);
  }

  const catMatch = /\*\*所属分类\*\*：`?\d{2}-([^`｜|\n]+)`?/.exec(raw);
  if (catMatch && catMatch[1]?.trim()) {
    tags.push(catMatch[1].trim().slice(0, 32));
  }

  return normalizeTopicTags(tags.slice(0, 12));
}

function defaultScopeRule(scopeRow, targetOrgScopes, targetStores) {
  const name = String(scopeRow.name || '').trim();
  const level = scopeRow.level || null;

  // 1) Executive / confidential scopes -> custom sensitive tag 'hq-exec'
  if (level === 'executive' || /高管|机密|绝密|负责人/.test(name)) {
    return {
      accessTag: {id: 'hq-exec', name: '高管机密', kind: 'custom', sensitive: true},
      extraTopics: ['高管机密'],
    };
  }

  // 2) Store-level scopes -> try matching active target org_scope by store name + level, else custom store tag
  if (scopeRow.store_name || level === 'management' || /店长|门店员工|员工库/.test(name)) {
    const inferredLevel = level === 'management' || /店长|管理/.test(name) ? 'management' : 'staff';
    const rawStoreName = scopeRow.store_name || name.split(/[·\-—]/)[0].trim();
    const cleanStore = rawStoreName.replace(/店$/, '').trim();
    const matchedTargetScope = targetOrgScopes.find(s => {
      if (!s.active || s.level !== inferredLevel || !s.store_id) return false;
      const storeName = targetStores.get(s.store_id) || '';
      const cleanTarget = storeName.replace(/店$/, '').trim();
      return cleanTarget && (cleanTarget === cleanStore || storeName === rawStoreName);
    });
    if (matchedTargetScope) {
      return {
        accessTag: {id: scopeTagId(matchedTargetScope.scope_id), name: matchedTargetScope.name, kind: 'scope', sensitive: false},
        extraTopics: [rawStoreName].filter(Boolean),
      };
    }
    const slug = digest(`${rawStoreName}:${inferredLevel}`).slice(0, 8);
    const labelSuffix = inferredLevel === 'management' ? '店长管理' : '门店员工';
    return {
      accessTag: {
        id: `store-${slug}-${inferredLevel === 'management' ? 'mgmt' : 'staff'}`,
        name: rawStoreName ? `${rawStoreName} · ${labelSuffix}` : name,
        kind: 'custom',
        sensitive: false,
      },
      extraTopics: [rawStoreName].filter(Boolean),
    };
  }

  // 3) HQ / brand public SOP scopes
  if (/公共|制度|SOP/i.test(name)) {
    return {
      accessTag: {id: 'brand-public', name: '品牌公共与SOP', kind: 'custom', sensitive: false},
      extraTopics: ['公共制度'],
    };
  }

  // 4) Generic fallback custom tag per source scope
  const slug = digest(scopeRow.id || name).slice(0, 8);
  return {
    accessTag: {
      id: `merged-${slug}`,
      name: name || `迁入标签-${slug}`,
      kind: 'custom',
      sensitive: false,
    },
    extraTopics: [],
  };
}

function loadSourceMetadata(srcDb) {
  const hasOrg = hasTable(srcDb, 'org_scopes') && hasTable(srcDb, 'org_stores');
  const projects = hasOrg
    ? srcDb.prepare(`
        SELECT p.id, p.name, s.level, s.brand_id, s.store_id, st.name AS store_name, b.name AS brand_name
        FROM projects p
        LEFT JOIN org_scopes s ON s.scope_id = p.id
        LEFT JOIN org_stores st ON st.id = s.store_id
        LEFT JOIN org_brands b ON b.id = s.brand_id
      `).all()
    : srcDb.prepare('SELECT id, name, NULL AS level, NULL AS brand_id, NULL AS store_id, NULL AS store_name, NULL AS brand_name FROM projects').all();

  const hasAccounts = hasTable(srcDb, 'accounts');
  const users = hasAccounts
    ? srcDb.prepare(`
        SELECT u.id, u.name, a.email
        FROM users u LEFT JOIN accounts a ON a.user_id = u.id
      `).all()
    : srcDb.prepare('SELECT id, name, NULL AS email FROM users').all();

  const hasLifecycle = hasTable(srcDb, 'record_lifecycle');
  const records = hasLifecycle
    ? srcDb.prepare(`
        SELECT r.id, r.project_id, r.author_id, r.text, r.occurred_at, r.recorded_at, r.idempotency,
          COALESCE(l.version, 1) AS version
        FROM records r
        LEFT JOIN record_lifecycle l ON l.record_id = r.id
        WHERE COALESCE(l.deleted, 0) = 0
        ORDER BY r.recorded_at, r.id
      `).all()
    : srcDb.prepare(`
        SELECT id, project_id, author_id, text, occurred_at, recorded_at, idempotency, 1 AS version
        FROM records
        ORDER BY recorded_at, id
      `).all();

  return {
    projectsById: new Map(projects.map(p => [p.id, p])),
    usersById: new Map(users.map(u => [u.id, u])),
    records,
  };
}

/**
 * Merge active records from a secondary knowledge base SQLite (e.g. legacy 5281 store KB)
 * into the unified target knowledge base with dual-layer tags (access_tags + topic_tags).
 *
 * Safe defaults:
 * - dryRun defaults to true; explicit dryRun: false required to mutate target DB.
 * - Opens source read-only; never mutates source DB.
 * - Verifies PRAGMA integrity_check before and after.
 * - Idempotent across repeated runs via deterministic merge idempotency key and record ID check.
 */
export function mergeStoreKb({
  targetDbPath,
  sourceDbPath,
  tenantId = null,
  mapping = null,
  tagExistingScopes = [],
  dryRun = true,
} = {}) {
  if (!targetDbPath || !existsSync(targetDbPath)) throw fail(`目标主库不存在：${targetDbPath}`);
  if (!sourceDbPath || !existsSync(sourceDbPath)) throw fail(`源门店库不存在：${sourceDbPath}`);

  const srcDb = new DatabaseSync(sourceDbPath, {readOnly: true});
  const store = new Store(targetDbPath);
  try {
    checkIntegrity(srcDb, '源数据库');
    checkIntegrity(store.db, '目标数据库');

    const defaultProject = store.defaultProject(process.env.TEAM_DEFAULT_PROJECT_ID);
    const auth = new Auth(store, defaultProject);
    const tags = new TagService(store, auth);
    store.tags = tags;

    // Resolve target tenant
    const activeTenants = store.db.prepare('SELECT id, name FROM org_tenants WHERE active=1 ORDER BY id').all();
    let resolvedTenantId = tenantId;
    if (!resolvedTenantId) {
      if (activeTenants.length === 1) resolvedTenantId = activeTenants[0].id;
      else if (activeTenants.length > 1) throw fail('目标库存在多个启用公司，请通过 --tenant-id 显式指定目标公司');
    } else if (!store.db.prepare('SELECT 1 FROM org_tenants WHERE id=? AND active=1').get(resolvedTenantId)) {
      throw fail(`目标公司不存在或已停用：${resolvedTenantId}`);
    }

    const targetOrgScopes = resolvedTenantId
      ? store.db.prepare(`
          SELECT s.scope_id, p.name, s.tenant_id, s.brand_id, s.store_id, s.level, s.active
          FROM org_scopes s JOIN projects p ON p.id = s.scope_id
          WHERE s.tenant_id=?
        `).all(resolvedTenantId)
      : [];
    const targetStores = new Map(
      (resolvedTenantId
        ? store.db.prepare('SELECT id, name FROM org_stores WHERE tenant_id=? AND active=1').all(resolvedTenantId)
        : []).map(r => [r.id, r.name])
    );

    const {projectsById, usersById, records} = loadSourceMetadata(srcDb);
    const explicitRules = mapping?.scopes && typeof mapping.scopes === 'object' ? mapping.scopes : {};

    // Prepare target author lookup
    const targetUsersById = new Set(store.db.prepare('SELECT id FROM users').all().map(r => r.id));
    const targetUsersByEmail = new Map(
      (hasTable(store.db, 'accounts')
        ? store.db.prepare('SELECT user_id, LOWER(email) AS email FROM accounts').all()
        : []).map(r => [r.email, r.user_id])
    );

    const existingRecordIds = new Set(store.db.prepare('SELECT id FROM records').all().map(r => r.id));
    const existingMergeKeys = new Map(
      store.db.prepare("SELECT idempotency, id FROM records WHERE idempotency LIKE 'merge:%'").all()
        .map(r => [r.idempotency, r.id])
    );

    const tagsToEnsure = new Map();
    const plannedRecords = [];
    const byAccessTag = new Map();
    const byTopicTag = new Map();
    const bump = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);

    for (const rec of records) {
      const scopeRow = projectsById.get(rec.project_id) ?? {id: rec.project_id, name: rec.project_id};
      const customRule = explicitRules[rec.project_id] ?? explicitRules[scopeRow.name] ?? null;
      let accessSpecs;
      let extraTopics = [];

      if (customRule) {
        const list = Array.isArray(customRule.access_tags) ? customRule.access_tags : [customRule.access_tag];
        accessSpecs = list.filter(Boolean).map(spec => {
          if (typeof spec === 'string') {
            const existing = store.db.prepare('SELECT id, name, kind, sensitive FROM kb_access_tags WHERE id=?').get(spec);
            return existing
              ? {id: existing.id, name: existing.name, kind: existing.kind, sensitive: Boolean(existing.sensitive)}
              : {id: normalizeCustomTagId(spec), name: spec, kind: 'custom', sensitive: false};
          }
          return {
            id: spec.kind === 'scope' ? spec.id : normalizeCustomTagId(spec.id, spec.name),
            name: spec.name || spec.id,
            kind: spec.kind || 'custom',
            sensitive: Boolean(spec.sensitive),
          };
        });
        extraTopics = Array.isArray(customRule.topic_tags) ? customRule.topic_tags : [];
      } else {
        const inferred = defaultScopeRule(scopeRow, targetOrgScopes, targetStores);
        accessSpecs = [inferred.accessTag];
        extraTopics = inferred.extraTopics;
      }

      for (const spec of accessSpecs) {
        if (!tagsToEnsure.has(spec.id)) tagsToEnsure.set(spec.id, spec);
        bump(byAccessTag, `${spec.id} (${spec.name})`);
      }

      const topicTags = normalizeTopicTags([
        ...extraTopics,
        ...extractBusinessTopicTags(rec.text, scopeRow.name),
      ]);
      for (const t of topicTags) bump(byTopicTag, t);

      const mergeKey = `merge:${rec.id}`;
      const alreadyTargetId = existingRecordIds.has(rec.id)
        ? rec.id
        : (existingMergeKeys.get(mergeKey) ?? null);

      plannedRecords.push({
        source: rec,
        sourceAuthor: usersById.get(rec.author_id) ?? {id: rec.author_id, name: '历史导入作者', email: null},
        accessTagIds: accessSpecs.map(s => s.id),
        topicTags,
        mergeKey,
        alreadyTargetId,
      });
    }

    // Plan optional existing-target-scope retagging (e.g. tagging R&D scope with custom tag 'rd')
    const existingScopeRetags = [];
    for (const rule of tagExistingScopes) {
      if (!rule || !rule.scopeId || !rule.tagId) continue;
      const spec = {
        id: normalizeCustomTagId(rule.tagId, rule.tagName || rule.tagId),
        name: rule.tagName || rule.tagId,
        kind: 'custom',
        sensitive: Boolean(rule.sensitive),
      };
      if (!tagsToEnsure.has(spec.id)) tagsToEnsure.set(spec.id, spec);
      const rows = store.db.prepare(`
        SELECT r.id FROM records r
        LEFT JOIN record_lifecycle l ON l.record_id = r.id
        WHERE r.project_id=? AND COALESCE(l.deleted, 0)=0
      `).all(rule.scopeId);
      existingScopeRetags.push({
        scopeId: rule.scopeId,
        tagId: spec.id,
        topicTags: normalizeTopicTags(rule.topicTags ?? []),
        recordIds: rows.map(r => r.id),
      });
    }

    const toCreate = plannedRecords.filter(p => !p.alreadyTargetId);
    const toUpdateTags = plannedRecords.filter(p => Boolean(p.alreadyTargetId));

    const tagsCreated = [];
    let authorsCreated = 0;
    let recordsCreated = 0;
    let recordsSkipped = 0;
    let existingRetagged = 0;

    if (!dryRun) {
      const now = new Date().toISOString();
      store.db.exec('BEGIN IMMEDIATE');
      try {
        // 1) Ensure custom access tags exist
        for (const spec of tagsToEnsure.values()) {
          if (spec.kind !== 'custom') continue;
          const exists = store.db.prepare('SELECT id FROM kb_access_tags WHERE id=?').get(spec.id);
          if (!exists) {
            store.db.prepare(`
              INSERT INTO kb_access_tags(id, tenant_id, name, kind, scope_id, sensitive, active, created_at)
              VALUES(?, ?, ?, 'custom', NULL, ?, 1, ?)
            `).run(spec.id, resolvedTenantId ?? null, spec.name, spec.sensitive ? 1 : 0, now);
            tagsCreated.push(spec.id);
          }
        }

        // 2) Ensure authors and insert merged records
        const insertUser = store.db.prepare('INSERT OR IGNORE INTO users(id, name, token_hash) VALUES(?, ?, ?)');
        const insertRecord = store.db.prepare('INSERT INTO records(id, project_id, author_id, text, occurred_at, recorded_at, idempotency) VALUES(?, ?, ?, ?, ?, ?, ?)');
        const insertSearch = store.db.prepare('INSERT INTO record_search(id, terms) VALUES(?, ?)');
        const insertAccess = store.db.prepare('INSERT OR IGNORE INTO record_access_tags(record_id, tag_id) VALUES(?, ?)');
        const insertTopic = store.db.prepare('INSERT OR IGNORE INTO record_topic_tags(record_id, tag) VALUES(?, ?)');

        for (const item of plannedRecords) {
          if (item.alreadyTargetId) {
            recordsSkipped += 1;
            for (const tid of item.accessTagIds) insertAccess.run(item.alreadyTargetId, tid);
            for (const topic of item.topicTags) insertTopic.run(item.alreadyTargetId, topic);
            continue;
          }

          let authorId = item.sourceAuthor.id;
          const emailKey = item.sourceAuthor.email ? item.sourceAuthor.email.toLowerCase().trim() : null;
          if (emailKey && targetUsersByEmail.has(emailKey)) {
            authorId = targetUsersByEmail.get(emailKey);
          } else if (!targetUsersById.has(authorId)) {
            // Historical non-login author row only (never inserts into accounts)
            insertUser.run(authorId, item.sourceAuthor.name || '历史导入作者', digest(randomBytes(32)));
            targetUsersById.add(authorId);
            authorsCreated += 1;
          }

          insertRecord.run(
            item.source.id,
            UNIFIED_PROJECT_ID,
            authorId,
            item.source.text,
            item.source.occurred_at,
            item.source.recorded_at,
            item.mergeKey
          );
          insertSearch.run(item.source.id, terms(item.source.text).join(' '));
          for (const tid of item.accessTagIds) insertAccess.run(item.source.id, tid);
          for (const topic of item.topicTags) insertTopic.run(item.source.id, topic);
          recordsCreated += 1;
        }

        // 3) Apply optional tag additions to existing target scopes
        for (const retag of existingScopeRetags) {
          for (const rid of retag.recordIds) {
            insertAccess.run(rid, retag.tagId);
            for (const topic of retag.topicTags) insertTopic.run(rid, topic);
            if (hasTable(store.db, 'record_content_hashes')) {
              store.db.prepare('DELETE FROM record_content_hashes WHERE record_id=?').run(rid);
            }
            existingRetagged += 1;
          }
        }

        if (hasTable(store.db, 'embeddings')) store.db.exec('DELETE FROM embeddings');
        store.db.exec('UPDATE record_epoch SET value=value+1');
        store.db.exec('COMMIT');
        store.backfillContentHashes();
      } catch (error) {
        store.db.exec('ROLLBACK');
        throw error;
      }

      checkIntegrity(store.db, '合并后目标数据库');
      const fkErrors = store.db.prepare('PRAGMA foreign_key_check').all();
      if (fkErrors.length) {
        throw fail(`合并后外键检查发现 ${fkErrors.length} 条异常`, 500);
      }
    } else {
      for (const spec of tagsToEnsure.values()) {
        if (spec.kind === 'custom' && !store.db.prepare('SELECT 1 FROM kb_access_tags WHERE id=?').get(spec.id)) {
          tagsCreated.push(spec.id);
        }
      }
      recordsCreated = toCreate.length;
      recordsSkipped = toUpdateTags.length;
      existingRetagged = existingScopeRetags.reduce((sum, r) => sum + r.recordIds.length, 0);
    }

    return {
      ok: true,
      dryRun,
      tenantId: resolvedTenantId ?? null,
      sourceActiveRecords: records.length,
      recordsCreated,
      recordsSkipped,
      authorsCreated,
      existingRetagged,
      tagsCreated,
      byAccessTag: Object.fromEntries([...byAccessTag.entries()].sort((a, b) => b[1] - a[1])),
      byTopicTag: Object.fromEntries([...byTopicTag.entries()].sort((a, b) => b[1] - a[1])),
      integrityCheck: 'ok',
    };
  } finally {
    srcDb.close();
    store.close();
  }
}

export function parseMappingFile(filePath) {
  if (!filePath) return null;
  return JSON.parse(readFileSync(filePath, 'utf8'));
}
