import assert from 'node:assert/strict';
import {test} from 'node:test';
import vm from 'node:vm';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {deflateRawSync, deflateSync} from 'node:zlib';
import {Store} from '../src/store.mjs';
import {Auth} from '../src/auth.mjs';
import {createKnowledgeServer} from '../src/http.mjs';
import {writeScopeWiki, wikiSnapshot} from '../src/wiki.mjs';
import {
  parseCsvToMarkdown,
  parseDocxToMarkdown,
  parseXlsxToMarkdown,
  parseUploadedDocument,
  splitDocumentChunks,
} from '../src/document-import.mjs';

function makeZip(files) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const [name, content, compress = true] of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const data = compress ? deflateRawSync(raw) : raw;
    const method = compress ? 8 : 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, data);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt32LE(offset, 42);
    cdParts.push(cd, nameBuf);

    offset += local.length + nameBuf.length + data.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function makeSimplePdf(text) {
  const stream = deflateSync(Buffer.from(`BT /F1 12 Tf 72 720 Td (${text}) Tj ET`, 'latin1'));
  return Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode /Length ' + stream.length + ' >>\nstream\n', 'latin1'),
    stream,
    Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
  ]);
}

function makeSampleDocx() {
  const docXml = `<?xml version="1.0" encoding="UTF-8"?>
  <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:body>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>门店交接标准</w:t></w:r></w:p>
      <w:p><w:r><w:t>每日 21:00 前完成冷柜温控核对。</w:t></w:r></w:p>
      <w:tbl>
        <w:tr><w:tc><w:p><w:r><w:t>项目</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>要求</w:t></w:r></w:p></w:tc></w:tr>
        <w:tr><w:tc><w:p><w:r><w:t>冷藏柜</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>0-4℃</w:t></w:r></w:p></w:tc></w:tr>
      </w:tbl>
    </w:body>
  </w:document>`;
  return makeZip([['word/document.xml', docXml]]);
}

function makeSampleXlsx() {
  const workbook = `<?xml version="1.0" encoding="UTF-8"?>
  <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
    <sheets><sheet name="报价表" sheetId="1" r:id="rId1"/></sheets>
  </workbook>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?>
  <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
    <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
  </Relationships>`;
  const sharedStrings = `<?xml version="1.0" encoding="UTF-8"?>
  <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
    <si><t>物料</t></si><si><t>单价</t></si><si><t>大头虾</t></si>
  </sst>`;
  const sheet1 = `<?xml version="1.0" encoding="UTF-8"?>
  <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
    <sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
      <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>49</v></c></row>
    </sheetData>
  </worksheet>`;
  return makeZip([
    ['xl/workbook.xml', workbook],
    ['xl/_rels/workbook.xml.rels', rels],
    ['xl/sharedStrings.xml', sharedStrings],
    ['xl/worksheets/sheet1.xml', sheet1],
  ]);
}

async function startServer(t, {currentKnowledge = false, model} = {}) {
  const store = new Store(':memory:');
  const project = store.defaultProject();
  const auth = new Auth(store, project);
  const adminUser = await auth.register({
    name: '管理员',
    department: '管理',
    email: 'admin@example.test',
    reason: '初始化',
    password: 'AdminPassword123!',
  }, true);

  auth.manage(adminUser, {action: 'scope', name: '门店运营资料'});
  auth.manage(adminUser, {action: 'scope', name: '高管机密资料'});
  const scopes = auth.overview(adminUser).scopes;
  const scope = scopes.find(s => s.name === '门店运营资料');
  const secretScope = scopes.find(s => s.name === '高管机密资料');

  const writerReg = await auth.register({name: '王店长', department: '运营', email: 'writer@example.test', reason: '录入', password: 'WriterPassword123!'});
  auth.manage(adminUser, {action: 'review', id: writerReg.id, status: 'approved', note: '通过'});
  auth.manage(adminUser, {action: 'grant', id: writerReg.id, scope: scope.id, role: 'writer'});
  const writerSession = await auth.login({email: 'writer@example.test', password: 'WriterPassword123!'});

  const readerReg = await auth.register({name: '李店员', department: '门店', email: 'reader@example.test', reason: '查阅', password: 'ReaderPassword123!'});
  auth.manage(adminUser, {action: 'review', id: readerReg.id, status: 'approved', note: '通过'});
  auth.manage(adminUser, {action: 'grant', id: readerReg.id, scope: scope.id, role: 'reader'});
  const readerSession = await auth.login({email: 'reader@example.test', password: 'ReaderPassword123!'});

  const server = createKnowledgeServer(store, model ?? null, project, {currentKnowledge});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const {port} = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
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

  return {store, auth, server, baseUrl, scope, secretScope, writerSession, readerSession, call};
}

test('文档解析器支持 Markdown、CSV、DOCX、XLSX、文字 PDF 及超长文档自动分段', async () => {
  const csv = parseCsvToMarkdown('\uFEFF菜名,售价,备注\n"大头虾,黑胡椒",98,"热销""招牌"""\n');
  assert.match(csv, /\| 菜名 \| 售价 \| 备注 \|/);
  assert.match(csv, /大头虾,黑胡椒/);

  const docxMd = parseDocxToMarkdown(makeSampleDocx());
  assert.match(docxMd, /# 门店交接标准/);
  assert.match(docxMd, /冷藏柜 \| 0-4℃/);

  const xlsxMd = parseXlsxToMarkdown(makeSampleXlsx());
  assert.match(xlsxMd, /## 工作表：报价表/);
  assert.match(xlsxMd, /\| 大头虾 \| 49 \|/);

  const pdfParsed = await parseUploadedDocument({
    filename: '../../docs/guide.pdf',
    content_base64: makeSimplePdf('Store Opening Checklist 09:00').toString('base64'),
  });
  assert.equal(pdfParsed.filename, 'guide.pdf');
  assert.equal(pdfParsed.format, 'pdf');
  assert.match(pdfParsed.chunks[0].text, /Store Opening Checklist 09:00/);

  await assert.rejects(
    () => parseUploadedDocument({
      filename: 'scan.pdf',
      content_base64: Buffer.from('%PDF-1.4\n%%EOF\n', 'latin1').toString('base64'),
    }),
    err => err.status === 400 && /暂不支持 OCR/.test(err.message),
  );

  await assert.rejects(
    () => parseUploadedDocument({filename: 'bad.exe', content_base64: Buffer.from('x').toString('base64')}),
    err => err.status === 400 && /暂不支持/.test(err.message),
  );

  const longSection = Array.from({length: 60}, (_, i) => `## 第 ${i + 1} 章\n${'内容详述，确保章节边界可切分。'.repeat(35)}`).join('\n\n');
  const chunks = splitDocumentChunks(longSection, {title: '年度手册', filename: 'handbook.md'});
  assert.ok(chunks.length >= 2);
  for (const c of chunks) {
    assert.ok(c.text.length <= 19000, `chunk too large: ${c.text.length}`);
    assert.match(c.text, /年度手册（第 \d+\/\d+ 节）/);
    assert.match(c.text, /来源文件：handbook\.md/);
  }
});

test('/kb 网页入口与 /api/v1/documents 解析、分段幂等入库、倒序分页及权限边界', async t => {
  const f = await startServer(t);

  const kbRes = await f.call('/kb');
  assert.equal(kbRes.status, 200);
  assert.match(kbRes.headers.get('content-type') || '', /text\/html/);
  assert.match(kbRes.text, /知识库工作台/);
  assert.match(kbRes.text, /\.is-hidden \{ display: none !important; \}/);
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(kbRes.text);
  assert.ok(scriptMatch, '/kb should contain inline script');
  new vm.Script(scriptMatch[1], {filename: 'kb-page.inline.js'});

  const acctRes = await f.call('/account');
  assert.equal(acctRes.status, 200);
  assert.match(acctRes.text, /\/kb/);

  // 未登录拒绝
  assert.equal((await f.call(`/api/v1/wiki-pages?scope_id=${f.scope.id}`)).status, 401);
  assert.equal((await f.call('/api/v1/documents/parse', {method: 'POST', body: {scope_id: f.scope.id}})).status, 401);

  // 只读员工拒绝上传解析与导入
  const readerParse = await f.call('/api/v1/documents/parse', {
    method: 'POST',
    token: f.readerSession.token,
    body: {scope_id: f.scope.id, filename: 'note.md', content_base64: Buffer.from('# 测试').toString('base64')},
  });
  assert.equal(readerParse.status, 403);
  const readerImport = await f.call('/api/v1/documents/import', {
    method: 'POST',
    token: f.readerSession.token,
    body: {scope_id: f.scope.id, text: '无权写入', idempotency_key: 'ro-try-1'},
  });
  assert.equal(readerImport.status, 403);

  // 有写权限员工解析 .docx 与 .xlsx
  const docxParse = await f.call('/api/v1/documents/parse', {
    method: 'POST',
    token: f.writerSession.token,
    body: {
      scope_id: f.scope.id,
      filename: '交接标准.docx',
      content_base64: makeSampleDocx().toString('base64'),
    },
  });
  assert.equal(docxParse.status, 200);
  assert.equal(docxParse.json.format, 'docx');
  assert.equal(docxParse.json.chunk_count, 1);
  assert.match(docxParse.json.chunks[0].text, /门店交接标准/);

  // 幂等导入（重试返回同一记录 ID，不重复入库）
  const firstImport = await f.call('/api/v1/documents/import', {
    method: 'POST',
    token: f.writerSession.token,
    body: {
      scope_id: f.scope.id,
      filename: docxParse.json.filename,
      chunks: docxParse.json.chunks.map(c => c.text),
      occurred_at: '2026-12-17T10:00:00.000Z',
      idempotency_key: 'import-docx-001',
    },
  });
  assert.equal(firstImport.status, 200);
  assert.equal(firstImport.json.created_count, 1);

  const retryImport = await f.call('/api/v1/documents/import', {
    method: 'POST',
    token: f.writerSession.token,
    body: {
      scope_id: f.scope.id,
      filename: docxParse.json.filename,
      chunks: docxParse.json.chunks.map(c => c.text),
      occurred_at: '2026-12-17T10:00:00.000Z',
      idempotency_key: 'import-docx-001',
    },
  });
  assert.equal(retryImport.status, 200);
  assert.equal(retryImport.json.records[0].id, firstImport.json.records[0].id);

  // 超长文档自动分段导入
  const longText = Array.from({length: 50}, (_, i) => `## 章节 ${i + 1}\n${'详细规章条款内容。'.repeat(60)}`).join('\n\n');
  const multiImport = await f.call('/api/v1/documents/import', {
    method: 'POST',
    token: f.writerSession.token,
    body: {
      scope_id: f.scope.id,
      title: '长篇操作手册',
      text: longText,
      idempotency_key: 'import-long-002',
    },
  });
  assert.equal(multiImport.status, 200);
  assert.ok(multiImport.json.created_count >= 2);

  // 只读员工可按 order=desc 分页浏览最新文档，且无越权访问其他范围
  const page1 = await f.call(`/api/v1/records?scope_id=${f.scope.id}&limit=2&order=desc`, {token: f.readerSession.token});
  assert.equal(page1.status, 200);
  assert.equal(page1.json.records.length, 2);
  assert.ok(page1.json.next_after);
  assert.ok(page1.json.records[0].recorded_at >= page1.json.records[1].recorded_at);

  const page2 = await f.call(`/api/v1/records?scope_id=${f.scope.id}&limit=2&order=desc&after=${encodeURIComponent(page1.json.next_after)}`, {
    token: f.readerSession.token,
  });
  assert.equal(page2.status, 200);
  assert.ok(page2.json.records.length >= 1);
  assert.ok(!page2.json.records.some(r => page1.json.records.some(p => p.id === r.id)));

  // 跨范围拒绝
  const denied = await f.call(`/api/v1/wiki-pages?scope_id=${f.secretScope.id}`, {token: f.readerSession.token});
  assert.equal(denied.status, 403);
});

test('GET /api/v1/wiki-pages 在生效知识模式与预编译 Wiki 目录下均正确返回整理稿与原文溯源', async t => {
  // 1) 生效知识模式：后台提取完成后返回主题页及 resolved sources
  const model = async (_system, input) => {
    if (input.task === 'knowledge-verify-facts') {
      return JSON.stringify({valid: input.facts.map(f => f.index)});
    }
    return JSON.stringify({
      facts: [
        {subject: '冷柜温控', field: '标准温度', qualifier: '日常', value: '0-4℃', from: null, through: null},
      ],
    });
  };
  const live = await startServer(t, {currentKnowledge: true, model});

  const saved = await live.call('/api/v1/documents/import', {
    method: 'POST',
    token: live.writerSession.token,
    body: {
      scope_id: live.scope.id,
      title: '冷柜规范',
      text: '冷柜温控日常标准温度为 0-4℃。',
      idempotency_key: 'wiki-live-1',
    },
  });
  assert.equal(saved.status, 200);

  // 等待后台生效知识 worker 处理完成
  let wikiRes = null;
  for (let i = 0; i < 40; i++) {
    wikiRes = await live.call(`/api/v1/wiki-pages?scope_id=${live.scope.id}`, {token: live.readerSession.token});
    if (wikiRes.status === 200 && !wikiRes.json.updating && wikiRes.json.pages.length > 0) break;
    await new Promise(r => setTimeout(r, 100));
  }
  assert.equal(wikiRes.status, 200);
  assert.equal(wikiRes.json.mode, 'current');
  assert.equal(wikiRes.json.updating, false);
  assert.equal(wikiRes.json.pages.length, 1);
  assert.equal(wikiRes.json.pages[0].title, '冷柜温控');
  assert.match(wikiRes.json.pages[0].text, /0-4[℃°]/);
  assert.equal(wikiRes.json.pages[0].sources.length, 1);
  assert.equal(wikiRes.json.pages[0].sources[0].id, saved.json.records[0].id);
  assert.equal(wikiRes.json.pages[0].sources[0].author, '王店长');

  // 2) 预编译 TEAM_WIKI_DIR 模式
  const wikiDir = mkdtempSync(join(tmpdir(), 'kb-wiki-pages-'));
  const prevWikiDir = process.env.TEAM_WIKI_DIR;
  process.env.TEAM_WIKI_DIR = wikiDir;
  t.after(() => {
    if (prevWikiDir === undefined) delete process.env.TEAM_WIKI_DIR;
    else process.env.TEAM_WIKI_DIR = prevWikiDir;
    rmSync(wikiDir, {recursive: true, force: true});
  });

  const compiled = await startServer(t, {currentKnowledge: false});
  const rec = await compiled.call('/api/v1/records', {
    method: 'POST',
    token: compiled.writerSession.token,
    body: {scope_id: compiled.scope.id, text: '早班 8:30 开灯验收。', idempotency_key: 'compiled-1'},
  });
  const shortId = rec.json.id.slice(0, 8);
  const allRecs = compiled.store.records(compiled.auth.user(compiled.writerSession.token), compiled.scope.id);
  await writeScopeWiki(wikiDir, compiled.scope.id, wikiSnapshot(allRecs), [
    {title: '早班巡检', text: `- 早班 8:30 开灯验收 [^${shortId}]`},
  ]);

  const compiledWiki = await compiled.call(`/api/v1/wiki-pages?scope_id=${compiled.scope.id}`, {token: compiled.readerSession.token});
  assert.equal(compiledWiki.status, 200);
  assert.equal(compiledWiki.json.mode, 'compiled');
  assert.equal(compiledWiki.json.stale, false);
  assert.equal(compiledWiki.json.pages.length, 1);
  assert.equal(compiledWiki.json.pages[0].sources[0].id, rec.json.id);

  // 写入新记录后旧快照应标记 stale 且不再展示
  await compiled.call('/api/v1/records', {
    method: 'POST',
    token: compiled.writerSession.token,
    body: {scope_id: compiled.scope.id, text: '晚班 22:00 闭店。', idempotency_key: 'compiled-2'},
  });
  const staleWiki = await compiled.call(`/api/v1/wiki-pages?scope_id=${compiled.scope.id}`, {token: compiled.readerSession.token});
  assert.equal(staleWiki.status, 200);
  assert.equal(staleWiki.json.stale, true);
  assert.deepEqual(staleWiki.json.pages, []);
});
