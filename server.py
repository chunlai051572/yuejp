"""
Simple zero-dependency local HTTP server for YueJP PWA.
Run: python server.py [port]
"""

import http.server
import socket
import socketserver
import sys
from pathlib import Path

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
ROOT = Path(__file__).resolve().parent


class PWARequestHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "application/javascript; charset=utf-8",
        ".mjs": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".html": "text/html; charset=utf-8",
        ".webmanifest": "application/manifest+json; charset=utf-8",
        ".svg": "image/svg+xml",
        ".png": "image/png",
    }

    def end_headers(self):
        # Prevent stale caching while developing locally
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


def get_lan_ip():
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            return s.getsockname()[0]
    except Exception:
        return "127.0.0.1"


if __name__ == "__main__":
    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.TCPServer(("0.0.0.0", PORT), PWARequestHandler) as httpd:
        lan_ip = get_lan_ip()
        print("==================================================")
        print("  粵日通 YueJP 本地伺服器已啟動！")
        print(f"  電腦瀏覽器開啟： http://localhost:{PORT}")
        print(f"  同 Wi-Fi 瀏覽：  http://{lan_ip}:{PORT}")
        print("  提示：手機用咪高風／影相需 HTTPS，請參考 README 部署至免費靜態託管。")
        print("  按 Ctrl+C 停止伺服器")
        print("==================================================")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\n伺服器已停止。")
