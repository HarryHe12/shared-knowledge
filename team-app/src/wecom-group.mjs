import {createHmac, createHash, timingSafeEqual} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {searchRecords} from './evidence.mjs';
import {knowledgeDay} from './knowledge-facts.mjs';
import {ANSWER_SYSTEM, interleaveEvidence, parseAnswer} from './conversation.mjs';

const fail = (message, status) => Object.assign(new Error(message), {status});
const unavailable = () => fail('群知识查询尚未配置', 503);
const denied = () => fail('当前身份未获此群查询授权', 403);
const sent = Object.freeze({message: '查询结果已发送到测试群。'});
const digest = value => createHash('sha256').update(value).digest();
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 256;
const configFields = new Set(['tenant_id', 'app_id', 'grantor_user_id', 'members', 'token_env', 'webhook_env']);
const envName = value => typeof value === 'string' && /^[A-Z][A-Z0-9_]*$/.test(value);

function officialWebhook(value) {
  const url = new URL(value);
  if (url.origin !== 'https://qyapi.weixin.qq.com' || url.pathname !== '/cgi-bin/webhook/send' ||
      url.username || url.password || url.hash || [...url.searchParams].length !== 1 ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(url.searchParams.get('key') ?? '')) throw unavailable();
  return url.href;
}

function loadConfig() {
  const path = process.env.TEAM_WECOM_GROUP_CONFIG_FILE;
  if (!path) throw fail('未找到接口', 404);
  try {
    if (!isAbsolute(path)) throw unavailable();
    const config = JSON.parse(readFileSync(path, 'utf8'));
    if (![config.app_id, config.tenant_id, config.grantor_user_id].every(id)) throw unavailable();
    if (!config.members || typeof config.members !== 'object' || Array.isArray(config.members)) throw unavailable();
    if (![config.token_env, config.webhook_env].every(envName)) throw unavailable();
    if (Object.keys(config).some(key => !configFields.has(key))) throw unavailable();
    const token = process.env[config.token_env];
    if (!token || token.length < 32 || token.length > 512 || /\s/.test(token)) throw unavailable();
    const webhook = officialWebhook(process.env[config.webhook_env]);
    return {...config, token, webhook};
  } catch { throw unavailable(); }
}

function authenticate(req, config) {
  const expected = 'Bearer ' + config.token;
  const header = req.headers.authorization ?? '';
  if (!timingSafeEqual(digest(header), digest(expected))) throw fail('插件凭据无效', 401);
  const external = req.headers['x-wecom-user-id'];
  if (!id(external) || !Object.hasOwn(config.members, external) || !id(config.members[external])) throw denied();
  return external;
}

function permission(channels, config, external) {
  const app = channels.activeApp(config.app_id);
  if (app.channel !== 'wecom' || app.tenant_id !== config.tenant_id) throw denied();
  if (config.token === process.env[app.secret_env]) throw unavailable();
  // Everyone in the fixed group can read replies, including silent members.
  const audience = new Map();
  for (const [identity, member] of Object.entries(config.members)) {
    const {user} = channels.resolve(app.id, identity);
    if (user.id !== member) throw denied();
    audience.set(identity, user);
  }
  const recipients = [...audience.values()];
  const grantor = recipients.find(user => user.id === config.grantor_user_id);
  if (!grantor) throw denied();
  return {grantor, readers: recipients, user: audience.get(external), app};
}

function readScopes(channels, {grantor, readers, app}) {
  const organization = channels.organization;
  const scopes = organization.scopes(grantor).filter(scope =>
    scope.tenant_id === app.tenant_id && (!app.brand_id || scope.brand_id === app.brand_id) &&
    (!app.store_id || scope.store_id === app.store_id) && readers.every(user => organization.role(user, scope)));
  if (!scopes.length) throw denied();
  return scopes;
}

function question(input) {
  if (Object.keys(input).length !== 1 || typeof input.query !== 'string' || !input.query.trim() ||
      input.query.length > 2000) throw fail('请提供 1 至 2000 字的问题', 400);
  return input.query.trim();
}

function clip(value, maxBytes) {
  let size = 0, result = '';
  for (const char of String(value)) {
    size += Buffer.byteLength(char);
    if (size > maxBytes - 3) return result + '…';
    result += char;
  }
  return result;
}

function sourceLine(row) {
  return clip(row.scope_name, 72) + ' · ' + clip(row.author, 48) +
    ' · ' + knowledgeDay(Date.parse(row.occurred_at)) + ' · ' + row.id;
}

async function evidenceAnswer(chat, context, query, groups) {
  const rows = interleaveEvidence(groups, 20);
  if (!rows.length) return '这次没有找到能回答这个问题的资料。可以补充门店、日期或事项名称再问。';
  const evidence = rows.map(({id, author, occurred_at, scope_name, text}) =>
    ({id, author, occurred_at, scope_name, text: clip(text, 1600)}));
  let parsed;
  try {
    const prompt = ANSWER_SYSTEM + '\n只依据当前提供的团队资料回答，用编号标注来源。缺少业务依据时请明确说出来。';
    const output = await chat.callModel(context.user.id, prompt,
      {format: 'chat', today: knowledgeDay(), question: query, evidence});
    parsed = parseAnswer(output, evidence);
  } catch { /* Show attributable extracts when a generated answer is unavailable. */ }
  if (!parsed?.citations.length || parsed.quality !== 'supported') {
    return '查到以下相关资料：\n' + evidence.slice(0, 3).map(row =>
      clip(row.text, 360) + '\n来源：' + sourceLine(row)).join('\n\n');
  }
  const sources = evidence.filter(row => parsed.citations.includes(row.id)).slice(0, 3);
  return clip(parsed.answer, 1150) + '\n来源：\n' + sources.map(sourceLine).join('\n');
}

async function deliver(fetchImpl, destination, content) {
  let result;
  try {
    const response = await fetchImpl(destination, {method: 'POST', redirect: 'error',
      headers: {'Content-Type': 'application/json'}, signal: AbortSignal.timeout(10000),
      body: JSON.stringify({msgtype: 'text', text: {content: clip(content, 2048)}})});
    if (!response.ok) throw new Error();
    result = await response.json();
  } catch { throw fail('群推送结果待核实，请先查看测试群', 502); }
  if (result?.errcode !== 0) throw fail('企微未确认群推送，请检查群消息推送配置', 502);
}

// No business text or credentials are persisted. Reserve before delivery so an
// uncertain webhook result cannot cause an immediate duplicate on process restart.
function deliveryLedger(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS wecom_group_delivery (
    fingerprint TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, delivered INTEGER NOT NULL)`);
  db.prepare('DELETE FROM wecom_group_delivery WHERE expires_at <= ?').run(Date.now());
  return {
    state: key => db.prepare('SELECT delivered FROM wecom_group_delivery WHERE fingerprint=?').get(key),
    reserve: key => db.prepare('INSERT OR IGNORE INTO wecom_group_delivery VALUES(?,?,0)').run(key, Date.now() + 300000).changes,
    complete: key => db.prepare('UPDATE wecom_group_delivery SET delivered=1, expires_at=? WHERE fingerprint=?').run(Date.now() + 90000, key),
  };
}

function sameGrant(a, b) {
  return a.token === b.token && a.webhook === b.webhook && a.tenant_id === b.tenant_id &&
    a.app_id === b.app_id && a.grantor_user_id === b.grantor_user_id &&
    Object.keys(a.members).length === Object.keys(b.members).length &&
    Object.entries(a.members).every(([id, user]) => Object.hasOwn(b.members, id) && b.members[id] === user);
}

export class WeComGroupSearch {
  constructor(store, channels, chat, fetchImpl = fetch) {
    this.store = store;
    this.channels = channels;
    this.chat = chat;
    this.fetch = fetchImpl;
    this.active = new Map();
  }

  async handle(req, input) {
    const config = loadConfig();
    const external = authenticate(req, config);
    const query = question(input);
    const context = permission(this.channels, config, external);
    const scopes = readScopes(this.channels, context);
    const key = createHmac('sha256', config.token).update(JSON.stringify([
      config.webhook, config.app_id, context.grantor.id, context.user.id, external, scopes.map(scope => scope.id), query])).digest('hex');
    const existing = this.active.get(key);
    if (existing) return existing;
    const ledger = deliveryLedger(this.store.db);
    const prior = ledger.state(key);
    if (prior?.delivered) return sent;
    if (prior) throw fail('上次群推送结果待核实，请先查看测试群', 409);
    if (this.active.size >= 8) throw fail('群知识查询繁忙，请稍后再试', 429);
    const guard = this.guard(config, external, scopes);
    const task = this.run({query, context, scopes, key, ledger, config, guard}).finally(() => this.active.delete(key));
    this.active.set(key, task);
    return task;
  }

  guard(config, external, scopes) {
    const epoch = this.chat.epoch();
    return (selected = scopes) => {
      const latest = loadConfig();
      if (!sameGrant(config, latest)) throw denied();
      const {readers, app} = permission(this.channels, latest, external);
      for (const scope of selected) {
        for (const reader of readers) this.channels.assertScope(app, reader, scope.id);
      }
      if (epoch !== this.chat.epoch()) throw fail('查询期间知识或权限发生变化，请重试', 409);
    };
  }

  async run({query, context, scopes, key, ledger, config, guard}) {
    const groups = [];
    let updating = false;
    for (const scope of scopes) {
      guard([scope]);
      const found = await searchRecords(this.store, context.grantor, scope.id, {query, limit: 4});
      groups.push(found.records.map(row => ({...row, scope_name: scope.name})));
      updating ||= found.coverage.status === 'updating';
    }
    guard();
    const answer = await evidenceAnswer(this.chat, context, query, groups);
    guard();
    const status = updating ? '部分资料正在更新，本次结果可能不完整。\n' : '';
    const content = '问题：' + clip(query, 200) + '\n' + status + answer;
    if (!ledger.reserve(key)) throw fail('该问题的群推送正在确认，请先查看测试群', 409);
    await deliver(this.fetch, config.webhook, content);
    ledger.complete(key);
    return sent;
  }
}
