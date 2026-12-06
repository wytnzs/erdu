/* 单元测试：分段 / 排版坐标 / 各格式解析（不依赖浏览器）
   运行： npm test  （或 node --test tests/unit.test.mjs） */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

import {
  segment, tidy, joinLines, isCJK, readableLength, estimateMinutes, formatDuration,
} from '../js/segment.js';
import { layoutBlocks, textToBlocks, markdownToBlocks, stripInline, polishPdfBlocks, isPageNumber, buildChapters, readZip, resolvePath, chaptersFromHeadings } from '../js/extract.js';

/* ---------------- 分段 ---------------- */

const cuts = (text, opt) => segment(text, opt).map((s) => s.text);

test('按句号切分，标点跟着上一句', () => {
  const out = cuts('早上八点二十，地铁车厢里有一半的人低着头，手指每隔几秒就滑一下。屏幕的光打在脸上，读进去的内容往往不到两页。');
  assert.equal(out.length, 2);
  assert.ok(out[0].endsWith('。'));
  assert.ok(out[1].endsWith('。'));
});

test('切出的每一句都能在原文里原样找到（坐标可信）', () => {
  const text = '他推开门，屋里没人。桌上留着一张纸：「饭在锅里，自己热。」他把纸折好放进兜里，转身又走了出去。';
  const list = segment(text);
  for (const s of list) {
    assert.equal(text.slice(s.start, s.end), s.text, `偏移不一致：${s.text}`);
  }
  assert.equal(list.map((s) => s.text).join(''), text);
});

test('过短的句子会被合并，不会切得太碎', () => {
  const out = cuts('走吧。天黑了。路不好走，我们明天再来。');
  for (const s of out) assert.ok(s.length >= 8, `出现过短的片段：${s}`);
});

test('过长的句子按逗号等软断点切成短句', () => {
  const long = '在很长很长的一段叙述里，作者反复描述同一件事，'.repeat(20) + '直到读者也感到了疲倦。';
  const out = segment(long, { max: 165 });
  assert.ok(out.length > 1, '长句没有被切开');
  for (const s of out) assert.ok(s.text.length <= 168, `片段过长：${s.text.length}`);
  // 切开的地方要落在标点上，不能把词拦腰截断
  for (let i = 0; i < out.length - 1; i++) {
    assert.ok(/[，,、；;：:\s—·]$/.test(out[i].text), `断点不在标点上：…${out[i].text.slice(-6)}`);
  }
});

test('英文缩写与小数点不会被当成句号', () => {
  const out = cuts('Dr. Smith arrived at 3.5 p.m. and said hello to Mrs. Brown, who was waiting outside the station.');
  assert.equal(out.length, 1, out.join(' | '));
});

test('引号、括号收尾跟着句子一起走', () => {
  const text = '他说：「明天见，我先下楼等你。」她点点头，把门轻轻带上，屋里一下子安静下来。';
  const out = cuts(text);
  assert.ok(out[0].endsWith('。」'), out[0]);
  assert.ok(out.length >= 2);
});

test('空文本与纯空白不应崩', () => {
  assert.deepEqual(cuts(''), []);
  assert.deepEqual(cuts('   \n\n  '), []);
});

test('tidy 合并多余空行与行首缩进', () => {
  assert.equal(tidy('第一段\n\n\n\n第二段'), '第一段\n\n第二段');
  assert.equal(tidy('　　缩进的内容'), '缩进的内容');
});

test('joinLines：中文直接相接，英文之间补空格', () => {
  assert.equal(joinLines('第一行', '第二行'), '第一行第二行');
  assert.equal(joinLines('hello', 'world'), 'hello world');
  assert.equal(joinLines('中文，', 'abc'), '中文，abc');
});

test('isCJK / readableLength / 时长估算', () => {
  assert.equal(isCJK('中'), true);
  assert.equal(isCJK('a'), false);
  // readableLength 只数“要读的字”，标点不计
  assert.equal(readableLength('早上好，世界！'), 5);
  assert.equal(estimateMinutes(2600, 1), 10);
  assert.equal(estimateMinutes(2600, 2), 5);
  assert.equal(formatDuration(9), '9 分钟');
  assert.equal(formatDuration(75), '1 小时 15 分');
});

/* ---------------- 排版坐标 ---------------- */

test('layoutBlocks 的 start/end 与拼接后的正文严格对应', () => {
  const blocks = [
    { type: 'h1', text: '标题' },
    { type: 'p', text: '第一段。' },
    { type: 'p', text: '第二段，稍微长一点。' },
  ];
  const laid = layoutBlocks(blocks);
  assert.equal(laid.text, '标题\n\n第一段。\n\n第二段，稍微长一点。');
  assert.equal(laid.charCount, laid.text.length);
  for (const b of laid.blocks) {
    assert.equal(laid.text.slice(b.start, b.end), b.text);
  }
});

test('layoutBlocks 丢掉空块，块间固定两个字符', () => {
  const laid = layoutBlocks([{ text: 'A' }, { text: '   ' }, { text: 'B' }]);
  assert.equal(laid.blocks.length, 2);
  assert.equal(laid.blocks[1].start, 3);
});

/* ---------------- 纯文本 ---------------- */

test('没有空行的中文小说：一行一段，章节行变标题', () => {
  const raw = ['第一章 春天', '他把行李放下，屋里有一股旧木头的味道。', '窗外的树刚开始发芽，风把影子吹得摇晃。', '第二章 夏天'].join('\n');
  const blocks = textToBlocks(raw);
  assert.equal(blocks[0].type, 'h2');
  assert.equal(blocks[0].text, '第一章 春天');
  assert.equal(blocks[2].type, 'p');
  assert.equal(blocks[blocks.length - 1].type, 'h2');
});

test('有空行分隔时按空行分段，段内换行合并', () => {
  const raw = '第一段第一行\n第一段第二行\n\n第二段内容，稍微长一些。\n\n第三段内容，也一样长。';
  const blocks = textToBlocks(raw);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0].text, '第一段第一行第一段第二行');
});

/* ---------------- Markdown ---------------- */

test('Markdown：标题/列表/引用/代码/表格/图片都有合理去标记结果', () => {
  const md = [
    '# 大标题',
    '',
    '正文里有 **加粗**、*斜体*、`代码` 和 [链接](https://example.com)。',
    '',
    '- 列表第一项',
    '- 列表第二项',
    '',
    '> 引用的一句话。',
    '',
    '```js',
    'const a = 1;',
    '```',
    '',
    '| 项目 | 金额 |',
    '| --- | --- |',
    '| 工资 | 3000 |',
    '',
    '![配图说明](a.png)',
    '',
    '## 二级标题',
  ].join('\n');
  const blocks = markdownToBlocks(md);
  const types = blocks.map((b) => b.type);
  assert.ok(types.includes('h1'));
  assert.ok(types.includes('h2'));
  assert.ok(types.includes('li'));
  assert.ok(types.includes('quote'));
  assert.ok(types.includes('code'));

  const all = blocks.map((b) => b.text).join('\n');
  assert.ok(!/[#*`>|]/.test(all.replace(/```/g, '')), '仍残留 markdown 标记：' + all);
  assert.ok(all.includes('加粗'));
  assert.ok(all.includes('链接'));
  assert.ok(all.includes('配图说明'));
  assert.ok(all.includes('工资，3000'));
});

test('stripInline 处理各种行内标记', () => {
  assert.equal(stripInline('**粗**与*斜*与~~删~~'), '粗与斜与删');
  assert.equal(stripInline('[文字](http://x) 和 ![图](y.png)'), '文字 和 图');
  assert.equal(stripInline('<b>标签</b>里面的'), '标签里面的');
});

test('Markdown 表格合并单元格时不会产生「？，」这种双标点', () => {
  const b = markdownToBlocks('| 问题 | 说明 |\n| --- | --- |\n| 伤情加重怎么办？ | 鉴定结论作出 1 年后可申请复查。 |');
  const t = b.map((x) => x.text).join('\n');
  assert.ok(!t.includes('？，'), '不应出现「？，」：' + t);
  assert.ok(t.includes('伤情加重怎么办？鉴定结论作出'), '应按原标点直接拼接：' + t);
});

test('页码与页眉页脚会被识别出来，正文不会被误伤', () => {
  for (const t of ['6', '- 6 -', '第 6 页', '6 / 12', 'Page 6 of 12', '石家庄市工伤认定申请指南·第6页', '某某文件 第 3 页']) {
    assert.equal(isPageNumber(t), true, '应当识别为页码：' + t);
  }
  for (const t of ['第 6 页的内容主要是材料清单。', '工伤保险条例（2010 年修订）', '2024 年 3 月 1 日起施行']) {
    assert.equal(isPageNumber(t), false, '不应识别为页码：' + t);
  }
});

test('PDF：跨页被切断的句子会接回去，新章节不接', () => {
  const blocks = [
    { type: 'p', text: '三、提交材料后，窗口会在五个工作日内完成初审，如需补正会电话通知你，请拨打 12333 或对应窗口电话确', pageEnd: true },
    { type: 'p', text: '认，以受理窗口最新要求为准。', pageStart: true, pageEnd: true },
    { type: 'p', text: '四、办理流程', pageStart: true },
  ];
  const out = polishPdfBlocks(blocks);
  assert.equal(out.length, 2, '应当合并成两段');
  assert.ok(out[0].text.endsWith('以受理窗口最新要求为准。'), '断句没有接回去：' + out[0].text);
  assert.equal(out[1].text, '四、办理流程');
});

test('PDF：以逗号结尾的段落也会接下一段', () => {
  const out = polishPdfBlocks([
    { type: 'p', text: '材料清单如下，' },
    { type: 'p', text: '身份证、劳动合同、诊断证明。' },
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].text, '材料清单如下，身份证、劳动合同、诊断证明。');
});

/* ---------------- EPUB ---------------- */

test('EPUB：zip 路径解析（相对路径、上跳、片段、%20）', () => {
  assert.equal(resolvePath('OEBPS/content.opf', 'text/ch1.xhtml'), 'OEBPS/text/ch1.xhtml');
  assert.equal(resolvePath('OEBPS/text/ch3.xhtml', '../nav.xhtml'), 'OEBPS/nav.xhtml');
  assert.equal(resolvePath('OEBPS/content.opf', 'ch1.xhtml#sec2'), 'OEBPS/ch1.xhtml');
  assert.equal(resolvePath('OEBPS/content.opf', 'a%20b.xhtml'), 'OEBPS/a b.xhtml');
});

test('EPUB：能读出 zip 里的文件（deflate 与 stored 都要能解）', async () => {
  const buf = await readFile(path.join(ROOT, 'tests', 'fixtures', 'sample.epub'));
  const files = await readZip(buf);
  assert.ok(files.has('mimetype'), 'mimetype 应该在（stored）');
  assert.equal(new TextDecoder().decode(files.get('mimetype')), 'application/epub+zip');
  const container = new TextDecoder().decode(files.get('META-INF/container.xml'));
  assert.ok(container.includes('OEBPS/content.opf'), '解压出来的 container.xml 不对');
  const opf = new TextDecoder().decode(files.get('OEBPS/content.opf'));
  assert.ok(opf.includes('耳读测试书'), 'deflate 解压出来的正文不对');
});

test('EPUB：章节序号映射成目录（标题缺失时给默认名）', () => {
  const laid = layoutBlocks([
    { type: 'h1', text: '第一章', chapter: 0 },
    { type: 'p', text: '正文一。', chapter: 0 },
    { type: 'h2', text: '第二章', chapter: 1 },
    { type: 'p', text: '正文二。', chapter: 1 },
  ]);
  const chapters = buildChapters(laid.blocks, ['第一章', '', '多余的']);
  assert.equal(chapters.length, 2);
  assert.equal(chapters[0].title, '第一章');
  assert.equal(chapters[1].title, '第 2 节', '没有导航名时该用默认章节名');
  assert.equal(chapters[1].blockIndex, 2);
  assert.equal(chapters[1].start, laid.blocks[2].start);
});

test('目录：PDF/Word 这类没有书签的文档，用大标题认出章节', () => {
  const laid = layoutBlocks([
    { type: 'h1', text: '第一章 从安静开始' },
    { type: 'p', text: '夜里十一点，车厢里只剩下轨道的呼吸声。' },
    { type: 'h2', text: '第二章 断句的手艺' },
    { type: 'p', text: '一句话太长，机器会喘不过气。' },
    { type: 'h2', text: '第三章 让它一直读下去' },
    { type: 'p', text: '屏幕亮着，声音就不会停。' },
  ]);
  const chapters = chaptersFromHeadings(laid.blocks);
  assert.equal(chapters.length, 3);
  assert.equal(chapters[0].title, '第一章 从安静开始');
  assert.equal(chapters[1].blockIndex, 2);
  assert.equal(chapters[2].start, laid.blocks[4].start);
});

test('目录：只有一个标题、或标题泛滥时，不硬凑目录', () => {
  const one = layoutBlocks([{ type: 'h1', text: '前言' }, { type: 'p', text: '正文。' }]);
  assert.deepEqual(chaptersFromHeadings(one.blocks), []);
  const noisy = layoutBlocks([
    { type: 'h2', text: '甲' }, { type: 'p', text: '一。' },
    { type: 'h2', text: '乙' }, { type: 'p', text: '二。' },
    { type: 'h2', text: '丙' }, { type: 'p', text: '三。' },
  ]);
  assert.deepEqual(chaptersFromHeadings(noisy.blocks), [], '单字标题当排版噪声处理');
});

test('目录：章名过长会被截断，不会撑破面板', () => {
  const long = 'CHAPTER III. A Caucus-Race and a Long Tale of Everyone';
  const laid = layoutBlocks([
    { type: 'h2', text: long }, { type: 'p', text: '正文一。' },
    { type: 'h2', text: '第二章 短标题' }, { type: 'p', text: '正文二。' },
  ]);
  const chapters = chaptersFromHeadings(laid.blocks);
  assert.ok(chapters[0].title.length <= 44, '截断后长度受控');
  assert.ok(chapters[0].title.endsWith('…'), '截断处有省略号');
});
