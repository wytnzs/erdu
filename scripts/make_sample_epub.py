#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
生成一个最小的测试用 EPUB：tests/fixtures/sample.epub

三章正文 + 一页没有文字的封面（用来验证「空章节会被跳过」），
带 EPUB3 的 nav 目录，用来测目录跳转。
"""
import os
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'tests', 'fixtures', 'sample.epub')

CHAPTERS = [
    ('ch1.xhtml', '第一章 从安静开始', [
        '夜里十一点，车厢里只剩下轨道的咔嗒声。她把耳机塞进耳朵，按下播放键，' +
        '文字开始变成声音，一行一行地从眼前流走。',
        '听书这件事最迷人的地方，是它允许你把眼睛交给别处。你可以看着窗外的黑，' +
        '也可以闭着眼，让句子自己找上门来。',
        '但听也有它的脾气：句子太长会喘不过气，段落太碎又接不上气。' +
        '所以真正要紧的不是声音好不好听，而是断句停得对不对。',
    ]),
    ('ch2.xhtml', '第二章 断句的手艺', [
        '把一段话切成句子，看起来是标点符号的活儿，实际上是呼吸的活儿。',
        '中文的一句话，通常在十五到六十字之间最舒服：短了像鼓点，长了像绕口令。' +
        '所以切分的时候，先找句号问号感叹号，再在逗号顿号处松开一口气。',
        '数字、年份、专业名词要整块保留。「二〇二六年十二月」不该被念成四个数字，' +
        '「一百二十三点五」也不该在中间被切开。',
    ]),
    ('ch3.xhtml', '第三章 让它一直读下去', [
        '最好的播放器，是你不需要想起它的那一个。',
        '它应该记得你听到哪里，第二天打开就接着读；应该在锁屏之后安静地停下，' +
        '而不是假装还在读；应该在你回来的时候，用一行小字告诉你刚才发生了什么。',
        '技术上的细节都藏在后面：句子的坐标、进度的防抖、语音的看门狗。' +
        '用户只需要一件事——按下播放，然后去听。',
    ]),
]


def chapter_html(title, paras):
    body = '\n'.join('    <p>%s</p>' % p for p in paras)
    return """<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN">
<head><title>%s</title><meta charset="utf-8"/></head>
<body>
  <h1>%s</h1>
%s
</body>
</html>
""" % (title, title, body)


def main():
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    if os.path.exists(OUT):
        os.remove(OUT)

    nav_items = '\n'.join(
        '      <li><a href="%s">%s</a></li>' % (name, title) for name, title, _ in CHAPTERS
    )
    nav = """<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>目录</title><meta charset="utf-8"/></head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>目录</h1>
    <ol>
%s
    </ol>
  </nav>
</body>
</html>
""" % nav_items

    manifest = '\n'.join(
        '    <item id="%s" href="%s" media-type="application/xhtml+xml"/>' % (name[:-6], name)
        for name, _, _ in CHAPTERS
    )
    spine = '\n'.join('    <itemref idref="%s"/>' % name[:-6] for name, _, _ in CHAPTERS)
    opf = """<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">erdu-test-sample</dc:identifier>
    <dc:title>耳读测试书</dc:title>
    <dc:creator>耳读</dc:creator>
    <dc:language>zh-CN</dc:language>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>
%s
  </manifest>
  <spine>
    <itemref idref="cover"/>
%s
  </spine>
</package>
""" % (manifest, spine)

    container = """<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
"""

    cover = """<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>封面</title><meta charset="utf-8"/></head>
<body><div class="cover"><img src="cover.svg" alt="封面"/></div></body>
</html>
"""

    with zipfile.ZipFile(OUT, 'w') as z:
        # mimetype 必须是第一个文件，且不压缩
        z.writestr('mimetype', 'application/epub+zip', compress_type=zipfile.ZIP_STORED)
        z.writestr('META-INF/container.xml', container, compress_type=zipfile.ZIP_DEFLATED)
        z.writestr('OEBPS/content.opf', opf, compress_type=zipfile.ZIP_DEFLATED)
        z.writestr('OEBPS/nav.xhtml', nav, compress_type=zipfile.ZIP_DEFLATED)
        z.writestr('OEBPS/cover.xhtml', cover, compress_type=zipfile.ZIP_DEFLATED)
        for name, title, paras in CHAPTERS:
            z.writestr('OEBPS/' + name, chapter_html(title, paras), compress_type=zipfile.ZIP_DEFLATED)

    print('已生成 %s（%.1f KB）' % (OUT, os.path.getsize(OUT) / 1024))


if __name__ == '__main__':
    main()
