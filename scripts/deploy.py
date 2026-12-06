#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把 dist 目录部署到 Netlify（不需要 Node 工具链，只要有 Python 和访问令牌）。

用法：
    python scripts/deploy.py                 # 用默认站点名 fanciful-belekoy-5223c1
    python scripts/deploy.py --site 名字
    python scripts/deploy.py --token nfp_xxx  # 或者把令牌写进 .deps/netlify-token

令牌怎么来：Netlify 右上角头像 → User settings → Applications →
Personal access tokens → New access token，复制一次（离开页面就看不到了）。
"""
import argparse
import io
import json
import os
import sys
import time
import urllib.error
import urllib.request
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(ROOT, 'dist')
TOKEN_FILE = os.path.join(ROOT, '.deps', 'netlify-token')
API = 'https://api.netlify.com/api/v1'
DEFAULT_SITE = 'fanciful-belekoy-5223c1'


def read_token(arg):
    if arg:
        return arg.strip()
    if os.path.exists(TOKEN_FILE):
        with open(TOKEN_FILE, encoding='utf-8') as f:
            return f.read().strip()
    raise SystemExit('没有令牌：把令牌写进 %s，或用 --token 传入' % TOKEN_FILE)


def api(path, token, method='GET', body=None, content_type=None):
    req = urllib.request.Request(API + path, method=method, data=body)
    req.add_header('Authorization', 'Bearer ' + token)
    if content_type:
        req.add_header('Content-Type', content_type)
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            raw = r.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        detail = e.read().decode('utf-8', 'replace')[:400]
        raise SystemExit('Netlify 返回 %s：%s' % (e.code, detail))


def make_zip(path):
    buf = io.BytesIO()
    n = 0
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for base, _dirs, files in os.walk(path):
            for name in files:
                full = os.path.join(base, name)
                rel = os.path.relpath(full, path).replace('\\', '/')
                z.write(full, rel)
                n += 1
    return buf.getvalue(), n


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--site', default=DEFAULT_SITE, help='Netlify 站点名（*.netlify.app 前面那段）')
    ap.add_argument('--token', help='访问令牌，默认读 .deps/netlify-token')
    args = ap.parse_args()

    token = read_token(args.token)
    if not os.path.isdir(DIST):
        raise SystemExit('没有 dist 目录，先运行 python scripts/make_dist.py')

    sites = api('/sites?name=' + args.site, token)
    if not sites:
        raise SystemExit('找不到站点 %s（令牌权限或站点名不对）' % args.site)
    site = sites[0]
    payload, count = make_zip(DIST)
    print('打包 %d 个文件，%.1f MB → 上传到 %s（%s）' % (count, len(payload) / 1048576, site['name'], site['id']))

    deploy = api('/sites/%s/deploys' % site['id'], token, 'POST', payload, 'application/zip')
    deploy_id = deploy['id']
    print('部署已提交：%s' % deploy_id)

    for _ in range(60):
        time.sleep(3)
        cur = api('/deploys/%s' % deploy_id, token)
        state = cur.get('state')
        print('  状态：%s' % state)
        if state == 'ready':
            print('\n已上线：%s' % cur.get('ssl_url', site.get('ssl_url')))
            print('（浏览器里可能需要刷新两次，Service Worker 才会换成新版本）')
            return 0
        if state in ('error', 'rejected'):
            raise SystemExit('部署失败：%s %s' % (state, cur.get('error_message')))
    raise SystemExit('等待超时，去 Netlify 后台看一下部署状态')


if __name__ == '__main__':
    sys.exit(main())
