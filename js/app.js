/* ============================================================
   app.js — 界面与流程
   ============================================================ */

import { extractFile, layoutBlocks, markdownToBlocks, textToBlocks, buildChapters, chaptersFromHeadings, clipTitle } from './extract.js';
import { segment, readableLength, estimateMinutes, formatDuration } from './segment.js';
import * as db from './db.js';
import { Speaker, isZhVoice, voiceGender } from './tts.js';
import { SAMPLE_MD, SAMPLE_TITLE } from './sample.js';

/* ---------- DOM ---------- */
const APP_VERSION = '1.4.1'; // 与 sw.js 的 VERSION 一起改
let swReg = null; // 当前 Service Worker 注册（「检查更新」用）

const $ = (s) => document.querySelector(s);
const viewLibrary = $('#viewLibrary');
const viewReader = $('#viewReader');
const libList = $('#libList');
const libEmpty = $('#libEmpty');
const libStats = $('#libStats');
const readerScroll = $('#readerScroll');
const readerPage = $('#readerPage');
const readerTitle = $('#readerTitle');
const player = $('#player');
const pTitle = $('#pTitle');
const pSub = $('#pSub');
const pFill = $('#pFill');
const btnPlay = $('#btnPlay');
const sheetRoot = $('#sheetRoot');
const sheetContent = $('#sheetContent');
const fileInput = $('#fileInput');
const toastWrap = $('#toastWrap');
const dropHint = $('#dropHint');

/* ---------- 图标 ---------- */
const ICON = {
  play: '<svg><use href="#i-play"/></svg>',
  pause: '<svg><use href="#i-pause"/></svg>',
  prev: '<svg><use href="#i-prev"/></svg>',
  next: '<svg><use href="#i-next"/></svg>',
  close: '<svg><use href="#i-close"/></svg>',
  check: '<svg><use href="#i-check"/></svg>',
  sound: '<svg><use href="#i-sound"/></svg>',
  clock: '<svg><use href="#i-clock"/></svg>',
};

/* ---------- 设置 ---------- */
const SETTINGS_KEY = 'erdu.settings.v1';
const DEFAULT_SETTINGS = {
  theme: 'auto',
  font: 'serif',
  size: 17,
  leading: 1.95,
  rate: 1,
  pitch: 1,
  voice: '',
  engine: 'neural',
  neuralVoice: 'zh-CN-YunxiNeural',
  autoscroll: true,
  keepAwake: true,
};

function loadSettings() {
  try {
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}) };
  } catch (_) {
    return { ...DEFAULT_SETTINGS };
  }
}
function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings)); } catch (_) { /* ignore */ }
}
function applySettings() {
  const s = state.settings;
  document.body.dataset.theme = s.theme;
  document.body.dataset.font = s.font;
  document.documentElement.style.setProperty('--fs-body', s.size + 'px');
  document.documentElement.style.setProperty('--lh-body', s.leading);
}

/* ---------- 状态 ---------- */
const state = {
  docs: [],
  cur: null,
  blocks: [],
  sentences: [],
  byBlock: [],
  chapters: [],
  text: '',
  activeBlock: -1,
  activeSentence: -1,
  settings: loadSettings(),
  sleepTimer: 0,
  sleepEnd: 0,
  sheet: '',
  importing: false,
};

const speaker = new Speaker();
speaker.rate = state.settings.rate;
speaker.pitch = state.settings.pitch;
speaker.engine = state.settings.engine === 'system' ? 'system' : 'neural';
speaker.neuralVoice = state.settings.neuralVoice || 'zh-CN-YunxiNeural';

// iOS / Chrome 只允许在用户手势里启动媒体，第一次触摸时先解锁一次
window.addEventListener('pointerdown', () => speaker.warmup(), { once: true, passive: true });
window.addEventListener('keydown', () => speaker.warmup(), { once: true });

/* ---------- 工具 ---------- */
function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}
function fmtCount(n) {
  if (!n) return '0 字';
  if (n >= 10000) return (n / 10000).toFixed(n >= 100000 ? 0 : 1) + ' 万字';
  return n + ' 字';
}
function toast(msg, ms = 2400) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  toastWrap.append(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 220);
  }, ms);
}

/* ---------- 启动 ---------- */
async function init() {
  applySettings();
  speaker.pitch = state.settings.pitch;
  bindEvents();
  try { state.docs = await db.allDocs(); } catch (_) { state.docs = []; }
  renderLibrary();
  speaker.restoreVoice(state.settings.voice);
  initSpeaker();
  registerServiceWorker();
  maybeShowInstallTip();
  watchHostBadge();
  mutter(600);
}

/* 有些托管商（例如 Netlify 免费版）会在页面右下角注入一个「Powered by」徽章 iframe，
   它正好盖住底部居中的播放键。检测到就把播放条整体抬高，让出那块地方。
   徽章不存在（本地打开、付费版、访客自己关掉）时高度为 0，布局与原来完全一致。 */
function watchHostBadge() {
  const sync = () => {
    const el = document.querySelector('#nl-badge-frame, iframe[title="Powered by Netlify"]');
    const h = el ? Math.round(el.getBoundingClientRect().height) : 0;
    const gap = h ? `${h + 8}px` : '0px';
    if (document.documentElement.style.getPropertyValue('--host-badge-h') !== gap) {
      document.documentElement.style.setProperty('--host-badge-h', gap);
    }
  };
  sync();
  try {
    new MutationObserver(sync).observe(document.body, { childList: true });
  } catch (_) {}
  window.addEventListener('resize', sync);
  window.addEventListener('orientationchange', sync);
  setTimeout(sync, 1200);
  setTimeout(sync, 3500);
}

function initSpeaker() {
  speaker.onsentence = (i) => onSentence(i);
  speaker.onstate = () => { updatePlayer(); syncWakeLock(); };
  speaker.onerror = (m) => toast(m);
  speaker.onended = () => {
    saveProgressNow();
    toast('读完了 · ' + (state.cur ? state.cur.title : ''));
  };
}

let listenTimer = 0;
function mutter(delay = 0) {
  setTimeout(() => {
    if (listenTimer) return;
    listenTimer = setInterval(() => {
      if (speaker.state !== 'playing' || !state.cur) return;
      state.cur.listened = (state.cur.listened || 0) + 5;
      scheduleSave(4000);
    }, 5000);
  }, delay);
}

/* ============================================================
   书架
   ============================================================ */
function renderLibrary() {
  const docs = [...state.docs].sort((a, b) =>
    (b.lastOpenedAt || b.createdAt || 0) - (a.lastOpenedAt || a.createdAt || 0));

  libList.innerHTML = '';
  for (const doc of docs) libList.append(docCard(doc));

  const has = docs.length > 0;
  libEmpty.hidden = has;
  libList.hidden = !has;

  if (has) {
    const totalMin = Math.round(docs.reduce((a, d) => a + (d.listened || 0), 0) / 60);
    const doneCount = docs.filter((d) => (d.progress && d.progress.percent) >= 99).length;
    const totalChars = docs.reduce((a, d) => a + (d.readCount || d.charCount || 0), 0);
    const parts = [`<b>${docs.length}</b> 份文档`, `共 <b>${fmtCount(totalChars)}</b>`];
    if (totalMin > 0) parts.push(`已听 <b>${totalMin}</b> 分钟`);
    if (doneCount > 0) parts.push(`读完 <b>${doneCount}</b> 份`);
    libStats.hidden = false;
    libStats.innerHTML = parts.join('<i class="sep">·</i>');
  } else {
    libStats.hidden = true;
  }
}

function docCard(doc) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'doc-card';
  el.dataset.id = doc.id;

  const pct = Math.max(0, Math.min(100, Number(doc.progress && doc.progress.percent) || 0));
  const minutes = estimateMinutes(doc.readCount || doc.charCount || 0);
  const finished = pct >= 99;

  el.innerHTML = `
    <span class="doc-badge" data-f="${esc(doc.format || 'TXT')}">${esc(doc.format || 'TXT')}</span>
    <span class="doc-main">
      <span class="doc-title"></span>
      <span class="doc-meta">
        <span>${fmtCount(doc.readCount || doc.charCount || 0)}</span>
        <i class="dot"></i>
        <span>约 ${formatDuration(minutes)}</span>
        ${pct > 0 ? `<i class="dot"></i><span class="${finished ? 'doc-done' : ''}">${finished ? '已读完' : '已听 ' + Math.round(pct) + '%'}</span>` : ''}
      </span>
      ${pct > 0 && !finished ? `<span class="doc-progress"><i style="width:${pct}%"></i></span>` : ''}
    </span>`;

  el.querySelector('.doc-title').textContent = doc.title || '未命名';
  return el;
}

/* ============================================================
   导入
   ============================================================ */
async function importFiles(fileList) {
  const files = [...(fileList || [])];
  if (!files.length || state.importing) return;
  state.importing = true;
  const overlay = showImportOverlay(files.length > 1 ? `导入 ${files.length} 份文档` : '正在导入');

  let lastId = null;
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    try {
      overlay.update(i / files.length, `读取中：${f.name}`);
      const { title, format, blocks, author, chapterTitles, chapters: presetChapters } = await extractFile(f, (p, label) => {
        overlay.update((i + Math.max(0, Math.min(1, p))) / files.length, label ? `${label} · ${f.name}` : `读取中：${f.name}`);
      });
      const laid = layoutBlocks(blocks);
      if (laid.charCount < 20) throw new Error('没读到可用文字');
      const chapters = chapterTitles
        ? buildChapters(laid.blocks, chapterTitles)
        : (presetChapters && presetChapters.length ? presetChapters : chaptersFromHeadings(laid.blocks));
      const doc = {
        id: uid(),
        title: (title || f.name).slice(0, 90),
        author: author || '',
        format,
        blocks: laid.blocks,
        chapters,
        charCount: laid.charCount,
        readCount: readableLength(laid.text),
        createdAt: Date.now(),
        lastOpenedAt: Date.now(),
        progress: { offset: 0, percent: 0 },
        listened: 0,
      };
      await db.putDoc(doc);
      state.docs.push(doc);
      lastId = doc.id;
    } catch (e) {
      toast(`${f.name}：${e.message || '读取失败'}`, 3600);
    }
  }
  overlay.close();
  state.importing = false;
  renderLibrary();
  if (lastId) openDoc(lastId, { autoplay: false });
}

function showImportOverlay(title) {
  const el = document.createElement('div');
  el.className = 'importing';
  el.innerHTML = `
    <div class="importing-inner">
      <div class="spinner"></div>
      <h3 id="impTitle"></h3>
      <div class="importing-track"><i id="impBar" style="width:2%"></i></div>
      <p id="impSub">文档只在这台手机上处理，不会上传</p>
    </div>`;
  el.querySelector('#impTitle').textContent = title;
  document.body.append(el);
  return {
    update(p, label) {
      const bar = el.querySelector('#impBar');
      const sub = el.querySelector('#impSub');
      if (bar) bar.style.width = Math.max(2, Math.min(100, p * 100)) + '%';
      if (label && sub) sub.textContent = label;
    },
    close() { el.remove(); },
  };
}

async function importPlainText(title, text) {
  const blocks = textToBlocks(text);
  const laid = layoutBlocks(blocks);
  if (laid.charCount < 10) { toast('内容太短了'); return; }
  const doc = {
    id: uid(),
    title: (title || '粘贴的文本').slice(0, 90),
    format: 'TXT',
    blocks: laid.blocks,
    charCount: laid.charCount,
    readCount: readableLength(laid.text),
    createdAt: Date.now(),
    lastOpenedAt: Date.now(),
    progress: { offset: 0, percent: 0 },
    listened: 0,
  };
  await db.putDoc(doc);
  state.docs.push(doc);
  renderLibrary();
  openDoc(doc.id, { autoplay: false });
}

async function importSample() {
  const blocks = markdownToBlocks(SAMPLE_MD);
  const laid = layoutBlocks(blocks);
  const doc = {
    id: uid(),
    title: SAMPLE_TITLE,
    format: 'MD',
    blocks: laid.blocks,
    charCount: laid.charCount,
    readCount: readableLength(laid.text),
    createdAt: Date.now(),
    lastOpenedAt: Date.now(),
    progress: { offset: 0, percent: 0 },
    listened: 0,
  };
  await db.putDoc(doc);
  state.docs.push(doc);
  renderLibrary();
  openDoc(doc.id, { autoplay: false });
}

/* ============================================================
   阅读器
   ============================================================ */
const TAG = { h1: 'h1', h2: 'h2', h3: 'h3', h4: 'h4', quote: 'blockquote', code: 'pre', li: 'p', p: 'p' };

function openDoc(id, { autoplay = false } = {}) {
  const doc = state.docs.find((d) => d.id === id);
  if (!doc) return;

  state.cur = doc;
  state.blocks = doc.blocks || [];
  state.chapters = (doc.chapters && doc.chapters.length) ? doc.chapters : chaptersFromHeadings(state.blocks);
  state.text = state.blocks.map((b) => b.text).join('\n\n');
  state.activeBlock = -1;
  state.activeSentence = -1;

  const sentences = [];
  const byBlock = [];
  state.blocks.forEach((b, bi) => {
    const arr = [];
    for (const s of segment(b.text)) {
      arr.push(sentences.length);
      sentences.push({ text: s.text, start: s.start + b.start, end: s.end + b.start, block: bi });
    }
    byBlock.push(arr);
  });
  state.sentences = sentences;
  state.byBlock = byBlock;

  renderReader();

  let startIdx = indexForOffset(doc.progress && doc.progress.offset ? doc.progress.offset : 0);
  if (startIdx < 0) startIdx = 0;

  speaker.setSentences(sentences);
  speaker.rate = state.settings.rate;
  speaker.seek(startIdx, false);
  doc.lastOpenedAt = Date.now();
  scheduleSave(1200);

  switchView('reader');
  updatePlayer();
  player.hidden = false;

  requestAnimationFrame(() => {
    const el = readerPage.querySelector(`[data-block="${state.activeBlock}"]`);
    if (el && startIdx > 0) {
      const box = readerScroll.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      readerScroll.scrollTop += r.top - box.top - 110;
    }
  });

  if (autoplay) {
    // 这段必须在一次用户手势里同步调用，否则 iOS 不给声音
    speaker.play(startIdx);
    if (startIdx > 0) toast(`从上次的位置继续 · ${Math.round((doc.progress && doc.progress.percent) || 0)}%`);
  } else if (startIdx > 0) {
    toast(`已跳到上次听的 ${Math.round((doc.progress && doc.progress.percent) || 0)}%`);
  }
}

function renderReader() {
  readerTitle.textContent = state.cur.title;
  const btnToc = $('#btnToc');
  if (btnToc) btnToc.hidden = false; // 目录随时可看：没有章节时也能在当前位置手动加一节
  readerPage.innerHTML = '';
  const frag = document.createDocumentFragment();
  state.blocks.forEach((b, i) => {
    const tag = TAG[b.type] || 'p';
    const el = document.createElement(tag);
    el.className = 'para' + (b.type === 'li' ? ' li' : '');
    el.dataset.block = String(i);
    el.textContent = b.text;
    frag.append(el);
  });
  readerPage.append(frag);
  readerScroll.scrollTop = 0;
  updatePlayer();
}

function indexForOffset(offset) {
  const list = state.sentences;
  if (!list.length) return 0;
  let lo = 0, hi = list.length - 1, ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].end > offset) { ans = mid; hi = mid - 1; }
    else lo = mid + 1;
  }
  return ans;
}

/** 把点击位置换算成「在某个块里的第几个字」，用于点哪行就从哪行读 */
function charOffsetAtPoint(el, x, y) {
  let range = null;
  try {
    if (document.caretRangeFromPoint) {
      range = document.caretRangeFromPoint(x, y);
    } else if (document.caretPositionFromPoint) {
      const p = document.caretPositionFromPoint(x, y);
      if (p) {
        range = document.createRange();
        range.setStart(p.offsetNode, p.offset);
        range.collapse(true);
      }
    }
  } catch (_) { /* 老浏览器 */ }
  if (!range || !el.contains(range.startContainer)) return 0;
  try {
    const pre = document.createRange();
    pre.selectNodeContents(el);
    pre.setEnd(range.startContainer, range.startOffset);
    return pre.toString().length;
  } catch (_) {
    return 0;
  }
}

function activateBlock(bi) {
  if (bi === state.activeBlock) return;
  if (state.activeBlock >= 0) {
    const prev = readerPage.querySelector(`[data-block="${state.activeBlock}"]`);
    if (prev) {
      prev.classList.remove('is-active');
      prev.textContent = state.blocks[state.activeBlock].text;
    }
  }
  const el = readerPage.querySelector(`[data-block="${bi}"]`);
  if (!el) return;

  const b = state.blocks[bi];
  const arr = state.byBlock[bi] || [];
  const frag = document.createDocumentFragment();
  let pos = b.start;
  for (const si of arr) {
    const s = state.sentences[si];
    if (s.start > pos) frag.append(state.text.slice(pos, s.start));
    const span = document.createElement('span');
    span.className = 'sent';
    span.dataset.si = String(si);
    span.textContent = s.text;
    frag.append(span);
    pos = s.end;
  }
  if (pos < b.end) frag.append(state.text.slice(pos, b.end));

  el.textContent = '';
  el.append(frag);
  el.classList.add('is-active');
  state.activeBlock = bi;
}

function onSentence(idx) {
  const s = state.sentences[idx];
  if (!s) return;

  if (s.block !== state.activeBlock) {
    activateBlock(s.block);
    const el = readerPage.querySelector(`[data-block="${s.block}"]`);
    if (el) ensureVisible(el);
  }

  const prev = readerPage.querySelector('.sent.is-speaking');
  if (prev) {
    prev.classList.remove('is-speaking');
    prev.classList.add('is-done');
  }
  const span = readerPage.querySelector(`.sent[data-si="${idx}"]`);
  if (span) {
    span.classList.remove('is-done');
    span.classList.add('is-speaking');
  }
  const el = readerPage.querySelector(`[data-block="${s.block}"]`);
  if (el) ensureVisible(el);

  state.activeSentence = idx;
  updatePlayer();
  scheduleProgress(s.start);

  if (state.sheet === 'player') refreshPlayerSheetText();
}

function ensureVisible(el) {
  if (!state.settings.autoscroll) return;
  const box = readerScroll.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  if (r.top < box.top + 70 || r.bottom > box.bottom - 60) {
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}

function updatePlayer() {
  if (!state.cur) return;
  const list = state.sentences;
  const idx = Math.min(speaker.index, Math.max(0, list.length - 1));
  const s = list[idx];
  const total = state.text.length || 1;

  pTitle.textContent = state.cur.title;
  const pct = s ? Math.min(100, (s.start / total) * 100) : 0;
  const leftChars = s ? Math.max(0, total - s.start) : total;
  const leftMin = estimateMinutes(leftChars, speaker.rate);
  pSub.textContent = s
    ? `第 ${idx + 1}/${list.length} 句 · 已听 ${pct.toFixed(0)}% · 剩约 ${formatDuration(leftMin)}`
    : '准备就绪';
  pFill.style.width = pct + '%';

  const playing = speaker.state === 'playing';
  btnPlay.innerHTML = playing ? ICON.pause : ICON.play;
  btnPlay.classList.toggle('is-playing', playing);
  btnPlay.setAttribute('aria-label', playing ? '暂停' : '播放');
}

/* ---------- 进度保存 ---------- */
let saveTimer = 0;
let progressTimer = 0;

function scheduleProgress(offset) {
  if (!state.cur) return;
  const total = state.text.length || 1;
  state.cur.progress = {
    offset,
    percent: Math.min(100, Math.round((offset / total) * 1000) / 10),
  };
  clearTimeout(progressTimer);
  progressTimer = setTimeout(saveProgressNow, 900);
}

function saveProgressNow() {
  if (!state.cur) return;
  state.cur.lastOpenedAt = Date.now();
  db.putDoc(state.cur).catch(() => {});
}

function scheduleSave(ms = 1500) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveProgressNow, ms);
}

/* ============================================================
   视图切换
   ============================================================ */
function switchView(name) {
  const reader = name === 'reader';
  viewReader.hidden = !reader;
  viewLibrary.hidden = reader;
  if (!reader) window.scrollTo(0, 0);
}

/* ============================================================
   屏幕常亮（缓解 iOS 锁屏打断朗读）
   ============================================================ */
let wakeLock = null;

async function acquireWakeLock() {
  if (!state.settings.keepAwake) return;
  if (!('wakeLock' in navigator)) return;
  if (document.visibilityState !== 'visible') return;
  if (wakeLock) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch (_) { wakeLock = null; }
}
function releaseWakeLock() {
  if (!wakeLock) return;
  try { wakeLock.release(); } catch (_) { /* ignore */ }
  wakeLock = null;
}
function syncWakeLock() {
  if (speaker.state === 'playing') acquireWakeLock();
  else releaseWakeLock();
}

/* ============================================================
   浮层
   ============================================================ */
function openSheet(kind, html) {
  state.sheet = kind;
  sheetContent.innerHTML = html;
  sheetRoot.hidden = false;
  document.body.classList.add('sheet-open');
}
function closeSheet() {
  state.sheet = '';
  sheetRoot.hidden = true;
  sheetContent.innerHTML = '';
  document.body.classList.remove('sheet-open');
}

/* ---------- 播放器面板 ---------- */
function renderPlayerSheet() {
  const s = state.sentences[speaker.index];
  const total = state.text.length || 1;
  const pct = s ? Math.min(100, (s.start / total) * 100) : 0;
  const leftMin = s ? estimateMinutes(Math.max(0, total - s.start), speaker.rate) : 0;
  const rates = [0.8, 1, 1.2, 1.5, 1.8];
  const timerLabel = state.sleepEnd ? `${Math.ceil((state.sleepEnd - Date.now()) / 60000)} 分钟后暂停` : '未开启';

  return `
    <div class="sheet-title"><span>正在朗读</span>
      <button class="icon-btn" data-act="close">${ICON.close}</button>
    </div>
    <div class="np-sentence ${s ? '' : 'is-empty'}" id="npText">${esc(s ? s.text : '还没有选择内容')}</div>
    <div class="np-progress">
      <span id="npPct">${Math.round(pct)}%</span>
      <span class="np-bar"><i id="npFill" style="width:${pct}%"></i></span>
      <span>剩约 ${formatDuration(leftMin)}</span>
    </div>
    <div class="np-ctrls">
      <button class="icon-btn" data-act="prev" aria-label="上一句">${ICON.prev}</button>
      <button class="play-btn ${speaker.state === 'playing' ? 'is-playing' : ''}" data-act="toggle" aria-label="播放">${speaker.state === 'playing' ? ICON.pause : ICON.play}</button>
      <button class="icon-btn" data-act="next" aria-label="下一句">${ICON.next}</button>
    </div>
    <div class="ctrl-block">
      <div class="ctrl-label"><span>语速</span><b>${speaker.rate.toFixed(1)}×</b></div>
      <div class="seg">
        ${rates.map((r) => `<button data-act="rate" data-v="${r}" class="${Math.abs(r - speaker.rate) < 0.01 ? 'is-on' : ''}">${r}×</button>`).join('')}
      </div>
    </div>
    <div class="row-list" style="margin-top:18px">
      <button class="row" data-act="voice">
        <span class="row-label">声音</span>
        <span class="row-value">${esc(speaker.voiceName)} ›</span>
      </button>
      <button class="row" data-act="timer">
        <span class="row-label">定时暂停</span>
        <span class="row-value">${timerLabel} ›</span>
      </button>
      <button class="row" data-act="restart">
        <span class="row-label">从第一句重新开始</span>
        <span class="row-value">↺</span>
      </button>
    </div>
    <div class="hint">${ICON.sound}<span>iPhone 一旦锁屏，系统会停掉网页朗读。想连续听，请在「设置 › 显示与亮度 › 自动锁定」里选「永不」，或让屏幕保持点亮。</span></div>`;
}

function refreshPlayerSheetText() {
  const s = state.sentences[speaker.index];
  const total = state.text.length || 1;
  if (!s) return;
  const pct = Math.min(100, (s.start / total) * 100);
  const t = $('#npText');
  if (t) t.textContent = s.text;
  const p = $('#npPct');
  if (p) p.textContent = Math.round(pct) + '%';
  const f = $('#npFill');
  if (f) f.style.width = pct + '%';
  const playBtn = sheetContent.querySelector('[data-act="toggle"]');
  if (playBtn) {
    playBtn.innerHTML = speaker.state === 'playing' ? ICON.pause : ICON.play;
    playBtn.classList.toggle('is-playing', speaker.state === 'playing');
  }
}

/* ---------- 声音列表 ---------- */
const NEURAL_VOICES = [
  { id: 'zh-CN-YunxiNeural', name: '云希', gender: 'male', desc: '年轻、清亮，最常用' },
  { id: 'zh-CN-YunyangNeural', name: '云扬', gender: 'male', desc: '新闻播报嗓，稳重' },
  { id: 'zh-CN-YunjianNeural', name: '云健', gender: 'male', desc: '低沉有力，适合长听' },
  { id: 'zh-CN-YunxiaNeural', name: '云夏', gender: 'male', desc: '少年音，轻快' },
  { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓', gender: 'female', desc: '温暖自然' },
  { id: 'zh-CN-XiaoyiNeural', name: '晓伊', gender: 'female', desc: '活泼' },
];

function neuralRow(v) {
  const on = state.settings.neuralVoice === v.id;
  return `<div class="voice-row ${on ? 'is-on' : ''}">
    <button class="voice-pick" data-act="pick-neural-voice" data-id="${v.id}">
      <span class="voice-name">${v.name}${on ? ' ' + ICON.check : ''}</span>
      <span class="voice-lang">${v.desc}</span>
    </button>
    <button class="voice-try" data-act="preview-neural" data-id="${v.id}">试听</button>
  </div>`;
}

function neuralGroup(title, list) {
  if (!list.length) return '';
  return `<div class="ctrl-label" style="margin-top:16px"><span>${title}</span><b>${list.length}</b></div>
    <div class="row-list voice-list">${list.map(neuralRow).join('')}</div>`;
}

function voiceRow(v) {
  const on = speaker.voice && speaker.voice.voiceURI === v.voiceURI;
  return `<div class="voice-row ${on ? 'is-on' : ''}">
    <button class="voice-pick" data-act="pick-voice" data-uri="${esc(v.voiceURI)}">
      <span class="voice-name">${esc(v.name)}</span>
      <span class="voice-lang">${esc(v.lang || '')}${on ? ' ' + ICON.check : ''}</span>
    </button>
    <button class="voice-try" data-act="preview-voice" data-uri="${esc(v.voiceURI)}">试听</button>
  </div>`;
}

function voiceGroup(title, list) {
  if (!list.length) return '';
  return `<div class="ctrl-label" style="margin-top:16px"><span>${title}</span><b>${list.length}</b></div>
    <div class="row-list voice-list">${list.map(voiceRow).join('')}</div>`;
}

function renderVoiceSheet() {
  const s = state.settings;

  if (s.engine === 'neural') {
    const male = NEURAL_VOICES.filter((v) => v.gender === 'male');
    const female = NEURAL_VOICES.filter((v) => v.gender === 'female');
    return `<div class="sheet-title"><span>选择声音</span>
        <button class="icon-btn" data-act="close">${ICON.close}</button></div>

      <div class="hint">${ICON.sound}<span>这些是录音室品质的真人音色，由在线服务合成，比系统语音自然得多。<b>需要联网</b>，第一次播一句会有一点点准备时间。</span></div>

      ${neuralGroup('男声', male)}
      ${neuralGroup('女声', female)}

      <div class="sheet-actions">
        <button class="btn btn-ghost" data-act="set-engine" data-v="system">改用系统语音（离线、省流量）</button>
      </div>`;
  }

  const voices = speaker.voices;
  const zh = voices.filter(isZhVoice);
  const male = zh.filter((v) => voiceGender(v) === 'male');
  const female = zh.filter((v) => voiceGender(v) === 'female');
  const unknown = zh.filter((v) => voiceGender(v) === 'unknown');
  const other = voices.filter((v) => !isZhVoice(v)).slice(0, 40);

  let html = `<div class="sheet-title"><span>选择声音</span>
      <button class="icon-btn" data-act="close">${ICON.close}</button></div>`;

  html += `<div class="sheet-actions" style="margin:0 0 4px">
      <button class="btn btn-primary" data-act="set-engine" data-v="neural">换成真人音色（推荐）</button>
    </div>`;

  if (!voices.length) {
    html += `<div class="hint">${ICON.sound}<span>系统还没给出声音列表。在 iPhone 上请先确认「设置 › 辅助功能 › 朗读内容 › 声音 › 中文（普通话）」里至少下载了一个声音，然后回到这里重试。</span></div>
      <div class="sheet-actions"><button class="btn btn-ghost" data-act="reload-voices">重新加载</button></div>`;
    return html;
  }

  if (!male.length) {
    html += `<div class="hint">${ICON.sound}<span>这台设备上还没找到中文男声。iPhone 自带的中文声音大多是女声，想要男声可以：<br>
      · 设置 › 辅助功能 › 朗读内容 › 声音 › 中文（普通话）› 下载一个男性声音（通常叫「Siri 语音 3」「Siri 语音 4」或类似名字）<br>
      · 或者把下面的「音调」调低一点，现有声音会明显变低沉</span></div>`;
  }

  html += voiceGroup('男声', male);
  html += voiceGroup('女声', female);
  html += voiceGroup('其他中文声音', unknown);
  html += voiceGroup('其他语言', other);

  html += `<div class="ctrl-block" style="margin-top:20px">
    <div class="ctrl-label"><span>音调</span><b>${pitchLabel(state.settings.pitch)}</b></div>
    <div class="seg">
      ${PITCH_OPTIONS.map((o) => `<button data-act="set" data-k="pitch" data-v="${o.value}" class="${Math.abs(o.value - state.settings.pitch) < 0.01 ? 'is-on' : ''}">${o.label}</button>`).join('')}
    </div>
    <p class="hint-plain">音调低一点听起来更像男声，但对所有声音都生效。</p>
  </div>

  <div class="sheet-actions">
    <button class="btn btn-ghost" data-act="reload-voices">重新加载声音列表</button>
  </div>`;
  return html;
}

const PITCH_OPTIONS = [
  { value: 1, label: '自然' },
  { value: 0.85, label: '略低' },
  { value: 0.7, label: '低沉' },
];
function pitchLabel(p) {
  const o = PITCH_OPTIONS.reduce((a, b) => (Math.abs(b.value - p) < Math.abs(a.value - p) ? b : a));
  return o.label;
}

/** 用指定声音试读一句，不影响正在播放的进度（会先停掉当前朗读） */
function previewVoice(uri) {
  const v = speaker.voices.find((x) => x.voiceURI === uri);
  if (!v) return;
  const wasPlaying = speaker.state === 'playing';
  speaker.stop();
  try { speechSynthesis.cancel(); } catch (_) { /* ignore */ }
  const u = new SpeechSynthesisUtterance('你好，我是耳读的朗读声音。这样听起来舒服吗？');
  try { u.voice = v; } catch (_) { /* 某些浏览器不认 */ }
  u.lang = v.lang || 'zh-CN';
  u.rate = speaker.rate;
  u.pitch = speaker.pitch;
  u.volume = 1;
  try { speechSynthesis.speak(u); } catch (_) { toast('这台设备没法试听'); }
  if (wasPlaying) toast('试听中，关掉面板后点播放继续');
}

/* ---------- 定时 ---------- */
function renderTimerSheet() {
  const opts = [0, 15, 30, 45, 60];
  const active = state.sleepEnd ? Math.round((state.sleepEnd - Date.now()) / 60000) : 0;
  return `
    <div class="sheet-title"><span>定时暂停</span><button class="icon-btn" data-act="close">${ICON.close}</button></div>
    <div class="seg" style="flex-wrap:wrap">
      ${opts.map((m) => `<button data-act="set-timer" data-v="${m}" class="${(m === 0 && !state.sleepEnd) || (m > 0 && Math.abs(m - active) <= 1) ? 'is-on' : ''}">${m === 0 ? '关闭' : m + ' 分钟'}</button>`).join('')}
    </div>
    <div class="hint">${ICON.clock}<span>到点后会停在这一句，下次打开还能接着听。</span></div>`;
}

/* ---------- 设置 ---------- */
function renderSettingsSheet() {
  const s = state.settings;
  const seg = (name, opts, cur, fmt = (v) => v) => `
    <div class="seg">
      ${opts.map((o) => `<button data-act="set" data-k="${name}" data-v="${esc(o.value)}" class="${String(cur) === String(o.value) ? 'is-on' : ''}">${esc(o.label || fmt(o.value))}</button>`).join('')}
    </div>`;

  const toggle = (k, label, on) => `
    <button class="row ${on ? 'is-on' : ''}" data-act="toggle" data-k="${k}">
      <span class="row-label">${label}</span>
      <span class="row-value">${on ? ICON.check : ''}</span>
    </button>`;

  return `
    <div class="sheet-title"><span>设置</span><button class="icon-btn" data-act="close">${ICON.close}</button></div>

    <div class="ctrl-block"><div class="ctrl-label"><span>外观</span></div>
      ${seg('theme', [{ value: 'auto', label: '跟随系统' }, { value: 'light', label: '浅色' }, { value: 'dark', label: '深色' }], s.theme)}
    </div>

    <div class="ctrl-block"><div class="ctrl-label"><span>正文字体</span></div>
      ${seg('font', [{ value: 'serif', label: '宋体' }, { value: 'sans', label: '黑体' }], s.font)}
    </div>

    <div class="ctrl-block"><div class="ctrl-label"><span>字号</span><b>${s.size}px</b></div>
      ${seg('size', [15, 17, 19, 21].map((v) => ({ value: String(v), label: v + '' })), String(s.size))}
    </div>

    <div class="ctrl-block"><div class="ctrl-label"><span>声音</span><b>${s.engine === 'neural' ? '真人音色' : '系统语音'}</b></div>
      ${seg('engine', [{ value: 'neural', label: '真人音色' }, { value: 'system', label: '系统语音' }], s.engine)}
    </div>

    <div class="ctrl-block"><div class="ctrl-label"><span>默认语速</span><b>${s.rate.toFixed(1)}×</b></div>
      ${seg('rate', [0.8, 1, 1.2, 1.5].map((v) => ({ value: String(v), label: v + '×' })), String(s.rate))}
    </div>

    <div class="row-list" style="margin-top:20px">
      ${toggle('autoscroll', '朗读时自动滚动到当前句子', s.autoscroll)}
      ${toggle('keepAwake', '朗读时保持屏幕常亮', s.keepAwake)}
    </div>

    <div class="row-list" style="margin-top:14px">
      <button class="row" data-act="voice"><span class="row-label">朗读声音</span><span class="row-value">${esc(s.engine === 'neural' ? (NEURAL_VOICES.find((v) => v.id === s.neuralVoice) || {}).name || '真人音色' : speaker.voiceName)} ›</span></button>
      <button class="row" data-act="about"><span class="row-label">使用说明与限制</span><span class="row-value">›</span></button>
      <button class="row" data-act="clear-all"><span class="row-label btn-danger">清空所有文档</span><span class="row-value">›</span></button>
    </div>

    <div class="hint">${ICON.sound}<span>你的文档只保存在这台设备的浏览器里，不上传、不联网。清除浏览器数据会一并删除，重要文档请留好原件。</span></div>
    <p style="text-align:center;font-size:12px;color:var(--ink-3);margin-top:16px">耳读 · 本地文档朗读</p>`;
}

/* ---------- 说明 ---------- */
function renderAboutSheet() {
  const d = speaker.diagnostics ? speaker.diagnostics() : {};
  const voiceName = d.engine === 'neural'
    ? ((NEURAL_VOICES.find((v) => v.id === d.voice) || {}).name || d.voice || '真人音色')
    : (d.voice || '系统默认');
  return `
    <div class="sheet-title"><span>使用说明</span><button class="icon-btn" data-act="close">${ICON.close}</button></div>

    <div class="about-sec">
      <h4>版本</h4>
      <p>耳读 ${APP_VERSION} · 声音：${d.engine === 'neural' ? '真人音色' : '系统语音'} · ${voiceName}</p>
      <button class="row" data-act="check-update">
        <span class="row-label">检查更新</span>
        <span class="row-value">${ICON.spark} ›</span>
      </button>
      <p class="hint">如果声音突然变成「婷婷」，先看这里的「声音」写的是不是还是真人音色；不是就点上面的检查更新，更新完会自动刷新页面。</p>
    </div>

    <div class="about-sec">
      <h4>装到手机主屏</h4>
      <p>iPhone 用 Safari 打开本页 → 底部「分享」→「添加到主屏幕」。之后从图标进入，就是全屏的 App 样子，断网也能用。</p>
    </div>

    <div class="about-sec">
      <h4>听的时候别锁屏</h4>
      <p>现在用的是在线的真人音色，声音好听但需要联网（每句话在播放前要合成一次，会有零点几秒准备时间）。iOS 对网页朗读的限制没变：锁屏或切到别的 App 会停。所以请把「朗读时保持屏幕常亮」打开（默认已开），插上耳机、手机放兜里也能听很久。</p>
    </div>

    <div class="about-sec">
      <h4>能导入什么</h4>
      <p>PDF、EPUB、Word（.docx）、Markdown（.md）、纯文本（.txt）、网页（.html）。EPUB 会读出自带的目录；PDF 有书签就用书签，没有就从大标题里认；Word 和 Markdown 用标题当章节。没有目录也没关系，听到想分节的地方，点顶部「目录 › 在当前位置加一节」。扫描版 PDF 是图片，需要先用 OCR 转成文字；带 DRM 的 EPUB 也读不了。</p>
    </div>

    <div class="about-sec">
      <h4>从任意一行开始听</h4>
      <p>正文里点哪一行，就从那一行读起；想跳回前面听过的段落，直接点那段就行。正在读的那句会有一道马克笔高亮。</p>
    </div>

    <div class="about-sec">
      <h4>男声与音色</h4>
      <p>默认用「云希」等真人感音色，声音 › 声音面板里可以在云希 / 云扬 / 云健 / 云夏（男声）和晓晓 / 晓伊（女声）之间切换，每个都能先试听。云扬是新闻播报嗓、云健更低沉，适合长时间听。网络不好时它会自己重试（最长约 18 秒，期间只是「卡一下」），确实连不上才暂停并说明怎么办，<b>不会自己换成系统语音</b>；想完全离线听，可以在设置 › 声音里手动切成「系统语音」。</p>
    </div>

    <div class="about-sec">
      <h4>电脑上的快捷键</h4>
      <p>空格：播放 / 暂停　←：上一句　→：下一句　Esc：关闭面板</p>
    </div>

    <div class="hint">${ICON.sound}<span>文档不会上传到任何服务器，全部存在这台设备的浏览器里。</span></div>`;
}

/* ---------- 文档菜单 ---------- */
function renderDocSheet() {
  const doc = state.cur;
  if (!doc) return '';
  return `
    <div class="sheet-title"><span>文档</span><button class="icon-btn" data-act="close">${ICON.close}</button></div>
    <div class="row-list">
      <button class="row" data-act="toc"><span class="row-label">目录</span><span class="row-value">${state.chapters.length ? state.chapters.length + ' 节' : '暂无'} ›</span></button>
      <button class="row" data-act="rename"><span class="row-label">重命名</span><span class="row-value">›</span></button>
      <button class="row" data-act="restart-doc"><span class="row-label">从头开始听</span><span class="row-value">↺</span></button>
      <button class="row" data-act="export"><span class="row-label">导出为纯文本</span><span class="row-value">.txt</span></button>
      <button class="row" data-act="delete-doc"><span class="row-label btn-danger">删除这份文档</span><span class="row-value">›</span></button>
    </div>
    <p style="font-size:12px;color:var(--ink-3);margin-top:14px">${esc(doc.format)}${doc.author ? ' · ' + esc(doc.author) : ''}${doc.chapters && doc.chapters.length ? ' · ' + doc.chapters.length + ' 章' : ''} · ${fmtCount(doc.readCount || doc.charCount)} · 约 ${formatDuration(estimateMinutes(doc.readCount || doc.charCount))}</p>`;
}

/* ---------- 目录（epub 等有章节的文档） ---------- */
function currentChapterIndex() {
  const list = state.chapters;
  if (!list.length) return -1;
  const bi = state.activeBlock >= 0 ? state.activeBlock : 0;
  let ans = 0;
  for (let i = 0; i < list.length; i++) if (list[i].blockIndex <= bi) ans = i;
  return ans;
}

function renderTocSheet() {
  const cur = currentChapterIndex();
  const list = state.chapters;
  const rows = list.map((c, i) => `
      <button class="row toc-row${i === cur ? ' is-cur' : ''}" data-act="goto-chapter" data-i="${i}">
        <span class="row-label">${esc(c.title)}</span>
        <span class="row-value">${i === cur ? ICON.check : ''}</span>
      </button>`).join('');
  const manualCount = list.filter((c) => c.manual).length;
  return `
    <div class="sheet-title"><span>目录${list.length ? ' · ' + list.length + ' 节' : ''}</span><button class="icon-btn" data-act="close">${ICON.close}</button></div>
    ${list.length
      ? `<div class="row-list toc-list">${rows}</div>`
      : `<div class="hint">${ICON.sound}<span>这份文档没有识别出章节。你可以听到想分节的地方，点下面的按钮加一节。</span></div>`}
    <div class="sheet-actions" style="margin-top:16px">
      <button class="btn btn-ghost" data-act="add-chapter">＋ 在当前位置加一节</button>
      ${manualCount ? '<button class="btn btn-ghost" data-act="clear-manual-chapters">清掉手加的节</button>' : ''}
    </div>`;
}

function renderChapterTitleSheet() {
  const bi = state.activeBlock >= 0 ? state.activeBlock : 0;
  const b = state.blocks[bi];
  const guess = b ? clipTitle(b.text, 40) : '';
  return `
    <div class="sheet-title"><span>加一节</span><button class="icon-btn" data-act="close">${ICON.close}</button></div>
    <p class="hint-plain">从当前位置开始算一节，之后就能在目录里直接跳过来。</p>
    <input class="field" id="chapterInput" style="min-height:auto" value="${esc(guess)}" placeholder="这一节的标题" maxlength="60">
    <div class="sheet-actions">
      <button class="btn btn-ghost" data-act="close">取消</button>
      <button class="btn btn-primary" data-act="add-chapter-save">添加</button>
    </div>`;
}

function addChapter(title) {
  if (!state.cur) return;
  const bi = Math.max(0, state.activeBlock);
  const b = state.blocks[bi];
  if (!b) return;
  const t = (title || '').trim() || clipTitle(b.text, 40) || `第 ${state.chapters.length + 1} 节`;
  const next = state.chapters.filter((c) => c.blockIndex !== bi);
  next.push({ title: t, blockIndex: bi, start: b.start, manual: true });
  next.sort((a, b2) => a.blockIndex - b2.blockIndex);
  state.chapters = next;
  state.cur.chapters = next;
  saveProgressNow();
  closeSheet();
  openSheet('toc', renderTocSheet());
  toast('已加一节：' + t);
}

function clearManualChapters() {
  if (!state.cur) return;
  state.chapters = state.chapters.filter((c) => !c.manual);
  state.cur.chapters = state.chapters;
  saveProgressNow();
  openSheet('toc', renderTocSheet());
  toast('已清掉手加的节');
}

function goToChapter(i) {
  const c = state.chapters[i];
  if (!c) return;
  const arr = state.byBlock[c.blockIndex];
  if (!arr || !arr.length) return;
  const idx = arr[0];
  closeSheet();
  speaker.seek(idx, true);
  const el = readerPage.querySelector(`[data-block="${c.blockIndex}"]`);
  if (el) ensureVisible(el);
  if (speaker.state !== 'playing') speaker.play(idx);
  updatePlayer();
  toast(c.title);
}

function renderRenameSheet() {
  return `
    <div class="sheet-title"><span>重命名</span><button class="icon-btn" data-act="close">${ICON.close}</button></div>
    <input class="field" id="renameInput" style="min-height:auto" value="${esc(state.cur ? state.cur.title : '')}" maxlength="90">
    <div class="sheet-actions">
      <button class="btn btn-ghost" data-act="close">取消</button>
      <button class="btn btn-primary" data-act="rename-save">保存</button>
    </div>`;
}

function renderPasteSheet() {
  return `
    <div class="sheet-title"><span>粘贴文本</span><button class="icon-btn" data-act="close">${ICON.close}</button></div>
    <input class="field" id="pasteTitle" style="min-height:auto;margin-bottom:10px" placeholder="标题（可留空）" maxlength="90">
    <textarea class="field" id="pasteBody" placeholder="把文字粘贴到这里……"></textarea>
    <div class="sheet-actions">
      <button class="btn btn-ghost" data-act="close">取消</button>
      <button class="btn btn-primary" data-act="paste-save">导入</button>
    </div>`;
}

/* ---------- 删除确认 ---------- */
function renderConfirmSheet(title, desc, act, label = '删除') {
  return `
    <div class="sheet-title"><span>${esc(title)}</span><button class="icon-btn" data-act="close">${ICON.close}</button></div>
    <p style="font-size:14px;line-height:1.8;color:var(--ink-2)">${esc(desc)}</p>
    <div class="sheet-actions">
      <button class="btn btn-ghost" data-act="close">取消</button>
      <button class="btn btn-primary" data-act="${act}">${esc(label)}</button>
    </div>`;
}

/* ============================================================
   面板动作
   ============================================================ */
function handleSheetAction(act, btn) {
  switch (act) {
    case 'close': closeSheet(); break;

    case 'toggle': speaker.toggle(); if (state.sheet === 'player') openSheet('player', renderPlayerSheet()); break;
    case 'prev': speaker.prev(); break;
    case 'next': speaker.next(); break;

    case 'rate': {
      const r = Number(btn.dataset.v);
      speaker.setRate(r);
      state.settings.rate = r;
      saveSettings();
      openSheet('player', renderPlayerSheet());
      break;
    }
    case 'voice': openSheet('voice', renderVoiceSheet()); break;
    case 'reload-voices': speaker._loadVoices(); openSheet('voice', renderVoiceSheet()); break;
    case 'set-engine': {
      const v = btn.dataset.v === 'system' ? 'system' : 'neural';
      state.settings.engine = v;
      speaker.setEngine(v);
      saveSettings();
      toast(v === 'neural' ? '已切换到真人音色' : '已切换到系统语音');
      openSheet('voice', renderVoiceSheet());
      break;
    }
    case 'pick-neural-voice': {
      const id = btn.dataset.id;
      const v = NEURAL_VOICES.find((x) => x.id === id);
      if (v) {
        state.settings.neuralVoice = id;
        speaker.setNeuralVoice(id);
        saveSettings();
        toast('已切换到「' + v.name + '」');
      }
      openSheet('voice', renderVoiceSheet());
      break;
    }
    case 'preview-neural': {
      const v = NEURAL_VOICES.find((x) => x.id === btn.dataset.id);
      if (!v) break;
      const wasPlaying = speaker.state === 'playing';
      speaker.pause();
      btn.textContent = '播放中…';
      speaker.previewNeural(`你好，我是${v.name}，这是耳读的声音。这样听起来舒服吗？`, v.id).then(() => {
        btn.textContent = '试听';
        if (wasPlaying) toast('试听结束，点播放继续');
      });
      break;
    }
    case 'pick-voice': {
      const uri = btn.dataset.uri;
      const v = speaker.voices.find((x) => x.voiceURI === uri);
      if (v) {
        speaker.setVoice(v);
        state.settings.voice = uri;
        saveSettings();
        toast('已切换到 ' + v.name);
      }
      openSheet('voice', renderVoiceSheet());
      break;
    }
    case 'timer': openSheet('timer', renderTimerSheet()); break;
    case 'about': openSheet('about', renderAboutSheet()); break;
    case 'check-update': checkUpdate(); break;
    case 'toc': openSheet('toc', renderTocSheet()); break;
    case 'goto-chapter': goToChapter(Number(btn.dataset.i)); break;
    case 'add-chapter':
      openSheet('chapter-title', renderChapterTitleSheet());
      setTimeout(() => {
        const inp = $('#chapterInput');
        if (inp) { inp.focus(); inp.select(); }
      }, 140);
      break;
    case 'add-chapter-save': addChapter($('#chapterInput') ? $('#chapterInput').value : ''); break;
    case 'clear-manual-chapters': clearManualChapters(); break;
    case 'set-timer': {
      const m = Number(btn.dataset.v);
      setSleepTimer(m);
      openSheet('player', renderPlayerSheet());
      break;
    }
    case 'restart': {
      closeSheet();
      speaker.play(0);
      break;
    }

    /* 文档菜单 */
    case 'rename': openSheet('rename', renderRenameSheet()); setTimeout(() => $('#renameInput')?.focus(), 120); break;
    case 'rename-save': {
      const v = ($('#renameInput')?.value || '').trim();
      if (v && state.cur) {
        state.cur.title = v;
        readerTitle.textContent = v;
        saveProgressNow();
        renderLibrary();
        updatePlayer();
      }
      closeSheet();
      break;
    }
    case 'restart-doc': closeSheet(); speaker.play(0); break;
    case 'export': {
      closeSheet();
      if (!state.cur) break;
      const blob = new Blob([state.text], { type: 'text/plain;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = (state.cur.title || 'document') + '.txt';
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      toast('已导出纯文本');
      break;
    }
    case 'delete-doc':
      openSheet('confirm', renderConfirmSheet('删除这份文档？', '文档和阅读进度会一起删除，无法恢复。', 'delete-doc-yes'));
      break;
    case 'delete-doc-yes': {
      const id = state.cur && state.cur.id;
      closeSheet();
      speaker.stop();
      state.cur = null;
      player.hidden = true;
      if (id) {
        db.deleteDoc(id);
        state.docs = state.docs.filter((d) => d.id !== id);
      }
      renderLibrary();
      switchView('library');
      toast('已删除');
      break;
    }

    /* 设置 */
    case 'set': {
      const k = btn.dataset.k;
      const v = btn.dataset.v;
      if (k === 'size') state.settings.size = Number(v);
      else if (k === 'rate') { state.settings.rate = Number(v); speaker.setRate(Number(v)); }
      else if (k === 'engine') {
        state.settings.engine = v === 'system' ? 'system' : 'neural';
        speaker.setEngine(state.settings.engine);
        toast(state.settings.engine === 'neural' ? '已切换到真人音色' : '已切换到系统语音');
      } else if (k === 'pitch') {
        state.settings.pitch = Number(v);
        speaker.setPitch(Number(v));
        saveSettings();
        openSheet('voice', renderVoiceSheet());
        toast('音调已调整为「' + pitchLabel(Number(v)) + '」');
        break;
      } else state.settings[k] = v;
      saveSettings();
      applySettings();
      openSheet('settings', renderSettingsSheet());
      break;
    }
    case 'preview-voice': previewVoice(btn.dataset.uri); break;
    case 'toggle-setting': {
      const k = btn.dataset.k;
      state.settings[k] = !state.settings[k];
      saveSettings();
      if (k === 'keepAwake' && !state.settings[k]) releaseWakeLock();
      openSheet('settings', renderSettingsSheet());
      break;
    }
    case 'clear-all':
      openSheet('confirm', renderConfirmSheet('清空所有文档？', '所有导入的文档和进度都会被删除，且无法恢复。', 'clear-all-yes', '清空'));
      break;
    case 'clear-all-yes':
      closeSheet();
      speaker.stop();
      state.cur = null;
      player.hidden = true;
      awaitClear();
      break;
    case 'paste-save': {
      const title = ($('#pasteTitle')?.value || '').trim();
      const body = ($('#pasteBody')?.value || '').trim();
      if (body.length < 10) { toast('内容太短了'); break; }
      closeSheet();
      importPlainText(title, body);
      break;
    }
  }
}

async function awaitClear() {
  await db.clearAll();
  state.docs = [];
  renderLibrary();
  switchView('library');
  toast('已清空');
}

function setSleepTimer(minutes) {
  clearTimeout(state.sleepTimer);
  state.sleepTimer = 0;
  if (!minutes) {
    state.sleepEnd = 0;
    toast('已关闭定时');
    return;
  }
  state.sleepEnd = Date.now() + minutes * 60000;
  state.sleepTimer = setTimeout(() => {
    state.sleepEnd = 0;
    speaker.pause();
    toast('定时到了，已暂停');
    if (state.sheet === 'player') openSheet('player', renderPlayerSheet());
  }, minutes * 60000);
  toast(`将在 ${minutes} 分钟后暂停`);
}

/* ============================================================
   事件绑定
   ============================================================ */
function bindEvents() {
  // 书架
  $('#btnImport').addEventListener('click', () => fileInput.click());
  $('#btnImportEmpty').addEventListener('click', () => fileInput.click());
  $('#btnPaste').addEventListener('click', () => openSheet('paste', renderPasteSheet()));
  $('#btnSample').addEventListener('click', () => importSample());
  $('#btnSettings').addEventListener('click', () => openSheet('settings', renderSettingsSheet()));

  libList.addEventListener('click', (e) => {
    const card = e.target.closest('.doc-card');
    if (!card) return;
    // 直接续播：必须在手势里同步进入播放
    openDoc(card.dataset.id, { autoplay: true });
  });

  // 文件选择
  fileInput.addEventListener('change', () => {
    const files = [...fileInput.files];
    fileInput.value = '';
    importFiles(files);
  });

  // 拖拽
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
    dragDepth++;
    dropHint.classList.add('on');
  });
  window.addEventListener('dragover', (e) => { e.preventDefault(); });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) dropHint.classList.remove('on');
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    dropHint.classList.remove('on');
    if (e.dataTransfer && e.dataTransfer.files.length) importFiles(e.dataTransfer.files);
  });

  // 阅读器
  $('#btnBack').addEventListener('click', () => {
    speaker.pause();
    saveProgressNow();
    switchView('library');
    player.hidden = true;
    renderLibrary();
  });
  $('#btnDocMenu').addEventListener('click', () => openSheet('doc', renderDocSheet()));
  const btnTocEl = $('#btnToc');
  if (btnTocEl) btnTocEl.addEventListener('click', () => openSheet('toc', renderTocSheet()));

  readerPage.addEventListener('click', (e) => {
    const el = e.target.closest('.para');
    if (!el) return;
    const bi = Number(el.dataset.block);
    const arr = state.byBlock[bi];
    if (!arr || !arr.length) return;

    // 点句子就从那句开始；点段落里任意一行，用光标位置算出是第几个字
    const span = e.target.closest('.sent');
    let idx;
    if (span) {
      idx = Number(span.dataset.si);
    } else {
      const off = charOffsetAtPoint(el, e.clientX, e.clientY);
      const block = state.blocks[bi];
      idx = indexForOffset((block ? block.start : 0) + off);
      if (!Number.isFinite(idx)) idx = arr[0];
      idx = Math.max(arr[0], Math.min(arr[arr.length - 1], idx));
    }
    speaker.seek(idx, true);
    if (speaker.state !== 'playing') speaker.play(idx);
    el.classList.add('is-seek');
    setTimeout(() => el.classList.remove('is-seek'), 420);
  });

  // 播放条
  btnPlay.addEventListener('click', () => speaker.toggle());
  $('#btnPrev').addEventListener('click', () => speaker.prev());
  $('#btnNext').addEventListener('click', () => speaker.next());
  $('#pMeta').addEventListener('click', () => openSheet('player', renderPlayerSheet()));

  // 面板
  sheetRoot.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) { closeSheet(); return; }
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    if (btn.dataset.act === 'toggle' && btn.dataset.k) {
      handleSheetAction('toggle-setting', btn);
      return;
    }
    handleSheetAction(btn.dataset.act, btn);
  });

  // 键盘（桌面调试用）
  window.addEventListener('keydown', (e) => {
    if (viewReader.hidden) return;
    if (e.target && /INPUT|TEXTAREA/.test(e.target.tagName)) return;
    if (e.code === 'Space') { e.preventDefault(); speaker.toggle(); }
    if (e.code === 'ArrowRight') speaker.next();
    if (e.code === 'ArrowLeft') speaker.prev();
    if (e.code === 'Escape') closeSheet();
  });

  // 后台 / 前台
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      saveProgressNow();
    } else {
      if (speaker.engine === 'neural') {
        // 真人音色走音频元素，回到前台时接着放；它不会自己变成系统语音
        if (speaker.state === 'playing') speaker.resumeAfterVisibility();
      } else if (typeof speechSynthesis !== 'undefined' && speaker.state === 'playing' && !speechSynthesis.speaking) {
        speaker.pause();
        toast('系统暂停了朗读，点播放键继续');
      }
      syncWakeLock();
    }
  });

  window.addEventListener('pagehide', saveProgressNow);

  // 百分比刷新（定时器）
  setInterval(() => {
    if (state.sheet === 'player' && state.sleepEnd) {
      const label = `${Math.max(0, Math.ceil((state.sleepEnd - Date.now()) / 60000))} 分钟后暂停 ›`;
      const row = sheetContent.querySelector('[data-act="timer"] .row-value');
      if (row) row.textContent = label;
    }
  }, 30000);
}

/* ============================================================
   杂项
   ============================================================ */
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const ok = location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname);
  if (!ok) return;

  navigator.serviceWorker.register('./sw.js').then((reg) => {
    swReg = reg;

    // 新版本装好后立刻接管并刷新页面。
    // iOS 上「添加到主屏」的网页常常在后台存活好几天，不主动刷新就会一直跑旧代码，
    // 于是用户看到的还是老毛病（比如声音被换掉）。
    const watch = (worker) => {
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state !== 'installed') return;
        if (!navigator.serviceWorker.controller) return; // 首次安装不刷新
        if (sessionStorage.getItem('erdu.reloaded')) return;
        sessionStorage.setItem('erdu.reloaded', '1');
        location.reload();
      });
    };
    watch(reg.installing);
    reg.addEventListener('updatefound', () => watch(reg.installing));

    // 每次回到前台都问一次有没有新版本
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      setTimeout(() => { sessionStorage.removeItem('erdu.reloaded'); }, 4000);
      reg.update().catch(() => {});
    });
    reg.update().catch(() => {});
  }).catch(() => {});
}

/** 设置里的「检查更新」：强制拉一次新版本，装好就刷新 */
async function checkUpdate() {
  if (!swReg) {
    toast('这个版本还没有离线缓存，直接刷新页面即可');
    return;
  }
  toast('正在检查更新…', 1500);
  try { await swReg.update(); } catch (_) { /* 离线也无妨 */ }
  const waiting = swReg.waiting || swReg.installing;
  if (waiting) {
    waiting.addEventListener('statechange', function onChange() {
      if (waiting.state === 'installed') location.reload();
    });
    setTimeout(() => location.reload(), 1200);
  } else {
    setTimeout(() => location.reload(), 600);
  }
}

function maybeShowInstallTip() {
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = window.navigator.standalone === true ||
    window.matchMedia('(display-mode: standalone)').matches;
  if (!isIOS || standalone) return;
  if (localStorage.getItem('erdu.installTip') === 'off') return;

  const bar = document.createElement('div');
  bar.className = 'lib-stats';
  bar.style.marginTop = '16px';
  bar.style.alignItems = 'flex-start';
  bar.innerHTML = `<span style="flex:1;line-height:1.7">想当 App 用？在 Safari 里点<b>分享</b> → <b>添加到主屏幕</b>，就能全屏打开、离线使用。</span>
    <button class="icon-btn" style="width:28px;height:28px;flex:none" data-x>${ICON.close}</button>`;
  bar.querySelector('[data-x]').addEventListener('click', (e) => {
    e.stopPropagation();
    localStorage.setItem('erdu.installTip', 'off');
    bar.remove();
  });
  viewLibrary.insertBefore(bar, viewLibrary.querySelector('.lib-actions'));
}

init();

/* 供调试与自动化测试读取内部状态（不提供任何修改入口） */
window.__erdu = {
  get state() { return state; },
  get speaker() { return speaker; },
  indexForOffset,
};
