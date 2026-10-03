"""
Nidan API — one handler for every /api route, used in two places:

- Vercel:  deployed as a serverless function (this file's `handler` class), with /api/* rewritten here.
- Local:   imported by ../server.py, which adds static file serving for public/.

Routes (names are deliberately vendor-neutral: the browser never learns which AI provider is used)
  GET  /api/config  -> public runtime config (database URL + publishable key, AI readiness)
  POST /api/ai      -> proxies the model call so the API key never reaches the browser
  POST /api/tts     -> text-to-speech for the audio guide, returned as WAV

Standard library only — no requirements to install.
"""

import array
import base64
import io
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
import wave
from collections import deque
from http.server import BaseHTTPRequestHandler
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta"
# Vercel caps a serverless request body at 4.5 MB; stay under it. Voice is capped to 60 s client-side.
MAX_BODY = int(os.environ.get("MAX_BODY_BYTES", 4_400_000))
FALLBACK_MODELS = ["gemini-3.6-flash", "gemini-3.5-flash", "gemini-3.5-flash-lite"]
FALLBACK_TTS = ["gemini-3.1-flash-tts-preview", "gemini-2.5-flash-preview-tts"]
RETRYABLE = {429, 500, 503, 504}  # overloaded / rate limited: back off, then try the next model


def load_env(path: Path) -> None:
    """Read .env for local runs. On Vercel the dashboard supplies the environment."""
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
GEMINI_THINKING = os.environ.get("GEMINI_THINKING", "low").strip()  # low | high | "" (model default)
TTS_VOICE = os.environ.get("GEMINI_TTS_VOICE", "Kore").strip() or "Kore"
SITE_PASSWORD = os.environ.get("SITE_PASSWORD", "").strip()  # set on public deploys; blank = open
RATE_LIMIT = int(os.environ.get("RATE_LIMIT_PER_MIN", "20"))  # AI calls per client per minute


def supabase_key_problem(key: str) -> str:
    """The publishable key is sent to browsers, so never let a secret/service_role key through."""
    if key.startswith("sb_secret_"):
        return "The database key in .env is a secret key. Use the publishable key instead."
    if key.count(".") == 2:  # legacy JWT keys
        try:
            payload = key.split(".")[1]
            claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
            if claims.get("role") == "service_role":
                return "The database key in .env is the service-role key. Use the publishable key instead."
        except ValueError:
            pass
    return ""


SUPABASE_KEY_ERROR = supabase_key_problem(SUPABASE_ANON_KEY)
if SUPABASE_KEY_ERROR:
    SUPABASE_ANON_KEY = ""


# ---------------------------------------------------------------------------------- Gemini calls
def gemini_request(method: str, path: str, body: dict | None = None, timeout: int = 60) -> dict:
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


_names_cache = None
_chat_models = None
_tts_models = None
_current_model = ""


def model_names():
    """Models this key can call. One network round trip, cached for the life of the process."""
    global _names_cache
    if _names_cache is None:
        _names_cache = []
        if GEMINI_API_KEY:
            try:
                data = gemini_request("GET", "models?pageSize=1000", timeout=15)
                _names_cache = [
                    m["name"].split("/")[-1]
                    for m in data.get("models", [])
                    if "generateContent" in m.get("supportedGenerationMethods", [])
                ]
            except Exception as exc:  # auth/network problems surface on the first real call
                print(f"[nidan] could not list Gemini models ({exc})", file=sys.stderr)
    return _names_cache


def chat_models():
    """
    Ordered chat models. Pinning GEMINI_MODEL skips the lookup entirely, which matters on serverless:
    otherwise every cold start spends a round trip before answering.
    """
    global _chat_models, _current_model
    if _chat_models is None:
        configured = os.environ.get("GEMINI_MODEL", "").strip()
        if configured:
            _chat_models = [configured] + [m for m in FALLBACK_MODELS if m != configured]
        else:
            names = model_names()
            flash = sorted((n for n in names if re.fullmatch(r"gemini-\d+(\.\d+)?-flash", n)), key=version_key, reverse=True)
            lite = sorted((n for n in names if re.fullmatch(r"gemini-\d+(\.\d+)?-flash-lite", n)), key=version_key, reverse=True)
            _chat_models = (flash + lite or FALLBACK_MODELS)[:5]
        _current_model = _chat_models[0]
    return _chat_models


def fast_models():
    """Translation-type jobs (req.fast): Flash-Lite first — same quality, several times faster."""
    lite = [m for m in chat_models() if m.endswith("-flash-lite")]
    return lite[:2] or [m for m in FALLBACK_MODELS if m.endswith("-flash-lite")][:1]


def tts_models():
    """Text-to-speech models; only looked up when the audio guide is actually used."""
    global _tts_models
    if _tts_models is None:
        pinned = os.environ.get("GEMINI_TTS_MODEL", "").strip()
        if pinned:
            _tts_models = [pinned] + [m for m in FALLBACK_TTS if m != pinned]
        else:
            tts = sorted((n for n in model_names() if n.startswith("gemini-") and "tts" in n),
                         key=lambda n: ("flash" in n, version_key(n)), reverse=True)
            _tts_models = (tts or FALLBACK_TTS)[:3]
    return _tts_models


def build_payload(req: dict, with_schema: bool = True, thinking: str = "") -> dict:
    parts = list(req.get("parts") or [])
    gen_cfg: dict = {}
    if thinking:
        # Gemini 3 thinks at length by default (~50 s per intake call); "low" answers in a few seconds.
        gen_cfg["thinkingConfig"] = {"thinkingLevel": thinking}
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
        print(f"[nidan] no candidates: {reason}", file=sys.stderr)
        raise RuntimeError("The AI service returned no answer. Please try again.")
    parts = (candidates[0].get("content") or {}).get("parts") or []
    return "".join(p.get("text", "") for p in parts if not p.get("thought"))


_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def clean(value):
    """Strip NUL / control characters the model occasionally emits: Postgres rejects \\u0000 in jsonb and the save fails."""
    if isinstance(value, str):
        return _CONTROL.sub("", value)
    if isinstance(value, list):
        return [clean(v) for v in value]
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items()}
    return value


def parse_json(text: str):
    text = text.strip()
    fence = re.match(r"^```(?:json)?\s*(.*?)\s*```$", text, re.S)
    if fence:
        text = fence.group(1)
    return clean(json.loads(text))


def generate(model: str, req: dict, timeout: int) -> dict:
    """One model, degrading gracefully: drop thinkingConfig, then responseSchema, if it rejects them."""
    path = f"models/{model}:generateContent"
    thinking = GEMINI_THINKING if re.match(r"gemini-([3-9]|\d{2,})", model) else ""
    with_schema = True
    for _ in range(3):
        try:
            return gemini_request("POST", path, build_payload(req, with_schema, thinking), timeout=timeout)
        except urllib.error.HTTPError as err:
            if err.code != 400:
                raise
            body = err.read().decode(errors="replace")
            if thinking and "thinking" in body.lower():
                thinking = ""
            elif with_schema and req.get("schema"):
                with_schema = False
            else:
                raise urllib.error.HTTPError(err.url, 400, body, err.headers, None) from None
    raise RuntimeError(f"{model} rejected the request")


def call_gemini(req: dict, budget: float | None = None) -> dict:
    """
    Try models in order until one answers. `budget` (seconds) keeps the whole call inside the
    platform's function timeout — on Vercel a request killed at 60 s returns nothing useful.
    """
    global _current_model
    chat = chat_models()
    started = time.monotonic()
    # Always bounded: a stalled model must not eat the whole request. Serverless passes a smaller budget.
    budget = budget or float(os.environ.get("GEMINI_BUDGET_SECONDS", "50"))
    fast = bool(req.get("fast")) and bool(fast_models())
    order = (fast_models() + [m for m in chat if m not in fast_models()]) if fast else ([_current_model] + [m for m in chat if m != _current_model])
    last_error = "no Gemini model available"
    resp = None
    for model in order:
        for attempt in range(2):
            left = budget - (time.monotonic() - started)
            if left < 6:
                print(f"[nidan] AI timeout: {last_error}", file=sys.stderr)
                raise RuntimeError("The AI service took too long to answer. Please try again.")
            try:
                # Cap each attempt so an overloaded model fails over to the next one quickly.
                resp = generate(model, req, timeout=int(max(6, min(30, left - 2))))
                break
            except urllib.error.HTTPError as err:
                detail = err.read().decode(errors="replace") or str(err.msg)
                try:
                    detail = json.loads(detail)["error"]["message"]
                except (ValueError, KeyError, TypeError):
                    detail = detail[:300]
                last_error = f"{model}: HTTP {err.code} — {detail}"
                if err.code in RETRYABLE and attempt == 0 and budget - (time.monotonic() - started) > 20:
                    time.sleep(1.0)
                    continue
                if err.code in RETRYABLE or err.code == 404:
                    break  # try the next model
                print(f"[nidan] AI error: {last_error}", file=sys.stderr)
                raise RuntimeError("The AI service could not process this request.") from None
            except (urllib.error.URLError, TimeoutError) as err:
                last_error = f"{model}: {err}"
                break
        if resp is not None:
            if not fast and model != _current_model:
                print(f"[nidan] switched Gemini model {_current_model} -> {model}")
                _current_model = model
            break
    if resp is None:
        print(f"[nidan] AI unavailable: {last_error}", file=sys.stderr)
        raise RuntimeError("The AI service is busy right now. Please try again in a minute.")
    text = clean(extract_text(resp))
    result = {"text": text}
    if req.get("schema"):
        try:
            result["json"] = parse_json(text)
        except json.JSONDecodeError:
            print(f"[nidan] malformed JSON from {model}", file=sys.stderr)
            raise RuntimeError("The AI service returned an unreadable answer. Please try again.") from None
    return result


# ------------------------------------------------------------------------------------ Gemini TTS
_TTS_CACHE: dict[str, bytes] = {}  # kiosk prompts repeat constantly (per warm instance)


def clean_pcm(pcm: bytes, rate: int) -> bytes:
    """
    The voice model sometimes adds a short burst after the last word (heard as a scratch) and a blip before
    the first. Both are DC-offset noise: samples stuck on one side of zero, unlike speech. Drop such a burst
    at either end, trim the silence around the speech, fade in/out and end on a short silence so playback
    never stops on a click.
    """
    samples = array.array("h", pcm[: len(pcm) - len(pcm) % 2])
    if len(samples) < rate // 10:
        return samples.tobytes()
    frame = rate // 50  # 20 ms
    rms = [(sum(s * s for s in samples[i:i + frame]) / frame) ** 0.5 for i in range(0, len(samples) - frame + 1, frame)]
    loud = max(rms) or 1
    active = [r > loud * 0.03 for r in rms]
    runs, start = [], None  # runs of active frames: [first, last]
    for i, a in enumerate(active + [False]):
        if a and start is None:
            start = i
        elif not a and start is not None:
            runs.append([start, i - 1])
            start = None

    def is_burst(run):
        seg = samples[run[0] * frame:(run[1] + 1) * frame]
        mean_abs = sum(abs(s) for s in seg) / len(seg) or 1
        return (run[1] - run[0] + 1) * 20 <= 400 and abs(sum(seg) / len(seg)) / mean_abs > 0.5

    while len(runs) > 1 and is_burst(runs[-1]):
        runs.pop()
    while len(runs) > 1 and is_burst(runs[0]):
        runs.pop(0)
    if not runs:
        return samples.tobytes()
    pad = rate // 20  # keep 50 ms around the speech
    out = samples[max(0, runs[0][0] * frame - pad):min(len(samples), (runs[-1][1] + 1) * frame + pad)]
    fade_in, fade_out = min(len(out), rate // 100), min(len(out), rate * 3 // 100)
    for i in range(fade_in):
        out[i] = int(out[i] * i / fade_in)
    for i in range(fade_out):
        out[len(out) - 1 - i] = int(out[len(out) - 1 - i] * i / fade_out)
    out.extend([0] * (rate * 12 // 100))  # 120 ms of silence at the end
    return out.tobytes()


def pcm_to_wav(pcm: bytes, rate: int) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(clean_pcm(pcm, rate))
    return buf.getvalue()


def synthesize(text: str) -> bytes:
    """Gemini TTS -> WAV bytes. Falls through TTS models on quota / overload errors."""
    text = text.strip()[:1200]
    if text in _TTS_CACHE:
        return _TTS_CACHE[text]
    models = tts_models()
    if not models:
        raise RuntimeError("Voice is not available right now")
    body = {
        # Only the words to speak: a style instruction in front of them ("Read this slowly...") was sometimes
        # spoken aloud as part of every prompt.
        "contents": [{"parts": [{"text": text}]}],
        "generationConfig": {
            "responseModalities": ["AUDIO"],
            "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": TTS_VOICE}}},
        },
    }
    last_error = ""
    for model in models:
        try:
            resp = gemini_request("POST", f"models/{model}:generateContent", body, timeout=45)
            data = resp["candidates"][0]["content"]["parts"][0]["inlineData"]
            rate = int((re.search(r"rate=(\d+)", data.get("mimeType", "")) or [0, 24000])[1])
            wav = pcm_to_wav(base64.b64decode(data["data"]), rate)
            if len(_TTS_CACHE) > 300:
                _TTS_CACHE.pop(next(iter(_TTS_CACHE)))
            _TTS_CACHE[text] = wav
            return wav
        except urllib.error.HTTPError as err:
            last_error = f"{model}: HTTP {err.code}"
            if err.code not in RETRYABLE and err.code != 404:
                break
        except (KeyError, IndexError, urllib.error.URLError, TimeoutError) as err:
            last_error = f"{model}: {err}"
    print(f"[nidan] TTS unavailable: {last_error}", file=sys.stderr)
    raise RuntimeError("Voice is not available right now")


# -------------------------------------------------------------------- access gate + rate limiting
_HITS: dict[str, deque] = {}


def client_id(headers) -> str:
    fwd = headers.get("x-forwarded-for") or ""
    return (fwd.split(",")[0].strip() or headers.get("x-real-ip") or "local").strip()


def gate(headers) -> tuple[int, str] | None:
    """Returns an (status, message) error when the request may not use the AI endpoints."""
    if SITE_PASSWORD and (headers.get("x-nidan-key") or "").strip() != SITE_PASSWORD:
        return 401, "This demo needs an access code."
    if RATE_LIMIT > 0:
        now = time.monotonic()
        hits = _HITS.setdefault(client_id(headers), deque())
        while hits and now - hits[0] > 60:
            hits.popleft()
        if len(hits) >= RATE_LIMIT:
            return 429, f"Too many AI requests ({RATE_LIMIT}/minute). Please wait a moment."
        hits.append(now)
    return None


# ------------------------------------------------------------------------------------ API routing
def route_of(path: str) -> str:
    return path.split("?")[0].rstrip("/").rsplit("/", 1)[-1]


def api_get(path: str, headers) -> tuple[int, str, bytes]:
    if route_of(path) != "config":
        return 404, "application/json", b'{"error": "not found"}'
    cfg = {
        "dbUrl": SUPABASE_URL,
        "dbKey": SUPABASE_ANON_KEY,
        "dbError": SUPABASE_KEY_ERROR,
        "aiReady": bool(GEMINI_API_KEY),
        "needsKey": bool(SITE_PASSWORD),
    }
    return 200, "application/json", json.dumps(cfg).encode()


def api_post(path: str, raw: bytes, headers, budget: float | None = None) -> tuple[int, str, bytes]:
    route = route_of(path)
    if route not in ("ai", "tts"):
        return 404, "application/json", b'{"error": "not found"}'
    if not GEMINI_API_KEY:
        return 503, "application/json", json.dumps({"error": "The AI service is not configured."}).encode()
    blocked = gate(headers)
    if blocked:
        status, message = blocked
        return status, "application/json", json.dumps({"error": message, "needsKey": status == 401}).encode()
    try:
        req = json.loads(raw)
        if route == "tts":
            return 200, "audio/wav", synthesize(str(req.get("text") or ""))
        return 200, "application/json", json.dumps(call_gemini(req, budget)).encode()
    except Exception as exc:
        return 502, "application/json", json.dumps({"error": str(exc)}).encode()


class handler(BaseHTTPRequestHandler):
    """Vercel entry point: every /api/* path is rewritten to this function."""

    server_version = "nidan"

    def _send(self, status: int, ctype: str, body: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self._send(*api_get(self.path, self.headers))

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BODY:
            self._send(413, "application/json",
                       json.dumps({"error": f"Upload too large (limit {MAX_BODY // 1_000_000} MB). "
                                            "Record a shorter clip or use a smaller photo."}).encode())
            return
        # Leave headroom inside Vercel's 60 s function limit so errors come back as JSON, not a timeout.
        self._send(*api_post(self.path, self.rfile.read(length), self.headers, budget=50))

    def log_message(self, fmt, *args):  # Vercel captures stdout; keep it quiet locally
        pass
