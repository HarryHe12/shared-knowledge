import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createCollector} from '../src/server.mjs';
import {WeCom} from '../src/wecom.mjs';
import {DurableInbox} from '../src/inbox.mjs';
import {WxCrypto, xmlField, DEV_TOKEN, DEV_ENCODING_AES_KEY, DEV_CORP_ID} from '../src/wxcrypto.mjs';

const env = {
  WECOM_TOKEN: DEV_TOKEN,
  WECOM_ENCODING_AES_KEY: DEV_ENCODING_AES_KEY,
  WECOM_CORP_ID: DEV_CORP_ID,
  WECOM_AGENT_ID: '7',
  KB_CHANNEL_APP_ID: 'company-wecom',
  KB_CHANNEL_BRIDGE_KEY: 'bridge-key-with-at-least-24-chars',
  KB_URL: 'http://127.0.0.1:5181',
};
const wx = new WxCrypto(DEV_TOKEN, DEV_ENCODING_AES_KEY, DEV_CORP_ID);
const SAMPLE_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const SAMPLE_AMR = Buffer.from('#!AMR\n\x04\x05\x06\x07', 'latin1');

function coreMock({parseStatus = 200, roles = {alice: 'writer'}} = {}) {
  const calls = [];
  const state = {calls, parseStatus, roles, parseHits: 0, msgHits: 0};
  const json = (data, status = 200) => new Response(JSON.stringify(data), {status, headers: {'Content-Type': 'application/json'}});
  state.fetch = async (url, options) => {
    const path = new URL(url).pathname;
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({path, body});
    if (path.endsWith('/bridge')) {
      return json({
        token: 'emp-' + body.external_id,
        user: {id: body.external_id, name: body.external_id},
        identity_verified_at: '2026-01-01T00:00:00.000Z',
      });
    }
    const user = (options.headers.Authorization ?? '').replace(/^Bearer emp-/, '');
    if (path === '/api/v1/me') {
      return json({
        user: {id: user, name: user},
        scopes: [{id: 'store-a', name: '甲门店工作', tenant_id: 'company', role: state.roles[user] ?? 'writer'}],
      });
    }
    if (path === '/api/v1/logout') return json({ok: true});
    if (path === '/api/v1/documents/parse') {
      state.parseHits++;
      if (state.parseStatus !== 200) {
        return json({error: '当前服务尚未配置图片 OCR / 语音转写服务，本文件未入库。'}, state.parseStatus);
      }
      const isImg = /\.(png|jpg|jpeg|webp)$/i.test(body.filename);
      const label = isImg ? '图片 OCR 自动识别' : '语音转写（ASR）';
      const extracted = isImg ? '冷柜维修报价 600 元' : '今天甲店进货已完成';
      return json({
        filename: body.filename,
        chunk_count: 1,
        chunks: [{text: `# ${body.filename}\n\n> 来源文件：${body.filename}\n\n> 提取方式：${label}\n\n${extracted}`}],
      });
    }
    if (path === '/api/v1/conversations') return json({id: 'conv-1', scope_ids: body.scope_ids});
    if (/\/conversations\/[^/]+\/requests\/[^/]+$/.test(path)) {
      return json({status: 'completed', request_id: 'req-1', result: {kind: 'saved', answer: '记下了👌', record: {id: 'rec-1'}}});
    }
    if (/\/conversations\/[^/]+\/messages$/.test(path)) {
      state.msgHits++;
      return json({status: 'completed', request_id: 'req-1', result: {kind: 'saved', answer: '记下了👌', record: {id: 'rec-1'}}});
    }
    throw new Error('unexpected ' + path);
  };
  return state;
}

function mediaCallback(base, {user = 'alice', id = 'm1', type = 'image', mediaId = 'MEDIA_001', format = ''} = {}) {
  const extra = type === 'voice'
    ? `<MediaId>${mediaId}</MediaId><Format>${format || 'amr'}</Format>`
    : `<MediaId>${mediaId}</MediaId><PicUrl>https://example.test/p.png</PicUrl>`;
  const message = `<xml><ToUserName>${DEV_CORP_ID}</ToUserName><FromUserName>${user}</FromUserName><CreateTime>1800000000</CreateTime><MsgType>${type}</MsgType>${extra}<MsgId>${id}</MsgId><AgentID>7</AgentID></xml>`;
  const encrypted = wx.encrypt(message);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = 'test';
  const q = new URLSearchParams({timestamp, nonce, msg_signature: wx.signature(timestamp, nonce, encrypted)});
  return fetch(base + '/wecom/callback?' + q, {method: 'POST', body: '<xml><Encrypt><![CDATA[' + encrypted + ']]></Encrypt></xml>'});
}

function passive(xml) { return xmlField(wx.decrypt(xmlField(xml, 'Encrypt')).message, 'Content'); }

test('未启用多模态时企微图片和未转写语音保持安全拒绝且不入队', async () => {
  const core = coreMock();
  const wecom = {configured: true, async sendText() {}, async getMedia() { throw new Error('不应下载'); }};
  const app = createCollector({env, inbox: new DurableInbox(':memory:'), fetchImpl: core.fetch, wecom, logger: {error() {}}});
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  const base = 'http://127.0.0.1:' + app.server.address().port;
  try {
    assert.match(passive(await (await mediaCallback(base, {id: 'img-off', type: 'image'})).text()), /尚未入库/);
    assert.match(passive(await (await mediaCallback(base, {id: 'voc-off', type: 'voice'})).text()), /尚未入库/);
    assert.equal(app.inbox.db.prepare('SELECT count(*) AS n FROM collector_inbox').get().n, 0);
  } finally { await app.close(); }
});

test('启用 OCR/ASR 后企微图片与语音转写走统一入库流程，失败 501 不重试且完成后清除 media', async () => {
  const core = coreMock();
  const sent = [];
  let mediaCalls = 0;
  let failSendOnce = true;
  const wecom = {
    configured: true,
    async sendText(user, text) {
      if (failSendOnce) { failSendOnce = false; throw new Error('transient push error'); }
      sent.push({user, text});
    },
    async getMedia(mediaId) {
      mediaCalls++;
      return mediaId.startsWith('IMG')
        ? {buffer: SAMPLE_PNG, mimeType: 'image/png', filename: 'a.png'}
        : {buffer: SAMPLE_AMR, mimeType: 'audio/amr', filename: 'v.amr'};
    },
  };
  let now = 1000;
  const app = createCollector({
    env: {...env, COLLECTOR_ENABLE_MULTIMODAL: '1'},
    inbox: new DurableInbox(':memory:', {now: () => now, maxAttempts: 5}),
    fetchImpl: core.fetch,
    wecom,
    logger: {error() {}},
  });
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  const base = 'http://127.0.0.1:' + app.server.address().port;
  try {
    // 图片入队 -> 第一次推送失败 -> 重试时不重新下载或调用 OCR
    const imgResp = await mediaCallback(base, {id: 'img-1', type: 'image', mediaId: 'IMG_123'});
    assert.equal(imgResp.status, 200);
    assert.equal(await imgResp.text(), '');
    await app.worker.runOnce();
    assert.equal(mediaCalls, 1);
    assert.equal(core.parseHits, 1);
    now += 10000;
    await app.worker.runOnce();
    assert.equal(mediaCalls, 1);
    assert.equal(core.parseHits, 1);
    assert.equal(sent.length, 1);
    const imgMsg = core.calls.find(c => c.path.endsWith('/messages'));
    assert.equal(imgMsg.body.intent, 'save');
    assert.match(imgMsg.body.text, /冷柜维修报价 600 元/);

    // 语音入队 -> 提取净文本后以 auto 走统一对话
    const vocResp = await mediaCallback(base, {id: 'voc-1', type: 'voice', mediaId: 'VOC_456', format: 'amr'});
    assert.equal(vocResp.status, 200);
    await app.worker.runOnce();
    assert.equal(mediaCalls, 2);
    const vocMsg = core.calls.filter(c => c.path.endsWith('/messages')).at(-1);
    assert.equal(vocMsg.body.intent, 'auto');
    assert.equal(vocMsg.body.text, '今天甲店进货已完成');

    // 完成后 media 元数据已清除
    const rows = app.inbox.db.prepare('SELECT status, text, media, input FROM collector_inbox ORDER BY seq').all();
    assert.ok(rows.every(r => r.status === 'done' && r.text === null && r.media === null && r.input === null));

    // 只读员工拒绝且不下载附件
    core.roles.alice = 'reader';
    const roBefore = mediaCalls;
    await mediaCallback(base, {id: 'img-ro', type: 'image', mediaId: 'IMG_RO'});
    await app.worker.runOnce();
    assert.equal(mediaCalls, roBefore);
    assert.match(sent.at(-1).text, /只读/);

    // 内核返回 501（未配置 OCR/ASR）时直接终止并告知用户，不循环重试
    core.roles.alice = 'writer';
    core.parseStatus = 501;
    await mediaCallback(base, {id: 'img-501', type: 'image', mediaId: 'IMG_501'});
    await app.worker.runOnce();
    assert.match(sent.at(-1).text, /尚未配置/);
    const deadRow = app.inbox.db.prepare("SELECT status, attempts, media FROM collector_inbox WHERE id LIKE 'wecom:%' ORDER BY seq DESC LIMIT 1").get();
    assert.equal(deadRow.status, 'dead');
    assert.equal(deadRow.attempts, 1);
    assert.equal(deadRow.media, null);
  } finally { await app.close(); }
});

test('WeCom.getMedia 支持 token 过期重试并严格校验 10MB 体积上限', async () => {
  const origFetch = globalThis.fetch;
  let tokenCount = 0;
  let mediaCount = 0;
  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('/gettoken')) {
      tokenCount++;
      return new Response(JSON.stringify({errcode: 0, access_token: 'tok-' + tokenCount, expires_in: 7200}), {
        headers: {'Content-Type': 'application/json'},
      });
    }
    mediaCount++;
    if (mediaCount === 1) {
      return new Response(JSON.stringify({errcode: 40014, errmsg: 'invalid token'}), {
        headers: {'Content-Type': 'application/json'},
      });
    }
    if (u.includes('BIG_FILE')) {
      return new Response(Buffer.alloc(1024), {
        headers: {'Content-Type': 'image/png', 'Content-Length': String(11 * 1024 * 1024)},
      });
    }
    return new Response(SAMPLE_PNG, {
      headers: {'Content-Type': 'image/png', 'Content-Disposition': 'attachment; filename="pic.png"'},
    });
  };
  try {
    const wecom = new WeCom('corp', 'secret', '7');
    const res = await wecom.getMedia('M1');
    assert.equal(tokenCount, 2);
    assert.equal(mediaCount, 2);
    assert.equal(res.mimeType, 'image/png');
    assert.equal(res.filename, 'pic.png');
    assert.deepEqual(res.buffer, SAMPLE_PNG);

    await assert.rejects(() => wecom.getMedia('BIG_FILE'), err => err.status === 413 && /10 MB/.test(err.message));
  } finally {
    globalThis.fetch = origFetch;
  }
});
