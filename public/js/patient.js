// Patient check-in — the SIH26047 end-to-end journey:
// 1 Identify   language -> ABHA number / Aadhaar face authentication (UIDAI FaceRD, demo) / quick demo login / ID + password
//              -> audio-guided granular consent
// 2 Converse   voice / tap / type complaint -> deterministic history engine (SOCRATES, ROS, past, drug, family,
//              personal, Ayurvedic core for everyone + full Dashavidha for Ayurveda visits) -> AI adaptive follow-ups.
//              Every question can be answered by speaking OR tapping. Red flags escalate the doctor's live queue.
// 3 Scan       prescriptions, lab reports, discharge summaries -> AI document reading -> health-record vault (with consent)
// 4 Summarize  AI case summary -> patient confirms a recap in their own language (audio) + sees their Ayurveda
//              snapshot (Prakriti, Agni) -> doctor queue
import { $, $$, h, db, must, toast, shrinkImage, blobToBase64, tokenLabel, LANGUAGES, isoDateOrNull, initA11y } from './core.js';
import { FaceScanner, loadFaceModels, toVectorLiteral, MATCH_THRESHOLD } from './face.js';
import { VoiceRecorder, speak, stopSpeaking, prefetchSpeech } from './audio.js';
import { SYSTEMS, SYSTEM_ORDER } from './ayush.js';
import {
  SYMPTOMS, nextQuestion, progress, syncSymptomKeys, questionStrings, sectionOf,
  ruleTriage, worstLevel, computeAyush, answersForDoctor, optionLabel, DASHA_LABEL,
} from './questions.js';
import {
  analyzeComplaint, transcribeAnswer, translateStrings, extractDocument, generateSummary, buildCaseContext,
  matchSpokenAnswer, generateFollowUps,
} from './ai.js';

const PATIENT_COLS = 'id, full_name, age, gender, phone, abha_id, preferred_language, auth_method, login_id';

const UI = {
  welcome_title: 'Namaste! Let’s get you checked in',
  welcome_sub: 'Choose the language you are most comfortable with.',
  preparing: 'Preparing Nidan in your language…',
  id_title: 'How would you like to check in?',
  id_sub: 'No OTP or paperwork needed.',
  abha: 'ABHA number', abha_desc: 'Type your Ayushman Bharat Health Account number',
  aadhaar_face: 'Aadhaar face authentication', aadhaar_face_desc: 'Verify with a quick face scan (UIDAI FaceRD)',
  aadhaar_probe: 'Connecting to UIDAI FaceRD…',
  face_title: 'Aadhaar face authentication', face_sub: 'Look at the camera and keep your face inside the oval, in good light.',
  face_loading: 'Starting camera…', face_no_face: 'No face found — come a little closer',
  face_liveness: 'Please blink, or turn your head slightly', face_capturing: 'Hold still and look straight at the camera',
  face_done: 'Face captured ✓', face_matching: 'Verifying…', camera_denied: 'Camera permission is needed for face authentication.',
  face_demo_note: 'Demo mode: the face is verified within Nidan. Live UIDAI verification needs a licensed Aadhaar authentication agency.',
  demo_login: 'Quick demo login', demo_login_desc: 'Just enter your name, age and gender to start',
  demo_title: 'Quick demo login', demo_sub: 'Enter a few details and you will be checked in straight away.',
  password_login: 'Patient ID & password', password_login_desc: 'If you created a Nidan login before',
  abha_title: 'Enter your ABHA number',
  abha_hint: '14-digit number on your ABHA card, or your ABHA address (name@abdm)',
  continue: 'Continue', back: 'Back', skip: 'Skip', next: 'Next', retry: 'Try again',
  login_id: 'Patient ID, ABHA or mobile number', password: 'Password', login: 'Log in', login_failed: 'Wrong ID or password',
  is_this_you: 'Is this you?', yes_me: 'Yes, that’s me', not_me: 'No, not me',
  reg_title: 'Tell us about yourself', reg_sub: 'We could not find your record. This takes 30 seconds.',
  name: 'Full name', age: 'Age', gender: 'Gender', male: 'Male', female: 'Female', other: 'Other',
  phone: 'Mobile number (optional)', abha_optional: 'ABHA number (optional)',
  consent_title: 'Your permission',
  consent_sub: 'Please read or listen. You can change this later in your health record.',
  consent_explain: 'Nidan will record what you tell us about your health today and show it to your doctor. Your photos are not kept unless you agree to save them in your health record. You can take back your permission at any time from your health record page or at the counter.',
  consent_history: 'Record my symptoms and answers for today’s visit',
  consent_share: 'Share my summary with the hospital doctor and the hospital record system',
  consent_store: 'Save my prescriptions and reports in my Nidan health record for future visits',
  consent_abha: 'Link this visit to my ABHA health record',
  required: 'Required', optional: 'Optional', agree: 'I agree, continue', decline: 'I do not agree',
  consent_declined: 'Without permission we cannot record your history. Please visit the registration counter.',
  system_title: 'Which AYUSH treatment would you like today?',
  system_sub: 'Every visit includes a short AYUSH check of your digestion, sleep and daily routine.',
  ayurvedic: 'Ayurveda', ayurvedic_desc: 'Dashavidha Pariksha, Prakriti and Agni',
  unani: 'Unani', unani_desc: 'Mizaj (temperament) and the six essentials of health',
  siddha: 'Siddha', siddha_desc: 'Udal Thathuvam and Envagai Thervu',
  homoeopathy: 'Homoeopathy', homoeopathy_desc: 'Your mind, general nature and what makes you better or worse',
  yoga_naturopathy: 'Yoga & Naturopathy', yoga_naturopathy_desc: 'Lifestyle, stress, breathing and natural diet',
  sowa_rigpa: 'Sowa-Rigpa', sowa_rigpa_desc: 'Constitution by rLung, mKhris-pa and Bad-kan',
  integrative: 'AYUSH + modern medicine', integrative_desc: 'Integrated care: Ayurveda with modern medicine',
  allopathic: 'Modern medicine', allopathic_desc: 'Allopathy (MBBS doctor)',
  auto: 'Not sure? Let Nidan suggest after hearing you', auto_desc: '',
  complaint_title: 'What is troubling you today?',
  complaint_sub: 'Speak in your own language. Tell us what you feel, since when, and what makes it better or worse.',
  tab_speak: 'Speak', tab_tap: 'Tap symptoms', tab_type: 'Type',
  tap_to_speak: 'Tap the mic and start speaking', recording: 'Listening… tap again to stop',
  tap_hint: 'Tap everything you are feeling', type_hint: 'Describe your problem…',
  mic_needed: 'Microphone permission is needed.', too_short: 'Too short — please speak a little longer',
  no_speech: 'We could not hear you. Please speak a little louder and closer to the screen, or tap your symptoms instead.',
  analysing: 'Understanding your symptoms…',
  review_title: 'Did we understand you correctly?', you_said: 'You said',
  looks_right: 'Yes, that’s right', record_again: 'Say it again',
  consult_type: 'Consultation', suggested: 'suggested by Nidan',
  urgent_title: 'You may need urgent care',
  urgent_body: 'The medical team has been alerted and will call you soon. If you feel worse, tell the staff at the counter immediately.',
  q_progress: 'Question', of: 'of', listen: 'Listen', speak_answer: 'Speak answer', type_answer: 'Type your answer…',
  listening: 'Listening… tap to stop', heard: 'Heard', choose_one: 'Please choose at least one',
  not_understood: 'Sorry, I did not understand. Please try again or tap an answer.',
  no_voice: 'No voice available for this language on this device',
  sec_hpi: 'Your illness', sec_ros: 'Other symptoms', sec_past: 'Past illness', sec_drug: 'Medicines & allergy',
  sec_family: 'Family', sec_personal: 'Daily life', sec_ayurveda: 'AYUSH',
  followup_loading: 'Checking if your doctor needs to know anything else…',
  followup_chip: 'Extra question from Nidan',
  docs_title: 'Any old prescriptions, reports or discharge papers?',
  docs_sub: 'Take a photo — Nidan reads the medicines and test results for your doctor.',
  docs_vault_on: 'They will be saved in your health record, as you allowed.',
  docs_vault_off: 'Photos are not stored.',
  take_photo: 'Take photo', upload: 'Upload file', reading: 'Reading…', medicines: 'medicines', tests: 'test results',
  read_failed: 'Could not read this document',
  finish: 'Finish check-in', finishing: 'Preparing your summary for the doctor…',
  recap_title: 'Please check: is this correct?', recap_sub: 'This is what we will tell your doctor.',
  confirm_send: 'Yes, send to doctor', add_correction: 'Correct or add something',
  correction_hint: 'What should we change or add?', update: 'Update summary',
  done_title: 'You are checked in!', your_token: 'Your token',
  ahead: 'patients ahead of you', next_in_line: 'You are next in line',
  done_note: 'Please wait in the waiting area. Your token will be called.',
  create_login_title: 'See your records at home',
  create_login_sub: 'Create a password to open your Nidan health record on any phone.',
  create_login: 'Create login', login_created: 'Login created. Use it on the “My health record” page.',
  open_records: 'Open my health record', new_checkin: 'Start new check-in',
  session_cleared: 'For your privacy, this screen clears itself and your session data has been removed.',
  error_generic: 'Something went wrong. Please try again.',
  step_1: 'Language', step_2: 'Check-in', step_3: 'Your problem', step_4: 'Questions', step_5: 'Reports', step_6: 'Finish',
  step_of: 'Step', help: 'Help', help_title: 'Help is on the way',
  help_body: 'A staff member has been called and will come to you. Please stay here. You can also ask at the counter.',
  close: 'Close', idle_title: 'Are you still there?',
  idle_body: 'For your privacy, this screen will restart soon. Tap the button below to continue.', still_here: 'Yes, continue',
  keys_hint: 'Tip: press the number keys to choose, Enter to continue.',
  ayur_snapshot: 'Your AYUSH health snapshot', ayur_note: 'Your doctor will explain this and guide your diet and routine.',
  prakriti_title: 'Body type', agni_title: 'Digestion', nidra_title: 'Sleep', koshtha_title: 'Bowels',
  mizaj_title: 'Temperament (Mizaj)', thermal_title: 'Hot or cold nature', lifestyle_title: 'Activity and stress',
  mizaj_hm: 'Damvi: warm and moist. Moderation in food and regular exercise keep it balanced.',
  mizaj_hd: 'Safravi: warm and dry. Cooling, moist food and calm keep it balanced.',
  mizaj_cm: 'Balghami: cool and moist. Warm, light food and activity keep it balanced.',
  mizaj_cd: 'Saudavi: cool and dry. Warm, moist food and good rest keep it balanced.',
  dosha_v: 'Vata: light and quick. Warm food, fixed routine and enough rest keep it balanced.',
  dosha_p: 'Pitta: warm and sharp. Cooling food, regular meals and calm keep it balanced.',
  dosha_k: 'Kapha: steady and strong. Light meals and daily activity keep it balanced.',
};
const QSTR = questionStrings();

const fresh = () => ({
  lang: 'en', T: UI, QT: QSTR, qtReady: Promise.resolve(QSTR),
  patient: null, authMethod: null, embedding: null, consent: null,
  system: null, systemSuggested: false,
  intake: null, complaint: null, inputMode: null, typedText: '', tapped: new Set(),
  engine: null, history: [], followups: null, documents: [], triage: { level: 'green', flags: [] },
  draft: null, summary: null,
});
let st = fresh();
let cleanup = null;
let syncChain = Promise.resolve();

const app = $('#app');
const t = (k) => st.T[k] ?? UI[k] ?? k;
const qt = (k) => st.QT[k] ?? QSTR[k] ?? k;
const bcp = () => LANGUAGES.find((l) => l.code === st.lang)?.bcp ?? 'en-IN';

// ---- accessibility: audio guide, large text, high contrast ---------------------------------------
const a11y = initA11y({ onChange: (k, on) => { if (k === 'guide') on ? replayGuide() : stopSpeaking(); } });
let lastGuide = '';
/** Audio-guided mode reads each screen aloud for visually impaired / low-literacy patients. */
function guide(text) {
  lastGuide = text;
  if (a11y.guide && text) speak(text, bcp());
}
const replayGuide = () => lastGuide && speak(lastGuide, bcp());
const listenBtn = (text) => h('button', {
  class: 'btn btn-ghost icon-btn', title: t('listen'), 'aria-label': t('listen'),
  onclick: () => speak(text, bcp()).then((ok) => ok || toast(t('no_voice'))),
}, '🔊');

function show(step, ...nodes) {
  cleanup?.();
  cleanup = null;
  stopSpeaking();
  $$('#steps li').forEach((li, i) => {
    li.classList.toggle('on', i <= step);
    li.classList.toggle('now', i === step);
    li.querySelector('span').textContent = t(`step_${i + 1}`);
    if (i === step) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
  });
  app.replaceChildren(h('div', { class: 'screen' }, ...nodes));
  window.scrollTo(0, 0);
  $('#help-btn span').textContent = t('help');
  // Screen readers: announce the step and move focus to the new heading.
  $('#sr-status').textContent = `${t('step_of')} ${step + 1} / 6: ${t(`step_${step + 1}`)}`;
  const heading = app.querySelector('.screen-title');
  if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
}
const loading = (step, msg) => { show(step, h('div', { class: 'loading', role: 'status' }, h('div', { class: 'spinner' }), msg)); guide(msg); };
const title = (text, sub) => [h('h1', { class: 'screen-title' }, text), sub && h('p', { class: 'screen-sub' }, sub)];
const backBtn = (fn) => h('button', { class: 'btn btn-ghost', onclick: fn }, `← ${t('back')}`);

function fail(err, retry) {
  console.error(err);
  toast(err.message || t('error_generic'), 'error', 6000);
  retry?.();
}

function pickFile({ capture = false, accept = 'image/*,application/pdf', multiple = false }, onFiles) {
  const inp = h('input', { type: 'file', accept, multiple: multiple && !capture, capture: capture ? 'environment' : null, hidden: true });
  inp.onchange = () => { onFiles([...inp.files]); inp.remove(); };
  document.body.append(inp);
  inp.click();
}

// ---- 1. Language -------------------------------------------------------------------------------
function screenLanguage() {
  st = fresh();
  try { sessionStorage.removeItem('nidan_patient'); } catch { /* ignore */ }
  $('#lang-btn').hidden = true;
  show(0, ...title(UI.welcome_title, UI.welcome_sub),
    h('button', {
      class: `a11y-cta ${a11y.guide ? 'on' : ''}`, 'aria-pressed': String(a11y.guide),
      onclick: (e) => {
        $('[data-a11y="guide"]').click(); // toggles the shared preference
        e.currentTarget.classList.toggle('on', a11y.guide);
        e.currentTarget.setAttribute('aria-pressed', String(a11y.guide));
      },
    },
      '🔊 ', h('b', {}, 'Audio guide'), ' · ऑडियो सहायता', h('small', {}, 'For visually impaired / low-literacy patients')),
    h('div', { class: 'choice-grid' }, LANGUAGES.map((l) => h('button', {
      class: 'choice', onclick: () => chooseLanguage(l.code),
    }, h('span', { class: 'big' }, l.native), h('small', {}, l.name)))));
  guide('Namaste. Please choose your language. नमस्ते, कृपया अपनी भाषा चुनें।');
}

async function chooseLanguage(code) {
  st.lang = code;
  const lb = $('#lang-btn');
  lb.hidden = false;
  lb.querySelector('span').textContent = LANGUAGES.find((l) => l.code === code).native;
  loadFaceModels().catch(() => {}); // warm up the face models while the patient reads
  if (code !== 'en') {
    loading(0, UI.preparing);
    st.qtReady = translateStrings(QSTR, code, 'q2').then((r) => (st.QT = r)).catch(() => QSTR);
    try { st.T = await translateStrings(UI, code, 'ui2'); } catch { toast('Translation unavailable — continuing in English', 'error'); }
  }
  screenIdentify();
}

// ---- 2. Identify -------------------------------------------------------------------------------
function screenIdentify() {
  const card = (ico, name, desc, onclick) => h('button', { class: 'auth-card', onclick },
    h('span', { class: 'ico' }, ico), h('span', {}, h('b', {}, name), h('br'), h('span', { class: 'muted' }, desc)));
  show(1, ...title(t('id_title'), t('id_sub')),
    h('div', { class: 'auth-grid' },
      card('🪪', t('abha'), t('abha_desc'), screenAbha),
      card('🔐', t('aadhaar_face'), t('aadhaar_face_desc'), screenFace),
      card('👤', t('demo_login'), t('demo_login_desc'), () => { st.authMethod = 'demo'; screenRegister({}, { demo: true }); }),
      card('🔑', t('password_login'), t('password_login_desc'), screenPasswordLogin)),
    h('div', { class: 'q-nav' }, backBtn(screenLanguage)));
  guide(`${t('id_title')} 1: ${t('abha')}. 2: ${t('aadhaar_face')}. 3: ${t('demo_login')}. 4: ${t('password_login')}.`);
}

function normaliseAbha(v) {
  v = (v ?? '').trim().toLowerCase();
  if (!v) return null;
  if (v.includes('@')) return v;
  const d = v.replace(/\D/g, '');
  return d.length === 14 ? `${d.slice(0, 2)}-${d.slice(2, 6)}-${d.slice(6, 10)}-${d.slice(10)}` : null;
}

async function findByAbha(abha) {
  const sb = await db();
  return must(await sb.from('patients').select(PATIENT_COLS).eq('abha_id', abha).maybeSingle());
}

function screenAbha() {
  const input = h('input', { class: 'input', placeholder: '91-1234-5678-9012', inputmode: 'text', autocomplete: 'off', style: 'font-size:22px;letter-spacing:.04em' });
  const go = async () => {
    const abha = normaliseAbha(input.value);
    if (!abha) return toast(t('abha_hint'), 'error');
    try {
      const found = await findByAbha(abha);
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
  guide(`${t('abha_title')}. ${t('abha_hint')}`);
}

function screenPasswordLogin() {
  const id = h('input', { class: 'input', autocomplete: 'username', placeholder: 'e.g. 9876543210' });
  const pw = h('input', { class: 'input', type: 'password', autocomplete: 'current-password' });
  const go = async (btn) => {
    if (!id.value.trim() || !pw.value) return toast(`${t('login_id')}, ${t('password')}`, 'error');
    btn.disabled = true;
    try {
      const sb = await db();
      const rows = must(await sb.rpc('patient_login', { p_login: id.value, p_password: pw.value }));
      if (!rows?.length) throw new Error(t('login_failed'));
      st.authMethod = 'password';
      loggedIn(rows[0]);
    } catch (e) { btn.disabled = false; fail(e); }
  };
  pw.addEventListener('keydown', (e) => e.key === 'Enter' && go(e.target));
  show(1, ...title(t('password_login'), t('password_login_desc')),
    h('div', { class: 'card card-pad stack', style: 'margin-top:18px' },
      h('label', { class: 'field' }, t('login_id'), id), h('label', { class: 'field' }, t('password'), pw)),
    h('div', { class: 'q-nav' }, backBtn(screenIdentify), h('button', { class: 'btn btn-primary btn-lg', onclick: (e) => go(e.currentTarget) }, t('login'))));
  id.focus();
  guide(`${t('password_login')}. ${t('login_id')}`);
}

/** Aadhaar face authentication (UIDAI FaceRD), demo: on-device face scan with liveness, matched in the database. */
async function screenFace() {
  loading(1, t('aadhaar_probe'));
  await new Promise((r) => setTimeout(r, 900));
  st.authMethod = 'aadhaar_face';
  const video = h('video', { playsinline: true, muted: true });
  const canvas = h('canvas');
  const status = h('div', { class: 'status', role: 'status' }, t('face_loading'));
  const scanner = new FaceScanner(video, canvas);
  show(1, ...title(t('face_title'), t('face_sub')),
    h('div', { class: 'camera' }, video, canvas, h('div', { class: 'oval' }), status),
    h('p', { class: 'small muted', style: 'margin-top:8px' }, t('face_demo_note')),
    h('div', { class: 'q-nav' }, backBtn(screenIdentify)));
  cleanup = () => scanner.stop();
  guide(`${t('face_title')}. ${t('face_sub')}`);

  try {
    await Promise.all([scanner.start(), loadFaceModels()]);
  } catch (e) {
    status.textContent = e.name === 'NotAllowedError' ? t('camera_denied') : t('error_generic');
    return;
  }
  let lastStatus = '';
  try {
    const embedding = await scanner.scan((s) => {
      status.textContent = t(`face_${s}`);
      if (s !== lastStatus && (s === 'liveness' || s === 'capturing')) guide(t(`face_${s}`));
      lastStatus = s;
    });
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
    app.querySelector('.q-nav').append(h('button', { class: 'btn btn-primary', onclick: screenFace }, t('retry')));
  }
}

function screenConfirm(p) {
  show(1, ...title(t('is_this_you')),
    h('div', { class: 'card card-pad center stack', style: 'margin-top:18px' },
      h('div', { style: 'font-size:54px' }, '🙏'),
      h('h2', { style: 'font-size:28px' }, p.full_name),
      h('p', { class: 'muted' }, [p.age && `${p.age} y`, p.gender, p.abha_id && `ABHA ${p.abha_id}`].filter(Boolean).join(' · '))),
    h('div', { class: 'q-nav' },
      h('button', { class: 'btn', onclick: () => screenRegister(st.authMethod === 'abha' ? { abha_id: p.abha_id } : {}) }, t('not_me')),
      h('button', { class: 'btn btn-primary btn-lg', onclick: () => loggedIn(p) }, t('yes_me'))));
  guide(`${t('is_this_you')} ${p.full_name}`);
}

function screenRegister(prefill, { demo = false } = {}) {
  const f = {
    name: h('input', { class: 'input', autocomplete: 'name', value: prefill.full_name ?? '' }),
    age: h('input', { class: 'input', type: 'number', min: 0, max: 120, inputmode: 'numeric', value: prefill.age ?? '' }),
    phone: h('input', { class: 'input', type: 'tel', inputmode: 'tel', value: prefill.phone ?? '' }),
    abha: h('input', { class: 'input', value: prefill.abha_id ?? '', placeholder: '91-1234-5678-9012' }),
  };
  let gender = prefill.gender ?? null;
  const gBtns = ['male', 'female', 'other'].map((g) => h('button', {
    class: `choice ${g === gender ? 'sel' : ''}`, type: 'button',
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
      aadhaar_last4: prefill.aadhaar_last4 ?? null,
      preferred_language: st.lang,
      auth_method: st.authMethod ?? 'abha',
      face_embedding: st.embedding ? toVectorLiteral(st.embedding) : null, // stored server-side, never readable by clients
    };
    try {
      const sb = await db();
      let res = await sb.from('patients').insert(row); // no RETURNING: some columns are not client-readable
      if (res.error?.code === '23514' && row.auth_method === 'demo') {
        // Database created before 'demo' was an allowed login method: store it as a typed-in (password-type) login.
        row.auth_method = 'password';
        res = await sb.from('patients').insert(row);
      }
      must(res);
      delete row.face_embedding;
      loggedIn(row);
    } catch (e) {
      btn.disabled = false;
      fail(e.message.includes('abha_id') ? new Error('This ABHA number is already registered.') : e);
    }
  };

  show(1, ...(demo ? title(t('demo_title'), t('demo_sub')) : title(t('reg_title'), t('reg_sub'))),
    h('div', { class: 'card card-pad stack', style: 'margin-top:18px' },
      h('label', { class: 'field' }, t('name'), f.name),
      h('div', { class: 'grid-2' }, h('label', { class: 'field' }, t('age'), f.age), h('label', { class: 'field' }, t('phone'), f.phone)),
      h('div', { class: 'field' }, t('gender'), h('div', { class: 'choice-grid', style: 'margin-top:0;grid-template-columns:repeat(3,1fr)' }, gBtns)),
      !demo && h('label', { class: 'field' }, t('abha_optional'), f.abha),
      !demo && st.embedding && h('p', { class: 'small muted' }, '🔒 Your face template is saved securely so you can check in with just your face next time.')),
    h('div', { class: 'q-nav' }, backBtn(screenIdentify),
      h('button', { class: 'btn btn-primary btn-lg', onclick: (e) => save(e.currentTarget) }, t('continue'))));
  if (!prefill.full_name) f.name.focus();
  guide(`${demo ? t('demo_title') : t('reg_title')}. ${t('name')}, ${t('age')}, ${t('gender')}.`);
}

function loggedIn(p) {
  st.patient = p;
  if (p.preferred_language !== st.lang) {
    db().then((sb) => sb.from('patients').update({ preferred_language: st.lang }).eq('id', p.id)).catch(() => {});
  }
  try { sessionStorage.setItem('nidan_patient', JSON.stringify(p)); } catch { /* ignore */ }
  toast(`🙏 ${p.full_name}`, 'ok');
  screenConsent();
}

/** Consent-first: granular, audio-explained, stored with the visit, revocable from the health record. */
function screenConsent() {
  const items = [
    { key: 'history', text: t('consent_history'), required: true },
    { key: 'share', text: t('consent_share'), required: true },
    { key: 'store_records', text: t('consent_store'), required: false },
    st.patient.abha_id && { key: 'abha_link', text: t('consent_abha'), required: false },
  ].filter(Boolean);
  const val = Object.fromEntries(items.map((i) => [i.key, true]));
  const rows = items.map((i) => h('label', { class: 'consent-row' },
    h('input', { type: 'checkbox', checked: true, disabled: i.required, onchange: (e) => { val[i.key] = e.target.checked; } }),
    h('span', {}, i.text, h('small', {}, i.required ? t('required') : t('optional')))));

  show(1, ...title(t('consent_title'), t('consent_sub')),
    h('div', { class: 'echo row', style: 'margin-top:16px;align-items:flex-start;flex-wrap:nowrap' },
      h('p', { style: 'flex:1' }, t('consent_explain')), listenBtn(t('consent_explain'))),
    h('div', { class: 'card card-pad stack', style: 'margin-top:14px;gap:6px' }, rows),
    h('div', { class: 'q-nav' },
      h('button', { class: 'btn', onclick: () => { toast(t('consent_declined'), 'error', 7000); guide(t('consent_declined')); setTimeout(screenLanguage, 4000); } }, t('decline')),
      h('button', {
        class: 'btn btn-primary btn-lg',
        onclick: () => { st.consent = { ...val, language: st.lang, version: 'nidan-consent-v1', given_at: new Date().toISOString() }; screenSystem(); },
      }, t('agree'))));
  guide(`${t('consent_title')}. ${t('consent_explain')}`);
}

// ---- 3. System + complaint ---------------------------------------------------------------------
function screenSystem() {
  const opt = (key, i) => h('button', { class: `choice option-system ${key === 'allopathic' ? 'option-modern' : ''}`, onclick: () => { st.system = key; screenComplaint(); } },
    h('span', { class: 'opt-no' }, i + 1), h('span', { class: 'emoji' }, SYSTEMS[key].icon),
    h('span', { class: 'opt-text' }, h('b', {}, t(key)), h('small', {}, t(`${key}_desc`))));
  show(2, ...title(t('system_title'), t('system_sub')),
    h('div', { class: 'option-list system-grid' }, SYSTEM_ORDER.map(opt)),
    h('div', { class: 'q-nav' }, backBtn(screenConsent),
      h('button', { class: 'btn', onclick: () => { st.system = 'auto'; screenComplaint(); } }, `🤔 ${t('auto')}`)));
  guide(`${t('system_title')} ${t('system_sub')} ${SYSTEM_ORDER.map((k, i) => `${i + 1}: ${t(k)}`).join('. ')}. ${t('auto')}.`);
}

function screenComplaint(tab = 'speak') {
  const tabs = ['speak', 'tap', 'type'].map((k) => h('button', { class: k === tab ? 'on' : '', onclick: () => screenComplaint(k) }, t(`tab_${k}`)));
  let body, rec = null;

  if (tab === 'speak') {
    const level = h('i');
    const hint = h('p', { class: 'muted', style: 'font-weight:600' }, t('tap_to_speak'));
    const timer = h('span', { class: 'small muted' }, '');
    const mic = h('button', { class: 'mic', 'aria-label': t('tap_to_speak') }, '🎙️');
    rec = new VoiceRecorder({
      maxSeconds: 60,
      onLevel: (v, s) => { level.style.width = `${v * 100}%`; timer.textContent = `${Math.floor(s)}s / 60s`; },
      onAutoStop: () => mic.click(),
    });
    mic.onclick = async () => {
      if (!mic.classList.contains('rec')) {
        stopSpeaking();
        try { await rec.start(); } catch { return toast(t('mic_needed'), 'error'); }
        mic.classList.add('rec'); mic.textContent = '■'; hint.textContent = t('recording');
      } else {
        mic.disabled = true;
        let audio;
        try { audio = await rec.stop(); } catch (e) { fail(e); return screenComplaint('speak'); }
        if (audio.seconds < 1.2) { toast(t('too_short'), 'error'); return screenComplaint('speak'); }
        if (audio.speechSeconds < 0.6) { toast(t('no_speech'), 'error', 6000); guide(t('no_speech')); return screenComplaint('speak'); }
        runAnalysis({ audio, mode: 'voice' });
      }
    };
    body = h('div', { class: 'mic-wrap' }, mic, hint, h('div', { class: 'level' }, level), timer);
  } else if (tab === 'tap') {
    body = h('div', {},
      h('p', { class: 'muted', style: 'margin-top:14px;font-weight:600' }, t('tap_hint')),
      h('div', { class: 'choice-grid', style: 'grid-template-columns:repeat(auto-fill,minmax(120px,1fr))' },
        SYMPTOMS.map((s) => h('button', {
          class: `choice ${st.tapped.has(s.key) ? 'sel' : ''}`, 'aria-pressed': String(st.tapped.has(s.key)),
          onclick: (e) => {
            st.tapped.has(s.key) ? st.tapped.delete(s.key) : st.tapped.add(s.key);
            e.currentTarget.classList.toggle('sel');
            if (a11y.guide) speak(qt(`sym.${s.key}`), bcp());
          },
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
  if (rec) cleanup = () => rec.cancel();
  guide(tab === 'speak' ? `${t('complaint_title')} ${t('complaint_sub')} ${t('tap_to_speak')}` : t(tab === 'tap' ? 'tap_hint' : 'type_hint'));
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
    // Never accept a complaint the patient did not give: silent / noise-only audio comes back with heard_speech=false.
    if (audio && (c.heard_speech === false || !c.transcript_original?.trim())) {
      toast(t('no_speech'), 'error', 6000);
      guide(t('no_speech'));
      return screenComplaint('speak');
    }
    st.complaint = c;
    st.inputMode = mode;
    if (st.system === 'auto') { st.system = c.suggested_system; st.systemSuggested = true; }
    st.engine = {
      system: st.system, age: p.age, gender: p.gender, answers: {},
      symptomKeys: new Set([...(c.symptom_keys ?? []), ...st.tapped]),
    };
    st.history = [];
    st.followups = null;
    await upsertIntake();
    screenReview();
  } catch (e) { fail(e, () => screenComplaint(mode === 'voice' ? 'speak' : mode === 'icons' ? 'tap' : 'type')); }
}

/** Merge rule-based and AI triage; save so the doctor's queue updates live. */
function recomputeTriage() {
  const rules = ruleTriage(st.engine, st.complaint?.transcript_english ?? '');
  const aiFlags = (st.complaint?.red_flags ?? []).map((f) => ({ flag: f, level: st.complaint.triage_level === 'red' ? 'red' : 'amber', source: 'ai' }));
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
    medical_system: st.dbSystemFallback && !['allopathic', 'ayurvedic', 'integrative'].includes(st.system) ? 'integrative' : st.system,
    language: st.lang,
    input_mode: st.inputMode,
    transcript_original: c?.transcript_original ?? null,
    transcript_english: c?.transcript_english ?? null,
    symptoms: c?.symptoms ?? [],
    answers: { ...(st.engine?.answers ?? {}), _system: st.system },
    triage_level: st.triage.level,
    red_flags: st.triage.flags,
    consent: st.consent,
    ...extra,
  };
  const sb = await db();
  const save = () => (st.intake ? sb.from('intakes').update(row).eq('id', st.intake.id) : sb.from('intakes').insert(row).select('id, token_no').single());
  let res = await save();
  if (res.error?.code === '23514' && /medical_system/.test(res.error.message)) {
    // Database created before all AYUSH systems were allowed: store "integrative"; answers._system keeps the real one.
    st.dbSystemFallback = true;
    row.medical_system = 'integrative';
    res = await save();
  }
  const saved = must(res);
  if (!st.intake) st.intake = saved;
}
const syncInBackground = () => { syncChain = syncChain.then(() => upsertIntake()).catch((e) => console.warn('intake sync failed', e)); };

function urgentBanner() {
  return st.triage.level === 'red' && h('div', { class: 'alert-banner', role: 'alert' }, h('span', { class: 'big' }, '🚨'),
    h('div', {}, h('div', {}, t('urgent_title')), h('div', { class: 'small', style: 'font-weight:500' }, t('urgent_body'))));
}

function screenReview() {
  const c = st.complaint;
  const sysSel = h('select', { class: 'input', style: 'width:auto;padding:6px 10px;font-size:14px' },
    SYSTEM_ORDER.map((k) => h('option', { value: k, selected: k === st.system }, t(k))));
  sysSel.onchange = () => { st.system = st.engine.system = sysSel.value; st.systemSuggested = false; };
  show(2, urgentBanner(), ...title(t('review_title')),
    h('div', { class: 'echo stack', style: 'margin-top:18px' },
      h('div', { class: 'row' }, h('span', { class: 'quote', style: 'flex:1' }, c.patient_echo), listenBtn(c.patient_echo)),
      st.inputMode === 'voice' && h('p', { class: 'small' }, h('b', {}, `${t('you_said')}: `), `“${c.transcript_original}”`),
      h('div', { class: 'row' }, (c.symptoms ?? []).map((s) => h('span', { class: 'chip' }, s.name)))),
    h('div', { class: 'row', style: 'margin-top:14px' }, h('b', {}, `${t('consult_type')}:`), sysSel,
      st.systemSuggested && h('span', { class: 'small muted' }, `✨ ${t('suggested')}`)),
    h('div', { class: 'q-nav' },
      h('button', { class: 'btn', onclick: () => screenComplaint() }, `🎙️ ${t('record_again')}`),
      h('button', { class: 'btn btn-primary btn-lg', onclick: async () => { await st.qtReady; screenQuestion(); } }, t('looks_right'))));
  if (st.triage.level === 'red') guide(`${t('urgent_title')}. ${t('urgent_body')}`);
  else guide(`${t('review_title')} ${c.patient_echo}`);
}

// ---- 4. History interview: every question answerable by tap OR voice ---------------------------

/** Record a spoken answer; the AI maps it onto the question's fixed options. */
function voiceAnswerButton(question, onMatched) {
  const btn = h('button', { class: 'btn voice-btn' }, `🎙️ ${t('speak_answer')}`);
  const rec = new VoiceRecorder({ maxSeconds: 20, onAutoStop: () => btn.click() });
  let busy = false;
  btn.onclick = async () => {
    if (busy) return;
    if (!btn.classList.contains('btn-danger')) {
      stopSpeaking();
      try { await rec.start(); } catch { return toast(t('mic_needed'), 'error'); }
      btn.classList.add('btn-danger');
      btn.textContent = `■ ${t('listening')}`;
      return;
    }
    busy = true;
    btn.disabled = true;
    btn.classList.remove('btn-danger');
    btn.textContent = t('reading');
    try {
      const audio = await rec.stop();
      if (audio.speechSeconds < 0.3) throw new Error(t('no_speech'));
      if (question.type === 'text') {
        const r = await transcribeAnswer({ audio, lang: st.lang, question: question.text });
        if (r.heard_speech === false || !r.original?.trim()) throw new Error(t('no_speech'));
        onMatched({ text: st.lang === 'en' ? r.english : `${r.original}\n(${r.english})` });
      } else {
        const r = await matchSpokenAnswer({ audio, lang: st.lang, question });
        if (!r?.understood) throw new Error(t('not_understood'));
        toast(`${t('heard')}: “${r.transcript}”`, 'ok');
        onMatched(r);
      }
    } catch (e) {
      toast(e.message || t('not_understood'), 'error');
      guide(t('not_understood'));
    }
    busy = false;
    btn.disabled = false;
    btn.textContent = `🎙️ ${t('speak_answer')}`;
  };
  return { btn, cancel: () => rec.cancel() };
}

/**
 * Shared renderer for deterministic and AI follow-up questions.
 * q: { id, type, text (English), options: [[value, englishLabel]], min, max, unit, optional, exclusive }
 */
function renderQuestion({ q, text, label, chip, progressText, onAnswer, onBack }) {
  let body, canNext = false, getValue = () => undefined, applyVoice = () => {};

  if (q.type === 'single') {
    body = h('div', { class: 'option-list' }, q.options.map(([v], i) => h('button', { class: 'choice', onclick: () => onAnswer(v) },
      h('span', { class: 'opt-no' }, i + 1), label(v))));
    applyVoice = (r) => {
      const v = r.values?.find((x) => q.options.some(([k]) => k === x));
      v ? onAnswer(v) : toast(t('not_understood'), 'error');
    };
  } else if (q.type === 'multi') {
    const sel = new Set();
    const btns = q.options.map(([v], i) => h('button', {
      class: 'choice',
      onclick: () => {
        if (sel.has(v)) sel.delete(v);
        else {
          if (v === q.exclusive) sel.clear(); else sel.delete(q.exclusive);
          sel.add(v);
        }
        refresh();
      },
    }, h('span', { class: 'opt-no' }, i + 1), label(v)));
    const refresh = () => btns.forEach((b, i) => { b.classList.toggle('sel', sel.has(q.options[i][0])); b.setAttribute('aria-pressed', String(sel.has(q.options[i][0]))); });
    body = h('div', { class: 'option-list' }, btns);
    canNext = true;
    getValue = () => (sel.size ? [...sel] : undefined);
    applyVoice = (r) => {
      const vals = (r.values ?? []).filter((x) => q.options.some(([k]) => k === x));
      if (!vals.length) return toast(t('not_understood'), 'error');
      sel.clear();
      (vals.includes(q.exclusive) ? [q.exclusive] : vals).forEach((v) => sel.add(v));
      refresh();
    };
  } else if (q.type === 'scale') {
    const color = (n) => `hsl(${120 - n * 12}, 62%, 42%)`;
    const pickScale = (n, btn) => { btn.classList.add('sel'); btn.style.background = color(n); setTimeout(() => onAnswer(n), 150); };
    const btns = Array.from({ length: 11 }, (_, n) => h('button', {
      'aria-label': String(n),
      onmouseenter: (e) => { e.currentTarget.style.borderColor = color(n); },
      onmouseleave: (e) => { e.currentTarget.style.borderColor = ''; },
      onclick: (e) => pickScale(n, e.currentTarget),
    }, n));
    body = h('div', { class: 'scale' }, btns);
    applyVoice = (r) => {
      const n = Math.round(Number(r.number));
      Number.isFinite(n) && n >= q.min && n <= q.max ? pickScale(n, btns[n]) : toast(t('not_understood'), 'error');
    };
  } else if (q.type === 'number') {
    const inp = h('input', { class: 'input', type: 'number', min: q.min, max: q.max, inputmode: 'decimal', style: 'font-size:24px;max-width:220px' });
    body = h('div', { class: 'row', style: 'margin-top:18px' }, inp, h('b', {}, q.unit));
    canNext = true;
    getValue = () => {
      const n = parseFloat(inp.value);
      return Number.isFinite(n) && n >= q.min && n <= q.max ? n : undefined;
    };
    applyVoice = (r) => { if (r.number) inp.value = r.number; };
    setTimeout(() => inp.focus());
  } else {
    const ta = h('textarea', { class: 'input', rows: 3, placeholder: t('type_answer') });
    body = h('div', { style: 'margin-top:18px' }, ta);
    canNext = true;
    getValue = () => ta.value.trim() || undefined;
    applyVoice = (r) => { ta.value = r.text; };
  }

  // Voice matching sees both the English and the translated labels, so any language maps cleanly.
  const voiceQ = {
    ...q,
    text: text === q.text ? q.text : `${q.text} / ${text}`,
    options: q.options?.map(([v, en]) => [v, label(v) === en ? en : `${en} / ${label(v)}`]),
  };
  const voice = voiceAnswerButton(voiceQ, applyVoice);

  const next = () => {
    const v = getValue();
    if (v === undefined && q.type === 'multi') return toast(t('choose_one'), 'error');
    if (v === undefined && !q.optional) return toast(t('type_answer'), 'error');
    onAnswer(v ?? null);
  };

  const spoken = `${text}. ${q.type === 'scale' ? `0 – 10` : (q.options ?? []).map(([v], i) => `${i + 1}: ${label(v)}`).join('. ')}`;
  show(3, urgentBanner(),
    h('div', { class: 'row', style: 'justify-content:space-between' },
      h('span', { class: 'progress-txt' }, progressText), chip && h('span', { class: 'chip' }, chip)),
    h('div', { class: 'card q-card' },
      h('div', { class: 'q-text' }, h('span', {}, text), listenBtn(spoken)),
      body,
      h('div', { class: 'voice-row' }, voice.btn, h('span', { class: 'small muted' }, q.type === 'text' ? '' : t('keys_hint'))),
      h('div', { class: 'q-nav' }, backBtn(onBack),
        h('div', { class: 'row' },
          q.optional && h('button', { class: 'btn btn-ghost', onclick: () => onAnswer(null) }, t('skip')),
          canNext && h('button', { class: 'btn btn-primary btn-lg', onclick: next }, t('next'))))));
  cleanup = () => voice.cancel();
  guide(spoken);
}

function answer(q, value) {
  st.engine.answers[q.id] = value;
  st.history.push(q.id);
  syncSymptomKeys(st.engine);
  if (recomputeTriage()) { toast(`🚨 ${t('urgent_title')}`, 'alert', 6000); }
  // Persist in the background (serialised); a red-flag escalation reaches the doctor's live queue immediately.
  syncInBackground();
  screenQuestion();
}

function screenQuestion() {
  const q = nextQuestion(st.engine);
  if (!q) return screenFollowUps();
  const { done, total } = progress(st.engine);
  const peek = nextQuestion({ ...st.engine, answers: { ...st.engine.answers, [q.id]: 'x' } });
  if (peek) prefetchSpeech(a11y.guide ? `${qt(`q.${peek.id}`)}. ${(peek.options ?? []).map(([v], i) => `${i + 1}: ${qt(`q.${peek.id}.${v}`)}`).join('. ')}` : '');
  renderQuestion({
    q,
    text: qt(`q.${q.id}`),
    label: (v) => qt(`q.${q.id}.${v}`),
    chip: q.dasha ? `🌿 ${t('sec_ayurveda')} · ${qt(`dasha.${q.dasha}`) ?? DASHA_LABEL[q.dasha]}` : t(`sec_${sectionOf(q)}`),
    progressText: `${t('q_progress')} ${done + 1} ${t('of')} ~${total}`,
    onAnswer: (v) => answer(q, v),
    onBack: () => {
      const prev = st.history.pop();
      if (!prev) return screenReview();
      delete st.engine.answers[prev];
      screenQuestion();
    },
  });
}

/** AI adaptive follow-ups: complaint-specific probes the fixed bank did not cover. */
async function screenFollowUps() {
  if (st.followups === null) {
    loading(3, t('followup_loading'));
    try {
      st.followups = await generateFollowUps({
        complaint: { chief_complaint: st.complaint.chief_complaint, symptoms: st.complaint.symptoms, patient_words: st.complaint.transcript_english },
        answers: answersForDoctor(st.engine.answers).map((x) => ({ q: x.question, a: x.answer })),
        lang: st.lang, age: st.patient.age, gender: st.patient.gender,
      });
    } catch (e) {
      console.warn('follow-ups unavailable', e);
      st.followups = [];
    }
    st.engine.answers._ai = [];
  }
  const done = st.engine.answers._ai ?? (st.engine.answers._ai = []);
  const f = st.followups[done.length];
  if (!f) return screenDocs();

  const hasOptions = (f.type === 'single' || f.type === 'multi') && f.options?.length >= 2;
  const q = {
    id: f.id, type: hasOptions ? f.type : 'text', optional: true, text: f.text_en,
    options: hasOptions ? f.options.map((o) => [o.value, o.label_en]) : null,
    exclusive: f.options?.find((o) => /^(none|no)$/.test(o.value) || /^none/i.test(o.label_en))?.value,
  };
  const local = (v) => f.options?.find((o) => o.value === v)?.label || optionLabel(q, v);
  renderQuestion({
    q, text: f.text || f.text_en, label: local,
    chip: `✨ ${t('followup_chip')}`,
    progressText: `${done.length + 1} / ${st.followups.length}`,
    onAnswer: (v) => {
      const english = v == null ? null : Array.isArray(v) ? v.map((x) => optionLabel(q, x)).join(', ') : q.options ? optionLabel(q, v) : String(v);
      done.push({ id: f.id, question: f.text_en, answer: english, why: f.why });
      syncInBackground();
      screenFollowUps();
    },
    onBack: () => {
      if (done.length) { done.pop(); return screenFollowUps(); }
      const prev = st.history.pop();
      if (prev) delete st.engine.answers[prev];
      screenQuestion();
    },
  });
}

// ---- 5. Prescription / report / discharge-summary scan ----------------------------------------
function screenDocs() {
  const list = h('div', { class: 'doc-list' });
  const renderItem = (doc) => {
    const ex = doc.extracted;
    const body = doc.status === 'reading' ? h('div', { class: 'row muted' }, h('div', { class: 'spinner', style: 'width:20px;height:20px;border-width:3px;margin:0' }), t('reading'))
      : doc.status === 'error' ? h('p', { style: 'color:var(--red)' }, t('read_failed'))
      : h('div', {},
        h('b', {}, ex.title || ex.doc_type.replace('_', ' ')),
        h('p', { class: 'small muted' }, [isoDateOrNull(ex.date), `${ex.medicines.length} ${t('medicines')}`, `${ex.lab_results.length} ${t('tests')}`].filter(Boolean).join(' · ')),
        h('div', { class: 'meds' }, ex.medicines.slice(0, 8).map((m) => h('span', { class: 'chip' }, `${m.name}${m.strength ? ' ' + m.strength : ''}`))),
        ex.lab_results.length > 0 && h('div', { class: 'meds' }, ex.lab_results.slice(0, 6).map((l) => h('span', { class: `chip ${l.flag === 'high' || l.flag === 'low' ? 'chip-warn' : ''}` }, `${l.test}: ${l.value} ${l.unit}`))));
    return h('div', { class: 'card doc-item' },
      doc.preview ? h('img', { src: doc.preview, alt: '' }) : h('div', { class: 'center', style: 'font-size:40px' }, '📄'), body);
  };
  const redraw = () => list.replaceChildren(...st.documents.map(renderItem));

  const handle = async (files) => {
    for (const file of files) {
      const doc = { name: file.name, status: 'reading', preview: null, thumb: null };
      st.documents.push(doc);
      redraw();
      try {
        let payload;
        if (file.type === 'application/pdf') {
          // Serverless request bodies cap out around 4.5 MB once base64-encoded.
          if (file.size > 2.5e6) throw new Error('PDF too large — please photograph the page instead');
          payload = { base64: await blobToBase64(file), mime: 'application/pdf' };
        } else {
          payload = await shrinkImage(file);
          doc.preview = payload.preview;
          doc.thumb = payload.thumb;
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

  const back = () => {
    const ai = st.engine.answers._ai ?? [];
    if (ai.length) { ai.pop(); return screenFollowUps(); }
    const prev = st.history.pop();
    if (prev) delete st.engine.answers[prev];
    screenQuestion();
  };

  const sub = `${t('docs_sub')} ${st.consent?.store_records ? t('docs_vault_on') : t('docs_vault_off')}`;
  show(4, urgentBanner(), ...title(t('docs_title'), sub),
    h('div', { class: 'doc-drop', style: 'margin-top:18px' },
      h('div', { style: 'font-size:40px' }, '📸'),
      h('div', { class: 'row', style: 'justify-content:center' },
        h('button', { class: 'btn btn-primary', onclick: () => pickFile({ capture: true }, handle) }, `📷 ${t('take_photo')}`),
        h('button', { class: 'btn', onclick: () => pickFile({ multiple: true }, handle) }, `📁 ${t('upload')}`))),
    list,
    h('div', { class: 'q-nav' }, backBtn(back),
      h('button', {
        class: 'btn btn-primary btn-lg',
        onclick: () => st.documents.some((d) => d.status === 'reading') ? toast(t('reading')) : finish(),
      }, st.documents.length ? t('finish') : `${t('skip')} → ${t('finish')}`)));
  redraw();
  guide(`${t('docs_title')} ${sub}`);
}

// ---- 6. Summarize -> patient confirms -> route to doctor ----------------------------------------
async function finish() {
  loading(5, t('finishing'));
  const ayush = computeAyush(st.engine); // Ayurvedic core for every visit; full Dashavidha when chosen
  // The visit keeps only structured extraction; photos go to the vault only with consent.
  const documents = st.documents.filter((d) => d.status === 'done').map((d) => ({ name: d.name, extracted: d.extracted }));
  await syncChain;
  let past = [];
  try {
    const sb = await db();
    past = must(await sb.from('medical_records').select('doc_type, doc_date, extracted')
      .eq('patient_id', st.patient.id).order('doc_date', { ascending: true, nullsFirst: true }).limit(20));
  } catch (e) { console.warn('health vault unavailable', e); }
  st.draft = { ayush, documents, past };
  await buildSummary();
  screenRecap();
}

async function buildSummary() {
  const { ayush, documents, past } = st.draft;
  const intakeLike = {
    medical_system: st.system, language: st.lang, input_mode: st.inputMode,
    transcript_original: st.complaint.transcript_original, transcript_english: st.complaint.transcript_english,
    symptoms: st.complaint.symptoms, answers: st.engine.answers, red_flags: st.triage.flags, ayush, documents,
  };
  try {
    st.summary = await generateSummary(buildCaseContext(st.patient, intakeLike, past));
  } catch (e) {
    console.error(e);
    st.summary = null;
    toast('AI summary failed — the doctor will see your raw answers.', 'error');
  }
}

/** Patient-facing AYUSH snapshot in the visit's own system: constitution / Mizaj / generals, then digestion and sleep. */
function ayurSnapshot(ay, answers) {
  if (!ay) return null;
  const opt = (id) => answers?.[id] && qt(`q.${id}.${answers[id]}`);
  const sys = SYSTEMS[ay.system] ?? SYSTEMS.ayurvedic;
  const humourText = (code) => {
    const base = t(`dosha_${code}`);
    return sys.humours ? base.replace(/^\w+(?=:)/, sys.humours['vpk'.indexOf(code)]) : base;
  };
  const rows = [
    ay.prakriti && [`${t('prakriti_title')} (${sys.constitution})`, ay.prakriti.label, (ay.prakriti.dominant ?? []).map(humourText).join(' ')],
    ay.mizaj && [t('mizaj_title'), `${ay.mizaj.label}`, t(`mizaj_${ay.mizaj.code}`)],
    opt('hm_thermal') && [t('thermal_title'), opt('hm_thermal')],
    opt('yn_activity') && [t('lifestyle_title'), [opt('yn_activity'), opt('yn_stress')].filter(Boolean).join(' · ')],
    opt('ay_agni') && [t('agni_title'), opt('ay_agni')],
    opt('ay_bowel') && [t('koshtha_title'), opt('ay_bowel')],
    opt('ay_nidra') && [t('nidra_title'), opt('ay_nidra')],
  ].filter(Boolean);
  if (!rows.length) return null;
  const text = rows.map(([k, v, d]) => `${k}: ${v}. ${d ?? ''}`).join(' ');
  return h('div', { class: 'card card-pad ayur-card' },
    h('div', { class: 'row', style: 'justify-content:space-between;flex-wrap:nowrap' },
      h('b', {}, `🌿 ${t('ayur_snapshot')}`), listenBtn(text)),
    h('dl', { class: 'ayur-list' }, rows.flatMap(([k, v, d]) => [h('dt', {}, k), h('dd', {}, h('b', {}, v), d && h('div', { class: 'small muted' }, d))])),
    h('p', { class: 'small muted' }, t('ayur_note')));
}

/** Bilingual output: the patient hears/reads a recap in their language and confirms before it is sent. */
function screenRecap() {
  const recap = st.summary?.patient_recap;
  if (!recap) return submit();
  show(5, urgentBanner(), ...title(t('recap_title'), t('recap_sub')),
    h('div', { class: 'echo row', style: 'margin-top:18px;align-items:flex-start;flex-wrap:nowrap' },
      h('p', { class: 'quote', style: 'flex:1;white-space:pre-line' }, recap), listenBtn(recap)),
    ayurSnapshot(st.draft?.ayush, st.engine?.answers),
    h('div', { class: 'q-nav' },
      h('button', { class: 'btn', onclick: screenCorrection }, `✏️ ${t('add_correction')}`),
      h('button', { class: 'btn btn-primary btn-lg', onclick: submit }, `✔ ${t('confirm_send')}`)));
  guide(`${t('recap_title')} ${recap}`);
}

function screenCorrection() {
  const q = { id: '_correction', type: 'text', text: t('correction_hint'), optional: false };
  const ta = h('textarea', { class: 'input', rows: 4, placeholder: t('correction_hint') }, st.engine.answers._correction ?? '');
  const voice = voiceAnswerButton(q, (r) => { ta.value = r.text; });
  show(5, ...title(t('add_correction')),
    h('div', { class: 'card q-card stack' }, ta, h('div', {}, voice.btn)),
    h('div', { class: 'q-nav' }, backBtn(screenRecap),
      h('button', {
        class: 'btn btn-primary btn-lg',
        onclick: async () => {
          if (!ta.value.trim()) return ta.focus();
          st.engine.answers._correction = ta.value.trim();
          loading(5, t('finishing'));
          await buildSummary();
          screenRecap();
        },
      }, t('update'))));
  cleanup = () => voice.cancel();
  guide(t('correction_hint'));
}

async function submit() {
  loading(5, t('finishing'));
  const { ayush, documents } = st.draft;
  const summary = st.summary;
  const level = worstLevel(st.triage.level, summary?.triage_level);
  try {
    await upsertIntake({ status: 'waiting', ayush, documents, summary, triage_level: level });
    const sb = await db();
    if (st.consent?.store_records) {
      const records = st.documents.filter((d) => d.status === 'done').map((d) => ({
        patient_id: st.patient.id, intake_id: st.intake.id, source: 'checkin',
        doc_type: d.extracted.doc_type, doc_date: isoDateOrNull(d.extracted.date),
        title: d.extracted.title || d.name, extracted: d.extracted, thumbnail: d.thumb,
      }));
      if (records.length) {
        const { error } = await sb.from('medical_records').insert(records);
        if (error) console.warn('could not save to health vault', error);
      }
    }
    // Same rule as the doctor's queue: only today's waiting visits count (stale ones from earlier days do not).
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const queue = must(await sb.from('intakes').select('id').eq('status', 'waiting').gte('created_at', today.toISOString())
      .order('triage_rank').order('created_at'));
    const hasPassword = await sb.rpc('patient_has_password', { p_patient: st.patient.id }).then((r) => r.data ?? true, () => true);
    const result = {
      ayur: ayurSnapshot(ayush, st.engine?.answers),
      token: st.intake.token_no,
      ahead: Math.max(0, queue.findIndex((r) => r.id === st.intake.id)),
      message: summary?.patient_message,
      hasPassword,
    };
    purgeSession();
    screenDone(result);
  } catch (e) {
    fail(e, () => show(5, h('div', { class: 'center stack' }, h('p', {}, t('error_generic')),
      h('button', { class: 'btn btn-primary', onclick: submit }, t('retry')))));
  }
}

/** Session termination: temporary intake data is cleared from the kiosk as soon as it is submitted. */
function purgeSession() {
  st.documents = [];
  st.embedding = null;
  st.complaint = null;
  st.engine = null;
  st.draft = null;
  st.summary = null;
  st.typedText = '';
  st.tapped = new Set();
}

function createLoginCard(onDone) {
  const p = st.patient;
  const id = h('input', { class: 'input', autocomplete: 'username', value: p.login_id ?? p.phone ?? p.abha_id ?? '' });
  const pw = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', minlength: 6, placeholder: '••••••' });
  const card = h('div', { class: 'card card-pad stack', style: 'margin-top:16px' },
    h('div', {}, h('b', {}, `🔑 ${t('create_login_title')}`), h('p', { class: 'small muted' }, t('create_login_sub'))),
    h('div', { class: 'grid-2' }, h('label', { class: 'field' }, t('login_id'), id), h('label', { class: 'field' }, t('password'), pw)),
    h('div', {}, h('button', {
      class: 'btn btn-primary',
      onclick: async (e) => {
        e.currentTarget.disabled = true;
        try {
          const sb = await db();
          must(await sb.rpc('patient_set_credentials', { p_patient: p.id, p_login: id.value, p_password: pw.value }));
          p.login_id = id.value.trim().toLowerCase();
          toast(t('login_created'), 'ok', 6000);
          card.replaceChildren(h('p', { style: 'font-weight:600' }, `✔ ${t('login_created')}`));
          onDone?.();
        } catch (err) { e.currentTarget.disabled = false; fail(err); }
      },
    }, t('create_login'))));
  return card;
}

function screenDone({ token, ahead, message, hasPassword, ayur }) {
  let timer;
  const resetIn = (ms) => { clearTimeout(timer); timer = setTimeout(screenLanguage, ms); };
  show(5,
    h('div', { class: 'card card-pad center stack', style: 'margin-top:10px;padding:34px 24px' },
      h('div', { style: 'font-size:48px' }, '✅'),
      h('h1', { class: 'screen-title' }, t('done_title')),
      h('div', {}, h('div', { class: 'eyebrow' }, t('your_token')), h('div', { class: 'token' }, tokenLabel(token))),
      h('p', { style: 'font-size:18px;font-weight:600' }, ahead === 0 ? t('next_in_line') : `${ahead} ${t('ahead')}`),
      message && h('div', { class: 'echo row', style: 'flex-wrap:nowrap' }, h('p', { style: 'flex:1' }, message), listenBtn(message)),
      h('p', { class: 'muted' }, t('done_note'))),
    urgentBanner(),
    ayur,
    !hasPassword && createLoginCard(() => resetIn(90_000)),
    h('div', { class: 'row', style: 'justify-content:center;margin-top:18px' },
      h('a', { class: 'btn', href: '/records.html' }, `📁 ${t('open_records')}`),
      h('button', { class: 'btn', onclick: screenLanguage }, t('new_checkin'))),
    h('p', { class: 'center small muted', style: 'margin-top:14px' }, `🔒 ${t('session_cleared')}`));
  resetIn(hasPassword ? 90_000 : 180_000); // kiosk auto-reset
  cleanup = () => clearTimeout(timer);
  guide(`${t('done_title')} ${t('your_token')} ${tokenLabel(token)}. ${message ?? ''} ${t('done_note')}`);
}

// ---- accessibility: help button, number keys, idle privacy reset ---------------------------------
function overlay(icon, heading, body, actions) {
  const box = h('div', { class: 'overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': heading },
    h('div', { class: 'card card-pad overlay-box center stack' },
      h('div', { style: 'font-size:52px' }, icon), h('h2', { class: 'screen-title', tabindex: -1 }, heading),
      h('p', { style: 'font-size:18px' }, body), h('div', { class: 'row', style: 'justify-content:center' }, actions)));
  document.body.append(box);
  box.querySelector('h2').focus();
  return box;
}

$('#help-btn').onclick = () => {
  const box = overlay('🙋', t('help_title'), t('help_body'),
    h('button', { class: 'btn btn-primary btn-lg', onclick: () => { stopSpeaking(); box.remove(); } }, t('close')));
  speak(`${t('help_title')}. ${t('help_body')}`, bcp());
  // Alert the OPD console live (realtime broadcast; nothing is stored).
  db().then((sb) => {
    const ch = sb.channel('nidan-help');
    ch.subscribe((status) => {
      if (status !== 'SUBSCRIBED') return;
      ch.send({ type: 'broadcast', event: 'help', payload: {
        at: new Date().toISOString(), name: st.patient?.full_name ?? null,
        token: st.intake?.token_no ?? null, screen: document.querySelector('.screen-title')?.textContent ?? '',
      } }).finally(() => setTimeout(() => sb.removeChannel(ch), 2000));
    });
  }).catch(() => {});
  // Chime so nearby staff notice the kiosk.
  try {
    const ctx = new AudioContext();
    [0, 0.3].forEach((d) => { const o = ctx.createOscillator(); o.frequency.value = 660; o.connect(ctx.destination); o.start(ctx.currentTime + d); o.stop(ctx.currentTime + d + 0.18); });
  } catch { /* audio blocked */ }
};

// Number keys pick the n-th option; Enter presses the screen's main button. Helps keypad and keyboard users.
addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey || document.querySelector('.overlay')) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
  if (typing) return;
  if (/^[0-9]$/.test(e.key)) {
    const scale = $$('#app .scale button');
    const opts = $$('#app .option-list .choice, #app .choice-grid .choice, #app .auth-grid .auth-card');
    const target = scale.length ? scale[Number(e.key)] : opts[Number(e.key) - 1];
    if (target) { e.preventDefault(); target.click(); }
  } else if (e.key === 'Enter' && document.activeElement?.tagName !== 'BUTTON') {
    const main = $$('#app .q-nav .btn-primary').at(-1);
    if (main) { e.preventDefault(); main.click(); }
  }
});

// Idle privacy reset: after 3 minutes without a touch mid-check-in, ask; restart 30 s later if nobody answers.
let lastActive = Date.now();
['pointerdown', 'keydown', 'input'].forEach((ev) => addEventListener(ev, () => { lastActive = Date.now(); }, { passive: true }));
setInterval(() => {
  const midFlow = st.patient && !document.querySelector('.overlay') && !$('#app .token');
  if (!midFlow || Date.now() - lastActive < 180_000) return;
  let left = 30;
  const count = h('b', {}, left);
  const box = overlay('⏳', t('idle_title'), [t('idle_body'), ' ', count],
    h('button', { class: 'btn btn-primary btn-lg', onclick: () => { clearInterval(timer); lastActive = Date.now(); box.remove(); } }, t('still_here')));
  guide(`${t('idle_title')} ${t('idle_body')}`);
  const timer = setInterval(() => {
    count.textContent = --left;
    if (left <= 0) { clearInterval(timer); box.remove(); screenLanguage(); }
  }, 1000);
}, 10_000);

// ---- boot -------------------------------------------------------------------------------------
$('#lang-btn').onclick = () => confirm('Start over in a different language?') && screenLanguage();
const net = () => { $('#net-pill').hidden = navigator.onLine; };
addEventListener('online', net);
addEventListener('offline', net);
net();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
screenLanguage();
