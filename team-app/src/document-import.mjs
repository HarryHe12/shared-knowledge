import {createHash, randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, extname, join, posix} from 'node:path';
import {promisify} from 'node:util';
import {inflateRawSync, inflateSync} from 'node:zlib';
import {
  SUPPORTED_AUDIO_EXTENSIONS,
  SUPPORTED_IMAGE_EXTENSIONS,
  createMultimodalExtractor,
  decodeBase64Media,
  mimeForExtension,
  validateMediaMagicBytes,
} from './multimodal.mjs';

const execFileAsync = promisify(execFile);

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_CHUNK_CHARS = 19000;
export const MAX_CHUNKS_PER_IMPORT = 20;
export const MAX_EXTRACTED_CHARS = MAX_CHUNK_CHARS * MAX_CHUNKS_PER_IMPORT;
const MAX_ZIP_ENTRIES = 500;
const MAX_ZIP_ENTRY_UNCOMPRESSED = 20 * 1024 * 1024;
const MAX_ZIP_TOTAL_UNCOMPRESSED = 40 * 1024 * 1024;

export {SUPPORTED_IMAGE_EXTENSIONS, SUPPORTED_AUDIO_EXTENSIONS};
export const SUPPORTED_EXTENSIONS = new Set([
  '.md', '.markdown', '.txt', '.csv', '.docx', '.xlsx', '.pdf',
  ...SUPPORTED_IMAGE_EXTENSIONS,
  ...SUPPORTED_AUDIO_EXTENSIONS,
]);

const fail = (message, status = 400) => Object.assign(new Error(message), {status});

export function sanitizeFilename(rawName) {
  const base = basename(String(rawName || '').trim().replace(/\\/g, '/'))
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  if (!base || base === '.' || base === '..') throw fail('请提供有效的文件名');
  return base.slice(0, 180);
}

function xmlDecode(str) {
  return String(str || '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, num) => {
      const code = Number.parseInt(num, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function normalizeNewlines(text) {
  return String(text || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function escapeTableCell(value) {
  return String(value ?? '')
    .replace(/\r\n?|\n/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

function rowsToMarkdownTable(rows) {
  const cleaned = rows
    .map(row => row.map(escapeTableCell))
    .filter(row => row.some(Boolean));
  if (!cleaned.length) return '';
  const width = Math.max(...cleaned.map(r => r.length));
  const pad = row => Array.from({length: width}, (_, i) => row[i] ?? '');
  const header = pad(cleaned[0]);
  const sep = Array.from({length: width}, () => '---');
  const body = cleaned.slice(1).map(pad);
  const lines = [
    '| ' + header.join(' | ') + ' |',
    '| ' + sep.join(' | ') + ' |',
    ...body.map(r => '| ' + r.join(' | ') + ' |'),
  ];
  return lines.join('\n');
}

/**
 * 零依赖读取 ZIP 归档（从 End-of-Central-Directory 解析，兼容流式写入的 docx/xlsx）。
 */
export function readZipEntries(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) throw fail('压缩文档格式无效或文件损坏');
  const minEocd = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minEocd; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw fail('未能识别压缩文档目录，请确认文件为标准 .docx / .xlsx 格式');

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  if (totalEntries > MAX_ZIP_ENTRIES) throw fail('文档内部条目过多，无法解析');
  if (cdOffset + cdSize > buffer.length) throw fail('压缩文档目录越界或已损坏');

  const entries = new Map();
  let offset = cdOffset;
  let totalUncompressed = 0;

  for (let idx = 0; idx < totalEntries && offset + 46 <= cdOffset + cdSize; idx++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw fail('压缩文档中央目录损坏');
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLen).toString('utf8');
    offset += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue;
    if (uncompressedSize > MAX_ZIP_ENTRY_UNCOMPRESSED) throw fail('文档单个内部文件过大，超出解析上限');
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_ZIP_TOTAL_UNCOMPRESSED) throw fail('文档解压体积过大，超出解析上限');
    if (localHeaderOffset + 30 > buffer.length || buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw fail('文档条目偏移损坏');
    }
    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) throw fail('文档条目数据不完整');

    const raw = buffer.subarray(dataStart, dataEnd);
    let content;
    if (method === 0) content = raw;
    else if (method === 8) content = inflateRawSync(raw, {maxOutputLength: MAX_ZIP_ENTRY_UNCOMPRESSED});
    else continue;
    entries.set(name, content);
  }
  return entries;
}

export function parseCsvToMarkdown(csvText) {
  const text = String(csvText || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return normalizeNewlines(rowsToMarkdownTable(rows));
}

function extractParagraphText(pXml) {
  const pieces = [];
  const tokenRe = /<w:t(?:\s+[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br(?:\s+[^>]*)?\/>/g;
  let m;
  while ((m = tokenRe.exec(pXml)) !== null) {
    if (m[1] !== undefined) pieces.push(xmlDecode(m[1]));
    else if (m[0].startsWith('<w:tab')) pieces.push('\t');
    else pieces.push('\n');
  }
  return pieces.join('').trim();
}

export function parseDocxToMarkdown(buffer) {
  const entries = readZipEntries(buffer);
  const docXml = entries.get('word/document.xml')?.toString('utf8');
  if (!docXml) throw fail('未在 .docx 中找到正文内容（缺少 word/document.xml）');

  const bodyMatch = /<w:body[^>]*>([\s\S]*?)<\/w:body>/.exec(docXml);
  const body = bodyMatch ? bodyMatch[1] : docXml;
  const blocks = [];

  // 按顺序处理顶层段落与表格
  const blockRe = /<w:tbl\b[\s\S]*?<\/w:tbl>|<w:p\b[\s\S]*?<\/w:p>/g;
  let m;
  while ((m = blockRe.exec(body)) !== null) {
    const chunk = m[0];
    if (chunk.startsWith('<w:tbl')) {
      const rows = [];
      const rowRe = /<w:tr\b[\s\S]*?<\/w:tr>/g;
      let rm;
      while ((rm = rowRe.exec(chunk)) !== null) {
        const cells = [];
        const cellRe = /<w:tc\b[\s\S]*?<\/w:tc>/g;
        let cm;
        while ((cm = cellRe.exec(rm[0])) !== null) {
          const paras = [];
          const pRe = /<w:p\b[\s\S]*?<\/w:p>/g;
          let pm;
          while ((pm = pRe.exec(cm[0])) !== null) {
            const t = extractParagraphText(pm[0]);
            if (t) paras.push(t);
          }
          cells.push(paras.join(' '));
        }
        if (cells.some(Boolean)) rows.push(cells);
      }
      const tableMd = rowsToMarkdownTable(rows);
      if (tableMd) blocks.push(tableMd);
    } else {
      const text = extractParagraphText(chunk);
      if (!text) continue;
      const styleMatch = /<w:pStyle[^>]*w:val="([^"]+)"/.exec(chunk);
      const style = styleMatch ? styleMatch[1] : '';
      const headingMatch = /^(?:Heading|标题|Title)(\d)?$/i.exec(style);
      const isList = /<w:numPr\b/.test(chunk);
      if (headingMatch) {
        const level = Math.min(4, Math.max(1, Number(headingMatch[1] || 1)));
        blocks.push('#'.repeat(level) + ' ' + text);
      } else if (isList) {
        blocks.push('- ' + text);
      } else {
        blocks.push(text);
      }
    }
  }
  return normalizeNewlines(blocks.join('\n\n'));
}

function colLettersToIndex(letters) {
  let idx = 0;
  for (const ch of letters.toUpperCase()) {
    idx = idx * 26 + (ch.charCodeAt(0) - 64);
  }
  return idx - 1;
}

export function parseXlsxToMarkdown(buffer) {
  const entries = readZipEntries(buffer);
  const sharedStrings = [];
  const ssXml = entries.get('xl/sharedStrings.xml')?.toString('utf8');
  if (ssXml) {
    const siRe = /<si\b[\s\S]*?<\/si>/g;
    let m;
    while ((m = siRe.exec(ssXml)) !== null) {
      const parts = [];
      const tRe = /<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/g;
      let tm;
      while ((tm = tRe.exec(m[0])) !== null) parts.push(xmlDecode(tm[1]));
      sharedStrings.push(parts.join(''));
    }
  }

  const relMap = new Map();
  const relsXml = entries.get('xl/_rels/workbook.xml.rels')?.toString('utf8');
  if (relsXml) {
    const relRe = /<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"[^>]*\/?>/g;
    let m;
    while ((m = relRe.exec(relsXml)) !== null) {
      const target = m[2].startsWith('/') ? m[2].slice(1) : posix.normalize(posix.join('xl', m[2]));
      relMap.set(m[1], target);
    }
  }

  const sheets = [];
  const wbXml = entries.get('xl/workbook.xml')?.toString('utf8');
  if (wbXml) {
    const sheetRe = /<sheet\b([^>]*)\/?>/g;
    let m;
    while ((m = sheetRe.exec(wbXml)) !== null) {
      const attrs = m[1];
      const name = xmlDecode(/name="([^"]+)"/.exec(attrs)?.[1] || `Sheet${sheets.length + 1}`);
      const rid = /r:id="([^"]+)"/.exec(attrs)?.[1];
      const path = (rid && relMap.get(rid)) || `xl/worksheets/sheet${sheets.length + 1}.xml`;
      if (entries.has(path)) sheets.push({name, xml: entries.get(path).toString('utf8')});
    }
  }
  if (!sheets.length) {
    for (const [name, buf] of entries) {
      if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(name)) {
        sheets.push({name: basename(name, '.xml'), xml: buf.toString('utf8')});
      }
    }
  }
  if (!sheets.length) throw fail('未在 .xlsx 中找到工作表内容');

  const sections = [];
  for (const sheet of sheets) {
    const rows = [];
    const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
    let rm;
    while ((rm = rowRe.exec(sheet.xml)) !== null) {
      const rowCells = [];
      const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
      let cm;
      while ((cm = cellRe.exec(rm[1])) !== null) {
        const attrs = cm[1];
        const inner = cm[2];
        const ref = /r="([A-Z]+)\d+"/i.exec(attrs)?.[1];
        const colIdx = ref ? colLettersToIndex(ref) : rowCells.length;
        const type = /t="([^"]+)"/.exec(attrs)?.[1] || '';
        let val = '';
        if (type === 'inlineStr') {
          const parts = [];
          const tRe = /<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/g;
          let tm;
          while ((tm = tRe.exec(inner)) !== null) parts.push(xmlDecode(tm[1]));
          val = parts.join('');
        } else {
          const vMatch = /<v[^>]*>([\s\S]*?)<\/v>/.exec(inner);
          const rawVal = vMatch ? xmlDecode(vMatch[1]) : '';
          if (type === 's') val = sharedStrings[Number(rawVal)] ?? '';
          else if (type === 'b') val = rawVal === '1' ? 'TRUE' : 'FALSE';
          else val = rawVal;
        }
        if (colIdx >= 0 && colIdx < 200) rowCells[colIdx] = val;
      }
      if (rowCells.some(c => String(c || '').trim())) rows.push(rowCells);
    }
    const table = rowsToMarkdownTable(rows);
    if (table) sections.push(`## 工作表：${sheet.name}\n\n${table}`);
  }
  return normalizeNewlines(sections.join('\n\n'));
}

function unescapePdfString(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[++i];
      if (next === 'n') out += '\n';
      else if (next === 'r') out += '\r';
      else if (next === 't') out += '\t';
      else if (next === 'b') out += '\b';
      else if (next === 'f') out += '\f';
      else if (/[0-7]/.test(next)) {
        let oct = next;
        while (oct.length < 3 && i + 1 < raw.length && /[0-7]/.test(raw[i + 1])) oct += raw[++i];
        out += String.fromCharCode(Number.parseInt(oct, 8));
      } else out += next;
    } else {
      out += ch;
    }
  }
  return out;
}

function extractPdfOperatorsText(content) {
  const lines = [];
  let current = '';
  const flush = () => {
    const trimmed = current.trim();
    if (trimmed) lines.push(trimmed);
    current = '';
  };
  let i = 0;
  while (i < content.length) {
    const ch = content[i];
    if (ch === '(') {
      let depth = 1;
      let start = ++i;
      let buf = '';
      while (i < content.length && depth > 0) {
        const c = content[i];
        if (c === '\\' && i + 1 < content.length) {
          buf += c + content[i + 1];
          i += 2;
          continue;
        }
        if (c === '(') depth++;
        else if (c === ')') depth--;
        if (depth > 0) buf += c;
        i++;
      }
      const rest = content.slice(i, i + 24);
      if (/^\s*(?:Tj|'|")/.test(rest)) {
        current += unescapePdfString(buf);
        if (/^\s*['"]/.test(rest)) flush();
      } else if (start) {
        current += unescapePdfString(buf);
      }
      continue;
    }
    if (ch === '[') {
      let end = i + 1;
      let inStr = false;
      let depth = 0;
      while (end < content.length) {
        const c = content[end];
        if (inStr) {
          if (c === '\\') { end += 2; continue; }
          if (c === '(') depth++;
          else if (c === ')') {
            depth--;
            if (depth <= 0) inStr = false;
          }
        } else {
          if (c === '(') { inStr = true; depth = 1; }
          else if (c === ']') break;
        }
        end++;
      }
      const after = content.slice(end + 1, end + 12);
      if (/^\s*TJ\b/.test(after)) {
        const arrayBody = content.slice(i + 1, end);
        const pieces = [];
        let j = 0;
        while (j < arrayBody.length) {
          if (arrayBody[j] === '(') {
            let d = 1;
            j++;
            let s = '';
            while (j < arrayBody.length && d > 0) {
              const c = arrayBody[j];
              if (c === '\\' && j + 1 < arrayBody.length) { s += c + arrayBody[j + 1]; j += 2; continue; }
              if (c === '(') d++;
              else if (c === ')') d--;
              if (d > 0) s += c;
              j++;
            }
            pieces.push(unescapePdfString(s));
          } else j++;
        }
        if (pieces.length) current += pieces.join('');
        i = end + 1;
        continue;
      }
    }
    if (content.startsWith('ET', i) || content.startsWith('T*', i) || content.startsWith('Td', i) || content.startsWith('TD', i)) {
      flush();
    }
    i++;
  }
  flush();
  return lines.join('\n');
}

export function extractPdfTextFallback(buffer) {
  const latin = buffer.toString('latin1');
  if (!latin.startsWith('%PDF-')) throw fail('文件头不是有效的 PDF 文档');
  const pieces = [];
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let m;
  while ((m = streamRe.exec(latin)) !== null) {
    const startIdx = m.index;
    const dictSlice = latin.slice(Math.max(0, startIdx - 300), startIdx);
    const rawBuf = Buffer.from(m[1], 'latin1');
    let decoded = null;
    if (/\/FlateDecode\b/.test(dictSlice)) {
      try {
        decoded = inflateSync(rawBuf, {maxOutputLength: MAX_ZIP_ENTRY_UNCOMPRESSED}).toString('latin1');
      } catch {
        continue;
      }
    } else if (!/\/Filter\b/.test(dictSlice)) {
      decoded = m[1];
    }
    if (decoded && (decoded.includes('Tj') || decoded.includes('TJ'))) {
      const txt = extractPdfOperatorsText(decoded);
      if (txt) pieces.push(txt);
    }
  }
  return normalizeNewlines(pieces.join('\n\n'));
}

export async function parsePdfToMarkdown(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.subarray(0, 5).toString('latin1').startsWith('%PDF-')) {
    throw fail('文件不是有效的 PDF 文档');
  }
  let dir = null;
  try {
    dir = await mkdtemp(join(tmpdir(), 'kb-pdf-'));
    const file = join(dir, 'upload.pdf');
    await writeFile(file, buffer, {mode: 0o600});
    const {stdout} = await execFileAsync('pdftotext', ['-enc', 'UTF-8', file, '-'], {
      timeout: 15000,
      maxBuffer: MAX_ZIP_ENTRY_UNCOMPRESSED,
    });
    const text = normalizeNewlines(stdout);
    if (text) return text;
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      // pdftotext failed or timed out; fall back to pure-JS extraction below
    }
  } finally {
    if (dir) await rm(dir, {recursive: true, force: true}).catch(() => {});
  }
  return extractPdfTextFallback(buffer);
}

export function splitDocumentChunks(text, {title = '', filename = '', maxChars = MAX_CHUNK_CHARS} = {}) {
  const clean = normalizeNewlines(text);
  if (!clean) throw fail('提取后的正文为空，无法入库');
  if (clean.length > MAX_EXTRACTED_CHARS) {
    throw fail(`提取正文共 ${clean.length} 字符，超过单次导入上限（${MAX_EXTRACTED_CHARS} 字符），请拆分文件后上传`);
  }

  const displayTitle = String(title || '').trim() || (filename ? basename(filename, extname(filename)) : '导入文档');
  const baseHeader = filename
    ? `# ${displayTitle}\n\n> 来源文件：${filename}\n\n`
    : (title ? `# ${displayTitle}\n\n` : '');

  if (baseHeader.length + clean.length <= maxChars) {
    const singleText = baseHeader && !clean.startsWith('# ') ? baseHeader + clean : (filename && !clean.includes(`来源文件：${filename}`) ? `> 来源文件：${filename}\n\n` + clean : clean);
    if (singleText.length <= maxChars) {
      return [{index: 1, total: 1, title: displayTitle, char_count: singleText.length, text: singleText}];
    }
  }

  const batchTag = randomUUID().slice(0, 8);
  const reserveHeader = 180 + displayTitle.length + filename.length;
  const bodyLimit = Math.max(1000, maxChars - reserveHeader);

  // 先按二级/三级标题或空行分段
  const rawUnits = clean.split(/\n(?=#{1,3}\s)|\n\n+/).map(s => s.trim()).filter(Boolean);
  const parts = [];
  let current = '';

  const pushUnit = unit => {
    if (unit.length <= bodyLimit) {
      if (!current) {
        current = unit;
      } else if (current.length + 2 + unit.length <= bodyLimit) {
        current += '\n\n' + unit;
      } else {
        parts.push(current);
        current = unit;
      }
      return;
    }
    // 单个段落超长时按行切分，仍超长则按定长切分
    if (current) { parts.push(current); current = ''; }
    const lines = unit.split('\n');
    let buf = '';
    for (const line of lines) {
      if (line.length > bodyLimit) {
        if (buf) { parts.push(buf); buf = ''; }
        for (let offset = 0; offset < line.length; offset += bodyLimit) {
          parts.push(line.slice(offset, offset + bodyLimit));
        }
      } else if (!buf) {
        buf = line;
      } else if (buf.length + 1 + line.length <= bodyLimit) {
        buf += '\n' + line;
      } else {
        parts.push(buf);
        buf = line;
      }
    }
    if (buf) current = buf;
  };

  for (const unit of rawUnits) pushUnit(unit);
  if (current) parts.push(current);

  if (parts.length > MAX_CHUNKS_PER_IMPORT) {
    throw fail(`文档分段后为 ${parts.length} 节，超过单次导入上限（${MAX_CHUNKS_PER_IMPORT} 节），请拆分文件后上传`);
  }

  const total = parts.length;
  return parts.map((body, idx) => {
    const seq = idx + 1;
    const partTitle = `${displayTitle}（第 ${seq}/${total} 节）`;
    const meta = filename
      ? `> 来源文件：${filename} ｜ 导入批次：${batchTag} ｜ 第 ${seq}/${total} 节`
      : `> 导入批次：${batchTag} ｜ 第 ${seq}/${total} 节`;
    const full = `# ${partTitle}\n\n${meta}\n\n${body}`;
    return {index: seq, total, title: partTitle, char_count: full.length, text: full};
  });
}

export async function parseUploadedDocument({filename, content_base64, title, mime_type} = {}, {extractor} = {}) {
  const safeName = sanitizeFilename(filename);
  const ext = extname(safeName).toLowerCase();
  if (!SUPPORTED_EXTENSIONS.has(ext)) {
    throw fail(`暂不支持 ${ext || '无后缀'} 文件；当前支持 .md、.txt、.csv、.docx、.xlsx、.pdf、.png、.jpg、.jpeg、.webp、.mp3、.wav、.m4a、.ogg、.amr`);
  }
  const {buffer, declaredMime} = decodeBase64Media(content_base64, {
    ext,
    mimeType: mime_type,
    maxBytes: MAX_UPLOAD_BYTES,
  });

  const warnings = [];
  let extracted = '';
  let format = ext.slice(1);
  let mediaKind = 'document';
  let extractionMethod = 'local';
  let pageCount;
  const activeExtractor = extractor ?? createMultimodalExtractor();

  if (ext === '.md' || ext === '.markdown' || ext === '.txt') {
    format = ext === '.txt' ? 'txt' : 'md';
    extracted = normalizeNewlines(buffer.toString('utf8'));
  } else if (ext === '.csv') {
    extracted = parseCsvToMarkdown(buffer.toString('utf8'));
  } else if (ext === '.docx') {
    extracted = parseDocxToMarkdown(buffer);
  } else if (ext === '.xlsx') {
    extracted = parseXlsxToMarkdown(buffer);
  } else if (ext === '.pdf') {
    extracted = await parsePdfToMarkdown(buffer);
    if (!extracted) {
      const pdfRes = await activeExtractor.extractScannedPdf({buffer, filename: safeName});
      extracted = pdfRes.text;
      mediaKind = 'scanned-pdf';
      extractionMethod = pdfRes.extraction_method || 'pdf-ocr';
      pageCount = pdfRes.page_count;
      if (pdfRes.warnings?.length) warnings.push(...pdfRes.warnings);
    }
  } else if (SUPPORTED_IMAGE_EXTENSIONS.has(ext)) {
    validateMediaMagicBytes(buffer, ext);
    const mime = mimeForExtension(ext) || declaredMime || 'image/png';
    const ocrRes = await activeExtractor.extractImage({buffer, filename: safeName, mime});
    extracted = ocrRes.text;
    mediaKind = 'image';
    extractionMethod = ocrRes.extraction_method || 'ocr';
    if (ocrRes.warnings?.length) warnings.push(...ocrRes.warnings);
  } else if (SUPPORTED_AUDIO_EXTENSIONS.has(ext)) {
    validateMediaMagicBytes(buffer, ext);
    const mime = mimeForExtension(ext) || declaredMime || 'audio/mpeg';
    const asrRes = await activeExtractor.extractAudio({buffer, filename: safeName, mime});
    extracted = asrRes.text;
    mediaKind = 'audio';
    extractionMethod = asrRes.extraction_method || 'asr';
    if (asrRes.warnings?.length) warnings.push(...asrRes.warnings);
  }

  if (!extracted) {
    throw fail('文件未提取到有效文本内容，请确认文件不为空');
  }

  const displayTitle = String(title || '').trim() || basename(safeName, ext);
  const bodyToChunk = extractionMethod === 'ocr'
    ? `> 提取方式：图片 OCR 自动识别\n\n${extracted}`
    : extractionMethod === 'asr'
      ? `> 提取方式：语音转写（ASR）\n\n${extracted}`
      : extractionMethod === 'pdf-ocr'
        ? `> 提取方式：扫描版 PDF OCR 识别\n\n${extracted}`
        : extracted;
  const chunks = splitDocumentChunks(bodyToChunk, {title: displayTitle, filename: safeName});
  if (chunks.length > 1) {
    warnings.push(`文档超过单条 20,000 字符上限，已按章节自动拆分为 ${chunks.length} 条关联记录`);
  }
  return {
    filename: safeName,
    format,
    media_kind: mediaKind,
    extraction_method: extractionMethod,
    ...(pageCount !== undefined ? {page_count: pageCount} : {}),
    title: displayTitle,
    char_count: extracted.length,
    chunk_count: chunks.length,
    chunks,
    warnings,
  };
}

export function deriveChunkIdempotencyKey(baseKey, index, total) {
  const clean = String(baseKey || '').trim();
  if (!clean || clean.length > 128) throw fail('请提供1—128字符的幂等标识');
  if (total <= 1) return clean;
  const suffix = `#${index}/${total}`;
  if (clean.length + suffix.length <= 128) return clean + suffix;
  return createHash('sha256').update(clean).digest('hex').slice(0, 48) + suffix;
}
