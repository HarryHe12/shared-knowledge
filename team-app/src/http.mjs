import {Auth} from './auth.mjs';
import {authPage} from './auth-page.mjs';
import {createServer} from 'node:http';
import {extractDraft} from './extract-draft.mjs';
import {ask} from './query-loop.mjs';
import {searchRecords,getRecords,getState} from './evidence.mjs';
import {Channels} from './channels.mjs';
import {ChatService} from './chat.mjs';
import {versionedHttp} from './versioned-http.mjs';
import {WeComGroupSearch} from './wecom-group.mjs';
import {organizationPage} from './organization-page.mjs';
import {Onboarding} from './onboarding.mjs';
import {OnboardingPage} from './onboarding-page.mjs';
import {kbPage} from './kb-page.mjs';
import {CurrentKnowledge, setKnowledgeReadMode} from './current-knowledge.mjs';
import {startKnowledgeWorkers} from './knowledge-wiki.mjs';
import {geminiOAuth} from './gemini-oauth.mjs';
import {mcpHttp} from './mcp.mjs';
import {TagService} from './tags.mjs';
import {AutoTagger, startAutoTagWorker} from './auto-tagging.mjs';

function createChannelServices(store, model, auth, groupFetch) {
 const channels = new Channels(store, auth);
 const tags = new TagService(store, auth, channels);
 store.tags = tags;
 const autoTagger = new AutoTagger(store, tags);
 store.autoTagger = autoTagger;
 const chat = new ChatService(store, model, auth);
 const groupSearch = new WeComGroupSearch(store, channels, chat, groupFetch);
 return {channels, tags, autoTagger, chat, groupSearch};
}

export function createKnowledgeServer(store, model, project, {authRequired = true, legacyAsk = false, allowLegacyTokens = false, currentKnowledge = false, autoTopicTags = false, geminiUrl = process.env.TEAM_GEMINI_OAUTH === '1' ? process.env.TEAM_PUBLIC_URL : null, groupFetch} = {}) {
 const auth=new Auth(store,project),defaultProject=project;
 const {channels, tags, autoTagger, chat, groupSearch} = createChannelServices(store, model, auth, groupFetch);
 const onboarding=new Onboarding(store,auth);
 const gemini=geminiOAuth(auth, authRequired ? geminiUrl : null);
 const attempts=new Map();
 const localUser = authRequired ? null : store.localValidationUser(project.id);
 const knowledge=currentKnowledge?new CurrentKnowledge(store,{serving:currentKnowledge===true}):null;
 setKnowledgeReadMode(store.db,currentKnowledge===true);
 store.knowledge=currentKnowledge===true?knowledge:null;
 const server=createServer(async(req,res)=>{
  const send=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value));};
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  try {
   const url=new URL(req.url,'http://localhost');
   if(req.method==='GET'&&['/account','/admin','/organization','/join','/approvals','/kb'].includes(url.pathname)){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",'Referrer-Policy':'no-referrer'});return res.end(['/join','/approvals'].includes(url.pathname)?OnboardingPage:url.pathname==='/organization'?organizationPage:url.pathname==='/kb'?kbPage:authPage);}
   if(await gemini?.handle(req,res,url,send))return;
   if(await mcpHttp({req,res,url,send,store,auth,channels,tags,chat,knowledge,gemini}))return;
   if(!url.pathname.startsWith('/api/'))return send(404,{error:'请使用 Skill 或 /account'});
   let project=defaultProject;
   const bearer=(req.headers.authorization??'').replace(/^Bearer /,'');
   const cookie=/kb_session=([A-Za-z0-9_-]+)/.exec(req.headers.cookie??'')?.[1];
   let sessionUser=auth.user(bearer||cookie);
   let user=sessionUser ?? (allowLegacyTokens?store.authenticate(bearer):null) ?? (authRequired?null:localUser);
   if(req.headers.origin&&req.headers.origin!==(process.env.TEAM_PUBLIC_URL?new URL(process.env.TEAM_PUBLIC_URL).origin:`http://${req.headers.host}`))return send(403,{error:'来源不允许'});

   let input={};
   if(req.method==='POST'){
    const maxBytes=['/api/v1/documents/parse','/api/v1/documents/import'].includes(url.pathname)?15000000:100000;
    const chunks=[];let size=0;
    for await(const chunk of req){size+=chunk.length;if(size>maxBytes)throw Object.assign(new Error('请求过大'),{status:413});chunks.push(chunk);}
    try{input=JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}');}catch{throw Object.assign(new Error('JSON无效'),{status:400});}
    if(!input||typeof input!=='object'||Array.isArray(input))throw Object.assign(new Error('请求须为对象'),{status:400});
   }
   sessionUser=auth.user(bearer||cookie);
   user=sessionUser ?? (allowLegacyTokens?store.authenticate(bearer):null) ?? (authRequired?null:localUser);
   if(url.pathname==='/api/v1/logout')res.setHeader('Set-Cookie','kb_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
   if(url.pathname.startsWith('/api/v1/channels/')&&req.method==='POST'){
    if(attempts.size>10000)for(const [k,v] of attempts)if(v.until<Date.now())attempts.delete(k);
    const bridge=url.pathname.endsWith('/bridge')||url.pathname.endsWith('/federate');
    const key=req.socket.remoteAddress+':channel-'+(bridge?'bridge':'login'),now=Date.now();
    const rate=attempts.get(key)??{count:0,until:now+60000};if(rate.until<now){rate.count=0;rate.until=now+60000;}rate.count++;attempts.set(key,rate);
    if(rate.count>(bridge?300:20))return send(429,{error:'请求过于频繁，请稍后重试'});
   }
   if(url.pathname.startsWith('/api/v1/onboarding/')&&['POST','DELETE'].includes(req.method)&&sessionUser){
    const key='onboarding:'+sessionUser.id,now=Date.now();
    if(attempts.size>10000)for(const [k,v] of attempts)if(v.until<now)attempts.delete(k);
    const rate=attempts.get(key)??{count:0,until:now+60000};if(rate.until<now){rate.count=0;rate.until=now+60000;}rate.count++;attempts.set(key,rate);
    if(rate.count>60)return send(429,{error:'操作过于频繁，请稍后重试'});
   }
   if(await versionedHttp({req,url,input,send,store,model,auth,channels,tags,autoTagger,chat,onboarding,bearer,cookie,sessionUser,knowledge,groupSearch}))return;
   if(url.pathname.startsWith('/api/auth/')){
    const action=url.pathname.slice(10);
    if(req.method==='POST'&&['register','login','device-start','device-poll'].includes(action)){
     const key=req.socket.remoteAddress+':'+action,now=Date.now();
     if(attempts.size>10000)for(const [k,v] of attempts)if(v.until<now)attempts.delete(k);
     const rate=attempts.get(key)??{count:0,until:now+60000};if(rate.until<now){rate.count=0;rate.until=now+60000;}rate.count++;attempts.set(key,rate);
     if(rate.count>(action==='device-poll'?60:10))return send(429,{error:'请求过于频繁，请稍后重试'});
     if(action==='register')return send(201,await auth.register(input));
     if(action==='device-start')return send(200,auth.start());
     if(action==='device-poll')return send(200,auth.poll(input.device_token));
     const result=await auth.login(input);res.setHeader('Set-Cookie','kb_session='+result.token+'; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000'+(req.socket.encrypted||process.env.TEAM_PUBLIC_URL?.startsWith('https:')?'; Secure':''));return send(200,{ok:true});
    }
    if(!sessionUser)return send(401,{error:'请登录'});
    if(req.method==='GET'&&action==='me')return send(200,auth.me(sessionUser));
    if(req.method==='POST'&&action==='device-bind')return send(200,auth.bind(sessionUser,input.code));
    if(req.method==='POST'&&action==='logout'){auth.db.prepare('DELETE FROM auth_sessions WHERE hash=?').run(sessionUser.session_hash);res.setHeader('Set-Cookie','kb_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');return send(200,{ok:true});}
    return send(404,{error:'未找到接口'});
   }
   if(url.pathname==='/api/admin'){
    auth.admin(sessionUser);
    if(req.method==='GET')return send(200,auth.overview(sessionUser));
    if(req.method==='POST')return send(200,auth.manage(sessionUser,input));
   }
   const channel=sessionUser?null:channels.authenticate(bearer);
   const businessUser=channel?.user??user;
   if(!businessUser)return send(401,{error:'请通过客户端 login 登录'});
   if(sessionUser||channel){
    const scope=req.headers['x-knowledge-scope']??defaultProject.id;
    const write=req.method==='POST'&&!['search','get-records','ask'].includes(url.pathname.split('/').at(-1));
    if(channel)channels.assertScope(channel.app,businessUser,scope,write);else auth.authorize(sessionUser,scope,write);
    project=store.db.prepare('SELECT * FROM projects WHERE id=?').get(scope);
   }
   const actor=businessUser;
   store.access(actor,project.id);
   if(req.method==='GET'&&url.pathname==='/api/projects')return send(200,[project]);
   if(req.method==='GET'&&url.pathname==='/api/default')return send(200,project);
   const parts=url.pathname.split('/').filter(Boolean);
   let action=parts[1];
   if(action==='projects'){
    if(parts[2]!==project.id||parts.length!==4)return send(404,{error:'仅提供默认知识库'});
    action=parts[3];
   }else if(parts.length!==2)return send(404,{error:'未找到接口'});
   const result=await legacyKnowledge({method:req.method,action,url,input,store,chat,model,actor,scope:project.id,legacyAsk});
   if(sessionUser){const current=auth.user(bearer||cookie);auth.authorize(current,project.id,req.method==='POST'&&!['search','get-records','ask'].includes(action));}
   if(channel){const current=channels.authenticate(bearer);if(!current)throw Object.assign(new Error('会话已失效'),{status:401});channels.assertScope(current.app,current.user,project.id,req.method==='POST'&&!['search','get-records','ask'].includes(action));}
   send(200,result);
  }catch(error){send(error.status??500,{error:error.status?error.message:'处理失败，请检查模型或服务配置'});}
 });
 if(knowledge||autoTopicTags){
  const directory=currentKnowledge===true?process.env.TEAM_WIKI_DIR:undefined;
  const tagMode=typeof autoTopicTags==='string'?autoTopicTags:'auto';
  server.once('listening',()=>{
   const stoppers=[];
   if(knowledge)stoppers.push(startKnowledgeWorkers(knowledge,chat.callModel.bind(chat),directory));
   if(autoTopicTags)stoppers.push(startAutoTagWorker(autoTagger,(system,input)=>chat.callModel('system:auto-tagger',system,input),{mode:tagMode}));
   server.stopKnowledgeWorkers=()=>Promise.all(stoppers.map(fn=>fn()));
  });
  server.once('close',()=>{void server.stopKnowledgeWorkers?.();});
 }
 return server;
}

async function legacyKnowledge({method,action,url,input,store,chat,model,actor,scope,legacyAsk}){
 if(method==='GET'){
  if(action==='records')return store.records(actor,scope);
  if(action==='items')return legacyItems(store,actor,scope);
  if(action==='timeline')return store.timeline(actor,scope,url.searchParams.get('item'));
  if(action==='record-history')return store.history(actor,scope,url.searchParams.get('id'));
  if(action==='state')return getState(store,actor,scope);
 }
 if(method==='POST')return legacyWriteOrSearch({action,input,store,chat,model,actor,scope,legacyAsk});
 throw Object.assign(new Error('未找到接口'),{status:404});
}

function legacyItems(store,actor,scope){
 if(store.knowledge?.pending(scope))throw Object.assign(new Error('知识范围正在更新，请稍后查询事项'),{status:409});
 return store.items(actor,scope);
}

async function legacyWriteOrSearch({action,input,store,chat,model,actor,scope,legacyAsk}){
 if(['correct','withdraw','restore','purge'].includes(action))return store[action](actor,scope,input);
 if(action==='records')return store.add(actor,scope,input);
 if(action==='extract')return extractDraft(store,chat,actor,scope,input.text);
 if(action==='search')return searchRecords(store,actor,scope,input);
 if(action==='get-records')return getRecords(store,actor,scope,input.ids);
 if(action==='ask'){
  if(!legacyAsk||store.knowledge)throw Object.assign(new Error('服务端问答已停用；请使用 search、state 或对话入口'),{status:410});
  return ask(store,model,actor,scope,input);
 }
 throw Object.assign(new Error('未找到接口'),{status:404});
}
