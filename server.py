"""
Nidan demo server.

- Serves the PWA from ./public
- GET  /api/config  -> public runtime config (Supabase URL + anon key, Gemini status)
- POST /api/gemini  -> proxies a generateContent call to Gemini so the API key never reaches the browser

Standard library only. Run:  python server.py
"""

import json
import os
import re
import sys
import urllib.error
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT / "public"
GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta"
MAX_BODY = 25 * 1024 * 1024  # inline images/audio are base64 in the body
FALLBACK_MODEL = "gemini-3.5-flash"


def load_env(path: Path) -> None:
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


load_env(ROOT / ".env")

GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "")
SUPABASE_URL = os.environ.get("SUPABASE_URL", "")
SUPABASE_ANON_KEY = os.environ.get("SUPABASE_ANON_KEY", "")
PORT = int(os.environ.get("PORT", "8000"))


def gemini_request(method: str, path: str, body: dict | None = None, timeout: int = 120) -> dict:
    req = urllib.request.Request(
        f"{GEMINI_BASE}/{path}",
        data=json.dumps(body).encode() if body is not None else None,
        method=method,
        headers={"x-goog-api-key": GEMINI_API_KEY, "content-type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read())


def version_key(name: str) -> tuple:
    return tuple(int(n) for n in re.findall(r"\d+", name))


def pick_model() -> str:
    """Use GEMINI_MODEL if set, otherwise the newest stable 'gemini-X.Y-flash' this key can call."""
    configured = os.environ.get("GEMINI_MODEL", "").strip()
    if configured or not GEMINI_API_KEY:
        return configured or FALLBACK_MODEL
    try:
        data = gemini_request("GET", "models?pageSize=1000", timeout=20)
        names = [
            m["name"].split("/")[-1]
            for m in data.get("models", [])
            if "generateContent" in m.get("supportedGenerationMethods", [])
        ]
        flash = [n for n in names if re.fullmatch(r"gemini-\d+(\.\d+)?-flash", n)]
        if flash:
            return max(flash, key=version_key)
    except Exception as exc:  # network / auth problems surface later on the first real call
        print(f"[nidan] could not list Gemini models ({exc}); using {FALLBACK_MODEL}", file=sys.stderr)
    return FALLBACK_MODEL


GEMINI_MODEL = pick_model()


def build_payload(req: dict, with_schema: bool = True) -> dict:
    parts = list(req.get("parts") or [])
    gen_cfg: dict = {}
    if req.get("temperature") is not None:
        gen_cfg["temperature"] = req["temperature"]
    if req.get("schema"):
        gen_cfg["responseMimeType"] = "application/json"
        if with_schema:
            gen_cfg["responseSchema"] = req["schema"]
        else:
            # Model rejected the schema: describe it in the prompt instead.
            parts.append({"text": "Respond ONLY with JSON matching this schema:\n" + json.dumps(req["schema"])})
    payload: dict = {"contents": [{"role": "user", "parts": parts}]}
    if req.get("system"):
        payload["systemInstruction"] = {"parts": [{"text": req["system"]}]}
    if gen_cfg:
        payload["generationConfig"] = gen_cfg
    return payload


def extract_text(resp: dict) -> str:
    candidates = resp.get("candidates") or []
    if not candidates:
        reason = (resp.get("promptFeedback") or {}).get("blockReason", "no candidates")
        raise RuntimeError(f"Gemini returned no answer ({reason})")
    parts = (candidates[0].get("content") or {}).get("parts") or []
    return "".join(p.get("text", "") for p in parts if not p.get("thought"))


def parse_json(text: str):
    text = text.strip()
    fence = re.match(r"^```(?:json)?\s*(.*?)\s*```$", text, re.S)
    if fence:
        text = fence.group(1)
    return json.loads(text)


def call_gemini(req: dict) -> dict:
    path = f"models/{GEMINI_MODEL}:generateContent"
    try:
        resp = gemini_request("POST", path, build_payload(req))
    except urllib.error.HTTPError as err:
        detail = err.read().decode(errors="replace")
        if err.code == 400 and req.get("schema"):
            resp = gemini_request("POST", path, build_payload(req, with_schema=False))
        else:
            raise RuntimeError(f"Gemini HTTP {err.code}: {detail[:500]}") from None
    text = extract_text(resp)
    result = {"text": text, "model": GEMINI_MODEL}
    if req.get("schema"):
        try:
            result["json"] = parse_json(text)
        except json.JSONDecodeError:
            raise RuntimeError("Gemini returned malformed JSON") from None
    return result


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

    def send_json(self, status: int, data: dict) -> None:
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.split("?")[0] == "/api/config":
            return self.send_json(200, {
                "supabaseUrl": SUPABASE_URL,
                "supabaseAnonKey": SUPABASE_ANON_KEY,
                "geminiReady": bool(GEMINI_API_KEY),
                "geminiModel": GEMINI_MODEL,
            })
        return super().do_GET()

    def do_POST(self):
        if self.path != "/api/gemini":
            return self.send_json(404, {"error": "not found"})
        if not GEMINI_API_KEY:
            return self.send_json(503, {"error": "GEMINI_API_KEY is not set in .env"})
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BODY:
            return self.send_json(413, {"error": "request body missing or too large"})
        try:
            req = json.loads(self.rfile.read(length))
            return self.send_json(200, call_gemini(req))
        except Exception as exc:
            return self.send_json(502, {"error": str(exc)})

    def log_message(self, fmt, *args):
        if "/api/" in (args[0] if args else ""):
            super().log_message(fmt, *args)


if __name__ == "__main__":
    missing = [k for k, v in {"GEMINI_API_KEY": GEMINI_API_KEY, "SUPABASE_URL": SUPABASE_URL,
                              "SUPABASE_ANON_KEY": SUPABASE_ANON_KEY}.items() if not v]
    if missing:
        print(f"[nidan] warning: missing in .env: {', '.join(missing)}")
    print(f"[nidan] Gemini model: {GEMINI_MODEL}")
    print(f"[nidan] serving on http://localhost:{PORT}")
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
