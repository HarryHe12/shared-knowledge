#!/usr/bin/env node
/**
 * Batch auto-tagging & synonym clustering CLI for the unified knowledge base.
 * Default is read-only dry-run; pass --apply to persist changes atomically.
 *
 * Examples:
 *   node team-app/scripts/cluster-topic-tags.mjs --db /path/to/team.sqlite --mode heuristic
 *   node team-app/scripts/cluster-topic-tags.mjs --db /path/to/team.sqlite --tenant <id> --apply
 */
import {parseArgs} from 'node:util';
import {Store} from '../src/store.mjs';
import {Auth} from '../src/auth.mjs';
import {TagService} from '../src/tags.mjs';
import {AutoTagger} from '../src/auto-tagging.mjs';
import {createModel} from '../src/intelligence.mjs';
import {databaseFile} from '../src/paths.mjs';

const {values} = parseArgs({
  options: {
    db: {type: 'string'},
    tenant: {type: 'string'},
    mode: {type: 'string', default: 'auto'},
    limit: {type: 'string', default: '200'},
    apply: {type: 'boolean', default: false},
    'no-backfill': {type: 'boolean', default: false},
    'no-consolidate': {type: 'boolean', default: false},
    help: {type: 'boolean', short: 'h', default: false},
  },
});

if (values.help) {
  console.log(`用法: node team-app/scripts/cluster-topic-tags.mjs [选项]
  --db <路径>          SQLite 数据库路径（默认同服务 TEAM_DB）
  --tenant <ID>        限定单个公司 ID；省略时按公司逐一处理（含无公司旧记录）
  --mode <模式>        auto（默认，优先模型）| model | heuristic（本地规则，零模型调用）
  --limit <数量>       每次最多处理多少条无标签记录（默认 200，最大 2000）
  --no-backfill        跳过未打标记录回填，仅执行同义标签合并聚类
  --no-consolidate     跳过同义标签合并，仅执行未打标记录自动打标
  --apply              真正写入数据库（默认仅只读预演 dry-run）`);
  process.exit(0);
}

const file = values.db || await databaseFile();
const limit = Number(values.limit);
if (!Number.isInteger(limit) || limit < 1 || limit > 2000) {
  console.error('--limit 须为 1—2000 的整数');
  process.exit(1);
}
if (!['auto', 'model', 'heuristic'].includes(values.mode)) {
  console.error('--mode 须为 auto、model 或 heuristic');
  process.exit(1);
}

const store = new Store(file);
try {
  const project = store.defaultProject(process.env.TEAM_DEFAULT_PROJECT_ID);
  const auth = new Auth(store, project);
  const tags = new TagService(store, auth);
  store.tags = tags;
  const autoTagger = new AutoTagger(store, tags);

  let model = null;
  if (values.mode !== 'heuristic') {
    try {
      model = await createModel();
    } catch (error) {
      if (values.mode === 'model') throw error;
      console.warn('[auto-tag] 模型未就绪，自动降级为本地规则模式：' + error.message);
    }
  }

  let tenants;
  if (values.tenant) {
    tenants = [values.tenant];
  } else {
    const activeTenants = store.db.prepare('SELECT id FROM org_tenants WHERE active = 1 ORDER BY id').all().map(r => r.id);
    const hasLegacy = Boolean(store.db.prepare(`
      SELECT 1 FROM records r
      LEFT JOIN record_lifecycle l ON l.record_id = r.id
      WHERE COALESCE(l.deleted, 0) = 0
        AND NOT EXISTS (
          SELECT 1 FROM record_access_tags rat
          JOIN kb_access_tags t ON t.id = rat.tag_id
          WHERE rat.record_id = r.id AND t.tenant_id IS NOT NULL
        )
      LIMIT 1
    `).get());
    tenants = [...activeTenants, ...(hasLegacy ? [null] : [])];
  }

  const reports = [];
  for (const tenantId of tenants) {
    const report = await autoTagger.clusterTenant({
      tenantId,
      model,
      mode: model ? values.mode : 'heuristic',
      backfillUntagged: !values['no-backfill'],
      consolidate: !values['no-consolidate'],
      dryRun: !values.apply,
      limit,
    });
    reports.push(report);
  }

  if (values.apply) {
    const integrity = store.db.prepare('PRAGMA integrity_check').get()?.integrity_check;
    if (integrity !== 'ok') throw new Error('数据库完整性校验失败: ' + integrity);
    store.db.exec('UPDATE record_epoch SET value=value+1');
  }

  console.log(JSON.stringify({
    db: file,
    apply: values.apply,
    reports,
  }, null, 2));
} finally {
  store.close();
}
