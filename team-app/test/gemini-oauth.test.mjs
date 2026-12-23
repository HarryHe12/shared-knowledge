import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Store} from '../src/store.mjs';
import {Auth} from '../src/auth.mjs';
import {createKnowledgeServer} from '../src/http.mjs';

const issuer = 'https://kb.example.test';
const redirect = 'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-123-kb_example_test';
const verifier = 'a'.repeat(64);
const challenge = createHash('sha256').update(verifier).digest('base64url');
const resource = issuer + '/mcp/gemini';

async function setup(t, enabled = true) {
  const store = new Store(':memory:');
  const project = store.defaultProject();
  const auth = new Auth(store, project);
  const admin = await auth.register({name:'演示',email:'sample@example.test',password:'example only 123',department:'测试',reason:'验证'},true);
  auth.manage(admin, {action:'grant',id:admin.id,scope:project.id,role:'writer'});
  store.add(admin, project.id, {text:'蓝色冷柜周五检修',changes:[],idempotency:'fixture-1'});
  const session = auth.session(admin.id, '浏览器');
  const server = createKnowledgeServer(store, null, project, {geminiUrl: enabled ? issuer : null});
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(async () => {await new Promise(resolve => server.close(resolve)); store.close();});
  const request = (path, opts) => fetch('http://127.0.0.1:' + server.address().port + path,opts);
  const json = (path, data, headers = {}) => request(path, {method:'POST', headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(data)});
  const form = (params, headers = {}, path = '/oauth/token') => request(path,{method:'POST',headers,body:new URLSearchParams(params)});
  const rpc = (token, method, params = {}, path = '/mcp/gemini') => json(path, {jsonrpc:'2.0',id:1,method,params},{Authorization:'Bearer '+token});
  const register = (method = 'none', uri = redirect) => json('/oauth/register',{redirect_uris:[uri],token_endpoint_auth_method:method});
  const consent = (url, allow = true, origin = issuer) => json(url,{user_id:admin.id,allow},{Origin:origin,Cookie:'kb_session='+session.token});
  async function flow(method) {
    const response = await register(method);
    assert.equal(response.status,201);
    const client = await response.json();
    const query = {response_type:'code',client_id:client.client_id,redirect_uri:redirect,state:'test + state',
      code_challenge:challenge,code_challenge_method:'S256',resource,scope:'knowledge.read'};
    const url = '/oauth/authorize?' + new URLSearchParams(query);
    const result = await consent(url);
    assert.equal(result.status,200);
    const next = new URL((await result.json()).redirect);
    assert.equal(next.origin+next.pathname,redirect);
    assert.equal(next.searchParams.get('state'),query.state);
    const params = {grant_type:'authorization_code',code:next.searchParams.get('code'),redirect_uri:redirect,
      client_id:client.client_id,code_verifier:verifier,resource};
    return {url, params, client};
  }
  return {request, rpc, register, json, consent, flow, form, auth, admin, session, project, store};
}

test('OAuth discovery is opt-in and advertises only the HTTPS read-only resource',async t=>{
  const off = await setup(t,false);
  assert.equal((await off.request('/.well-known/oauth-authorization-server')).status,404);
  assert.equal((await off.rpc('invalid','initialize')).status,404);
  const {rpc,request} = await setup(t);
  const response = await rpc('invalid','initialize');
  assert.equal(response.status,401);
  assert.ok(response.headers.get('www-authenticate').includes(issuer+'/.well-known/oauth-protected-resource/mcp/gemini'));
  for (const suffix of ['', '/mcp/gemini']) {
    const metadata = await (await request('/.well-known/oauth-protected-resource'+suffix)).json();
    assert.equal(metadata.resource,resource);
    assert.equal(metadata.resource_name,'胡叨叨知识库');
    assert.deepEqual(metadata.authorization_servers,[issuer]);
    assert.deepEqual(metadata.scopes_supported,['knowledge.read']);
  }
  const server = await (await request('/.well-known/oauth-authorization-server')).json();
  assert.equal(server.registration_endpoint,issuer+'/oauth/register');
  assert.deepEqual(server.code_challenge_methods_supported,['S256']);
});

test('OAuth consent validates callback, user, browser origin, PKCE, client and single use',async t=>{
  const {register,request,flow,form,consent,json} = await setup(t);
  for (const uri of ['http://oauth-redirect.googleusercontent.com/r/foo',redirect+'?next=evil',redirect+'/../foo',
    'https://oauth-redirect.googleusercontent.com.example.test/r/evil']) {
    assert.equal((await register('none',uri)).status,400);
  }
  const {url,params,client} = await flow('client_secret_basic');
  const page = await request(url);
  assert.match(page.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  const pageText = await page.text();
  assert.match(pageText,/胡叨叨知识库/);
  assert.match(pageText,/允许只读访问/);
  assert.equal((await request(url+'&state=double')).status,400);
  assert.equal((await request(url.replace('S256','plain'))).status,400);
  assert.equal((await request(url.replace('knowledge.read','knowledge.write'))).status,400);
  assert.equal((await consent(url,true,'https://other.example.test')).status,403);
  assert.equal((await json(url,{allow:true},{Origin:issuer})).status,403);
  const denied = new URL((await (await consent(url,false)).json()).redirect);
  assert.equal(denied.searchParams.get('error'),'access_denied');
  assert.ok(!denied.searchParams.has('code'));
  assert.equal((await form(params)).status,401);
  const headers = {Authorization:'Basic '+Buffer.from(client.client_id+':'+client.client_secret).toString('base64')};
  for (const bad of [{code_verifier:'b'.repeat(64)},{resource:issuer+'/mcp'},{redirect_uri:redirect+'x'}]) {
    assert.equal((await form({...params,...bad},headers)).status,400);
  }
  assert.equal((await form(params,headers)).status,200);
  assert.equal((await form(params,headers)).status,400);
});

test('Even for an administrator with writer rights Gemini reads evidence only, never writes or calls management',async t=>{
  const {session,rpc,request,flow,form,auth,project,admin,store} = await setup(t);
  const {params} = await flow();
  const {access_token:token,refresh_token:refresh} = await (await form(params)).json();
  assert.ok(token && refresh);
  assert.equal((await rpc(session.token,'initialize')).status,401);
  assert.equal((await rpc(token,'initialize',{},'/mcp')).status,401);
  assert.equal((await rpc(refresh,'initialize')).status,401);
  assert.equal((await request('/api/admin',{headers:{Authorization:'Bearer '+token}})).status,403);
  const call = async (name,args={}) => (await (await rpc(token,'tools/call',{name,arguments:args})).json());
  const init = await (await rpc(token,'initialize',{protocolVersion:'2025-11-25'})).json();
  assert.equal(init.result.protocolVersion,'2025-11-25');
  const {result:{tools}} = await (await rpc(token,'tools/list')).json();
  assert.deepEqual(tools.map(tool=>tool.name).sort(),['knowledge_get_records','knowledge_scopes','knowledge_search']);
  assert.ok(tools.every(tool=>tool.annotations.readOnlyHint));
  assert.equal(JSON.parse((await call('knowledge_scopes')).result.content[0].text).scopes[0].role,'reader');
  assert.match((await call('knowledge_search',{query:'蓝色冷柜'})).result.content[0].text,/蓝色冷柜周五检修/);
  const count = () => store.db.prepare('SELECT COUNT(*) AS n FROM records').get().n;
  const before = count();
  assert.equal((await call('knowledge_save',{text:'不能写入',scope_id:project.id})).error.code,-32602);
  assert.equal(count(),before);
  auth.manage(admin,{action:'grant',id:admin.id,role:'none',scope:project.id});
  assert.equal((await call('knowledge_search',{query:'冷柜',scope_ids:[project.id]})).result.isError,true);
});

test('Refresh rotates access token while preserving refresh token for retries, client binding and both ways of revoking apply immediately',async t=>{
  const {rpc,flow,form,auth,admin} = await setup(t);
  for (const action of ['admin','oauth']) {
    const {params} = await flow();
    const first = await (await form(params)).json();
    assert.equal(first.expires_in,28800);
    const renew = {grant_type:'refresh_token',client_id:params.client_id,refresh_token:first.refresh_token};
    assert.equal((await form({...renew,client_id:(await flow()).params.client_id})).status,400);
    const second = await (await form(renew)).json();
    assert.equal(second.refresh_token,first.refresh_token);
    assert.equal(second.expires_in,28800);
    assert.equal((await rpc(first.access_token,'ping')).status,401);
    assert.equal((await rpc(second.access_token,'ping')).status,200);
    const retryRes = await form(renew);
    assert.equal(retryRes.status,200);
    const third = await retryRes.json();
    assert.equal(third.refresh_token,first.refresh_token);
    assert.notEqual(third.access_token,second.access_token);
    assert.equal((await rpc(second.access_token,'ping')).status,401);
    assert.equal((await rpc(third.access_token,'ping')).status,200);
    if (action === 'admin') {
      const device = auth.overview(admin).sessions.find(s=>s.device.includes('Gemini'));
      auth.manage(admin,{action:'revoke',id:device.hash});
    } else {
      assert.equal((await form({client_id:params.client_id,token:third.refresh_token},{},'/oauth/revoke')).status,200);
    }
    assert.equal((await rpc(third.access_token,'ping')).status,401);
    assert.equal((await form({...renew,refresh_token:third.refresh_token})).status,400);
  }
});

test('Expired codes and tokens stop working, a confidential client must supply its own secret',async t=>{
  const {flow,form,rpc,store} = await setup(t);
  const old = await flow('client_secret_post');
  store.db.exec('UPDATE gemini_codes SET expires=0');
  assert.equal((await form({...old.params,client_secret:old.client.client_secret})).status,400);
  const {params,client} = await flow('client_secret_post');
  assert.equal((await form({...params,client_secret:old.client.client_secret})).status,401);
  const {access_token,refresh_token} = await (await form({...params,client_secret:client.client_secret})).json();
  assert.equal((await rpc(access_token,'ping')).status,200);
  store.db.exec('UPDATE gemini_grants SET expires=0');
  assert.equal((await rpc(access_token,'ping')).status,401);
  store.db.exec('UPDATE auth_sessions SET hard_expires=0');
  assert.equal((await form({grant_type:'refresh_token',refresh_token,client_id:params.client_id,client_secret:client.client_secret})).status,400);
});

test('Alias endpoint /mcp/hudaodao advertises its own resource metadata and serves read-only MCP',async t=>{
  const {rpc,request,flow,form} = await setup(t);
  const aliasResource = issuer + '/mcp/hudaodao';
  const unauth = await rpc('invalid','initialize',{},'/mcp/hudaodao');
  assert.equal(unauth.status,401);
  assert.ok(unauth.headers.get('www-authenticate').includes(issuer+'/.well-known/oauth-protected-resource/mcp/hudaodao'));
  const metadata = await (await request('/.well-known/oauth-protected-resource/mcp/hudaodao')).json();
  assert.equal(metadata.resource,aliasResource);
  assert.equal(metadata.resource_name,'胡叨叨知识库');
  const {params} = await flow();
  const {access_token} = await (await form({...params,resource:aliasResource})).json();
  const init = await (await rpc(access_token,'initialize',{protocolVersion:'2025-11-25'},'/mcp/hudaodao')).json();
  assert.equal(init.result.serverInfo.name,'胡叨叨知识库');
  assert.equal(init.result.serverInfo.title,'胡叨叨知识库');
});

test('OAuth authorize and token accept Gemini client extra UI scopes when knowledge.read is included',async t=>{
  const {request,flow,form} = await setup(t);
  const multiScope = 'ACCESS_VIEW_MANAGE_MCP_CONTENT SHARE_THROUGH_MCP_CONVERSATION_INFO TRIGGER_TOOLS_AND_FUNCTION knowledge.read';
  const {url,params} = await flow();
  const multiUrl = url.replace('scope=knowledge.read','scope=' + encodeURIComponent(multiScope));
  assert.equal((await request(multiUrl)).status,200);
  const badUrl = url.replace('scope=knowledge.read','scope=knowledge.write');
  assert.equal((await request(badUrl)).status,400);
  const exchanged = await (await form({...params,scope:multiScope})).json();
  assert.equal(exchanged.scope,'knowledge.read');
});
