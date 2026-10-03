// Doctor OPD console: live triage-ordered queue, standard-format case sheet the physician can accept / amend /
// reject, English-Hindi toggle, drug-interaction alerts, chronological medical timeline, AYUSH panel (all six systems) for every
// visit (patient-reported Dashavidha + physician Ashtavidha / Trividha Pariksha and Samprapti), ask-the-case chat,
// sign-off -> FHIR bundle pushed to the HIS outbox.
import { $, $$, h, db, must, toast, timeAgo, tokenLabel, langName, isoDateOrNull } from './core.js';
import { answersForDoctor, SECTIONS } from './questions.js';
import { generateSummary, askAboutCase, buildCaseContext, translateSummary } from './ai.js';
import { buildFhirBundle, downloadJson } from './fhir.js';
import { SYSTEMS, EXAMS, HAS_SAMPRAPTI, SYSTEM_ORDER, systemOf, systemName } from './ayush.js';

const SELECT = '*, patient:patients(id, full_name, age, gender, phone, abha_id, preferred_language, auth_method)';
const AUTH_LABEL = { abha: 'ABHA', aadhaar_face: 'Aadhaar face', face_id: 'Face ID', card_scan: 'Card scan', password: 'Password', demo: 'Demo login' };
const SYSTEM_LABEL = new Proxy({}, { get: (_, k) => systemName(k) });
const STATUS_LABEL = { in_progress: 'Checking in…', waiting: 'Waiting', in_consultation: 'In consultation', completed: 'Completed' };
const REVIEW_LABEL = { draft: 'AI draft — not reviewed', accepted: 'Accepted by doctor', amended: 'Amended by doctor', rejected: 'Rejected by doctor' };

let intakes = new Map();
let selectedId = null;
let tab = 'active';
let editingId = null;
const chats = new Map();        // intake id -> [{role, text}]
const knownLevels = new Map();
const viewLang = new Map();     // intake id -> 'en' | 'hi'
const translated = new Map();   // `${id}:${updated_at}` -> Hindi summary
const histories = new Map();    // patient id -> Promise<{ records, visits }>

const nameInput = $('#doctor-name');
try { nameInput.value = localStorage.getItem('nidan_doctor') ?? ''; } catch { /* storage blocked */ }
nameInput.addEventListener('change', () => { try { localStorage.setItem('nidan_doctor', nameInput.value.trim()); } catch { /* ignore */ } });
const doctorName = () => nameInput.value.trim();

const tri = (level) => h('span', { class: `tri tri-${level}` }, level === 'red' ? '● Red' : level === 'amber' ? '● Amber' : '● Green');
const startOfDay = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.toISOString(); };
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'undated');

// ---- data ------------------------------------------------------------------------------------
async function loadAll() {
  const sb = await db();
  const rows = must(await sb.from('intakes').select(SELECT).gte('created_at', startOfDay()).order('created_at'));
  intakes = new Map(rows.map((r) => [r.id, r]));
  rows.forEach((r) => knownLevels.set(r.id, r.triage_level));
  renderQueue();
}

async function refreshOne(id) {
  const sb = await db();
  const row = must(await sb.from('intakes').select(SELECT).eq('id', id).maybeSingle());
  if (!row) { intakes.delete(id); renderQueue(); return; }
  const prev = knownLevels.get(id);
  if (intakes.get(id)?.status !== row.status) histories.delete(row.patient_id); // new vault docs land on submit
  intakes.set(id, row);
  knownLevels.set(id, row.triage_level);
  renderQueue(row.triage_level === 'red' && prev !== 'red' ? id : null);
  if (row.triage_level === 'red' && prev !== 'red' && row.status !== 'completed') redAlert(row);
  const typing = document.activeElement?.closest?.('.case textarea, .case input');
  if (id === selectedId && !typing && editingId !== id) renderCase();
}

async function subscribe() {
  const sb = await db();
  // Help requests from the check-in kiosk (live broadcast, not stored).
  sb.channel('nidan-help').on('broadcast', { event: 'help' }, ({ payload }) => {
    const who = [payload?.token && tokenLabel(payload.token), payload?.name].filter(Boolean).join(' · ');
    toast(`🙋 Help requested at the check-in kiosk${who ? ` — ${who}` : ''}`, 'alert', 12000);
    try {
      const ctx = new AudioContext();
      [0, 0.2, 0.4].forEach((d) => { const o = ctx.createOscillator(); o.frequency.value = 660; o.connect(ctx.destination); o.start(ctx.currentTime + d); o.stop(ctx.currentTime + d + 0.12); });
    } catch { /* audio blocked until first interaction */ }
  }).subscribe();
  const pill = $('#live-pill');
  sb.channel('opd-queue')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'intakes' }, (p) => refreshOne(p.new?.id ?? p.old?.id))
    .subscribe((status) => {
      const live = status === 'SUBSCRIBED';
      pill.className = `pill ${live ? 'ok' : 'bad'}`;
      pill.lastChild.textContent = live ? 'Live' : status.toLowerCase().replace('_', ' ');
    });
}

function redAlert(row) {
  toast(`🚨 RED FLAG · ${tokenLabel(row.token_no)} ${row.patient?.full_name ?? ''} — ${row.red_flags?.[0]?.flag ?? 'urgent review'}`, 'alert', 9000);
  try {
    const ctx = new AudioContext();
    [0, 0.25, 0.5].forEach((t) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = 880; g.gain.value = 0.15;
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.15);
    });
  } catch { /* audio blocked until first interaction */ }
}

async function update(id, patch) {
  const sb = await db();
  must(await sb.from('intakes').update(patch).eq('id', id));
  Object.assign(intakes.get(id), patch);
}

/** Earlier visits + health-vault documents for the timeline (promise cached per patient). */
function patientHistory(patientId) {
  if (!histories.has(patientId)) {
    histories.set(patientId, (async () => {
      const sb = await db();
      const [records, visits] = await Promise.all([
        sb.from('medical_records').select('id, intake_id, doc_type, doc_date, title, extracted, created_at').eq('patient_id', patientId).then(must).catch(() => []),
        sb.from('intakes').select('id, created_at, summary, final_diagnosis, signed_off_by, status, medical_system')
          .eq('patient_id', patientId).order('created_at').then(must).catch(() => []),
      ]);
      return { records, visits };
    })());
  }
  return histories.get(patientId);
}

// ---- queue -----------------------------------------------------------------------------------
function sortedQueue() {
  const all = [...intakes.values()];
  const active = all.filter((r) => r.status !== 'completed')
    .sort((a, b) => a.triage_rank - b.triage_rank || (a.status === 'in_consultation') - (b.status === 'in_consultation') || new Date(a.created_at) - new Date(b.created_at));
  const done = all.filter((r) => r.status === 'completed').sort((a, b) => new Date(b.signed_off_at) - new Date(a.signed_off_at));
  return { active, done };
}

function renderQueue(freshId = null) {
  const { active, done } = sortedQueue();
  $('#s-wait').textContent = active.filter((r) => r.status === 'waiting').length;
  $('#s-red').textContent = active.filter((r) => r.triage_level === 'red').length;
  $('#s-done').textContent = done.length;
  const list = tab === 'active' ? active : done;
  $('#queue').replaceChildren(...(list.length ? list.map((r) => h('button', {
    class: `q-item ${r.triage_level === 'red' ? 'red' : ''} ${r.id === selectedId ? 'sel' : ''} ${r.id === freshId ? 'fresh' : ''}`,
    onclick: () => { selectedId = r.id; editingId = null; renderQueue(); renderCase(); },
  },
    h('div', { class: 'top' }, h('span', { class: 'tok' }, tokenLabel(r.token_no)), h('span', { class: 'name' }, r.patient?.full_name ?? 'Unknown'), tri(r.triage_level)),
    h('div', { class: 'line' }, r.summary?.one_liner ?? r.summary?.chief_complaint ?? r.transcript_english ?? '—'),
    h('div', { class: 'meta' }, h('span', {}, STATUS_LABEL[r.status]), h('span', {}, SYSTEM_LABEL[systemOf(r)]),
      r.summary?.medication_alerts?.length > 0 && h('span', { style: 'color:var(--amber)' }, '💊⚠'), h('span', {}, `⏱ ${timeAgo(r.created_at)}`)),
  )) : [h('p', { class: 'muted center small', style: 'padding:30px 10px' }, tab === 'active' ? 'No patients waiting. Open the patient check-in on another device to add one.' : 'No completed consultations today.')]));
}

$$('#q-tabs button').forEach((b) => b.addEventListener('click', () => {
  tab = b.dataset.tab;
  $$('#q-tabs button').forEach((x) => x.classList.toggle('on', x === b));
  renderQueue();
}));

// ---- case view -------------------------------------------------------------------------------
const list = (items, empty = 'None reported') => items?.length ? h('ul', {}, items.map((i) => h('li', {}, i))) : h('p', { class: 'muted small' }, empty);
const panel = (titleText, ...children) => h('div', { class: 'card panel' }, h('h3', {}, titleText), ...children);
const aiPanel = (titleText, ...children) => h('div', { class: 'card panel' }, h('h3', {}, titleText, h('span', { class: 'ai-tag' }, 'AI · verify')), ...children);

function doshaBars(mix) {
  if (!mix) return h('p', { class: 'muted small' }, 'Not assessed');
  const colors = { v: '#6d8fd6', p: '#e0833b', k: '#4f9d6b' };
  const names = mix.humours ?? ['Vata', 'Pitta', 'Kapha'];
  return h('div', { class: 'bars' }, h('b', { class: 'small' }, mix.label),
    ...['v', 'p', 'k'].map((d, i) => h('div', { class: 'bar' }, h('span', {}, names[i]),
      h('div', { class: 'track' }, h('div', { class: 'fill', style: `width:${mix.pct[d]}%;background:${colors[d]}` })), h('span', {}, `${mix.pct[d]}%`))));
}

/**
 * Case sheet sections in the standard clinical order required by SIH26047:
 * Chief complaint -> HPI -> Past medical/surgical -> Drug & allergy -> Family -> Personal -> ROS -> Prior investigations.
 * Each entry: [key, title, fields[]] where a field is a summary key holding a string or a string[].
 */
const CASE_SHEET = [
  ['cc', 'Chief complaint', ['chief_complaint']],
  ['hpi', 'History of presenting illness', ['hpi']],
  ['past', 'Past medical & surgical history', ['past_history', 'past_surgical']],
  ['drug', 'Drug & allergy history', ['current_medications', 'allergies']],
  ['family', 'Family history', ['family_history']],
  ['personal', 'Personal history', ['personal_history']],
  ['ros', 'Review of systems', ['ros_positives', 'ros_negatives']],
  ['inv', 'Prior investigations', ['prior_investigations']],
  ['ayu', 'AYUSH assessment', []],
];
const FIELD_LABEL = {
  past_history: 'Medical', past_surgical: 'Surgical / admissions', current_medications: 'Medications', allergies: 'Allergies',
  ros_positives: 'Positive', ros_negatives: 'Negative',
};
// ROS is nested in the schema; flatten for display/editing.
const getField = (s, f) => f === 'ros_positives' ? s.review_of_systems?.positives
  : f === 'ros_negatives' ? s.review_of_systems?.negatives
  : f === 'personal_history' ? (s.personal_history?.length ? s.personal_history : s.social_history) : s[f];

function caseSheet(r, s, docMeds, docLabs) {
  const editing = editingId === r.id;
  const inputs = {};
  const fieldView = (f) => {
    const v = getField(s, f);
    if (editing) {
      const ta = h('textarea', { class: 'input', rows: Array.isArray(v) ? Math.max(2, (v?.length ?? 0) + 1) : 3 },
        Array.isArray(v) || v == null ? (v ?? []).join('\n') : v);
      inputs[f] = { ta, isList: Array.isArray(v) || (v == null && f !== 'chief_complaint' && f !== 'hpi') };
      return h('div', {}, FIELD_LABEL[f] && h('b', { class: 'small' }, FIELD_LABEL[f]), ta, inputs[f].isList && h('span', { class: 'small muted' }, 'one item per line'));
    }
    if (typeof v === 'string') return h('p', { style: f === 'chief_complaint' ? 'font-weight:700' : '' }, v || '—');
    return h('div', {}, FIELD_LABEL[f] && h('b', { class: 'small' }, FIELD_LABEL[f]), list(v, f === 'allergies' ? 'NKDA / not reported' : 'None reported'));
  };

  const extras = {
    hpi: !editing && h('div', {},
      (s.symptoms ?? r.symptoms)?.length > 0 && h('div', { class: 'scroll-x', style: 'margin-top:8px' }, h('table', { class: 't' },
        h('tr', {}, h('th', {}, 'Symptom'), h('th', {}, 'Duration'), h('th', {}, 'Severity')),
        (s.symptoms ?? r.symptoms).map((x) => h('tr', {}, h('td', {}, x.name), h('td', {}, x.duration), h('td', {}, x.severity))))),
      s.pertinent_negatives?.length > 0 && h('p', { class: 'small', style: 'margin-top:6px' }, h('b', {}, 'Denies: '), s.pertinent_negatives.join(', '))),
    drug: docMeds.length > 0 && h('div', { class: 'scroll-x', style: 'margin-top:8px' }, h('p', { class: 'small muted' }, 'Read from scanned prescriptions:'),
      h('table', { class: 't' }, h('tr', {}, h('th', {}, 'Medicine'), h('th', {}, 'Dose'), h('th', {}, 'Freq'), h('th', {}, 'Date')),
        docMeds.map((m) => h('tr', {}, h('td', {}, m.name, m.confidence === 'low' ? ' ⚠' : '', m.generic ? h('div', { class: 'small muted' }, m.generic) : null),
          h('td', {}, m.strength), h('td', {}, m.frequency), h('td', {}, isoDateOrNull(m.date) ?? '—'))))),
    ayu: ayurSheet(r, s),
    inv: docLabs.length > 0 && h('div', { class: 'scroll-x', style: 'margin-top:8px' }, h('table', { class: 't' },
      h('tr', {}, h('th', {}, 'Date'), h('th', {}, 'Test'), h('th', {}, 'Value'), h('th', {}, 'Ref')),
      docLabs.map((l) => h('tr', {}, h('td', { class: 'small' }, isoDateOrNull(l.date) ?? '—'), h('td', {}, l.test),
        h('td', { class: l.flag === 'high' ? 'flag-high' : l.flag === 'low' ? 'flag-low' : '' }, `${l.value} ${l.unit}${l.flag === 'high' ? ' ↑' : l.flag === 'low' ? ' ↓' : ''}`),
        h('td', { class: 'small muted' }, l.reference_range))))),
  };

  const review = r.summary_status ?? 'draft';
  const reviewBar = editing
    ? h('div', { class: 'row' },
      h('button', { class: 'btn btn-sm', onclick: () => { editingId = null; renderCase(); } }, 'Cancel'),
      h('button', { class: 'btn btn-primary btn-sm', onclick: () => saveEdits(r, inputs) }, '💾 Save amendments'))
    : h('div', { class: 'row' },
      r.summary && h('span', { class: `review-chip review-${review}` }, REVIEW_LABEL[review]),
      r.summary && viewLang.get(r.id) !== 'hi' && h('button', { class: 'btn btn-sm', onclick: () => { editingId = r.id; renderCase(); } }, '✏️ Edit'),
      r.summary && review !== 'accepted' && h('button', { class: 'btn btn-sm', onclick: () => setReview(r, 'accepted') }, '✔ Accept'),
      r.summary && review !== 'rejected' && h('button', { class: 'btn btn-sm', onclick: () => setReview(r, 'rejected') }, '✖ Reject'));

  return h('div', { class: `card panel wide case-sheet ${review === 'rejected' ? 'rejected' : ''}` },
    h('div', { class: 'row', style: 'justify-content:space-between;margin-bottom:6px' },
      h('h3', { style: 'margin:0' }, '📋 Case sheet', h('span', { class: 'ai-tag' }, 'AI draft · physician-controlled')), reviewBar),
    review === 'rejected' && h('p', { class: 'small', style: 'color:var(--red);font-weight:600' }, 'Rejected — rely on your own history. The raw answers below are still valid.'),
    h('ol', { class: 'sheet' }, CASE_SHEET.map(([key, name, fields]) => h('li', {},
      h('div', { class: 'sheet-title' }, name),
      h('div', { class: 'sheet-body' }, fields.map(fieldView), extras[key] || null)))));
}

/** Case-sheet section 9: the visit's AYUSH assessment, physician examination and pathogenesis in one place. */
function ayurSheet(r, s) {
  const ay = r.ayush ?? {};
  const ex = ay.exam ?? {};
  const examDef = EXAMS[ay.exam_system ?? systemOf(r)] ?? EXAMS.ayurvedic;
  const examLine = Object.entries(examDef.fields).map(([k, [name, meaning]]) => ex[k] && `${name}${name === meaning ? '' : ` (${meaning})`}: ${ex[k]}`).filter(Boolean).join(' · ');
  const sm = ay.samprapti ?? {};
  const sampLine = [sm.dosha?.length && `Dosha ${sm.dosha.join(', ')}`, sm.dushya?.length && `Dushya ${sm.dushya.join(', ')}`,
    sm.srotas?.length && `Srotas ${sm.srotas.join(', ')}`, sm.agni && `Agni ${sm.agni}`, sm.ama && sm.ama].filter(Boolean).join(' · ');
  const sysName = systemName(systemOf(r));
  const items = [
    ['System', sysName],
    ay.prakriti && [ay.constitution_name ?? 'Prakriti', `${ay.prakriti.label} (${ay.prakriti.humours?.[0]?.[0] ?? 'V'}${ay.prakriti.pct.v} ${ay.prakriti.humours?.[1]?.[0] ?? 'P'}${ay.prakriti.pct.p} ${ay.prakriti.humours?.[2]?.[0] ?? 'K'}${ay.prakriti.pct.k})`],
    ay.mizaj && ['Mizaj', `${ay.mizaj.label} (${ay.mizaj.english})`],
    ay.homoeopathy?.length && ['Generals & modalities', ay.homoeopathy.map(([k, v]) => `${k}: ${v}`).join(' · ')],
    ay.lifestyle?.length && ['Lifestyle', ay.lifestyle.map(([k, v]) => `${k}: ${v}`).join(' · ')],
    (s.ayush?.vikriti_assessment || ay.vikriti) && ['Current imbalance', s.ayush?.vikriti_assessment || `${ay.vikriti.label} aggravation`],
    s.ayush?.system_assessment && [`${sysName} assessment`, `${s.ayush.system_assessment} (AI draft)`],
    (s.ayush?.agni_koshtha || ay.agni) && ['Digestion · bowels · sleep', s.ayush?.agni_koshtha || [ay.agni, ay.koshtha, ay.nidra].filter(Boolean).join(' · ')],
    examLine && [`${examDef.title} (physician)`, examLine],
    (sampLine || (HAS_SAMPRAPTI.has(ay.system ?? systemOf(r)) && s.ayush?.samprapti)) && ['Samprapti', sampLine || `${s.ayush.samprapti} (AI draft)`],
  ].filter(Boolean);
  if (!items.length) return h('p', { class: 'muted small' }, 'Not assessed');
  return h('div', { class: 'stack', style: 'gap:4px' }, items.map(([k, v]) => h('p', {}, h('b', { class: 'small' }, `${k}: `), v)));
}

async function saveEdits(r, inputs) {
  const next = structuredClone(r.summary ?? {});
  for (const [f, { ta, isList }] of Object.entries(inputs)) {
    const value = isList ? ta.value.split('\n').map((x) => x.trim()).filter(Boolean) : ta.value.trim();
    if (f === 'ros_positives' || f === 'ros_negatives') {
      next.review_of_systems = { ...(next.review_of_systems ?? {}), [f === 'ros_positives' ? 'positives' : 'negatives']: value };
    } else next[f] = value;
  }
  try {
    await update(r.id, { summary: next, summary_status: 'amended', summary_reviewed_by: doctorName() || null });
    editingId = null;
    toast('Amendments saved', 'ok');
    renderQueue();
    renderCase();
  } catch (e) { toast(e.message, 'error'); }
}

async function setReview(r, status) {
  try {
    await update(r.id, { summary_status: status, summary_reviewed_by: doctorName() || null });
    renderCase();
  } catch (e) { toast(e.message, 'error'); }
}

function timelinePanel(r) {
  const body = h('div', { class: 'muted small' }, 'Loading earlier records…');
  patientHistory(r.patient_id).then(({ records, visits }) => {
    const items = [
      ...visits.filter((v) => v.id !== r.id).map((v) => ({ date: v.created_at, icon: '🩺', title: `OPD visit · ${SYSTEM_LABEL[systemOf(v)] ?? ''}`,
        detail: [v.summary?.chief_complaint, v.final_diagnosis && `Dx: ${v.final_diagnosis}`].filter(Boolean).join(' — ') })),
      ...records.filter((d) => d.intake_id !== r.id).map((d) => ({ date: d.doc_date ?? d.created_at, undated: !d.doc_date, icon: d.doc_type === 'lab_report' ? '🧪' : d.doc_type === 'discharge_summary' ? '🏥' : '💊',
        title: d.title ?? d.doc_type, detail: [
          ...(d.extracted?.diagnoses ?? []),
          ...(d.extracted?.medicines ?? []).slice(0, 4).map((m) => `${m.name} ${m.strength ?? ''}`.trim()),
          ...(d.extracted?.lab_results ?? []).filter((l) => l.flag === 'high' || l.flag === 'low').map((l) => `${l.test} ${l.value}${l.unit ? ' ' + l.unit : ''} ${l.flag === 'high' ? '↑' : '↓'}`),
        ].join(' · ') })),
      ...(r.documents ?? []).map((d) => ({ date: isoDateOrNull(d.extracted?.date), undated: !isoDateOrNull(d.extracted?.date), icon: '📸', title: `${d.extracted?.title ?? d.name} (scanned today)`,
        detail: (d.extracted?.lab_results ?? []).filter((l) => l.flag === 'high' || l.flag === 'low').map((l) => `${l.test} ${l.value} ${l.flag === 'high' ? '↑' : '↓'}`).join(' · ') })),
    ].sort((a, b) => new Date(a.date ?? 0) - new Date(b.date ?? 0));
    body.replaceWith(items.length
      ? h('div', { class: 'mini-timeline' }, items.map((it) => h('div', { class: 'mt-row' },
        h('span', { class: 'mt-date' }, it.undated ? 'undated' : fmtDate(it.date)), h('span', {}, it.icon),
        h('div', {}, h('b', { class: 'small' }, it.title), it.detail && h('div', { class: 'small muted' }, it.detail)))))
      : h('p', { class: 'muted small' }, 'No earlier visits or documents for this patient.'));
  }).catch(() => body.replaceWith(h('p', { class: 'muted small' }, 'Timeline unavailable.')));
  return h('div', { class: 'card panel wide' }, h('h3', {}, '🕒 Medical timeline', h('span', { class: 'small muted', style: 'text-transform:none;letter-spacing:0' }, 'oldest → newest')), body);
}

function renderCase() {
  const r = intakes.get(selectedId);
  const root = $('#case');
  if (!r) { root.replaceChildren(h('div', { class: 'case-empty' }, 'Select a patient.')); return; }
  const p = r.patient ?? {};
  const hi = viewLang.get(r.id) === 'hi';
  const tKey = `${r.id}:${r.updated_at}`;
  if (hi && !translated.has(tKey) && r.summary) {
    root.replaceChildren(h('div', { class: 'loading' }, h('div', { class: 'spinner' }), 'हिन्दी में अनुवाद हो रहा है…'));
    translateSummary(r.summary, 'hi').then((ts) => { translated.set(tKey, ts); renderCase(); })
      .catch((e) => { toast(e.message, 'error'); viewLang.set(r.id, 'en'); renderCase(); });
    return;
  }
  const s = (hi ? translated.get(tKey) : r.summary) ?? {};
  const flags = [...new Set([...(r.red_flags ?? []).map((f) => f.flag), ...(s.red_flags ?? [])])];
  const docMeds = (r.documents ?? []).flatMap((d) => (d.extracted?.medicines ?? []).map((m) => ({ ...m, date: d.extracted.date })));
  const docLabs = (r.documents ?? []).flatMap((d) => (d.extracted?.lab_results ?? []).map((l) => ({ ...l, date: d.extracted.date })));
  const qa = answersForDoctor(r.answers ?? {});
  const c = r.consent ?? {};

  const notes = h('textarea', { class: 'input', rows: 4, placeholder: 'Examination findings, plan…' }, r.doctor_notes ?? '');
  const dx = h('input', { class: 'input', placeholder: 'Final / working diagnosis', value: r.final_diagnosis ?? '' });
  const saveNotes = () => update(r.id, { doctor_notes: notes.value, final_diagnosis: dx.value }).catch((e) => toast(e.message, 'error'));
  notes.addEventListener('blur', saveNotes);
  dx.addEventListener('blur', saveNotes);

  const actions = [];
  if (r.status === 'waiting' || r.status === 'in_progress') {
    actions.push(h('button', { class: 'btn btn-primary', onclick: () => update(r.id, { status: 'in_consultation' }).then(() => { renderQueue(); renderCase(); }) }, '▶ Start consultation'));
  }
  if (r.summary) {
    actions.push(h('div', { class: 'seg' },
      h('button', { class: hi ? '' : 'on', onclick: () => { viewLang.set(r.id, 'en'); renderCase(); } }, 'EN'),
      h('button', { class: hi ? 'on' : '', onclick: () => { editingId = null; viewLang.set(r.id, 'hi'); renderCase(); } }, 'हिं')));
  }
  actions.push(h('button', { class: 'btn', onclick: (e) => regenerate(r, e.currentTarget) }, r.summary ? '↻ Regenerate' : '✨ Generate summary'));
  if (r.status !== 'completed') {
    actions.push(h('button', { class: 'btn btn-primary', onclick: () => signOff(r, notes.value, dx.value) }, '✔ Sign off & push to HIS'));
  } else {
    actions.push(h('button', { class: 'btn', onclick: () => downloadJson(buildFhirBundle(p, r), `nidan-${tokenLabel(r.token_no)}-fhir.json`) }, '⬇ FHIR bundle'));
  }

  root.replaceChildren(...[
    h('div', { class: 'case-head' },
      h('div', {},
        h('div', { class: 'row' }, h('span', { class: 'eyebrow' }, tokenLabel(r.token_no)), tri(r.triage_level),
          h('span', { class: 'chip' }, SYSTEM_LABEL[systemOf(r)]), h('span', { class: 'chip' }, STATUS_LABEL[r.status]),
          r.his_pushed_at && h('span', { class: 'chip chip-ok' }, `✓ Pushed to HIS ${new Date(r.his_pushed_at).toLocaleTimeString()}`)),
        h('h2', { style: 'margin-top:6px' }, p.full_name ?? 'Unknown patient'),
        h('p', { class: 'muted' }, [p.age != null && `${p.age} y`, p.gender, p.abha_id && `ABHA ${p.abha_id}`, `via ${AUTH_LABEL[p.auth_method] ?? '—'}`,
          `${langName(r.language)} · ${r.input_mode ?? '—'} intake`, `waiting ${timeAgo(r.created_at)}`].filter(Boolean).join(' · ')),
        r.consent && h('p', { class: 'small muted' }, '🔒 Consent: ', [c.history && 'history', c.share && 'share with HIS', c.store_records && 'store records', c.abha_link && 'ABHA link'].filter(Boolean).join(' · '),
          c.withdrawn_at ? ' (records consent withdrawn)' : '')),
      h('div', { class: 'actions' }, actions)),

    r.status === 'in_progress' && h('p', { class: 'small muted', style: 'margin-top:10px' }, '⏳ Patient is still answering questions — this view updates live.'),
    h('div', { class: 'one-liner' }, s.one_liner ?? r.transcript_english ?? 'Summary not generated yet.'),
    flags.length > 0 && h('div', { class: 'flags' }, h('b', {}, '🚨 Red flags'), h('ul', {}, flags.map((f) => h('li', {}, f)))),
    s.medication_alerts?.length > 0 && h('div', { class: 'flags med-alerts' }, h('b', {}, '💊 Medication alerts ', h('span', { class: 'ai-tag' }, 'AI · verify')),
      h('ul', {}, s.medication_alerts.map((m) => h('li', {}, h('span', { class: `sev sev-${m.severity}` }, m.severity), ` ${m.type}: `, h('b', {}, (m.drugs ?? []).join(' + ')), ` — ${m.detail}`)))),
    s.triage_reason && h('p', { class: 'small muted', style: 'margin-top:8px' }, `Triage: ${s.triage_reason}`),
    r.signed_off_at && h('div', { class: 'signed' }, `✔ Signed off by ${r.signed_off_by || '—'} at ${new Date(r.signed_off_at).toLocaleTimeString()}`),

    h('div', { class: 'case-grid' },
      caseSheet(r, s, docMeds, docLabs),
      timelinePanel(r),

      aiPanel('Considerations',
        s.considerations?.length ? h('div', { class: 'consider' }, s.considerations.map((x) => h('div', {},
          h('b', {}, x.condition), ' ', h('span', { class: 'chip' }, x.likelihood), h('p', { class: 'small muted' }, x.reasoning)))) : h('p', { class: 'muted small' }, '—'),
        s.icd11?.length > 0 && h('p', { class: 'small', style: 'margin-top:8px' }, h('b', {}, 'ICD-11 (provisional): '), s.icd11.map((x) => `${x.code ? x.code + ' ' : ''}${x.title}`).join('; '))),

      aiPanel('Ask / examine', h('div', { class: 'stack', style: 'gap:10px' },
        h('div', {}, h('b', { class: 'small' }, 'Questions to clarify'), list(s.questions_for_doctor, '—')),
        h('div', {}, h('b', { class: 'small' }, 'Investigations to consider'), list(s.suggested_investigations, '—')))),

      r.ayush ? ayushPanel(r.ayush, s) : h('div', { class: 'card panel wide' }, h('h3', {}, `${SYSTEMS[systemOf(r)]?.icon ?? '🌿'} ${systemName(systemOf(r))}`, h('span', { class: 'ayush-badge' }, 'AYUSH')),
        h('p', { class: 'muted small' }, r.status === 'in_progress' ? 'The patient is still answering; the AYUSH assessment appears when they finish.' : 'No patient-reported AYUSH data for this visit.')),
      examPanel(r),

      h('div', { class: 'card panel wide' }, h('h3', {}, 'Doctor notes'),
        h('div', { class: 'stack', style: 'gap:10px' }, dx, notes)),

      chatPanel(r),

      h('div', { class: 'card panel wide' },
        h('details', { class: 'raw' }, h('summary', {}, `Questionnaire answers (${qa.length})`),
          h('div', { class: 'scroll-x', style: 'margin-top:10px' }, h('table', { class: 't' },
            qa.flatMap((x, i) => [
              (i === 0 || qa[i - 1].section !== x.section) && h('tr', {}, h('th', { colspan: 2 }, SECTIONS[x.section] ?? x.section)),
              h('tr', {}, h('td', { class: 'small' }, x.ai ? `✨ ${x.question}` : x.dasha ? `🌿 ${x.question}` : x.question), h('td', {}, h('b', {}, x.answer))),
            ])))),
        h('details', { class: 'raw', style: 'margin-top:10px' }, h('summary', {}, 'Original patient words'),
          h('p', { style: 'margin-top:8px' }, r.transcript_original ?? '—'),
          h('p', { class: 'muted small', style: 'margin-top:6px' }, r.transcript_english ?? ''))),
    ),
  ].filter((n) => n instanceof Node));
}

const SAMPRAPTI = {
  dosha: ['Vata', 'Pitta', 'Kapha'],
  dushya: ['Rasa', 'Rakta', 'Mamsa', 'Meda', 'Asthi', 'Majja', 'Shukra'],
  srotas: ['Pranavaha', 'Udakavaha', 'Annavaha', 'Rasavaha', 'Raktavaha', 'Mamsavaha', 'Medovaha', 'Asthivaha', 'Majjavaha',
    'Shukravaha', 'Mutravaha', 'Purishavaha', 'Swedavaha', 'Artavavaha', 'Manovaha'],
};
const examSystem = new Map(); // intake id -> system whose examination form is open

/**
 * Physician examination in the system of the visit (Ashtavidha, Envagai Thervu, Nabz-Baul-Baraz, homoeopathic case
 * analysis, Yoga & Naturopathy or Sowa-Rigpa examination), with Samprapti Ghataka for Ayurveda. The doctor can switch
 * the form to another AYUSH system, e.g. for a modern-medicine visit.
 */
function examPanel(r) {
  const ay = r.ayush ?? {};
  const visitSys = systemOf(r) === 'allopathic' ? 'ayurvedic' : systemOf(r);
  const sys = examSystem.get(r.id) ?? ay.exam_system ?? visitSys;
  const def = EXAMS[sys] ?? EXAMS.ayurvedic;
  const ex = sys === ay.exam_system ? { ...(ay.exam ?? {}) } : {};
  const sm = { dosha: [], dushya: [], srotas: [], ...(ay.samprapti ?? {}) };
  const label = (name, meaning, control) => h('label', {}, h('span', {}, name, h('span', { class: 'muted', style: 'font-weight:500' }, ` · ${meaning}`)), control);
  const field = (key, [name, meaning, options]) => label(name, meaning, options
    ? h('select', { class: 'input', onchange: (e) => { ex[key] = e.target.value || undefined; } },
      h('option', { value: '' }, '—'), options.map((o) => h('option', { value: o, selected: ex[key] === o }, o)))
    : h('input', { class: 'input', value: ex[key] ?? '', oninput: (e) => { ex[key] = e.target.value.trim() || undefined; } }));
  const checks = (key) => h('div', { class: 'check-row' }, SAMPRAPTI[key].map((v) => h('label', {},
    h('input', { type: 'checkbox', checked: sm[key].includes(v), onchange: (e) => {
      sm[key] = e.target.checked ? [...new Set([...sm[key], v])] : sm[key].filter((x) => x !== v);
    } }), v)));
  const sel = (obj, key, options) => h('select', { class: 'input', onchange: (e) => { obj[key] = e.target.value || undefined; } },
    h('option', { value: '' }, '—'), options.map((o) => h('option', { value: o, selected: obj[key] === o }, o)));
  const text = (obj, key, placeholder) => h('input', { class: 'input', value: obj[key] ?? '', placeholder, oninput: (e) => { obj[key] = e.target.value.trim() || undefined; } });
  const switcher = h('select', { class: 'input', style: 'width:auto;padding:5px 10px;font-size:13px', 'aria-label': 'Examination system',
    onchange: (e) => { examSystem.set(r.id, e.target.value); renderCase(); } },
    SYSTEM_ORDER.filter((k) => k !== 'allopathic' && k !== 'integrative').map((k) => h('option', { value: k, selected: k === sys }, `${SYSTEMS[k].icon} ${SYSTEMS[k].name}`)));
  const status = h('span', { class: 'small muted' }, ay.exam_at ? `Saved ${new Date(ay.exam_at).toLocaleTimeString()} · ${systemName(ay.exam_system)}` : '');
  const save = async (btn) => {
    btn.disabled = true;
    try {
      const next = { ...ay, exam: ex, exam_system: sys, exam_by: doctorName() || null, exam_at: new Date().toISOString() };
      if (HAS_SAMPRAPTI.has(sys)) next.samprapti = sm;
      await update(r.id, { ayush: next });
      examSystem.delete(r.id);
      toast(`${def.title} saved. Regenerate the summary to include it.`, 'ok', 5000);
      renderCase();
    } catch (e) { toast(e.message, 'error'); btn.disabled = false; }
  };
  return h('div', { class: 'card panel wide' },
    h('div', { class: 'row', style: 'justify-content:space-between;margin-bottom:10px' },
      h('h3', { style: 'margin:0' }, `🩺 ${def.title} (physician)`, h('span', { class: 'ayush-badge' }, 'AYUSH')), switcher),
    h('div', { class: 'exam-grid' }, Object.entries(def.fields).map(([k, d]) => field(k, d))),
    HAS_SAMPRAPTI.has(sys) && [
      h('p', { class: 'eyebrow', style: 'margin-top:16px' }, 'Samprapti Ghataka (pathogenesis)'),
      h('div', { class: 'stack', style: 'gap:8px;margin-top:6px' },
        h('div', {}, h('b', { class: 'small' }, 'Dosha'), checks('dosha')),
        h('div', {}, h('b', { class: 'small' }, 'Dushya'), checks('dushya')),
        h('div', {}, h('b', { class: 'small' }, 'Srotas'), checks('srotas')),
        h('div', { class: 'exam-grid' }, label('Agni', 'Digestive fire', sel(sm, 'agni', ['Samagni', 'Vishamagni', 'Tikshnagni', 'Mandagni'])),
          label('Ama', 'Toxins', sel(sm, 'ama', ['Sama (with Ama)', 'Nirama (without Ama)'])),
          label('Udbhava / adhishthana', 'Origin / site', text(sm, 'site', 'e.g. Amashaya → Sandhi')))),
    ],
    h('div', { class: 'row', style: 'margin-top:14px' },
      h('button', { class: 'btn btn-primary btn-sm', onclick: (e) => save(e.currentTarget) }, '💾 Save examination'), status));
}

/** Patient-reported AYUSH assessment in the visit's own system. */
function ayushPanel(ay, s) {
  const sys = SYSTEMS[ay.system] ?? SYSTEMS.ayurvedic;
  const table = (rows, head) => rows?.length > 0 && h('div', { class: 'scroll-x', style: 'margin-top:12px' }, h('table', { class: 't' },
    h('tr', {}, h('th', {}, head), h('th', {}, 'Patient-reported')),
    rows.map(([k, v]) => h('tr', {}, h('td', {}, k), h('td', {}, h('b', {}, v))))));
  const ayurDetails = [
    ay.agni && ['Agni', 'Digestive fire', ay.agni], ay.koshtha && ['Koshtha', 'Bowel nature', ay.koshtha],
    ay.mala && ['Mala', 'Bowel habit', ay.mala], ay.mutra && ['Mutra', 'Urine', ay.mutra], ay.nidra && ['Nidra', 'Sleep', ay.nidra],
    ay.nidana?.length && ['Nidana', 'Causative factors', ay.nidana.join(', ')],
    ay.ahara?.length && ['Ahara', 'Diet pattern', ay.ahara.join(', ')], ay.vihara?.length && ['Vihara', 'Lifestyle', ay.vihara.join(', ')],
  ].filter(Boolean);
  const isAyurveda = ay.full === true;
  return h('div', { class: 'card panel wide' },
    h('h3', {}, `${sys.icon} ${sys.name} · ${isAyurveda ? 'Dashavidha Pariksha · Ahara-Vihara' : sys.constitution ?? 'AYUSH core assessment'}`,
      h('span', { class: 'ayush-badge' }, 'AYUSH')),
    ay.system === 'allopathic' && h('p', { class: 'small muted', style: 'margin-bottom:8px' },
      'Modern-medicine visit: the AYUSH core (digestion, bowels, urine, sleep, diet, routine) was asked. Record an AYUSH examination below if needed.'),
    (ay.prakriti || ay.vikriti) && h('div', { class: 'case-grid', style: 'margin-top:0' },
      h('div', {}, h('p', { class: 'eyebrow' }, `${sys.constitution ?? 'Prakriti'} (constitution)`), doshaBars(ay.prakriti),
        s.ayush?.prakriti_assessment && h('p', { class: 'small', style: 'margin-top:8px' }, s.ayush.prakriti_assessment)),
      h('div', {}, h('p', { class: 'eyebrow' }, `${sys.imbalance ?? 'Vikriti'} (current imbalance)`), doshaBars(ay.vikriti),
        s.ayush?.vikriti_assessment && h('p', { class: 'small', style: 'margin-top:8px' }, s.ayush.vikriti_assessment))),
    ay.mizaj && h('div', { class: 'case-grid', style: 'margin-top:0' },
      h('div', {}, h('p', { class: 'eyebrow' }, 'Mizaj (temperament)'), h('b', {}, `${ay.mizaj.label}`), h('span', { class: 'muted' }, ` · ${ay.mizaj.english}`),
        h('div', { class: 'bars', style: 'margin-top:8px' },
          h('div', { class: 'bar' }, h('span', {}, 'Hot'), h('div', { class: 'track' }, h('div', { class: 'fill', style: `width:${ay.mizaj.hot}%;background:#e0833b` })), h('span', {}, `${ay.mizaj.hot}%`)),
          h('div', { class: 'bar' }, h('span', {}, 'Moist'), h('div', { class: 'track' }, h('div', { class: 'fill', style: `width:${ay.mizaj.moist}%;background:#6d8fd6` })), h('span', {}, `${ay.mizaj.moist}%`)))),
      s.ayush?.vikriti_assessment && h('div', {}, h('p', { class: 'eyebrow' }, 'Current imbalance'), h('p', { class: 'small' }, s.ayush.vikriti_assessment))),
    isAyurveda && h('div', { class: 'scroll-x', style: 'margin-top:14px' }, h('table', { class: 't' },
      h('tr', {}, h('th', {}, '#'), h('th', {}, 'Pariksha'), h('th', {}, 'Patient-reported / computed')),
      ay.dashavidha.map((d, i) => h('tr', {}, h('td', {}, i + 1), h('td', {}, h('b', {}, d.name), h('div', { class: 'small muted' }, d.meaning)),
        h('td', {}, d.exam ? h('span', { class: 'muted' }, '🩺 Requires physician examination') : d.value ?? h('span', { class: 'muted' }, 'Not reported')))),
      ayurDetails.map(([name, meaning, value]) => h('tr', {}, h('td', {}), h('td', {}, h('b', {}, name), h('div', { class: 'small muted' }, meaning)), h('td', {}, value))))),
    table(ay.homoeopathy, 'Mind · generals · modalities'),
    table(ay.lifestyle, 'Lifestyle'),
    !isAyurveda && table(ay.core, 'AYUSH core'),
    s.ayush?.system_assessment && h('p', { class: 'small', style: 'margin-top:12px' }, h('b', {}, `${sys.name} assessment `), h('span', { class: 'ai-tag' }, 'AI · verify'), ' ', s.ayush.system_assessment),
    s.ayush?.namaste?.length > 0 && h('div', { style: 'margin-top:14px' },
      h('p', { class: 'eyebrow' }, 'NAMASTE terminology suggestions ', h('span', { class: 'ai-tag' }, 'AI · verify on portal')),
      h('div', { class: 'consider', style: 'margin-top:6px' }, s.ayush.namaste.map((n) => h('div', {},
        h('b', {}, n.term), n.code && h('span', { class: 'chip', style: 'margin-left:6px' }, n.code), h('p', { class: 'small muted' }, n.rationale))))),
    s.ayush?.agni_koshtha && h('p', { class: 'small', style: 'margin-top:12px' }, h('b', {}, 'Digestion · bowels · sleep: '), s.ayush.agni_koshtha),
    s.ayush?.samprapti && HAS_SAMPRAPTI.has(ay.system) && h('p', { class: 'small', style: 'margin-top:6px' }, h('b', {}, 'Probable Samprapti (AI draft): '), s.ayush.samprapti),
    s.ayush?.nidana_parivarjana?.length > 0 && h('div', { style: 'margin-top:12px' }, h('p', { class: 'eyebrow' }, ay.full ? 'Causes to avoid (Nidana parivarjana)' : 'Causes to avoid'), list(s.ayush.nidana_parivarjana)),
    s.ayush?.ayush_suggestions?.length > 0 && h('div', { style: 'margin-top:12px' }, h('p', { class: 'eyebrow' }, 'Diet and lifestyle to consider'), list(s.ayush.ayush_suggestions)));
}

function chatPanel(r) {
  const history = chats.get(r.id) ?? [];
  const box = h('div', { class: 'chat' }, history.map((m) => h('div', { class: `msg ${m.role === 'doctor' ? 'doctor' : 'ai'}` }, m.text)));
  const input = h('input', { class: 'input', placeholder: 'e.g. Any drug interactions with the scanned medicines?' });
  const send = async () => {
    const q = input.value.trim();
    if (!q) return;
    input.value = '';
    history.push({ role: 'doctor', text: q });
    chats.set(r.id, history);
    box.append(h('div', { class: 'msg doctor' }, q));
    const pending = h('div', { class: 'msg ai muted' }, 'Thinking…');
    box.append(pending);
    box.scrollTop = box.scrollHeight;
    try {
      const past = await patientHistory(r.patient_id).then((x) => x.records).catch(() => []);
      const ctx = { ...buildCaseContext(r.patient, r, past), ai_summary: r.summary, doctor_notes: r.doctor_notes };
      const a = await askAboutCase(ctx, q, history.slice(0, -1));
      history.push({ role: 'ai', text: a });
      pending.className = 'msg ai';
      pending.textContent = a;
    } catch (e) {
      history.pop();
      pending.textContent = `⚠ ${e.message}`;
    }
    box.scrollTop = box.scrollHeight;
  };
  input.addEventListener('keydown', (e) => e.key === 'Enter' && send());
  return h('div', { class: 'card panel wide' }, h('h3', {}, 'Ask Nidan about this case', h('span', { class: 'ai-tag' }, 'AI')),
    box, h('div', { class: 'row', style: 'margin-top:10px;flex-wrap:nowrap' }, input, h('button', { class: 'btn btn-primary', onclick: send }, 'Ask')));
}

async function regenerate(r, btn) {
  btn.disabled = true;
  btn.textContent = 'Generating…';
  try {
    const past = await patientHistory(r.patient_id).then((x) => x.records).catch(() => []);
    const summary = await generateSummary(buildCaseContext(r.patient, r, past));
    await update(r.id, { summary, summary_status: 'draft' });
    viewLang.set(r.id, 'en');
    toast('Summary updated', 'ok');
  } catch (e) { toast(e.message, 'error'); }
  renderQueue();
  renderCase();
}

/** Sign-off: close the visit, build the FHIR bundle, push it to the HIS outbox, and download a copy. */
async function signOff(r, notes, dx) {
  const doctor = doctorName();
  if (!doctor) { nameInput.focus(); return toast('Enter your name (top right) to sign off.', 'error'); }
  const unreviewed = r.summary && (r.summary_status ?? 'draft') === 'draft';
  if (!confirm(`${unreviewed ? 'The AI summary has not been reviewed — it will be marked as accepted.\n\n' : ''}Sign off ${r.patient?.full_name}'s case and push the record to the HIS?`)) return;
  try {
    const now = new Date().toISOString();
    await update(r.id, {
      status: 'completed', doctor_notes: notes, final_diagnosis: dx, signed_off_by: doctor, signed_off_at: now,
      ...(unreviewed ? { summary_status: 'accepted', summary_reviewed_by: doctor } : {}),
    });
    const bundle = buildFhirBundle(r.patient, intakes.get(r.id));
    const sb = await db();
    const { error } = await sb.from('his_outbox').insert({ intake_id: r.id, patient_id: r.patient_id, bundle });
    if (error) toast(`HIS push failed: ${error.message}`, 'error');
    else await update(r.id, { his_pushed_at: new Date().toISOString() });
    downloadJson(bundle, `nidan-${tokenLabel(r.token_no)}-fhir.json`);
    toast(error ? 'Signed off · FHIR bundle downloaded' : 'Signed off · pushed to HIS · FHIR bundle downloaded', 'ok');
    selectedId = sortedQueue().active[0]?.id ?? null;
    renderQueue();
    renderCase();
  } catch (e) { toast(e.message, 'error'); }
}

// ---- boot ------------------------------------------------------------------------------------
(async () => {
  try {
    await loadAll();
    await subscribe();
    setInterval(() => renderQueue(), 60_000); // keep waiting times fresh
  } catch (e) {
    $('#case').replaceChildren(h('div', { class: 'case-empty' }, h('div', {}, h('div', { style: 'font-size:40px' }, '⚠️'), h('p', {}, e.message),
      h('p', { class: 'small' }, 'Please contact the administrator.'))));
    $('#live-pill').className = 'pill bad';
    $('#live-pill').lastChild.textContent = 'Offline';
  }
})();
