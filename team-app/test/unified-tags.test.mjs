import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../src/store.mjs';
import {Auth} from '../src/auth.mjs';
import {createKnowledgeServer} from '../src/http.mjs';
import {issueMcpToken} from '../src/mcp.mjs';
import {scopeTagId} from '../src/tags.mjs';

async function setupUnifiedEnv({currentKnowledge = false, model} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'kb-unified-tags-'));
  const store = new Store(join(dir, 'team.sqlite'));
  const defaultProject = store.defaultProject();
  const auth = new Auth(store, defaultProject);
  const admin = await auth.register({name: '平台管理', email: 'admin@example.test', department: 'IT', reason: 'init', password: 'password-123456'}, true);
  const owner = await auth.register({name: '公司老板', email: 'owner@example.test', department: '总部', reason: 'owner', password: 'password-123456'});
  const dev = await auth.register({name: '研发小王', email: 'dev@example.test', department: '研发', reason: 'dev', password: 'password-123456'});
  const mgr1 = await auth.register({name: '一店店长', email: 'mgr1@example.test', department: '门店', reason: 'mgr1', password: 'password-123456'});
  const staff1 = await auth.register({name: '一店店员', email: 'staff1@example.test', department: '门店', reason: 'staff1', password: 'password-123456'});
  const staff2 = await auth.register({name: '二店店员', email: 'staff2@example.test', department: '门店', reason: 'staff2', password: 'password-123456'});
  for (const u of [owner, dev, mgr1, staff1, staff2]) {
    auth.manage(admin, {action: 'review', id: u.id, status: 'approved', note: 'ok'});
  }

  const tenant = auth.organization.manage(admin, {action: 'tenant', name: '测试餐饮集团'});
  auth.organization.manage(admin, {action: 'member', tenant_id: tenant.id, user_id: owner.id, role: 'owner'});
  for (const u of [dev, mgr1, staff1, staff2]) {
    auth.organization.manage(owner, {action: 'member', tenant_id: tenant.id, user_id: u.id, role: 'member'});
  }
  const brand = auth.organization.manage(owner, {action: 'brand', tenant_id: tenant.id, name: '测试品牌'});
  const store1 = auth.organization.manage(owner, {action: 'store', tenant_id: tenant.id, brand_id: brand.id, name: '东区一店'});
  const store2 = auth.organization.manage(owner, {action: 'store', tenant_id: tenant.id, brand_id: brand.id, name: '西区二店'});

  const s1Staff = auth.organization.manage(owner, {action: 'scope', tenant_id: tenant.id, store_id: store1.id, level: 'staff', name: '东区一店 · 员工协作'});
  const s1Mgmt = auth.organization.manage(owner, {action: 'scope', tenant_id: tenant.id, store_id: store1.id, level: 'management', name: '东区一店 · 店长管理'});
  const s2Staff = auth.organization.manage(owner, {action: 'scope', tenant_id: tenant.id, store_id: store2.id, level: 'staff', name: '西区二店 · 员工协作'});
  const pubScope = auth.organization.manage(owner, {action: 'scope', tenant_id: tenant.id, level: 'staff', name: '公司公共资料'});

  auth.organization.manage(owner, {action: 'assignment', tenant_id: tenant.id, user_id: mgr1.id, brand_id: brand.id, store_id: store1.id, role: 'store_manager'});
  auth.organization.manage(owner, {action: 'assignment', tenant_id: tenant.id, user_id: staff1.id, brand_id: brand.id, store_id: store1.id, role: 'staff'});
  auth.organization.manage(owner, {action: 'assignment', tenant_id: tenant.id, user_id: staff2.id, brand_id: brand.id, store_id: store2.id, role: 'staff'});

  const server = createKnowledgeServer(store, model ?? (async () => '{"facts":[]}'), defaultProject, {
    authRequired: true,
    currentKnowledge,
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const {port} = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const tokens = {
    admin: auth.session(admin.id, 'test').token,
    owner: auth.session(owner.id, 'test').token,
    dev: auth.session(dev.id, 'test').token,
    mgr1: auth.session(mgr1.id, 'test').token,
    staff1: auth.session(staff1.id, 'test').token,
    staff2: auth.session(staff2.id, 'test').token,
  };

  async function api(path, body, token) {
    const res = await fetch(`${baseUrl}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(token ? {Authorization: `Bearer ${token}`} : {}),
        ...(body === undefined ? {} : {'Content-Type': 'application/json'}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {status: res.status, data: await res.json()};
  }

  async function mcp(token, method, params, id = 1) {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'},
      body: JSON.stringify({jsonrpc: '2.0', id, method, params}),
    });
    const json = await res.json();
    return {
      status: res.status,
      json,
      payload: json.result?.content?.[0]?.text && !json.result.isError ? JSON.parse(json.result.content[0].text) : null,
      isError: Boolean(json.result?.isError),
      errorText: json.result?.isError ? json.result.content[0].text : json.error?.message,
    };
  }

  return {
    dir, store, auth, server, baseUrl, tenant, brand, store1, store2,
    users: {admin, owner, dev, mgr1, staff1, staff2},
    scopes: {s1Staff, s1Mgmt, s2Staff, pubScope},
    tokens, api, mcp,
    async close() {
      await server.stopKnowledgeWorkers?.();
      await new Promise(resolve => server.close(resolve));
      store.close();
      rmSync(dir, {recursive: true, force: true});
    },
  };
}

test('Unified single KB: dual-layer access_tags + topic_tags ACL isolation, multi-tag recall, retag, and revocation', async () => {
  const env = await setupUnifiedEnv();
  try {
    // 1) Owner creates custom access tags: rd (常规) & hq-exec (高管机密)
    const rdTag = await env.api('/api/v1/admin/tags', {
      action: 'tag', tenant_id: env.tenant.id, id: 'rd', name: '研发', sensitive: false,
    }, env.tokens.owner);
    assert.equal(rdTag.status, 200);
    assert.equal(rdTag.data.id, 'rd');

    const execTag = await env.api('/api/v1/admin/tags', {
      action: 'tag', tenant_id: env.tenant.id, id: 'hq-exec', name: '高管机密', sensitive: true,
    }, env.tokens.owner);
    assert.equal(execTag.status, 200);
    assert.equal(execTag.data.sensitive, true);

    // Grant 'rd' writer to dev
    const grantRd = await env.api('/api/v1/admin/tags', {
      action: 'grant', user_id: env.users.dev.id, tag_id: 'rd', role: 'writer',
    }, env.tokens.owner);
    assert.equal(grantRd.status, 200);

    // Non-manager cannot create tags
    assert.equal((await env.api('/api/v1/admin/tags', {
      action: 'tag', tenant_id: env.tenant.id, name: '非法标签',
    }, env.tokens.dev)).status, 403);

    // 2) Write records into the unified KB with dual-layer tags
    const execRec = await env.api('/api/v1/records', {
      text: '品牌12月双店营收总计98万元，毛利率64.2%，东区一店占比56%。',
      access_tags: ['hq-exec'],
      topic_tags: ['经营日报', '财务'],
      idempotency_key: 'rec-exec-1',
    }, env.tokens.owner);
    assert.equal(execRec.status, 200);
    assert.deepEqual(execRec.data.access_tags.map(t => t.id), ['hq-exec']);
    assert.deepEqual(execRec.data.topic_tags, ['经营日报', '财务']);

    const rdRec = await env.api('/api/v1/records', {
      text: '小程序盘点接口在12月营收看板改造中新增版本号校验，研发联调已完成。',
      access_tags: ['rd'],
      topic_tags: ['研发', '接口'],
      idempotency_key: 'rec-rd-1',
    }, env.tokens.dev);
    assert.equal(rdRec.status, 200);

    // Dev cannot write to hq-exec
    assert.equal((await env.api('/api/v1/records', {
      text: '试图写入机密标签',
      access_tags: ['hq-exec'],
      idempotency_key: 'rec-rd-denied',
    }, env.tokens.dev)).status, 403);

    // Shared notice tagged for BOTH store1 staff AND store2 staff
    const sharedRec = await env.api('/api/v1/records', {
      text: '双店营收旺季通知：本周五两店统一延迟闭店至23点，备货加量20%。',
      access_tags: [scopeTagId(env.scopes.s1Staff.id), scopeTagId(env.scopes.s2Staff.id)],
      topic_tags: ['门店通知', '排班'],
      idempotency_key: 'rec-shared-1',
    }, env.tokens.owner);
    assert.equal(sharedRec.status, 200);

    const s1MgmtRec = await env.api('/api/v1/records', {
      text: '东区一店12月盘点损耗审计：海鲜品类报损偏高，营收毛利受影响。',
      access_tags: [scopeTagId(env.scopes.s1Mgmt.id)],
      topic_tags: ['盘点', '经营日报'],
      idempotency_key: 'rec-s1mgmt-1',
    }, env.tokens.mgr1);
    assert.equal(s1MgmtRec.status, 200);

    // 3) Unified recall for OWNER: one single search returns exec + rd + shared + s1Mgmt together!
    const ownerSearch = await env.api('/api/v1/search', {query: '营收'}, env.tokens.owner);
    assert.equal(ownerSearch.status, 200);
    assert.equal(ownerSearch.data.unified, true);
    const ownerIds = ownerSearch.data.records.map(r => r.id);
    assert.ok(ownerIds.includes(execRec.data.id));
    assert.ok(ownerIds.includes(rdRec.data.id));
    assert.ok(ownerIds.includes(sharedRec.data.id));
    assert.ok(ownerIds.includes(s1MgmtRec.data.id));

    // Topic tag filter narrows owner results accurately (any vs all)
    const ownerTopicAny = await env.api('/api/v1/search', {query: '营收', topic_tags: ['经营日报']}, env.tokens.owner);
    assert.deepEqual(
      ownerTopicAny.data.records.map(r => r.id).sort(),
      [execRec.data.id, s1MgmtRec.data.id].sort()
    );
    const ownerTopicAll = await env.api('/api/v1/search', {query: '营收', topic_tags: ['经营日报', '财务'], topic_match: 'all'}, env.tokens.owner);
    assert.deepEqual(ownerTopicAll.data.records.map(r => r.id), [execRec.data.id]);

    // Access tag filter narrows owner results by tag ID or name
    const ownerRdOnly = await env.api('/api/v1/search', {query: '营收', access_tags: ['研发']}, env.tokens.owner);
    assert.deepEqual(ownerRdOnly.data.records.map(r => r.id), [rdRec.data.id]);

    // 4) Strict ACL isolation on unified recall:
    // Dev sees ONLY rdRec (not exec, not shared store notice, not s1Mgmt)
    const devSearch = await env.api('/api/v1/search', {query: '营收'}, env.tokens.dev);
    assert.deepEqual(devSearch.data.records.map(r => r.id), [rdRec.data.id]);
    // Dev explicitly requesting hq-exec gets 403
    assert.equal((await env.api('/api/v1/search', {query: '营收', access_tags: ['hq-exec']}, env.tokens.dev)).status, 403);
    // Dev searching by topic_tags=['财务'] NEVER leaks execRec
    const devTopicBypass = await env.api('/api/v1/search', {query: '营收', topic_tags: ['财务']}, env.tokens.dev);
    assert.equal(devTopicBypass.data.records.length, 0);

    // Store1 staff sees sharedRec ONLY (not exec, not rd, not s1Mgmt)
    const staff1Search = await env.api('/api/v1/search', {query: '营收'}, env.tokens.staff1);
    assert.deepEqual(staff1Search.data.records.map(r => r.id), [sharedRec.data.id]);
    // Store2 staff ALSO sees sharedRec (multi-access-tag record!), still cannot see s1Mgmt/exec/rd
    const staff2Search = await env.api('/api/v1/search', {query: '营收'}, env.tokens.staff2);
    assert.deepEqual(staff2Search.data.records.map(r => r.id), [sharedRec.data.id]);
    // Store1 manager sees sharedRec + s1MgmtRec, NOT execRec or rdRec
    const mgr1Search = await env.api('/api/v1/search', {query: '营收'}, env.tokens.mgr1);
    assert.deepEqual(mgr1Search.data.records.map(r => r.id).sort(), [sharedRec.data.id, s1MgmtRec.data.id].sort());

    // 5) Unified get-records without scope_id enforces per-record ACL cleanly
    const staff1Get = await env.api('/api/v1/get-records', {
      ids: [sharedRec.data.id, execRec.data.id, rdRec.data.id],
    }, env.tokens.staff1);
    assert.equal(staff1Get.status, 200);
    assert.deepEqual(staff1Get.data.records.map(r => r.id), [sharedRec.data.id]);
    assert.deepEqual(staff1Get.data.unavailable_ids.sort(), [execRec.data.id, rdRec.data.id].sort());

    // 6) Retagging & immediate revocation
    // Dev cannot retag owner's exec record
    assert.equal((await env.api('/api/v1/records/tags', {
      id: execRec.data.id, access_tags: ['rd'],
    }, env.tokens.dev)).status, 404);
    // Owner can add topic tag to rdRec
    const retagged = await env.api('/api/v1/records/tags', {
      id: rdRec.data.id, topic_tags: ['研发', '接口', '已验收'],
    }, env.tokens.owner);
    assert.equal(retagged.status, 200);
    assert.ok(retagged.data.topic_tags.includes('已验收'));

    // Unified lifecycle (correct + history + withdraw + restore) on custom-tag record without scope_id
    const corrected = await env.api('/api/v1/correct', {
      id: rdRec.data.id, version: 1, text: '小程序盘点接口在12月营收看板改造中新增版本号校验，已上线验证。',
    }, env.tokens.dev);
    assert.equal(corrected.status, 200);
    assert.equal(corrected.data.version, 2);
    const hist = await env.api(`/api/v1/record-history?id=${encodeURIComponent(rdRec.data.id)}`, undefined, env.tokens.dev);
    assert.equal(hist.status, 200);
    assert.equal(hist.data.revisions.length, 1);

    // Revoking dev's rd grant immediately removes rdRec from dev's recall
    await env.api('/api/v1/admin/tags', {
      action: 'grant', user_id: env.users.dev.id, tag_id: 'rd', role: 'none',
    }, env.tokens.owner);
    const devAfterRevoke = await env.api('/api/v1/search', {query: '营收'}, env.tokens.dev);
    assert.equal(devAfterRevoke.data.records.length, 0);

    // Disabling hq-exec tag revokes execRec even for owner until re-enabled
    await env.api('/api/v1/admin/tags', {
      action: 'tag', id: 'hq-exec', active: false,
    }, env.tokens.owner);
    const ownerAfterDisable = await env.api('/api/v1/search', {query: '营收'}, env.tokens.owner);
    assert.ok(!ownerAfterDisable.data.records.some(r => r.id === execRec.data.id));
  } finally {
    await env.close();
  }
});

test('MCP unified tag recall, save with access_tags/topic_tags, and get_records without scope_id', async () => {
  const env = await setupUnifiedEnv();
  try {
    await env.api('/api/v1/admin/tags', {action: 'tag', tenant_id: env.tenant.id, id: 'hq-exec', name: '高管机密', sensitive: true}, env.tokens.owner);
    await env.api('/api/v1/admin/tags', {action: 'tag', tenant_id: env.tenant.id, id: 'rd', name: '研发', sensitive: false}, env.tokens.owner);
    await env.api('/api/v1/admin/tags', {action: 'grant', user_id: env.users.dev.id, tag_id: 'rd', role: 'writer'}, env.tokens.owner);

    const ownerMcp = issueMcpToken(env.auth, {email: 'owner@example.test', label: 'WorkBuddy-Owner'}).token;
    const devMcp = issueMcpToken(env.auth, {email: 'dev@example.test', label: 'WorkBuddy-Dev'}).token;

    // knowledge_scopes returns unified access_tags and scopes
    const scopesRes = await env.mcp(ownerMcp, 'tools/call', {name: 'knowledge_scopes', arguments: {}}, 1);
    assert.equal(scopesRes.payload.unified, true);
    assert.ok(scopesRes.payload.access_tags.some(t => t.id === 'hq-exec'));
    assert.ok(scopesRes.payload.access_tags.some(t => t.id === 'rd'));

    // MCP knowledge_save with explicit access_tags and topic_tags
    const savedExec = await env.mcp(ownerMcp, 'tools/call', {
      name: 'knowledge_save',
      arguments: {
        text: '测试品牌12月16日双店经营日报：东区一店实收3.2万，西区二店实收2.6万。',
        access_tags: ['hq-exec'],
        topic_tags: ['经营日报', '测试品牌'],
        idempotency_key: 'mcp-exec-1',
      },
    }, 2);
    assert.equal(savedExec.payload.saved, true);
    assert.deepEqual(savedExec.payload.record.access_tags.map(t => t.id), ['hq-exec']);
    assert.deepEqual([...savedExec.payload.record.topic_tags].sort(), ['经营日报', '测试品牌'].sort());

    const savedRd = await env.mcp(devMcp, 'tools/call', {
      name: 'knowledge_save',
      arguments: {
        text: '测试品牌小程序12月16日发布v1.6.2，修复盘点草稿恢复问题。',
        access_tags: ['rd'],
        topic_tags: ['研发', '测试品牌'],
        idempotency_key: 'mcp-rd-1',
      },
    }, 3);
    assert.equal(savedRd.payload.saved, true);

    // Owner MCP search finds BOTH in one unified call!
    const ownerHit = await env.mcp(ownerMcp, 'tools/call', {
      name: 'knowledge_search',
      arguments: {query: '测试品牌 12月16日'},
    }, 4);
    assert.equal(ownerHit.payload.unified, true);
    const ownerRecIds = ownerHit.payload.records.map(r => r.id);
    assert.ok(ownerRecIds.includes(savedExec.payload.record.id));
    assert.ok(ownerRecIds.includes(savedRd.payload.record.id));

    // Topic filter in MCP search
    const ownerOpsOnly = await env.mcp(ownerMcp, 'tools/call', {
      name: 'knowledge_search',
      arguments: {query: '测试品牌', topic_tags: ['经营日报']},
    }, 5);
    assert.deepEqual(ownerOpsOnly.payload.records.map(r => r.id), [savedExec.payload.record.id]);

    // Dev MCP search sees ONLY rd record, never exec record
    const devHit = await env.mcp(devMcp, 'tools/call', {
      name: 'knowledge_search',
      arguments: {query: '测试品牌 12月16日'},
    }, 6);
    assert.deepEqual(devHit.payload.records.map(r => r.id), [savedRd.payload.record.id]);

    // MCP knowledge_get_records works WITHOUT scope_id and enforces ACL
    const devExpand = await env.mcp(devMcp, 'tools/call', {
      name: 'knowledge_get_records',
      arguments: {ids: [savedRd.payload.record.id, savedExec.payload.record.id]},
    }, 7);
    assert.deepEqual(devExpand.payload.records.map(r => r.id), [savedRd.payload.record.id]);
    assert.deepEqual(devExpand.payload.unavailable_ids, [savedExec.payload.record.id]);
  } finally {
    await env.close();
  }
});

test('CurrentKnowledge unified tag recall isolates facts by access_tags and keeps factless SOPs searchable', async () => {
  const fakeModel = async (_system, rawInput) => {
    const input = typeof rawInput === 'string' ? JSON.parse(rawInput) : rawInput;
    if (input?.task === 'knowledge-verify-facts') {
      return JSON.stringify({valid: (input.facts ?? []).map(f => f.index)});
    }
    const text = String(input?.text ?? '');
    if (text.includes('标准开业SOP')) {
      return JSON.stringify({facts: []});
    }
    if (text.includes('门店保底目标30万元')) {
      return JSON.stringify({facts: [{subject: '东区一店', field: '月度营收目标', qualifier: '常规', value: '30万元'}]});
    }
    if (text.includes('高管内部利润目标')) {
      return JSON.stringify({facts: [{subject: '东区一店', field: '月度营收目标', qualifier: '常规', value: '45万元（高管内控）'}]});
    }
    return JSON.stringify({facts: []});
  };

  const env = await setupUnifiedEnv({currentKnowledge: true, model: fakeModel});
  try {
    await env.api('/api/v1/admin/tags', {action: 'tag', tenant_id: env.tenant.id, id: 'hq-exec', name: '高管机密', sensitive: true}, env.tokens.owner);

    const staffRec = await env.api('/api/v1/records', {
      text: '东区一店月度营收目标：门店保底目标30万元。',
      access_tags: [scopeTagId(env.scopes.s1Staff.id)],
      topic_tags: ['目标'],
      idempotency_key: 'ck-staff-1',
    }, env.tokens.owner);

    const sopRec = await env.api('/api/v1/records', {
      text: '东区一店标准开业SOP：每日9点检查水电煤气与冰柜温度，完成开档签到。',
      access_tags: [scopeTagId(env.scopes.s1Staff.id)],
      topic_tags: ['SOP'],
      idempotency_key: 'ck-sop-1',
    }, env.tokens.owner);

    const execRec = await env.api('/api/v1/records', {
      text: '东区一店高管内部利润目标：月度营收目标调高至45万元（高管内控）。',
      access_tags: ['hq-exec'],
      topic_tags: ['目标', '机密'],
      idempotency_key: 'ck-exec-1',
    }, env.tokens.owner);

    // Wait for background CurrentKnowledge worker to finish processing all 3 records
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const pending = env.store.db.prepare('SELECT COUNT(*) AS c FROM knowledge_records WHERE done=0').get().c;
      if (pending === 0) break;
      await new Promise(r => setTimeout(r, 50));
    }
    assert.equal(env.store.db.prepare('SELECT COUNT(*) AS c FROM knowledge_records WHERE done=0').get().c, 0);

    // Staff searches '东区一店 月度营收目标' -> sees 30万 (exec fact NEVER overrides or leaks to staff!)
    const staffRes = await env.api('/api/v1/search', {query: '东区一店 月度营收目标'}, env.tokens.staff1);
    assert.equal(staffRes.data.records[0].id, staffRec.data.id);
    assert.match(staffRes.data.records[0].text, /30万元/);
    assert.ok(!staffRes.data.records.some(r => r.id === execRec.data.id));
    assert.ok(!staffRes.data.records.some(r => r.text.includes('45万元')));

    // Staff searches '冰柜温度' -> factless done=1 SOP doc is still searchable!
    const sopRes = await env.api('/api/v1/search', {query: '冰柜温度'}, env.tokens.staff1);
    assert.ok(sopRes.data.records.some(r => r.id === sopRec.data.id));

    // Owner searches '东区一店 月度营收目标' -> sees latest superseded effective fact (45万元) and NOT superseded 30万!
    const ownerRes = await env.api('/api/v1/search', {query: '东区一店 月度营收目标'}, env.tokens.owner);
    assert.equal(ownerRes.data.records[0].id, execRec.data.id);
    assert.match(ownerRes.data.records[0].text, /45万元/);
    assert.ok(!ownerRes.data.records.some(r => r.id === staffRec.data.id));
  } finally {
    await env.close();
  }
});

test('Brand-capped channel app cannot read custom company tags, auto-suggest never selects sensitive tags, and member removal revokes tag grants', async () => {
  const env = await setupUnifiedEnv();
  const prevSecret = process.env.TEST_BRAND_BRIDGE_SECRET;
  process.env.TEST_BRAND_BRIDGE_SECRET = 'brand-bridge-secret-1234567890-abcdef';
  try {
    await env.api('/api/v1/admin/tags', {action: 'tag', tenant_id: env.tenant.id, id: 'hq-exec', name: '高管机密', sensitive: true}, env.tokens.owner);
    await env.api('/api/v1/admin/tags', {action: 'tag', tenant_id: env.tenant.id, id: 'rd', name: '研发', sensitive: false}, env.tokens.owner);
    await env.api('/api/v1/admin/tags', {action: 'grant', user_id: env.users.dev.id, tag_id: 'rd', role: 'writer'}, env.tokens.owner);

    const execRec = await env.api('/api/v1/records', {
      text: '绝密财务分红方案：年度分红比例为35%。',
      access_tags: ['hq-exec'],
      idempotency_key: 'sec-exec-1',
    }, env.tokens.owner);

    // Auto-suggest save without access_tags/scope_id NEVER picks sensitive 'hq-exec'
    const autoSaved = await env.api('/api/v1/records', {
      text: '今天关于绝密高管机密的讨论纪要。',
      idempotency_key: 'sec-auto-1',
    }, env.tokens.owner);
    assert.equal(autoSaved.status, 200);
    assert.ok(!autoSaved.data.access_tags.some(t => t.id === 'hq-exec'));

    // Register a brand-capped channel app and bind owner to it
    const app = await env.api('/api/v1/admin/channels', {
      action: 'app', tenant_id: env.tenant.id, brand_id: env.brand.id, name: '品牌小程序入口',
      channel: 'wecom', secret_env: 'TEST_BRAND_BRIDGE_SECRET', enabled: true,
    }, env.tokens.owner);
    assert.equal(app.status, 200);
    const bind = await env.api('/api/v1/admin/channels', {
      action: 'binding', app_id: app.data.id, user_id: env.users.owner.id, external_id: 'owner-brand-ext', verified: true,
    }, env.tokens.owner);
    assert.equal(bind.status, 200);

    const bridged = await env.api(`/api/v1/channels/${app.data.id}/bridge`, {external_id: 'owner-brand-ext'}, process.env.TEST_BRAND_BRIDGE_SECRET);
    assert.equal(bridged.status, 200);
    const brandToken = bridged.data.token;

    // Even owner via brand-capped app CANNOT see company-wide custom tag 'hq-exec'
    const brandSearch = await env.api('/api/v1/search', {query: '分红比例'}, brandToken);
    assert.equal(brandSearch.status, 200);
    assert.ok(!brandSearch.data.records.some(r => r.id === execRec.data.id));
    assert.equal((await env.api('/api/v1/search', {query: '分红', access_tags: ['hq-exec']}, brandToken)).status, 403);

    // Removing dev from company revokes custom tag grants even if re-added later
    await env.api('/api/v1/admin/organization', {
      action: 'member', tenant_id: env.tenant.id, user_id: env.users.dev.id, role: 'member', active: false,
    }, env.tokens.owner);
    const remainingGrants = env.store.db.prepare('SELECT * FROM kb_user_tag_grants WHERE user_id=?').all(env.users.dev.id);
    assert.equal(remainingGrants.length, 0);
  } finally {
    if (prevSecret === undefined) delete process.env.TEST_BRAND_BRIDGE_SECRET;
    else process.env.TEST_BRAND_BRIDGE_SECRET = prevSecret;
    await env.close();
  }
});
