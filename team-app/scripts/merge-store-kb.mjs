#!/usr/bin/env node
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {mergeStoreKb, parseMappingFile} from '../src/kb-merge.mjs';

function parseTagScopeSpec(raw) {
  // Format: <scopeId>=<tagId>[:<tagName>[:<topic1,topic2>]]
  const eq = String(raw || '').indexOf('=');
  if (eq <= 0) throw new Error(`无效 --tag-existing-scope 参数：${raw}`);
  const scopeId = raw.slice(0, eq).trim();
  const parts = raw.slice(eq + 1).split(':');
  const tagId = (parts[0] || '').trim();
  const tagName = (parts[1] || tagId).trim();
  const topicTags = parts[2] ? parts[2].split(',').map(s => s.trim()).filter(Boolean) : [];
  return {scopeId, tagId, tagName, topicTags};
}

export function runMergeCli(args = process.argv.slice(2), {log = console.log} = {}) {
  const {values} = parseArgs({
    args,
    allowPositionals: false,
    options: {
      target: {type: 'string'},
      source: {type: 'string'},
      'tenant-id': {type: 'string'},
      mapping: {type: 'string'},
      'tag-existing-scope': {type: 'string', multiple: true},
      apply: {type: 'boolean', default: false},
      help: {type: 'boolean', default: false},
    },
  });

  if (values.help || !values.target || !values.source) {
    log([
      '用法：node team-app/scripts/merge-store-kb.mjs --target <主库SQLite> --source <旧门店库SQLite> [选项]',
      '说明：默认 --dry-run 只读预演，须显式加 --apply 才写入目标主库；停服并做好 SQLite 一致性备份（含 WAL）后再执行。',
      '选项：',
      '  --tenant-id <ID>                     目标公司 ID（单公司库自动识别）',
      '  --mapping <JSON>                     自定义源范围到权限标签/业务标签的映射文件',
      '  --tag-existing-scope <规则>          给目标库既有范围追加标签，格式 scopeId=tagId:名称:业务标签1,业务标签2（可重复）',
      '  --apply                              实际执行合并写入（不传则仅预演）',
    ].join('\n'));
    return null;
  }

  const mapping = parseMappingFile(values.mapping);
  const tagExistingScopes = (values['tag-existing-scope'] ?? []).map(parseTagScopeSpec);
  const report = mergeStoreKb({
    targetDbPath: values.target,
    sourceDbPath: values.source,
    tenantId: values['tenant-id'] ?? null,
    mapping,
    tagExistingScopes,
    dryRun: !values.apply,
  });
  log(JSON.stringify(report, null, 2));
  return report;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    runMergeCli();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
