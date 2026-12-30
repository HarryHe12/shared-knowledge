import assert from 'node:assert/strict';
import {test} from 'node:test';
import http from 'node:http';
import vm from 'node:vm';
import {deflateSync} from 'node:zlib';
import {Store} from '../src/store.mjs';
import {Auth} from '../src/auth.mjs';
import {createKnowledgeServer} from '../src/http.mjs';
import {createMultimodalExtractor, multimodalConfig} from '../src/multimodal.mjs';
import {MAX_UPLOAD_BYTES, parseUploadedDocument} from '../src/document-import.mjs';

// Minimal valid binary headers for magic-byte validation tests.
const SAMPLE_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
const SAMPLE_JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
const SAMPLE_WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x10, 0, 0, 0]), Buffer.from('WEBP'), Buffer.from('VP8 ')]);
const SAMPLE_MP3 = Buffer.concat([Buffer.from('ID3'), Buffer.from([0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])]);
const SAMPLE_WAV = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0, 0, 0]), Buffer.from('WAVE'), Buffer.from('fmt ')]);
const SAMPLE_M4A = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftyp'), Buffer.from('M4A '), Buffer.from([0, 0, 0, 0])]);
const SAMPLE_OGG = Buffer.concat([Buffer.from('OggS'), Buffer.from([0, 2, 0, 0, 0, 0])]);
const SAMPLE_AMR = Buffer.from('#!AMR\n\x04\x05\x06\x07', 'latin1');

function makeSimplePdf(text) {
  const stream = deflateSync(Buffer.from(`BT /F1 12 Tf 72 720 Td (${text}) Tj ET`, 'latin1'));
  return Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode /Length ' + stream.length + ' >>\nstream\n', 'latin1'),
    stream,
    Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
  ]);
}

async function startMockHttp(t, handler) {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    await handler(req, res, body);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

async function startServer(t, {multimodal, model} = {}) {
  const store = new Store(':memory:');
  const project = store.defaultProject();
  const auth = new Auth(store, project);
  const admin = await auth.register({
    name: '管理员',
    department: '管理',
    email: 'admin@example.test',
    reason: '初始化',
    password: 'AdminPassword123!',
  }, true);
  auth.manage(admin, {action: 'scope', name: '一店运营'});
  auth.manage(admin, {action: 'scope', name: '总部机密'});
  const scopes = auth.overview(admin).scopes;
  const scope = scopes.find(s => s.name === '一店运营');
  const secretScope = scopes.find(s => s.name === '总部机密');

  const writerReg = await auth.register({name: '陈店长', department: '门店', email: 'writer@example.test', reason: '录入', password: 'WriterPassword123!'});
  auth.manage(admin, {action: 'review', id: writerReg.id, status: 'approved', note: '通过'});
  auth.manage(admin, {action: 'grant', id: writerReg.id, scope: scope.id, role: 'writer'});
  const writerSession = await auth.login({email: 'writer@example.test', password: 'WriterPassword123!'});

  const readerReg = await auth.register({name: '周店员', department: '门店', email: 'reader@example.test', reason: '查阅', password: 'ReaderPassword123!'});
  auth.manage(admin, {action: 'review', id: readerReg.id, status: 'approved', note: '通过'});
  auth.manage(admin, {action: 'grant', id: readerReg.id, scope: scope.id, role: 'reader'});
  const readerSession = await auth.login({email: 'reader@example.test', password: 'ReaderPassword123!'});

  const server = createKnowledgeServer(store, model ?? null, project, {multimodal});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });

  const call = async (path, {method = 'GET', token, body} = {}) => {
    const res = await fetch(baseUrl + path, {
      method,
      headers: {
        ...(token ? {Authorization: 'Bearer ' + token} : {}),
        ...(body !== undefined ? {'Content-Type': 'application/json'} : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return {status: res.status, headers: res.headers, text, json};
  };

  return {store, auth, scope, secretScope, writerSession, readerSession, call};
}

test('未配置 OCR/ASR 时返回清晰降级提示且不写入任何记录', async t => {
  const unconfigured = createMultimodalExtractor({env: {}});
  const f = await startServer(t, {multimodal: unconfigured});

  const caps = await f.call('/api/v1/capabilities');
  assert.equal(caps.status, 200);
  assert.deepEqual(caps.json.multimodal, {ocr: false, pdf_ocr: false, asr: false});
  assert.ok(caps.json.features.includes('multimodal-ingest'));

  // /kb 页面包含新格式及可编辑预览，内联脚本可正常解析
  const kb = await f.call('/kb');
  assert.equal(kb.status, 200);
  assert.match(kb.text, /\.png,\.jpg,\.jpeg,\.webp,\.mp3,\.wav,\.m4a,\.ogg,\.amr/);
  assert.match(kb.text, /<textarea id="ingest-preview"/);
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(kb.text);
  assert.ok(scriptMatch);
  new vm.Script(scriptMatch[1], {filename: 'kb-page.inline.js'});

  // 图片未配置 OCR -> 501
  const imgRes = await f.call('/api/v1/documents/parse', {
    method: 'POST',
    token: f.writerSession.token,
    body: {scope_id: f.scope.id, filename: 'receipt.png', content_base64: SAMPLE_PNG.toString('base64')},
  });
  assert.equal(imgRes.status, 501);
  assert.match(imgRes.json.error, /TEAM_OCR_URL/);
  assert.match(imgRes.json.error, /未入库/);

  // 音频未配置 ASR -> 501
  const audioRes = await f.call('/api/v1/documents/parse', {
    method: 'POST',
    token: f.writerSession.token,
    body: {scope_id: f.scope.id, filename: 'memo.mp3', content_base64: SAMPLE_MP3.toString('base64')},
  });
  assert.equal(audioRes.status, 501);
  assert.match(audioRes.json.error, /TEAM_ASR_URL/);
  assert.match(audioRes.json.error, /未入库/);

  // 扫描版 PDF 未配置 OCR -> 400 且保留 暂不支持 OCR 契约
  const scanRes = await f.call('/api/v1/documents/parse', {
    method: 'POST',
    token: f.writerSession.token,
    body: {scope_id: f.scope.id, filename: 'scan.pdf', content_base64: Buffer.from('%PDF-1.4\n%%EOF\n', 'latin1').toString('base64')},
  });
  assert.equal(scanRes.status, 400);
  assert.match(scanRes.json.error, /暂不支持 OCR/);

  // 对话消息携带附件但未配置 OCR/ASR -> 501 且无占位记录
  const conv = await f.call('/api/v1/conversations', {
    method: 'POST',
    token: f.writerSession.token,
    body: {scope_id: f.scope.id, title: '多模态测试'},
  });
  const chatImg = await f.call(`/api/v1/conversations/${conv.json.id}/messages`, {
    method: 'POST',
    token: f.writerSession.token,
    body: {
      intent: 'save',
      idempotency_key: 'mm-unconf-1',
      media: {filename: 'notice.jpg', content_base64: SAMPLE_JPG.toString('base64')},
    },
  });
  assert.equal(chatImg.status, 501);
  assert.match(chatImg.json.error, /未入库/);

  const recs = await f.call(`/api/v1/records?scope_id=${f.scope.id}`, {token: f.readerSession.token});
  assert.equal(recs.json.records.length, 0);
});

test('图片 OCR 与语音转写经本地 Mock HTTP 服务解析预览、幂等入库及权限校验', async t => {
  const ocrCalls = [];
  const asrCalls = [];

  const ocrBase = await startMockHttp(t, async (req, res, body) => {
    ocrCalls.push({url: req.url, auth: req.headers.authorization, json: JSON.parse(body.toString('utf8'))});
    res.writeHead(200, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({
      choices: [{
        message: {
          content: '| 原料 | 单价 |\n| --- | --- |\n| 鲜虾 | 46元/斤 |\n\n备注：次日早配到店。',
        },
      }],
    }));
  });

  const asrBase = await startMockHttp(t, async (req, res, body) => {
    asrCalls.push({
      url: req.url,
      auth: req.headers.authorization,
      contentType: req.headers['content-type'],
      bodyText: body.toString('latin1'),
    });
    res.writeHead(200, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({text: '一店冷柜温控已恢复至 2 摄氏度，今晚值班再复查一次。'}));
  });

  const multimodal = createMultimodalExtractor({
    env: {
      TEAM_OCR_URL: `${ocrBase}/v1/chat/completions`,
      TEAM_OCR_MODEL: 'mock-vision-ocr',
      TEAM_OCR_KEY: 'test-ocr-secret',
      TEAM_ASR_URL: `${asrBase}/v1/audio/transcriptions`,
      TEAM_ASR_MODEL: 'mock-whisper-1',
      TEAM_ASR_KEY: 'test-asr-secret',
      TEAM_ASR_LANGUAGE: 'zh',
      TEAM_ASR_PROMPT: '冷柜,鲜虾',
    },
  });

  const f = await startServer(t, {multimodal});

  const caps = await f.call('/api/v1/capabilities');
  assert.deepEqual(caps.json.multimodal, {ocr: true, pdf_ocr: true, asr: true});
  assert.ok(!caps.text.includes('test-ocr-secret'));
  assert.ok(!caps.text.includes('test-asr-secret'));
  assert.ok(!caps.text.includes(ocrBase));

  // 1) 未登录 401、只读员工 403、跨范围 403（均不得触发上游 OCR/ASR 调用）
  assert.equal((await f.call('/api/v1/documents/parse', {
    method: 'POST',
    body: {scope_id: f.scope.id, filename: 'menu.png', content_base64: SAMPLE_PNG.toString('base64')},
  })).status, 401);

  assert.equal((await f.call('/api/v1/documents/parse', {
    method: 'POST',
    token: f.readerSession.token,
    body: {scope_id: f.scope.id, filename: 'menu.png', content_base64: SAMPLE_PNG.toString('base64')},
  })).status, 403);

  assert.equal((await f.call('/api/v1/documents/parse', {
    method: 'POST',
    token: f.writerSession.token,
    body: {scope_id: f.secretScope.id, filename: 'menu.png', content_base64: SAMPLE_PNG.toString('base64')},
  })).status, 403);

  assert.equal(ocrCalls.length, 0);
  assert.equal(asrCalls.length, 0);

  // 2) 图片 OCR 解析预览（覆盖 .png / .jpg / .webp 及路径穿越文件名清洗）
  for (const [rawName, buf, expectedMime] of [
    ['../../tmp/报价单.png', SAMPLE_PNG, 'image/png'],
    ['photo.jpg', SAMPLE_JPG, 'image/jpeg'],
    ['board.webp', SAMPLE_WEBP, 'image/webp'],
  ]) {
    const parsed = await f.call('/api/v1/documents/parse', {
      method: 'POST',
      token: f.writerSession.token,
      body: {scope_id: f.scope.id, filename: rawName, content_base64: buf.toString('base64')},
    });
    assert.equal(parsed.status, 200);
    assert.equal(parsed.json.media_kind, 'image');
    assert.equal(parsed.json.extraction_method, 'ocr');
    assert.match(parsed.json.chunks[0].text, /鲜虾 \| 46元\/斤/);
    assert.match(parsed.json.chunks[0].text, /提取方式：图片 OCR 自动识别/);
    assert.ok(parsed.json.warnings.some(w => /核对/.test(w)));
    assert.ok(!parsed.json.filename.includes('..'));
    const lastCall = ocrCalls.at(-1);
    assert.equal(lastCall.auth, 'Bearer test-ocr-secret');
    assert.equal(lastCall.json.model, 'mock-vision-ocr');
    assert.ok(lastCall.json.messages[1].content[1].image_url.url.startsWith(`data:${expectedMime};base64,`));
  }

  // 导入图片 OCR 预览结果（含幂等重试）
  const imgParsed = await f.call('/api/v1/documents/parse', {
    method: 'POST',
    token: f.writerSession.token,
    body: {scope_id: f.scope.id, filename: '今日报价.png', content_base64: `data:image/png;base64,${SAMPLE_PNG.toString('base64')}`},
  });
  const import1 = await f.call('/api/v1/documents/import', {
    method: 'POST',
    token: f.writerSession.token,
    body: {
      scope_id: f.scope.id,
      filename: imgParsed.json.filename,
      chunks: imgParsed.json.chunks.map(c => c.text),
      idempotency_key: 'ocr-import-1',
    },
  });
  assert.equal(import1.status, 200);
  const importRetry = await f.call('/api/v1/documents/import', {
    method: 'POST',
    token: f.writerSession.token,
    body: {
      scope_id: f.scope.id,
      filename: imgParsed.json.filename,
      chunks: imgParsed.json.chunks.map(c => c.text),
      idempotency_key: 'ocr-import-1',
    },
  });
  assert.equal(importRetry.json.records[0].id, import1.json.records[0].id);

  // 3) 语音转写解析预览（覆盖 .mp3 / .wav / .m4a / .ogg / .amr）
  for (const [name, buf] of [
    ['note.mp3', SAMPLE_MP3],
    ['note.wav', SAMPLE_WAV],
    ['note.m4a', SAMPLE_M4A],
    ['note.ogg', SAMPLE_OGG],
    ['note.amr', SAMPLE_AMR],
  ]) {
    const parsed = await f.call('/api/v1/documents/parse', {
      method: 'POST',
      token: f.writerSession.token,
      body: {scope_id: f.scope.id, filename: name, content_base64: buf.toString('base64')},
    });
    assert.equal(parsed.status, 200);
    assert.equal(parsed.json.media_kind, 'audio');
    assert.equal(parsed.json.extraction_method, 'asr');
    assert.match(parsed.json.chunks[0].text, /提取方式：语音转写（ASR）/);
    assert.match(parsed.json.chunks[0].text, /冷柜温控已恢复至 2 摄氏度/);
    const lastAsr = asrCalls.at(-1);
    assert.equal(lastAsr.auth, 'Bearer test-asr-secret');
    assert.match(lastAsr.contentType, /multipart\/form-data/);
    assert.match(lastAsr.bodyText, /mock-whisper-1/);
    assert.match(lastAsr.bodyText, /name="language"[\s\S]*zh/);
    assert.match(lastAsr.bodyText, /name="file"; filename=/);
  }

  // 导入语音转写结果
  const wavParsed = await f.call('/api/v1/documents/parse', {
    method: 'POST',
    token: f.writerSession.token,
    body: {scope_id: f.scope.id, filename: '交接语音.wav', content_base64: SAMPLE_WAV.toString('base64')},
  });
  const asrImport = await f.call('/api/v1/documents/import', {
    method: 'POST',
    token: f.writerSession.token,
    body: {
      scope_id: f.scope.id,
      filename: wavParsed.json.filename,
      chunks: wavParsed.json.chunks.map(c => c.text),
      idempotency_key: 'asr-import-1',
    },
  });
  assert.equal(asrImport.status, 200);

  const allRecs = await f.call(`/api/v1/records?scope_id=${f.scope.id}`, {token: f.readerSession.token});
  assert.equal(allRecs.json.records.length, 2);

  // 4) 文字版 PDF 走本地解析，不触发外部 OCR 调用
  const ocrBeforePdf = ocrCalls.length;
  const textPdf = await f.call('/api/v1/documents/parse', {
    method: 'POST',
    token: f.writerSession.token,
    body: {
      scope_id: f.scope.id,
      filename: 'digital.pdf',
      content_base64: makeSimplePdf('Digital PDF Text Layer').toString('base64'),
    },
  });
  assert.equal(textPdf.status, 200);
  assert.equal(textPdf.json.extraction_method, 'local');
  assert.equal(ocrCalls.length, ocrBeforePdf);
});

test('扫描版 PDF 接入可插拔 OCR 提取、多页警告及 pdftoppm 缺失安全降级', async t => {
  const ocrBase = await startMockHttp(t, async (_req, res) => {
    res.writeHead(200, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({choices: [{message: {content: '扫描页内容：营业执照编号 123456'}}]}));
  });

  const extractor = createMultimodalExtractor({
    env: {
      TEAM_OCR_URL: `${ocrBase}/v1/chat/completions`,
      TEAM_OCR_MODEL: 'mock-ocr',
      TEAM_OCR_KEY: 'k',
      TEAM_OCR_MAX_PDF_PAGES: '2',
    },
    rasterizePdf: async () => ({pages: [SAMPLE_PNG, SAMPLE_PNG], truncated: true}),
  });

  const parsed = await parseUploadedDocument({
    filename: 'license-scan.pdf',
    content_base64: Buffer.from('%PDF-1.4\n%%EOF\n', 'latin1').toString('base64'),
  }, {extractor});
  assert.equal(parsed.media_kind, 'scanned-pdf');
  assert.equal(parsed.extraction_method, 'pdf-ocr');
  assert.equal(parsed.page_count, 2);
  assert.match(parsed.chunks[0].text, /## 第 1 页/);
  assert.match(parsed.chunks[0].text, /## 第 2 页/);
  assert.ok(parsed.warnings.some(w => /仅识别了前 2 页/.test(w)));

  // pdftoppm 缺失时应清晰报 501，不得假装成功
  const noPoppler = createMultimodalExtractor({
    env: {TEAM_OCR_URL: `${ocrBase}/v1/chat/completions`, TEAM_OCR_MODEL: 'mock-ocr'},
    rasterizePdf: async () => {
      throw Object.assign(new Error('已配置 OCR 服务，但当前服务器缺少 pdftoppm'), {status: 501});
    },
  });
  await assert.rejects(
    () => parseUploadedDocument({
      filename: 'scan.pdf',
      content_base64: Buffer.from('%PDF-1.4\n%%EOF\n', 'latin1').toString('base64'),
    }, {extractor: noPoppler}),
    err => err.status === 501 && /pdftoppm/.test(err.message),
  );
});

test('文件魔数/MIME/体积校验与上游异常零凭据泄漏', async t => {
  const secretLeak = 'SENSITIVE_GATEWAY_TOKEN_999';
  const badOcrBase = await startMockHttp(t, async (_req, res) => {
    res.writeHead(500, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({error: `upstream failed with key ${secretLeak}`}));
  });
  const redirectBase = await startMockHttp(t, async (_req, res) => {
    res.writeHead(302, {Location: badOcrBase});
    res.end();
  });
  const emptyAsrBase = await startMockHttp(t, async (_req, res) => {
    res.writeHead(200, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({text: '   '}));
  });

  // 禁止在 URL 中内嵌账号密码
  assert.throws(
    () => multimodalConfig({env: {TEAM_OCR_URL: 'http://admin:secret@127.0.0.1:9999/ocr', TEAM_OCR_MODEL: 'm'}}),
    err => err.status === 500 && /内嵌账号密码/.test(err.message),
  );

  // 魔数不符拒绝
  const dummyExtractor = createMultimodalExtractor({
    ocr: async () => '不应被调用',
    asr: async () => '不应被调用',
  });
  for (const [filename, buf] of [
    ['fake.png', SAMPLE_JPG],
    ['fake.jpg', Buffer.from('<html>not image</html>')],
    ['fake.webp', SAMPLE_WAV],
    ['fake.wav', SAMPLE_WEBP],
    ['fake.mp3', Buffer.from('not mp3 data')],
    ['fake.m4a', Buffer.from('0123456789012345')],
    ['fake.ogg', Buffer.from('RIFF0000WAVE')],
    ['fake.amr', Buffer.from('#!NOTAMR\n')],
  ]) {
    await assert.rejects(
      () => parseUploadedDocument({filename, content_base64: buf.toString('base64')}, {extractor: dummyExtractor}),
      err => err.status === 400 && /格式不符/.test(err.message),
    );
  }

  // data URL 声明 MIME 不匹配拒绝
  await assert.rejects(
    () => parseUploadedDocument({
      filename: 'evil.png',
      content_base64: `data:text/html;base64,${SAMPLE_PNG.toString('base64')}`,
    }, {extractor: dummyExtractor}),
    err => err.status === 400 && /MIME/.test(err.message),
  );

  // 超过 10 MB 拒绝 (413)
  const oversized = Buffer.alloc(MAX_UPLOAD_BYTES + 16, 0x00);
  await assert.rejects(
    () => parseUploadedDocument({filename: 'huge.png', content_base64: oversized.toString('base64')}, {extractor: dummyExtractor}),
    err => err.status === 413 && /10 MB/.test(err.message),
  );

  // 上游 500 不泄漏响应体/凭据
  const failingOcr = createMultimodalExtractor({
    env: {TEAM_OCR_URL: `${badOcrBase}/v1/chat/completions`, TEAM_OCR_MODEL: 'm', TEAM_OCR_KEY: secretLeak},
  });
  await assert.rejects(
    () => parseUploadedDocument({filename: 'a.png', content_base64: SAMPLE_PNG.toString('base64')}, {extractor: failingOcr}),
    err => err.status === 502 && /HTTP 500/.test(err.message) && !err.message.includes(secretLeak),
  );

  // 重定向被阻止，避免泄漏 Authorization
  const redirectOcr = createMultimodalExtractor({
    env: {TEAM_OCR_URL: `${redirectBase}/v1/chat/completions`, TEAM_OCR_MODEL: 'm', TEAM_OCR_KEY: secretLeak},
  });
  await assert.rejects(
    () => parseUploadedDocument({filename: 'a.png', content_base64: SAMPLE_PNG.toString('base64')}, {extractor: redirectOcr}),
    err => err.status === 502 && !err.message.includes(secretLeak),
  );

  // 空白 ASR 结果拒绝入库
  const emptyAsr = createMultimodalExtractor({
    env: {TEAM_ASR_URL: `${emptyAsrBase}/v1/audio/transcriptions`, TEAM_ASR_MODEL: 'm'},
  });
  await assert.rejects(
    () => parseUploadedDocument({filename: 'silent.wav', content_base64: SAMPLE_WAV.toString('base64')}, {extractor: emptyAsr}),
    err => err.status === 400 && /未识别出有效文字/.test(err.message),
  );
});

test('chat.mjs 支持图片/语音转写后走统一入库与问答，且不在数据库暂存原始 base64', async t => {
  let ocrCount = 0;
  let asrCount = 0;
  const multimodal = createMultimodalExtractor({
    ocr: async () => { ocrCount++; return '黑胡椒大头虾每份 98 元'; },
    asr: async () => { asrCount++; return '黑胡椒大头虾卖多少钱？'; },
  });
  const model = async (_system, input) => {
    if (input.format === 'chat') {
      return '黑胡椒大头虾每份 98 元 [1]。';
    }
    return JSON.stringify({intent: 'query', reply: ''});
  };
  const f = await startServer(t, {multimodal, model});

  const writerConv = await f.call('/api/v1/conversations', {
    method: 'POST',
    token: f.writerSession.token,
    body: {scope_id: f.scope.id, title: '店长多模态对话'},
  });
  const readerConv = await f.call('/api/v1/conversations', {
    method: 'POST',
    token: f.readerSession.token,
    body: {scope_id: f.scope.id, title: '店员只读对话'},
  });

  // 只读范围发送保存附件应直接 403，不得先调用 OCR
  const denied = await f.call(`/api/v1/conversations/${readerConv.json.id}/messages`, {
    method: 'POST',
    token: f.readerSession.token,
    body: {
      intent: 'save',
      idempotency_key: 'ro-media-1',
      media: {filename: 'price.png', content_base64: SAMPLE_PNG.toString('base64')},
    },
  });
  assert.equal(denied.status, 403);
  assert.equal(ocrCount, 0);

  // 店长发送图片（intent: save），核验入库、幂等不重复 OCR 且 DB 不存 base64
  const b64 = SAMPLE_PNG.toString('base64');
  const save1 = await f.call(`/api/v1/conversations/${writerConv.json.id}/messages`, {
    method: 'POST',
    token: f.writerSession.token,
    body: {
      intent: 'save',
      text: '新菜单价目表',
      idempotency_key: 'chat-img-1',
      media: {filename: 'menu.png', content_base64: b64},
    },
  });
  assert.equal(save1.status, 200);
  assert.equal(save1.json.result.kind, 'saved');
  assert.equal(ocrCount, 1);

  const saveRetry = await f.call(`/api/v1/conversations/${writerConv.json.id}/messages`, {
    method: 'POST',
    token: f.writerSession.token,
    body: {
      intent: 'save',
      text: '新菜单价目表',
      idempotency_key: 'chat-img-1',
      media: {filename: 'menu.png', content_base64: b64},
    },
  });
  assert.equal(saveRetry.status, 200);
  assert.equal(saveRetry.json.result.record.id, save1.json.result.record.id);
  assert.equal(ocrCount, 1);

  const reqRow = f.store.db.prepare('SELECT payload FROM chat_requests WHERE idempotency_key=?').get('chat-img-1');
  assert.equal(reqRow.payload, null);

  // 店长发送语音提问（intent: auto），转写后走统一问答
  const askRes = await f.call(`/api/v1/conversations/${writerConv.json.id}/messages`, {
    method: 'POST',
    token: f.writerSession.token,
    body: {
      intent: 'auto',
      idempotency_key: 'chat-audio-1',
      media: {filename: 'question.amr', content_base64: SAMPLE_AMR.toString('base64')},
    },
  });
  assert.equal(askRes.status, 200);
  assert.equal(askRes.json.result.kind, 'answer');
  assert.equal(asrCount, 1);
  assert.match(askRes.json.result.answer, /98/);
  assert.equal(askRes.json.result.citations[0].id, save1.json.result.record.id);
});
