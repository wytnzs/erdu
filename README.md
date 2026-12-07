# 耳读 · 把文档读给你听

一个纯静态的网页 App（PWA）：把 PDF、EPUB、Word、Markdown、TXT、HTML 丢进去，它就一句一句读给你听，正在读的那句话会被「马克笔」划出来。点正文里任意一行，就从那一行开始读；顶部「目录」能列章节，没有章节的书也能自己加。文档只存在你自己的浏览器里，不上传、不联网。

做它的原因：通勤路上举着手机看字，眼睛累、手也累，但耳朵是空的。

## 长什么样

| 空书架 | 朗读中 | 书架 |
| --- | --- | --- |
| ![](docs/screenshots/01-空书架.png) | ![](docs/screenshots/03-朗读中.png) | ![](docs/screenshots/05-书架.png) |

| 真实 PDF | 深色 | 使用说明 |
| --- | --- | --- |
| ![](docs/screenshots/06-PDF指南.png) | ![](docs/screenshots/08-深色阅读.png) | ![](docs/screenshots/11-使用说明.png) |

EPUB 的目录（章节跳转）、点行即播、自己加的节：

| EPUB 目录 | 点哪一行读哪一行 | 手动加节 |
| --- | --- | --- |
| ![](docs/screenshots/12-目录.png) | ![](docs/screenshots/13-点行即播.png) | ![](docs/screenshots/14-手动目录.png) |

声音可以选男声、女声，还能试听、调音调：

![](docs/screenshots/15-选择声音.png)

桌面宽度下是居中的单栏阅读，不会拉成一整屏的行：

![](docs/screenshots/10-桌面阅读.png)


---

## 一分钟跑起来

```bash
# 项目在 DSH 根目录的 projects\erdu 下
cd projects\erdu
python serve.py          # 打开 http://127.0.0.1:8899/
```

或者用任何静态服务器（`npx serve`、VS Code Live Server 都行）。**不要直接双击 index.html**：ES 模块和 PDF 组件在 `file://` 下会被浏览器拦掉。

### 装到 iPhone 主屏（推荐）

线上版已经跑着：**<https://fanciful-belekoy-5223c1.netlify.app>**

1. **手机上**：用 **Safari** 打开这个网址；
2. 「分享」→「添加到主屏幕」。

之后从桌面图标进入，就是没有地址栏的全屏样子，断网也能打开已缓存的界面。

> 想换自己的域名 / 自己的账号：先 `python scripts/make_dist.py` 生成 `dist\`，把 `dist` 文件夹拖到 <https://app.netlify.com/drop>，拿到新网址后照上面两步装到主屏。详见「部署」。

---

## 能做什么

- **导入**：PDF / EPUB / Word(.docx) / Markdown / TXT / HTML / 日志 / CSV，也可以直接粘贴文字。
- **朗读**：逐句朗读，当前句高亮，当前段落淡淡标出来。
- **点哪一行，从哪一行读**：正文里任意一行点一下，就从句子里被点的那个字开始读（不用先拖到段首）。
- **目录**：顶部「目录」按钮列出章节，点一下跳到那一章接着听。EPUB 用书里的导航；PDF 用它自带的书签；Markdown / HTML 用标题；都没有、或者想自己分章，点「＋ 在当前位置加一节」，加的节会存在文档里，下次打开还在。
- **声音**：默认是在线的**真人感音色**（微软 Edge 的同款神经音色：云希/云扬/云健/云夏，女声晓晓/晓伊），声音面板里分组、每个都能「试听」，随时能在「真人音色 / 系统语音」之间切换。系统语音那套也还在（按男声/女声/其他语言分组，可调音调），断网时自动回落。
- **控制**：播放/暂停、上一句/下一句、0.8×–1.5× 语速、定时暂停。
- **记得住**：每份文档的进度、语速、音色、字号、主题都存在本机，关掉再打开接着听；点书架上的卡片会直接续播。
- **看着舒服**：宋体正文、暖纸色背景、深色模式、字号 15–21px、自动滚动、屏幕常亮；正文不会横向滑动跑偏。

---

## 必须知道的限制（写在前面的实话）

- **真人音色要联网**。每一句在播放前交给 `/.netlify/functions/tts` 合成成 mp3（函数在 `netlify/functions/tts.js`，用一个 `msedge-tts` 依赖，走的是微软 Edge「大声朗读」的同一套音色）。**只有当前这一句的文字会发出去**，整份文档不上传、仍存在本机。断网或函数不可用时，连续失败 3 次会自动切回系统语音。
- **iOS 锁屏会停**。音色换成了 `<audio>` 播放的 mp3，但 iOS 对网页音频的后台限制仍在。所以：打开「朗读时保持屏幕常亮」（默认已开），把手机放兜里、插上耳机，能连续听很久；但**锁屏或切到别的 App 可能还是会停**，回来点一下播放键即可接着听（进度不会丢）。
- **要真正的锁屏后台播放**，只有原生 App 能做到（`UIBackgroundModes: audio` + 自己合成音频）。见 `docs/方案对比与升级路径.md`。
- **扫描版 PDF 读不了**。那是图片，没有文字层，需要先 OCR。带 DRM 的 EPUB（从书店买的）同样读不了——要能正常打开的、没有加密的 epub。
- **文档存在浏览器里**。清除网站数据 / 卸载主屏图标会一起删掉，重要文档请留好原件。每份文档可以用「导出为纯文本」备份。
- **免费托管会带一个角标**。Netlify 免费版会在页面右下角注入「Powered by Netlify」徽章，而且只有在付费计划里才能关掉。App 会自动检测到它、把播放条的内容抬到徽章上方（见 `js/app.js` 的 `watchHostBadge()`），所以按钮点得到，但底部会多出那条角标。想彻底没有：访客自己点徽章上的「Hide this badge」（存在本机浏览器里），或者换到不带角标的免费托管（Cloudflare Pages 之类）。

---

## 部署

**源码在 GitHub**：<https://github.com/wytnzs/erdu>。换电脑时直接 `git clone`，然后 `npm i playwright-core --prefix .deps` 就能跑测试（`.deps`、`dist` 都不进仓库）。

纯静态，没有构建步骤。先打一个干净的发布包（排掉 `.deps` 依赖、测试截图、文档图片）：

```bash
python scripts/make_dist.py      # 生成 dist\，约 4 MB、205 个文件
```

**已经在线上**：<https://fanciful-belekoy-5223c1.netlify.app>（Netlify，账号 wytnzs@gmail.com 名下）。

### 更新版本：两条命令

第一次要在 Netlify 后台建一个访问令牌（右上角头像 → User settings → Applications → Personal access tokens → New access token），把令牌写进 `.deps\netlify-token`（这一行就够，别提交到仓库）。之后每次更新：

```bash
python scripts/make_dist.py      # 重新打包 dist\
$env:NETLIFY_AUTH_TOKEN = (Get-Content .deps\netlify-token -Raw).Trim()
.deps\node_modules\.bin\netlify deploy --prod --dir=dist --functions=netlify/functions --site=c9e7240d-917d-47cd-b209-30781f3e0844
```

**为什么用 CLI 而不是 `deploy.py`**：真人音色要靠一个 Netlify 函数（`netlify/functions/tts.js`）。纯 zip 上传（`deploy.py` 走的那条 API）不会打包函数，只有 `netlify deploy` 会本地用 zip-it-and-ship-it 打包再上传。函数依赖装在 `netlify/functions/node_modules`（`npm i msedge-tts --prefix netlify/functions`），不进 `dist\`。

> 改了前端文件记得顺手把 `sw.js` 里的 `VERSION` 和 `js/app.js` 里的 `APP_VERSION` 一起加一位，老用户（装过主屏的）才会换到新版本。

如果某个用户始终像在用旧版本（典型症状：声音被自动换成系统语音、找不到新加的按钮），让他打开 **设置 › 使用说明**：那里写着当前版本号和正在用的声音，点「检查更新」会强制拉新版本并自动刷新页面。iOS 主屏网页会长期挂在内存里，不主动刷新就会一直跑旧代码，这是「退出重进就好了」的真正原因。

### 从零部署一次（换账号 / 换平台时）

在电脑上打开 <https://app.netlify.com/drop>，把 `dist` 这个**文件夹本身**拖进虚线框，几秒后会得到一个 https 地址。用邮箱登录一下，站点就归你的账号，之后才能用 `deploy.py` 更新它。手机上的事就是「一分钟跑起来」里的第 2、3 步。

其他任何静态托管（Vercel、GitHub Pages、自己的服务器）都能用，把 `dist\` 里的东西原样放上去即可：必须是 **HTTPS**（Service Worker 和「添加到主屏幕」才生效，`localhost` 例外），子路径部署也没问题（资源都是相对路径）。

---

## 目录结构

```
projects/erdu/               ← 项目根（交付物全在这里）
├─ index.html              外壳：书架 / 阅读器 / 播放条 / 各类面板
├─ manifest.webmanifest    PWA 清单
├─ sw.js                   离线缓存
├─ css/app.css             设计系统（暖纸色、深色、排版、动效）
├─ js/
│  ├─ segment.js           分句（纯函数，可单测）
│  ├─ extract.js           PDF / EPUB / DOCX / MD / TXT / HTML → 段落（+ EPUB 章节）
│  ├─ db.js                IndexedDB（文档与进度）
│  ├─ tts.js               朗读引擎（逐句、看门狗、系统语音 / 真人音色两种模式）
│  ├─ sample.js            示例文章
│  └─ app.js               状态、渲染、交互
├─ netlify/functions/tts.js  真人音色的服务端代理（msedge-tts → mp3，带进程内缓存）
├─ voices-test/            四个音色的试听页（不影响 App，纯静态）
├─ vendor/                 pdf.js / mammoth（本地自带，不依赖 CDN）
├─ icons/                  各尺寸图标（含 maskable）
├─ scripts/make_icons.py   用 Pillow 重新生成图标
├─ scripts/make_sample_epub.py  生成测试用的 EPUB（tests/fixtures/sample.epub）
├─ scripts/make_dist.py    生成 dist\（排掉依赖和测试的发布包）
├─ scripts/deploy.py       用 Netlify API 上传 dist\ 并等它上线（不含函数）
├─ dist/                   发布包：netlify deploy --dir=dist 上传
├─ tests/                  单元测试 + 端到端测试 + 截图 + 测试用 epub / mp3
├─ .deps/                  开发依赖（playwright-core、netlify-cli），不部署
└─ serve.py                本地静态服务器（正确的 MIME 与 no-store）
```

设计上的几个取舍：

- **没有框架、没有构建**。四个 JS 文件、一个 CSS，改完刷新就见效，谁都能接手。
- **分句和提取是纯函数**，所以能脱离浏览器单测（`tests/unit.test.mjs`）。
- **只给当前段落插 `<span>`**。整本书都包句子标签会让长文档排版卡顿；高亮跟着播放走，离开段落就还原。
- **PDF 按坐标聚类成行**，再按行距/行尾/字号判断段落，并去掉重复页眉页脚；被版面切断的句子会接回去，列表符号会变成真正的列表项。
- **点行起播靠浏览器自己的命中测试**：`caretRangeFromPoint` 拿到点在段落里的字符偏移，再换成句子下标，不用给整页加监听或包标签。
- **目录不是猜出来的**：EPUB 读书里的导航、PDF 读自带书签、Markdown/HTML 读标题；都不行就让用户自己加，手加的节跟文档一起存。

---

## 测试

```bash
npm test                 # 单元测试（分句 / 坐标 / 各格式解析 / 页码清洗 / epub 解包 / 章节识别），26 项
python serve.py 8899 &   # 端到端测试需要一个本地服务
npm run test:e2e         # 真实 Chrome 跑完整流程，61 项检查，并输出截图到 tests/shots/
```

端到端测试会用一个假的 `speechSynthesis`（每句 220ms）驱动整条链路，因此可以在几十秒内验证：导入 → 逐句高亮推进 → 暂停/上一句/下一句 → 刷新后回到原句 → 真实 PDF/DOCX 解析 → 导入 EPUB 并跳目录 → 默认选男声、试听、点行起播、手动加节 → 真人音色切组/选声/试听挂钩 → 设置与深色 → 桌面宽度 → 正文不横向溢出 → 托管商角标避让（模拟一个右下角 iframe，确认播放键仍可点击）→ 无控制台报错。真人音色的网络请求在线上单独验证（见 `docs/`），不在本机跑，免得依赖外部服务。

它依赖 `playwright-core`（不下载浏览器，直接用本机 Chrome），装在项目内的 `.deps` 里，不进交付目录：

```bash
npm i playwright-core --prefix .deps
```

真实 PDF/DOCX 样例放在 DSH 根目录的 `samples\`；找不到就自动跳过那两项检查。

---

## 隐私

没有后端、没有统计、没有第三方请求。文档内容只在导入时于本机解析，存进 IndexedDB。唯一的网络请求是首次加载自己的静态文件。
