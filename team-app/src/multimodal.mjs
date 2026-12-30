import {execFile} from 'node:child_process';
import {mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {extname, join} from 'node:path';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);

export const MAX_MEDIA_BYTES = 10 * 1024 * 1024;
export const MAX_SCANNED_PDF_PAGES = 10;

export const IMAGE_MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

export const AUDIO_MIME_BY_EXT = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.amr': 'audio/amr',
};

export const SUPPORTED_IMAGE_EXTENSIONS = new Set(Object.keys(IMAGE_MIME_BY_EXT));
export const SUPPORTED_AUDIO_EXTENSIONS = new Set(Object.keys(AUDIO_MIME_BY_EXT));

const DEFAULT_OCR_PROMPT = [
  '你是精准的文档 OCR 提取引擎。',
  '请逐字提取图片中全部可见文字、数字、日期、编号与表格（表格输出为 Markdown 表格），保留原有层级与标点。',
  '不要总结、改写、补充或猜测看不清的内容；如果图片没有任何可读文字，只返回空字符串。',
].join('\n');

const fail = (message, status = 400) => Object.assign(new Error(message), {status});

function parseBoundedInt(raw, fallback, min, max, label) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw fail(`${label} 须为 ${min}—${max} 的整数`, 500);
  }
  return n;
}

function validateEndpointUrl(raw, label) {
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(String(raw).trim());
  } catch {
    throw fail(`${label} 不是有效的 URL`, 500);
  }
  if (!['https:', 'http:'].includes(parsed.protocol)) {
    throw fail(`${label} 仅支持 http 或 https 协议`, 500);
  }
  if (parsed.username || parsed.password) {
    throw fail(`${label} 不得包含内嵌账号密码，请使用对应 *_KEY 环境变量`, 500);
  }
  return parsed.toString();
}

function normalizeOptionalString(val) {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return trimmed || null;
}

export function multimodalConfig(options = {}) {
  const env = options.env ?? process.env;
  const ocrUrl = validateEndpointUrl(options.ocrUrl ?? env.TEAM_OCR_URL, 'TEAM_OCR_URL');
  const ocrModel = normalizeOptionalString(options.ocrModel ?? env.TEAM_OCR_MODEL);
  const ocrKey = normalizeOptionalString(options.ocrKey ?? env.TEAM_OCR_KEY);
  const ocrTimeoutMs = parseBoundedInt(
    options.ocrTimeoutMs ?? env.TEAM_OCR_TIMEOUT_MS,
    60000,
    1000,
    300000,
    'TEAM_OCR_TIMEOUT_MS',
  );
  const ocrPrompt = normalizeOptionalString(options.ocrPrompt ?? env.TEAM_OCR_PROMPT) ?? DEFAULT_OCR_PROMPT;
  const ocrMaxBytes = parseBoundedInt(
    options.ocrMaxBytes ?? env.TEAM_OCR_MAX_BYTES,
    MAX_MEDIA_BYTES,
    1024,
    MAX_MEDIA_BYTES,
    'TEAM_OCR_MAX_BYTES',
  );

  const asrUrl = validateEndpointUrl(options.asrUrl ?? env.TEAM_ASR_URL, 'TEAM_ASR_URL');
  const asrModel = normalizeOptionalString(options.asrModel ?? env.TEAM_ASR_MODEL);
  const asrKey = normalizeOptionalString(options.asrKey ?? env.TEAM_ASR_KEY);
  const asrTimeoutMs = parseBoundedInt(
    options.asrTimeoutMs ?? env.TEAM_ASR_TIMEOUT_MS,
    90000,
    1000,
    300000,
    'TEAM_ASR_TIMEOUT_MS',
  );
  const asrLanguage = normalizeOptionalString(options.asrLanguage ?? env.TEAM_ASR_LANGUAGE);
  const asrPrompt = normalizeOptionalString(options.asrPrompt ?? env.TEAM_ASR_PROMPT);
  const asrMaxBytes = parseBoundedInt(
    options.asrMaxBytes ?? env.TEAM_ASR_MAX_BYTES,
    MAX_MEDIA_BYTES,
    1024,
    MAX_MEDIA_BYTES,
    'TEAM_ASR_MAX_BYTES',
  );

  const maxPdfPages = parseBoundedInt(
    options.maxPdfPages ?? env.TEAM_OCR_MAX_PDF_PAGES,
    MAX_SCANNED_PDF_PAGES,
    1,
    30,
    'TEAM_OCR_MAX_PDF_PAGES',
  );

  return {
    ocrUrl,
    ocrModel,
    ocrKey,
    ocrTimeoutMs,
    ocrPrompt,
    ocrMaxBytes,
    asrUrl,
    asrModel,
    asrKey,
    asrTimeoutMs,
    asrLanguage,
    asrPrompt,
    asrMaxBytes,
    maxPdfPages,
  };
}

export function detectMediaKind(filename) {
  const ext = extname(String(filename || '')).toLowerCase();
  if (SUPPORTED_IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (SUPPORTED_AUDIO_EXTENSIONS.has(ext)) return 'audio';
  if (ext === '.pdf') return 'pdf';
  return null;
}

export function mimeForExtension(ext) {
  const lower = String(ext || '').toLowerCase();
  return IMAGE_MIME_BY_EXT[lower] ?? AUDIO_MIME_BY_EXT[lower] ?? null;
}

function normalizeDeclaredMime(rawMime) {
  if (typeof rawMime !== 'string') return '';
  return rawMime.split(';')[0].trim().toLowerCase();
}

export function validateDeclaredMime(declaredMime, ext) {
  const mime = normalizeDeclaredMime(declaredMime);
  if (!mime || mime === 'application/octet-stream') return;
  const lower = String(ext || '').toLowerCase();
  if (SUPPORTED_IMAGE_EXTENSIONS.has(lower)) {
    const allowed = new Set([IMAGE_MIME_BY_EXT[lower], ...(lower === '.jpg' || lower === '.jpeg' ? ['image/jpg'] : [])]);
    if (!allowed.has(mime)) {
      throw fail(`声明的 MIME 类型（${mime}）与图片后缀 ${lower} 不匹配`, 400);
    }
    return;
  }
  if (SUPPORTED_AUDIO_EXTENSIONS.has(lower)) {
    const allowed = new Set([
      AUDIO_MIME_BY_EXT[lower],
      'audio/x-wav',
      'audio/wave',
      'audio/x-m4a',
      'audio/mp3',
      'audio/x-mp3',
      'audio/mpeg3',
      'audio/vorbis',
      'audio/opus',
      'audio/amr-wb',
      'audio/x-amr',
      'video/mp4',
      'video/ogg',
      'application/ogg',
    ]);
    if (!mime.startsWith('audio/') && !allowed.has(mime)) {
      throw fail(`声明的 MIME 类型（${mime}）与音频后缀 ${lower} 不匹配`, 400);
    }
    if (mime === 'video/mp4' && lower !== '.m4a') {
      throw fail(`声明的 MIME 类型（${mime}）与音频后缀 ${lower} 不匹配`, 400);
    }
    if ((mime === 'video/ogg' || mime === 'application/ogg') && lower !== '.ogg') {
      throw fail(`声明的 MIME 类型（${mime}）与音频后缀 ${lower} 不匹配`, 400);
    }
  }
}

export function validateMediaMagicBytes(buffer, ext) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw fail('上传的媒体文件为空', 400);
  const lower = String(ext || '').toLowerCase();
  const ascii = (start, end) => buffer.subarray(start, end).toString('ascii');

  if (lower === '.png') {
    const ok = buffer.length >= 8 &&
      buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
      buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a;
    if (!ok) throw fail('文件内容与 .png 格式不符，请确认未损坏或伪造后缀', 400);
    return;
  }
  if (lower === '.jpg' || lower === '.jpeg') {
    const ok = buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    if (!ok) throw fail(`文件内容与 ${lower} 格式不符，请确认未损坏或伪造后缀`, 400);
    return;
  }
  if (lower === '.webp') {
    const ok = buffer.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP';
    if (!ok) throw fail('文件内容与 .webp 格式不符，请确认未损坏或伪造后缀', 400);
    return;
  }
  if (lower === '.wav') {
    const ok = buffer.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE';
    if (!ok) throw fail('文件内容与 .wav 格式不符，请确认未损坏或伪造后缀', 400);
    return;
  }
  if (lower === '.ogg') {
    const ok = buffer.length >= 4 && ascii(0, 4) === 'OggS';
    if (!ok) throw fail('文件内容与 .ogg 格式不符，请确认未损坏或伪造后缀', 400);
    return;
  }
  if (lower === '.amr') {
    const ok = (buffer.length >= 6 && ascii(0, 6) === '#!AMR\n') ||
      (buffer.length >= 9 && ascii(0, 9) === '#!AMR-WB\n');
    if (!ok) throw fail('文件内容与 .amr 格式不符，请确认未损坏或伪造后缀', 400);
    return;
  }
  if (lower === '.mp3') {
    const hasId3 = buffer.length >= 3 && ascii(0, 3) === 'ID3';
    const hasSync = buffer.length >= 4 && buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0;
    if (!hasId3 && !hasSync) throw fail('文件内容与 .mp3 格式不符，请确认未损坏或伪造后缀', 400);
    return;
  }
  if (lower === '.m4a') {
    const ok = buffer.length >= 12 && buffer.readUInt32BE(0) >= 8 && ascii(4, 8) === 'ftyp';
    if (!ok) throw fail('文件内容与 .m4a 格式不符，请确认未损坏或伪造后缀', 400);
    return;
  }
}

export function decodeBase64Media(contentBase64, {ext = '', mimeType = '', maxBytes = MAX_MEDIA_BYTES} = {}) {
  if (typeof contentBase64 !== 'string' || !contentBase64.trim()) {
    throw fail('请提供有效的文件内容', 400);
  }
  let dataUrlMime = '';
  let body = contentBase64.trim();
  const dataUrlMatch = /^data:([^;,]+)(?:;[^,]*)?;base64,/i.exec(body);
  if (dataUrlMatch) {
    dataUrlMime = dataUrlMatch[1];
    body = body.slice(dataUrlMatch[0].length);
  }
  if (ext) {
    if (dataUrlMime) validateDeclaredMime(dataUrlMime, ext);
    if (mimeType) validateDeclaredMime(mimeType, ext);
  }
  const stripped = body.replace(/\s+/g, '');
  if (!stripped || !/^[A-Za-z0-9+/=]*$/.test(stripped)) {
    throw fail('文件内容编码无效', 400);
  }
  const maxBase64Len = Math.ceil(maxBytes / 3) * 4 + 4;
  if (stripped.length > maxBase64Len) {
    throw fail(`文件超过 ${Math.floor(maxBytes / 1024 / 1024)} MB 限制`, 413);
  }
  const buffer = Buffer.from(stripped, 'base64');
  if (!buffer.length) throw fail('上传的文件为空', 400);
  if (buffer.length > maxBytes) {
    throw fail(`文件超过 ${Math.floor(maxBytes / 1024 / 1024)} MB 限制`, 413);
  }
  return {buffer, declaredMime: normalizeDeclaredMime(mimeType || dataUrlMime)};
}

function cleanExtractedText(text) {
  return String(text || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractOpenAiVisionText(payload) {
  if (typeof payload?.text === 'string') return cleanExtractedText(payload.text);
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return cleanExtractedText(content);
  if (Array.isArray(content)) {
    return cleanExtractedText(
      content
        .map(part => (typeof part === 'string' ? part : part?.type === 'text' ? String(part.text ?? '') : ''))
        .join('\n'),
    );
  }
  return '';
}

async function callOpenAiOcr({buffer, mime, config, fetchImpl}) {
  if (buffer.length > config.ocrMaxBytes) {
    throw fail(`图片超过 ${Math.floor(config.ocrMaxBytes / 1024 / 1024)} MB 限制`, 413);
  }
  const dataUrl = `data:${mime};base64,${buffer.toString('base64')}`;
  let response;
  try {
    response = await fetchImpl(config.ocrUrl, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        ...(config.ocrKey ? {Authorization: `Bearer ${config.ocrKey}`} : {}),
      },
      body: JSON.stringify({
        model: config.ocrModel,
        temperature: 0,
        messages: [
          {role: 'system', content: config.ocrPrompt},
          {
            role: 'user',
            content: [
              {type: 'text', text: '请提取图片中的全部可见文字，表格请输出为 Markdown 表格。'},
              {type: 'image_url', image_url: {url: dataUrl}},
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(config.ocrTimeoutMs),
    });
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw fail('图片 OCR 服务请求超时，请稍后重试；本文件未入库。', 504);
    }
    throw fail('图片 OCR 服务暂时不可用，请检查服务配置后重试；本文件未入库。', 502);
  }
  // Never echo response bodies: gateways may reflect credentials or submitted image data.
  if (!response.ok) {
    throw fail(`图片 OCR 服务调用失败（HTTP ${response.status}）；本文件未入库。`, 502);
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw fail('图片 OCR 服务返回格式无效；本文件未入库。', 502);
  }
  return extractOpenAiVisionText(payload);
}

async function callOpenAiAsr({buffer, filename, mime, config, fetchImpl}) {
  if (buffer.length > config.asrMaxBytes) {
    throw fail(`音频超过 ${Math.floor(config.asrMaxBytes / 1024 / 1024)} MB 限制`, 413);
  }
  const form = new FormData();
  form.append('file', new Blob([buffer], {type: mime}), filename || 'audio.bin');
  form.append('model', config.asrModel);
  form.append('response_format', 'json');
  if (config.asrLanguage) form.append('language', config.asrLanguage);
  if (config.asrPrompt) form.append('prompt', config.asrPrompt);

  let response;
  try {
    response = await fetchImpl(config.asrUrl, {
      method: 'POST',
      redirect: 'error',
      headers: {
        ...(config.asrKey ? {Authorization: `Bearer ${config.asrKey}`} : {}),
      },
      body: form,
      signal: AbortSignal.timeout(config.asrTimeoutMs),
    });
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw fail('语音转写服务请求超时，请稍后重试；本文件未入库。', 504);
    }
    throw fail('语音转写服务暂时不可用，请检查服务配置后重试；本文件未入库。', 502);
  }
  // Never echo response bodies: gateways may reflect credentials or transcripts.
  if (!response.ok) {
    throw fail(`语音转写服务调用失败（HTTP ${response.status}）；本文件未入库。`, 502);
  }
  const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
  try {
    if (contentType.includes('text/plain')) {
      return cleanExtractedText(await response.text());
    }
    const payload = await response.json();
    if (typeof payload?.text === 'string') return cleanExtractedText(payload.text);
    if (typeof payload?.transcript === 'string') return cleanExtractedText(payload.transcript);
    return '';
  } catch {
    throw fail('语音转写服务返回格式无效；本文件未入库。', 502);
  }
}

async function rasterizePdfPages(buffer, maxPages) {
  let dir = null;
  try {
    dir = await mkdtemp(join(tmpdir(), 'kb-scan-pdf-'));
    const pdfFile = join(dir, 'scan.pdf');
    const prefix = join(dir, 'page');
    await writeFile(pdfFile, buffer, {mode: 0o600});
    try {
      await execFileAsync('pdftoppm', ['-png', '-r', '150', '-f', '1', '-l', String(maxPages + 1), pdfFile, prefix], {
        timeout: 30000,
      });
    } catch (err) {
      if (err?.code === 'ENOENT') {
        throw fail(
          '已配置 OCR 服务，但当前服务器缺少 pdftoppm（poppler-utils）以转换扫描版 PDF 页面；请安装 poppler-utils，或直接将页面截图上传为 .png/.jpg/.webp。',
          501,
        );
      }
      throw fail('扫描版 PDF 转图失败，请确认 PDF 未加密且未损坏；本文件未入库。', 400);
    }
    const names = (await readdir(dir))
      .filter(name => /^page-\d+\.png$/i.test(name))
      .sort((a, b) => Number(/\d+/.exec(a)[0]) - Number(/\d+/.exec(b)[0]));
    if (!names.length) {
      throw fail('未能将扫描版 PDF 转换为图片页面，请确认文件未损坏；本文件未入库。', 400);
    }
    const truncated = names.length > maxPages;
    const selected = names.slice(0, maxPages);
    const pages = [];
    for (const name of selected) {
      pages.push(await readFile(join(dir, name)));
    }
    return {pages, truncated};
  } finally {
    if (dir) await rm(dir, {recursive: true, force: true}).catch(() => {});
  }
}

/**
 * Pluggable multimodal extraction layer for image OCR, scanned PDF OCR and audio ASR.
 * Credentials are read strictly from TEAM_OCR_* / TEAM_ASR_* (or explicit options) and never logged or echoed.
 */
export function createMultimodalExtractor(options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const customOcr = typeof options.ocr === 'function' ? options.ocr : null;
  const customAsr = typeof options.asr === 'function' ? options.asr : null;
  const customPdfOcr = typeof options.pdfOcr === 'function' ? options.pdfOcr : null;
  const customRasterize = typeof options.rasterizePdf === 'function' ? options.rasterizePdf : rasterizePdfPages;

  const resolveConfig = () => {
    try {
      return multimodalConfig(options);
    } catch {
      return null;
    }
  };

  const capabilities = () => {
    const cfg = resolveConfig();
    const hasOcr = Boolean(customOcr || (cfg?.ocrUrl && cfg?.ocrModel));
    return {
      ocr: hasOcr,
      pdf_ocr: Boolean(customPdfOcr || hasOcr),
      asr: Boolean(customAsr || (cfg?.asrUrl && cfg?.asrModel)),
    };
  };

  const extractImage = async ({buffer, filename, mime}) => {
    const safeMime = mime || mimeForExtension(extname(String(filename || ''))) || 'image/png';
    if (customOcr) {
      const out = await customOcr({buffer, filename, mime: safeMime});
      const text = cleanExtractedText(typeof out === 'string' ? out : out?.text);
      if (!text) throw fail('图片 OCR 未识别出有效文字，请确认图片清晰且包含文字；本文件未入库。', 400);
      return {
        text,
        warnings: Array.isArray(out?.warnings) ? out.warnings : ['内容由图片 OCR 自动识别生成，请核对数字、日期和专有名词后再确认入库'],
        extraction_method: 'ocr',
      };
    }
    const cfg = multimodalConfig(options);
    if (!cfg.ocrUrl || !cfg.ocrModel) {
      throw fail('当前服务尚未配置图片 OCR 服务（需配置 TEAM_OCR_URL 与 TEAM_OCR_MODEL），图片暂无法识别，本文件未入库。', 501);
    }
    const text = await callOpenAiOcr({buffer, mime: safeMime, config: cfg, fetchImpl});
    if (!text) throw fail('图片 OCR 未识别出有效文字，请确认图片清晰且包含文字；本文件未入库。', 400);
    return {
      text,
      warnings: ['内容由图片 OCR 自动识别生成，请核对数字、日期和专有名词后再确认入库'],
      extraction_method: 'ocr',
    };
  };

  const extractAudio = async ({buffer, filename, mime}) => {
    const safeMime = mime || mimeForExtension(extname(String(filename || ''))) || 'audio/mpeg';
    if (customAsr) {
      const out = await customAsr({buffer, filename, mime: safeMime});
      const text = cleanExtractedText(typeof out === 'string' ? out : out?.text);
      if (!text) throw fail('语音未识别出有效文字，请确认录音清晰；本文件未入库。', 400);
      return {
        text,
        warnings: Array.isArray(out?.warnings) ? out.warnings : ['内容由语音转写（ASR）自动生成，请核对专有名词、金额和日期后再确认入库'],
        extraction_method: 'asr',
      };
    }
    const cfg = multimodalConfig(options);
    if (!cfg.asrUrl || !cfg.asrModel) {
      throw fail('当前服务尚未配置语音转写服务（需配置 TEAM_ASR_URL 与 TEAM_ASR_MODEL），语音暂无法转写，本文件未入库。', 501);
    }
    const text = await callOpenAiAsr({buffer, filename, mime: safeMime, config: cfg, fetchImpl});
    if (!text) throw fail('语音未识别出有效文字，请确认录音清晰；本文件未入库。', 400);
    return {
      text,
      warnings: ['内容由语音转写（ASR）自动生成，请核对专有名词、金额和日期后再确认入库'],
      extraction_method: 'asr',
    };
  };

  const extractScannedPdf = async ({buffer, filename}) => {
    if (customPdfOcr) {
      const out = await customPdfOcr({buffer, filename});
      const text = cleanExtractedText(typeof out === 'string' ? out : out?.text);
      if (!text) throw fail('扫描版 PDF 未识别出有效文字，请确认扫描件清晰；本文件未入库。', 400);
      return {
        text,
        page_count: out?.page_count ?? 1,
        warnings: Array.isArray(out?.warnings) ? out.warnings : ['该 PDF 无内嵌文字层，内容由 OCR 识别生成，请核对数字、日期和专有名词后再确认入库'],
        extraction_method: 'pdf-ocr',
      };
    }
    const cfg = multimodalConfig(options);
    const canOcr = Boolean(customOcr || (cfg.ocrUrl && cfg.ocrModel));
    if (!canOcr) {
      throw fail(
        '未能从该 PDF 提取到文字内容（可能是扫描图片版 PDF，当前未配置 OCR 服务，暂不支持 OCR，请先转为文字版、配置 TEAM_OCR_URL/TEAM_OCR_MODEL 或粘贴文本）',
        400,
      );
    }
    const {pages, truncated} = await customRasterize(buffer, cfg.maxPdfPages);
    const sections = [];
    let blankPages = 0;
    for (let i = 0; i < pages.length; i++) {
      try {
        const res = await extractImage({buffer: pages[i], filename: `${filename}-page-${i + 1}.png`, mime: 'image/png'});
        sections.push(pages.length > 1 ? `## 第 ${i + 1} 页\n\n${res.text}` : res.text);
      } catch (err) {
        if (err?.status === 400 && /未识别出有效文字/.test(err.message)) {
          blankPages++;
          continue;
        }
        throw err;
      }
    }
    const combined = cleanExtractedText(sections.join('\n\n'));
    if (!combined) {
      throw fail('扫描版 PDF 未识别出有效文字，请确认扫描件清晰；本文件未入库。', 400);
    }
    const warnings = ['该 PDF 无内嵌文字层，内容由 OCR 逐页识别生成，请核对数字、日期和专有名词后再确认入库'];
    if (truncated) warnings.push(`扫描版 PDF 超过 ${cfg.maxPdfPages} 页上限，仅识别了前 ${cfg.maxPdfPages} 页`);
    if (blankPages > 0) warnings.push(`有 ${blankPages} 页未识别出文字已跳过`);
    return {
      text: combined,
      page_count: pages.length,
      warnings,
      extraction_method: 'pdf-ocr',
    };
  };

  return {capabilities, extractImage, extractAudio, extractScannedPdf};
}
