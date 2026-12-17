#!/usr/bin/env node
import {parseArgs} from 'node:util';
import {buildBusinessSyncDocuments, loadSyncConfig, syncBusinessDocuments} from '../src/business-sync.mjs';

const HELP = `用法：node team-app/scripts/sync-business-data.mjs [选项]

将经营数仓（SQLite 只读）与业务运营库（SQLite 只读）的汇总指标幂等同步至知识服务 /api/v1。

选项：
  --config <path>          JSON 配置文件路径（推荐，避免在命令行传参）
  --brand <name>           品牌显示名称
  --stores-json <json>     门店映射 JSON，如 '{"s1":{"name":"一店"}}'
  --warehouse-db <path>    经营数仓 SQLite 路径（只读）
  --forecast-db <path>     营收预测 SQLite 路径（只读，可选）
  --ops-db <path>          采购/库存/成本业务库 SQLite 路径（只读，可选）
  --url <baseUrl>          知识服务地址（如 http://127.0.0.1:5181）
  --scope <scopeId>        目标知识范围 ID
  --token-file <path>      Bearer Token 文件路径（或设环境变量 KB_SYNC_TOKEN）
  --state-file <path>      本地同步状态缓存文件路径（用于哈希跳过与修订跟踪）
  --recent-days <n>        滚动汇总天数（默认 30）
  --dry-run                仅生成摘要不写入知识服务
  --wait-knowledge         写入后等待当前范围生效知识整理完成
  --print-docs             dry-run 时一并打印完整文档正文
  -h, --help               显示帮助
`;

async function main() {
  const {values} = parseArgs({
    args: process.argv.slice(2),
    options: {
      config: {type: 'string'},
      brand: {type: 'string'},
      'stores-json': {type: 'string'},
      'warehouse-db': {type: 'string'},
      'forecast-db': {type: 'string'},
      'ops-db': {type: 'string'},
      url: {type: 'string'},
      scope: {type: 'string'},
      'token-file': {type: 'string'},
      'state-file': {type: 'string'},
      'recent-days': {type: 'string'},
      'dry-run': {type: 'boolean', default: false},
      'wait-knowledge': {type: 'boolean', default: false},
      'print-docs': {type: 'boolean', default: false},
      help: {type: 'boolean', short: 'h', default: false},
    },
  });

  if (values.help) {
    process.stdout.write(HELP);
    return;
  }

  const config = loadSyncConfig({
    configPath: values.config,
    cli: {
      brand: values.brand,
      storesJson: values['stores-json'],
      warehouseDb: values['warehouse-db'],
      forecastDb: values['forecast-db'],
      opsDb: values['ops-db'],
      url: values.url,
      scope: values.scope,
      tokenFile: values['token-file'],
      stateFile: values['state-file'],
      recentDays: values['recent-days'],
      dryRun: values['dry-run'],
      waitKnowledge: values['wait-knowledge'],
    },
  });

  const built = buildBusinessSyncDocuments(config);
  if (!built.documents.length) {
    throw new Error('未读取到任何可用经营数据源，请检查 warehouseDb / opsDb 路径');
  }

  const result = await syncBusinessDocuments({
    kbUrl: config.kbUrl,
    scopeId: config.scopeId,
    token: config.token,
    documents: built.documents,
    stateFile: config.stateFile,
    dryRun: config.dryRun,
    waitKnowledge: config.waitKnowledge,
  });

  const output = {
    ...result,
    metadata: built.metadata,
    ...(values['print-docs'] ? {documents: built.documents.map(d => ({key: d.key, title: d.title, text: d.text}))} : {}),
  };
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
}

main().catch(error => {
  process.stderr.write(`同步失败：${error?.message || error}\n`);
  process.exit(1);
});
