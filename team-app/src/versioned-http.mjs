import {lookupWiki} from './wiki.mjs';
import {searchRecords, getRecords, getState} from './evidence.mjs';
import {extractDraft} from './extract-draft.mjs';
import {currentWiki, listScopeWiki} from './knowledge-wiki.mjs';
import {deriveChunkIdempotencyKey, MAX_CHUNKS_PER_IMPORT, parseUploadedDocument, splitDocumentChunks} from './document-import.mjs';
import {searchUnified} from './unified-search.mjs';
import {normalizeTopicTags} from './tags.mjs';

const fail = (message, status = 400) => Object.assign(new Error(message), {status});
const integer = (value, fallback, max) => {
  const n = value === null || value === undefined ? fallback : Number(value);
  if (!Number.isInteger(n) || n < 1 || n > max) throw fail('分页参数无效');
  return n;
};

// Every client uses the same business API. Channel restrictions apply to raw
// evidence and history as well as to generated answers, including after awaits.
export async function versionedHttp({req, url, input, send, store, model, auth, channels, tags, chat, onboarding, bearer, cookie, sessionUser, knowledge, groupSearch}) {
  if (!url.pathname.startsWith('/api/v1/')) return false;
  const path = url.pathname.slice('/api/v1/'.length);
  const method = req.method;
  if (await publicRoute({method, path, req, input, send, channels, bearer, groupSearch})) return true;
  const channel = sessionUser ? null : channels.authenticate(bearer);
  const user = sessionUser ?? channel?.user;
  if (!user) throw fail('请先登录员工账号', 401);
  const current = () => {
    const latest = channel ? channels.authenticate(bearer) : {user: auth.user(bearer || cookie)};
    if (!latest?.user || latest.user.id !== user.id) throw fail('会话已失效，请重新登录', 401);
    return latest;
  };
  const authorize = (scope, write = false) => {
    const latest = current();
    if (channel) channels.assertScope(latest.app, latest.user, scope, write);
    else auth.authorize(latest.user, scope, write);
  };
  const context = {app_id: channel?.app.id ?? null, authorize};
  const page = () => ({...Object.fromEntries(url.searchParams), ...(url.searchParams.has('limit') ? {limit: integer(url.searchParams.get('limit'), 30, 100)} : {})});
  const optionalScope = () => {
    const id = input.scope_id ?? req.headers['x-knowledge-scope'] ?? url.searchParams.get('scope_id');
    return typeof id === 'string' && id ? id : null;
  };
  const scope = () => {
    const id = optionalScope();
    if (!id) throw fail('请选择知识范围');
    return id;
  };
  const scopeIds = () => {
    const ids = input.scope_ids ?? [scope()];
    if (!Array.isArray(ids) || !ids.length || ids.length > 40 || ids.some(id => typeof id !== 'string' || !id)) throw fail('知识范围须为1—40个ID');
    const unique = [...new Set(ids)];
    unique.forEach(id => authorize(id));
    const tenants = unique.map(id => auth.organization.context(id)?.tenant_id);
    if (unique.length > 1 && (tenants.some(id => !id) || new Set(tenants).size !== 1)) throw fail('汇总范围必须属于同一家公司');
    return unique;
  };

  let result;
  if (path === 'me' && method === 'GET') {
    current();
    const scopes = auth.me(user).scopes.filter(s => {
      try { authorize(s.id); return true; } catch { return false; }
    });
    result = {user: {id: user.id, name: user.name, status: user.status}, scopes,
      ...(tags ? {access_tags: tags.userTags(user, {channel}), topic_tags: tags.visibleTopicTags(user, {channel})} : {}),
      application: channel ? {id: channel.app.id, name: channel.app.name, channel: channel.app.channel} : null};
  } else if (path === 'tags' && method === 'GET') {
    current();
    result = {
      access_tags: tags ? tags.userTags(user, {channel}) : [],
      topic_tags: tags ? tags.visibleTopicTags(user, {channel}) : [],
    };
  } else if (path === 'logout' && method === 'POST') {
    if (channel) channels.revoke(bearer);
    else auth.db.prepare('DELETE FROM auth_sessions WHERE hash=?').run(user.session_hash);
    result = {ok: true};
  } else if (path.startsWith('onboarding/')) {
    if (channel) throw fail('请通过员工账号登录入职和审核页面', 403);
    const actor = current().user;
    if (path === 'onboarding/context' && method === 'POST') result = onboarding.context(actor, input);
    else if (path === 'onboarding/applications') {
      if (method === 'GET') result = {applications: onboarding.mine(actor)};
      else if (method === 'POST') result = onboarding.apply(actor, input);
    } else if (/^onboarding\/applications\/[^/]+$/.test(path) && method === 'DELETE') {
      result = onboarding.cancel(actor, path.split('/')[2]);
    } else if (path === 'onboarding/review-context' && method === 'GET') {
      result = onboarding.reviewContext(actor);
    } else if (path === 'onboarding/reviews' && method === 'GET') {
      result = {applications: onboarding.pending(actor)};
    } else if (/^onboarding\/reviews\/[^/]+$/.test(path) && method === 'POST') {
      result = onboarding.review(actor, path.split('/')[2], input);
    } else if (path === 'onboarding/invitations') {
      if (method === 'GET') result = {invitations: onboarding.invitations(actor)};
      else if (method === 'POST') result = onboarding.createInvitation(actor, input);
    } else if (/^onboarding\/invitations\/[^/]+$/.test(path) && method === 'DELETE') {
      result = onboarding.revokeInvitation(actor, path.split('/')[2]);
    }
  } else if (path.startsWith('admin/')) {
    if (channel) throw fail('请通过员工账号管理页面操作', 403);
    current();
    if (path === 'admin/organization') {
      if (method === 'GET') result = auth.organization.overview(user, url.searchParams.get('tenant_id') || undefined);
      else if (method === 'POST') result = auth.organization.manage(user, input);
    } else if (path === 'admin/channels') {
      if (method === 'GET') result = channels.overview(user, url.searchParams.get('tenant_id') || undefined);
      else if (method === 'POST') result = channels.manage(user, input);
    } else if (path === 'admin/tags' && tags) {
      if (method === 'GET') result = tags.overview(user, url.searchParams.get('tenant_id') || undefined);
      else if (method === 'POST') result = tags.manage(user, input);
    }
  } else if (path === 'conversations') {
    if (method === 'POST') result = chat.create(user, input, context);
    else if (method === 'GET') result = chat.list(user, page(), context);
  } else if (/^conversations\/[^/]+\/messages$/.test(path)) {
    const id = path.split('/')[1];
    if (method === 'POST') result = await chat.send(user, id, input, context);
    else if (method === 'GET') result = chat.messages(user, id, page(), context);
    current();
  } else if (/^conversations\/[^/]+\/requests\/[^/]+$/.test(path) && method === 'GET') {
    const [,id,,requestId] = path.split('/');
    result = chat.request(user, id, requestId, context);
  } else if (/^conversations\/[^/]+\/delete$/.test(path) && method === 'POST') {
    result = chat.remove(user, path.split('/')[1], context);
  } else if (path === 'records/tags' && method === 'POST' && tags) {
    current();
    result = tags.retagRecord(user, input.id, {access_tags: input.access_tags, topic_tags: input.topic_tags}, {channel});
  } else if (path === 'records') {
    const explicitScope = optionalScope();
    if (method === 'POST' && tags && (input.access_tags !== undefined || !explicitScope)) {
      current();
      if (typeof input.idempotency_key !== 'string' || !input.idempotency_key.trim() || input.idempotency_key.length > 128) throw fail('请提供1—128字符的幂等标识');
      const accessTags = input.access_tags !== undefined
        ? input.access_tags
        : [tags.suggestAccessTag(user, input.text, {channel}).tag.id];
      result = store.addUnified(user, {
        text: input.text,
        changes: input.changes ?? [],
        occurred_at: input.occurred_at,
        idempotency: input.idempotency_key,
        access_tags: accessTags,
        topic_tags: input.topic_tags,
      }, {channel});
    } else {
      const id = scope();
      authorize(id, method === 'POST');
      if (method === 'POST') {
        if (typeof input.idempotency_key !== 'string' || !input.idempotency_key.trim() || input.idempotency_key.length > 128) throw fail('请提供1—128字符的幂等标识');
        result = store.add(user, id, {text: input.text, changes: input.changes ?? [], occurred_at: input.occurred_at, idempotency: input.idempotency_key, topic_tags: input.topic_tags});
      }
      else if (method === 'GET') {
        const limit = integer(url.searchParams.get('limit'), 30, 100);
        const after = url.searchParams.get('after');
        const order = url.searchParams.get('order') || 'asc';
        result = store.pageRecords(user, id, {limit, after, order});
      }
    }
  } else if (path === 'documents/parse' && method === 'POST') {
    const explicitScope = optionalScope();
    if (tags && (input.access_tags !== undefined || !explicitScope)) {
      current();
      const assertWritableTags = () => {
        if (input.access_tags !== undefined) {
          tags.resolveRequestedAccessTags(user, input.access_tags, {channel, readOnly: false, write: true});
        } else if (!tags.userTags(user, {channel, readOnly: false}).some(t => t.role === 'writer')) {
          throw fail('当前账号没有可写入的权限标签', 403);
        }
      };
      assertWritableTags();
      result = await parseUploadedDocument(input);
      assertWritableTags();
    } else {
      const id = scope();
      authorize(id, true);
      result = await parseUploadedDocument(input);
      authorize(id, true);
    }
  } else if (path === 'documents/import' && method === 'POST') {
    const explicitScope = optionalScope();
    if (tags && (input.access_tags !== undefined || !explicitScope)) {
      current();
      result = importDocumentRecords(store, knowledge, tags, user, null, input, {channel});
    } else {
      const id = scope();
      authorize(id, true);
      result = importDocumentRecords(store, knowledge, tags, user, id, input, {channel});
    }
  } else if (path === 'get-records' && method === 'POST') {
    const explicitScope = optionalScope();
    if (!explicitScope && tags) {
      current();
      result = tags.getRecordsByIds(user, input.ids, {channel});
    } else {
      const id = scope(); authorize(id);
      const res = getRecords(store, user, id, input.ids);
      if (tags && res.records.length) {
        const map = tags.recordTagsMap(res.records.map(r => r.id));
        res.records = res.records.map(r => ({...r, ...(map.get(r.id) ?? {access_tags: [], topic_tags: []})}));
      }
      result = res;
    }
  } else if (path === 'extract' && method === 'POST') {
    const id = scope(); authorize(id, true);
    if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 20000) throw fail('记录须为1—20000字符');
    result = await extractDraft(store, chat, user, id, input.text);
    authorize(id, true);
  } else if (['correct', 'withdraw', 'restore', 'purge'].includes(path) && method === 'POST') {
    const explicitScope = optionalScope();
    if (!explicitScope && tags) {
      current();
      const target = typeof input.id === 'string' ? store.db.prepare('SELECT id, project_id FROM records WHERE id=?').get(input.id) : null;
      if (!target) throw fail('记录不存在或不可访问', 404);
      const writable = new Set(tags.userTags(user, {channel}).filter(t => t.role === 'writer').map(t => t.id));
      const recTags = tags.recordTagsMap([target.id]).get(target.id)?.access_tags ?? [];
      if (!recTags.some(t => writable.has(t.id))) throw fail('无此记录的操作权限', 403);
      result = store[path](user, target.project_id, input, {skipScopeCheck: true});
    } else {
      const id = scope(); authorize(id, true); result = store[path](user, id, input);
    }
  } else if (path === 'record-history' && method === 'GET') {
    const explicitScope = optionalScope();
    if (!explicitScope && tags) {
      current();
      const recId = url.searchParams.get('id');
      const target = typeof recId === 'string' ? store.db.prepare('SELECT id, project_id FROM records WHERE id=?').get(recId) : null;
      if (!target) throw fail('记录不存在或不可访问', 404);
      const readable = new Set(tags.userTags(user, {channel}).map(t => t.id));
      const recTags = tags.recordTagsMap([target.id]).get(target.id)?.access_tags ?? [];
      if (!recTags.some(t => readable.has(t.id))) throw fail('记录不存在或不可访问', 404);
      result = store.history(user, target.project_id, recId, {skipScopeCheck: true});
    } else {
      const id = scope(); authorize(id); result = store.history(user, id, url.searchParams.get('id'));
    }
  } else {
    result = await knowledgeRead({method, path, store, knowledge, tags, channel, user, scope, optionalScope, scopeIds, input, chat, authorize});
  }
  if (result === undefined) throw fail('未找到接口', 404);
  send(200, result);
  return true;
}

async function publicRoute({method, path, req, input, send, channels, bearer, groupSearch}) {
  if (path === 'wecom-group/search' && method === 'POST') {
    send(200, await groupSearch.handle(req, input));
    return true;
  }
  if (path === 'capabilities' && method === 'GET') {
    send(200, {api_version: 1, audience: 'staff', features: ['organizations', 'onboarding', 'channels', 'conversations', 'records', 'state', 'citations', 'tags', 'unified-search'], transport: 'https-json'});
    return true;
  }
  const login = /^channels\/([^/]+)\/(login|bridge|federate)$/.exec(path);
  if (login && method === 'POST') {
    const result = login[2] === 'federate' ? channels.federate(login[1], bearer, input) : login[2] === 'login'
      ? await channels.login(input.code, login[1])
      : await channels.bridge(login[1], bearer, input.external_id);
    send(200, result);
    return true;
  }
  return false;
}

async function knowledgeRead({method, path, store, knowledge, tags, channel, user, scope, optionalScope, scopeIds, input, chat, authorize}) {
  if (method === 'POST' && path === 'search') {
    const hasExplicitScopes = input.scope_ids !== undefined || Boolean(optionalScope());
    const useUnified = Boolean(tags) && (input.access_tags !== undefined || input.topic_tags !== undefined || !hasExplicitScopes);
    if (useUnified) {
      return searchUnified(store, tags, user, input, {channel});
    }
    return scopedLookup(path, store, user, scopeIds(), input, chat, authorize);
  }
  if (method === 'POST' && path === 'wiki') {
    return scopedLookup(path, store, user, scopeIds(), input, chat, authorize);
  }
  if (path === 'state' && ['GET', 'POST'].includes(method)) {
    const ids = method === 'POST' ? scopeIds() : [scope()];
    const results = ids.map(id => { authorize(id); return {scope_id:id, ...getState(store, user, id)}; });
    return {results, coverage:{scope_ids:ids, registered_items_only:true}};
  }
  if (method !== 'GET' || !['wiki-source', 'wiki-pages', 'knowledge-status'].includes(path)) return;
  const id = scope();
  authorize(id);
  if (path === 'wiki-source') {
    return store.knowledge ? {mode:'current', wiki:currentWiki(store.knowledge, id)} : {mode:'legacy'};
  }
  if (path === 'wiki-pages') {
    const pages = await listScopeWiki(store, knowledge, user, id);
    authorize(id);
    return pages;
  }
  return knowledgeStatus(store, knowledge, id);
}

function knowledgeStatus(store, knowledge, scope) {
  return {mode:store.knowledge ? 'current' : knowledge ? 'backfill' : 'legacy',
    updating:knowledge?.pending(scope) ?? false, rejected_facts:knowledge?.rejectedCount(scope) ?? 0};
}

async function scopedLookup(path, store, user, ids, input, chat, authorize) {
  const epoch = chat.epoch();
  const result = path === 'wiki'
    ? await wikiResults(store, user, ids, input.query)
    : await searchResults(store, user, ids, input);
  ids.forEach(id => authorize(id));
  if (chat.epoch() !== epoch) throw fail('检索期间资料或权限发生变化，请重新查询', 409);
  return result;
}

async function searchResults(store, user, ids, input) {
  const totalLimit = integer(input.limit, 15, 40);
  const limit = Math.max(1, Math.floor(totalLimit / ids.length));
  const results = [];
  for (const id of ids) results.push(await searchRecords(store, user, id, {...input, limit}));
  return {results, coverage: {scope_ids: ids, exhaustive: false, per_scope_limit: limit}};
}

async function wikiResults(store, user, ids, query) {
  if (typeof query !== 'string' || !query.trim() || query.length > 2000) throw fail('查询须为1—2000字符');
  const pages = await lookupWiki(store, user, ids, query);
  const updating = store.knowledge ? ids.filter(id => store.knowledge.pending(id)) : [];
  return {...(updating.length ? {updating_scope_ids: updating} : {}), pages: pages.map(({title, text, sources}) => ({
    title, text, sources: sources.map(({id, project_id, version}) => ({id, project_id, version})),
  }))};
}

function importDocumentRecords(store, knowledge, tags, user, scopeId, input, {channel = null} = {}) {
  if (typeof input.idempotency_key !== 'string' || !input.idempotency_key.trim() || input.idempotency_key.length > 128) {
    throw fail('请提供1—128字符的幂等标识');
  }
  const topicTags = input.topic_tags !== undefined ? normalizeTopicTags(input.topic_tags) : undefined;
  let chunkTexts;
  if (Array.isArray(input.chunks)) {
    if (!input.chunks.length || input.chunks.length > MAX_CHUNKS_PER_IMPORT) {
      throw fail(`分段数量须为 1—${MAX_CHUNKS_PER_IMPORT}`);
    }
    chunkTexts = input.chunks.map(chunk => typeof chunk === 'string' ? chunk : chunk?.text);
    for (const txt of chunkTexts) {
      if (typeof txt !== 'string' || !txt.trim() || txt.length > 20000) {
        throw fail('每节正文须为 1—20000 字符');
      }
    }
  } else if (typeof input.text === 'string' && input.text.trim()) {
    chunkTexts = splitDocumentChunks(input.text, {
      title: typeof input.title === 'string' ? input.title : '',
      filename: typeof input.filename === 'string' ? input.filename : '',
    }).map(c => c.text);
  } else {
    throw fail('请提供要导入的正文或分段内容');
  }

  let accessTags = null;
  if (tags) {
    if (input.access_tags !== undefined) {
      accessTags = tags.resolveRequestedAccessTags(user, input.access_tags, {channel, readOnly: false, write: true}).map(t => t.id);
    } else if (scopeId) {
      accessTags = [tags.ensureScopeTag(scopeId)];
    } else {
      accessTags = [tags.suggestAccessTag(user, chunkTexts[0], {channel}).tag.id];
    }
  }

  const total = chunkTexts.length;
  let createdCount = 0;
  let deduplicatedCount = 0;
  const records = chunkTexts.map((text, idx) => {
    const idempotency = deriveChunkIdempotencyKey(input.idempotency_key, idx + 1, total);
    const saved = tags
      ? store.addUnified(user, {
          text,
          changes: [],
          occurred_at: input.occurred_at,
          idempotency,
          access_tags: accessTags,
          topic_tags: topicTags,
        }, {channel})
      : store.add(user, scopeId, {
          text,
          changes: [],
          occurred_at: input.occurred_at,
          idempotency,
          topic_tags: topicTags,
        });
    const deduplicated = Boolean(saved.deduplicated);
    if (deduplicated) deduplicatedCount++;
    else createdCount++;
    return {
      id: saved.id,
      author_id: saved.author_id,
      project_id: saved.project_id,
      version: saved.version ?? 1,
      occurred_at: saved.occurred_at,
      recorded_at: saved.recorded_at,
      char_count: text.length,
      deduplicated,
      ...(saved.access_tags ? {access_tags: saved.access_tags} : {}),
      ...(saved.topic_tags ? {topic_tags: saved.topic_tags} : {}),
    };
  });
  const resolvedScopeId = scopeId ?? records[0]?.project_id ?? null;
  const responseAccessTags = records[0]?.access_tags;
  return {
    scope_id: resolvedScopeId,
    ...(responseAccessTags ? {access_tags: responseAccessTags} : {}),
    ...(topicTags !== undefined ? {topic_tags: topicTags} : {}),
    created_count: createdCount,
    deduplicated_count: deduplicatedCount,
    deduplicated: createdCount === 0 && deduplicatedCount > 0,
    records,
    knowledge_updating: resolvedScopeId ? (knowledge?.pending(resolvedScopeId) ?? false) : Boolean(store.knowledge),
  };
}
