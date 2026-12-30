import {setup,mutate,history} from './record-lifecycle.mjs';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';
import {federationIdentity} from './federation.mjs';
const UNIFIED_PROJECT_ID = '__unified__';
const RECORD_SEARCH_VERSION = '2';
const MAX_FTS_QUERY_TOKENS = 64;
const WORD_SEGMENTER = new Intl.Segmenter('zh', { granularity: 'word' });
const HAN_RE = /^[\p{Script=Han}]+$/u;
const CHINESE_STOPWORDS = new Set([
  // 助词、语气词、连词、介词、代词与高频虚词
  '的', '了', '着', '地', '得', '吗', '呢', '吧', '啊', '呀', '哦', '嘛', '啦', '呗', '么', '哇', '哈', '唉', '嗯',
  '之', '其', '与', '及', '和', '或', '而', '但', '却', '就', '都', '也', '还', '很', '更', '最',
  '把', '被', '让', '在', '于', '为', '是', '有',
  '这', '那', '个', '些', '种', '哪', '谁', '啥', '咋', '样',
  // 常见口语疑问词、寒暄与检索引导词
  '什么', '怎么', '怎样', '怎么样', '如何', '多少', '为何', '为什么', '为了', '哪些', '哪个', '哪里', '哪儿', '何时', '几时',
  '请问', '麻烦', '帮我', '我想', '一下', '一点', '一个', '这个', '那个', '这些', '那些',
  '是否', '能否', '可否', '可以', '应该', '我们', '你们', '他们', '她们', '它们',
  '现在', '目前', '已经', '正在',
  '以及', '因为', '所以', '如果', '但是', '不过', '虽然', '而且', '还是', '就是',
]);

function ensureSearchIndexVersion(db) {
  db.exec('CREATE TABLE IF NOT EXISTS service_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
  const current = db.prepare("SELECT value FROM service_settings WHERE key='record_search_version'").get()?.value;
  if (current === RECORD_SEARCH_VERSION) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('DELETE FROM record_search');
    const insert = db.prepare('INSERT INTO record_search VALUES(?,?)');
    const rows = db.prepare(
      'SELECT r.id, r.text FROM records r LEFT JOIN record_lifecycle l ON l.record_id=r.id WHERE COALESCE(l.deleted,0)=0',
    ).all();
    for (const row of rows) {
      const tokenized = terms(row.text).join(' ');
      if (tokenized) insert.run(row.id, tokenized);
    }
    db.prepare("INSERT OR REPLACE INTO service_settings VALUES('record_search_version',?)").run(RECORD_SEARCH_VERSION);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export class Store {
 constructor(file){this.db=new DatabaseSync(file);this._embeddingInvalidationEpoch=0;this._embeddingPrecomputer=null;this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,name TEXT NOT NULL,token_hash TEXT UNIQUE NOT NULL);
 CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,name TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS members(project_id TEXT REFERENCES projects(id),user_id TEXT REFERENCES users(id),PRIMARY KEY(project_id,user_id));
 CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY,project_id TEXT REFERENCES projects(id),author_id TEXT REFERENCES users(id),text TEXT NOT NULL,occurred_at TEXT NOT NULL,recorded_at TEXT NOT NULL,idempotency TEXT,UNIQUE(author_id,idempotency));
 CREATE TABLE IF NOT EXISTS items(id TEXT PRIMARY KEY,project_id TEXT REFERENCES projects(id),title TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY,item_id TEXT REFERENCES items(id),record_id TEXT REFERENCES records(id),status TEXT NOT NULL,owner TEXT,deadline TEXT,kind TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS records_scope_cursor ON records(project_id,recorded_at,id);
 CREATE TABLE IF NOT EXISTS record_write_receipts(author_id TEXT NOT NULL,key_hash TEXT NOT NULL,request_hash TEXT NOT NULL,PRIMARY KEY(author_id,key_hash));
 CREATE VIRTUAL TABLE IF NOT EXISTS record_search USING fts5(id UNINDEXED, terms);
 `);setup(this.db);ensureSearchIndexVersion(this.db);this.db.exec('PRAGMA secure_delete=ON');}
 setEmbeddingPrecomputer(precomputer){this._embeddingPrecomputer=precomputer??null;}
 defaultProject(preferred){
  this.db.exec('CREATE TABLE IF NOT EXISTS service_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
  const saved=this.db.prepare("SELECT value FROM service_settings WHERE key='default_project'").get()?.value;
  if(saved&&preferred&&saved!==preferred)throw new Error('默认知识库已固定，不能通过环境变量切换');
  let project;
  if(saved||preferred){project=this.db.prepare('SELECT * FROM projects WHERE id=?').get(saved??preferred);if(!project)throw new Error('默认知识库不存在');}
  else{const projects=this.db.prepare('SELECT * FROM projects WHERE id<>?').all(UNIFIED_PROJECT_ID);if(projects.length>1)throw new Error('存在多个旧项目，请用 TEAM_DEFAULT_PROJECT_ID 明确默认知识库');project=projects[0];if(!project){project={id:randomUUID(),name:'默认知识库'};this.db.prepare('INSERT INTO projects VALUES(?,?)').run(project.id,project.name);}}
  this.db.prepare("INSERT OR IGNORE INTO service_settings VALUES('default_project',?)").run(project.id);
  return project;
 }

 user(name,token){const id=randomUUID();this.db.prepare('INSERT INTO users VALUES(?,?,?)').run(id,name,hash(token));return {id,name};}
 localValidationUser(project){
  const id='local-validation-user';
  this.db.prepare('INSERT OR IGNORE INTO users VALUES(?,?,?)').run(id,'本地验证用户',hash(randomUUID()));
  this.grant(project,id);
  return this.db.prepare('SELECT id,name FROM users WHERE id=?').get(id);
 }
 authenticate(token){return this.db.prepare('SELECT id,name FROM users WHERE token_hash=?').get(hash(token));}
 project(user,name){const id=randomUUID();this.db.exec('BEGIN IMMEDIATE');try{this.db.prepare('INSERT INTO projects VALUES(?,?)').run(id,name);this.grant(id,user.id);this.db.exec('COMMIT');return {id,name};}catch(e){this.db.exec('ROLLBACK');throw e;}}
 grant(project,user){this.db.prepare('INSERT OR IGNORE INTO members VALUES(?,?)').run(project,user);}
 access(user,project){if(this.organization?.isManaged(project))return this.organization.authorize(user,project);if(federationIdentity(this.db,user?.id))throw Object.assign(new Error('无项目访问权限'),{status:403});if(this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='accounts'").get()){const account=this.db.prepare('SELECT status FROM accounts WHERE user_id=?').get(user.id);if(account&&account.status!=='approved')throw Object.assign(new Error('账号未获准使用'),{status:403});}if(!this.db.prepare('SELECT 1 FROM members WHERE project_id=? AND user_id=?').get(project,user.id))throw Object.assign(new Error('无项目访问权限'),{status:403});}
 projects(user){const legacy=this.db.prepare('SELECT p.* FROM projects p JOIN members m ON p.id=m.project_id WHERE m.user_id=?').all(user.id).filter(p=>!this.organization?.isManaged(p.id));return [...legacy,...(this.organization?.scopes(user)??[])];}
 records(user,project){this.access(user,project);return this.db.prepare('SELECT r.*,u.name AS author,COALESCE(l.version,1) AS version FROM records r JOIN users u ON u.id=r.author_id LEFT JOIN record_lifecycle l ON l.record_id=r.id WHERE project_id=? AND COALESCE(l.deleted,0)=0 ORDER BY occurred_at,recorded_at,id').all(project);}
 pageRecords(user,project,{limit=30,after,order='asc'}={}){this.access(user,project);if(!['asc','desc'].includes(order))throw Object.assign(new Error('排序参数无效'),{status:400});let cursor;if(after){cursor=this.db.prepare('SELECT r.recorded_at,r.id FROM records r WHERE r.id=? AND r.project_id=? AND NOT EXISTS(SELECT 1 FROM record_lifecycle l WHERE l.record_id=r.id AND l.deleted=1)').get(after,project);if(!cursor)throw Object.assign(new Error('分页位置已失效，请重新读取'),{status:409});}const cmp=order==='desc'?'<':'>',dir=order==='desc'?'DESC':'ASC';const rows=this.db.prepare(`SELECT r.*,u.name AS author,COALESCE(l.version,1) AS version FROM records r JOIN users u ON u.id=r.author_id LEFT JOIN record_lifecycle l ON l.record_id=r.id WHERE r.project_id=? AND COALESCE(l.deleted,0)=0${cursor?` AND (r.recorded_at,r.id)${cmp}(?,?)`:''} ORDER BY r.recorded_at ${dir},r.id ${dir} LIMIT ?`).all(project,...(cursor?[cursor.recorded_at,cursor.id]:[]),limit+1);const records=rows.slice(0,limit);return {records,next_after:rows.length>limit?records.at(-1).id:null};}
 items(user,project){
  this.access(user,project);
  if(this.knowledge)return this.knowledge.stateRows(project);
  return this.db.prepare(`SELECT i.*,e.status,e.owner,e.deadline,e.kind,r.occurred_at,r.recorded_at,r.id AS source_id FROM items i JOIN events e ON e.id=(SELECT e2.id FROM events e2 JOIN records r2 ON r2.id=e2.record_id WHERE e2.item_id=i.id AND NOT EXISTS(SELECT 1 FROM record_lifecycle l WHERE l.record_id=r2.id AND l.deleted=1) ORDER BY r2.occurred_at DESC,r2.recorded_at DESC,r2.id DESC LIMIT 1) JOIN records r ON r.id=e.record_id WHERE i.project_id=?`).all(project);
 }
 timeline(user,project,item){this.access(user,project);return this.db.prepare('SELECT e.*,r.text,r.occurred_at,r.recorded_at FROM events e JOIN items i ON i.id=e.item_id JOIN records r ON r.id=e.record_id WHERE i.project_id=? AND i.id=? AND NOT EXISTS(SELECT 1 FROM record_lifecycle l WHERE l.record_id=r.id AND l.deleted=1) ORDER BY r.occurred_at,r.recorded_at,r.id').all(project,item);}
 add(user,project,input){this.access(user,project);if(this.organization?.isManaged(project))this.organization.authorize(user,project,true);
  const accessTagIds = this.tags ? (input.access_tag_ids?.length ? input.access_tag_ids : [this.tags.ensureScopeTag(project)]) : null;
  return this._insertRecord(user,project,input,{accessTagIds,topicTags:input.topic_tags});
 }
 addUnified(user,input,{channel=null}={}){
  if(!this.tags)throw Object.assign(new Error('标签服务尚未初始化'),{status:500});
  const resolved = this.tags.resolveRequestedAccessTags(user, input.access_tags, {channel, readOnly: false, write: true});
  const accessTagIds = resolved.map(t => t.id);
  const project = resolved.length === 1 && resolved[0].kind === 'scope' && resolved[0].scope_id ? resolved[0].scope_id : UNIFIED_PROJECT_ID;
  const record = this._insertRecord(user, project, input, {accessTagIds, topicTags: input.topic_tags});
  return {...record, access_tags: resolved.map(t => ({id: t.id, name: t.name, kind: t.kind, sensitive: t.sensitive})), topic_tags: this.tags.recordTagsMap([record.id]).get(record.id)?.topic_tags ?? []};
 }
 _insertRecord(user,project,input,{accessTagIds=null,topicTags=undefined}={}){
  if(typeof input.text!=='string'||!input.text.trim()||input.text.length>20000)throw Object.assign(new Error('记录须为 1—20000 字符'),{status:400});if(input.idempotency!==undefined&&(typeof input.idempotency!=='string'||!input.idempotency.trim()||input.idempotency.length>128))throw Object.assign(new Error('幂等标识须为1—128字符'),{status:400});const at=new Date(input.occurred_at??Date.now());if(!Number.isFinite(at.valueOf()))throw Object.assign(new Error('无效发生时间'),{status:400});const changes=input.changes??[];if(!Array.isArray(changes)||changes.length>30)throw Object.assign(new Error('无效事项列表'),{status:400});this.validateChanges(user,project,changes);
  if(input.idempotency&&this.db.prepare('SELECT 1 FROM erased_writes WHERE author_id=? AND key_hash=?').get(user.id,hash(input.idempotency)))throw Object.assign(new Error('该幂等写入已删除，不可重放'),{status:409});
  this.db.exec('BEGIN IMMEDIATE');try{const fingerprint=hash(JSON.stringify({project,text:input.text,occurred_at:input.occurred_at?at.toISOString():null,changes:changes.map(c=>[c.item_id??null,c.title,c.status,c.owner??null,c.deadline??null,c.kind??'reported']),...(accessTagIds&&project===UNIFIED_PROJECT_ID?{accessTagIds:[...accessTagIds].sort()}:{})}));const receipt=input.idempotency&&this.db.prepare('SELECT request_hash FROM record_write_receipts WHERE author_id=? AND key_hash=?').get(user.id,hash(input.idempotency));if(receipt&&receipt.request_hash!==fingerprint)throw Object.assign(new Error('幂等键已用于其他内容'),{status:409});const old=input.idempotency&&this.db.prepare('SELECT * FROM records WHERE author_id=? AND idempotency=?').get(user.id,input.idempotency);if(old){if(!receipt)throw Object.assign(new Error('旧记录缺少完整幂等回执，请先读取确认，不自动重放'),{status:409});if(this.db.prepare('SELECT 1 FROM record_lifecycle WHERE record_id=?').get(old.id))throw Object.assign(new Error('原写入已更改或撤回，请重新读取'),{status:409});if(old.project_id!==project||old.text!==input.text)throw Object.assign(new Error('幂等键已用于其他记录'),{status:409});this.db.exec('COMMIT');return {...old,version:1};}const record={id:randomUUID(),project_id:project,author_id:user.id,text:input.text,occurred_at:at.toISOString(),recorded_at:new Date().toISOString()};this.db.prepare('INSERT INTO records VALUES(?,?,?,?,?,?,?)').run(...Object.values(record),input.idempotency??null);this.db.prepare('INSERT INTO record_search VALUES(?,?)').run(record.id,terms(input.text).join(' '));this.insertChanges(project,record.id,changes);if(this.tags&&accessTagIds?.length){this.tags.setRecordTags(record.id,{accessTagIds,topicTags:topicTags??[]});}if(input.idempotency)this.db.prepare('INSERT INTO record_write_receipts VALUES(?,?,?)').run(user.id,hash(input.idempotency),fingerprint);this.db.exec('UPDATE record_epoch SET value=value+1');this.db.exec('COMMIT');this._embeddingPrecomputer?.enqueue(record.text);return {...record,version:1};}catch(e){this.db.exec('ROLLBACK');throw e;}
 }
 search(user,project,query){this.access(user,project);const ftsQuery=buildFtsQuery(query);if(!ftsQuery)return [];return this.db.prepare(`SELECT r.*,COALESCE((SELECT version FROM record_lifecycle WHERE record_id=r.id),1) AS version,bm25(record_search) AS score FROM record_search JOIN records r ON r.id=record_search.id WHERE record_search MATCH ? AND r.project_id=? AND NOT EXISTS(SELECT 1 FROM record_lifecycle l WHERE l.record_id=r.id AND l.deleted=1) ORDER BY score LIMIT 40`).all(ftsQuery,project);}
 validateChanges(user,project,changes){if(!Array.isArray(changes)||changes.length>30)throw Object.assign(new Error('无效事项列表'),{status:400});for(const c of changes){if(!c||typeof c!=='object'||!['open','blocked','done','cancelled'].includes(c.status)||!['reported','inferred'].includes(c.kind??'reported')||typeof c.title!=='string'||!c.title.trim()||c.title.length>500||c.item_id!==undefined&&(typeof c.item_id!=='string'||!c.item_id||c.item_id.length>100)||c.owner!=null&&(typeof c.owner!=='string'||c.owner.length>200)||c.deadline!=null&&(typeof c.deadline!=='string'||c.deadline.length>100))throw Object.assign(new Error('无效事项变更'),{status:400});if(c.item_id&&!this.db.prepare('SELECT 1 FROM items WHERE id=? AND project_id=?').get(c.item_id,project))throw Object.assign(new Error('事项不属于当前项目'),{status:400});}}
 insertChanges(project,recordId,changes){for(const c of changes){const item=c.item_id??randomUUID();if(!c.item_id)this.db.prepare('INSERT INTO items VALUES(?,?,?)').run(item,project,c.title.trim());this.db.prepare('INSERT INTO events VALUES(?,?,?,?,?,?,?)').run(randomUUID(),item,recordId,c.status,c.owner??null,c.deadline??null,c.kind??'reported');}}
 correct(user,project,input,options){const result=mutate(this,user,project,input,'correct',hash,options);this.invalidateDerived?.();this._embeddingPrecomputer?.enqueue(input.text);return result;}
 withdraw(user,project,input,options){const result=mutate(this,user,project,input,'withdraw',hash,options);this.invalidateDerived?.();return result;}
 restore(user,project,input,options){const result=mutate(this,user,project,input,'restore',hash,options);this.invalidateDerived?.();return result;}
 purge(user,project,input,options){const result=mutate(this,user,project,input,'purge',hash,options);this.invalidateDerived?.();return result;}
 history(user,project,id,options){return history(this,user,project,id,options);}
 close(){this._embeddingPrecomputer?.stop();this._embeddingPrecomputer=null;this.db.close();}
}
export const hash=t=>createHash('sha256').update(t).digest('hex');
export function terms(text){
  const out=[];
  let hanBuf='';
  const flushHan=()=>{
    if(!hanBuf)return;
    const chars=[...hanBuf];
    if(chars.length===1)out.push(chars[0]);
    else for(let i=0;i<chars.length-1;i++)out.push(chars[i]+chars[i+1]);
    hanBuf='';
  };
  for(const s of WORD_SEGMENTER.segment(String(text??'').toLowerCase())){
    if(!s.isWordLike){flushHan();continue;}
    const w=s.segment;
    if(CHINESE_STOPWORDS.has(w)){flushHan();continue;}
    if(HAN_RE.test(w)){
      if([...w].length>=2)out.push(w);
      hanBuf+=w;
    }else{
      flushHan();
      out.push(w);
      if(/[_.\-]/.test(w)){
        for(const part of w.split(/[_.\-]+/)){
          if(part&&(part.length>=2||/\p{Script=Han}/u.test(part)))out.push(part);
        }
      }
    }
  }
  flushHan();
  return [...new Set(out)];
}
export function buildFtsQuery(query){
  const tokens=terms(query).slice(0,MAX_FTS_QUERY_TOKENS);
  if(!tokens.length)return '';
  return tokens.map(t=>'"'+t.replaceAll('\0','').replaceAll('"','""')+'"').join(' OR ');
}
