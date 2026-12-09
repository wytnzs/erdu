/* ============================================================
   segment.js — 中文友好的分句
   纯函数，可在 Node 里单测（不依赖 DOM）
   ============================================================ */

const HARD = new Set(['。', '！', '？', '!', '?', '…', '．']);
const CLOSER = new Set(['”', '’', '」', '』', '）', ')', '】', '》', '"', "'"]);
const SOFT = new Set(['，', ',', '、', '；', ';', '：', ':', ' ', '—', '·']);
const ABBR = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc',
  'e.g', 'i.e', 'fig', 'no', 'vol', 'ch', 'sec', 'approx', 'ca', 'cf', 'al']);

export const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff]/;

export function isCJK(ch) {
  return !!ch && CJK_RE.test(ch);
}

/** 把连续的空白压成单个空格，去掉零宽字符；不改变「是否有空白」的语义之外的结构 */
export function tidy(s) {
  return String(s)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u200b-\u200f\u202a-\u202e\ufeff]/g, '')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    // 西文里的弯撇号（Alice’s）换成直撇号：中文全角字形会在中间留一道大缝，
    // 朗读时也没差别；中文行文里的 “”‘’ 保持原样。
    .replace(/([A-Za-z])[\u2018\u2019]([A-Za-z])/g, "$1'$2")
    .replace(/([A-Za-z])[\u2018\u2019](?=[\s,.;:!?)\]}]|$)/g, "$1'")
    .trim();
}

/** 拼接两行：中文之间不加空格，西文之间加一个空格 */
export function joinLines(a, b) {
  if (!a) return b;
  if (!b) return a;
  const left = a.slice(-1);
  const right = b.slice(0, 1);
  if (isCJK(left) || isCJK(right)) return a + b;
  if (/[（(\[「“]$/.test(a)) return a + b;
  if (/[，。！？、；：」”’）)\]】]$/.test(left)) return a + b;
  if (/^[，。！？、；：」”’）)\]】]/.test(right)) return a + b;
  return a + ' ' + b;
}

/**
 * 把一段文字切成句子。
 * @returns {{text:string,start:number,end:number}[]} start/end 是相对传入 text 的下标
 */
export function segment(text, { min = 10, max = 120 } = {}) {
  const src = String(text || '');
  const n = src.length;
  if (!n) return [];

  const raw = [];
  let i = 0;
  let start = 0;

  while (i < n) {
    const ch = src[i];
    let cut = -1;

    if (HARD.has(ch)) {
      cut = i + 1;
      // 连续的感叹号 / 省略号 / 问号一起收进来
      while (cut < n && (HARD.has(src[cut]) || src[cut] === '…')) cut++;
      // 收尾的引号、括号
      while (cut < n && CLOSER.has(src[cut])) cut++;
      // 后面的空格归上一句（不影响朗读，但让 offset 连续）
      while (cut < n && src[cut] === ' ') cut++;
    } else if (ch === '.' && i + 1 < n && /[\s"”’）)]/.test(src[i + 1])) {
      const before = src.slice(Math.max(0, i - 12), i);
      const word = (before.match(/([A-Za-z.]+)$/) || [])[1] || '';
      const bare = word.toLowerCase().replace(/\./g, '');
      // 含点号的词（p.m / U.S / e.g）一律视作缩写，不在此处断句
      const isAbbr = ABBR.has(bare) || /^[A-Z]$/.test(word) || /\d$/.test(word) || /\./.test(word);
      if (!isAbbr) cut = i + 1;
    }

    if (cut > 0) {
      raw.push({ start, end: cut });
      start = cut;
      i = cut;
    } else {
      i++;
    }
  }
  if (start < n) raw.push({ start, end: n });

  // 去掉纯空白
  const pieces = raw
    .map((p) => ({ start: p.start, end: p.end, text: src.slice(p.start, p.end) }))
    .filter((p) => p.text.trim().length > 0);
  if (!pieces.length) return [];

  // 合并过短的句子（避免「好。」单独播一句）
  const merged = [];
  for (const p of pieces) {
    const last = merged[merged.length - 1];
    if (last && last.text.trim().length < min) {
      last.end = p.end;
      last.text = src.slice(last.start, last.end);
    } else {
      merged.push({ ...p });
    }
  }
  if (merged.length > 1) {
    const last = merged[merged.length - 1];
    const prev = merged[merged.length - 2];
    if (last.text.trim().length < min && prev.text.trim().length < max * 0.75) {
      prev.end = last.end;
      prev.text = src.slice(prev.start, prev.end);
      merged.pop();
    }
  }

  // 切分过长的句子
  const out = [];
  for (const p of merged) {
    if (p.text.trim().length <= max) {
      out.push(cleanPiece(p, src));
      continue;
    }
    let from = p.start;
    let guard = 0;
    while (from < p.end && guard++ < 500) {
      if (p.end - from <= max) {
        out.push(cleanPiece({ start: from, end: p.end, text: src.slice(from, p.end) }, src));
        break;
      }
      let cut = -1;
      for (let k = from + max; k > from + max * 0.45; k--) {
        if (k >= p.end) continue;
        if (SOFT.has(src[k])) { cut = k + 1; break; }
      }
      if (cut < 0) cut = safeCut(src, from + max);
      out.push(cleanPiece({ start: from, end: cut, text: src.slice(from, cut) }, src));
      from = cut;
    }
  }

  return out.filter((p) => p.text.trim().length > 0);
}

function safeCut(src, at) {
  // 不要切开代理对
  const code = src.charCodeAt(at - 1);
  if (code >= 0xd800 && code <= 0xdbff) return at + 1;
  return at;
}

function cleanPiece(p, src) {
  const text = src.slice(p.start, p.end);
  const lead = text.length - text.replace(/^\s+/, '').length;
  const trail = text.length - text.replace(/\s+$/, '').length;
  return {
    start: p.start + lead,
    end: p.end - trail,
    text: src.slice(p.start + lead, p.end - trail),
  };
}

/** 可读字数：汉字按字计，连续的西文字母算一个词 */
export function readableLength(text) {
  let count = 0;
  let inWord = false;
  for (const ch of String(text || '')) {
    if (CJK_RE.test(ch)) { count++; inWord = false; }
    else if (/[A-Za-z0-9]/.test(ch)) {
      if (!inWord) { count++; inWord = true; }
    } else if (/[\u3040-\u30ff]/.test(ch)) { count++; inWord = false; }
    else inWord = false;
  }
  return count;
}

/** 预估朗读时长（分钟）。中文 1.0x 约 260 字/分钟 */
export function estimateMinutes(chars, rate = 1) {
  return Math.max(0.3, chars / (260 * (rate || 1)));
}

export function formatDuration(minutes) {
  const m = Math.round(minutes);
  if (m < 1) return '不到 1 分钟';
  if (m < 60) return `${m} 分钟`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h} 小时 ${r} 分` : `${h} 小时`;
}
