// Every Gemini task Nidan performs lives here, each with a strict JSON response schema.
import { gemini, langName } from './core.js';
import { SYMPTOM_KEYS, answersForDoctor } from './questions.js';

/**
 * De-identified case context sent to Gemini: no name, phone or ABHA number leaves Supabase.
 * Used for the patient-side summary and the doctor's "regenerate" / "ask" actions.
 */
export function buildCaseContext(patient, intake) {
  return {
    patient: { age: patient?.age ?? null, gender: patient?.gender ?? null },
    medical_system: intake.medical_system,
    patient_language_for_message: langName(intake.language),
    complaint: {
      input_mode: intake.input_mode,
      transcript_original: intake.transcript_original,
      transcript_english: intake.transcript_english,
      extracted_symptoms: intake.symptoms,
    },
    questionnaire: answersForDoctor(intake.answers ?? {}),
    rule_based_red_flags: intake.red_flags ?? [],
    ayurveda_dashavidha: intake.ayush ?? null,
    scanned_documents: (intake.documents ?? []).map((d) => d.extracted),
  };
}

const S = (description) => ({ type: 'STRING', description });
const ARR = (items, description) => ({ type: 'ARRAY', items, description });
const OBJ = (properties, required = Object.keys(properties)) => ({ type: 'OBJECT', properties, required });
const ENUM = (values, description) => ({ type: 'STRING', enum: values, description });

const CLINICAL_SYSTEM = `You are Nidan, a clinical intake assistant in a busy Indian hospital OPD (allopathic and AYUSH).
You support doctors; you never diagnose or prescribe to patients.
Rules:
- Use only facts present in the input. Never invent symptoms, durations, values or history. If something is unknown write "Not reported".
- Patients may speak any Indian language, code-mix (e.g. Hinglish) or use colloquial terms ("chakkar", "ghabrahat", "pet mein jalan"). Map them to standard clinical terms.
- Be concise and clinically precise. Doctors have ~30 seconds to read your output.`;

const inline = (base64, mime) => ({ inline_data: { mime_type: mime, data: base64 } });

// ---------------------------------------------------------------------------------------------
const COMPLAINT_SCHEMA = OBJ({
  transcript_original: S('Verbatim transcript in the original language and script. For typed/tapped input, repeat it.'),
  transcript_english: S('Faithful English translation.'),
  detected_language: S('Language name, e.g. Hindi, Tamil, Hinglish.'),
  chief_complaint: S('Main complaint in clinical English, under 12 words.'),
  symptoms: ARR(OBJ({
    name: S('Clinical term'),
    patient_words: S('How the patient described it'),
    body_site: S('Location or "Not reported"'),
    duration: S('Duration or "Not reported"'),
    severity: S('mild / moderate / severe / Not reported'),
  })),
  symptom_keys: ARR(ENUM(SYMPTOM_KEYS), 'Every matching category from the fixed list.'),
  red_flags: ARR(S('Emergency warning sign actually described by the patient.')),
  triage_level: ENUM(['red', 'amber', 'green'], 'red = needs immediate attention, amber = see soon, green = routine'),
  suggested_system: ENUM(['allopathic', 'ayurvedic', 'integrative'],
    'ayurvedic for chronic lifestyle / digestive / musculoskeletal complaints without red flags, allopathic for acute or red-flag presentations, integrative when both fit'),
  system_reason: S('One short sentence.'),
  patient_echo: S("One reassuring sentence to the patient IN THEIR LANGUAGE confirming what was understood, e.g. 'You have had fever and cough for 3 days.'"),
});

/** Voice (WAV) or typed/tapped complaint -> structured symptoms + AI triage. */
export async function analyzeComplaint({ audio, text, tapped = [], lang, age, gender }) {
  const parts = [{
    text: `Patient: ${age ?? '?'} y, ${gender ?? 'unknown gender'}. Preferred language: ${langName(lang)}.
${tapped.length ? `Symptoms tapped on screen: ${tapped.join(', ')}.` : ''}
${text ? `Patient typed: """${text}"""` : ''}
${audio ? 'The attached audio is the patient describing their problem. Transcribe and analyse it.' : ''}
Extract the presenting complaint.`,
  }];
  if (audio) parts.push(inline(audio.base64, audio.mime));
  return gemini({ system: CLINICAL_SYSTEM, parts, schema: COMPLAINT_SCHEMA });
}

/** Short spoken answer to a single question -> text. */
export async function transcribeAnswer({ audio, lang, question }) {
  return gemini({
    system: 'You transcribe short patient answers recorded in a hospital. Output only what was said.',
    parts: [
      { text: `Question asked: "${question}". Expected language: ${langName(lang)}. Transcribe the answer and translate it to English.` },
      inline(audio.base64, audio.mime),
    ],
    schema: OBJ({ original: S('Verbatim transcript'), english: S('English translation') }),
  });
}

/** Translate a flat {key: english} table in one call. Cached per language in localStorage. */
export async function translateStrings(strings, lang, cacheKey) {
  if (lang === 'en') return strings;
  const key = `nidan_i18n_${cacheKey}_${lang}`;
  try {
    const cached = JSON.parse(localStorage.getItem(key) || 'null');
    if (cached && Object.keys(strings).every((k) => k in cached)) return cached;
  } catch { /* storage unavailable */ }

  const rows = await gemini({
    system: `You translate patient-facing hospital kiosk text into ${langName(lang)} for rural and elderly users.
Use simple everyday words in the native script (not transliteration). Keep medical meaning exact. Keep numbers, °F, units and symbols like "(0 = … 10 = …)" intact.`,
    parts: [{ text: JSON.stringify(Object.entries(strings).map(([k, t]) => ({ k, t }))) }],
    schema: ARR(OBJ({ k: S('Same key as input'), t: S('Translated text') })),
  });
  const out = { ...strings };
  for (const { k, t } of rows) if (k in out && t) out[k] = t;
  try { localStorage.setItem(key, JSON.stringify(out)); } catch { /* ignore */ }
  return out;
}

// ---------------------------------------------------------------------------------------------
const DOCUMENT_SCHEMA = OBJ({
  doc_type: ENUM(['prescription', 'lab_report', 'discharge_summary', 'other']),
  date: S('Document date as YYYY-MM-DD, or "Not legible"'),
  doctor: S('Prescriber / doctor name or "Not legible"'),
  facility: S('Hospital / clinic / lab name or "Not legible"'),
  diagnoses: ARR(S('Diagnosis written on the document')),
  medicines: ARR(OBJ({
    name: S('Medicine as written, spelling corrected to the standard Indian brand/generic'),
    generic: S('Generic / active ingredient if identifiable, else ""'),
    strength: S('e.g. 500 mg, or ""'),
    frequency: S('Normalised, e.g. "1-0-1 (twice daily)", "OD", "SOS"'),
    duration: S('e.g. 5 days, or ""'),
    instructions: S('e.g. after food, or ""'),
    confidence: ENUM(['high', 'medium', 'low'], 'How legible this line was'),
  })),
  lab_results: ARR(OBJ({
    test: S('Test name'),
    value: S('Result value'),
    unit: S('Unit or ""'),
    reference_range: S('Reference range or ""'),
    flag: ENUM(['high', 'low', 'normal', 'unknown']),
  })),
  legibility: ENUM(['good', 'partial', 'poor']),
  notes: S('Anything the doctor should double-check'),
}, ['doc_type', 'medicines', 'lab_results', 'legibility']);

/** Photo/PDF of an old prescription or lab report -> structured medicines + lab values. */
export async function extractDocument({ base64, mime }) {
  return gemini({
    system: `You digitise Indian medical documents, including messy handwritten prescriptions.
Read abbreviations (OD, BD, TDS, HS, SOS, 1-0-1, AC/PC) and normalise them. Correct obvious brand-name misspellings to the real Indian brand.
Never guess an unreadable value; mark it low confidence and mention it in notes.`,
    parts: [{ text: 'Extract everything clinically relevant from this document.' }, inline(base64, mime)],
    schema: DOCUMENT_SCHEMA,
  });
}

// ---------------------------------------------------------------------------------------------
const SUMMARY_SCHEMA = OBJ({
  one_liner: S('e.g. "52M, known diabetic, 2 days of central chest pain radiating to left arm"'),
  chief_complaint: S('Clinical English'),
  hpi: S('History of presenting illness, 2–4 sentences, clinical English'),
  symptoms: ARR(OBJ({ name: S(''), duration: S(''), severity: S('') })),
  pertinent_negatives: ARR(S('Symptom the patient explicitly denied')),
  past_history: ARR(S('')),
  current_medications: ARR(S('Merge reported medicines and those read from scanned documents; dedupe.')),
  allergies: ARR(S('')),
  social_history: ARR(S('Smoking, alcohol, tobacco, diet…')),
  lab_highlights: ARR(S('Abnormal or notable lab values from scanned reports, with dates')),
  red_flags: ARR(S('')),
  triage_level: ENUM(['red', 'amber', 'green']),
  triage_reason: S('One sentence'),
  considerations: ARR(OBJ({
    condition: S('Differential worth considering'),
    reasoning: S('Which reported findings support it'),
    likelihood: ENUM(['high', 'medium', 'low']),
  }), 'AI suggestions for the doctor, max 4. Not a diagnosis.'),
  questions_for_doctor: ARR(S('Key clarifying question or exam the doctor should do, max 4')),
  suggested_investigations: ARR(S('max 5')),
  icd11: ARR(OBJ({ code: S('ICD-11 MMS code, only if confident, else ""'), title: S('') }), 'Provisional, symptom-level'),
  ayush: OBJ({
    applicable: { type: 'BOOLEAN' },
    prakriti_assessment: S('Interpret the computed Prakriti scores in 1–2 sentences, or ""'),
    vikriti_assessment: S('Which dosha appears aggravated and why, or ""'),
    namaste: ARR(OBJ({
      term: S('NAMASTE Ayurveda morbidity term (Sanskrit, with English gloss)'),
      code: S('NAMASTE code only if certain, otherwise ""'),
      rationale: S('Short'),
    }), 'Candidate NAMASTE terminology mappings, max 3'),
    ayush_suggestions: ARR(S('Pathya-apathya / lifestyle points for the AYUSH physician to consider, max 4')),
  }, ['applicable', 'namaste']),
  patient_message: S('2 short, kind sentences to the patient in THEIR language: what happens next. No diagnosis, no medicine advice.'),
}, ['one_liner', 'chief_complaint', 'hpi', 'symptoms', 'red_flags', 'triage_level', 'triage_reason',
  'considerations', 'questions_for_doctor', 'current_medications', 'allergies', 'ayush', 'patient_message']);

export async function generateSummary(ctx) {
  return gemini({
    system: `${CLINICAL_SYSTEM}
You write the 30-second pre-consultation case summary shown on the doctor's screen.
The question answers come from a deterministic questionnaire and are reliable. Scanned document data may contain OCR errors.
For AYUSH cases, the Dashavidha Pariksha table was computed deterministically from patient answers; interpret it, do not recompute it.
Map Ayurvedic findings to NAMASTE (National AYUSH Morbidity & Standardized Terminologies Electronic) terms. Only give a code if you are certain; the physician will verify on the NAMASTE portal.`,
    parts: [{ text: JSON.stringify(ctx, null, 1) }],
    schema: SUMMARY_SCHEMA,
  });
}

/** Free-text question from the doctor about the open case. */
export async function askAboutCase(caseContext, question, history = []) {
  const convo = history.map((m) => `${m.role === 'doctor' ? 'Doctor' : 'Nidan'}: ${m.text}`).join('\n');
  return gemini({
    system: `${CLINICAL_SYSTEM}
You are now answering the treating doctor directly (not the patient). Be brief (under 120 words), cite which case facts you used, and say clearly when the case data is insufficient.`,
    parts: [{ text: `CASE:\n${JSON.stringify(caseContext)}\n\n${convo}\nDoctor: ${question}` }],
  });
}
