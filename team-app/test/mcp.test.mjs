import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../src/store.mjs';
import {Auth} from '../src/auth.mjs';
import {createKnowledgeServer} from '../src/http.mjs';
import {issueMcpToken} from '../src/mcp.mjs';
import {writeScopeWiki, wikiSnapshot} from '../src/wiki.mjs';

async function setupEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'sk-mcp-'));
  const store = new Store(join(dir, 'team.sqlite'));
  const defaultProject = store.defaultProject();
  const auth = new Auth(store, defaultProject);

  const admin = await auth.register({
    name: '管理员',
    email: 'admin@example.test',
    department: '管理',
    reason: '初始化',
    password: 'AdminPassword123!',
  }, true);

  const owner = await auth.register({
    name: '陈老板',
    email: 'owner@example.test',
    department: '总部',
    reason: '公司负责人',
    password: 'OwnerPassword123!',
  });
  auth.manage(admin, {action: 'review', id: owner.id, status: 'approved', note: '核实'});

  const staff1 = await auth.register({
    name: '小李',
    email: 'staff1@example.test',
    department: '一店',
    reason: '一店店员',
    password: 'StaffPassword123!',
  });
  auth.manage(admin, {action: 'review', id: staff1.id, status: 'approved', note: '核实'});

  const pending = await auth.register({
    name: '待审员工',
    email: 'pending@example.test',
    department: '二店',
    reason: '新入职',
    password: 'PendingPassword123!',
  });

  const tenant = auth.organization.manage(admin, {action: 'tenant', name: '示例餐饮'});
  auth.organization.manage(admin, {action: 'member', tenant_id: tenant.id, user_id: owner.id, role: 'owner'});
  auth.organization.manage(admin, {action: 'member', tenant_id: tenant.id, user_id: staff1.id, role: 'member'});
  const brand = auth.organization.manage(admin, {action: 'brand', tenant_id: tenant.id, name: '示例品牌'});
  const store1 = auth.organization.manage(admin, {action: 'store', tenant_id: tenant.id, brand_id: brand.id, name: '一店'});
  const store2 = auth.organization.manage(admin, {action: 'store', tenant_id: tenant.id, brand_id: brand.id, name: '二店'});

  const scope1Staff = auth.organization.manage(admin, {
    action: 'scope', tenant_id: tenant.id, brand_id: brand.id, store_id: store1.id, name: '一店员工协作', level: 'staff',
  });
  const scope2Staff = auth.organization.manage(admin, {
    action: 'scope', tenant_id: tenant.id, brand_id: brand.id, store_id: store2.id, name: '二店员工协作', level: 'staff',
  });
  const scopePublic = auth.organization.manage(admin, {
    action: 'scope', tenant_id: tenant.id, name: '公司公共资料', level: 'staff',
  });
  const scopeExec = auth.organization.manage(admin, {
    action: 'scope', tenant_id: tenant.id, name: '负责人机密资料', level: 'executive',
  });

  auth.organization.manage(admin, {
    action: 'assignment', tenant_id: tenant.id, user_id: staff1.id, brand_id: brand.id, store_id: store1.id, role: 'staff',
  });

  const server = createKnowledgeServer(store, async () => { throw new Error('no model'); }, defaultProject);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  return {
    dir, store, auth, server, baseUrl,
    admin, owner, staff1, pending,
    scopes: {scope1Staff, scope2Staff, scopePublic, scopeExec},
    close: async () => {
      await new Promise(resolve => server.close(resolve));
      store.close();
      rmSync(dir, {recursive: true, force: true});
    },
  };
}

async function rpc(baseUrl, token, body, headers = {}) {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? {Authorization: `Bearer ${token}`} : {}),
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return {status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null};
}

function parseToolPayload(rpcResponse) {
  assert.equal(rpcResponse.status, 200);
  assert.equal(rpcResponse.json.jsonrpc, '2.0');
  assert.equal(rpcResponse.json.result.isError, false);
  return JSON.parse(rpcResponse.json.result.content[0].text);
}

test('MCP Streamable HTTP protocol, auth enforcement, and tool discovery', async () => {
  const env = await setupEnv();
  try {
    // Missing Bearer token -> 401
    const unauth = await rpc(env.baseUrl, '', {jsonrpc: '2.0', id: 1, method: 'initialize'});
    assert.equal(unauth.status, 401);
    assert.match(unauth.headers.get('www-authenticate') ?? '', /Bearer/i);

    // Cookie-only session must NOT authenticate /mcp
    const browserSession = env.auth.session(env.owner.id, '浏览器');
    const cookieOnly = await rpc(env.baseUrl, '', {jsonrpc: '2.0', id: 1, method: 'ping'}, {
      Cookie: `kb_session=${browserSession.token}`,
    });
    assert.equal(cookieOnly.status, 401);

    // GET /mcp -> 405, OPTIONS /mcp -> 204
    const getRes = await fetch(`${env.baseUrl}/mcp`);
    assert.equal(getRes.status, 405);
    const optRes = await fetch(`${env.baseUrl}/mcp`, {method: 'OPTIONS'});
    assert.equal(optRes.status, 204);

    // Issue MCP token for owner
    const issued = issueMcpToken(env.auth, {email: 'owner@example.test', label: 'WorkBuddy 手机协同'});
    assert.equal(issued.email, 'owner@example.test');
    assert.equal(issued.scopes_count, 4);

    // Pending / unknown accounts cannot get MCP tokens
    assert.throws(() => issueMcpToken(env.auth, {email: 'pending@example.test'}), /仅已批准员工/);
    assert.throws(() => issueMcpToken(env.auth, {email: 'missing@example.test'}), /未找到/);

    // Invalid JSON -> 400 parse error
    const badJson = await rpc(env.baseUrl, issued.token, '{not-json');
    assert.equal(badJson.status, 400);
    assert.equal(badJson.json.error.code, -32700);

    // initialize + protocol negotiation + instructions boundary
    const init = await rpc(env.baseUrl, issued.token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {protocolVersion: '2025-03-26', clientInfo: {name: 'WorkBuddy', version: '1.0'}},
    });
    assert.equal(init.status, 200);
    assert.equal(init.json.result.protocolVersion, '2025-03-26');
    assert.equal(init.json.result.serverInfo.name, '胡叨叨知识库');
    assert.equal(init.json.result.serverInfo.title, '胡叨叨知识库');
    assert.match(init.json.result.instructions, /个人偏好/);
    assert.match(init.json.result.instructions, /业务洞察/);

    // notifications/initialized -> 202 empty
    const notif = await rpc(env.baseUrl, issued.token, {jsonrpc: '2.0', method: 'notifications/initialized'});
    assert.equal(notif.status, 202);
    assert.equal(notif.json, null);

    // ping & batch
    const batch = await rpc(env.baseUrl, issued.token, [
      {jsonrpc: '2.0', id: 'p1', method: 'ping'},
      {jsonrpc: '2.0', id: 'u1', method: 'unknown/method'},
    ]);
    assert.equal(batch.status, 200);
    assert.equal(batch.json.length, 2);
    assert.deepEqual(batch.json[0].result, {});
    assert.equal(batch.json[1].error.code, -32601);

    // tools/list returns the 4 lean core knowledge tools by default (no Wiki/state clutter, zero admin tools)
    const listed = await rpc(env.baseUrl, issued.token, {jsonrpc: '2.0', id: 2, method: 'tools/list'});
    assert.equal(listed.status, 200);
    const names = listed.json.result.tools.map(t => t.name);
    assert.deepEqual(names, [
      'knowledge_search',
      'knowledge_get_records',
      'knowledge_save',
      'knowledge_scopes',
    ]);
    const saveTool = listed.json.result.tools.find(t => t.name === 'knowledge_save');
    assert.match(saveTool.description, /何时不要调用/);
    assert.match(saveTool.description, /业务洞察/);

    // Opt-in TEAM_MCP_LEGACY_TOOLS=1 exposes knowledge_state and knowledge_wiki
    const prevLegacy = process.env.TEAM_MCP_LEGACY_TOOLS;
    try {
      process.env.TEAM_MCP_LEGACY_TOOLS = '1';
      const legacyListed = await rpc(env.baseUrl, issued.token, {jsonrpc: '2.0', id: 3, method: 'tools/list'});
      assert.deepEqual(legacyListed.json.result.tools.map(t => t.name), [
        'knowledge_search',
        'knowledge_get_records',
        'knowledge_save',
        'knowledge_scopes',
        'knowledge_state',
        'knowledge_wiki',
      ]);
    } finally {
      if (prevLegacy === undefined) delete process.env.TEAM_MCP_LEGACY_TOOLS;
      else process.env.TEAM_MCP_LEGACY_TOOLS = prevLegacy;
    }

    // DELETE /mcp with valid token -> 204
    const delRes = await fetch(`${env.baseUrl}/mcp`, {
      method: 'DELETE',
      headers: {Authorization: `Bearer ${issued.token}`},
    });
    assert.equal(delRes.status, 204);
  } finally {
    await env.close();
  }
});

test('MCP owner end-to-end save, search, state, get_records, wiki, and store ACL enforcement', async () => {
  const env = await setupEnv();
  const prevWikiDir = process.env.TEAM_WIKI_DIR;
  try {
    const ownerToken = issueMcpToken(env.auth, {email: 'owner@example.test'}).token;
    const staffToken = issueMcpToken(env.auth, {email: 'staff1@example.test'}).token;

    // Owner sees all 4 scopes
    const ownerScopes = parseToolPayload(await rpc(env.baseUrl, ownerToken, {
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'knowledge_scopes', arguments: {}},
    }));
    assert.equal(ownerScopes.scopes.length, 4);

    // Auto-route save for 一店 & 二店 with idempotency
    const save1 = parseToolPayload(await rpc(env.baseUrl, ownerToken, {
      jsonrpc: '2.0', id: 2, method: 'tools/call',
      params: {
        name: 'knowledge_save',
        arguments: {
          text: '一店高峰期备货经验：周末早班提前 40 分钟预热烤箱可减少排队。',
          idempotency_key: 'mcp-save-store1-1',
        },
      },
    }));
    assert.equal(save1.saved, true);
    assert.equal(save1.record.scope_id, env.scopes.scope1Staff.id);
    assert.equal(save1.scope_reason, 'content');

    // Retrying same idempotency_key returns same record without duplicating
    const save1Retry = parseToolPayload(await rpc(env.baseUrl, ownerToken, {
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: {
        name: 'knowledge_save',
        arguments: {
          text: '一店高峰期备货经验：周末早班提前 40 分钟预热烤箱可减少排队。',
          idempotency_key: 'mcp-save-store1-1',
        },
      },
    }));
    assert.equal(save1Retry.record.id, save1.record.id);

    const save2 = parseToolPayload(await rpc(env.baseUrl, ownerToken, {
      jsonrpc: '2.0', id: 4, method: 'tools/call',
      params: {
        name: 'knowledge_save',
        arguments: {
          text: '二店冷柜压缩机异响，已报修供应商周四上门。',
          idempotency_key: 'mcp-save-store2-1',
        },
      },
    }));
    assert.equal(save2.record.scope_id, env.scopes.scope2Staff.id);

    // Owner searches across all scopes and finds both stores (compact JSON, no duplicate results)
    const ownerSearchRpc = await rpc(env.baseUrl, ownerToken, {
      jsonrpc: '2.0', id: 5, method: 'tools/call',
      params: {name: 'knowledge_search', arguments: {query: '冷柜 烤箱'}},
    });
    assert.ok(!ownerSearchRpc.json.result.content[0].text.includes('\n  '));
    const ownerSearch = parseToolPayload(ownerSearchRpc);
    assert.equal(ownerSearch.results, undefined);
    const ownerHitIds = ownerSearch.records.map(rec => rec.id);
    assert.ok(ownerHitIds.includes(save1.record.id));
    assert.ok(ownerHitIds.includes(save2.record.id));
    // Short records are returned in full without truncation
    assert.equal(ownerSearch.records.find(rec => rec.id === save1.record.id).truncated, undefined);

    // get_records expands full text
    const expanded = parseToolPayload(await rpc(env.baseUrl, ownerToken, {
      jsonrpc: '2.0', id: 6, method: 'tools/call',
      params: {
        name: 'knowledge_get_records',
        arguments: {scope_id: env.scopes.scope1Staff.id, ids: [save1.record.id]},
      },
    }));
    assert.equal(expanded.records.length, 1);
    assert.match(expanded.records[0].text, /预热烤箱/);

    // state returns confirmed items
    env.store.add(env.owner, env.scopes.scope2Staff.id, {
      text: '登记二店冷柜维修事项',
      changes: [{title: '二店冷柜维修', status: 'open', owner: '王师傅'}],
      idempotency: 'item-seed-1',
    });
    const state = parseToolPayload(await rpc(env.baseUrl, ownerToken, {
      jsonrpc: '2.0', id: 7, method: 'tools/call',
      params: {name: 'knowledge_state', arguments: {scope_ids: [env.scopes.scope2Staff.id]}},
    }));
    assert.equal(state.results[0].items.length, 1);
    assert.equal(state.results[0].items[0].title, '二店冷柜维修');

    // wiki lookup returns compiled page with verified source
    const wikiDir = join(env.dir, 'wiki');
    process.env.TEAM_WIKI_DIR = wikiDir;
    const scope1Rows = env.store.records(env.owner, env.scopes.scope1Staff.id);
    await writeScopeWiki(wikiDir, env.scopes.scope1Staff.id, wikiSnapshot(scope1Rows), [{
      title: '一店高峰期SOP',
      text: `- 周末早班提前 40 分钟预热烤箱 [^${save1.record.id.slice(0, 8)}]`,
    }]);
    const wikiRes = parseToolPayload(await rpc(env.baseUrl, ownerToken, {
      jsonrpc: '2.0', id: 8, method: 'tools/call',
      params: {name: 'knowledge_wiki', arguments: {query: '预热烤箱'}},
    }));
    assert.equal(wikiRes.pages.length, 1);
    assert.equal(wikiRes.pages[0].sources[0].id, save1.record.id);

    // Store staff ACL: staff1 only sees 一店员工协作 + 公司公共资料, cannot see or write 二店
    const staffScopes = parseToolPayload(await rpc(env.baseUrl, staffToken, {
      jsonrpc: '2.0', id: 9, method: 'tools/call', params: {name: 'knowledge_scopes', arguments: {}},
    }));
    assert.deepEqual(staffScopes.scopes.map(s => s.id).sort(), [env.scopes.scope1Staff.id, env.scopes.scopePublic.id].sort());

    const staffSearch = parseToolPayload(await rpc(env.baseUrl, staffToken, {
      jsonrpc: '2.0', id: 10, method: 'tools/call',
      params: {name: 'knowledge_search', arguments: {query: '冷柜'}},
    }));
    const staffHitIds = staffSearch.records.map(rec => rec.id);
    assert.ok(!staffHitIds.includes(save2.record.id));

    const staffCrossStore = await rpc(env.baseUrl, staffToken, {
      jsonrpc: '2.0', id: 11, method: 'tools/call',
      params: {
        name: 'knowledge_save',
        arguments: {scope_id: env.scopes.scope2Staff.id, text: '尝试越权写入二店'},
      },
    });
    assert.equal(staffCrossStore.status, 200);
    assert.equal(staffCrossStore.json.result.isError, true);
    assert.match(staffCrossStore.json.result.content[0].text, /无此范围的操作权限/);

    // Revoking session immediately invalidates MCP token (401)
    const sessionRow = env.auth.db.prepare('SELECT hash FROM auth_sessions WHERE user_id=?').get(env.staff1.id);
    env.auth.manage(env.admin, {action: 'revoke', id: sessionRow.hash});
    const afterRevoke = await rpc(env.baseUrl, staffToken, {jsonrpc: '2.0', id: 12, method: 'ping'});
    assert.equal(afterRevoke.status, 401);
  } finally {
    if (prevWikiDir === undefined) delete process.env.TEAM_WIKI_DIR;
    else process.env.TEAM_WIKI_DIR = prevWikiDir;
    await env.close();
  }
});

test('MCP knowledge_search defaults to keyword-centered snippets for long docs and supports full-text modes', async () => {
  const env = await setupEnv();
  try {
    const ownerToken = issueMcpToken(env.auth, {email: 'owner@example.test'}).token;
    const prefix = '一店日常巡检记录背景说明。'.repeat(60);
    const middle = '【关键指标】周六午市招牌肥牛锅售出 186 份，退单率降至 0.4%，后厨出餐均时 6.5 分钟。';
    const suffix = '附注：常规清洁与物料盘点按标准班次执行。'.repeat(60);
    const longDoc = `${prefix}\n${middle}\n${suffix}`;
    assert.ok(longDoc.length > 1500);

    const saved = parseToolPayload(await rpc(env.baseUrl, ownerToken, {
      jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: {
        name: 'knowledge_save',
        arguments: {text: longDoc, idempotency_key: 'mcp-long-doc-1'},
      },
    }));

    // 1. Default search returns a compact snippet centered around the matched term
    const snippetRes = parseToolPayload(await rpc(env.baseUrl, ownerToken, {
      jsonrpc: '2.0', id: 2, method: 'tools/call',
      params: {name: 'knowledge_search', arguments: {query: '肥牛锅 退单率'}},
    }));
    assert.equal(snippetRes.records.length, 1);
    const hit = snippetRes.records[0];
    assert.equal(hit.id, saved.record.id);
    assert.equal(hit.truncated, true);
    assert.equal(hit.text_length, longDoc.length);
    assert.equal(snippetRes.coverage.snippet_mode, true);
    assert.equal(snippetRes.coverage.limit, 8);
    assert.ok(hit.text.includes('招牌肥牛锅'));
    assert.ok(hit.text.length < 430);

    // 2. include_full_text: true returns complete original text in one shot
    const fullSearchRes = parseToolPayload(await rpc(env.baseUrl, ownerToken, {
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: {name: 'knowledge_search', arguments: {query: '肥牛锅 退单率', include_full_text: true}},
    }));
    assert.equal(fullSearchRes.records.length, 1);
    assert.equal(fullSearchRes.records[0].truncated, undefined);
    assert.equal(fullSearchRes.records[0].text, longDoc);

    // 3. knowledge_get_records expands the full original text by ID
    const expanded = parseToolPayload(await rpc(env.baseUrl, ownerToken, {
      jsonrpc: '2.0', id: 4, method: 'tools/call',
      params: {name: 'knowledge_get_records', arguments: {ids: [saved.record.id]}},
    }));
    assert.equal(expanded.records.length, 1);
    assert.equal(expanded.records[0].text, longDoc);
  } finally {
    await env.close();
  }
});
