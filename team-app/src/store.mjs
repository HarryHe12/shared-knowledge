import {setup,mutate,history} from './record-lifecycle.mjs';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';
import {federationIdentity} from './federation.mjs';
const UNIFIED_PROJECT_ID = '__unified__';
export class Store {
 constructor(file){this.db=new DatabaseSync(file);this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,name TEXT NOT NULL,token_hash TEXT UNIQUE NOT NULL);
 CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,name TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS members(project_id TEXT REFERENCES projects(id),user_id TEXT REFERENCES users(id),PRIMARY KEY(project_id,user_id));
 CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY,project_id TEXT REFERENCES projects(id),author_id TEXT REFERENCES users(id),text TEXT NOT NULL,occurred_at TEXT NOT NULL,recorded_at TEXT NOT NULL,idempotency TEXT,UNIQUE(author_id,idempotency));
 CREATE TABLE IF NOT EXISTS items(id TEXT PRIMARY KEY,project_id TEXT REFERENCES projects(id),title TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY,item_id TEXT REFERENCES items(id),record_id TEXT REFERENCES records(id),status TEXT NOT NULL,owner TEXT,deadline TEXT,kind TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS records_scope_cursor ON records(project_id,recorded_at,id);
 CREATE TABLE IF NOT EXISTS record_write_receipts(author_id TEXT NOT NULL,key_hash TEXT NOT NULL,request_hash TEXT NOT NULL,PRIMARY KEY(author_id,key_hash));
 CREATE TABLE IF NOT EXISTS record_content_hashes(
  record_id TEXT PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  access_scope_key TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
 );
 CREATE INDEX IF NOT EXISTS record_content_hashes_scope_hash ON record_content_hashes(access_scope_key,content_hash);
 CREATE INDEX IF NOT EXISTS record_content_hashes_project_hash ON record_content_hashes(project_id,content_hash);
 CREATE VIRTUAL TABLE IF NOT EXISTS record_search USING fts5(id UNINDEXED, terms);
 `);setup(this.db);this.backfillContentHashes();this.db.exec('PRAGMA secure_delete=ON');}
 backfillContentHashes(){return backfillContentHashes(this.db);}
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
  const tagInfo = this.tags.recordTagsMap([record.id]).get(record.id);
  return {
   ...record,
   access_tags: tagInfo?.access_tags?.length ? tagInfo.access_tags : resolved.map(t => ({id: t.id, name: t.name, kind: t.kind, sensitive: t.sensitive})),
   topic_tags: tagInfo?.topic_tags ?? [],
  };
 }
 _insertRecord(user,project,input,{accessTagIds=null,topicTags=undefined}={}){
  if(typeof input.text!=='string'||!input.text.trim()||input.text.length>20000)throw Object.assign(new Error('记录须为 1—20000 字符'),{status:400});if(input.idempotency!==undefined&&(typeof input.idempotency!=='string'||!input.idempotency.trim()||input.idempotency.length>128))throw Object.assign(new Error('幂等标识须为1—128字符'),{status:400});const at=new Date(input.occurred_at??Date.now());if(!Number.isFinite(at.valueOf()))throw Object.assign(new Error('无效发生时间'),{status:400});const changes=input.changes??[];if(!Array.isArray(changes)||changes.length>30)throw Object.assign(new Error('无效事项列表'),{status:400});this.validateChanges(user,project,changes);
  if(input.idempotency&&this.db.prepare('SELECT 1 FROM erased_writes WHERE author_id=? AND key_hash=?').get(user.id,hash(input.idempotency)))throw Object.assign(new Error('该幂等写入已删除，不可重放'),{status:409});
  this.db.exec('BEGIN IMMEDIATE');try{const fingerprint=hash(JSON.stringify({project,text:input.text,occurred_at:input.occurred_at?at.toISOString():null,changes:changes.map(c=>[c.item_id??null,c.title,c.status,c.owner??null,c.deadline??null,c.kind??'reported']),...(accessTagIds&&project===UNIFIED_PROJECT_ID?{accessTagIds:[...accessTagIds].sort()}:{})}));const receipt=input.idempotency&&this.db.prepare('SELECT request_hash FROM record_write_receipts WHERE author_id=? AND key_hash=?').get(user.id,hash(input.idempotency));if(receipt&&receipt.request_hash!==fingerprint)throw Object.assign(new Error('幂等键已用于其他内容'),{status:409});const old=input.idempotency&&this.db.prepare('SELECT * FROM records WHERE author_id=? AND idempotency=?').get(user.id,input.idempotency);if(old){if(!receipt)throw Object.assign(new Error('旧记录缺少完整幂等回执，请先读取确认，不自动重放'),{status:409});if(this.db.prepare('SELECT 1 FROM record_lifecycle WHERE record_id=?').get(old.id))throw Object.assign(new Error('原写入已更改或撤回，请重新读取'),{status:409});if(old.project_id!==project||old.text!==input.text)throw Object.assign(new Error('幂等键已用于其他记录'),{status:409});this.db.exec('COMMIT');return {...old,version:1};}
  const contentHash=contentFingerprint(input.text);
  const accessScopeKey=computeAccessScopeKey(project,accessTagIds);
  const duplicate=this.db.prepare(`
   SELECT r.*,COALESCE(l.version,1) AS version
   FROM record_content_hashes h
   JOIN records r ON r.id=h.record_id
   LEFT JOIN record_lifecycle l ON l.record_id=r.id
   WHERE h.access_scope_key=? AND h.content_hash=? AND COALESCE(l.deleted,0)=0
   ORDER BY r.recorded_at ASC,r.id ASC
   LIMIT 1
  `).get(accessScopeKey,contentHash);
  if(duplicate){
   if(input.idempotency)this.db.prepare('INSERT OR IGNORE INTO record_write_receipts VALUES(?,?,?)').run(user.id,hash(input.idempotency),fingerprint);
   this.db.exec('COMMIT');
   return {...duplicate,deduplicated:true};
  }
  const record={id:randomUUID(),project_id:project,author_id:user.id,text:input.text,occurred_at:at.toISOString(),recorded_at:new Date().toISOString()};this.db.prepare('INSERT INTO records VALUES(?,?,?,?,?,?,?)').run(...Object.values(record),input.idempotency??null);this.db.prepare('INSERT INTO record_search VALUES(?,?)').run(record.id,terms(input.text).join(' '));this.insertChanges(project,record.id,changes);if(this.tags&&accessTagIds?.length){this.tags.setRecordTags(record.id,{accessTagIds,topicTags:topicTags??[]});}this.db.prepare('INSERT INTO record_content_hashes(record_id,project_id,access_scope_key,content_hash,created_at) VALUES(?,?,?,?,?)').run(record.id,project,accessScopeKey,contentHash,record.recorded_at);if(input.idempotency)this.db.prepare('INSERT INTO record_write_receipts VALUES(?,?,?)').run(user.id,hash(input.idempotency),fingerprint);this.db.exec('UPDATE record_epoch SET value=value+1');this.db.exec('COMMIT');return {...record,version:1};}catch(e){this.db.exec('ROLLBACK');throw e;}
 }
 search(user,project,query){this.access(user,project);const tokens=terms(query);if(!tokens.length)return [];return this.db.prepare(`SELECT r.*,COALESCE((SELECT version FROM record_lifecycle WHERE record_id=r.id),1) AS version,bm25(record_search) AS score FROM record_search JOIN records r ON r.id=record_search.id WHERE record_search MATCH ? AND r.project_id=? AND NOT EXISTS(SELECT 1 FROM record_lifecycle l WHERE l.record_id=r.id AND l.deleted=1) ORDER BY score LIMIT 40`).all(tokens.map(t=>'"'+t+'"').join(' OR '),project);}
 validateChanges(user,project,changes){if(!Array.isArray(changes)||changes.length>30)throw Object.assign(new Error('无效事项列表'),{status:400});for(const c of changes){if(!c||typeof c!=='object'||!['open','blocked','done','cancelled'].includes(c.status)||!['reported','inferred'].includes(c.kind??'reported')||typeof c.title!=='string'||!c.title.trim()||c.title.length>500||c.item_id!==undefined&&(typeof c.item_id!=='string'||!c.item_id||c.item_id.length>100)||c.owner!=null&&(typeof c.owner!=='string'||c.owner.length>200)||c.deadline!=null&&(typeof c.deadline!=='string'||c.deadline.length>100))throw Object.assign(new Error('无效事项变更'),{status:400});if(c.item_id&&!this.db.prepare('SELECT 1 FROM items WHERE id=? AND project_id=?').get(c.item_id,project))throw Object.assign(new Error('事项不属于当前项目'),{status:400});}}
 insertChanges(project,recordId,changes){for(const c of changes){const item=c.item_id??randomUUID();if(!c.item_id)this.db.prepare('INSERT INTO items VALUES(?,?,?)').run(item,project,c.title.trim());this.db.prepare('INSERT INTO events VALUES(?,?,?,?,?,?,?)').run(randomUUID(),item,recordId,c.status,c.owner??null,c.deadline??null,c.kind??'reported');}}
 correct(user,project,input,options){const result=mutate(this,user,project,input,'correct',hash,options);this.invalidateDerived?.();return result;}
 withdraw(user,project,input,options){const result=mutate(this,user,project,input,'withdraw',hash,options);this.invalidateDerived?.();return result;}
 restore(user,project,input,options){const result=mutate(this,user,project,input,'restore',hash,options);this.invalidateDerived?.();return result;}
 purge(user,project,input,options){const result=mutate(this,user,project,input,'purge',hash,options);this.invalidateDerived?.();return result;}
 history(user,project,id,options){return history(this,user,project,id,options);}
 close(){this.db.close();}
}
export const hash=t=>createHash('sha256').update(t).digest('hex');
export function normalizeContentForHash(text){
 return String(text??'')
  .replace(/^\uFEFF/,'')
  .replace(/\r\n?/g,'\n')
  .replace(/\u0000/g,'')
  .replace(/[ \t]*[｜|][ \t]*导入批次[:：][A-Za-z0-9_-]+(?=[ \t]*(?:[｜|]|$))/gm,'')
  .replace(/^([ \t]*>[ \t]*)导入批次[:：][A-Za-z0-9_-]+[ \t]*[｜|][ \t]*/gm,'$1')
  .replace(/^[ \t]*>?[ \t]*导入批次[:：][A-Za-z0-9_-]+[ \t]*$/gm,'')
  .replace(/[ \t]+\n/g,'\n')
  .replace(/\n{3,}/g,'\n\n')
  .trim();
}
export function contentFingerprint(text){return hash(normalizeContentForHash(text));}
export function computeAccessScopeKey(project,accessTagIds=null){
 if(Array.isArray(accessTagIds)&&accessTagIds.length)return JSON.stringify([...new Set(accessTagIds)].sort());
 if(project&&project!==UNIFIED_PROJECT_ID)return JSON.stringify([`scope:${project}`]);
 return '[]';
}
export function backfillContentHashes(db){
 db.exec(`
  CREATE TABLE IF NOT EXISTS record_content_hashes(
   record_id TEXT PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
   project_id TEXT NOT NULL,
   access_scope_key TEXT NOT NULL,
   content_hash TEXT NOT NULL,
   created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS record_content_hashes_scope_hash ON record_content_hashes(access_scope_key,content_hash);
  CREATE INDEX IF NOT EXISTS record_content_hashes_project_hash ON record_content_hashes(project_id,content_hash);
 `);
 const missing=db.prepare(`
  SELECT r.id,r.project_id,r.text,r.recorded_at
  FROM records r
  WHERE NOT EXISTS(SELECT 1 FROM record_content_hashes h WHERE h.record_id=r.id)
 `).all();
 if(!missing.length)return {backfilled:0};
 const hasAccessTags=Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='record_access_tags'").get());
 const getTags=hasAccessTags?db.prepare('SELECT tag_id FROM record_access_tags WHERE record_id=? ORDER BY tag_id'):null;
 const insert=db.prepare('INSERT OR IGNORE INTO record_content_hashes(record_id,project_id,access_scope_key,content_hash,created_at) VALUES(?,?,?,?,?)');
 db.exec('BEGIN IMMEDIATE');
 try{
  let count=0;
  for(const row of missing){
   const tagIds=getTags?getTags.all(row.id).map(t=>t.tag_id):[];
   const scopeKey=computeAccessScopeKey(row.project_id,tagIds.length?tagIds:null);
   const res=insert.run(row.id,row.project_id,scopeKey,contentFingerprint(row.text),row.recorded_at||new Date().toISOString());
   count+=res.changes;
  }
  db.exec('COMMIT');
  return {backfilled:count};
 }catch(e){db.exec('ROLLBACK');throw e;}
}
export function terms(text){const out=[];for(const s of new Intl.Segmenter('zh',{granularity:'word'}).segment(text.toLowerCase()))if(s.isWordLike)out.push(s.segment);return [...new Set(out)];}
