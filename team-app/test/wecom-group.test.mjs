import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {Auth} from '../src/auth.mjs';
import {Channels} from '../src/channels.mjs';
import {createKnowledgeServer} from '../src/http.mjs';
import {Store} from '../src/store.mjs';

const route = '/api/v1/wecom-group/search';
const webhook = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=00000000-0000-0000-0000-000000000001';
const pluginToken = 'dedicated-test-plugin-token-0123456789abcdef';
const question = '海棠试点的盘点口令是什么？';
const localPhrase = '海棠试点盘点口令为青石七号';
const foreignPhrase = '海棠试点盘点口令为紫铜八号';
const receipt = {message: '查询结果已发送到测试群。'};

function setEnvironment(t, values) {
  for (const [key, value] of Object.entries(values)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
}

async function accounts(auth) {
  const result = [];
  for (const name of ['owner', 'staff', 'outsider']) {
    const user = await auth.register({name, email: name + '@example.test', department: '测试',
      reason: '群查询验收', password: 'test-passphrase-for-groups'}, name === 'owner');
    if (name !== 'owner') auth.manage(result[0], {action: 'review', id: user.id, status: 'approved', note: '测试员工'});
    result.push({...user, name});
  }
  return result;
}

function seedKnowledge(org, store, owner, company, record) {
  org.manage(owner, {action: 'member', tenant_id: company.id, user_id: owner.id, role: 'owner'});
  const scope = org.manage(owner, {action: 'scope', tenant_id: company.id, name: '负责人资料',
    level: 'executive'});
  store.add(owner, scope.id, {text: record, changes: []});
  return scope;
}

async function organization(store, project) {
  const auth = new Auth(store, project), org = auth.organization, channels = new Channels(store, auth);
  const [owner, staff, outsider] = await accounts(auth);
  const company = org.manage(owner, {action: 'tenant', name: '测试公司'});
  const foreignCompany = org.manage(owner, {action: 'tenant', name: '第二家公司'});
  const scope = seedKnowledge(org, store, owner, company, localPhrase);
  const foreignScope = seedKnowledge(org, store, owner, foreignCompany, foreignPhrase);
  const shared = org.manage(owner, {action: 'scope', tenant_id: company.id, name: '员工资料', level: 'staff'});
  store.add(owner, shared.id, {text: '海棠试点盘点联络点为白桦九号', changes: []});
  const app = channels.manage(owner, {action: 'app', name: '公司企微', channel: 'wecom',
    tenant_id: company.id, secret_env: 'GROUP_TEST_BRIDGE', enabled: true});
  for (const person of [staff, outsider]) {
    org.manage(owner, {action: 'member', tenant_id: company.id, user_id: person.id, role: 'member'});
  }
  for (const person of [owner, staff, outsider]) {
    channels.manage(owner, {action: 'binding', app_id: app.id, external_id: 'wx-' + person.name,
      user_id: person.id, verified: true});
  }
  return {auth, org, store, channels, company, app, owner, staff, outsider, scope, foreignScope};
}

async function fixture(t, {onPublish, model, grantor = 'owner', extraConfig = {}, includeColleague = false} = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'wecom-group-'));
  const file = join(directory, 'group.json');
  t.after(() => rm(directory, {recursive: true, force: true}));
  setEnvironment(t, {TEAM_WECOM_GROUP_CONFIG_FILE: file, GROUP_TEST_PLUGIN: pluginToken,
    GROUP_TEST_WEBHOOK: webhook, GROUP_TEST_BRIDGE: 'separate-test-bridge-token-0123456789abcdef',
    TEAM_RETRIEVAL_MODE: 'bm25'});
  const store = new Store(':memory:'), project = store.defaultProject();
  const f = await organization(store, project);
  const config = {tenant_id: f.company.id, app_id: f.app.id, grantor_user_id: f[grantor].id,
    members: {'wx-owner': f.owner.id, 'wx-staff': f.staff.id},
    token_env: 'GROUP_TEST_PLUGIN', webhook_env: 'GROUP_TEST_WEBHOOK', ...extraConfig};
  if (includeColleague) config.members['wx-outsider'] = f.outsider.id;
  await writeFile(file, JSON.stringify(config), {mode: 0o600});
  const deliveries = [];
  const groupFetch = async (url, options) => {
    deliveries.push({url: String(url), options, message: JSON.parse(options.body)});
    return Response.json(onPublish ? await onPublish() : {errcode: 0, errmsg: 'ok'});
  };
  const echoEvidence = async (_system, input) => input.evidence.map((row, i) => row.text + '[' + (i + 1) + ']').join(' ') || '未找到依据。';
  const localFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) => {
    assert.equal(new URL(url).hostname, '127.0.0.1', '集成测试仅访问本地 HTTP 端口');
    return localFetch(url, options);
  });
  const server = createKnowledgeServer(store, model ?? echoEvidence, project, {groupFetch});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); store.close(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  async function request(body = {query: question}, {userid = 'wx-staff', token = pluginToken, path = route} = {}) {
    const headers = {'Content-Type': 'application/json', Authorization: 'Bearer ' + token};
    if (userid) headers['X-WeCom-User-Id'] = userid;
    const response = await fetch(base + path, {method: 'POST', headers, body: JSON.stringify(body)});
    return {status: response.status, data: await response.json()};
  }
  return {...f, deliveries, request};
}

test('公司负责人为授权人时仍只查询群员共有资料，答案仅进入预配置测试群', async t => {
  const f = await fixture(t);
  assert.throws(() => f.org.authorize(f.staff, f.scope.id), {status: 403});
  assert.equal(f.org.authorize(f.owner, f.foreignScope.id), true);
  const reply = await f.request();
  assert.deepEqual(reply, {status: 200, data: receipt});
  assert.equal(f.deliveries.length, 1);
  const [delivery] = f.deliveries;
  assert.equal(delivery.url, webhook);
  assert.equal(delivery.options.method, 'POST');
  assert.equal(delivery.options.redirect, 'error');
  assert.equal(delivery.message.msgtype, 'text');
  assert.match(delivery.message.text.content, /白桦九号/);
  assert.doesNotMatch(delivery.message.text.content, /青石七号|紫铜八号/);
});

function grantSecondScope(f) {
  const scope = f.org.manage(f.owner, {action: 'scope', tenant_id: f.company.id, name: '试点专用资料', level: 'management'});
  f.auth.manage(f.owner, {action: 'grant', id: f.staff.id, scope: scope.id, role: 'reader'});
  f.store.add(f.owner, scope.id, {text: '海棠试点盘点窗口为黄玉三号', changes: []});
  return scope;
}

test('普通员工为授权人，群中负责人提问仅收到该员工实际可读的两个范围', async t => {
  const f = await fixture(t, {grantor: 'staff'});
  grantSecondScope(f);
  const reply = await f.request({query: question}, {userid: 'wx-owner'});
  assert.deepEqual(reply, {status: 200, data: receipt});
  const content = f.deliveries[0].message.text.content;
  assert.match(content, /白桦九号/);
  assert.match(content, /黄玉三号/);
  assert.doesNotMatch(content, /青石七号|紫铜八号/);
});

test('普通员工授权时，只有其他接收人也能读取的资料可发布到群', async t => {
  const f = await fixture(t, {grantor: 'staff', includeColleague: true});
  const extra = grantSecondScope(f);
  assert.equal(f.org.authorize(f.staff, extra.id), true);
  assert.throws(() => f.org.authorize(f.outsider, extra.id), {status: 403});
  const reply = await f.request({query: question}, {userid: 'wx-owner'});
  assert.deepEqual(reply, {status: 200, data: receipt});
  const content = f.deliveries[0].message.text.content;
  assert.match(content, /白桦九号/);
  assert.doesNotMatch(content, /黄玉三号|青石七号|紫铜八号/);
});

test('试图配置负责人扩权会停用此次查询，防止误发', async t => {
  const f = await fixture(t, {extraConfig: {delegate_owner_scopes: true}});
  assert.equal((await f.request()).status, 503);
  assert.equal(f.deliveries.length, 0);
});

test('普通授权人离职，其他仍在职的负责人也不能继续发问取数', async t => {
  const f = await fixture(t, {grantor: 'staff'});
  f.org.manage(f.owner, {action: 'member', tenant_id: f.company.id, user_id: f.staff.id, role: 'member', active: false});
  assert.equal((await f.request({query: question}, {userid: 'wx-owner'})).status, 403);
  assert.equal(f.deliveries.length, 0);
});

test('公司内未获群授权、缺少可信身份或提供无效插件凭据均不投递', async t => {
  const f = await fixture(t);
  for (const options of [{userid: 'wx-outsider'}, {userid: ''}, {userid: 'unbound'}, {token: 'wrong'}]) {
    const reply = await f.request({query: question}, options);
    assert.ok([401, 403].includes(reply.status), JSON.stringify(reply));
    assert.doesNotMatch(JSON.stringify(reply.data), /青石七号|紫铜八号/);
  }
  assert.equal(f.deliveries.length, 0);
  const bridge = await f.request({external_id: 'wx-owner'}, {path: '/api/v1/channels/' + f.app.id + '/bridge'});
  assert.equal(bridge.status, 401);
});

test('插件调用方不能指定收件群、范围或其他提问身份', async t => {
  const f = await fixture(t);
  for (const extra of [{webhook: 'https://example.invalid/send'}, {scope_id: f.foreignScope.id}, {external_id: 'wx-owner'}]) {
    const reply = await f.request({query: question, ...extra});
    assert.equal(reply.status, 400);
  }
  assert.equal(f.deliveries.length, 0);
});

test('成员企微号重绑到其他员工后立即失去已配置的群提问权', async t => {
  const f = await fixture(t);
  f.channels.manage(f.owner, {action: 'binding', app_id: f.app.id, external_id: 'wx-staff',
    user_id: f.outsider.id, verified: true});
  assert.equal((await f.request()).status, 403);
  assert.equal(f.deliveries.length, 0);
});

test('回答生成期间成员离职时，已经取得的证据也不会投递', async t => {
  let f;
  const model = async () => {
    f.org.manage(f.owner, {action: 'member', tenant_id: f.company.id, user_id: f.staff.id, role: 'member', active: false});
    return localPhrase + '[1]';
  };
  f = await fixture(t, {model});
  const reply = await f.request();
  assert.ok([403, 409].includes(reply.status), JSON.stringify(reply));
  assert.equal(f.deliveries.length, 0);
  assert.doesNotMatch(JSON.stringify(reply.data), /青石七号/);
});

test('群里登记的接收人停用后，其他仍有权的成员提问也不能向原群投递', async t => {
  const f = await fixture(t);
  f.org.manage(f.owner, {action: 'member', tenant_id: f.company.id, user_id: f.staff.id, role: 'member', active: false});
  const reply = await f.request({query: question}, {userid: 'wx-owner'});
  assert.equal(reply.status, 403);
  assert.equal(f.deliveries.length, 0);
});

test('委托人退出本公司后立即停止投递，即使其在另一家公司仍是负责人', async t => {
  const f = await fixture(t);
  f.org.manage(f.owner, {action: 'member', tenant_id: f.company.id, user_id: f.owner.id, role: 'owner', active: false});
  assert.equal((await f.request()).status, 403);
  assert.equal(f.deliveries.length, 0);
});

test('同一成员并发重试同一问句只投递一次，停用入口后相同问题也需要验权', async t => {
  const f = await fixture(t);
  const replies = await Promise.all([f.request(), f.request()]);
  for (const reply of replies) assert.deepEqual(reply, {status: 200, data: receipt});
  assert.equal(f.deliveries.length, 1);
  f.channels.manage(f.owner, {action: 'app', id: f.app.id, enabled: false});
  assert.equal((await f.request()).status, 403);
  assert.equal(f.deliveries.length, 1);
});

test('设备授权数字作为群内查询文本时不会把委托人的员工会话交给提问者', async t => {
  const f = await fixture(t);
  const device = f.auth.start();
  await f.request({query: device.code});
  assert.equal(f.auth.poll(device.device_token).status, 'waiting');
});

test('企微返回业务错误时不报告已送达，也不把错误原文或资料发回插件', async t => {
  const f = await fixture(t, {onPublish: () => ({errcode: 93000, errmsg: 'PRIVATE-UPSTREAM-ERROR'})});
  const reply = await f.request();
  assert.ok(reply.status >= 500, JSON.stringify(reply));
  assert.doesNotMatch(JSON.stringify(reply.data), /PRIVATE-UPSTREAM-ERROR|青石七号|00000000-0000/);
});
