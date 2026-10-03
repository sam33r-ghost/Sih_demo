// Patient dashboard: personal login (ID + password), chronological health timeline,
// medical-records vault with AI document reading, AYUSH profile (constitution / Mizaj, digestion, physician examination),
// past visits, consent management, FHIR download.
import { $, h, db, must, toast, shrinkImage, blobToBase64, tokenLabel, isoDateOrNull, initA11y } from './core.js';
import { extractDocument } from './ai.js';
import { buildFhirBundle, downloadJson } from './fhir.js';
import { SYSTEMS, EXAMS, systemOf, systemName } from './ayush.js';

initA11y();
const app = $('#app');
const SESSION_KEY = 'nidan_patient';
const SYSTEM_LABEL = new Proxy({}, { get: (_, k) => systemName(k) });
const STATUS_LABEL = { in_progress: 'Incomplete', waiting: 'Waiting', in_consultation: 'With doctor', completed: 'Completed' };

let patient = null;
let visits = [];
let records = [];
let tab = 'timeline';

const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Date unknown');

// ---- auth ------------------------------------------------------------------------------------
function startSession(p) {
  patient = p;
  try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(p)); } catch { /* ignore */ }
  $('#logout').hidden = false;
  load();
}

$('#logout').onclick = () => {
  try { sessionStorage.removeItem(SESSION_KEY); } catch { /* ignore */ }
  patient = null;
  $('#logout').hidden = true;
  screenLogin();
};

function screenLogin() {
  const id = h('input', { class: 'input', autocomplete: 'username', placeholder: 'Patient ID, ABHA or mobile number' });
  const pw = h('input', { class: 'input', type: 'password', autocomplete: 'current-password', placeholder: 'Password' });
  const go = async (btn) => {
    if (!id.value.trim() || !pw.value) return toast('Enter your ID and password', 'error');
    btn.disabled = true;
    try {
      const sb = await db();
      const rows = must(await sb.rpc('patient_login', { p_login: id.value, p_password: pw.value }));
      if (!rows?.length) throw new Error('Wrong ID or password');
      startSession(rows[0]);
    } catch (e) { btn.disabled = false; toast(e.message, 'error'); }
  };
  pw.addEventListener('keydown', (e) => e.key === 'Enter' && go(e.target));
  app.replaceChildren(h('div', { class: 'login-wrap' },
    h('div', { class: 'card card-pad stack' },
      h('div', { style: 'font-size:40px' }, '📁'),
      h('h1', { class: 'screen-title' }, 'My health record'),
      h('p', { class: 'muted' }, 'Your visits, prescriptions and reports in one place — share them with any doctor.'),
      id, pw,
      h('button', { class: 'btn btn-primary btn-lg', onclick: (e) => go(e.currentTarget) }, 'Log in'),
      h('p', { class: 'small muted' }, 'No login yet? Check in once at the ', h('a', { href: '/patient.html' }, 'Nidan kiosk'), ' and create a password on the last screen.'))));
  id.focus();
}

// ---- data ------------------------------------------------------------------------------------
async function load() {
  app.replaceChildren(h('div', { class: 'loading' }, h('div', { class: 'spinner' }), 'Loading your record…'));
  try {
    const sb = await db();
    [visits, records] = await Promise.all([
      sb.from('intakes').select('*').eq('patient_id', patient.id).order('created_at', { ascending: false }).then(must),
      sb.from('medical_records').select('*').eq('patient_id', patient.id).order('doc_date', { ascending: false, nullsFirst: false }).then(must),
    ]);
    render();
  } catch (e) {
    app.replaceChildren(h('div', { class: 'case-empty' }, h('div', {}, h('p', {}, e.message),
      h('p', { class: 'small muted' }, 'Please try again in a moment.'))));
  }
}

// ---- views -----------------------------------------------------------------------------------
function render() {
  const p = patient;
  const labs = records.flatMap((r) => r.extracted?.lab_results ?? []);
  const tabs = [['timeline', '🕒 Timeline'], ['ayurveda', '🌿 AYUSH'], ['records', `📄 Records (${records.length})`],
    ['visits', `🩺 Visits (${visits.length})`], ['privacy', '🔒 Consent & login']];
  const views = { timeline: viewTimeline, ayurveda: viewAyurveda, records: viewRecords, visits: viewVisits, privacy: viewPrivacy };
  const prakAy = visits.find((v) => v.ayush?.prakriti || v.ayush?.mizaj)?.ayush;
  app.replaceChildren(
    h('div', { class: 'dash-head card card-pad' },
      h('div', { class: 'avatar' }, (p.full_name ?? '?').trim()[0]?.toUpperCase()),
      h('div', { style: 'flex:1;min-width:200px' },
        h('h1', { style: 'font-size:24px' }, p.full_name),
        h('p', { class: 'muted' }, [p.age != null && `${p.age} y`, p.gender, p.abha_id && `ABHA ${p.abha_id}`, p.login_id && `ID ${p.login_id}`].filter(Boolean).join(' · ')),
        prakAy && h('span', { class: 'ayush-badge', style: 'margin-top:6px' }, prakAy.mizaj && !prakAy.prakriti
          ? `🌙 Mizaj: ${prakAy.mizaj.label}` : `🌿 ${prakAy.constitution_name ?? 'Prakriti'}: ${prakAy.prakriti.label}`)),
      h('div', { class: 'stats', style: 'min-width:260px' },
        h('div', { class: 'stat' }, h('b', {}, visits.length), h('span', {}, 'Visits')),
        h('div', { class: 'stat' }, h('b', {}, records.length), h('span', {}, 'Documents')),
        h('div', { class: 'stat red' }, h('b', {}, labs.filter((l) => l.flag === 'high' || l.flag === 'low').length), h('span', {}, 'Abnormal labs'))),
      h('a', { class: 'btn btn-primary', href: '/patient.html' }, '＋ New check-in')),
    h('div', { class: 'tabs', role: 'tablist', style: 'margin-top:16px' }, tabs.map(([k, label]) => h('button', {
      class: k === tab ? 'on' : '', role: 'tab', 'aria-selected': String(k === tab), onclick: () => { tab = k; render(); },
    }, label))),
    h('div', { style: 'margin-top:16px' }, views[tab]()));
}

/** Everything in date order: visits + documents (the "chronological organisation" requirement). */
function viewTimeline() {
  const items = [
    ...visits.map((v) => ({ date: v.created_at, kind: 'visit', v })),
    ...records.map((r) => ({ date: r.doc_date ?? r.created_at, kind: 'doc', r })),
  ].sort((a, b) => new Date(b.date) - new Date(a.date));
  if (!items.length) return empty('Nothing here yet. Your visits and documents will appear here.');
  return h('div', { class: 'timeline' }, items.map((it) => it.kind === 'visit'
    ? h('div', { class: 'tl-item' }, h('div', { class: 'tl-dot visit' }, '🩺'),
      h('div', { class: 'card tl-card' },
        h('div', { class: 'row' }, h('b', {}, `OPD visit · ${SYSTEM_LABEL[systemOf(it.v)] ?? ''}`), h('span', { class: 'chip' }, STATUS_LABEL[it.v.status]), h('span', { class: 'small muted', style: 'margin-left:auto' }, fmtDate(it.date))),
        h('p', {}, it.v.summary?.chief_complaint ?? it.v.transcript_english ?? '—'),
        it.v.final_diagnosis && h('p', { class: 'small' }, h('b', {}, 'Diagnosis: '), it.v.final_diagnosis, it.v.signed_off_by ? ` — ${it.v.signed_off_by}` : '')))
    : h('div', { class: 'tl-item' }, h('div', { class: 'tl-dot' }, it.r.doc_type === 'lab_report' ? '🧪' : it.r.doc_type === 'discharge_summary' ? '🏥' : '💊'),
      h('div', { class: 'card tl-card' },
        h('div', { class: 'row' }, h('b', {}, it.r.title ?? 'Document'), h('span', { class: 'small muted', style: 'margin-left:auto' }, fmtDate(it.r.doc_date))),
        docChips(it.r.extracted)))));
}

function docChips(ex = {}) {
  const meds = ex.medicines ?? [], labs = ex.lab_results ?? [];
  return h('div', {},
    ex.diagnoses?.length > 0 && h('p', { class: 'small' }, h('b', {}, 'Dx: '), ex.diagnoses.join(', ')),
    meds.length > 0 && h('div', { class: 'meds' }, meds.slice(0, 8).map((m) => h('span', { class: 'chip' }, `${m.name}${m.strength ? ' ' + m.strength : ''}`))),
    labs.length > 0 && h('div', { class: 'meds' }, labs.slice(0, 8).map((l) => h('span', { class: `chip ${l.flag === 'high' || l.flag === 'low' ? 'chip-warn' : ''}` },
      `${l.test}: ${l.value} ${l.unit}${l.flag === 'high' ? ' ↑' : l.flag === 'low' ? ' ↓' : ''}`))));
}

function viewRecords() {
  const uploading = h('div', { class: 'doc-list' });
  const pick = (capture) => {
    const inp = h('input', { type: 'file', accept: 'image/*,application/pdf', multiple: !capture, capture: capture ? 'environment' : null, hidden: true });
    inp.onchange = () => { upload([...inp.files], uploading); inp.remove(); };
    document.body.append(inp);
    inp.click();
  };
  return h('div', { class: 'stack' },
    h('div', { class: 'doc-drop' },
      h('b', {}, 'Add a prescription, lab report or discharge summary'),
      h('p', { class: 'small muted' }, 'Nidan reads handwritten or printed documents in Indian languages and files them by date.'),
      h('div', { class: 'row', style: 'justify-content:center' },
        h('button', { class: 'btn btn-primary', onclick: () => pick(true) }, '📷 Take photo'),
        h('button', { class: 'btn', onclick: () => pick(false) }, '📁 Upload file'))),
    uploading,
    records.length ? h('div', { class: 'records-grid' }, records.map(recordCard)) : empty('No documents saved yet.'));
}

function recordCard(r) {
  const ex = r.extracted ?? {};
  const details = h('details', {},
    h('summary', { class: 'small', style: 'cursor:pointer;font-weight:600' }, 'Details'),
    (ex.medicines ?? []).length > 0 && h('div', { class: 'scroll-x' }, h('table', { class: 't', style: 'margin-top:6px' },
      h('tr', {}, h('th', {}, 'Medicine'), h('th', {}, 'Dose'), h('th', {}, 'How often'), h('th', {}, 'Days')),
      ex.medicines.map((m) => h('tr', {}, h('td', {}, m.name), h('td', {}, m.strength), h('td', {}, m.frequency), h('td', {}, m.duration))))),
    (ex.lab_results ?? []).length > 0 && h('div', { class: 'scroll-x' }, h('table', { class: 't', style: 'margin-top:6px' },
      h('tr', {}, h('th', {}, 'Test'), h('th', {}, 'Result'), h('th', {}, 'Normal range')),
      ex.lab_results.map((l) => h('tr', {}, h('td', {}, l.test),
        h('td', { class: l.flag === 'high' ? 'flag-high' : l.flag === 'low' ? 'flag-low' : '' }, `${l.value} ${l.unit}`), h('td', { class: 'small muted' }, l.reference_range))))),
    (ex.procedures ?? []).length > 0 && h('p', { class: 'small', style: 'margin-top:6px' }, h('b', {}, 'Procedures: '), ex.procedures.join('; ')),
    ex.notes && h('p', { class: 'small muted', style: 'margin-top:6px' }, ex.notes),
    h('button', {
      class: 'btn btn-ghost btn-sm', style: 'margin-top:8px;color:var(--red)',
      onclick: async () => {
        if (!confirm(`Remove "${r.title}" from your health record?`)) return;
        try {
          const sb = await db();
          must(await sb.from('medical_records').delete().eq('id', r.id));
          records = records.filter((x) => x.id !== r.id);
          render();
        } catch (e) { toast(e.message, 'error'); }
      },
    }, 'Remove from my record'));
  return h('div', { class: 'card record' },
    r.thumbnail ? h('img', { src: r.thumbnail, alt: '' }) : h('div', { class: 'record-ph' }, r.doc_type === 'lab_report' ? '🧪' : '📄'),
    h('div', { class: 'record-body' },
      h('b', {}, r.title ?? 'Document'),
      h('p', { class: 'small muted' }, `${fmtDate(r.doc_date)} · ${(r.doc_type ?? 'other').replace('_', ' ')} · ${r.source === 'checkin' ? 'from check-in' : 'uploaded'}`),
      docChips(ex), details));
}

async function upload(files, list) {
  const sb = await db();
  for (const file of files) {
    const row = h('div', { class: 'card card-pad row' }, h('div', { class: 'spinner', style: 'width:20px;height:20px;border-width:3px;margin:0' }), `Reading ${file.name}…`);
    list.append(row);
    try {
      let payload, thumb = null;
      if (file.type === 'application/pdf') {
        if (file.size > 2.5e6) throw new Error('PDF too large — please photograph the page instead');
        payload = { base64: await blobToBase64(file), mime: 'application/pdf' };
      }
      else { payload = await shrinkImage(file); thumb = payload.thumb; }
      const ex = await extractDocument(payload);
      const rec = must(await sb.from('medical_records').insert({
        patient_id: patient.id, source: 'upload', doc_type: ex.doc_type, doc_date: isoDateOrNull(ex.date),
        title: ex.title || file.name, extracted: ex, thumbnail: thumb,
      }).select('*').single());
      records = [rec, ...records];
      toast(`Saved: ${rec.title}`, 'ok');
    } catch (e) {
      toast(`${file.name}: ${e.message}`, 'error');
    }
    row.remove();
  }
  render();
}

const DOSHA_TEXT = {
  v: 'light and quick. Warm food, a fixed routine and enough rest keep it balanced.',
  p: 'warm and sharp. Cooling food, regular meals and calm keep it balanced.',
  k: 'steady and strong. Light meals and daily activity keep it balanced.',
};
const MIZAJ_TEXT = {
  hm: 'warm and moist. Moderation in food and regular exercise keep it balanced.',
  hd: 'warm and dry. Cooling, moist food and calm keep it balanced.',
  cm: 'cool and moist. Warm, light food and activity keep it balanced.',
  cd: 'cool and dry. Warm, moist food and good rest keep it balanced.',
};

/** One-line AYUSH summary of a visit, in that visit's system. */
const ayushLine = (ay) => [
  ay.prakriti && `${ay.constitution_name ?? 'Prakriti'} ${ay.prakriti.label}`,
  ay.mizaj && `Mizaj ${ay.mizaj.label}`,
  ay.agni, ay.koshtha,
].filter(Boolean).join(' · ') || 'Assessed';

/** The patient's AYUSH profile: latest constitution / Mizaj and core assessment, and what their doctors examined. */
function viewAyurveda() {
  const withAy = visits.filter((v) => v.ayush);
  if (!withAy.length) return empty('Your AYUSH profile appears here after your first check-in.');
  const latest = withAy[0].ayush;
  const prakAy = withAy.find((v) => v.ayush.prakriti)?.ayush;
  const prak = prakAy?.prakriti;
  const sys = SYSTEMS[(prakAy ?? latest).system] ?? SYSTEMS.ayurvedic;
  const names = prak?.humours ?? sys.humours ?? ['Vata', 'Pitta', 'Kapha'];
  const mizaj = withAy.find((v) => v.ayush.mizaj)?.ayush.mizaj;
  const colors = { v: '#6d8fd6', p: '#e0833b', k: '#4f9d6b' };
  const rows = [['Digestion', latest.agni], ['Bowels', latest.koshtha], ['Sleep', latest.nidra],
    ['Urine', latest.mutra], ['Current imbalance', latest.vikriti && `${latest.vikriti.label}`],
    ...(latest.homoeopathy ?? []), ...(latest.lifestyle ?? [])].filter(([, v]) => v);
  const exams = withAy.filter((v) => v.ayush.exam && Object.keys(v.ayush.exam).length);
  const examText = (ay) => {
    const def = EXAMS[ay.exam_system ?? ay.system] ?? EXAMS.ayurvedic;
    return Object.entries(def.fields).filter(([k]) => ay.exam[k]).map(([k, [n, m]]) => `${n}${n === m ? '' : ` (${m.toLowerCase()})`}: ${ay.exam[k]}`).join(' · ');
  };
  return h('div', { class: 'case-grid', style: 'margin-top:0' },
    h('div', { class: 'card panel' }, h('h3', {}, `${sys.icon} My body type${prak ? ` (${sys.constitution})` : ''}`),
      prak ? h('div', { class: 'stack', style: 'gap:10px' },
        h('b', { style: 'font-size:22px' }, prak.label),
        h('div', { class: 'bars' }, ['v', 'p', 'k'].map((d, i) => h('div', { class: 'bar' }, h('span', {}, names[i]),
          h('div', { class: 'track' }, h('div', { class: 'fill', style: `width:${prak.pct[d]}%;background:${colors[d]}` })), h('span', {}, `${prak.pct[d]}%`)))),
        h('div', { class: 'stack', style: 'gap:4px' }, (prak.dominant ?? []).map((d) => h('p', { class: 'small' }, h('b', {}, `${names['vpk'.indexOf(d)]}: `), DOSHA_TEXT[d])))) :
        !mizaj && h('p', { class: 'muted small' }, 'Choose Ayurveda, Siddha, Unani or Sowa-Rigpa at your next check-in to find out your body type.'),
      mizaj && h('div', { class: 'stack', style: `gap:6px;${prak ? 'margin-top:14px' : ''}` },
        h('p', { class: 'eyebrow' }, '🌙 Temperament (Mizaj, Unani)'),
        h('b', { style: 'font-size:20px' }, mizaj.label), h('p', { class: 'small' }, `${mizaj.english}: ${MIZAJ_TEXT[mizaj.code] ?? ''}`))),
    h('div', { class: 'card panel' }, h('h3', {}, `Latest check-in · ${systemName(latest.system)} · ${fmtDate(withAy[0].created_at)}`),
      rows.length ? h('dl', { class: 'ayur-list' }, rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])) : h('p', { class: 'muted small' }, '—')),
    h('div', { class: 'card panel wide' }, h('h3', {}, '🩺 Examinations by your AYUSH doctor'),
      exams.length ? h('div', { class: 'stack' }, exams.map((v) => h('div', {},
        h('b', { class: 'small' }, `${fmtDate(v.created_at)} · ${systemName(v.ayush.exam_system ?? v.ayush.system)}${v.ayush.exam_by ? ` · ${v.ayush.exam_by}` : ''}`),
        h('p', { class: 'small' }, examText(v.ayush))))) :
        h('p', { class: 'muted small' }, 'No examination recorded yet.')),
    h('p', { class: 'small muted wide', style: 'grid-column:1/-1' }, 'This is a summary of what you told us and what your doctor recorded. Follow your doctor’s advice for diet and treatment.'));
}

function viewVisits() {
  if (!visits.length) return empty('No visits yet.');
  return h('div', { class: 'stack' }, visits.map((v) => {
    const s = v.summary ?? {};
    return h('div', { class: 'card card-pad stack', style: 'gap:8px' },
      h('div', { class: 'row' },
        h('b', {}, `${fmtDate(v.created_at)} · Token ${tokenLabel(v.token_no)}`),
        h('span', { class: 'chip' }, SYSTEM_LABEL[systemOf(v)]), h('span', { class: 'chip' }, STATUS_LABEL[v.status]),
        v.status === 'completed' && h('button', {
          class: 'btn btn-sm', style: 'margin-left:auto',
          onclick: () => downloadJson(buildFhirBundle(patient, v), `my-visit-${v.created_at.slice(0, 10)}-fhir.json`),
        }, '⬇ Download (FHIR)')),
      h('p', {}, h('b', {}, 'What you told us: '), s.chief_complaint ?? v.transcript_english ?? '—'),
      v.ayush && h('p', { class: 'small' }, h('b', {}, '🌿 AYUSH: '), ayushLine(v.ayush)),
      s.patient_recap && h('p', { class: 'small muted', style: 'white-space:pre-line' }, s.patient_recap),
      v.final_diagnosis && h('p', {}, h('b', {}, 'Doctor’s diagnosis: '), v.final_diagnosis),
      v.signed_off_by && h('p', { class: 'small muted' }, `Seen by ${v.signed_off_by} on ${fmtDate(v.signed_off_at)}`));
  }));
}

function viewPrivacy() {
  const consentRows = visits.filter((v) => v.consent).map((v) => {
    const c = v.consent;
    const withdraw = async () => {
      if (!confirm('Withdraw permission to keep documents from this visit? They will be removed from your record.')) return;
      try {
        const sb = await db();
        must(await sb.from('intakes').update({ consent: { ...c, store_records: false, withdrawn_at: new Date().toISOString() } }).eq('id', v.id));
        must(await sb.from('medical_records').delete().eq('intake_id', v.id));
        toast('Permission withdrawn', 'ok');
        load();
      } catch (e) { toast(e.message, 'error'); }
    };
    return h('tr', {},
      h('td', {}, fmtDate(v.created_at)),
      h('td', {}, [c.history && 'History', c.share && 'Share with doctor/HIS', c.store_records && 'Store records', c.abha_link && 'ABHA link'].filter(Boolean).join(', ')),
      h('td', {}, c.withdrawn_at ? h('span', { class: 'small muted' }, `Withdrawn ${fmtDate(c.withdrawn_at)}`)
        : c.store_records ? h('button', { class: 'btn btn-sm', onclick: withdraw }, 'Withdraw') : '—'));
  });

  const login = h('input', { class: 'input', value: patient.login_id ?? patient.phone ?? patient.abha_id ?? '' });
  const oldPw = h('input', { class: 'input', type: 'password', placeholder: 'Current password (if you have one)', autocomplete: 'current-password' });
  const newPw = h('input', { class: 'input', type: 'password', placeholder: 'New password (6+ characters)', autocomplete: 'new-password' });
  const save = async (btn) => {
    btn.disabled = true;
    try {
      const sb = await db();
      must(await sb.rpc('patient_set_credentials', { p_patient: patient.id, p_login: login.value, p_password: newPw.value, p_old_password: oldPw.value || null }));
      patient.login_id = login.value.trim().toLowerCase();
      startSession(patient);
      toast('Login saved', 'ok');
    } catch (e) { btn.disabled = false; toast(e.message, 'error'); }
  };

  return h('div', { class: 'case-grid', style: 'margin-top:0' },
    h('div', { class: 'card panel' }, h('h3', {}, 'Consent given at each visit'),
      consentRows.length ? h('div', { class: 'scroll-x' }, h('table', { class: 't' }, h('tr', {}, h('th', {}, 'Visit'), h('th', {}, 'You allowed'), h('th', {})), consentRows))
        : h('p', { class: 'muted small' }, 'No consent records yet.')),
    h('div', { class: 'card panel stack' }, h('h3', {}, 'Login ID & password'),
      h('label', { class: 'field' }, 'Login ID', login), oldPw, newPw,
      h('div', {}, h('button', { class: 'btn btn-primary', onclick: (e) => save(e.currentTarget) }, 'Save login'))));
}

const empty = (text) => h('div', { class: 'card card-pad center muted' }, text);

// ---- boot ------------------------------------------------------------------------------------
(() => {
  let saved = null;
  try { saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null'); } catch { /* ignore */ }
  saved ? startSession(saved) : screenLogin();
})();
