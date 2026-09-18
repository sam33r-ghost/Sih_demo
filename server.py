"""
Nidan local dev server: serves the PWA from ./public and hands /api/* to the same code that runs
on Vercel (api/index.py), so local behaviour and the deployed behaviour cannot drift apart.

Standard library only.  Run:  python server.py  [port]
"""

import os
import sys
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT / "public"
sys.path.insert(0, str(ROOT / "api"))

import index as api  # noqa: E402  (api/index.py — shared Gemini proxy, TTS and config routes)

PORT = int(sys.argv[1] if len(sys.argv) > 1 and sys.argv[1].isdigit() else os.environ.get("PORT", "8000"))


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".webmanifest": "application/manifest+json",
        ".svg": "image/svg+xml",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(PUBLIC), **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _send(self, status: int, ctype: str, body: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.split("?")[0].startswith("/api/"):
            return self._send(*api.api_get(self.path, self.headers))
        return super().do_GET()

    def do_POST(self):
        if not self.path.startswith("/api/"):
            return self._send(404, "application/json", b'{"error": "not found"}')
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > api.MAX_BODY:
            return self._send(413, "application/json",
                              b'{"error": "Upload too large. Record a shorter clip or use a smaller photo."}')
        return self._send(*api.api_post(self.path, self.rfile.read(length), self.headers))

    def log_message(self, fmt, *args):
        if "/api/" in str(args[0] if args else ""):
            super().log_message(fmt, *args)


if __name__ == "__main__":
    missing = [k for k, v in {"GEMINI_API_KEY": api.GEMINI_API_KEY, "SUPABASE_URL": api.SUPABASE_URL,
                              "SUPABASE_ANON_KEY": api.SUPABASE_ANON_KEY}.items() if not v]
    if not (ROOT / ".env").exists():
        print("[nidan] warning: no .env file found — copy .env.example to .env and fill it in")
    if api.SUPABASE_KEY_ERROR:
        print(f"[nidan] ERROR: {api.SUPABASE_KEY_ERROR}")
    elif missing:
        print(f"[nidan] warning: missing in .env: {', '.join(missing)}")
    if api.SITE_PASSWORD:
        print("[nidan] access code required (SITE_PASSWORD is set)")
    print(f"[nidan] serving on http://localhost:{PORT}")

    def announce_models():
        """Resolve the model list in the background so the port binds immediately."""
        if not api.GEMINI_API_KEY:
            return
        print(f"[nidan] Gemini models (in fallback order): {', '.join(api.chat_models())}")
        print(f"[nidan] Gemini TTS: {', '.join(api.tts_models()) or 'none available (browser voices will be used)'}")

    threading.Thread(target=announce_models, daemon=True).start()
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
