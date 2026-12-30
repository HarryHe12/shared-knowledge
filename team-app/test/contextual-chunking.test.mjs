import assert from 'node:assert/strict';
import {test} from 'node:test';
import vm from 'node:vm';
import {deflateRawSync} from 'node:zlib';
import {Store} from '../src/store.mjs';
import {Auth} from '../src/auth.mjs';
import {createKnowledgeServer} from '../src/http.mjs';
import {retrieve} from '../src/retrieval.mjs';
import {
  MAX_HARD_RECORD_CHARS,
  parseDocxToMarkdown,
  parseUploadedDocument,
  splitDocumentChunks,
} from '../src/document-import.mjs';

function makeZip(files) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const [name, content] of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const data = deflateRawSync(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    localParts.push(local, nameBuf, data);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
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

test('多级 Markdown 切片保留完整层级标题路径、忽略代码围栏注释并注入短窗口承接', () => {
  const md = [
    '# 门店运营手册',
    '',
    '## 第一章 开店准备',
    '',
    '```bash',
    '# 这不是章节标题',
    'echo "cold-chain-check"',
    '```',
    '',
    '### 1.1 冷链温控规范',
    '',
    Array.from({length: 12}, (_, i) => `第${i + 1}条：每日开店前记录冷柜显示温度并核验封条完整性，偏差超过两度须立即登记报修并通知值班主管到场复核。`).join('\n\n'),
    '',
    '夜间闭店前把备用旋钮调至二档静音模式，确保存放海鲜不过度结霜。',
    '',
    '### 1.2 灯光与招牌巡检',
    '',
    '每日日落前二十分钟开启门头灯箱与迎宾射灯，检查电源定时器是否准确无误。'.repeat(6),
  ].join('\n');

  const chunks = splitDocumentChunks(md, {
    title: '门店运营手册',
    filename: 'ops-manual.md',
    topic: '冷链SOP',
    format: 'md',
    maxChars: 560,
    overlapChars: 80,
  });

  assert.ok(chunks.length >= 3, `expected >= 3 chunks, got ${chunks.length}`);
  for (const c of chunks) {
    assert.ok(c.text.length <= 560, `chunk ${c.index} exceeded maxChars: ${c.text.length}`);
    assert.equal(c.char_count, c.text.length);
    assert.equal(c.source_file, 'ops-manual.md');
    assert.equal(c.topic, '冷链SOP');
    assert.match(c.text, /来源文件：ops-manual\.md/);
    assert.match(c.text, /主题：冷链SOP/);
    assert.doesNotMatch(c.section_path, /这不是章节标题/);
  }

  // 定位包含“备用旋钮调至二档”的中段分片：正文不含标题，但 Contextual Header 必须保留完整层级路径
  const knobChunk = chunks.find(c => c.text.includes('备用旋钮调至二档'));
  assert.ok(knobChunk, 'should locate chunk containing mid-section knob rule');
  assert.deepEqual(knobChunk.heading_path, ['门店运营手册', '第一章 开店准备', '1.1 冷链温控规范']);
  assert.equal(knobChunk.section_path, '门店运营手册 > 第一章 开店准备 > 1.1 冷链温控规范');
  assert.match(knobChunk.text, /章节：门店运营手册 > 第一章 开店准备 > 1\.1 冷链温控规范/);
  assert.equal(knobChunk.has_overlap, true);
  assert.ok(knobChunk.overlap_chars > 0);
  assert.match(knobChunk.text, /> 承接上文：/);

  // 全新小节开头不应该拖入上一节的“承接上文”噪音
  const lightChunk = chunks.find(c => c.text.includes('### 1.2 灯光与招牌巡检') && c.text.startsWith(`# ${c.title}\n\n> `));
  if (lightChunk && lightChunk.index > 1) {
    const firstBodyLine = lightChunk.text.split('\n\n')[2] || '';
    if (firstBodyLine.startsWith('### 1.2 灯光与招牌巡检')) {
      assert.equal(lightChunk.has_overlap, false);
    }
  }
});

test('大表格（CSV / XLSX）跨分片重复表头且不产生冗余承接，大代码块闭合重开', () => {
  const rows = Array.from({length: 30}, (_, i) => `| 物料${i + 1} | 500g装 | ${(40 + i).toFixed(2)}元 | 华北冷链供应商${i + 1} |`);
  const sheetMd = `## 工作表：物料报价表\n\n| 物料名称 | 包装规格 | 含税单价 | 供应商 |\n| --- | --- | --- | --- |\n${rows.join('\n')}`;

  const chunks = splitDocumentChunks(sheetMd, {
    title: '年度采购价目表',
    filename: 'prices.xlsx',
    topic: '供应链报价',
    maxChars: 650,
  });

  assert.ok(chunks.length >= 2);
  for (const c of chunks) {
    assert.ok(c.text.length <= 650);
    assert.match(c.section_path, /年度采购价目表 > 工作表：物料报价表/);
    assert.match(c.text, /\| 物料名称 \| 包装规格 \| 含税单价 \| 供应商 \|/);
    assert.match(c.text, /\| --- \| --- \| --- \| --- \|/);
    if (c.index > 1) {
      assert.equal(c.has_overlap, false, 'table continuation should repeat headers instead of prose overlap');
    }
  }

  const codeBody = Array.from({length: 40}, (_, i) => `echo "line-${i + 1}-verify-cold-chain-status"`).join('\n');
  const codeMd = `## 部署脚本\n\n\`\`\`bash\n${codeBody}\n\`\`\``;
  const codeChunks = splitDocumentChunks(codeMd, {
    title: '运维脚本',
    filename: 'deploy.md',
    maxChars: 550,
  });
  assert.ok(codeChunks.length >= 2);
  for (const c of codeChunks) {
    assert.ok(c.text.length <= 550);
    const fences = c.text.match(/^```/gm) || [];
    assert.equal(fences.length % 2, 0, `chunk ${c.index} should have balanced code fences`);
  }
});

test('TXT / PDF 纯文本章节识别嵌套正确且多页 PDF 追踪页码区间', () => {
  const page1 = [
    '第一章 总则',
    '本制度适用于全部直营门店与联营门店的日常运营管理。',
    '',
    '1.1 适用范围',
    '所有门店早晚班员工都须在指定时间内完成温控与卫生检查并提交记录。'.repeat(12),
  ].join('\n');
  const page2 = [
    '继续执行早晚班交接双人复核要求，发现设备异响及时上报值班经理。'.repeat(12),
    '',
    '1.2 例外情形',
    '法定节假日营业时间调整须提前三日由品牌负责人书面审批备案。'.repeat(5),
  ].join('\n');
  const full = `${page1}\n\n${page2}`;

  const chunks = splitDocumentChunks(full, {
    title: '门店卫生管理制度',
    filename: 'hygiene.pdf',
    format: 'pdf',
    pages: [{page: 1, text: page1}, {page: 2, text: page2}],
    maxChars: 520,
    overlapChars: 60,
  });

  assert.ok(chunks.length >= 2);
  const p2Chunk = chunks.find(c => c.text.includes('法定节假日营业时间调整'));
  assert.ok(p2Chunk);
  assert.equal(p2Chunk.page_range, '2');
  assert.match(p2Chunk.text, /页码：第 2 页/);
  assert.equal(p2Chunk.section_path, '门店卫生管理制度 > 第一章 总则 > 1.2 例外情形');

  const contChunk = chunks.find(c => c.text.includes('继续执行早晚班交接双人复核'));
  assert.ok(contChunk);
  assert.deepEqual(contChunk.heading_path, ['门店卫生管理制度', '第一章 总则', '1.1 适用范围']);
});

test('DOCX 解析支持带空格标题与副标题样式，且边界长度严格不超过 20,000 字符', () => {
  const docXml = `<?xml version="1.0" encoding="UTF-8"?>
  <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:body>
      <w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>门店手册</w:t></w:r></w:p>
      <w:p><w:pPr><w:pStyle w:val="Subtitle"/></w:pPr><w:r><w:t>2027版</w:t></w:r></w:p>
      <w:p><w:pPr><w:pStyle w:val="Heading 2"/></w:pPr><w:r><w:t>排班规范</w:t></w:r></w:p>
      <w:p><w:r><w:t>提前一周发布。</w:t></w:r></w:p>
    </w:body>
  </w:document>`;
  const md = parseDocxToMarkdown(makeZip([['word/document.xml', docXml]]));
  assert.match(md, /^# 门店手册/m);
  assert.match(md, /^## 2027版/m);
  assert.match(md, /^## 排班规范/m);

  // 超长标题 + 超长文件名 + 深层超长章节路径 + emoji 代理对，严格不超过 20,000 字符硬上限
  const hugeTitle = '超长年度门店运营总纲规范文档'.repeat(12);
  const hugeFilename = 'very-long-handbook-name-'.repeat(8) + '.md';
  const hugeTopic = '跨区域供应链冷链标准与品控复盘'.repeat(5);
  const deepDoc = [
    `# ${'一级章节标题'.repeat(15)}`,
    `## ${'二级章节标题'.repeat(15)}`,
    `### ${'三级章节标题'.repeat(15)}`,
    '📦'.repeat(400) + '这是单行极长无空行正文内容，确保切分不破坏代理对。'.repeat(950),
  ].join('\n\n');

  const chunks = splitDocumentChunks(deepDoc, {
    title: hugeTitle,
    filename: hugeFilename,
    topic: hugeTopic,
    maxChars: MAX_HARD_RECORD_CHARS,
  });
  assert.ok(chunks.length >= 2);
  for (const c of chunks) {
    assert.ok(c.text.length <= MAX_HARD_RECORD_CHARS, `chunk ${c.index} length ${c.text.length} > ${MAX_HARD_RECORD_CHARS}`);
    // 不应出现孤立的高/低 UTF-16 代理项
    assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(c.text), 'no broken surrogate pair');
  }
});

test('长文档切片幂等重试一致，且不破坏历史记录兼容性，BM25 / Embedding / Rerank 均可命中中段章节', async t => {
  const store = new Store(':memory:');
  const project = store.defaultProject();
  const auth = new Auth(store, project);
  const admin = await auth.register({
    name: '管理员',
    department: '管理',
    email: 'admin@example.test',
    reason: 'init',
    password: 'AdminPassword123!',
  }, true);
  auth.manage(admin, {action: 'scope', name: '运营知识库'});
  const scope = auth.overview(admin).scopes.find(s => s.name === '运营知识库');
  const writerReg = await auth.register({
    name: '陈店长',
    department: '运营',
    email: 'chen@example.test',
    reason: 'ops',
    password: 'WriterPassword123!',
  });
  auth.manage(admin, {action: 'review', id: writerReg.id, status: 'approved', note: 'ok'});
  auth.manage(admin, {action: 'grant', id: writerReg.id, scope: scope.id, role: 'writer'});
  const session = await auth.login({email: 'chen@example.test', password: 'WriterPassword123!'});
  const user = auth.user(session.token);

  // 1) 先写入一条无上下文头部的历史旧记录，确认向后兼容
  const legacy = store.add(user, scope.id, {
    text: '旧版记录：一店早班开门时间为 09:00。',
    idempotency: 'legacy-record-001',
  });

  // 2) 确定性分段：相同文本多次调用返回完全一致结果，HTTP 重试不报 409
  const longMd = [
    '# 集团冷链与设备维保手册',
    '',
    '## 第一章 前台设备',
    '咖啡机与制冰机每日打烊后进行常规反冲洗并擦干外壳。'.repeat(35),
    '',
    '## 第二章 后厨冷链',
    '### 2.3 夜间静音与温度异常处置',
    '设备日常运行保持静音清洁并持续监控压差波动情况。'.repeat(32),
    '',
    '当后厨压差报警灯闪烁紫色时，值班主管必须把副控旋钮拨至七号安全位，并拍照登记到设备维保群。',
  ].join('\n');

  const firstRun = splitDocumentChunks(longMd, {
    title: '集团冷链与设备维保手册',
    filename: 'cold-chain.md',
    topic: '设备维保',
    maxChars: 900,
  });
  const secondRun = splitDocumentChunks(longMd, {
    title: '集团冷链与设备维保手册',
    filename: 'cold-chain.md',
    topic: '设备维保',
    maxChars: 900,
  });
  assert.deepEqual(firstRun.map(c => c.text), secondRun.map(c => c.text));

  const server = createKnowledgeServer(store, null, project);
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
    return {status: res.status, text: await res.text(), json: null};
  };

  // HTTP /kb 页面与脚本校验
  const kbHtml = await call('/kb');
  assert.equal(kbHtml.status, 200);
  assert.match(kbHtml.text, /chunk-context-bar/);
  assert.match(kbHtml.text, /file-topic-input/);
  assert.match(kbHtml.text, /manual-topic-input/);
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(kbHtml.text);
  assert.ok(scriptMatch);
  new vm.Script(scriptMatch[1], {filename: 'kb-page.contextual.js'});

  // 通过 /api/v1/documents/parse 验证带 topic 的元数据返回
  const parseRes = await fetch(baseUrl + '/api/v1/documents/parse', {
    method: 'POST',
    headers: {Authorization: 'Bearer ' + session.token, 'Content-Type': 'application/json'},
    body: JSON.stringify({
      scope_id: scope.id,
      filename: 'cold-chain.md',
      title: '集团冷链与设备维保手册',
      topic: '设备维保',
      max_chars: 900,
      content_base64: Buffer.from(longMd, 'utf8').toString('base64'),
    }),
  });
  assert.equal(parseRes.status, 200);
  const parsed = await parseRes.json();
  assert.equal(parsed.topic, '设备维保');
  assert.ok(parsed.chunk_count >= 2);
  const targetParsed = parsed.chunks.find(c => c.text.includes('七号安全位'));
  assert.ok(targetParsed);
  assert.equal(targetParsed.section_path, '集团冷链与设备维保手册 > 第二章 后厨冷链 > 2.3 夜间静音与温度异常处置');

  // 通过原始 text + 同幂等键连续导入两次，验证幂等返回同一组 ID 且无 409
  const importPayload = {
    scope_id: scope.id,
    title: '集团冷链与设备维保手册',
    filename: 'cold-chain.md',
    topic: '设备维保',
    max_chars: 900,
    text: longMd,
    idempotency_key: 'ctx-import-retry-001',
  };
  const r1 = await fetch(baseUrl + '/api/v1/documents/import', {
    method: 'POST',
    headers: {Authorization: 'Bearer ' + session.token, 'Content-Type': 'application/json'},
    body: JSON.stringify(importPayload),
  });
  assert.equal(r1.status, 200);
  const j1 = await r1.json();
  const r2 = await fetch(baseUrl + '/api/v1/documents/import', {
    method: 'POST',
    headers: {Authorization: 'Bearer ' + session.token, 'Content-Type': 'application/json'},
    body: JSON.stringify(importPayload),
  });
  assert.equal(r2.status, 200);
  const j2 = await r2.json();
  assert.deepEqual(j2.records.map(r => r.id), j1.records.map(r => r.id));

  // 确认历史旧记录完好无损
  const legacyCheck = store.db.prepare('SELECT text FROM records WHERE id=?').get(legacy.id);
  assert.equal(legacyCheck.text, '旧版记录：一店早班开门时间为 09:00。');

  // BM25 检索：查询词组合“后厨冷链 温度异常 紫色 七号安全位”（前三个词仅在 Contextual Header，后两个词在正文）
  const bm25Hits = store.search(user, scope.id, '后厨冷链 温度异常 紫色 七号安全位');
  assert.ok(bm25Hits.length >= 1);
  assert.match(bm25Hits[0].text, /七号安全位/);
  assert.match(bm25Hits[0].text, /2\.3 夜间静音与温度异常处置/);

  // 模拟 Embedding 与 Rerank 服务：验证上游收到的每个候选文档头部都含有完整章节路径与业务主题
  const seenEmbedInputs = [];
  const seenRerankDocs = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith('http://mock.embed/')) {
      const payload = JSON.parse(init.body);
      const texts = Array.isArray(payload.input) ? payload.input : [payload.input];
      seenEmbedInputs.push(...texts);
      return new Response(JSON.stringify({
        data: texts.map((txt, idx) => ({
          index: idx,
          embedding: [
            txt.includes('2.3 夜间静音与温度异常处置') || txt.includes('七号安全位') ? 1 : 0.1,
            txt.includes('设备维保') ? 0.8 : 0.1,
            txt.includes('旧版记录') ? 0.9 : 0.1,
          ],
        })),
      }), {status: 200, headers: {'Content-Type': 'application/json'}});
    }
    if (u.startsWith('http://mock.rerank/')) {
      const payload = JSON.parse(init.body);
      seenRerankDocs.push(...payload.documents);
      const results = payload.documents.map((doc, index) => ({
        index,
        relevance_score: doc.includes('2.3 夜间静音与温度异常处置') && doc.includes('七号安全位') ? 0.98 : 0.2,
      }));
      return new Response(JSON.stringify({results}), {status: 200, headers: {'Content-Type': 'application/json'}});
    }
    return origFetch(url, init);
  };
  t.after(() => { globalThis.fetch = origFetch; });

  const hybridResult = await retrieve(store, user, scope.id, '后厨冷链 夜间静音 副控旋钮 七号安全位', {
    mode: 'hybrid-rerank',
    embeddingUrl: 'http://mock.embed/v1/embeddings',
    embeddingModel: 'mock-embed',
    rerankUrl: 'http://mock.rerank/v1/rerank',
    rerankModel: 'mock-rerank',
    topK: 3,
  });

  assert.equal(hybridResult.mode, 'hybrid-rerank');
  assert.match(hybridResult.hits[0].text, /七号安全位/);
  assert.ok(seenEmbedInputs.some(t => t.includes('章节：集团冷链与设备维保手册 > 第二章 后厨冷链 > 2.3 夜间静音与温度异常处置') && t.includes('主题：设备维保')));
  assert.ok(seenRerankDocs.some(t => t.includes('章节：集团冷链与设备维保手册 > 第二章 后厨冷链 > 2.3 夜间静音与温度异常处置') && t.includes('主题：设备维保')));

  // 确保旧记录仍可被正常检索
  const legacyHit = store.search(user, scope.id, '早班开门时间');
  assert.equal(legacyHit[0]?.id, legacy.id);
});
