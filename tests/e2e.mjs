// 耳读 · 端到端测试（playwright-core + 本机 Chrome）
// 用法： node tests/e2e.mjs [baseUrl]   （需先启动 python serve.py 8899）
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

// 测试素材放 DSH 根目录的 samples\（不放进项目里）；项目内 samples\ 优先。
const SAMPLES =
  [path.join(ROOT, 'samples'), path.join(ROOT, '..', '..', 'samples')].find((d) => fs.existsSync(d)) ||
  path.join(ROOT, 'samples');

// playwright-core 是开发依赖，放在项目内 .deps 里（不进交付目录）：
// 优先项目内 node_modules，其次 .deps/node_modules，也可用 PW_PATH 环境变量指定。
const PW_CANDIDATES = [
  path.join(ROOT, 'node_modules', 'playwright-core'),
  path.join(ROOT, '.deps', 'node_modules', 'playwright-core'),
  process.env.PW_PATH,
].filter(Boolean);
let chromium;
for (const c of PW_CANDIDATES) {
  const entry = path.join(c, 'index.mjs');
  if (fs.existsSync(entry)) {
    ({ chromium } = await import(pathToFileURL(entry).href));
    break;
  }
}
if (!chromium) {
  console.error('找不到 playwright-core，请先：npm i playwright-core --prefix .deps');
  process.exit(2);
}

const BASE = process.argv[2] || 'http://127.0.0.1:8899/';
const CHROME = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
].find((p) => fs.existsSync(p));

let passed = 0;
const failures = [];
function check(cond, name, extra = '') {
  if (cond) { passed++; console.log('  ✓ ' + name); }
  else { failures.push(name + (extra ? ' — ' + extra : '')); console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')); }
}

// 用假的 SpeechSynthesisUtterance + speechSynthesis，让每句 220ms 说完，
// 从而可以确定性地驱动「逐句高亮 → 自动推进 → 进度落库」整条链路
const MOCK_SPEECH = `
  (() => {
    // 测试默认走系统语音，避免依赖线上函数
    try {
      const k = 'erdu.settings.v1';
      const cur = JSON.parse(localStorage.getItem(k) || '{}');
      if (!cur.engine) localStorage.setItem(k, JSON.stringify({ ...cur, engine: 'system' }));
    } catch (_) {}
    const voices = [
      { name: 'Tingting', lang: 'zh-CN', voiceURI: 'Tingting', localService: true, default: true },
      { name: 'Yunxi', lang: 'zh-CN', voiceURI: 'Yunxi', localService: true, default: false },
      { name: 'Samantha', lang: 'en-US', voiceURI: 'Samantha', localService: true, default: false },
    ];
    class FakeUtterance {
      constructor(text) {
        this.text = String(text);
        this.lang = 'zh-CN'; this.rate = 1; this.pitch = 1; this.volume = 1; this.voice = null;
        this.onstart = null; this.onend = null; this.onerror = null; this.onboundary = null;
        window.__spoken = window.__spoken || [];
        window.__spoken.push(this.text);
      }
    }
    let timer = null, cur = null;
    const synth = {
      speaking: false, pending: false, paused: false,
      getVoices: () => voices,
      addEventListener() {}, removeEventListener() {},
      speak(u) {
        cur = u; this.speaking = true;
        setTimeout(() => { if (cur === u && u.onstart) u.onstart(); }, 5);
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (cur !== u) return;
          this.speaking = false;
          if (u.onend) u.onend();
        }, Number(localStorage.getItem('__uttMs')) || 220);
      },
      cancel() { clearTimeout(timer); cur = null; this.speaking = false; },
      pause() {}, resume() {},
    };
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: FakeUtterance, configurable: true, writable: true });
    Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
  })();
`;

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--allow-file-access-from-files', '--autoplay-policy=no-user-gesture-required'],
});

const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  locale: 'zh-CN',
  colorScheme: 'light',
});
await ctx.addInitScript(MOCK_SPEECH);
const page = await ctx.newPage();

const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => {
  if (m.type() !== 'error') return;
  const t = m.text();
  if (/favicon|Failed to load resource|net::ERR/.test(t)) return;
  errors.push('console: ' + t);
});

const t = (sel, opts) => page.waitForSelector(sel, { state: 'visible', timeout: 8000, ...opts });
const sleep = (ms) => page.waitForTimeout(ms);
const goLibrary = async () => {
  if (await page.isVisible('#viewReader')) { await page.click('#btnBack'); await sleep(400); }
  await t('#libList, #libEmpty');
};

console.log('\n▸ 1. 首屏');
await page.goto(BASE, { waitUntil: 'domcontentloaded' });
await t('#viewLibrary');
check(await page.isVisible('#btnImportEmpty'), '空态显示导入按钮');
check((await page.textContent('#libList')).trim() === '', '初始文档列表为空');
await sleep(600); // 等首屏进入动画结束
await page.screenshot({ path: path.join(SHOTS, '01-empty.png') });

console.log('\n▸ 2. 导入示例文章');
await page.click('#btnSample');
await t('#viewReader');
await sleep(600);
const sentCount = await page.$$eval('#readerPage .para', (n) => n.length);
check(sentCount >= 5, '正文分段渲染', 'para=' + sentCount);
const bodyLen = (await page.textContent('#readerPage')).replace(/\s/g, '').length;
check(bodyLen > 600, '正文有实质内容', 'len=' + bodyLen);
check((await page.textContent('#readerTitle')).includes('为什么'), '标题正确');
await page.screenshot({ path: path.join(SHOTS, '02-reader.png') });

console.log('\n▸ 3. 播放与逐句高亮');
await page.click('#btnPlay');
await t('#readerPage .sent.is-speaking');
check(true, '出现朗读高亮');
await sleep(1400);
const playing = await page.$eval('#btnPlay', (el) => el.classList.contains('is-playing'));
check(playing, '播放按钮进入播放态');
const sub = await page.textContent('#pSub');
check(/第 \d+\/\d+ 句/.test(sub), '播放条显示句序号', sub);
const firstIdx = Number((sub.match(/第 (\d+)/) || [])[1]);
check(firstIdx > 1, '句序号在推进', sub);
const spanMatches = await page.evaluate(() => {
  const el = document.querySelector('#readerPage .sent.is-speaking');
  const s = window.__erdu.state.sentences[window.__erdu.speaker.index];
  return !!el && !!s && el.textContent === s.text;
});
check(spanMatches, '高亮范围与当前句子一致');
await page.screenshot({ path: path.join(SHOTS, '03-playing.png') });

console.log('\n▸ 4. 暂停 / 上一句 / 下一句');
await page.click('#btnPlay');
await sleep(250);
check(!(await page.$eval('#btnPlay', (el) => el.classList.contains('is-playing'))), '可以暂停');
const beforeNext = Number(((await page.textContent('#pSub')).match(/第 (\d+)/) || [])[1]);
await page.click('#btnNext');
await sleep(350);
const afterNext = Number(((await page.textContent('#pSub')).match(/第 (\d+)/) || [])[1]);
check(afterNext === beforeNext + 1, '下一句 +1', `${beforeNext} → ${afterNext}`);
await page.click('#btnPrev');
await sleep(350);
const afterPrev = Number(((await page.textContent('#pSub')).match(/第 (\d+)/) || [])[1]);
check(afterPrev === afterNext - 1, '上一句 -1', `${afterNext} → ${afterPrev}`);

console.log('\n▸ 5. 播放面板');
await page.click('#pTitle');
await t('#sheetContent');
const sheetText = await page.textContent('#sheetContent');
check(/语速/.test(sheetText), '面板含语速控制');
check(/声音/.test(sheetText) && /定时暂停/.test(sheetText), '面板含音色与定时');
await page.screenshot({ path: path.join(SHOTS, '04-player-sheet.png') });
await page.click('#sheetContent [data-act="close"]');
await sleep(400);

console.log('\n▸ 6. 进度持久化（刷新后接着听）');
await sleep(1400);
const saved = await page.evaluate(() => window.__erdu.state.cur.progress);
const expectIdx = await page.evaluate((off) => window.__erdu.indexForOffset(off), saved.offset);
// 放慢模拟语速，避免「点卡片即续播」在这一步把句子推走
await page.evaluate(() => localStorage.setItem('__uttMs', '4000'));
await page.reload({ waitUntil: 'domcontentloaded' });
await t('#libList .doc-card');
const cardText = await page.textContent('#libList .doc-card');
check(/已听 \d+%/.test(cardText), '首页卡片显示已听百分比', cardText.replace(/\s+/g, ' ').slice(0, 120));
await sleep(650); // 等卡片入场动画结束再截图，否则会拍到半透明的中间帧
await page.screenshot({ path: path.join(SHOTS, '05-library.png') });
await page.click('#libList .doc-card');
await t('#viewReader');
await sleep(600);
const resumed = Number(((await page.textContent('#pSub')).match(/第 (\d+)/) || [])[1]);
const autoPlaying = await page.$eval('#btnPlay', (el) => el.classList.contains('is-playing'));
check(resumed - 1 === expectIdx, '刷新后回到原来的句子',
  `saved.offset=${saved.offset} → 期望第 ${expectIdx + 1} 句，实际第 ${resumed} 句`);
check(autoPlaying, '点开文档即接着朗读');
await page.evaluate(() => localStorage.removeItem('__uttMs'));
check(await page.$('#readerPage .para.is-active') !== null, '当前段落有定位高亮');

// 导入完成后会自动打开阅读器；若停在首页则点卡片进入
async function openImported(kind) {
  const card = page.locator('#libList .doc-card').filter({ hasText: '工伤' }).filter({ hasText: kind }).first();
  await card.waitFor({ state: 'attached', timeout: 60000 });
  await page.waitForSelector('.importing', { state: 'detached', timeout: 60000 }).catch(() => {});
  await sleep(300);
  if (!(await page.isVisible('#viewReader'))) await card.click();
  await t('#viewReader');
}

console.log('\n▸ 7. 导入真实 PDF');
const pdfPath = path.join(SAMPLES, '石家庄市工伤认定申请指南.pdf');
if (fs.existsSync(pdfPath)) {
  await goLibrary();
  await page.setInputFiles('#fileInput', pdfPath);
  await openImported('PDF');
  check(true, 'PDF 导入成功');
  await sleep(700);
  const pdfText = await page.textContent('#readerPage');
  const pdfParas = await page.$$eval('#readerPage .para', (n) => n.length);
  check(/工伤/.test(pdfText), 'PDF 文字提取正确');
  check(pdfParas > 20, 'PDF 分段合理', 'para=' + pdfParas);
  check(/\d/.test(pdfText), 'PDF 未丢数字');
  await page.screenshot({ path: path.join(SHOTS, '06-reader-pdf.png') });
  await page.click('#btnBack');
  await sleep(400);
} else {
  console.log('  · 跳过：找不到 ' + pdfPath);
}

console.log('\n▸ 8. 导入真实 DOCX');
const docxPath = path.join(SAMPLES, '石家庄市工伤认定申请指南.docx');
if (fs.existsSync(docxPath)) {
  await goLibrary();
  await page.setInputFiles('#fileInput', docxPath);
  await openImported('DOCX');
  await sleep(500);
  const docxParas = await page.$$eval('#readerPage .para', (n) => n.length);
  check(docxParas > 10, 'DOCX 解析成功', 'para=' + docxParas);
  await page.click('#btnBack');
  await sleep(300);
}

console.log('\n▸ 8b. 导入 EPUB（章节与目录）');
const epubPath = path.join(ROOT, 'tests', 'fixtures', 'sample.epub');
if (fs.existsSync(epubPath)) {
  await goLibrary();
  await page.setInputFiles('#fileInput', epubPath);
  const epubCard = page.locator('#libList .doc-card').filter({ hasText: '耳读测试书' }).first();
  await epubCard.waitFor({ state: 'attached', timeout: 30000 });
  await page.waitForSelector('.importing', { state: 'detached', timeout: 30000 }).catch(() => {});
  await sleep(400);
  if (!(await page.isVisible('#viewReader'))) await epubCard.click();
  await t('#viewReader');
  await sleep(500);

  const epubInfo = await page.evaluate(() => {
    const d = window.__erdu.state.cur;
    return { format: d.format, title: d.title, author: d.author, chapters: d.chapters };
  });
  check(epubInfo.format === 'EPUB', 'EPUB 识别为 epub 格式', epubInfo.format);
  check(epubInfo.chapters.length === 3, '目录读到 3 章', 'chapters=' + epubInfo.chapters.length);
  check(epubInfo.chapters[0].title === '第一章 从安静开始', '章节标题来自导航', epubInfo.chapters[0].title);
  check(await page.isVisible('#btnToc'), '有章节时目录按钮出现');
  const epubBody = await page.textContent('#readerPage');
  check(/车厢/.test(epubBody) && /看门狗/.test(epubBody), 'EPUB 正文提取正确（含首尾章）');

  await page.click('#btnToc');
  await t('#sheetContent');
  await sleep(350);
  const tocRows = await page.$$eval('#sheetContent .toc-row', (n) => n.length);
  check(tocRows === 3, '目录面板列出 3 章', 'rows=' + tocRows);
  await page.screenshot({ path: path.join(SHOTS, '12-epub-toc.png') });

  await page.click('#sheetContent .toc-row[data-i="2"]');
  await sleep(600);
  // 跳过去之后播放会自己往前走几句，所以判断「当前属于第几章」而不是精确的块号
  const jumped = await page.evaluate(() => {
    const st = window.__erdu.state;
    const ch = st.cur.chapters;
    let ci = 0;
    ch.forEach((c, i) => { if (c.blockIndex <= st.activeBlock) ci = i; });
    return { block: st.activeBlock, chapter: ci, expect: ch.length - 1 };
  });
  check(jumped.chapter === jumped.expect, '点目录跳到第三章', JSON.stringify(jumped));
  await page.click('#btnPlay').catch(() => {});
  await sleep(200);
  await page.click('#btnBack');
  await sleep(400);
} else {
  console.log('  · 跳过：找不到 ' + epubPath);
}

console.log('\n▸ 8c. 男声默认 / 试听 / 点行起播 / 手动目录');
{
  // 重新打开 EPUB 那本书
  const card = page.locator('#libList .doc-card').filter({ hasText: '耳读测试书' }).first();
  if (await card.count()) {
    await card.click();
    await t('#viewReader');
    await sleep(600);
    // 先停下，免得朗读自动推进干扰位置判断
    await page.evaluate(() => window.__erdu.speaker.stop());
    await sleep(250);

    const voiceName = await page.evaluate(() => window.__erdu.speaker.voiceName);
    check(voiceName === 'Yunxi', '默认优先选中文男声', voiceName);

    const noSideScroll = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    check(noSideScroll, '正文不会横向溢出（滑动不跑偏）');

    // 点段落里靠后的位置，应该从那一行对应的句子开始，而不是段首
    await page.evaluate(() => { const el = document.querySelector('#readerScroll'); if (el) el.scrollTop = 0; });
    await sleep(400);
    const target = await page.evaluate(() => {
      const paras = [...document.querySelectorAll('#readerPage .para')];
      const el = paras.find((p) => {
        if (!p.dataset.block || p.textContent.trim().length <= 40) return false;
        const r = p.getBoundingClientRect();
        return r.top > 110 && r.bottom < window.innerHeight - 170; // 必须完整露在可视区里
      });
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { block: Number(el.dataset.block), x: Math.round(r.left + r.width * 0.6), y: Math.round(r.top + r.height * 0.75) };
    });
    if (target) {
      await page.mouse.click(target.x, target.y);
      await sleep(160);
      const res = await page.evaluate((blk) => {
        const st = window.__erdu.state;
        const sp = window.__erdu.speaker;
        const arr = st.byBlock[blk] || [];
        return { block: st.activeBlock, idx: sp.index, first: arr[0], last: arr[arr.length - 1], state: sp.state };
      }, target.block);
      check(res.block === target.block, '点哪一段就切到哪一段', JSON.stringify(res));
      check(res.idx >= res.first && res.idx <= res.last, '从该段落内部开始读（不是别处）', JSON.stringify(res));
      check(res.state === 'playing', '点一下就开始播放');
      await page.screenshot({ path: path.join(SHOTS, '13-click-to-play.png') });
      await page.evaluate(() => window.__erdu.speaker.stop());
      await sleep(200);
    }

    // 手动加一节目录
    await page.click('#btnToc');
    await t('#sheetContent');
    await sleep(300);
    const before = await page.evaluate(() => window.__erdu.state.chapters.length);
    const hereBlock = await page.evaluate(() => window.__erdu.state.activeBlock);
    await page.click('#sheetContent [data-act="add-chapter"]');
    await sleep(450);
    await page.fill('#chapterInput', '我加的一节');
    await page.click('#sheetContent [data-act="add-chapter-save"]');
    await sleep(500);
    const added = await page.evaluate(() => {
      const ch = window.__erdu.state.chapters;
      const m = ch.find((c) => c.manual);
      return { n: ch.length, manual: ch.filter((c) => c.manual).length, title: m && m.title, block: m && m.blockIndex, saved: (window.__erdu.state.cur.chapters || []).length };
    });
    check(added.n === before + 1, '可以在当前位置手动加一节', JSON.stringify(added));
    check(added.title === '我加的一节', '手动章节的标题保存正确', added.title);
    check(added.block === hereBlock, '手动章节挂在当前位置', `block=${added.block} here=${hereBlock}`);
    check(added.saved === added.n, '手动目录写进了文档（刷新后还在）');
    const rowCount = await page.$$eval('#sheetContent .toc-row', (n) => n.length);
    check(rowCount === added.n, '目录面板同步刷新', 'rows=' + rowCount);
    await page.screenshot({ path: path.join(SHOTS, '14-manual-toc.png') });

    // 点手动加的这一节，应该跳到它所在的块
    const manualIdx = await page.evaluate(() => window.__erdu.state.chapters.findIndex((c) => c.manual));
    await page.click(`#sheetContent .toc-row[data-i="${manualIdx}"]`);
    await sleep(120);
    await page.evaluate(() => window.__erdu.speaker.pause());
    await sleep(150);
    const jumpedTo = await page.evaluate(() => {
      const st = window.__erdu.state;
      const m = st.chapters.find((c) => c.manual);
      return { active: st.activeBlock, expect: m.blockIndex };
    });
    check(jumpedTo.active === jumpedTo.expect, '点手动加的节能跳过去', JSON.stringify(jumpedTo));
    await page.click('#btnPlay').catch(() => {});
    await sleep(200);

    // 音色面板：男女分组 + 试听（阅读器里从播放面板进）
    await page.click('#pMeta');
    await t('#sheetContent');
    await page.click('#sheetContent [data-act="voice"]');
    await sleep(450);
    const vrows = await page.$$eval('#sheetContent .voice-row', (n) => n.length);
    const labels = await page.$$eval('#sheetContent .ctrl-label', (n) => n.map((x) => x.textContent.trim()));
    check(vrows === 3, '声音面板列出全部声音', 'rows=' + vrows);
    check(labels.some((l) => /男声/.test(l)), '声音按男声分组', labels.join(' | '));
    await page.click('#sheetContent [data-act="preview-voice"]');
    await sleep(500);
    const spoken = await page.evaluate(() => (window.__spoken || []).slice(-1)[0] || '');
    check(/你好/.test(spoken), '点「试听」会读一句样音', spoken);
    await page.screenshot({ path: path.join(SHOTS, '15-voice.png') });
    await page.click('#sheetContent [data-act="close"]');
    await sleep(250);
    await page.click('#btnBack');
    await sleep(400);
  } else {
    console.log('  · 跳过：书架上没有 EPUB 测试书');
  }
}

console.log('\n▸ 8d. 真人音色：切换 / 试听 / 回落');
{
  // 服务端请求在线上单独验证过；这里只验证界面把「试听」接到了对的声音上
  await page.click('#btnSettings');
  await t('#sheetContent');
  await page.click('#sheetContent [data-act="set"][data-k="engine"][data-v="neural"]');
  await sleep(350);
  check(await page.evaluate(() => window.__erdu.speaker.engine) === 'neural', '设置里能切到真人音色');

  await page.click('#sheetContent [data-act="voice"]');
  await sleep(400);
  const nrows = await page.$$eval('#sheetContent .voice-row', (n) => n.length);
  check(nrows === 6, '真人音色列出 6 个声音', 'rows=' + nrows);

  await page.click('#sheetContent [data-act="pick-neural-voice"][data-id="zh-CN-YunyangNeural"]');
  await sleep(350);
  const picked = await page.evaluate(() => window.__erdu.state.settings.neuralVoice);
  check(picked === 'zh-CN-YunyangNeural', '能选「云扬」', picked);

  await page.evaluate(() => {
    const sp = window.__erdu.speaker;
    sp.__preview = [];
    sp.previewNeural = (text, voice) => { sp.__preview.push([text, voice]); return Promise.resolve(true); };
  });
  await page.click('#sheetContent [data-act="preview-neural"][data-id="zh-CN-YunyangNeural"]');
  await sleep(600);
  const calls = await page.evaluate(() => window.__erdu.speaker.__preview || []);
  check(calls.length === 1 && calls[0][1] === 'zh-CN-YunyangNeural', '试听会用选中的音色合成', JSON.stringify(calls));

  await page.click('#sheetContent [data-act="set-engine"][data-v="system"]');
  await sleep(350);
  check(await page.evaluate(() => window.__erdu.speaker.engine) === 'system', '能切回系统语音');
  await page.click('#sheetContent [data-act="close"]').catch(() => {});
  await sleep(250);
}

console.log('\n▸ 8e. 网络抖动不会偷偷换成「婷婷」');
{
  // 情形一：取声音失败两次、第三次成功 —— 要自己在后台接上，不惊动用户
  await page.evaluate(() => {
    const sp = window.__erdu.speaker;
    window.__erdu.state.settings.engine = 'neural';
    sp.setEngine('neural');
    // 1 秒静音的 wav，够真播放、也能正常 ended
    const rate = 8000, secs = 1, n = rate * secs;
    const buf = new ArrayBuffer(44 + n * 2);
    const dv = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt ');
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true);
    dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    w(36, 'data'); dv.setUint32(40, n * 2, true);
    let bin = '';
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    window.__silentWav = 'data:audio/wav;base64,' + btoa(bin);

    let calls = 0;
    sp._fetchNeural = async () => (++calls <= 2 ? null : window.__silentWav);
    sp._retryBackoff = [40, 40];
    sp.play(0);
  });
  await sleep(900);
  const recovered = await page.evaluate(() => ({
    engine: window.__erdu.speaker.engine,
    state: window.__erdu.speaker.state,
    index: window.__erdu.speaker.index,
    toast: [...document.querySelectorAll('.toast')].map((e) => e.textContent).pop() || '',
  }));
  check(recovered.engine === 'neural', '重试期间仍是真人音色', recovered.engine);
  check(recovered.state === 'playing', '取到声音后自己接着播，没有停下来', recovered.state);
  check(!/暂停/.test(recovered.toast), '恢复播放时不该弹「已暂停」', recovered.toast);

  // 情形二：一直连不上 —— 才暂停，并说清楚怎么办；引擎依然不是系统语音
  await page.evaluate(() => {
    const sp = window.__erdu.speaker;
    sp._fetchNeural = async () => null; // 一句也取不到
    sp._retryBackoff = [20, 20];
    sp.play(0);
  });
  await sleep(900);
  const st = await page.evaluate(() => ({
    engine: window.__erdu.speaker.engine,
    state: window.__erdu.speaker.state,
    toast: [...document.querySelectorAll('.toast')].map((e) => e.textContent).pop() || '',
  }));
  check(st.engine === 'neural', '失败后仍是真人音色，没有回落到系统语音', st.engine);
  check(st.state === 'paused', '真的连不上才暂停，而不是静音跳句', st.state);
  check(/暂停|继续/.test(st.toast), '提示用户怎么继续', st.toast);

  await page.evaluate(() => {
    const sp = window.__erdu.speaker;
    sp.stop();
    window.__erdu.state.settings.engine = 'system';
    sp.setEngine('system');
  });
  await sleep(250);
}

console.log('\n▸ 9. 设置：字号 / 字体 / 主题');
await page.click('#btnSettings');
await t('#sheetContent');
await page.click('#sheetContent [data-act="about"]');
await sleep(350);
const aboutText = (await page.textContent('#sheetContent')) || '';
check(/锁屏/.test(aboutText) && /OCR/.test(aboutText), '使用说明内容完整');
await page.screenshot({ path: path.join(SHOTS, '11-about.png') });
await page.click('#sheetContent [data-act="close"]');
await sleep(300);
await page.click('#btnSettings');
await t('#sheetContent');
await page.click('#sheetContent [data-act="set"][data-k="size"][data-v="21"]');
await sleep(200);
const fs21 = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--fs-body').trim());
check(fs21 === '21px', '字号设置生效', fs21);
await page.click('#sheetContent [data-act="set"][data-k="font"][data-v="sans"]');
await sleep(200);
check((await page.evaluate(() => document.body.dataset.font)) === 'sans', '字体切换生效');
await page.click('#sheetContent [data-act="set"][data-k="theme"][data-v="dark"]');
await sleep(300);
check((await page.evaluate(() => document.body.dataset.theme)) === 'dark', '深色模式生效');
const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
check(/rgb\((1[0-9]|2[0-9]),/.test(bg), '深色背景确实变暗', bg);
await page.screenshot({ path: path.join(SHOTS, '07-dark.png') });
await page.click('#sheetContent [data-act="close"]');
await sleep(300);
await page.click('#libList .doc-card');
await t('#viewReader');
await page.screenshot({ path: path.join(SHOTS, '08-dark-reader.png') });
await page.click('#btnBack');
await sleep(300);

console.log('\n▸ 10. 桌面宽度');
await page.setViewportSize({ width: 1280, height: 860 });
await sleep(700);
await page.screenshot({ path: path.join(SHOTS, '09-desktop-library.png') });
await page.click('#libList .doc-card');
await t('#viewReader');
await sleep(500);
await page.screenshot({ path: path.join(SHOTS, '10-desktop-reader.png') });
const maxW = await page.evaluate(() => getComputedStyle(document.querySelector('.page')).maxWidth);
check(parseInt(maxW, 10) <= 900, '宽屏下正文限宽', maxW);

console.log('\n▸ 11. 托管商徽章避让');
await page.setViewportSize({ width: 390, height: 844 });
await sleep(300);
await page.evaluate(() => {
  if (document.querySelector('#nl-badge-frame')) return;
  const f = document.createElement('iframe');
  f.id = 'nl-badge-frame';
  f.title = 'Powered by Netlify';
  f.style.cssText = 'position:fixed;right:0;bottom:0;width:197px;height:64px;border:0;z-index:2147483000';
  document.body.appendChild(f);
});
await sleep(500);
const badgeVar = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--host-badge-h').trim());
check(parseInt(badgeVar, 10) > 60, '检测到徽章后给底部留出空间', badgeVar);
const playPad = await page.evaluate(() => getComputedStyle(document.querySelector('#player')).paddingBottom);
check(parseInt(playPad, 10) > 60, '播放条底部让出徽章高度', playPad);
let playClickable = true;
try {
  await page.click('#btnPlay', { timeout: 3000 });
} catch (_) {
  playClickable = false;
}
check(playClickable, '播放键仍可点击（未被徽章挡住）');
await page.evaluate(() => document.querySelector('#nl-badge-frame')?.remove());
await sleep(400);
const badgeVar2 = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--host-badge-h').trim());
check(badgeVar2 === '0px', '徽章不存在时不额外留白', badgeVar2);

console.log('\n▸ 12. 控制台错误');
check(errors.length === 0, '无脚本错误', errors.slice(0, 4).join(' | '));

await browser.close();
console.log(`\n${failures.length ? '✗ 失败' : '✓ 全部通过'}：${passed} 通过，${failures.length} 失败`);
if (failures.length) { failures.forEach((f) => console.log('  - ' + f)); process.exit(1); }
