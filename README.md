# Nidan — Patient Case-Taking (SIH26047 · Team MaxTac) — demo

Zero-install PWA for the **All India Institute of Ayurveda / Ministry of Ayush** problem statement *"Patient
Case-Taking Software"*. Patients check in (ABHA, card scan, Aadhaar face → Face ID fallback, or ID + password),
give consent, describe symptoms by voice in their own language, answer an adaptive history interview
(allopathic or Ayurvedic Dashavidha), and scan old prescriptions. The doctor gets a live, triage-ordered queue with
a standard-format case sheet they can accept, amend or reject, then push to the HIS as FHIR.

| Piece | Tech |
|---|---|
| Database, realtime queue, records vault | **Supabase** (Postgres, pgvector, pgcrypto, Realtime) |
| Identity | ABHA number · ABHA/Aadhaar **card scan** · Aadhaar FaceRD probe → **Face ID** fallback (face-api.js) · patient ID + password |
| All AI | **Gemini only**: transcription + translation, symptom structuring, triage, adaptive follow-ups, voice-to-option mapping, card reading, prescription/lab OCR, case summary, drug-interaction check, NAMASTE/ICD-11 suggestions, Hindi view, ask-the-case chat, **Gemini TTS** for the audio guide |
| Server | `server.py` — Python standard library only; serves `public/`, proxies Gemini so the key stays server-side |

## Setup

1. **Supabase**: *SQL Editor* → paste and run [`supabase/schema.sql`](supabase/schema.sql).
   **Re-run it after every update** — it is idempotent and adds the v2 tables/columns (patient login, records vault,
   consent, HIS outbox). The home page status box tells you if the database is out of date.
2. **Keys**: copy `.env.example` to `.env` and fill in
   - `GEMINI_API_KEY` from <https://aistudio.google.com/apikey>
   - `SUPABASE_URL` and `SUPABASE_ANON_KEY` (the **publishable** key) from Supabase → *Project Settings → API Keys*
   - optional: `GEMINI_MODEL` (blank = newest stable flash), `GEMINI_THINKING=low`, `GEMINI_TTS_VOICE=Kore`
3. **Run** (restart after changing `.env` or `server.py`):
   ```bash
   python server.py
   ```
   `python server.py 8001` runs on another port.
4. Open <http://localhost:8000>.

Demo on three screens: **Patient check-in** on a tablet, **Doctor console** on a laptop, **My health record** on a phone.
Camera/mic need a secure context: `localhost` works; for a phone on the same Wi-Fi use an HTTPS tunnel
(`cloudflared tunnel --url http://localhost:8000` or `ngrok http 8000`).

## Deploying

The app is not purely static: `api/index.py` holds the Gemini key and serves `/api/config`,
`/api/gemini` and `/api/tts`. `server.py` imports that same file locally, so local and deployed
behaviour cannot drift. Camera, microphone and the service worker all require HTTPS, which every
option below provides.

**Demo day — laptop + tunnel (nothing to deploy, no cold start):**
```bash
cloudflared tunnel --url http://localhost:8000
```

**Vercel** (`vercel.json` is included: static files from `public/`, `/api/*` → the Python function):
1. Push the repo, then import it at vercel.com. Framework preset **Other**; leave the build command empty.
2. Add environment variables: `GEMINI_API_KEY`, `SUPABASE_URL`, `SUPABASE_ANON_KEY` (publishable),
   `GEMINI_MODEL`, `GEMINI_THINKING=low`, and on a public URL `SITE_PASSWORD`.
3. Deploy. Serverless limits shape a few defaults: request bodies cap at 4.5 MB (voice is capped at
   60 s and PDFs at 2.5 MB), functions stop at 60 s (summary translation runs as two parallel halves),
   and pinning `GEMINI_MODEL` avoids a model lookup on every cold start.

**Render / Railway / Fly.io** — runs `server.py` unchanged: build `pip install -r requirements.txt`,
start `python server.py`. The host provides `PORT`. No request-size or duration limits to work around.

### Before you make a URL public

- **Set `SITE_PASSWORD`.** Without it anyone who finds the URL can spend your Gemini quota through
  `/api/gemini`. The browser asks for the code once and remembers it. `RATE_LIMIT_PER_MIN` (default 20)
  caps AI calls per visitor.
- **The demo RLS policies let the anon key read and write every patient and intake.** On a public URL,
  use fake patients only, or put the doctor console and dashboard behind Supabase Auth first.
- **Never commit real keys.** `.env` is git-ignored; `.env.example` holds placeholders only.

## Problem statement coverage

| SIH26047 requirement | Where |
|---|---|
| **Accessibility** — audio-guided mode, large text / high contrast, multilingual UI | Toolbar on the kiosk: 🔊 Audio (Gemini TTS reads every screen and option aloud), A+, ◐. 11 languages, UI + question bank translated by Gemini |
| **Patient dashboard** — personal login ID + password, store medical records | `records.html`: ID + password (bcrypt in Postgres) or Face ID; timeline, records vault with uploads, visits, consent, FHIR download |
| **Module A** — conversational multimodal history | Voice / tap / type complaint → deterministic engine with **SOCRATES** for pain, **review of systems**, past medical & surgical, drug & allergy, family, personal history → up to 3 **Gemini adaptive follow-ups** |
| Dual-mode input | Every question has 🎙️ *Speak answer*; Gemini maps the spoken answer onto the fixed options |
| AYUSH history mode | Dashavidha Pariksha + Agni, Koshtha, Mala, Mutra, Nidana, **Ahara-Vihara**; Prakriti/Vikriti scored deterministically |
| Red-flag detection → priority alert | Rules + Gemini; red flags update the doctor's live queue with sound + toast immediately |
| **Module B** — document digitisation | Prescriptions, lab reports, discharge summaries (photo/PDF, any language): diagnoses, medicines + dosage, lab values + ranges, procedures |
| Chronological organisation | Medical timeline in the doctor console and patient dashboard (visits + vault documents by date) |
| Abnormal values + drug interactions | Lab flags ↑↓; **medication alerts** (interactions, duplicates, allergy conflicts, contraindications) |
| **Module C** — standard clinical format | Case sheet: Chief complaint → HPI → Past medical/surgical → Drug & allergy → Family → Personal → ROS → Prior investigations |
| Editable & verifiable | Doctor can ✏️ edit, ✔ accept or ✖ reject the AI draft; status saved and exported |
| Bilingual output | Patient confirms a recap in their language (with audio) before submitting; doctor toggles EN / हिं |
| **Module D** — consent, ABDM | Granular, audio-explained consent per visit (revocable in the dashboard); ABHA identifier in FHIR only with consent; sign-off pushes an ABDM-style **OPConsultRecord** FHIR document bundle to the `his_outbox` table |
| Session termination | Kiosk purges intake data after submission and auto-resets |
| Journey steps 1–5 | Identify → Converse → Scan → Summarize & route → Consult, exactly as in the patient flow |

## Privacy notes

- Gemini receives **de-identified** case data (age, gender, clinical content). Name, phone and ABHA are never sent.
- Face embeddings and password hashes are **never readable** by clients (column grants); matching/login run inside
  Postgres via `security definer` functions. Only the last 4 Aadhaar digits are ever stored.
- Photos are kept only as small thumbnails in the vault, and only if the patient consents.
- **Demo-only RLS:** the anon key can read and write patients, intakes and records. Before real use, put the doctor
  console and the patient dashboard behind Supabase Auth and scope the policies per user.
- NAMASTE / ICD-11 codes and drug alerts from Gemini are suggestions for the physician to verify.

## Files

```
api/index.py              Gemini proxy, TTS and config routes (Vercel function + imported locally)
server.py                 local dev server: static files from public/ + the routes above
vercel.json               Vercel config: static output, /api/* rewrite, 60 s function limit
supabase/schema.sql       tables, pgvector face match, patient login RPCs, records vault, HIS outbox, RLS, realtime
public/index.html         landing + setup status
public/patient.html       patient kiosk / phone PWA
public/doctor.html        OPD console
public/records.html       patient dashboard ("My health record")
public/js/core.js         config, Supabase + Gemini clients, DOM + accessibility helpers
public/js/ai.js           every Gemini prompt + JSON schema
public/js/questions.js    deterministic question engine, triage rules, Dashavidha scoring
public/js/patient.js      check-in flow
public/js/doctor.js       doctor console
public/js/records.js      patient dashboard
public/js/face.js         face-api.js Face ID + liveness, Aadhaar FaceRD probe
public/js/audio.js        recorder → WAV, Gemini TTS playback
public/js/fhir.js         FHIR R4 OPConsultRecord document bundle
public/sw.js              offline app-shell cache
```
