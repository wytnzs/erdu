/* ============================================================
   extract.js — 把各种文档读成「段落块」
   块类型：h1 h2 h3 h4 p li quote code
   纯排版逻辑（layoutBlocks / markdown / txt）可在 Node 里测试
   ============================================================ */

import { tidy, joinLines, isCJK } from './segment.js';

/* ---------- 块 → 全文 ---------- */

export function layoutBlocks(blocks) {
  const clean = blocks
    .map((b) => ({ type: b.type || 'p', text: tidy(b.text), chapter: b.chapter }))
    .filter((b) => b.text.length > 0);
  let pos = 0;
  for (const b of clean) {
    b.start = pos;
    b.end = pos + b.text.length;
    pos = b.end + 2; // 块之间的 \n\n
  }
  const text = clean.map((b) => b.text).join('\n\n');
  return { blocks: clean, text, charCount: text.length };
}

/**
 * 把「第几章」标到块上之后，整理成可跳转的目录。
 * 返回 [{ title, blockIndex, start }]，blockIndex 是块序号（跳转用），start 是字符偏移（进度用）。
 */
export function buildChapters(blocks, titles = []) {
  const out = [];
  let last = -1;
  blocks.forEach((b, i) => {
    const c = b.chapter;
    if (c === undefined || c === null || c === last) return;
    last = c;
    out.push({
      title: (titles[c] || '').trim() || `第 ${out.length + 1} 节`,
      blockIndex: i,
      start: b.start,
    });
  });
  return out;
}

/**
 * 用块里的标题自动生成目录（PDF / DOCX / Markdown / HTML / TXT 都能用）。
 * 只有标题够多、看起来像章节时才返回，否则返回空数组。
 */
const CHAPTER_TITLE_RE = /^(?:第[一二三四五六七八九十百千零〇0-9]+[章节節回卷部篇讲课]|chapter\s+[0-9ivxlc]+|卷[一二三四五六七八九十]+|前言|序言|引言|后记|附录|尾声|楔子)/i;
export function chaptersFromHeadings(blocks) {
  const heads = [];
  blocks.forEach((b, i) => {
    if (b.type !== 'h1' && b.type !== 'h2') return;
    const t = String(b.text || '').trim();
    if (t.length < 2 || t.length > 60) return; // 单字标题多半是排版噪声
    heads.push({ title: clipTitle(t, 40), blockIndex: i, start: b.start, looksChapter: CHAPTER_TITLE_RE.test(t) });
  });
  const chapters = heads.filter((h) => h.looksChapter);
  const picked = chapters.length >= 2 ? chapters : heads;
  if (picked.length < 2) return [];
  // 标题几乎铺满整页，说明是逐行标题的排版噪声，不是真目录
  if (picked.length > blocks.length * 0.75) return [];
  return picked.map(({ title, blockIndex, start }) => ({ title, blockIndex, start }));
}

/* ---------- 入口 ---------- */

export async function extractFile(file, onProgress = () => {}) {
  const name = file.name || '未命名';
  const ext = (name.split('.').pop() || '').toLowerCase();
  const baseTitle = name.replace(/\.[^.]+$/, '') || name;

  if (ext === 'pdf') {
    const r = await pdfToBlocks(file, onProgress);
    return { title: baseTitle, format: 'PDF', blocks: r.blocks, chapters: r.chapters };
  }
  if (ext === 'docx') {
    const blocks = await docxToBlocks(file, onProgress);
    return { title: baseTitle, format: 'DOCX', blocks };
  }
  if (ext === 'epub') {
    const r = await epubToBlocks(file, onProgress);
    return {
      title: r.title || baseTitle,
      author: r.author,
      format: 'EPUB',
      blocks: r.blocks,
      chapterTitles: r.chapterTitles,
    };
  }
  if (ext === 'doc') {
    throw new Error('旧版 .doc 读不了，请用 Word 另存为 .docx 再导入');
  }
  if (ext === 'md' || ext === 'markdown' || ext === 'mdown') {
    onProgress(0.3, '解析 Markdown');
    const text = await decodeText(await file.arrayBuffer());
    return { title: baseTitle, format: 'MD', blocks: markdownToBlocks(text) };
  }
  if (ext === 'html' || ext === 'htm' || ext === 'xhtml') {
    onProgress(0.3, '解析网页');
    const text = await decodeText(await file.arrayBuffer());
    return { title: baseTitle, format: 'HTML', blocks: htmlToBlocks(text) };
  }
  // 其余按纯文本处理
  onProgress(0.3, '读取文本');
  const text = await decodeText(await file.arrayBuffer());
  if (/[\u0000-\u0008\u000e-\u001f]/.test(text.slice(0, 4000))) {
    throw new Error('这个文件看起来不是文本格式');
  }
  return { title: baseTitle, format: 'TXT', blocks: textToBlocks(text) };
}

/* ---------- 编码 ---------- */

async function decodeText(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (_) { /* 不是 UTF-8，继续猜 */ }
  for (const enc of ['gb18030', 'big5']) {
    try {
      return new TextDecoder(enc, { fatal: true }).decode(bytes);
    } catch (_) { /* next */ }
  }
  return new TextDecoder('utf-8').decode(bytes);
}

/* ---------- 纯文本 ---------- */

const HEADING_RE =
  /^(?:第[一二三四五六七八九十百千零〇0-9]+[章节節回卷部篇讲课]|Chapter\s+[0-9IVXLC]+|序言|前言|引言|后记|附录|目录|尾声|楔子)(?![的之])/;

export function textToBlocks(raw) {
  const text = tidy(raw);
  if (!text) return [];
  const lines = text.split('\n');
  const nonEmpty = lines.filter((l) => l.trim()).length;
  const blanks = lines.length - nonEmpty;
  // 没有空行分隔的中文小说：一行一段
  const oneLinePerPara = blanks / Math.max(1, lines.length) < 0.12;

  const blocks = [];
  const push = (type, s) => {
    const c = stripBullet(type, tidy(s));
    if (c.text) blocks.push(c);
  };

  if (oneLinePerPara) {
    for (const line of lines) {
      const t = line.trim();
      if (!t) continue;
      if (HEADING_RE.test(t) && t.length <= 40) push('h2', t);
      else push('p', t);
    }
    return blocks;
  }

  let buf = [];
  const flush = () => {
    if (!buf.length) return;
    // 段内换行要拼回去：中文之间不加空格，英文之间补一个空格
    push('p', buf.reduce((a, b) => joinLines(a, b), ''));
    buf = [];
  };
  for (const line of lines) {
    const t = line.trim();
    if (!t) { flush(); continue; }
    if (HEADING_RE.test(t) && t.length <= 40) { flush(); push('h2', t); continue; }
    buf.push(t);
  }
  flush();
  return blocks;
}

/* ---------- Markdown ---------- */

export function markdownToBlocks(raw) {
  const lines = tidy(raw).split('\n');
  const blocks = [];
  const push = (type, s) => {
    const t = stripInline(s);
    if (t.trim()) blocks.push({ type, text: t });
  };

  let i = 0;
  let para = [];
  const flushPara = () => {
    if (!para.length) return;
    let joined = '';
    for (const l of para) joined = joinLines(joined, l);
    push('p', joined);
    para = [];
  };

  while (i < lines.length) {
    const line = lines[i];
    const t = line.trim();

    if (!t) { flushPara(); i++; continue; }

    // 代码块
    if (/^```/.test(t)) {
      flushPara();
      i++;
      const code = [];
      while (i < lines.length && !/^```/.test(lines[i].trim())) { code.push(lines[i]); i++; }
      i++;
      if (code.length) push('code', code.join('\n'));
      continue;
    }

    // 分隔线
    if (/^(\*{3,}|-{3,}|_{3,}|—{3,})$/.test(t)) { flushPara(); i++; continue; }

    // 标题
    const h = t.match(/^(#{1,6})\s+(.*)$/);
    if (h) { flushPara(); push('h' + Math.min(4, h[1].length), h[2]); i++; continue; }
    // Setext 标题
    if (i + 1 < lines.length && /^(=+|-{2,})\s*$/.test(lines[i + 1]) && t.length < 60 && !/^\s*[-*+]\s/.test(t)) {
      flushPara(); push('h2', t); i += 2; continue;
    }

    // 引用
    if (/^>\s?/.test(t)) {
      flushPara();
      const q = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) { q.push(lines[i].trim().replace(/^>\s?/, '')); i++; }
      push('quote', q.join(' '));
      continue;
    }

    // 表格
    if (/^\|.*\|/.test(t)) {
      flushPara();
      const rows = [];
      while (i < lines.length && /^\|.*\|/.test(lines[i].trim())) {
        const row = lines[i].trim();
        i++;
        if (/^\|[\s:|-]+\|$/.test(row)) continue; // 分隔行
        const cells = row.replace(/^\||\|$/g, '').split('|').map((c) => stripInline(c).trim()).filter(Boolean);
        if (cells.length) rows.push(joinCells(cells));
      }
      for (const r of rows) push('p', r);
      continue;
    }

    // 列表
    const li = t.match(/^\s*(?:[-*+]|\d+[.)])\s+(.*)$/);
    if (li) {
      flushPara();
      push('li', li[1]);
      i++;
      continue;
    }

    // 图片单独一行：用 alt 文本
    const img = t.match(/^!\[([^\]]*)\]\([^)]*\)\s*$/);
    if (img) { flushPara(); if (img[1].trim()) push('p', img[1]); else push('p', '（图片）'); i++; continue; }

    para.push(t);
    i++;
  }
  flushPara();
  return blocks;
}

/**
 * 表格行 / 多单元格合并成一句。
 * 上一格已经是句末（或本身带标点）就直接拼接，否则补一个逗号 ——
 * 否则问答式表格会念成「伤情加重怎么办？，鉴定结论…」。
 */
const CELL_END_RE = /[。！？!?…，、；：,;:”』」）)\]】]$/;
function joinCells(cells) {
  return cells.filter(Boolean).reduce((acc, cell) => {
    if (!acc) return cell;
    return CELL_END_RE.test(acc) ? acc + cell : acc + '，' + cell;
  }, '');
}

/** 去掉行内 markdown 标记，保留文字 */
export function stripInline(s) {
  return String(s)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/`{1,3}([^`]*)`{1,3}/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/\\([\\`*_{}[\]()#+\-.!])/g, '$1')
    .replace(/\u00a0/g, ' ')
    .trim();
}

/* ---------- HTML ---------- */

const BLOCK_TAGS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'BLOCKQUOTE', 'PRE', 'TABLE', 'TR', 'TD', 'TH']);

export function htmlToBlocks(html) {
  const doc = new DOMParser().parseFromString(String(html), 'text/html');
  return blocksFromHtmlDoc(doc);
}

/** 从一个已经解析好的 DOM 里取段落块（EPUB 每一章也是这样取） */
export function blocksFromHtmlDoc(doc, chapter) {
  doc.querySelectorAll('script,style,noscript,template,svg,iframe,head').forEach((n) => n.remove());
  const out = [];
  const push = (type, s) => {
    const c = stripBullet(type, tidy(s));
    if (c.text) out.push(chapter === undefined ? c : { ...c, chapter });
  };

  const walk = (node) => {
    for (const el of node.children) {
      const tag = el.tagName;
      if (/^H[1-6]$/.test(tag)) { push('h' + Math.min(4, +tag[1]), el.textContent); continue; }
      if (tag === 'P') { push('p', el.textContent); continue; }
      if (tag === 'LI') {
        const p = el.parentElement;
        const n = p && (p.tagName === 'OL') ? [...p.children].indexOf(el) + 1 : 0;
        push('li', (n ? n + '. ' : '') + el.textContent);
        continue;
      }
      if (tag === 'BLOCKQUOTE') { push('quote', el.textContent); continue; }
      if (tag === 'PRE') { push('code', el.textContent); continue; }
      if (tag === 'TABLE') {
        for (const row of el.rows || []) {
          const cells = [...row.cells].map((c) => tidy(c.textContent)).filter(Boolean);
          if (cells.length) push('li', joinCells(cells));
        }
        continue;
      }
      if (BLOCK_TAGS.has(tag)) { push('p', el.textContent); continue; }
      if (el.children.length) { walk(el); continue; }
      push('p', el.textContent);
    }
  };
  walk(doc.body || doc.documentElement);
  return out;
}

/* ---------- EPUB（zip + OPF） ---------- */

const UTF8 = new TextDecoder('utf-8');

async function inflateRaw(u8) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('这台设备的浏览器不支持解压 epub（需要 iOS 16.4 / Chrome 80 以上）');
  }
  const stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** 读 zip：解析中央目录，把每个文件解出来。够 epub 用，不追求完整 zip 规范。 */
export async function readZip(input, onProgress) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('这个 epub 文件不完整（没找到压缩包目录）');

  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (view.getUint32(p, true) !== 0x02014b50) break;
    const method = view.getUint16(p + 10, true);
    const compSize = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOff = view.getUint32(p + 42, true);
    const name = UTF8.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    entries.push({ name, method, compSize, localOff });
    p += 46 + nameLen + extraLen + commentLen;
  }

  const files = new Map();
  let done = 0;
  for (const e of entries) {
    done++;
    if (e.name.endsWith('/')) continue;
    const nLen = view.getUint16(e.localOff + 26, true);
    const eLen = view.getUint16(e.localOff + 28, true);
    const start = e.localOff + 30 + nLen + eLen;
    const raw = bytes.subarray(start, start + e.compSize);
    try {
      files.set(e.name, e.method === 0 ? raw : await inflateRaw(raw));
    } catch (_) { /* 单个文件坏了不影响整本 */ }
    if (onProgress && done % 10 === 0) onProgress(done / entries.length, '解压中');
  }
  return files;
}

function textOf(files, name) {
  const b = files.get(name);
  return b ? UTF8.decode(b) : null;
}

/** 章节名太长时按词边界截断：英文尽量断在空格/连字符，中文直接断字 */
export function clipTitle(s, max = 44) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sp = Math.max(cut.lastIndexOf(' '), cut.lastIndexOf('、'), cut.lastIndexOf('，'), cut.lastIndexOf('-'));
  const body = sp > max * 0.55 ? cut.slice(0, sp) : cut;
  return body.replace(/[\s、，,·\-–—]+$/, '') + '…';
}

/** 按 base（一个文件路径）解析相对 href，顺带处理 #片段 与 %20 */
export function resolvePath(base, href) {
  let clean = String(href || '').split('#')[0].split('?')[0];
  try { clean = decodeURIComponent(clean); } catch (_) { /* 保持原样 */ }
  const dir = base && base.includes('/') ? base.slice(0, base.lastIndexOf('/')) : '';
  const parts = (dir ? dir + '/' : '') + clean;
  const out = [];
  for (const seg of parts.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return out.join('/');
}

async function epubToBlocks(file, onProgress) {
  onProgress(0.05, '打开 epub');
  const files = await readZip(await file.arrayBuffer(), (p, label) => onProgress(0.05 + p * 0.4, label));

  const container = textOf(files, 'META-INF/container.xml');
  if (!container) throw new Error('这不是标准 epub（缺少 META-INF/container.xml）');
  const cdoc = new DOMParser().parseFromString(container, 'application/xml');
  const rootfile = cdoc.getElementsByTagNameNS('*', 'rootfile')[0];
  const opfPath = rootfile && rootfile.getAttribute('full-path');
  if (!opfPath) throw new Error('这不是标准 epub（找不到内容清单）');

  const opf = textOf(files, opfPath);
  if (!opf) throw new Error('epub 内容清单读不出来');
  const opfDoc = new DOMParser().parseFromString(opf, 'application/xml');

  const pick = (tag) => {
    const el = opfDoc.getElementsByTagNameNS('*', tag)[0];
    return el ? tidy(el.textContent) : '';
  };
  const bookTitle = pick('title');
  const author = pick('creator');

  const items = new Map();
  for (const it of opfDoc.getElementsByTagNameNS('*', 'item')) {
    const id = it.getAttribute('id');
    if (!id) continue;
    items.set(id, {
      href: resolvePath(opfPath, it.getAttribute('href') || ''),
      type: it.getAttribute('media-type') || '',
      props: it.getAttribute('properties') || '',
    });
  }

  const spine = [];
  for (const ref of opfDoc.getElementsByTagNameNS('*', 'itemref')) {
    const it = items.get(ref.getAttribute('idref'));
    if (it && !/navigation/.test(ref.getAttribute('properties') || '')) spine.push({ href: it.href, type: it.type });
  }

  // 目录名：优先 EPUB3 的 nav，其次 EPUB2 的 NCX
  const navMap = new Map();
  const navItem = [...items.values()].find((i) => /\bnav\b/.test(i.props));
  const ncxItem = [...items.values()].find((i) => /dtbncx/.test(i.type));
  if (navItem) {
    const navDoc = new DOMParser().parseFromString(textOf(files, navItem.href) || '', 'text/html');
    for (const a of navDoc.querySelectorAll('a[href]')) {
      const key = resolvePath(navItem.href, a.getAttribute('href'));
      const label = clipTitle(tidy(a.textContent), 60);
      if (key && label && !navMap.has(key)) navMap.set(key, label);
    }
  } else if (ncxItem) {
    const ncxDoc = new DOMParser().parseFromString(textOf(files, ncxItem.href) || '', 'application/xml');
    for (const np of ncxDoc.getElementsByTagName('navPoint')) {
      const label = np.getElementsByTagName('text')[0];
      const src = np.getElementsByTagName('content')[0];
      if (!label || !src) continue;
      const key = resolvePath(ncxItem.href, src.getAttribute('src'));
      const name = clipTitle(tidy(label.textContent), 60);
      if (key && name && !navMap.has(key)) navMap.set(key, name);
    }
  }

  const blocks = [];
  const chapterTitles = [];
  let ci = 0;
  for (let i = 0; i < spine.length; i++) {
    const item = spine[i];
    if (!/x?html/.test(item.type)) continue;
    const html = textOf(files, item.href);
    if (!html) continue;
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const chunk = blocksFromHtmlDoc(doc, ci);
    if (!chunk.length) continue; // 封面、空白页之类

    let name = navMap.get(item.href) || '';
    if (!name) {
      const h = chunk.find((b) => /^h[1-3]$/.test(b.type));
      if (h) name = h.text;
    }
    chapterTitles[ci] = clipTitle(name, 40);
    blocks.push(...chunk);
    ci++;
    onProgress(0.45 + 0.5 * ((i + 1) / spine.length), `读取第 ${ci} 章`);
  }

  if (!blocks.length) throw new Error('这份 epub 里没读到文字（可能只有图片）');
  return { title: bookTitle, author, blocks, chapterTitles };
}

/* ---------- DOCX ---------- */

async function docxToBlocks(file, onProgress) {
  const mammoth = globalThis.mammoth;
  if (!mammoth) throw new Error('Word 解析组件没加载成功');
  onProgress(0.25, '解析 Word 文档');
  const buf = await file.arrayBuffer();
  const result = await mammoth.convertToHtml({ arrayBuffer: buf });
  onProgress(0.75, '整理段落');
  const blocks = htmlToBlocks(result.value || '');
  if (!blocks.length) throw new Error('这份 Word 里没读到文字');
  return blocks;
}

/* ---------- PDF ---------- */

const END_PUNCT = /[。！？!?…：:；;”』」）)]$/;

async function pdfToBlocks(file, onProgress) {
  const pdfjsLib = globalThis.pdfjsLib;
  if (!pdfjsLib) throw new Error('PDF 组件没加载成功');

  pdfjsLib.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.js';
  const data = new Uint8Array(await file.arrayBuffer());
  let pdf;
  try {
    pdf = await pdfjsLib.getDocument({
      data,
      cMapUrl: './vendor/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: './vendor/standard_fonts/',
      isEvalSupported: false,
    }).promise;
  } catch (e) {
    if (/password/i.test(e.message || '')) throw new Error('这份 PDF 有打开密码，先取消密码再导入');
    throw new Error('PDF 打不开，可能已损坏');
  }

  onProgress(0.05, `共 ${pdf.numPages} 页`);
  const outline = await pdf.getOutline().catch(() => null);
  const pages = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    pages.push({ lines: buildLines(content.items, viewport.width), width: viewport.width });
    page.cleanup();
    if (p % 3 === 0 || p === pdf.numPages) onProgress(0.05 + 0.8 * (p / pdf.numPages), `读取第 ${p} / ${pdf.numPages} 页`);
  }

  stripRepeatedFurniture(pages);

  const blocks = [];
  const heights = [];
  for (const pg of pages) for (const l of pg.lines) heights.push(l.height);
  const bodyH = median(heights) || 12;

  let para = '';
  let prev = null;
  let curPage = 1;
  const flush = () => {
    if (para.trim()) blocks.push({ type: 'p', text: para.trim(), page: curPage });
    para = '';
  };

  for (let pi = 0; pi < pages.length; pi++) {
    const pg = pages[pi];
    const startIdx = blocks.length;
    curPage = pi + 1;
    for (const line of pg.lines) {
      const txt = line.text.trim();
      if (!txt) continue;
      if (isPageNumber(txt)) continue;

      const isHeading = line.height > bodyH * 1.22 && txt.length < 60;
      const prevH = prev ? prev.height : bodyH;
      const gap = prev ? prev.y - line.y : 0;

      const newPara =
        !prev ||
        gap > 0.5 || // 换行方向变了（分栏/换页）
        gap > (prev.height > bodyH * 1.2 ? prev.height * 1.9 : bodyH * 1.75) ||
        END_PUNCT.test(prev.text) ||
        prev.right < pg.width * 0.62 ||
        Math.abs(line.height - prevH) > bodyH * 0.18;

      if (isHeading) flush();
      else if (newPara) flush();

      if (isHeading && !para) {
        const lvl = line.height > bodyH * 1.5 ? 'h1' : 'h2';
        blocks.push({ type: lvl, text: txt, page: curPage });
      } else {
        para = joinLines(para, txt);
      }
      prev = line;
    }
    flush();
    prev = null;
    // 标出这一页的首尾段落，供后面判断「跨页被切断的句子」
    if (blocks.length > startIdx) {
      blocks[startIdx].pageStart = true;
      blocks[blocks.length - 1].pageEnd = true;
    }
  }

  if (!blocks.length) {
    throw new Error('没读到文字。这份 PDF 可能是扫描件（图片），需要先 OCR');
  }
  onProgress(1, '完成');
  const polished = polishPdfBlocks(blocks);
  const chapters = await pdfOutlineChapters(pdf, outline, polished);
  return { blocks: polished, chapters };
}

/** PDF 自带的书签（大纲）转成目录；没有书签就返回空数组，交给标题识别 */
async function pdfOutlineChapters(pdf, outline, blocks) {
  if (!outline || !outline.length) return [];
  const out = [];
  for (const item of outline.slice(0, 400)) {
    let pageNo = 0;
    try {
      const dest = typeof item.dest === 'string' ? await pdf.getDestination(item.dest) : item.dest;
      if (dest && dest[0]) pageNo = (await pdf.getPageIndex(dest[0])) + 1;
    } catch (_) { pageNo = 0; }
    if (!pageNo) continue;
    const bi = blocks.findIndex((b) => (b.page || 0) >= pageNo);
    if (bi < 0) continue;
    const title = clipTitle(String(item.title || '').replace(/\s+/g, ' ').trim(), 44);
    if (!title) continue;
    out.push({ title, blockIndex: bi, start: blocks[bi].start });
  }
  const seen = new Set();
  const uniq = out.filter((c) => (seen.has(c.blockIndex) ? false : (seen.add(c.blockIndex), true)));
  return uniq.length >= 2 ? uniq : [];
}

/** PDF 版式后处理：列表符号归位、被版面切断的句子接回去 */
const BULLET_RE = /^[•▪▫●○◦‣∙·◆◇■□※]\s*/;

/** 去掉行首的项目符号（Word / 复制粘贴常见），并把段落升级成列表项 */
function stripBullet(type, text) {
  const m = BULLET_RE.exec(text);
  if (!m) return { type, text };
  return { type: type === 'p' ? 'li' : type, text: text.slice(m[0].length).trim() };
}
const NEW_SECTION_RE = /^(?:[（(【\[]|[0-9]{1,2}[、.．)）]|[一二三四五六七八九十]+[、.．)）]|第[一二三四五六七八九十百千]+[章节條条讲课])/;
const HARD_END_RE = /[。！？!?…；;：:”』」）)\]】》]$/;

export function polishPdfBlocks(blocks) {
  const out = [];
  for (const b of blocks) {
    const { type, text } = stripBullet(b.type, b.text);

    const prev = out[out.length - 1];
    const softEnd = prev && /[，、；：,;:]$/.test(prev.text);
    const continues = prev && (prev.type === 'p' || prev.type === 'li') && type === 'p' &&
      text && !NEW_SECTION_RE.test(text);
    // 跨页：上一页末尾既不是句末标点、下一段也不是新章节 → 同一句被版面切断
    const pageCut = prev && prev.pageEnd && b.pageStart &&
      (prev.type === 'p' || prev.type === 'li') && type === 'p' &&
      text && !NEW_SECTION_RE.test(text) && !HARD_END_RE.test(prev.text);
    // 半句被版面切开（页脚/分栏/文本框）：上一段没有收尾标点，下一段接着是中文
    const midCut = prev && (prev.type === 'p' || prev.type === 'li') && type === 'p' &&
      text && !NEW_SECTION_RE.test(text) &&
      !HARD_END_RE.test(prev.text) && /[\u4e00-\u9fa5]$/.test(prev.text) &&
      /^[\u4e00-\u9fa5]/.test(text);

    if (continues && (softEnd || pageCut || midCut)) {
      prev.text = joinLines(prev.text, text);
      prev.pageEnd = !!b.pageEnd;
      continue;
    }
    out.push({ ...b, type, text });
  }
  return out;
}

function buildLines(items, pageWidth) {
  const lines = [];
  for (const it of items) {
    const str = it.str;
    if (!str || !str.trim()) continue;
    const x = it.transform[4];
    const y = it.transform[5];
    const h = Math.abs(it.height) || Math.abs(it.transform[3]) || 12;
    let line = null;
    for (const l of lines) {
      if (Math.abs(l.y - y) <= Math.max(2, h * 0.45)) { line = l; break; }
    }
    if (!line) {
      line = { y, height: h, items: [] };
      lines.push(line);
    }
    line.items.push({ x, str, w: it.width || 0, h });
    line.height = Math.max(line.height, h);
  }

  lines.sort((a, b) => b.y - a.y);
  for (const l of lines) {
    l.items.sort((a, b) => a.x - b.x);
    let text = '';
    let prevItem = null;
    for (const it of l.items) {
      if (prevItem) {
        const gap = it.x - (prevItem.x + prevItem.w);
        const needSpace = gap > Math.max(1.2, it.h * 0.22) &&
          !isCJK(it.str[0]) && !isCJK(prevItem.str.slice(-1));
        if (needSpace && !/\s$/.test(text) && !/^\s/.test(it.str)) text += ' ';
      }
      text += it.str;
      prevItem = it;
    }
    l.text = text.replace(/\s+/g, ' ').trim();
    const last = l.items[l.items.length - 1];
    l.right = last ? last.x + last.w : 0;
  }
  return lines.filter((l) => l.text);
}

function stripRepeatedFurniture(pages) {
  const count = new Map();
  for (const pg of pages) {
    for (const l of pg.lines) {
      const k = l.text.replace(/\s+/g, '');
      count.set(k, (count.get(k) || 0) + 1);
    }
  }
  for (const pg of pages) {
    pg.lines = pg.lines.filter((l, idx, arr) => {
      const k = l.text.replace(/\s+/g, '');
      const near = idx < 2 || idx > arr.length - 3;
      const repeated = (count.get(k) || 0) >= Math.max(3, pages.length * 0.3);
      return !(near && repeated && k.length < 40);
    });
  }
}

export function isPageNumber(t) {
  const s = String(t || '').replace(/\s+/g, ' ').trim();
  if (!s) return false;
  if (/^[\s\-—–·_.]*(第\s*)?\d{1,4}(\s*页)?[\s\-—–·_.]*$/i.test(s)) return true;
  if (/^\d{1,4}\s*\/\s*\d{1,4}$/.test(s)) return true;
  if (/^page\s*\d+(\s*of\s*\d+)?$/i.test(s)) return true;
  // 页眉/页脚：短行且以页码收尾，如「石家庄市工伤认定申请指南·第6页」「正文标题 第 6 页」
  if (s.length <= 48 &&
    /(?:^|[\s·•\-–—|:：])(?:第\s*\d{1,4}\s*页|page\s*\d{1,4}(?:\s*of\s*\d{1,4})?)$/i.test(s)) return true;
  return false;
}

function median(arr) {
  if (!arr.length) return 0;
  const a = [...arr].sort((x, y) => x - y);
  return a[Math.floor(a.length / 2)];
}
