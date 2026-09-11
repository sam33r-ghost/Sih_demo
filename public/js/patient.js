// Patient check-in flow: language -> identify (ABHA / Aadhaar face -> Face ID fallback) ->
// voice/tap complaint -> deterministic questions -> prescription scan -> token.
import { $, $$, h, db, must, toast, shrinkImage, blobToBase64, tokenLabel, LANGUAGES } from './core.js';
import { FaceScanner, loadFaceModels, probeAadhaarFaceRD, toVectorLiteral, MATCH_THRESHOLD } from './face.js';
import { VoiceRecorder, speak } from './audio.js';
import {
  SYMPTOMS, nextQuestion, progress, syncSymptomKeys, questionById, questionStrings,
  ruleTriage, worstLevel, computeAyush,
} from './questions.js';
import { analyzeComplaint, transcribeAnswer, translateStrings, extractDocument, generateSummary, buildCaseContext } from './ai.js';

const PATIENT_COLS = 'id, full_name, age, gender, phone, abha_id, preferred_language, auth_method';

const UI = {
  welcome_title: 'Namaste! Let’s get you checked in',
  welcome_sub: 'Choose the language you are most comfortable with.',
  preparing: 'Preparing Nidan in your language…',
  id_title: 'How would you like to check in?',
  id_sub: 'No OTP or paperwork needed.',
  abha: 'ABHA number',
  abha_desc: 'Use your Ayushman Bharat Health Account',
  aadhaar_face: 'Aadhaar face authentication',
  aadhaar_face_desc: 'Verify with a quick face scan (UIDAI FaceRD)',
  face_id: 'Nidan Face ID',
  face_id_desc: 'For patients without ABHA or a linked mobile number',
  abha_title: 'Enter your ABHA number',
  abha_hint: '14-digit number on your ABHA card, or your ABHA address (name@abdm)',
  continue: 'Continue', back: 'Back', skip: 'Skip', next: 'Next', retry: 'Try again',
  aadhaar_probe: 'Connecting to UIDAI FaceRD…',
  aadhaar_unavailable: 'Aadhaar face authentication is not available on this device. Switching to Nidan Face ID.',
  face_title: 'Look at the camera',
  face_sub: 'Keep your face inside the oval, in good light.',
  face_loading: 'Starting camera…',
  face_no_face: 'No face found — come a little closer',
  face_liveness: 'Please blink, or turn your head slightly',
  face_capturing: 'Hold still and look straight at the camera',
  face_done: 'Face captured ✓',
  face_matching: 'Checking our records…',
  camera_denied: 'Camera permission is needed for Face ID.',
  is_this_you: 'Is this you?', yes_me: 'Yes, that’s me', not_me: 'No, not me',
  reg_title: 'Tell us about yourself', reg_sub: 'We could not find your record. This takes 30 seconds.',
  name: 'Full name', age: 'Age', gender: 'Gender', male: 'Male', female: 'Female', other: 'Other',
  phone: 'Mobile number (optional)', abha_optional: 'ABHA number (optional)',
  system_title: 'Which doctor are you here to see?',
  allopathic: 'Allopathic', allopathic_desc: 'General medicine (MBBS)',
  ayurvedic: 'Ayurveda', ayurvedic_desc: 'AYUSH, with Dashavidha Pariksha',
  integrative: 'Both', integrative_desc: 'Integrated care',
  auto: 'Not sure', auto_desc: 'Nidan will suggest after hearing you',
  complaint_title: 'What is troubling you today?',
  complaint_sub: 'Speak in your own language. Tell us what you feel, since when, and what makes it better or worse.',
  tab_speak: 'Speak', tab_tap: 'Tap symptoms', tab_type: 'Type',
  tap_to_speak: 'Tap the mic and start speaking', recording: 'Listening… tap again to stop',
  tap_hint: 'Tap everything you are feeling', type_hint: 'Describe your problem…',
  analysing: 'Understanding your symptoms…',
  review_title: 'Did we understand you correctly?', you_said: 'You said',
  looks_right: 'Yes, that’s right', record_again: 'Say it again',
  consult_type: 'Consultation', suggested: 'suggested by Nidan',
  urgent_title: 'You may need urgent care',
  urgent_body: 'The medical team has been alerted and will call you soon. If you feel worse, tell the staff at the counter immediately.',
  q_progress: 'Question', of: 'of', listen: 'Listen', speak_answer: 'Speak answer', type_answer: 'Type your answer…',
  docs_title: 'Any old prescriptions or reports?',
  docs_sub: 'Take a photo — Nidan reads the medicines and test results for your doctor. Photos are not stored.',
  take_photo: 'Take photo', upload: 'Upload file', reading: 'Reading…', medicines: 'medicines', tests: 'test results',
  read_failed: 'Could not read this document',
  finish: 'Finish check-in', finishing: 'Preparing your summary for the doctor…',
  done_title: 'You are checked in!', your_token: 'Your token',
  ahead: 'patients ahead of you', next_in_line: 'You are next in line',
  done_note: 'Please wait in the waiting area. Your token will be called.',
  new_checkin: 'Start new check-in',
  error_generic: 'Something went wrong. Please try again.',
};
const QSTR = questionStrings();

const fresh = () => ({
  lang: 'en', T: UI, QT: QSTR, qtReady: Promise.resolve(QSTR),
  patient: null, authMethod: null, embedding: null,
  system: null, systemSuggested: false,
  intake: null, complaint: null, inputMode: null, typedText: '', tapped: new Set(),
  engine: null, history: [], documents: [], triage: { level: 'green', flags: [] },
});
let st = fresh();
let cleanup = null;
let syncChain = Promise.resolve();

const app = $('#app');
const t = (k) => st.T[k] ?? UI[k] ?? k;
const qt = (k) => st.QT[k] ?? QSTR[k] ?? k;
const bcp = () => LANGUAGES.find((l) => l.code === st.lang)?.bcp ?? 'en-IN';

function show(step, ...nodes) {
  cleanup?.();
  cleanup = null;
  $$('#steps span').forEach((s, i) => s.classList.toggle('on', i <= step));
  app.replaceChildren(h('div', { class: 'screen' }, ...nodes));
  window.scrollTo(0, 0);
}
const loading = (step, msg) => show(step, h('div', { class: 'loading' }, h('div', { class: 'spinner' }), msg));
const title = (text, sub) => [h('h1', { class: 'screen-title' }, text), sub && h('p', { class: 'screen-sub' }, sub)];
const backBtn = (fn) => h('button', { class: 'btn btn-ghost', onclick: fn }, `← ${t('back')}`);

function fail(err, retry) {
  console.error(err);
  toast(err.message || t('error_generic'), 'error', 6000);
  retry?.();
}

// ---- 1. Language -------------------------------------------------------------------------------
function screenLanguage() {
  st = fresh();
  $('#lang-btn').hidden = true;
  show(0, ...title(UI.welcome_title, UI.welcome_sub),
    h('div', { class: 'choice-grid' }, LANGUAGES.map((l) => h('button', {
      class: 'choice', onclick: () => chooseLanguage(l.code),
    }, h('span', { class: 'big' }, l.native), h('small', {}, l.name)))));
}

async function chooseLanguage(code) {
  st.lang = code;
  const lb = $('#lang-btn');
  lb.hidden = false;
  lb.querySelector('span').textContent = LANGUAGES.find((l) => l.code === code).native;
  loadFaceModels().catch(() => {}); // warm up while the patient reads
  if (code !== 'en') {
    loading(0, UI.preparing);
    st.qtReady = translateStrings(QSTR, code, 'q1').then((r) => (st.QT = r)).catch(() => QSTR);
    try { st.T = await translateStrings(UI, code, 'ui1'); } catch (e) { toast('Translation unavailable — continuing in English', 'error'); }
  }
  screenIdentify();
}

// ---- 2. Identify -------------------------------------------------------------------------------
function screenIdentify() {
  const card = (ico, name, desc, onclick, tag) => h('button', { class: 'auth-card', onclick },
    h('span', { class: 'ico' }, ico), h('span', {}, h('b', {}, name), h('br'), h('span', { class: 'muted' }, desc)), tag);
  show(1, ...title(t('id_title'), t('id_sub')),
    h('div', { class: 'auth-grid' },
      card('🪪', t('abha'), t('abha_desc'), screenAbha),
      card('🔐', t('aadhaar_face'), t('aadhaar_face_desc'), () => screenFace('aadhaar')),
      card('🙂', t('face_id'), t('face_id_desc'), () => screenFace('face'))),
    h('div', { class: 'q-nav' }, backBtn(screenLanguage)));
}

function normaliseAbha(v) {
  v = v.trim().toLowerCase();
  if (v.includes('@')) return v;
  const d = v.replace(/\D/g, '');
  return d.length === 14 ? `${d.slice(0, 2)}-${d.slice(2, 6)}-${d.slice(6, 10)}-${d.slice(10)}` : null;
}

function screenAbha() {
  const input = h('input', { class: 'input', placeholder: '91-1234-5678-9012', inputmode: 'text', autocomplete: 'off', style: 'font-size:22px;letter-spacing:.04em' });
  const go = async () => {
    const abha = normaliseAbha(input.value);
    if (!abha) return toast(t('abha_hint'), 'error');
    try {
      const sb = await db();
      const found = must(await sb.from('patients').select(PATIENT_COLS).eq('abha_id', abha).maybeSingle());
      st.authMethod = 'abha';
      if (found) screenConfirm(found);
      else screenRegister({ abha_id: abha });
    } catch (e) { fail(e); }
  };
  input.addEventListener('keydown', (e) => e.key === 'Enter' && go());
  show(1, ...title(t('abha_title'), t('abha_hint')),
    h('div', { class: 'card card-pad stack', style: 'margin-top:18px' }, input,
      h('p', { class: 'small muted' }, 'Demo: ABDM sandbox is not connected, so new ABHA holders enter their details once.')),
    h('div', { class: 'q-nav' }, backBtn(screenIdentify), h('button', { class: 'btn btn-primary btn-lg', onclick: go }, t('continue'))));
  input.focus();
}

async function screenFace(mode) {
  if (mode === 'aadhaar') {
    loading(1, t('aadhaar_probe'));
    const res = await probeAadhaarFaceRD();
    if (!res.available) toast(t('aadhaar_unavailable'), 'info', 5000);
  }
  st.authMethod = 'face_id';

  const video = h('video', { playsinline: true, muted: true });
  const canvas = h('canvas');
  const status = h('div', { class: 'status' }, t('face_loading'));
  const scanner = new FaceScanner(video, canvas);
  show(1, ...title(t('face_title'), t('face_sub')),
    h('div', { class: 'camera' }, video, canvas, h('div', { class: 'oval' }), status),
    h('div', { class: 'q-nav' }, backBtn(screenIdentify),
      h('span', { class: 'small muted' }, mode === 'aadhaar' ? 'Fallback: Aadhaar FaceRD unavailable' : '')));
  cleanup = () => scanner.stop();

  try {
    await Promise.all([scanner.start(), loadFaceModels()]);
  } catch (e) {
    status.textContent = e.name === 'NotAllowedError' ? t('camera_denied') : e.message;
    return;
  }
  try {
    const embedding = await scanner.scan((s) => (status.textContent = t(`face_${s}`)));
    scanner.stop();
    status.textContent = t('face_matching');
    st.embedding = embedding;
    const sb = await db();
    const rows = must(await sb.rpc('match_face', { query: toVectorLiteral(embedding), max_distance: MATCH_THRESHOLD }));
    if (rows?.length) screenConfirm(rows[0]);
    else screenRegister({});
  } catch (e) {
    if (e.message === 'Scan cancelled') return;
    status.textContent = e.message;
    app.querySelector('.q-nav').append(h('button', { class: 'btn btn-primary', onclick: () => screenFace('face') }, t('retry')));
  }
}

function screenConfirm(p) {
  show(1, ...title(t('is_this_you')),
    h('div', { class: 'card card-pad center stack', style: 'margin-top:18px' },
      h('div', { style: 'font-size:54px' }, '🙏'),
      h('h2', { style: 'font-size:28px' }, p.full_name),
      h('p', { class: 'muted' }, [p.age && `${p.age} y`, p.gender, p.abha_id && `ABHA ${p.abha_id}`].filter(Boolean).join(' · ')),
      p.distance != null && h('p', { class: 'small muted' }, `Face match confidence ${Math.round((1 - p.distance) * 100)}%`)),
    h('div', { class: 'q-nav' },
      h('button', { class: 'btn', onclick: () => screenRegister(st.authMethod === 'abha' ? { abha_id: p.abha_id } : {}) }, t('not_me')),
      h('button', { class: 'btn btn-primary btn-lg', onclick: () => loggedIn(p) }, t('yes_me'))));
}

function screenRegister(prefill) {
  const f = {
    name: h('input', { class: 'input', autocomplete: 'name' }),
    age: h('input', { class: 'input', type: 'number', min: 0, max: 120, inputmode: 'numeric' }),
    phone: h('input', { class: 'input', type: 'tel', inputmode: 'tel' }),
    abha: h('input', { class: 'input', value: prefill.abha_id ?? '', placeholder: '91-1234-5678-9012' }),
  };
  let gender = null;
  const gBtns = ['male', 'female', 'other'].map((g) => h('button', {
    class: 'choice', type: 'button',
    onclick: (e) => { gender = g; gBtns.forEach((b) => b.classList.toggle('sel', b === e.currentTarget)); },
  }, t(g)));

  const save = async (btn) => {
    const age = parseInt(f.age.value, 10);
    if (!f.name.value.trim() || Number.isNaN(age) || !gender) return toast(`${t('name')}, ${t('age')}, ${t('gender')}`, 'error');
    const abha = f.abha.value.trim() ? normaliseAbha(f.abha.value) : null;
    if (f.abha.value.trim() && !abha) return toast(t('abha_hint'), 'error');
    btn.disabled = true;
    const row = {
      id: crypto.randomUUID(),
      full_name: f.name.value.trim(), age, gender,
      phone: f.phone.value.trim() || null,
      abha_id: abha,
      preferred_language: st.lang,
      auth_method: st.authMethod ?? 'face_id',
      face_embedding: st.embedding ? toVectorLiteral(st.embedding) : null,
    };
    try {
      const sb = await db();
      must(await sb.from('patients').insert(row)); // no RETURNING: the embedding column is not client-readable
      delete row.face_embedding;
      loggedIn(row);
    } catch (e) {
      btn.disabled = false;
      fail(e.message.includes('abha_id') ? new Error('This ABHA number is already registered.') : e);
    }
  };

  show(1, ...title(t('reg_title'), t('reg_sub')),
    h('div', { class: 'card card-pad stack', style: 'margin-top:18px' },
      h('label', { class: 'field' }, t('name'), f.name),
      h('div', { class: 'grid-2' }, h('label', { class: 'field' }, t('age'), f.age), h('label', { class: 'field' }, t('phone'), f.phone)),
      h('div', { class: 'field' }, t('gender'), h('div', { class: 'choice-grid', style: 'margin-top:0;grid-template-columns:repeat(3,1fr)' }, gBtns)),
      h('label', { class: 'field' }, t('abha_optional'), f.abha),
      st.embedding && h('p', { class: 'small muted' }, '🔒 Your face template is saved securely so you can check in with just your face next time.')),
    h('div', { class: 'q-nav' }, backBtn(screenIdentify),
      h('button', { class: 'btn btn-primary btn-lg', onclick: (e) => save(e.currentTarget) }, t('continue'))));
  f.name.focus();
}

async function loggedIn(p) {
  st.patient = p;
  if (p.preferred_language !== st.lang) {
    db().then((sb) => sb.from('patients').update({ preferred_language: st.lang }).eq('id', p.id)).catch(() => {});
  }
  toast(`🙏 ${p.full_name}`, 'ok');
  screenSystem();
}

// ---- 3. System + complaint ---------------------------------------------------------------------
function screenSystem() {
  const opt = (key, ico) => h('button', { class: 'choice', onclick: () => { st.system = key; screenComplaint(); } },
    h('span', { class: 'emoji' }, ico), t(key), h('small', {}, t(`${key}_desc`)));
  show(2, ...title(t('system_title')),
    h('div', { class: 'choice-grid', style: 'grid-template-columns:repeat(auto-fill,minmax(160px,1fr))' },
      opt('allopathic', '🩺'), opt('ayurvedic', '🌿'), opt('integrative', '🤝'), opt('auto', '🤔')));
}

function screenComplaint(tab = 'speak') {
  const tabs = ['speak', 'tap', 'type'].map((k) => h('button', { class: k === tab ? 'on' : '', onclick: () => screenComplaint(k) }, t(`tab_${k}`)));
  let body;

  if (tab === 'speak') {
    const level = h('i');
    const hint = h('p', { class: 'muted', style: 'font-weight:600' }, t('tap_to_speak'));
    const timer = h('span', { class: 'small muted' }, '');
    const rec = new VoiceRecorder({
      maxSeconds: 90,
      onLevel: (v, s) => { level.style.width = `${v * 100}%`; timer.textContent = `${Math.floor(s)}s / 90s`; },
      onAutoStop: () => mic.click(),
    });
    const mic = h('button', { class: 'mic', 'aria-label': 'Record' }, '🎙️');
    mic.onclick = async () => {
      if (!mic.classList.contains('rec')) {
        try { await rec.start(); } catch { return toast('Microphone permission is needed.', 'error'); }
        mic.classList.add('rec'); mic.textContent = '■'; hint.textContent = t('recording');
      } else {
        mic.disabled = true;
        let audio;
        try { audio = await rec.stop(); } catch (e) { fail(e); return screenComplaint('speak'); }
        if (audio.seconds < 1.2) { toast('Too short — please speak a little longer', 'error'); return screenComplaint('speak'); }
        runAnalysis({ audio, mode: 'voice' });
      }
    };
    cleanup = () => rec.cancel();
    body = h('div', { class: 'mic-wrap' }, mic, hint, h('div', { class: 'level' }, level), timer);
  } else if (tab === 'tap') {
    body = h('div', {},
      h('p', { class: 'muted', style: 'margin-top:14px;font-weight:600' }, t('tap_hint')),
      h('div', { class: 'choice-grid', style: 'grid-template-columns:repeat(auto-fill,minmax(120px,1fr))' },
        SYMPTOMS.map((s) => h('button', {
          class: `choice ${st.tapped.has(s.key) ? 'sel' : ''}`,
          onclick: (e) => { st.tapped.has(s.key) ? st.tapped.delete(s.key) : st.tapped.add(s.key); e.currentTarget.classList.toggle('sel'); },
        }, h('span', { class: 'emoji' }, s.icon), h('small', { style: 'color:inherit;font-weight:600' }, qt(`sym.${s.key}`))))),
      h('div', { class: 'q-nav' }, h('span'), h('button', {
        class: 'btn btn-primary btn-lg',
        onclick: () => st.tapped.size ? runAnalysis({ mode: 'icons' }) : toast(t('tap_hint'), 'error'),
      }, t('continue'))));
  } else {
    const ta = h('textarea', { class: 'input', rows: 5, placeholder: t('type_hint') }, st.typedText);
    body = h('div', { style: 'margin-top:14px' }, ta,
      h('div', { class: 'q-nav' }, h('span'), h('button', {
        class: 'btn btn-primary btn-lg',
        onclick: () => { st.typedText = ta.value.trim(); st.typedText ? runAnalysis({ mode: 'text' }) : ta.focus(); },
      }, t('continue'))));
  }
  show(2, ...title(t('complaint_title'), t('complaint_sub')), h('div', { class: 'tabs' }, tabs), body,
    tab === 'speak' && h('div', { class: 'q-nav' }, backBtn(screenSystem)));
}

async function runAnalysis({ audio, mode }) {
  loading(2, t('analysing'));
  const p = st.patient;
  try {
    const c = await analyzeComplaint({
      audio, lang: st.lang, age: p.age, gender: p.gender,
      text: mode === 'text' ? st.typedText : '',
      tapped: [...st.tapped].map((k) => SYMPTOMS.find((s) => s.key === k).label),
    });
    st.complaint = c;
    st.inputMode = mode;
    if (st.system === 'auto') { st.system = c.suggested_system; st.systemSuggested = true; }
    st.engine = {
      system: st.system, age: p.age, gender: p.gender, answers: {},
      symptomKeys: new Set([...(c.symptom_keys ?? []), ...st.tapped]),
    };
    st.history = [];
    await upsertIntake();
    screenReview();
  } catch (e) { fail(e, () => screenComplaint(mode === 'voice' ? 'speak' : mode === 'icons' ? 'tap' : 'type')); }
}

/** Merge rule-based and Gemini triage; push to Supabase so the doctor's queue updates live. */
function recomputeTriage() {
  const rules = ruleTriage(st.engine, st.complaint?.transcript_english ?? '');
  const aiFlags = (st.complaint?.red_flags ?? []).map((f) => ({ flag: f, level: st.complaint.triage_level === 'red' ? 'red' : 'amber', source: 'gemini' }));
  const level = worstLevel(rules.level, st.complaint?.triage_level);
  const before = st.triage.level;
  st.triage = { level, flags: [...rules.flags, ...aiFlags] };
  return level === 'red' && before !== 'red';
}

async function upsertIntake(extra = {}) {
  recomputeTriage();
  const c = st.complaint;
  const row = {
    patient_id: st.patient.id,
    medical_system: st.system,
    language: st.lang,
    input_mode: st.inputMode,
    transcript_original: c?.transcript_original ?? null,
    transcript_english: c?.transcript_english ?? null,
    symptoms: c?.symptoms ?? [],
    answers: st.engine?.answers ?? {},
    triage_level: st.triage.level,
    red_flags: st.triage.flags,
    ...extra,
  };
  const sb = await db();
  if (!st.intake) st.intake = must(await sb.from('intakes').insert(row).select('id, token_no').single());
  else must(await sb.from('intakes').update(row).eq('id', st.intake.id));
}

function urgentBanner() {
  return st.triage.level === 'red' && h('div', { class: 'alert-banner' }, h('span', { class: 'big' }, '🚨'),
    h('div', {}, h('div', {}, t('urgent_title')), h('div', { class: 'small', style: 'font-weight:500' }, t('urgent_body'))));
}

function screenReview() {
  const c = st.complaint;
  const sysSel = h('select', { class: 'input', style: 'width:auto;padding:6px 10px;font-size:14px' },
    ['allopathic', 'ayurvedic', 'integrative'].map((k) => h('option', { value: k, selected: k === st.system }, t(k))));
  sysSel.onchange = () => { st.system = st.engine.system = sysSel.value; st.systemSuggested = false; };
  show(2, urgentBanner(), ...title(t('review_title')),
    h('div', { class: 'echo stack', style: 'margin-top:18px' },
      h('div', { class: 'row' }, h('span', { class: 'quote', style: 'flex:1' }, c.patient_echo),
        h('button', { class: 'btn btn-ghost icon-btn', title: t('listen'), onclick: () => speak(c.patient_echo, bcp()) }, '🔊')),
      st.inputMode === 'voice' && h('p', { class: 'small' }, h('b', {}, `${t('you_said')}: `), `“${c.transcript_original}”`),
      h('div', { class: 'row' }, (c.symptoms ?? []).map((s) => h('span', { class: 'chip' }, s.name)))),
    h('div', { class: 'row', style: 'margin-top:14px' }, h('b', {}, `${t('consult_type')}:`), sysSel,
      st.systemSuggested && h('span', { class: 'small muted' }, `✨ ${t('suggested')}`)),
    h('div', { class: 'q-nav' },
      h('button', { class: 'btn', onclick: () => screenComplaint() }, `🎙️ ${t('record_again')}`),
      h('button', { class: 'btn btn-primary btn-lg', onclick: async () => { await st.qtReady; screenQuestion(); } }, t('looks_right'))));
}

// ---- 4. Deterministic follow-up questions ------------------------------------------------------
function answer(q, value) {
  st.engine.answers[q.id] = value;
  st.history.push(q.id);
  syncSymptomKeys(st.engine);
  const escalated = recomputeTriage();
  if (escalated) toast(`🚨 ${t('urgent_title')}`, 'alert', 6000);
  // Persist progress in the background (serialised so writes land in order);
  // a red-flag escalation reaches the doctor's live queue immediately.
  syncChain = syncChain.then(() => upsertIntake()).catch((e) => console.warn('intake sync failed', e));
  screenQuestion();
}

function screenQuestion() {
  const q = nextQuestion(st.engine);
  if (!q) return screenDocs();
  const { done, total } = progress(st.engine);
  const text = qt(`q.${q.id}`);
  const optLabel = (v) => qt(`q.${q.id}.${v}`);
  let body, canNext = false, getValue = () => null;

  if (q.type === 'single') {
    body = h('div', { class: 'option-list' }, q.options.map(([v]) => h('button', { class: 'choice', onclick: () => answer(q, v) }, optLabel(v))));
  } else if (q.type === 'multi') {
    const sel = new Set();
    const btns = q.options.map(([v]) => h('button', {
      class: 'choice',
      onclick: (e) => {
        if (sel.has(v)) sel.delete(v);
        else {
          if (v === q.exclusive) sel.clear(); else sel.delete(q.exclusive);
          sel.add(v);
        }
        btns.forEach((b, i) => b.classList.toggle('sel', sel.has(q.options[i][0])));
      },
    }, optLabel(v)));
    body = h('div', { class: 'option-list' }, btns);
    canNext = true;
    getValue = () => (sel.size ? [...sel] : undefined);
  } else if (q.type === 'scale') {
    const color = (n) => `hsl(${120 - n * 12}, 62%, 42%)`;
    body = h('div', { class: 'scale' }, Array.from({ length: 11 }, (_, n) => h('button', {
      onmouseenter: (e) => { e.currentTarget.style.borderColor = color(n); },
      onmouseleave: (e) => { e.currentTarget.style.borderColor = ''; },
      onclick: (e) => { e.currentTarget.classList.add('sel'); e.currentTarget.style.background = color(n); setTimeout(() => answer(q, n), 150); },
    }, n)));
  } else if (q.type === 'number') {
    const inp = h('input', { class: 'input', type: 'number', min: q.min, max: q.max, inputmode: 'decimal', style: 'font-size:24px;max-width:220px' });
    body = h('div', { class: 'row', style: 'margin-top:18px' }, inp, h('b', {}, q.unit));
    canNext = true;
    getValue = () => {
      const n = parseFloat(inp.value);
      return Number.isFinite(n) && n >= q.min && n <= q.max ? n : undefined;
    };
    setTimeout(() => inp.focus());
  } else {
    const ta = h('textarea', { class: 'input', rows: 3, placeholder: t('type_answer') });
    const mic = h('button', { class: 'btn' }, `🎙️ ${t('speak_answer')}`);
    const rec = new VoiceRecorder({ maxSeconds: 30, onAutoStop: () => mic.click() });
    mic.onclick = async () => {
      if (!mic.classList.contains('btn-danger')) {
        try { await rec.start(); } catch { return toast('Microphone permission is needed.', 'error'); }
        mic.classList.add('btn-danger'); mic.textContent = `■ ${t('recording')}`;
      } else {
        mic.disabled = true; mic.textContent = t('reading');
        try {
          const r = await transcribeAnswer({ audio: await rec.stop(), lang: st.lang, question: q.text });
          if (!r) throw new Error(t('error_generic'));
          ta.value = st.lang === 'en' ? r.english : `${r.original}\n(${r.english})`;
        } catch (e) { fail(e); }
        mic.disabled = false; mic.classList.remove('btn-danger'); mic.textContent = `🎙️ ${t('speak_answer')}`;
      }
    };
    cleanup = () => rec.cancel();
    body = h('div', { class: 'stack', style: 'margin-top:18px' }, ta, h('div', {}, mic));
    canNext = true;
    getValue = () => ta.value.trim() || undefined;
  }

  const back = () => {
    const prev = st.history.pop();
    if (!prev) return screenReview();
    delete st.engine.answers[prev];
    screenQuestion();
  };
  const next = () => {
    const v = getValue();
    if (v === undefined && !q.optional && q.type !== 'multi') return toast(t('type_answer'), 'error');
    if (v === undefined && q.type === 'multi') return toast('Please choose at least one', 'error');
    answer(q, v ?? null);
  };

  show(3, urgentBanner(),
    h('div', { class: 'row', style: 'justify-content:space-between' },
      h('span', { class: 'progress-txt' }, `${t('q_progress')} ${done + 1} ${t('of')} ~${total}`),
      q.dasha && h('span', { class: 'chip' }, `🌿 Dashavidha · ${q.dasha}`)),
    h('div', { class: 'card q-card' },
      h('div', { class: 'q-text' }, h('span', {}, text),
        h('button', { class: 'btn btn-ghost icon-btn', title: t('listen'), onclick: () => speak(text, bcp()) || toast('No voice available for this language on this device') }, '🔊')),
      body,
      h('div', { class: 'q-nav' }, backBtn(back),
        h('div', { class: 'row' },
          q.optional && h('button', { class: 'btn btn-ghost', onclick: () => answer(q, null) }, t('skip')),
          canNext && h('button', { class: 'btn btn-primary btn-lg', onclick: next }, t('next'))))));
}

// ---- 5. Prescription / report scan ------------------------------------------------------------
function screenDocs() {
  const list = h('div', { class: 'doc-list' });
  const renderItem = (doc) => {
    const ex = doc.extracted;
    const body = doc.status === 'reading' ? h('div', { class: 'row muted' }, h('div', { class: 'spinner', style: 'width:20px;height:20px;border-width:3px;margin:0' }), t('reading'))
      : doc.status === 'error' ? h('p', { style: 'color:var(--red)' }, t('read_failed'))
      : h('div', {},
        h('b', {}, `${ex.doc_type.replace('_', ' ')} · ${ex.medicines.length} ${t('medicines')} · ${ex.lab_results.length} ${t('tests')}`),
        h('div', { class: 'meds' }, ex.medicines.slice(0, 8).map((m) => h('span', { class: 'chip' }, `${m.name}${m.strength ? ' ' + m.strength : ''}`))),
        ex.lab_results.length > 0 && h('div', { class: 'meds' }, ex.lab_results.slice(0, 6).map((l) => h('span', { class: 'chip' }, `${l.test}: ${l.value} ${l.unit}`))));
    return h('div', { class: 'card doc-item' },
      doc.preview ? h('img', { src: doc.preview, alt: '' }) : h('div', { class: 'center', style: 'font-size:40px' }, '📄'), body);
  };
  const redraw = () => list.replaceChildren(...st.documents.map(renderItem));

  const handle = async (files) => {
    for (const file of files) {
      const doc = { name: file.name, status: 'reading', preview: null };
      st.documents.push(doc);
      redraw();
      try {
        let payload;
        if (file.type === 'application/pdf') {
          if (file.size > 12e6) throw new Error('PDF too large');
          payload = { base64: await blobToBase64(file), mime: 'application/pdf' };
        } else {
          payload = await shrinkImage(file);
          doc.preview = payload.preview;
        }
        doc.extracted = await extractDocument(payload);
        doc.status = 'done';
      } catch (e) {
        console.error(e);
        doc.status = 'error';
      }
      redraw();
    }
  };
  const picker = (capture) => {
    const inp = h('input', { type: 'file', accept: 'image/*,application/pdf', multiple: !capture, capture: capture ? 'environment' : null, hidden: true });
    inp.onchange = () => { handle([...inp.files]); inp.remove(); };
    document.body.append(inp);
    inp.click();
  };

  show(4, urgentBanner(), ...title(t('docs_title'), t('docs_sub')),
    h('div', { class: 'doc-drop', style: 'margin-top:18px' },
      h('div', { style: 'font-size:40px' }, '📸'),
      h('div', { class: 'row', style: 'justify-content:center' },
        h('button', { class: 'btn btn-primary', onclick: () => picker(true) }, `📷 ${t('take_photo')}`),
        h('button', { class: 'btn', onclick: () => picker(false) }, `📁 ${t('upload')}`))),
    list,
    h('div', { class: 'q-nav' },
      backBtn(() => { const prev = st.history.pop(); if (prev) delete st.engine.answers[prev]; screenQuestion(); }),
      h('button', {
        class: 'btn btn-primary btn-lg',
        onclick: () => st.documents.some((d) => d.status === 'reading') ? toast(t('reading')) : finish(),
      }, st.documents.length ? t('finish') : `${t('skip')} → ${t('finish')}`)));
  redraw();
}

// ---- 6. Summary + token -----------------------------------------------------------------------
async function finish() {
  loading(5, t('finishing'));
  const ayush = st.system === 'allopathic' ? null : computeAyush(st.engine);
  // Only the structured extraction is kept; photos never leave this device (DPDP: no raw media retained).
  const documents = st.documents.filter((d) => d.status === 'done').map((d) => ({ name: d.name, extracted: d.extracted }));
  await syncChain;

  let summary = null;
  try {
    const intakeLike = {
      medical_system: st.system, language: st.lang, input_mode: st.inputMode,
      transcript_original: st.complaint.transcript_original, transcript_english: st.complaint.transcript_english,
      symptoms: st.complaint.symptoms, answers: st.engine.answers, red_flags: st.triage.flags, ayush, documents,
    };
    summary = await generateSummary(buildCaseContext(st.patient, intakeLike));
  } catch (e) {
    console.error(e);
    toast('AI summary failed — the doctor will see your raw answers.', 'error');
  }

  const level = worstLevel(st.triage.level, summary?.triage_level);
  try {
    await upsertIntake({ status: 'waiting', ayush, documents, summary, triage_level: level });
    const sb = await db();
    const queue = must(await sb.from('intakes').select('id').eq('status', 'waiting').order('triage_rank').order('created_at'));
    st.documents = []; // purge previews from memory
    screenDone(Math.max(0, queue.findIndex((r) => r.id === st.intake.id)), summary?.patient_message);
  } catch (e) {
    fail(e, () => show(5, h('div', { class: 'center stack' }, h('p', {}, t('error_generic')),
      h('button', { class: 'btn btn-primary', onclick: finish }, t('retry')))));
  }
}

function screenDone(ahead, message) {
  show(5,
    h('div', { class: 'card card-pad center stack', style: 'margin-top:10px;padding:34px 24px' },
      h('div', { style: 'font-size:48px' }, '✅'),
      h('h1', { class: 'screen-title' }, t('done_title')),
      h('div', {}, h('div', { class: 'eyebrow' }, t('your_token')), h('div', { class: 'token' }, tokenLabel(st.intake.token_no))),
      h('p', { style: 'font-size:18px;font-weight:600' }, ahead === 0 ? t('next_in_line') : `${ahead} ${t('ahead')}`),
      message && h('p', { class: 'echo' }, message),
      h('p', { class: 'muted' }, t('done_note'))),
    urgentBanner(),
    h('div', { class: 'center', style: 'margin-top:18px' }, h('button', { class: 'btn', onclick: screenLanguage }, t('new_checkin'))));
  const timer = setTimeout(screenLanguage, 90_000); // kiosk auto-reset
  cleanup = () => clearTimeout(timer);
}

// ---- boot -------------------------------------------------------------------------------------
$('#lang-btn').onclick = () => confirm('Start over in a different language?') && screenLanguage();
const net = () => { $('#net-pill').hidden = navigator.onLine; };
addEventListener('online', net);
addEventListener('offline', net);
net();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
screenLanguage();
