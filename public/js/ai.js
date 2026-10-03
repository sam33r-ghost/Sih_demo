// Every AI task Nidan performs lives here, each with a strict JSON response schema.
import { ai, langName } from './core.js';
import { SYMPTOM_KEYS, answersForDoctor } from './questions.js';
import { SYSTEM_ORDER, systemOf, systemName } from './ayush.js';

/**
 * De-identified case context sent to the AI: no name, phone or ABHA number leaves the database.
 * Used for the patient-side summary and the doctor's "regenerate" / "ask" actions.
 */
export function buildCaseContext(patient, intake, pastRecords = []) {
  return {
    patient: { age: patient?.age ?? null, gender: patient?.gender ?? null },
    visit_date: (intake.created_at ?? new Date().toISOString()).slice(0, 10),
    medical_system: systemName(systemOf(intake)),
    patient_language_for_message: langName(intake.language),
    complaint: {
      input_mode: intake.input_mode,
      transcript_original: intake.transcript_original,
      transcript_english: intake.transcript_english,
      extracted_symptoms: intake.symptoms,
    },
    questionnaire: answersForDoctor(intake.answers ?? {}),
    rule_based_red_flags: intake.red_flags ?? [],
    ayush_patient_reported: intake.ayush ? { ...intake.ayush, exam: undefined, samprapti: undefined } : null,
    ayush_physician_examination: intake.ayush?.exam ? { system: systemName(intake.ayush.exam_system), ...intake.ayush.exam } : null,
    ayurveda_samprapti_by_physician: intake.ayush?.samprapti ?? null,
    scanned_documents: (intake.documents ?? []).map((d) => d.extracted),
    earlier_records_from_health_vault: pastRecords.map((r) => ({ date: r.doc_date, type: r.doc_type, ...r.extracted })),
  };
}

const S = (description) => ({ type: 'STRING', description });
const ARR = (items, description) => ({ type: 'ARRAY', items, description });
const OBJ = (properties, required = Object.keys(properties)) => ({ type: 'OBJECT', properties, required });
const ENUM = (values, description) => ({ type: 'STRING', enum: values, description });

const CLINICAL_SYSTEM = `You are Nidan, a clinical intake assistant in a busy Indian hospital OPD covering modern medicine and every AYUSH system (Ayurveda, Yoga & Naturopathy, Unani, Siddha, Sowa-Rigpa, Homoeopathy).
You support doctors; you never diagnose or prescribe to patients.
Rules:
- Use only facts present in the input. Never invent symptoms, durations, values or history. If something is unknown write "Not reported".
- Patients may speak any Indian language, code-mix (e.g. Hinglish) or use colloquial terms ("chakkar", "ghabrahat", "pet mein jalan"). Map them to standard clinical terms.
- Be concise and clinically precise. Doctors have ~30 seconds to read your output.`;

const inline = (base64, mime) => ({ inline_data: { mime_type: mime, data: base64 } });

// ---------------------------------------------------------------------------------------------
const COMPLAINT_SCHEMA = OBJ({
  heard_speech: { type: 'BOOLEAN', description: 'false if the audio has no clear human speech (silence, breathing, background noise, music). Then leave every other field empty: never invent words or symptoms. true for typed or tapped input.' },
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
  suggested_system: ENUM(SYSTEM_ORDER,
    'allopathic for acute or red-flag presentations; otherwise the AYUSH system that best fits: ayurvedic for chronic digestive, metabolic or musculoskeletal complaints; unani or siddha are reasonable alternatives for similar chronic complaints; homoeopathy for recurrent allergic, skin or functional complaints; yoga_naturopathy for stress, lifestyle and posture problems; integrative when an AYUSH system and modern medicine are both needed'),
  system_reason: S('One short sentence.'),
  patient_echo: S("One reassuring sentence to the patient IN THEIR LANGUAGE confirming what was understood, e.g. 'You have had fever and cough for 3 days.'"),
});

/** Voice (WAV) or typed/tapped complaint -> structured symptoms + AI triage. */
export async function analyzeComplaint({ audio, text, tapped = [], lang, age, gender }) {
  const parts = [{
    text: `Patient: ${age ?? '?'} y, ${gender ?? 'unknown gender'}. Preferred language: ${langName(lang)}.
${tapped.length ? `Symptoms tapped on screen: ${tapped.join(', ')}.` : ''}
${text ? `Patient typed: """${text}"""` : ''}
${audio ? 'The attached audio should be the patient describing their problem. Transcribe and analyse ONLY words that are clearly spoken. If you cannot hear clear speech, set heard_speech=false and return empty fields.' : ''}
Extract the presenting complaint. Use only what the patient actually said, typed or tapped.`,
  }];
  if (audio) parts.push(inline(audio.base64, audio.mime));
  return ai({ system: CLINICAL_SYSTEM, parts, schema: COMPLAINT_SCHEMA });
}

/** Short spoken answer to a single question -> text. */
export async function transcribeAnswer({ audio, lang, question }) {
  return ai({
    system: 'You transcribe short patient answers recorded in a hospital. Output only what was clearly said. If there is no clear speech, set heard_speech=false and leave the text empty; never guess.',
    parts: [
      { text: `Question asked: "${question}". Expected language: ${langName(lang)}. Transcribe the answer and translate it to English.` },
      inline(audio.base64, audio.mime),
    ],
    schema: OBJ({ heard_speech: { type: 'BOOLEAN' }, original: S('Verbatim transcript, or "" if nothing was said'), english: S('English translation, or ""') }),
  });
}

/**
 * Dual-mode input: the patient answers a tap question by speaking. The AI maps what they said onto
 * the question's fixed options, so the deterministic engine still receives a valid option value.
 */
export async function matchSpokenAnswer({ audio, lang, question }) {
  const choices = question.options?.map(([value, label]) => ({ value, label })) ?? [];
  const kind = question.type === 'multi' ? 'one or more options' : question.type === 'single' ? 'exactly one option'
    : question.type === 'scale' ? `a number from ${question.min} to ${question.max}` : `a number (${question.unit ?? ''})`;
  return ai({
    system: `You map a patient's spoken answer onto a fixed questionnaire. Patients speak Indian languages, code-mix and use colloquial words.
Never invent an answer: if the audio does not clearly answer the question, set understood=false.`,
    parts: [
      { text: `Question: "${question.text}"\nThe answer must be ${kind}.${choices.length ? `\nOptions: ${JSON.stringify(choices)}` : ''}\nExpected language: ${langName(lang)}.` },
      inline(audio.base64, audio.mime),
    ],
    schema: OBJ({
      understood: { type: 'BOOLEAN' },
      transcript: S('What the patient said, verbatim'),
      values: ARR(S('Chosen option value(s), exactly as given in the options list'), 'Empty for numeric questions'),
      number: { type: 'NUMBER', description: 'Numeric answer for scale/number questions, else 0' },
    }, ['understood', 'transcript', 'values']),
  });
}

/**
 * Adaptive probing beyond the fixed bank: up to 3 complaint-specific follow-ups (e.g. ear pain ->
 * discharge? hearing loss?) that the deterministic questionnaire did not already cover.
 */
export async function generateFollowUps({ complaint, answers, lang, age, gender }) {
  const res = await ai({
    system: `${CLINICAL_SYSTEM}
You are a senior physician taking history. Given what the patient said and what the fixed questionnaire already asked,
propose at most 3 SHORT follow-up questions that would most change the doctor's assessment (missing HPI details, key positives/negatives).
Never repeat an already-answered topic. Questions must be answerable by tapping: prefer single/multi with 2–6 short options.
Write every question and option in simple ${langName(lang)} (native script), AND give the English version. Return an empty list if nothing important is missing.`,
    parts: [{ text: JSON.stringify({ patient: { age, gender }, complaint, already_answered: answers }) }],
    schema: OBJ({
      questions: ARR(OBJ({
        id: S('short snake_case id'),
        type: ENUM(['single', 'multi', 'text']),
        text_en: S('Question in English'),
        text: S(`Question in ${langName(lang)}`),
        options: ARR(OBJ({ value: S('snake_case'), label_en: S(''), label: S(`Label in ${langName(lang)}`) })),
        why: S('One-line clinical reason, for the doctor'),
      }, ['id', 'type', 'text_en', 'text', 'options', 'why'])),
    }),
  });
  return (res.questions ?? []).slice(0, 3).map((q) => ({ ...q, id: `ai_${q.id}` }));
}

/** Photo of an ABHA card / Aadhaar card -> identity fields for check-in. Aadhaar number is reduced to last 4. */
export async function readIdCard({ base64, mime }) {
  const r = await ai({
    system: `You read Indian health/identity cards for hospital check-in: ABHA (Ayushman Bharat Health Account) cards, Aadhaar cards, PM-JAY cards.
Extract only what is printed. For Aadhaar, output ONLY the last 4 digits of the Aadhaar number; never the full number.`,
    parts: [{ text: 'Extract the identity details from this card.' }, inline(base64, mime)],
    schema: OBJ({
      card_type: ENUM(['abha', 'aadhaar', 'pmjay', 'other', 'unreadable']),
      abha_number: S('14-digit ABHA number as NN-NNNN-NNNN-NNNN, or ""'),
      abha_address: S('ABHA address like name@abdm, or ""'),
      name: S('Full name in English, or ""'),
      year_of_birth: { type: 'INTEGER', description: 'Year of birth, or 0' },
      gender: ENUM(['male', 'female', 'other', 'unknown']),
      aadhaar_last4: S('Last 4 digits of Aadhaar only, or ""'),
      mobile: S('Mobile number if printed, or ""'),
    }, ['card_type', 'name', 'gender']),
  });
  if (r.aadhaar_last4) r.aadhaar_last4 = String(r.aadhaar_last4).replace(/\D/g, '').slice(-4);
  return r;
}

/** Translate a flat {key: english} table in one call. Cached per language in localStorage. */
export async function translateStrings(strings, lang, cacheKey) {
  if (lang === 'en') return strings;
  const key = `nidan_i18n_${cacheKey}_${lang}`;
  try {
    const cached = JSON.parse(localStorage.getItem(key) || 'null');
    if (cached && Object.keys(strings).every((k) => k in cached)) return cached;
  } catch { /* storage unavailable */ }

  const rows = await ai({
    system: `You translate patient-facing hospital kiosk text into ${langName(lang)} for rural and elderly users.
Use simple everyday words in the native script (not transliteration). Keep medical meaning exact. Keep numbers, °F, units and symbols like "(0 = … 10 = …)" intact.`,
    parts: [{ text: JSON.stringify(Object.entries(strings).map(([k, t]) => ({ k, t }))) }],
    schema: ARR(OBJ({ k: S('Same key as input'), t: S('Translated text') })),
    fast: true,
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
  title: S('Short English title for a records list, e.g. "CBC report — City Lab" or "Prescription — Dr Sharma"'),
  diagnoses: ARR(S('Diagnosis written on the document, in English')),
  procedures: ARR(S('Procedure / surgery / imaging mentioned, with date if given')),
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
}, ['doc_type', 'title', 'date', 'medicines', 'lab_results', 'diagnoses', 'procedures', 'legibility']);

/** Photo/PDF of an old prescription or lab report -> structured medicines + lab values. */
export async function extractDocument({ base64, mime }) {
  return ai({
    system: `You digitise Indian medical documents, including messy handwritten prescriptions.
Documents may be printed or handwritten, in English, Hindi or any regional language; output everything in English.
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
  past_history: ARR(S('Past medical history: chronic illnesses, earlier diagnoses from documents')),
  past_surgical: ARR(S('Operations / admissions / procedures with dates')),
  current_medications: ARR(S('Merge reported medicines and those read from scanned documents; dedupe.')),
  allergies: ARR(S('')),
  family_history: ARR(S('')),
  personal_history: ARR(S('Diet, appetite, sleep, bowel/bladder, habits (smoking/alcohol/tobacco), occupation, menstrual/obstetric')),
  social_history: ARR(S('Kept for compatibility: same as habits')),
  review_of_systems: OBJ({
    positives: ARR(S('System: finding')),
    negatives: ARR(S('Systems reviewed and negative')),
  }),
  prior_investigations: ARR(S('Prior investigation results from scanned reports / health vault, chronological, "YYYY-MM-DD test value (flag)"')),
  lab_highlights: ARR(S('Abnormal or notable lab values from scanned reports, with dates')),
  medication_alerts: ARR(OBJ({
    type: ENUM(['interaction', 'duplicate', 'allergy', 'contraindication', 'dose']),
    drugs: ARR(S('')),
    severity: ENUM(['high', 'moderate', 'low']),
    detail: S('What the risk is and what to check, one sentence'),
  }), 'Potential drug-drug interactions, therapeutic duplicates, allergy conflicts or disease contraindications among ALL current + scanned medicines. Empty if none.'),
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
    prakriti_assessment: S('Interpret the computed constitution (Prakriti / Udal Thathuvam / nyes-pa, or Mizaj for Unani) in 1–2 sentences, or "" if not assessed'),
    vikriti_assessment: S('Current imbalance in the terms of the visit system (dosha / Mukkutram / nyes-pa / Mizaj), with the reasons, or ""'),
    system_assessment: S('2-3 sentences in the own framework of the chosen AYUSH system: Ayurveda: Dashavidha; Unani: Mizaj and Asbab-e-Sitta Zarooriya; Siddha: Mukkutram and Envagai Thervu; Homoeopathy: totality of symptoms (mind, generals, modalities) for repertorisation; Yoga & Naturopathy: lifestyle factors to correct; Sowa-Rigpa: nyes-pa. For modern-medicine visits, summarise the AYUSH core findings.'),
    agni_koshtha: S('One sentence on digestion, bowels, urine and sleep from the answers, in the terms of the visit system (Agni / Koshtha only for Ayurveda and integrative visits; plain English otherwise)'),
    samprapti: S('Ayurveda and integrative visits only: probable Samprapti in one line (dosha, dushya, srotas, agni, ama); "" for every other system or if data is insufficient'),
    nidana_parivarjana: ARR(S('Causative factor the patient should avoid, from their own answers'), 'max 4'),
    namaste: ARR(OBJ({
      term: S('NAMASTE morbidity term in the visit system (Ayurveda, Siddha or Unani), with English gloss'),
      code: S('NAMASTE code only if certain, otherwise ""'),
      rationale: S('Short'),
    }), 'Candidate NAMASTE terminology mappings, max 3'),
    ayush_suggestions: ARR(S('Pathya-apathya / lifestyle points for the AYUSH physician to consider, max 4')),
  }, ['applicable', 'vikriti_assessment', 'system_assessment', 'agni_koshtha', 'namaste']),
  patient_recap: S('For the patient to confirm, IN THEIR LANGUAGE (native script), 3–5 short simple sentences: what they told us (problem, since when, key answers, medicines). No medical jargon, no diagnosis.'),
  patient_message: S('2 short, kind sentences to the patient in THEIR language: what happens next. No diagnosis, no medicine advice.'),
}, ['one_liner', 'chief_complaint', 'hpi', 'symptoms', 'past_history', 'past_surgical', 'current_medications', 'allergies',
  'family_history', 'personal_history', 'review_of_systems', 'prior_investigations', 'medication_alerts', 'red_flags',
  'triage_level', 'triage_reason', 'considerations', 'questions_for_doctor', 'ayush', 'patient_recap', 'patient_message']);

export async function generateSummary(ctx) {
  return ai({
    system: `${CLINICAL_SYSTEM}
You write the 30-second pre-consultation case summary shown on the doctor's screen, in standard case-sheet order:
Chief complaint -> HPI -> Past medical/surgical -> Drug & allergy -> Family -> Personal -> Review of systems -> Prior investigations.
The question answers come from a deterministic questionnaire and are reliable; entries marked ai=true are AI follow-ups the patient answered.
Scanned document data and health-vault records may contain OCR errors; order prior investigations by date.
Check every medicine (reported, scanned, and from the vault) against each other, the allergies and the chronic illnesses for interactions, duplicates and contraindications.
Every visit carries an AYUSH core assessment (causes, digestion, bowels, urine, sleep, diet and routine), so the "ayush" section
always applies. The visit's system decides the framework: Ayurveda (Dashavidha, Prakriti), Siddha (Udal Thathuvam: Vatham, Pitham,
Kabam), Sowa-Rigpa (rLung, mKhris-pa, Bad-kan), Unani (Mizaj), Homoeopathy (generals, mind, modalities) or Yoga & Naturopathy
(lifestyle). Constitution and Mizaj were computed deterministically from patient answers: interpret them, do not recompute them.
A physician examination (Ashtavidha, Envagai Thervu, Nabz-Baul-Baraz, homoeopathic case analysis, ...) overrides patient-reported data.
Never name a homoeopathic remedy or an AYUSH medicine: suggestions are for the physician to decide.
Map Ayurveda, Siddha or Unani findings to NAMASTE (National AYUSH Morbidity & Standardized Terminologies Electronic) terms; leave namaste empty for Homoeopathy, Yoga & Naturopathy and Sowa-Rigpa. Only give a code if you are certain; the physician will verify on the NAMASTE portal.`,
    parts: [{ text: JSON.stringify(ctx, null, 1) }],
    schema: SUMMARY_SCHEMA,
  });
}

/** Bilingual physician view: translate the summary's text fields, keeping structure, codes and drug names. */
// Translating the whole summary in one call took 40-70 s — past the 60 s serverless limit. These two
// halves run in parallel instead, so the doctor's Hindi view comes back in roughly half the time.
const TRANSLATE_GROUPS = [
  ['one_liner', 'chief_complaint', 'hpi', 'triage_reason', 'considerations', 'questions_for_doctor',
   'suggested_investigations', 'ayush'],
  ['symptoms', 'pertinent_negatives', 'past_history', 'past_surgical', 'current_medications', 'allergies',
   'family_history', 'personal_history', 'social_history', 'review_of_systems', 'prior_investigations',
   'lab_highlights', 'medication_alerts', 'red_flags', 'icd11'],
];

export async function translateSummary(summary, lang) {
  const { patient_recap, patient_message, ...rest } = summary;
  const system = `Translate this clinical case summary JSON into ${langName(lang)} for an Indian doctor.
Keep the exact same JSON keys and structure. Keep medicine names, lab values, units, ICD/NAMASTE codes and standard medical abbreviations in English.
Translate enum-like values (triage_level, likelihood, severity, type) NOT at all. Output only JSON.`;

  const chunks = TRANSLATE_GROUPS
    .map((keys) => Object.fromEntries(Object.entries(rest).filter(([k]) => keys.includes(k) && k in SUMMARY_SCHEMA.properties)))
    .filter((chunk) => Object.keys(chunk).length);

  const translated = await Promise.all(chunks.map((chunk) => ai({
    system,
    parts: [{ text: JSON.stringify(chunk) }],
    // Require exactly the fields we sent, so none are silently dropped in translation.
    schema: {
      type: 'OBJECT',
      properties: Object.fromEntries(Object.keys(chunk).map((k) => [k, SUMMARY_SCHEMA.properties[k]])),
      required: Object.keys(chunk),
    },
    fast: true,
  }).catch((e) => { console.warn('translation chunk failed', e); return {}; })));

  // Any field a chunk skipped (or a failed chunk) falls back to English rather than disappearing.
  return { ...summary, ...Object.assign({}, ...translated), patient_recap, patient_message };
}

/** Free-text question from the doctor about the open case. */
export async function askAboutCase(caseContext, question, history = []) {
  const convo = history.map((m) => `${m.role === 'doctor' ? 'Doctor' : 'Nidan'}: ${m.text}`).join('\n');
  return ai({
    system: `${CLINICAL_SYSTEM}
You are now answering the treating doctor directly (not the patient). Be brief (under 120 words), cite which case facts you used, and say clearly when the case data is insufficient.`,
    parts: [{ text: `CASE:\n${JSON.stringify(caseContext)}\n\n${convo}\nDoctor: ${question}` }],
  });
}
