import {randomUUID} from 'node:crypto';
import {federationIdentity} from './federation.mjs';

const fail = (message, status = 400) => Object.assign(new Error(message), {status});
export const UNIFIED_PROJECT_ID = '__unified__';
const MAX_ACCESS_TAGS = 20;
const MAX_TOPIC_TAGS = 20;

const SENSITIVE_NAME_HINTS = ['机密', '绝密', '高管', '老板', '负责人', '财务', '薪资', '工资'];
const MANAGEMENT_HINTS = ['盘点', '排班', '绩效', '考核', '工资', '薪资', '人事', '库存',
  '进货', '补货', '报损', '成本', '审计', '巡查', '卫生检查', '投诉', '退货', '损耗'];

export function scopeTagId(scopeId) {
  return `scope:${scopeId}`;
}

export function normalizeTagName(value, label = '标签名称', maxLen = 60) {
  if (typeof value !== 'string') throw fail(`${label}须为字符串`);
  const clean = value.trim().replace(/\s+/g, ' ');
  if (!clean || clean.length > maxLen) throw fail(`${label}须为 1—${maxLen} 字符`);
  return clean;
}

export function normalizeCustomTagId(rawId, fallbackName = '') {
  if (rawId !== undefined && rawId !== null && String(rawId).trim() !== '') {
    const clean = String(rawId).trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9:_.-]{0,63}$/.test(clean) || clean.startsWith('scope:')) {
      throw fail('自定义权限标签 ID 须为 1—64 位字母/数字/冒号/下划线/连字符，且不能以 scope: 开头');
    }
    return clean;
  }
  const ascii = String(fallbackName).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  return ascii ? `tag:${ascii}-${randomUUID().slice(0, 6)}` : `tag:${randomUUID().slice(0, 12)}`;
}

export function normalizeTopicTags(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw fail('topic_tags 须为字符串数组');
  if (raw.length > MAX_TOPIC_TAGS) throw fail(`业务标签最多 ${MAX_TOPIC_TAGS} 个`);
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const clean = normalizeTagName(item, '业务标签', 40).replace(/^#+/, '').trim();
    if (!clean) throw fail('业务标签不能为空');
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

export function normalizeAccessTagList(raw) {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_ACCESS_TAGS) {
    throw fail(`access_tags 须为 1—${MAX_ACCESS_TAGS} 个权限标签`);
  }
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (typeof item !== 'string' || !item.trim() || item.trim().length > 100) {
      throw fail('权限标签 ID 无效');
    }
    const clean = item.trim();
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

/**
 * Dual-layer tag service for the unified knowledge base:
 * - Access tags (kb_access_tags / record_access_tags / kb_user_tag_grants):
 *   control who can recall/read/write each record. Combines organization-derived
 *   scope tags and admin-managed custom tags (e.g. rd, finance, hq-exec).
 * - Topic tags (record_topic_tags):
 *   free-form business classification tags used for retrieval filtering and grouping.
 *   Topic tags NEVER broaden access control.
 */
export class TagService {
  constructor(store, auth, channels = null) {
    this.store = store;
    this.db = store.db;
    this.auth = auth;
    this.channels = channels;
    this.setup();
    this.syncScopeTags();
    this.backfillRecordAccessTags();
  }

  setChannels(channels) {
    this.channels = channels;
  }

  setup() {
    this.db.exec(`
      INSERT OR IGNORE INTO projects(id, name) VALUES('${UNIFIED_PROJECT_ID}', '统一知识库');
      CREATE TABLE IF NOT EXISTS kb_access_tags (
        id TEXT PRIMARY KEY,
        tenant_id TEXT REFERENCES org_tenants(id),
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('custom','scope')),
        scope_id TEXT UNIQUE REFERENCES projects(id),
        sensitive INTEGER NOT NULL DEFAULT 0 CHECK(sensitive IN (0,1)),
        active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS kb_access_tags_custom_name
        ON kb_access_tags(COALESCE(tenant_id, ''), name) WHERE kind='custom';
      CREATE INDEX IF NOT EXISTS kb_access_tags_tenant ON kb_access_tags(tenant_id, kind, active);

      CREATE TABLE IF NOT EXISTS kb_user_tag_grants (
        user_id TEXT NOT NULL REFERENCES users(id),
        tag_id TEXT NOT NULL REFERENCES kb_access_tags(id),
        role TEXT NOT NULL CHECK(role IN ('reader','writer')),
        granted_by TEXT REFERENCES users(id),
        granted_at TEXT NOT NULL,
        PRIMARY KEY(user_id, tag_id)
      );
      CREATE INDEX IF NOT EXISTS kb_user_tag_grants_tag ON kb_user_tag_grants(tag_id);

      CREATE TABLE IF NOT EXISTS record_access_tags (
        record_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
        tag_id TEXT NOT NULL REFERENCES kb_access_tags(id),
        PRIMARY KEY(record_id, tag_id)
      );
      CREATE INDEX IF NOT EXISTS record_access_tags_tag ON record_access_tags(tag_id, record_id);

      CREATE TABLE IF NOT EXISTS record_topic_tags (
        record_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
        tag TEXT NOT NULL,
        PRIMARY KEY(record_id, tag)
      );
      CREATE INDEX IF NOT EXISTS record_topic_tags_tag ON record_topic_tags(tag, record_id);
    `);
  }

  /** Keep scope-derived access tags in sync with projects / org_scopes. */
  syncScopeTags() {
    const hasOrg = hasTable(this.db, 'org_scopes');
    const projects = hasOrg
      ? this.db.prepare(`
          SELECT p.id, p.name, s.tenant_id, s.level, s.active
          FROM projects p
          LEFT JOIN org_scopes s ON s.scope_id = p.id
          WHERE p.id <> ?
        `).all(UNIFIED_PROJECT_ID)
      : this.db.prepare('SELECT id, name, NULL AS tenant_id, NULL AS level, 1 AS active FROM projects WHERE id <> ?').all(UNIFIED_PROJECT_ID);
    const now = new Date().toISOString();
    const upsert = this.db.prepare(`
      INSERT INTO kb_access_tags(id, tenant_id, name, kind, scope_id, sensitive, active, created_at)
      VALUES(?, ?, ?, 'scope', ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        tenant_id = excluded.tenant_id,
        name = excluded.name,
        sensitive = excluded.sensitive,
        active = excluded.active
    `);
    for (const p of projects) {
      const sensitive = p.level === 'executive' ? 1 : 0;
      const active = p.active === null || p.active === undefined ? 1 : Number(p.active) ? 1 : 0;
      upsert.run(scopeTagId(p.id), p.tenant_id ?? null, p.name, p.id, sensitive, active, now);
    }
  }

  /** Idempotently attach scope-derived access tag to any legacy record lacking rows in record_access_tags. */
  backfillRecordAccessTags() {
    this.db.exec(`
      INSERT OR IGNORE INTO record_access_tags(record_id, tag_id)
      SELECT r.id, 'scope:' || r.project_id
      FROM records r
      WHERE NOT EXISTS (SELECT 1 FROM record_access_tags rat WHERE rat.record_id = r.id)
        AND EXISTS (SELECT 1 FROM kb_access_tags t WHERE t.id = 'scope:' || r.project_id)
    `);
  }

  ensureScopeTag(projectId) {
    const id = scopeTagId(projectId);
    const existing = this.db.prepare('SELECT id FROM kb_access_tags WHERE id=?').get(id);
    if (!existing) this.syncScopeTags();
    return id;
  }

  /**
   * Compute the live set of access tags the user is allowed to read/write.
   * Respects:
   * - approved account status
   * - organization roles & active hierarchy (company/brand/store/scope)
   * - explicit custom tag grants (kb_user_tag_grants)
   * - company owner automatic access to all active company tags
   * - channel app ceiling (brand/store caps block broader custom tags)
   * - federation hard ceiling (strictly limited to federation_scopes)
   * - readOnly connectors (e.g. Gemini OAuth)
   */
  userTags(user, {channel = null, readOnly = false} = {}) {
    if (!user?.id) return [];
    const account = this.db.prepare('SELECT status, admin FROM accounts WHERE user_id=?').get(user.id);
    if (account && account.status !== 'approved') return [];

    this.syncScopeTags();
    const byId = new Map();
    const isFederated = Boolean(federationIdentity(this.db, user.id));

    // 1) Organization-derived and legacy scope tags
    const allScopes = this.auth.me(user).scopes ?? [];
    for (const scope of allScopes) {
      let permitted = false;
      try {
        if (channel && this.channels) {
          this.channels.assertScope(channel.app, user, scope.id, false);
        } else {
          this.auth.authorize(user, scope.id, false);
        }
        permitted = true;
      } catch {
        permitted = false;
      }
      if (!permitted) continue;
      let canWrite = false;
      if (!readOnly && scope.role === 'writer') {
        try {
          if (channel && this.channels) {
            this.channels.assertScope(channel.app, user, scope.id, true);
          } else {
            this.auth.authorize(user, scope.id, true);
          }
          canWrite = true;
        } catch {
          canWrite = false;
        }
      }
      const tagId = scopeTagId(scope.id);
      const row = this.db.prepare('SELECT * FROM kb_access_tags WHERE id=?').get(tagId);
      if (!row || !row.active) continue;
      byId.set(tagId, {
        id: row.id,
        name: row.name,
        kind: 'scope',
        tenant_id: scope.tenant_id ?? row.tenant_id ?? null,
        brand_id: scope.brand_id ?? null,
        store_id: scope.store_id ?? null,
        scope_id: scope.id,
        level: scope.level ?? null,
        sensitive: Boolean(row.sensitive || scope.level === 'executive'),
        role: canWrite ? 'writer' : 'reader',
        source: scope.tenant_id ? 'organization' : 'legacy',
      });
    }

    // 2) Custom access tags (blocked for federated identities and brand/store-capped channel apps)
    const channelApp = channel?.app ?? null;
    const channelAllowsCustom = !channelApp || (!channelApp.brand_id && !channelApp.store_id);
    if (!isFederated && channelAllowsCustom) {
      const customTags = this.db.prepare(`
        SELECT t.* FROM kb_access_tags t
        LEFT JOIN org_tenants o ON o.id = t.tenant_id
        WHERE t.kind='custom' AND t.active=1 AND (t.tenant_id IS NULL OR o.active=1)
        ORDER BY t.name, t.id
      `).all();

      const grants = new Map(
        this.db.prepare('SELECT tag_id, role FROM kb_user_tag_grants WHERE user_id=?').all(user.id)
          .map(row => [row.tag_id, row.role])
      );

      for (const tag of customTags) {
        if (channelApp && tag.tenant_id !== channelApp.tenant_id) continue;
        let role = null;
        let source = null;
        if (tag.tenant_id) {
          const membership = this.auth.organization.membership(user.id, tag.tenant_id);
          if (!membership) continue;
          if (membership.role === 'owner') {
            role = 'writer';
            source = 'owner';
          } else if (grants.has(tag.id)) {
            role = grants.get(tag.id);
            source = 'grant';
          }
        } else if (!channelApp && grants.has(tag.id)) {
          role = grants.get(tag.id);
          source = 'grant';
        }
        if (!role) continue;
        byId.set(tag.id, {
          id: tag.id,
          name: tag.name,
          kind: 'custom',
          tenant_id: tag.tenant_id ?? null,
          brand_id: null,
          store_id: null,
          scope_id: null,
          level: tag.sensitive ? 'executive' : 'custom',
          sensitive: Boolean(tag.sensitive),
          role: readOnly ? 'reader' : role,
          source,
        });
      }
    }

    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh') || a.id.localeCompare(b.id));
  }

  /**
   * Resolve caller-supplied access tag identifiers (accepting either tag ID or exact name)
   * against the user's permitted tags. Throws 403 if any requested tag is unauthorized.
   */
  resolveRequestedAccessTags(user, requested, {channel = null, readOnly = false, write = false} = {}) {
    const allowed = this.userTags(user, {channel, readOnly});
    const byId = new Map(allowed.map(t => [t.id, t]));
    const byName = new Map();
    for (const t of allowed) {
      const list = byName.get(t.name) ?? [];
      list.push(t);
      byName.set(t.name, list);
    }

    const cleanList = normalizeAccessTagList(requested);
    const resolved = [];
    const seen = new Set();
    for (const token of cleanList) {
      let match = byId.get(token);
      if (!match && byName.has(token)) {
        const matches = byName.get(token);
        if (matches.length > 1) throw fail(`权限标签名称“${token}”存在重名，请使用标签 ID`, 400);
        match = matches[0];
      }
      if (!match) throw fail(`无权访问权限标签：${token}`, 403);
      if (write && match.role !== 'writer') throw fail(`对权限标签“${match.name}”仅有只读权限，不可写入`, 403);
      if (!seen.has(match.id)) {
        seen.add(match.id);
        resolved.push(match);
      }
    }
    return resolved;
  }

  /** Auto-suggest one writable non-sensitive access tag when caller omits access_tags & scope_id. */
  suggestAccessTag(user, text, {channel = null} = {}) {
    const writable = this.userTags(user, {channel, readOnly: false}).filter(t => t.role === 'writer' && !t.sensitive);
    if (!writable.length) throw fail('当前账号没有可自动写入的权限标签', 403);
    if (writable.length === 1) return {tag: writable[0], reason: 'only'};

    const body = String(text ?? '');
    const scored = writable.map(tag => {
      let score = 0;
      if (tag.name && body.includes(tag.name)) score += 6;
      if (tag.store_id) {
        const storeName = this.db.prepare('SELECT name FROM org_stores WHERE id=?').get(tag.store_id)?.name;
        if (storeName && body.includes(storeName)) score += tag.level === 'management' ? 4 : 5;
      }
      if (tag.brand_id) {
        const brandName = this.db.prepare('SELECT name FROM org_brands WHERE id=?').get(tag.brand_id)?.name;
        if (brandName && body.includes(brandName)) score += tag.store_id ? 1 : tag.level === 'staff' ? 4 : 2;
      }
      if (tag.level === 'management' && MANAGEMENT_HINTS.some(h => body.includes(h))) score += 2;
      return {tag, score};
    }).filter(x => x.score > 0).sort((a, b) => b.score - a.score || a.tag.id.localeCompare(b.tag.id));
    if (scored.length && scored[0].score > (scored[1]?.score ?? 0)) {
      return {tag: scored[0].tag, reason: 'content'};
    }

    const preferred = writable.find(t => t.kind === 'scope' && t.level === 'staff' && !t.store_id && !t.brand_id)
      ?? writable.find(t => t.kind === 'scope' && t.level === 'staff' && !t.store_id)
      ?? writable.find(t => t.kind === 'scope' && t.level === 'staff')
      ?? writable.find(t => t.kind === 'custom')
      ?? writable[0];
    return {tag: preferred, reason: 'default'};
  }

  /** Attach access_tags and topic_tags to a record (inside or outside a transaction). */
  setRecordTags(recordId, {accessTagIds, topicTags, topicSource} = {}) {
    if (accessTagIds !== undefined) {
      if (!Array.isArray(accessTagIds) || !accessTagIds.length) {
        throw fail('每条记录至少须保留一个权限标签');
      }
      this.db.prepare('DELETE FROM record_access_tags WHERE record_id=?').run(recordId);
      const ins = this.db.prepare('INSERT OR IGNORE INTO record_access_tags(record_id, tag_id) VALUES(?, ?)');
      for (const id of accessTagIds) ins.run(recordId, id);
    }
    if (topicTags !== undefined) {
      const cleanTopics = normalizeTopicTags(topicTags);
      this.db.prepare('DELETE FROM record_topic_tags WHERE record_id=?').run(recordId);
      const ins = this.db.prepare('INSERT OR IGNORE INTO record_topic_tags(record_id, tag) VALUES(?, ?)');
      for (const topic of cleanTopics) ins.run(recordId, topic);
      const shouldLockManual = topicSource === 'manual' || (topicSource === undefined && cleanTopics.length > 0);
      if (shouldLockManual && hasTable(this.db, 'record_topic_jobs')) {
        this.db.prepare(`
          INSERT INTO record_topic_jobs(record_id, source, status, claim, retry_at, attempts, updated_at)
          VALUES(?, 'manual', 'done', NULL, 0, 0, ?)
          ON CONFLICT(record_id) DO UPDATE SET
            source = 'manual', status = 'done', claim = NULL, retry_at = 0, attempts = 0, updated_at = excluded.updated_at
        `).run(recordId, new Date().toISOString());
      }
    }
  }

  /** Read access_tags and topic_tags maps for a batch of record IDs. */
  recordTagsMap(recordIds = []) {
    const out = new Map();
    if (!recordIds.length) return out;
    const unique = [...new Set(recordIds)];
    for (const id of unique) out.set(id, {access_tags: [], topic_tags: []});
    const placeholders = unique.map(() => '?').join(',');
    const accessRows = this.db.prepare(`
      SELECT rat.record_id, t.id, t.name, t.kind, t.sensitive
      FROM record_access_tags rat
      JOIN kb_access_tags t ON t.id = rat.tag_id
      WHERE rat.record_id IN (${placeholders}) AND t.active = 1
      ORDER BY t.name, t.id
    `).all(...unique);
    for (const r of accessRows) {
      out.get(r.record_id)?.access_tags.push({
        id: r.id, name: r.name, kind: r.kind, sensitive: Boolean(r.sensitive),
      });
    }
    const topicRows = this.db.prepare(`
      SELECT record_id, tag
      FROM record_topic_tags
      WHERE record_id IN (${placeholders})
      ORDER BY tag
    `).all(...unique);
    for (const r of topicRows) {
      out.get(r.record_id)?.topic_tags.push(r.tag);
    }
    return out;
  }

  /** Return all distinct topic tags currently visible to the user (filtered by readable access tags). */
  visibleTopicTags(user, {channel = null, readOnly = false} = {}) {
    const allowed = this.userTags(user, {channel, readOnly});
    if (!allowed.length) return [];
    const ids = allowed.map(t => t.id);
    const placeholders = ids.map(() => '?').join(',');
    return this.db.prepare(`
      SELECT rtt.tag, COUNT(DISTINCT rtt.record_id) AS record_count
      FROM record_topic_tags rtt
      JOIN records r ON r.id = rtt.record_id
      JOIN record_access_tags rat ON rat.record_id = r.id
      LEFT JOIN record_lifecycle l ON l.record_id = r.id
      WHERE COALESCE(l.deleted, 0) = 0 AND rat.tag_id IN (${placeholders})
      GROUP BY rtt.tag
      ORDER BY record_count DESC, rtt.tag ASC
    `).all(...ids);
  }

  /**
   * Authorized active record IDs matching the given access_tag IDs and optional topic_tags filter.
   * Security invariant: ALWAYS filters by allowed access tags first.
   */
  authorizedRecordIds(accessTagIds, {topicTags = [], topicMatch = 'any'} = {}) {
    if (!accessTagIds.length) return [];
    const accessPh = accessTagIds.map(() => '?').join(',');
    const params = [...accessTagIds];
    let topicClause = '';
    if (topicTags.length) {
      const lowered = topicTags.map(t => t.toLowerCase());
      const topicPh = lowered.map(() => '?').join(',');
      if (topicMatch === 'all') {
        topicClause = ` AND (SELECT COUNT(DISTINCT LOWER(rtt.tag)) FROM record_topic_tags rtt WHERE rtt.record_id = r.id AND LOWER(rtt.tag) IN (${topicPh})) = ?`;
        params.push(...lowered, lowered.length);
      } else {
        topicClause = ` AND EXISTS (SELECT 1 FROM record_topic_tags rtt WHERE rtt.record_id = r.id AND LOWER(rtt.tag) IN (${topicPh}))`;
        params.push(...lowered);
      }
    }
    return this.db.prepare(`
      SELECT DISTINCT r.id
      FROM records r
      JOIN record_access_tags rat ON rat.record_id = r.id
      LEFT JOIN record_lifecycle l ON l.record_id = r.id
      WHERE COALESCE(l.deleted, 0) = 0
        AND rat.tag_id IN (${accessPh})
        ${topicClause}
      ORDER BY r.occurred_at, r.recorded_at, r.id
    `).all(...params).map(row => row.id);
  }

  /** Fetch specific records by ID across the unified KB, enforcing per-record access tag ACL. */
  getRecordsByIds(user, ids, {channel = null, readOnly = false} = {}) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 40 || ids.some(id => typeof id !== 'string' || !id || id.length > 100)) {
      throw fail('ids 须为 1—40 个记录 ID');
    }
    const allowed = this.userTags(user, {channel, readOnly});
    const allowedIds = allowed.map(t => t.id);
    if (!allowedIds.length) {
      return {records: [], unavailable_ids: [...new Set(ids)]};
    }
    const uniqueIds = [...new Set(ids)];
    const idPh = uniqueIds.map(() => '?').join(',');
    const tagPh = allowedIds.map(() => '?').join(',');
    const rows = this.db.prepare(`
      SELECT DISTINCT r.*, u.name AS author, COALESCE(l.version, 1) AS version
      FROM records r
      JOIN users u ON u.id = r.author_id
      JOIN record_access_tags rat ON rat.record_id = r.id
      LEFT JOIN record_lifecycle l ON l.record_id = r.id
      WHERE r.id IN (${idPh})
        AND COALESCE(l.deleted, 0) = 0
        AND rat.tag_id IN (${tagPh})
      ORDER BY r.occurred_at, r.recorded_at, r.id
    `).all(...uniqueIds, ...allowedIds);
    const tagMap = this.recordTagsMap(rows.map(r => r.id));
    const records = rows.map(r => ({...r, ...(tagMap.get(r.id) ?? {access_tags: [], topic_tags: []})}));
    const foundSet = new Set(records.map(r => r.id));
    return {
      records,
      unavailable_ids: uniqueIds.filter(id => !foundSet.has(id)),
    };
  }

  /** Retag an existing active record (access_tags and/or topic_tags). */
  retagRecord(user, recordId, {access_tags, topic_tags}, {channel = null} = {}) {
    if (typeof recordId !== 'string' || !recordId.trim()) throw fail('请提供记录 ID');
    if (access_tags === undefined && topic_tags === undefined) {
      throw fail('请提供 access_tags 或 topic_tags');
    }
    const record = this.db.prepare(`
      SELECT r.*, COALESCE(l.deleted, 0) AS deleted
      FROM records r LEFT JOIN record_lifecycle l ON l.record_id = r.id
      WHERE r.id=?
    `).get(recordId.trim());
    if (!record || record.deleted) throw fail('记录不存在或不可访问', 404);

    // Caller must at least be able to read the record OR manage its tenant
    const currentTags = this.recordTagsMap([record.id]).get(record.id) ?? {access_tags: [], topic_tags: []};
    const userTagList = this.userTags(user, {channel, readOnly: false});
    const readableSet = new Set(userTagList.map(t => t.id));
    const canRead = currentTags.access_tags.some(t => readableSet.has(t.id));
    const recordTenant = this.db.prepare(`
      SELECT DISTINCT t.tenant_id FROM record_access_tags rat
      JOIN kb_access_tags t ON t.id = rat.tag_id
      WHERE rat.record_id=? AND t.tenant_id IS NOT NULL
    `).all(record.id).map(r => r.tenant_id);
    const isManager = !channel && (
      Boolean(this.auth.organization.account(user)?.admin) ||
      (recordTenant.length > 0 && recordTenant.every(tid => this.auth.organization.canManage(user, tid)))
    );

    if (!canRead && !isManager) throw fail('记录不存在或不可访问', 404);
    if (record.author_id !== user.id && !isManager) {
      throw fail('仅记录作者或公司负责人/管理员可修改记录标签', 403);
    }

    let nextAccessIds;
    if (access_tags !== undefined) {
      const resolved = this.resolveRequestedAccessTags(user, access_tags, {channel, readOnly: false, write: true});
      nextAccessIds = resolved.map(t => t.id);
    }
    const nextTopicTags = topic_tags !== undefined ? normalizeTopicTags(topic_tags) : undefined;

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.setRecordTags(record.id, {
        accessTagIds: nextAccessIds,
        topicTags: nextTopicTags,
        topicSource: nextTopicTags !== undefined ? 'manual' : undefined,
      });
      if (hasTable(this.db, 'embeddings')) this.db.exec('DELETE FROM embeddings');
      this.db.exec('UPDATE record_epoch SET value=value+1');
      this.auth.audit(user.id, 'tag:retag', JSON.stringify({
        record_id: record.id,
        ...(nextAccessIds ? {access_tags: nextAccessIds} : {}),
        ...(nextTopicTags !== undefined ? {topic_tags: nextTopicTags} : {}),
      }));
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }

    const updated = this.recordTagsMap([record.id]).get(record.id) ?? {access_tags: [], topic_tags: []};
    return {id: record.id, ...updated};
  }

  /** Admin/owner overview of all tags and custom tag grants for managed tenants. */
  overview(user, tenantId) {
    if (user?.channel_app_id) throw fail('接入应用会话不能管理标签', 403);
    const account = this.auth.organization.account(user);
    if (account?.status !== 'approved') throw fail('账号尚未获准使用', 403);
    this.syncScopeTags();
    if (tenantId) this.auth.organization.requireManager(user, tenantId);

    const allTags = this.db.prepare('SELECT * FROM kb_access_tags ORDER BY kind, name, id').all();
    const visibleTags = allTags.filter(t => {
      if (tenantId) return t.tenant_id === tenantId;
      if (t.tenant_id) return this.auth.organization.canManage(user, t.tenant_id);
      return Boolean(account.admin);
    });
    const visibleTagIds = new Set(visibleTags.map(t => t.id));
    const counts = new Map(
      this.db.prepare(`
        SELECT rat.tag_id, COUNT(DISTINCT rat.record_id) AS c
        FROM record_access_tags rat
        LEFT JOIN record_lifecycle l ON l.record_id = rat.record_id
        WHERE COALESCE(l.deleted, 0) = 0
        GROUP BY rat.tag_id
      `).all().map(r => [r.tag_id, r.c])
    );

    const grants = this.db.prepare(`
      SELECT g.user_id, u.name AS user_name, g.tag_id, g.role, g.granted_by, g.granted_at
      FROM kb_user_tag_grants g
      JOIN users u ON u.id = g.user_id
      ORDER BY g.granted_at DESC
    `).all().filter(g => visibleTagIds.has(g.tag_id));

    return {
      tags: visibleTags.map(t => ({
        ...t,
        sensitive: Boolean(t.sensitive),
        active: Boolean(t.active),
        record_count: counts.get(t.id) ?? 0,
      })),
      grants,
    };
  }

  /**
   * Manage custom access tags and user grants:
   * - action: 'tag'   {id?, tenant_id?, name, sensitive?, active?}
   * - action: 'grant' {user_id, tag_id, role: 'reader'|'writer'|'none'}
   */
  manage(user, input) {
    if (user?.channel_app_id) throw fail('接入应用会话不能管理标签', 403);
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail('管理请求须为对象');
    const action = input.action;
    if (!['tag', 'grant'].includes(action)) throw fail('未知标签管理操作');

    this.syncScopeTags();
    if (action === 'tag') {
      return this.manageTag(user, input);
    }
    return this.manageGrant(user, input);
  }

  manageTag(user, input) {
    const existing = input.id
      ? this.db.prepare('SELECT * FROM kb_access_tags WHERE id=?').get(String(input.id).trim())
      : null;
    if (existing && existing.kind !== 'custom') {
      throw fail('组织派生标签由组织管理页维护，不能直接作为自定义标签修改', 400);
    }

    const tenantId = existing ? existing.tenant_id : (input.tenant_id || null);
    if (tenantId) {
      this.auth.organization.requireManager(user, tenantId);
      this.auth.organization.tenant(tenantId);
    } else {
      this.auth.admin(user);
    }

    const name = existing
      ? (input.name === undefined ? existing.name : normalizeTagName(input.name, '权限标签名称'))
      : normalizeTagName(input.name, '权限标签名称');

    let sensitive;
    if (input.sensitive === undefined) {
      sensitive = existing ? existing.sensitive : (SENSITIVE_NAME_HINTS.some(h => name.includes(h)) ? 1 : 0);
    } else if (typeof input.sensitive === 'boolean') {
      sensitive = input.sensitive ? 1 : 0;
    } else {
      throw fail('sensitive 须为布尔值');
    }

    let active;
    if (input.active === undefined) {
      active = existing ? existing.active : 1;
    } else if (typeof input.active === 'boolean') {
      active = input.active ? 1 : 0;
    } else {
      throw fail('active 须为布尔值');
    }

    const id = existing ? existing.id : normalizeCustomTagId(input.id, name);
    const now = new Date().toISOString();

    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (existing) {
        this.db.prepare('UPDATE kb_access_tags SET name=?, sensitive=?, active=? WHERE id=?')
          .run(name, sensitive, active, id);
      } else {
        this.db.prepare(`
          INSERT INTO kb_access_tags(id, tenant_id, name, kind, scope_id, sensitive, active, created_at)
          VALUES(?, ?, ?, 'custom', NULL, ?, ?, ?)
        `).run(id, tenantId, name, sensitive, active, now);
      }
      this.auth.audit(user.id, 'tag:tag', JSON.stringify({id, tenant_id: tenantId, name, sensitive: Boolean(sensitive), active: Boolean(active)}));
      this.db.exec('UPDATE record_epoch SET value=value+1');
      this.db.exec('COMMIT');
      return {
        id,
        tenant_id: tenantId,
        name,
        kind: 'custom',
        scope_id: null,
        sensitive: Boolean(sensitive),
        active: Boolean(active),
      };
    } catch (error) {
      this.db.exec('ROLLBACK');
      if (/UNIQUE constraint failed/.test(error.message)) {
        throw fail('已存在相同 ID 或名称的自定义权限标签', 409);
      }
      throw error;
    }
  }

  manageGrant(user, input) {
    if (typeof input.user_id !== 'string' || !input.user_id.trim()) throw fail('员工编号无效');
    if (typeof input.tag_id !== 'string' || !input.tag_id.trim()) throw fail('权限标签 ID 无效');
    if (!['reader', 'writer', 'none'].includes(input.role)) throw fail('授权角色须为 reader、writer 或 none');

    const targetUserId = input.user_id.trim();
    const tagId = input.tag_id.trim();
    const tag = this.db.prepare('SELECT * FROM kb_access_tags WHERE id=?').get(tagId);
    if (!tag || tag.kind !== 'custom') throw fail('自定义权限标签不存在', 404);

    if (tag.tenant_id) {
      this.auth.organization.requireManager(user, tag.tenant_id);
      if (input.role !== 'none' && !this.auth.organization.membership(targetUserId, tag.tenant_id)) {
        throw fail('接收人必须是该公司有效成员', 403);
      }
    } else {
      this.auth.admin(user);
    }

    if (!this.db.prepare('SELECT 1 FROM accounts WHERE user_id=?').get(targetUserId)) {
      throw fail('员工账号不存在', 404);
    }

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM kb_user_tag_grants WHERE user_id=? AND tag_id=?').run(targetUserId, tagId);
      if (input.role !== 'none') {
        this.db.prepare(`
          INSERT INTO kb_user_tag_grants(user_id, tag_id, role, granted_by, granted_at)
          VALUES(?, ?, ?, ?, ?)
        `).run(targetUserId, tagId, input.role, user.id, new Date().toISOString());
      }
      this.auth.audit(user.id, 'tag:grant', JSON.stringify({user_id: targetUserId, tag_id: tagId, role: input.role}));
      this.db.exec('UPDATE record_epoch SET value=value+1');
      this.db.exec('COMMIT');
      return {ok: true, user_id: targetUserId, tag_id: tagId, role: input.role};
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}
