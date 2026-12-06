"""极简静态服务器，用于本地预览 / 手机上通过局域网试听。

用法：
    python serve.py            # 端口 8899，监听所有网卡
    python serve.py 8080       # 指定端口

启动后终端会打印可访问的地址，手机连同一个 Wi-Fi 输 http://电脑IP:8899
"""

import http.server
import os
import socket
import socketserver
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8899


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript; charset=utf-8",
        ".mjs": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".webmanifest": "application/manifest+json; charset=utf-8",
        ".svg": "image/svg+xml",
        ".wasm": "application/wasm",
        ".woff2": "font/woff2",
        ".bcmap": "application/octet-stream",
        ".ttf": "font/ttf",
        ".pfb": "application/octet-stream",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store, must-revalidate")
        self.send_header("Service-Worker-Allowed", "/")
        super().end_headers()

    def log_message(self, fmt, *args):
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))


def lan_ip() -> str:
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


if __name__ == "__main__":
    ip = lan_ip()
    print("=" * 52)
    print("  耳读 · 本地预览")
    print(f"  本机：   http://127.0.0.1:{PORT}/")
    print(f"  局域网： http://{ip}:{PORT}/   ← 手机用这个")
    print("=" * 52)
    print("提示：局域网 http 下不能装成 PWA（浏览器要求 https），")
    print("      但朗读、导入、进度保存都能正常用。Ctrl+C 停止。")
    with Server(("0.0.0.0", PORT), Handler) as httpd:
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\n已停止")
