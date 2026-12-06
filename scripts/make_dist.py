#!/usr/bin/env python3
"""把耳读打成一个干净的发布包：dist/

只复制部署真正需要的东西（外壳 + 图标 + 两个解析库），
排除 .deps（50MB 开发依赖）、tests（截图与测试）、docs（文档图片）、scripts。

用法：python scripts/make_dist.py
产物：dist/  ——整个文件夹拖到 https://app.netlify.com/drop 即可。
"""
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / 'dist'

INCLUDE_FILES = ['index.html', 'manifest.webmanifest', 'sw.js', 'netlify.toml']
INCLUDE_DIRS = ['css', 'js', 'vendor', 'icons', 'voices-test']


def main() -> int:
    for name in INCLUDE_FILES:
        if not (ROOT / name).is_file():
            print(f'缺少文件：{name}', file=sys.stderr)
            return 1

    if DIST.exists():
        shutil.rmtree(DIST)
    DIST.mkdir()

    for name in INCLUDE_FILES:
        shutil.copy2(ROOT / name, DIST / name)
    for name in INCLUDE_DIRS:
        src = ROOT / name
        if not src.is_dir():
            print(f'缺少目录：{name}', file=sys.stderr)
            return 1
        shutil.copytree(src, DIST / name, ignore=shutil.ignore_patterns('.*', '__pycache__'))

    files = sorted(p for p in DIST.rglob('*') if p.is_file())
    total = sum(p.stat().st_size for p in files)
    print(f'发布包已生成：{DIST}')
    print(f'共 {len(files)} 个文件，{total / 1024 / 1024:.1f} MB')
    print('\n顶层内容（把这些拖进 Netlify Drop）：')
    for p in sorted(DIST.iterdir()):
        kind = '目录' if p.is_dir() else '文件'
        print(f'  [{kind}] {p.name}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
