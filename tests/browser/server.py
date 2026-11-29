"""Serve the real extension at its ST URL, with an isolated browser-test host."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
import mimetypes

ROOT = Path(__file__).resolve().parents[2]
FIXTURES = Path(__file__).resolve().parent
PREFIX = '/scripts/extensions/third-party/st-think-unpack/'


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        path = urlsplit(self.path).path
        if path == '/scripts/constants.js':
            data = b"export const SWIPE_STATE = { NONE: 'none', SWIPING: 'swiping', EDITING: 'editing' };"
            content_type = 'text/javascript'
        else:
            files = {
                '/': FIXTURES / 'index.html',
                '/script.js': FIXTURES / 'host.js',
                '/harness.js': FIXTURES / 'harness.js',
                '/smoke.js': FIXTURES / 'smoke.js',
                **{PREFIX + name: ROOT / name for name in ['index.js', 'core.js', 'style.css', 'manifest.json']},
            }
            file = files.get(path)
            if file is None:
                self.send_error(404)
                return
            data = file.read_bytes()
            content_type = mimetypes.guess_type(str(file))[0] or 'application/octet-stream'
        self.send_response(200)
        self.send_header('Content-Type', content_type + '; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(data)


if __name__ == '__main__':
    print('Think Unpack browser harness: http://127.0.0.1:8765/', flush=True)
    ThreadingHTTPServer(('127.0.0.1', 8765), Handler).serve_forever()
