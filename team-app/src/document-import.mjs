import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, extname, join, posix} from 'node:path';
import {promisify} from 'node:util';
import {inflateRawSync, inflateSync} from 'node:zlib';

const execFileAsync = promisify(execFile);

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_CHUNK_CHARS = 19000;
export const MAX_HARD_RECORD_CHARS = 20000;
export const MAX_CHUNKS_PER_IMPORT = 20;
export const MAX_EXTRACTED_CHARS = MAX_CHUNK_CHARS * MAX_CHUNKS_PER_IMPORT;
export const DEFAULT_OVERLAP_CHARS = 200;
export const MAX_TOPIC_CHARS = 80;
const MAX_HEADING_LABEL_CHARS = 60;
const MAX_SECTION_PATH_CHARS = 200;
const MAX_ZIP_ENTRIES = 500;
const MAX_ZIP_ENTRY_UNCOMPRESSED = 20 * 1024 * 1024;
const MAX_ZIP_TOTAL_UNCOMPRESSED = 40 * 1024 * 1024;

export const SUPPORTED_EXTENSIONS = new Set(['.md', '.markdown', '.txt', '.csv', '.docx', '.xlsx', '.pdf']);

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
      const headingMatch = /^(?:Heading|标题|Title)\s*(\d)?$/i.exec(style);
      const isSubtitle = /^(?:Subtitle|副标题)$/i.test(style);
      const isList = /<w:numPr\b/.test(chunk);
      if (headingMatch) {
        const level = Math.min(6, Math.max(1, Number(headingMatch[1] || 1)));
        blocks.push('#'.repeat(level) + ' ' + text);
      } else if (isSubtitle) {
        blocks.push('## ' + text);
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

function splitRawPdfPages(rawOutput) {
  const normalized = String(rawOutput || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/\u0000/g, '');
  if (!normalized.includes('\f')) {
    const single = normalizeNewlines(normalized);
    return {text: single, pages: null};
  }
  const rawPages = normalized.split('\f');
  const pages = [];
  for (let i = 0; i < rawPages.length; i++) {
    const pageText = normalizeNewlines(rawPages[i]);
    if (pageText) pages.push({page: i + 1, text: pageText});
  }
  if (!pages.length) return {text: '', pages: null};
  return {
    text: pages.map(p => p.text).join('\n\n'),
    pages: pages.length > 1 ? pages : null,
  };
}

export async function parsePdfDocument(buffer) {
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
    const parsed = splitRawPdfPages(stdout);
    if (parsed.text) return parsed;
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      // pdftotext failed or timed out; fall back to pure-JS extraction below
    }
  } finally {
    if (dir) await rm(dir, {recursive: true, force: true}).catch(() => {});
  }
  return {text: extractPdfTextFallback(buffer), pages: null};
}

export async function parsePdfToMarkdown(buffer) {
  return (await parsePdfDocument(buffer)).text;
}

function cleanInlineMeta(value, maxLen) {
  return String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[｜|]+/g, '/')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function cleanHeadingLabel(raw) {
  let label = String(raw ?? '')
    .replace(/\s+#+\s*$/, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[`*_~]+/g, '')
    .replace(/[>＞]+/g, '/')
    .replace(/[｜|]+/g, '/')
    .replace(/\s+/g, ' ')
    .trim();
  if (label.length > MAX_HEADING_LABEL_CHARS) {
    label = safeSlice(label, 0, MAX_HEADING_LABEL_CHARS - 1).trimEnd() + '…';
  }
  return label;
}

function safeSlice(str, start, end) {
  let s = start;
  let e = end ?? str.length;
  if (s > 0 && s < str.length) {
    const code = str.charCodeAt(s);
    if (code >= 0xdc00 && code <= 0xdfff) s--;
  }
  if (e > s && e < str.length) {
    const code = str.charCodeAt(e - 1);
    if (code >= 0xd800 && code <= 0xdbff) e--;
  }
  return str.slice(s, e);
}

function normalizeComparable(value) {
  return String(value || '').toLowerCase().replace(/\s+/g, '').replace(/[：:、\-_.]/g, '');
}

function formatHeadingPath(displayTitle, rawPath = [], maxPathChars = MAX_SECTION_PATH_CHARS) {
  const root = cleanHeadingLabel(displayTitle) || '导入文档';
  const cleaned = rawPath.map(cleanHeadingLabel).filter(Boolean);
  const rootKey = normalizeComparable(root);
  const full = [];
  if (!cleaned.length || normalizeComparable(cleaned[0]) !== rootKey) {
    full.push(root);
  }
  for (const label of cleaned) {
    if (!full.length || normalizeComparable(full[full.length - 1]) !== normalizeComparable(label)) {
      full.push(label);
    }
  }
  const joined = full.join(' > ');
  if (joined.length <= maxPathChars || full.length <= 1) {
    return {
      headingPath: full,
      sectionPath: joined.length <= maxPathChars
        ? joined
        : safeSlice(joined, 0, Math.max(12, maxPathChars - 1)).trimEnd() + '…',
    };
  }
  // 超长层级路径保留根节点与最深层子节点，避免丢掉文档名或当前小节
  const head = full[0];
  const tail = [];
  let used = head.length + 7; // " > … > "
  for (let i = full.length - 1; i >= 1; i--) {
    const part = full[i];
    const extra = part.length + (tail.length ? 3 : 0);
    if (used + extra > maxPathChars && tail.length > 0) break;
    if (used + extra > maxPathChars) {
      const budget = Math.max(8, maxPathChars - used - 1);
      tail.unshift(safeSlice(part, 0, budget).trimEnd() + '…');
      break;
    }
    tail.unshift(part);
    used += extra;
  }
  const display = tail.length < full.length - 1 ? [head, '…', ...tail] : [head, ...tail];
  return {headingPath: full, sectionPath: display.join(' > ')};
}

function detectPlainTextHeading(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed || trimmed.length > 60) return null;
  if (/[。！？；，,.;!?]$/.test(trimmed)) return null;
  if (/^第[一二三四五六七八九十百千万0-9]+[篇部](?:\s+.*|$)/.test(trimmed)) {
    return {level: 1, text: trimmed};
  }
  if (/^第[一二三四五六七八九十百千万0-9]+章(?:\s+.*|$)/.test(trimmed)) {
    return {level: 2, text: trimmed};
  }
  if (/^第[一二三四五六七八九十百千万0-9]+节(?:\s+.*|$)/.test(trimmed)) {
    return {level: 3, text: trimmed};
  }
  if (/^[一二三四五六七八九十百]+、\s*\S+/.test(trimmed)) {
    return {level: 2, text: trimmed};
  }
  if (/^(?:（[一二三四五六七八九十百]+）|\([一二三四五六七八九十百]+\))\s*\S+/.test(trimmed)) {
    return {level: 3, text: trimmed};
  }
  const numeric = /^(\d+(?:\.\d+){1,3})\s+([\p{Script=Han}A-Za-z].*)$/u.exec(trimmed);
  if (numeric) {
    const depth = numeric[1].split('.').length;
    return {level: Math.min(6, depth + 1), text: trimmed};
  }
  return null;
}

function isPlainHeadingAtLine(lines, i) {
  const trimmed = String(lines[i] || '').trim();
  const hit = detectPlainTextHeading(trimmed);
  if (!hit) return null;
  const prevBlank = i === 0 || !lines[i - 1].trim();
  const nextBlank = i + 1 >= lines.length || !lines[i + 1].trim();
  const isChapterMarker = /^第[一二三四五六七八九十百千万0-9]+[篇部章节](?:\s+.*|$)/.test(trimmed);
  return (prevBlank || nextBlank || isChapterMarker) ? hit : null;
}

function isTableSeparatorLine(line) {
  const t = String(line || '').trim();
  return /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(t) || /^\|\s*:?-{3,}:?\s*\|$/.test(t);
}

function buildPageSpans(clean, pages) {
  if (!Array.isArray(pages) || pages.length < 2) return null;
  const spans = [];
  let cursor = 0;
  for (const p of pages) {
    const pText = String(p?.text || '');
    if (!pText) continue;
    const idx = clean.indexOf(pText, cursor);
    if (idx >= 0) {
      spans.push({page: p.page, start: idx, end: idx + pText.length});
      cursor = idx + pText.length;
    } else {
      spans.push({page: p.page, start: cursor, end: cursor + pText.length});
      cursor += pText.length + 2;
    }
  }
  return spans.length > 1 ? spans : null;
}

function resolvePageForOffset(spans, start, end) {
  if (!spans) return {pageStart: null, pageEnd: null};
  let pageStart = null;
  let pageEnd = null;
  for (const sp of spans) {
    if (sp.end <= start) continue;
    if (sp.start >= end && pageStart !== null) break;
    if (pageStart === null) pageStart = sp.page;
    pageEnd = sp.page;
  }
  return {pageStart, pageEnd};
}

function parseStructuredBlocks(clean, {detectPlainHeadings = false, pages = null} = {}) {
  const lines = clean.split('\n');
  const lineOffsets = [];
  let pos = 0;
  for (const line of lines) {
    lineOffsets.push(pos);
    pos += line.length + 1;
  }
  const pageSpans = buildPageSpans(clean, pages);

  const hasAtxHeadings = (() => {
    let fence = null;
    for (const line of lines) {
      const fm = /^(`{3,}|~{3,})/.exec(line.trim());
      if (fm) {
        if (!fence) fence = fm[1];
        else if (fm[1][0] === fence[0] && fm[1].length >= fence.length) fence = null;
        continue;
      }
      if (!fence && /^#{1,6}\s+\S/.test(line.trim())) return true;
    }
    return false;
  })();
  const allowPlain = Boolean(detectPlainHeadings) && !hasAtxHeadings;

  const stack = [];
  const currentPath = () => stack.map(h => h.text);
  const pushHeading = (level, label) => {
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    stack.push({level, text: label});
  };
  const blocks = [];
  const makeBlock = (type, text, startLine, endLine, extra = {}) => {
    const startOffset = lineOffsets[startLine] ?? 0;
    const endOffset = (lineOffsets[endLine] ?? startOffset) + (lines[endLine]?.length ?? 0);
    const {pageStart, pageEnd} = resolvePageForOffset(pageSpans, startOffset, endOffset);
    return {
      type,
      text,
      headingPath: currentPath(),
      pageStart,
      pageEnd,
      ...extra,
    };
  };

  let i = 0;
  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed) {
      i++;
      continue;
    }

    // 1. 代码围栏（内部 # 注释不作为标题）
    const fenceMatch = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const fenceChar = marker[0];
      const lang = fenceMatch[2].trim();
      const start = i++;
      let closed = false;
      while (i < lines.length) {
        const closeMatch = /^(`{3,}|~{3,})\s*$/.exec(lines[i].trim());
        if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= marker.length) {
          closed = true;
          i++;
          break;
        }
        i++;
      }
      const end = i - 1;
      const codeLines = lines.slice(start, end + 1);
      blocks.push(makeBlock('code', codeLines.join('\n'), start, end, {
        fenceMarker: marker,
        fenceLang: lang,
        bodyLines: codeLines.slice(1, closed ? -1 : undefined),
      }));
      continue;
    }

    // 2. Markdown ATX 标题
    const atxMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (atxMatch) {
      const level = atxMatch[1].length;
      const label = cleanHeadingLabel(atxMatch[2]);
      if (label) pushHeading(level, label);
      blocks.push(makeBlock('heading', raw.trimEnd(), i, i, {headingLevel: level}));
      i++;
      continue;
    }

    // 3. Markdown 表格（支持跨分片保留表头）
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      const start = i;
      const headerLine = lines[i];
      const separatorLine = lines[i + 1];
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(lines[i]);
        i++;
      }
      const end = i - 1;
      blocks.push(makeBlock('table', [headerLine, separatorLine, ...rows].join('\n'), start, end, {
        tableHeader: [headerLine, separatorLine].join('\n'),
        tableRows: rows,
      }));
      continue;
    }

    // 4. TXT / PDF 无 # 结构化标题识别（保守启发式，仅当无 ATX 标题时启用）
    if (allowPlain) {
      const plainHeading = isPlainHeadingAtLine(lines, i);
      if (plainHeading) {
        const label = cleanHeadingLabel(plainHeading.text);
        if (label) pushHeading(plainHeading.level, label);
        blocks.push(makeBlock('heading', raw.trimEnd(), i, i, {headingLevel: plainHeading.level}));
        i++;
        continue;
      }
    }

    // 5. 普通段落 / 列表块（遇到空行、代码围栏、ATX 标题、表格或纯文本标题时结束）
    const start = i;
    const isListStart = /^(?:[-*+]|\d+[.)])\s+/.test(trimmed);
    const paraLines = [raw];
    i++;
    while (i < lines.length) {
      const curTrim = lines[i].trim();
      if (!curTrim) break;
      if (/^(`{3,}|~{3,})/.test(curTrim)) break;
      if (/^#{1,6}\s+\S/.test(curTrim)) break;
      if (curTrim.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) break;
      if (allowPlain && isPlainHeadingAtLine(lines, i)) break;
      paraLines.push(lines[i]);
      i++;
    }
    const end = i - 1;
    blocks.push(makeBlock(isListStart ? 'list' : 'paragraph', paraLines.join('\n'), start, end));
  }

  return blocks;
}

function splitLongTextBySentence(text, maxLen) {
  if (text.length <= maxLen) return [text];
  const chunks = [];
  let offset = 0;
  while (offset < text.length) {
    if (offset + maxLen >= text.length) {
      chunks.push(text.slice(offset).trim());
      break;
    }
    const windowEnd = offset + maxLen;
    const slice = safeSlice(text, offset, windowEnd);
    const minBreak = Math.floor(slice.length * 0.45);
    let breakPos = -1;
    for (let k = slice.length - 1; k >= minBreak; k--) {
      if (/[。！？；.!?\n]/.test(slice[k])) {
        breakPos = k + 1;
        break;
      }
    }
    if (breakPos < 0) {
      for (let k = slice.length - 1; k >= minBreak; k--) {
        if (/[，、,;\s]/.test(slice[k])) {
          breakPos = k + 1;
          break;
        }
      }
    }
    const end = breakPos > 0 ? offset + breakPos : offset + slice.length;
    const piece = text.slice(offset, end).trim();
    if (piece) chunks.push(piece);
    offset = end;
    while (offset < text.length && /\s/.test(text[offset])) offset++;
  }
  return chunks.filter(Boolean);
}

function extractOverlapSnippet(prevBody, maxOverlap) {
  if (!maxOverlap || maxOverlap < 20 || !prevBody) return '';
  const cleanedLines = String(prevBody)
    .split('\n')
    .filter(line => !/^\s*>\s*承接上文[：:]/.test(line));
  const flat = cleanedLines.join(' ').replace(/\s+/g, ' ').trim();
  if (!flat) return '';
  const tail = flat.length <= maxOverlap ? flat : safeSlice(flat, flat.length - maxOverlap, flat.length);
  if (flat.length <= maxOverlap) return tail;
  // 尽量从完整句首或词边界开始截取
  const boundaryIdx = tail.search(/[。！？；.!?;]\s*/);
  if (boundaryIdx >= 0 && boundaryIdx < tail.length - 16) {
    const trimmed = tail.slice(boundaryIdx + 1).trim();
    if (trimmed.length >= 16) return trimmed;
  }
  const spaceIdx = tail.indexOf(' ');
  if (spaceIdx > 0 && spaceIdx < Math.floor(tail.length * 0.4)) {
    const trimmed = tail.slice(spaceIdx + 1).trim();
    if (trimmed.length >= 16) return trimmed;
  }
  return tail.trim();
}

function splitOversizedBlock(block, bodyLimit) {
  if (block.text.length <= bodyLimit) return [{...block, continuation: false}];
  const pieces = [];

  if (block.type === 'table' && block.tableHeader && Array.isArray(block.tableRows)) {
    const headerPrefix = block.tableHeader + '\n';
    const rowBudget = bodyLimit - headerPrefix.length;
    if (rowBudget >= 60) {
      let buf = [];
      let bufLen = headerPrefix.length;
      const flush = () => {
        if (!buf.length) return;
        pieces.push({
          ...block,
          text: headerPrefix + buf.join('\n'),
          continuation: pieces.length > 0,
          isTableSplit: true,
        });
        buf = [];
        bufLen = headerPrefix.length;
      };
      for (const row of block.tableRows) {
        if (row.length > rowBudget) {
          flush();
          for (const seg of splitLongTextBySentence(row, rowBudget)) {
            pieces.push({
              ...block,
              text: headerPrefix + seg,
              continuation: pieces.length > 0,
              isTableSplit: true,
            });
          }
          continue;
        }
        const need = buf.length ? row.length + 1 : row.length;
        if (bufLen + need > bodyLimit && buf.length) flush();
        buf.push(row);
        bufLen += (buf.length > 1 ? 1 : 0) + row.length;
      }
      flush();
      return pieces;
    }
  }

  if (block.type === 'code' && block.fenceMarker) {
    const open = block.fenceMarker + (block.fenceLang || '');
    const close = block.fenceMarker;
    const lineBudget = bodyLimit - open.length - close.length - 4;
    if (lineBudget >= 60) {
      let buf = [];
      let bufLen = 0;
      const flush = () => {
        if (!buf.length) return;
        pieces.push({
          ...block,
          text: `${open}\n${buf.join('\n')}\n${close}`,
          continuation: pieces.length > 0,
          isCodeSplit: true,
        });
        buf = [];
        bufLen = 0;
      };
      for (const line of block.bodyLines || []) {
        if (line.length > lineBudget) {
          flush();
          for (let off = 0; off < line.length; ) {
            const seg = safeSlice(line, off, off + lineBudget);
            pieces.push({
              ...block,
              text: `${open}\n${seg}\n${close}`,
              continuation: pieces.length > 0,
              isCodeSplit: true,
            });
            off += seg.length;
          }
          continue;
        }
        const need = buf.length ? line.length + 1 : line.length;
        if (bufLen + need > lineBudget && buf.length) flush();
        buf.push(line);
        bufLen += (buf.length > 1 ? 1 : 0) + line.length;
      }
      flush();
      return pieces;
    }
  }

  // 普通段落或列表按行切分，单行超长再按句切分
  const lines = block.text.split('\n');
  let buf = '';
  const flush = () => {
    if (!buf) return;
    pieces.push({...block, text: buf, continuation: pieces.length > 0});
    buf = '';
  };
  for (const line of lines) {
    if (line.length > bodyLimit) {
      flush();
      for (const seg of splitLongTextBySentence(line, bodyLimit)) {
        pieces.push({...block, text: seg, continuation: pieces.length > 0});
      }
      continue;
    }
    if (!buf) buf = line;
    else if (buf.length + 1 + line.length <= bodyLimit) buf += '\n' + line;
    else {
      flush();
      buf = line;
    }
  }
  flush();
  return pieces;
}

function formatPageRange(pageStart, pageEnd) {
  if (!pageStart) return null;
  if (!pageEnd || pageEnd <= pageStart) return String(pageStart);
  return `${pageStart}-${pageEnd}`;
}

function injectSingleChunkMeta(clean, displayTitle, metaLine) {
  if (!metaLine) {
    if (!clean.startsWith('# ') && displayTitle) {
      return `# ${displayTitle}\n\n${clean}`;
    }
    return clean;
  }
  const blockquote = `> ${metaLine}`;
  if (clean.startsWith('# ')) {
    const firstBreak = clean.indexOf('\n');
    if (firstBreak < 0) return `${clean}\n\n${blockquote}`;
    const firstLine = clean.slice(0, firstBreak);
    const rest = clean.slice(firstBreak + 1).replace(/^\n+/, '');
    return rest ? `${firstLine}\n\n${blockquote}\n\n${rest}` : `${firstLine}\n\n${blockquote}`;
  }
  return `# ${displayTitle}\n\n${blockquote}\n\n${clean}`;
}

export function splitDocumentChunks(
  text,
  {
    title = '',
    filename = '',
    topic = '',
    maxChars = MAX_CHUNK_CHARS,
    overlapChars = DEFAULT_OVERLAP_CHARS,
    format = '',
    pages = null,
  } = {},
) {
  const clean = normalizeNewlines(text);
  if (!clean) throw fail('提取后的正文为空，无法入库');
  if (clean.length > MAX_EXTRACTED_CHARS) {
    throw fail(`提取正文共 ${clean.length} 字符，超过单次导入上限（${MAX_EXTRACTED_CHARS} 字符），请拆分文件后上传`);
  }
  const numericMax = Number(maxChars);
  if (!Number.isFinite(numericMax) || numericMax < 300) {
    throw fail('分段长度上限须不小于 300 字符');
  }
  const hardLimit = Math.min(MAX_HARD_RECORD_CHARS, Math.floor(numericMax));
  const safeFilename = filename ? cleanInlineMeta(filename, 180) : '';
  const cleanTopic = topic ? cleanInlineMeta(topic, MAX_TOPIC_CHARS) : '';
  const displayTitle = cleanInlineMeta(title, 120) || (safeFilename ? basename(safeFilename, extname(safeFilename)) : '导入文档');
  const detectPlainHeadings = format === 'txt' || format === 'pdf' || !format;
  const blocks = parseStructuredBlocks(clean, {detectPlainHeadings, pages});
  const firstHeading = blocks.find(b => b.headingPath?.length)?.headingPath ?? [];
  const uniquePaths = [];
  const seenPath = new Set();
  for (const b of blocks) {
    const formatted = formatHeadingPath(displayTitle, b.headingPath).sectionPath;
    if (!seenPath.has(formatted)) {
      seenPath.add(formatted);
      uniquePaths.push(formatted);
    }
  }

  // 单节场景：保持克制，不重复注入多节批次号，但保留来源文件/业务主题/章节路径元数据
  const singleMetaParts = [];
  if (safeFilename && !clean.includes(`来源文件：${safeFilename}`)) {
    singleMetaParts.push(`来源文件：${safeFilename}`);
  }
  if (cleanTopic && !clean.includes(`主题：${cleanTopic}`)) {
    singleMetaParts.push(`主题：${cleanTopic}`);
  }
  const singleMetaLine = singleMetaParts.join(' ｜ ');
  const singlePageRange = formatPageRange(
    blocks.find(b => b.pageStart)?.pageStart ?? null,
    [...blocks].reverse().find(b => b.pageEnd)?.pageEnd ?? null,
  );
  const singleText = (!safeFilename && !cleanTopic && !String(title || '').trim())
    ? clean
    : injectSingleChunkMeta(clean, displayTitle, singleMetaLine);
  if (singleText.length <= hardLimit) {
    const {headingPath, sectionPath} = formatHeadingPath(displayTitle, firstHeading);
    return [{
      index: 1,
      total: 1,
      title: displayTitle,
      heading_path: headingPath,
      section_path: sectionPath,
      covered_paths: uniquePaths,
      context_header: singleMetaLine,
      source_file: safeFilename || null,
      topic: cleanTopic || null,
      page_range: singlePageRange,
      has_overlap: false,
      overlap_chars: 0,
      char_count: singleText.length,
      text: singleText,
    }];
  }

  // 确定性批次标识：相同内容与元数据重试时生成完全一致的分段文本，保障幂等语义
  const batchTag = createHash('sha256')
    .update(JSON.stringify([displayTitle, safeFilename, cleanTopic, clean]))
    .digest('hex')
    .slice(0, 8);

  const sectionPathBudget = Math.min(MAX_SECTION_PATH_CHARS, Math.max(80, Math.floor(hardLimit * 0.25)));
  const requestedOverlap = Number.isFinite(Number(overlapChars)) ? Math.max(0, Math.floor(Number(overlapChars))) : DEFAULT_OVERLAP_CHARS;
  const approxHeaderLen = (
    displayTitle.length + 18 +
    (safeFilename ? safeFilename.length + 8 : 0) +
    (cleanTopic ? cleanTopic.length + 6 : 0) +
    sectionPathBudget + 6 +
    36 + // 页码 + 导入批次 + 节序位 + 分隔符
    24
  );
  const rawBodySpace = Math.max(120, hardLimit - approxHeaderLen);
  const effectiveOverlap = Math.min(requestedOverlap, Math.floor(rawBodySpace * 0.15));
  const overlapReserve = effectiveOverlap > 0 ? effectiveOverlap + 14 : 0;
  const bodyLimit = Math.max(100, rawBodySpace - overlapReserve);

  // 将超长单块先按语义边界（表行/代码围栏/句尾）拆开
  const expanded = [];
  for (const block of blocks) {
    if (block.text.length <= bodyLimit) {
      expanded.push({...block, continuation: false});
    } else {
      expanded.push(...splitOversizedBlock(block, bodyLimit));
    }
  }

  // 组合分段并避免在分段末尾遗留孤立标题
  const rawChunks = [];
  let currentBlocks = [];
  let currentLen = 0;

  const flushChunk = () => {
    if (!currentBlocks.length) return;
    rawChunks.push(currentBlocks);
    currentBlocks = [];
    currentLen = 0;
  };

  for (let idx = 0; idx < expanded.length; idx++) {
    const unit = expanded[idx];
    const sep = currentBlocks.length ? 2 : 0;
    if (!currentBlocks.length || currentLen + sep + unit.text.length <= bodyLimit) {
      currentBlocks.push(unit);
      currentLen += sep + unit.text.length;
      continue;
    }

    // 把当前分段末尾的连续“孤立标题”顺延至下一分段，使其与其正文保持同行
    const carriedHeadings = [];
    while (currentBlocks.length > 1 && currentBlocks[currentBlocks.length - 1].type === 'heading') {
      carriedHeadings.unshift(currentBlocks.pop());
    }
    if (carriedHeadings.length) {
      const carriedLen = carriedHeadings.reduce((sum, b, i) => sum + b.text.length + (i > 0 ? 2 : 0), 0);
      if (carriedLen + 2 + unit.text.length <= bodyLimit) {
        flushChunk();
        currentBlocks = [...carriedHeadings, unit];
        currentLen = carriedLen + 2 + unit.text.length;
        continue;
      }
      // 标题本身过长时放回原分段避免死循环
      currentBlocks.push(...carriedHeadings);
    }

    flushChunk();
    currentBlocks = [unit];
    currentLen = unit.text.length;
  }
  flushChunk();

  if (rawChunks.length > MAX_CHUNKS_PER_IMPORT) {
    throw fail(`文档分段后为 ${rawChunks.length} 节，超过单次导入上限（${MAX_CHUNKS_PER_IMPORT} 节），请拆分文件后上传`);
  }

  const total = rawChunks.length;
  const results = [];
  let prevBodyRaw = '';

  for (let idx = 0; idx < total; idx++) {
    const seq = idx + 1;
    const chunkBlocks = rawChunks[idx];
    const firstBlock = chunkBlocks[0];
    const activeRawPath = firstBlock.headingPath?.length ? firstBlock.headingPath : [];
    const {headingPath, sectionPath} = formatHeadingPath(displayTitle, activeRawPath, sectionPathBudget);
    const coveredSet = new Set();
    for (const b of chunkBlocks) {
      coveredSet.add(formatHeadingPath(displayTitle, b.headingPath, sectionPathBudget).sectionPath);
    }
    const pageStart = chunkBlocks.find(b => b.pageStart)?.pageStart ?? null;
    const pageEnd = [...chunkBlocks].reverse().find(b => b.pageEnd)?.pageEnd ?? null;
    const pageRange = formatPageRange(pageStart, pageEnd);

    const bodyText = chunkBlocks.map(b => b.text).join('\n\n');
    const prevLastBlock = idx > 0 ? rawChunks[idx - 1][rawChunks[idx - 1].length - 1] : null;
    const sameSection = Boolean(
      prevLastBlock &&
      firstBlock.type !== 'heading' &&
      !firstBlock.isTableSplit &&
      !firstBlock.isCodeSplit &&
      (
        firstBlock.continuation ||
        (
          prevLastBlock.headingPath?.length &&
          normalizeComparable(prevLastBlock.headingPath.join('/')) === normalizeComparable(activeRawPath.join('/'))
        )
      )
    );
    let overlapText = sameSection && effectiveOverlap > 0
      ? extractOverlapSnippet(prevBodyRaw, effectiveOverlap)
      : '';

    const partTitle = `${displayTitle}（第 ${seq}/${total} 节）`;
    const buildFull = (secPath, ovText) => {
      const metaParts = [];
      if (safeFilename) metaParts.push(`来源文件：${safeFilename}`);
      metaParts.push(`章节：${secPath}`);
      if (cleanTopic) metaParts.push(`主题：${cleanTopic}`);
      if (pageRange) metaParts.push(`页码：第 ${pageRange} 页`);
      metaParts.push(`导入批次：${batchTag}`);
      metaParts.push(`第 ${seq}/${total} 节`);
      const metaLine = metaParts.join(' ｜ ');
      const overlapLine = ovText ? `> 承接上文：${ovText}\n\n` : '';
      const full = `# ${partTitle}\n\n> ${metaLine}\n\n${overlapLine}${bodyText}`;
      return {metaLine, full};
    };

    let currentSectionPath = sectionPath;
    let built = buildFull(currentSectionPath, overlapText);
    if (built.full.length > hardLimit && overlapText) {
      const excess = built.full.length - hardLimit;
      const keep = overlapText.length - excess - 1;
      overlapText = keep >= 20 ? safeSlice(overlapText, overlapText.length - keep, overlapText.length).trim() : '';
      built = buildFull(currentSectionPath, overlapText);
    }
    if (built.full.length > hardLimit) {
      const shrunkBudget = Math.max(24, sectionPathBudget - (built.full.length - hardLimit));
      currentSectionPath = formatHeadingPath(displayTitle, activeRawPath, shrunkBudget).sectionPath;
      built = buildFull(currentSectionPath, overlapText);
    }

    if (built.full.length > hardLimit) {
      throw fail(`第 ${seq} 节长度（${built.full.length}）超过上限（${hardLimit} 字符），请调大 maxChars 或缩短标题`);
    }

    prevBodyRaw = chunkBlocks
      .filter(b => b.type !== 'code' && b.type !== 'table' && b.type !== 'heading')
      .map(b => b.text)
      .join('\n\n') || bodyText;

    results.push({
      index: seq,
      total,
      title: partTitle,
      heading_path: headingPath,
      section_path: currentSectionPath,
      covered_paths: [...coveredSet],
      context_header: built.metaLine,
      source_file: safeFilename || null,
      topic: cleanTopic || null,
      page_range: pageRange,
      has_overlap: Boolean(overlapText),
      overlap_chars: overlapText.length,
      char_count: built.full.length,
      text: built.full,
    });
  }

  return results;
}

export async function parseUploadedDocument({filename, content_base64, title, topic, max_chars} = {}) {
  const safeName = sanitizeFilename(filename);
  const ext = extname(safeName).toLowerCase();
  if (!SUPPORTED_EXTENSIONS.has(ext)) {
    throw fail(`暂不支持 ${ext || '无后缀'} 文件；当前支持 .md、.txt、.csv、.docx、.xlsx、.pdf`);
  }
  if (typeof content_base64 !== 'string' || !content_base64.trim()) {
    throw fail('请提供有效的文件内容');
  }
  const stripped = content_base64.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/=]*$/.test(stripped)) throw fail('文件内容编码无效');
  const buffer = Buffer.from(stripped, 'base64');
  if (!buffer.length) throw fail('上传的文件为空');
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw fail(`文件超过 ${Math.floor(MAX_UPLOAD_BYTES / 1024 / 1024)} MB 限制`);
  }

  const warnings = [];
  let extracted = '';
  let pdfPages = null;
  let format = ext.slice(1);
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
    const pdfResult = await parsePdfDocument(buffer);
    extracted = pdfResult.text;
    pdfPages = pdfResult.pages;
    if (!extracted) {
      throw fail('未能从该 PDF 提取到文字内容（可能是扫描图片版 PDF，暂不支持 OCR，请先转为文字版或粘贴文本）');
    }
  }

  if (!extracted) {
    throw fail('文件未提取到有效文本内容，请确认文件不为空');
  }

  const displayTitle = String(title || '').trim() || basename(safeName, ext);
  const cleanTopic = typeof topic === 'string' ? cleanInlineMeta(topic, MAX_TOPIC_CHARS) : '';
  const chunks = splitDocumentChunks(extracted, {
    title: displayTitle,
    filename: safeName,
    topic: cleanTopic,
    format,
    pages: pdfPages,
    ...(max_chars !== undefined && max_chars !== null && max_chars !== '' ? {maxChars: max_chars} : {}),
  });
  if (chunks.length > 1) {
    warnings.push(`文档超过单条上限，已按章节结构拆分为 ${chunks.length} 条关联记录并保留上下文路径`);
  }
  return {
    filename: safeName,
    format,
    title: displayTitle,
    topic: cleanTopic || null,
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
