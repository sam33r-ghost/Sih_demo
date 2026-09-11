# Nidan — Patient Case-Taking (SIH26047 · Team MaxTac) — demo

Zero-install PWA. Patients check in, describe symptoms by voice in their own language, answer a
deterministic questionnaire (allopathic or Ayurvedic Dashavidha Pariksha), and scan old prescriptions.
The doctor gets a live, triage-ordered queue with a 30-second summary.

| Piece | Tech |
|---|---|
| Database + realtime queue | **Supabase** (Postgres, pgvector, Realtime) |
| Identity | ABHA number lookup · Aadhaar FaceRD probe → falls back to **Face ID** (face-api.js, 128-d embeddings matched in Postgres) |
| All AI processing | **Gemini**: voice transcription + translation, symptom structuring, AI triage, UI translation, prescription/lab OCR, doctor summary, NAMASTE/ICD-11 suggestions, ask-the-case chat |
| Server | `server.py` — Python standard library only; serves `public/` and proxies Gemini so the key stays server-side |

## Setup (5 minutes)

1. **Supabase**: create a project → *SQL Editor* → paste and run [`supabase/schema.sql`](supabase/schema.sql).
2. **Keys**: copy `.env.example` to `.env` and fill in
   - `GEMINI_API_KEY` from <https://aistudio.google.com/apikey>
   - `SUPABASE_URL` and `SUPABASE_ANON_KEY` from Supabase → *Project Settings → API*
   - `GEMINI_MODEL` is optional; blank = newest stable `gemini-X.Y-flash` your key can call.
3. **Run**:
   ```bash
   python server.py
   ```
4. Open <http://localhost:8000>. The status box on the home page shows whether Gemini, Supabase and the schema are ready.

Demo on two screens: open **Patient check-in** on a phone/tablet and **Doctor console** on a laptop.
Camera and microphone need a secure context: `localhost` works; for a phone on the same Wi-Fi, use an
HTTPS tunnel (e.g. `cloudflared tunnel --url http://localhost:8000` or `ngrok http 8000`).

## Patient flow

1. **Language** — 11 Indian languages; Gemini translates the whole UI and question bank once (cached in the browser).
2. **Identify**
   - *ABHA number* → looks up the patient (ABDM sandbox isn't connected, so new ABHA holders enter details once).
   - *Aadhaar face auth* → probes for UIDAI FaceRD; a browser demo has no licensed AUA/FaceRD, so it **falls back to Nidan Face ID**.
   - *Face ID* → liveness check (blink or head turn) → 5 descriptors averaged → `match_face()` pgvector RPC (distance < 0.5). No match → quick registration that stores the embedding.
3. **Consultation type** — Allopathic / Ayurveda / Both / "Not sure" (Gemini suggests one from the complaint).
4. **Complaint** — speak (recorded → 16 kHz WAV → Gemini), tap symptom icons, or type. Gemini returns transcript, English translation, structured symptoms, red flags, and a confirmation sentence in the patient's language.
5. **Follow-up questions** — fixed question bank with rule-based branching (`public/js/questions.js`). Gemini never picks the questions. Ayurveda cases add the patient-reportable parts of Dashavidha Pariksha; Prakriti and Vikriti are scored deterministically.
6. **Triage** — rules and Gemini both flag danger signs; the worse of the two wins. A red flag updates Supabase immediately, so the patient jumps up the doctor's queue with a sound alert.
7. **Prescription scanner** — photo/PDF → Gemini vision → medicines (normalised dose/frequency, confidence) and lab values. Only the extracted JSON is saved; photos never leave the device.
8. **Token** — Gemini writes the doctor summary; the patient gets a token number and their place in the queue.

## Doctor console

Live queue (Supabase Realtime) sorted red → amber → green, then arrival time. Each case shows: one-liner, red flags,
HPI, symptoms, history, medications (reported + scanned), lab values, AI considerations and suggested investigations
(marked *AI · verify*), the Dashavidha table with Prakriti/Vikriti bars and NAMASTE term suggestions,
editable diagnosis and notes, an **Ask Nidan** chat about the case, and **Sign off**, which exports a FHIR R4 bundle
(Patient, Encounter, Condition, MedicationStatement, Observation, AllergyIntolerance, ClinicalImpression).

## Privacy notes

- Gemini receives **de-identified** case data: age, gender and clinical content only. Name, phone and ABHA are never sent.
- Face embeddings are **write-only** for clients (column-level grants). Matching runs inside Postgres via a `security definer` function.
- **Demo-only RLS:** the anon key can read and write patients and intakes. Before real use, put the doctor console behind Supabase Auth and scope the policies.
- NAMASTE and ICD-11 codes from Gemini are suggestions and must be verified on the official portals.

## Files

```
server.py                 static server + Gemini proxy (/api/config, /api/gemini)
supabase/schema.sql       tables, pgvector face matching RPC, RLS, realtime
public/index.html         landing + setup status
public/patient.html       patient kiosk / phone PWA
public/doctor.html        OPD console
public/js/core.js         config, Supabase client, Gemini client, DOM helpers
public/js/ai.js           every Gemini prompt + JSON schema
public/js/questions.js    deterministic question engine, triage rules, Dashavidha scoring
public/js/face.js         face-api.js Face ID + liveness, Aadhaar FaceRD probe
public/js/audio.js        recorder → WAV, text-to-speech
public/js/fhir.js         FHIR R4 bundle export
public/sw.js              offline app-shell cache
```
