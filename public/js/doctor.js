// Doctor OPD console: live triage-ordered queue (Supabase Realtime), 30-second case summary,
// Dashavidha panel, ask-the-case chat, sign-off and FHIR export.
import { $, $$, h, db, must, toast, timeAgo, tokenLabel, langName } from './core.js';
import { answersForDoctor } from './questions.js';
import { generateSummary, askAboutCase, buildCaseContext } from './ai.js';
import { buildFhirBundle, downloadJson } from './fhir.js';

const SELECT = '*, patient:patients(id, full_name, age, gender, phone, abha_id, preferred_language, auth_method)';
const AUTH_LABEL = { abha: 'ABHA', aadhaar_face: 'Aadhaar face', face_id: 'Face ID' };
const SYSTEM_LABEL = { allopathic: 'Allopathic', ayurvedic: 'Ayurveda', integrative: 'Integrative' };
const STATUS_LABEL = { in_progress: 'Checking in…', waiting: 'Waiting', in_consultation: 'In consultation', completed: 'Completed' };

let intakes = new Map();
let selectedId = null;
let tab = 'active';
const chats = new Map(); // intake id -> [{role, text}]
const knownLevels = new Map();

const nameInput = $('#doctor-name');
try { nameInput.value = localStorage.getItem('nidan_doctor') ?? ''; } catch { /* storage blocked */ }
nameInput.addEventListener('change', () => { try { localStorage.setItem('nidan_doctor', nameInput.value.trim()); } catch { /* ignore */ } });

const tri = (level) => h('span', { class: `tri tri-${level}` }, level === 'red' ? '● Red' : level === 'amber' ? '● Amber' : '● Green');
const startOfDay = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.toISOString(); };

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
  intakes.set(id, row);
  knownLevels.set(id, row.triage_level);
  renderQueue(row.triage_level === 'red' && prev !== 'red' ? id : null);
  if (row.triage_level === 'red' && prev !== 'red' && row.status !== 'completed') redAlert(row);
  if (id === selectedId && !document.activeElement?.closest?.('.case textarea, .case input')) renderCase();
}

async function subscribe() {
  const sb = await db();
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
    onclick: () => { selectedId = r.id; renderQueue(); renderCase(); },
  },
    h('div', { class: 'top' }, h('span', { class: 'tok' }, tokenLabel(r.token_no)), h('span', { class: 'name' }, r.patient?.full_name ?? 'Unknown'), tri(r.triage_level)),
    h('div', { class: 'line' }, r.summary?.one_liner ?? r.summary?.chief_complaint ?? r.transcript_english ?? '—'),
    h('div', { class: 'meta' }, h('span', {}, STATUS_LABEL[r.status]), h('span', {}, SYSTEM_LABEL[r.medical_system]), h('span', {}, `⏱ ${timeAgo(r.created_at)}`)),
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
  return h('div', { class: 'bars' }, h('b', { class: 'small' }, mix.label),
    ...['v', 'p', 'k'].map((d) => h('div', { class: 'bar' }, h('span', {}, { v: 'Vata', p: 'Pitta', k: 'Kapha' }[d]),
      h('div', { class: 'track' }, h('div', { class: 'fill', style: `width:${mix.pct[d]}%;background:${colors[d]}` })), h('span', {}, `${mix.pct[d]}%`))));
}

function renderCase() {
  const r = intakes.get(selectedId);
  const root = $('#case');
  if (!r) { root.replaceChildren(h('div', { class: 'case-empty' }, 'Select a patient.')); return; }
  const p = r.patient ?? {};
  const s = r.summary ?? {};
  const flags = [...new Set([...(r.red_flags ?? []).map((f) => f.flag), ...(s.red_flags ?? [])])];
  const docMeds = (r.documents ?? []).flatMap((d) => (d.extracted?.medicines ?? []).map((m) => ({ ...m, date: d.extracted.date })));
  const docLabs = (r.documents ?? []).flatMap((d) => (d.extracted?.lab_results ?? []).map((l) => ({ ...l, date: d.extracted.date })));
  const qa = answersForDoctor(r.answers ?? {});

  const notes = h('textarea', { class: 'input', rows: 4, placeholder: 'Examination findings, plan…' }, r.doctor_notes ?? '');
  const dx = h('input', { class: 'input', placeholder: 'Final / working diagnosis', value: r.final_diagnosis ?? '' });
  const saveNotes = () => update(r.id, { doctor_notes: notes.value, final_diagnosis: dx.value }).catch((e) => toast(e.message, 'error'));
  notes.addEventListener('blur', saveNotes);
  dx.addEventListener('blur', saveNotes);

  const actions = [];
  if (r.status === 'waiting' || r.status === 'in_progress') {
    actions.push(h('button', { class: 'btn btn-primary', onclick: () => update(r.id, { status: 'in_consultation' }).then(() => { renderQueue(); renderCase(); }) }, '▶ Start consultation'));
  }
  actions.push(h('button', { class: 'btn', onclick: (e) => regenerate(r, e.currentTarget) }, r.summary ? '↻ Regenerate summary' : '✨ Generate summary'));
  if (r.status !== 'completed') {
    actions.push(h('button', { class: 'btn btn-primary', onclick: () => signOff(r, notes.value, dx.value) }, '✔ Sign off'));
  } else {
    actions.push(h('button', { class: 'btn', onclick: () => downloadJson(buildFhirBundle(p, r), `nidan-${tokenLabel(r.token_no)}-fhir.json`) }, '⬇ FHIR bundle'));
  }

  root.replaceChildren(...[
    h('div', { class: 'case-head' },
      h('div', {},
        h('div', { class: 'row' }, h('span', { class: 'eyebrow' }, tokenLabel(r.token_no)), tri(r.triage_level),
          h('span', { class: 'chip' }, SYSTEM_LABEL[r.medical_system]), h('span', { class: 'chip' }, STATUS_LABEL[r.status])),
        h('h2', { style: 'margin-top:6px' }, p.full_name ?? 'Unknown patient'),
        h('p', { class: 'muted' }, [p.age != null && `${p.age} y`, p.gender, p.abha_id && `ABHA ${p.abha_id}`, `via ${AUTH_LABEL[p.auth_method] ?? '—'}`,
          `${langName(r.language)} · ${r.input_mode ?? '—'} intake`, `waiting ${timeAgo(r.created_at)}`].filter(Boolean).join(' · '))),
      h('div', { class: 'actions' }, actions)),

    r.status === 'in_progress' && h('p', { class: 'small muted', style: 'margin-top:10px' }, '⏳ Patient is still answering questions — this view updates live.'),
    h('div', { class: 'one-liner' }, s.one_liner ?? r.transcript_english ?? 'Summary not generated yet.'),
    flags.length > 0 && h('div', { class: 'flags' }, h('b', {}, '🚨 Red flags'), h('ul', {}, flags.map((f) => h('li', {}, f)))),
    s.triage_reason && h('p', { class: 'small muted', style: 'margin-top:8px' }, `Triage: ${s.triage_reason}`),
    r.signed_off_at && h('div', { class: 'signed' }, `✔ Signed off by ${r.signed_off_by || '—'} at ${new Date(r.signed_off_at).toLocaleTimeString()}`),

    h('div', { class: 'case-grid' },
      h('div', { class: 'card panel wide' }, h('h3', {}, 'Presenting complaint'),
        h('p', { style: 'font-weight:700' }, s.chief_complaint ?? '—'),
        h('p', { style: 'margin-top:6px' }, s.hpi ?? r.transcript_english ?? ''),
        (s.symptoms ?? r.symptoms)?.length > 0 && h('div', { class: 'scroll-x', style: 'margin-top:10px' }, h('table', { class: 't' },
          h('tr', {}, h('th', {}, 'Symptom'), h('th', {}, 'Duration'), h('th', {}, 'Severity')),
          (s.symptoms ?? r.symptoms).map((x) => h('tr', {}, h('td', {}, x.name), h('td', {}, x.duration), h('td', {}, x.severity))))),
        s.pertinent_negatives?.length > 0 && h('p', { class: 'small', style: 'margin-top:8px' }, h('b', {}, 'Denies: '), s.pertinent_negatives.join(', '))),

      panel('History', h('div', { class: 'stack', style: 'gap:10px' },
        h('div', {}, h('b', { class: 'small' }, 'Past'), list(s.past_history)),
        h('div', {}, h('b', { class: 'small' }, 'Allergies'), list(s.allergies, 'NKDA / not reported')),
        h('div', {}, h('b', { class: 'small' }, 'Social'), list(s.social_history)))),

      panel('Current medications', list(s.current_medications),
        docMeds.length > 0 && h('div', { class: 'scroll-x', style: 'margin-top:10px' }, h('p', { class: 'small muted' }, 'From scanned prescriptions:'),
          h('table', { class: 't' }, h('tr', {}, h('th', {}, 'Medicine'), h('th', {}, 'Dose'), h('th', {}, 'Freq'), h('th', {}, 'Date')),
            docMeds.map((m) => h('tr', {}, h('td', {}, m.name, m.confidence === 'low' ? ' ⚠' : '', m.generic ? h('div', { class: 'small muted' }, m.generic) : null),
              h('td', {}, m.strength), h('td', {}, m.frequency), h('td', {}, m.date)))))),

      docLabs.length > 0 && panel('Lab values (scanned)', h('div', { class: 'scroll-x' }, h('table', { class: 't' },
        h('tr', {}, h('th', {}, 'Test'), h('th', {}, 'Value'), h('th', {}, 'Ref'), h('th', {}, 'Date')),
        docLabs.map((l) => h('tr', {}, h('td', {}, l.test), h('td', { class: l.flag === 'high' ? 'flag-high' : l.flag === 'low' ? 'flag-low' : '' }, `${l.value} ${l.unit}`),
          h('td', { class: 'small muted' }, l.reference_range), h('td', { class: 'small' }, l.date)))))),

      aiPanel('Considerations',
        s.considerations?.length ? h('div', { class: 'consider' }, s.considerations.map((c) => h('div', {},
          h('b', {}, c.condition), ' ', h('span', { class: 'chip' }, c.likelihood), h('p', { class: 'small muted' }, c.reasoning)))) : h('p', { class: 'muted small' }, '—'),
        s.icd11?.length > 0 && h('p', { class: 'small', style: 'margin-top:8px' }, h('b', {}, 'ICD-11 (provisional): '), s.icd11.map((c) => `${c.code ? c.code + ' ' : ''}${c.title}`).join('; '))),

      aiPanel('Ask / examine', h('div', { class: 'stack', style: 'gap:10px' },
        h('div', {}, h('b', { class: 'small' }, 'Questions to clarify'), list(s.questions_for_doctor, '—')),
        h('div', {}, h('b', { class: 'small' }, 'Investigations to consider'), list(s.suggested_investigations, '—')))),

      r.ayush && h('div', { class: 'card panel wide' },
        h('h3', {}, '🌿 Dashavidha Pariksha'),
        h('div', { class: 'case-grid', style: 'margin-top:0' },
          h('div', {}, h('p', { class: 'eyebrow' }, 'Prakriti (constitution)'), doshaBars(r.ayush.prakriti),
            s.ayush?.prakriti_assessment && h('p', { class: 'small', style: 'margin-top:8px' }, s.ayush.prakriti_assessment)),
          h('div', {}, h('p', { class: 'eyebrow' }, 'Vikriti (current imbalance)'), doshaBars(r.ayush.vikriti),
            s.ayush?.vikriti_assessment && h('p', { class: 'small', style: 'margin-top:8px' }, s.ayush.vikriti_assessment))),
        h('div', { class: 'scroll-x', style: 'margin-top:14px' }, h('table', { class: 't' },
          h('tr', {}, h('th', {}, '#'), h('th', {}, 'Pariksha'), h('th', {}, 'Patient-reported / computed')),
          r.ayush.dashavidha.map((d, i) => h('tr', {}, h('td', {}, i + 1), h('td', {}, h('b', {}, d.name), h('div', { class: 'small muted' }, d.meaning)),
            h('td', {}, d.exam ? h('span', { class: 'muted' }, '🩺 Requires physician examination') : d.value ?? h('span', { class: 'muted' }, 'Not reported')))),
          r.ayush.mala && h('tr', {}, h('td', {}), h('td', {}, h('b', {}, 'Mala'), h('div', { class: 'small muted' }, 'Bowel habit')), h('td', {}, r.ayush.mala)))),
        s.ayush?.namaste?.length > 0 && h('div', { style: 'margin-top:14px' },
          h('p', { class: 'eyebrow' }, 'NAMASTE terminology suggestions ', h('span', { class: 'ai-tag' }, 'AI · verify on portal')),
          h('div', { class: 'consider', style: 'margin-top:6px' }, s.ayush.namaste.map((n) => h('div', {},
            h('b', {}, n.term), n.code && h('span', { class: 'chip', style: 'margin-left:6px' }, n.code), h('p', { class: 'small muted' }, n.rationale))))),
        s.ayush?.ayush_suggestions?.length > 0 && h('div', { style: 'margin-top:12px' }, h('p', { class: 'eyebrow' }, 'Pathya / lifestyle to consider'), list(s.ayush.ayush_suggestions))),

      h('div', { class: 'card panel wide' }, h('h3', {}, 'Doctor notes'),
        h('div', { class: 'stack', style: 'gap:10px' }, dx, notes)),

      chatPanel(r),

      h('div', { class: 'card panel wide' },
        h('details', { class: 'raw' }, h('summary', {}, `Questionnaire answers (${qa.length})`),
          h('div', { class: 'scroll-x', style: 'margin-top:10px' }, h('table', { class: 't' },
            qa.map((x) => h('tr', {}, h('td', { class: 'small' }, x.dasha ? `🌿 ${x.question}` : x.question), h('td', {}, h('b', {}, x.answer))))))),
        h('details', { class: 'raw', style: 'margin-top:10px' }, h('summary', {}, 'Original patient words'),
          h('p', { style: 'margin-top:8px' }, r.transcript_original ?? '—'),
          h('p', { class: 'muted small', style: 'margin-top:6px' }, r.transcript_english ?? ''))),
    ),
  ].filter((n) => n instanceof Node));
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
      const ctx = { ...buildCaseContext(r.patient, r), ai_summary: r.summary, doctor_notes: r.doctor_notes };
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
  return h('div', { class: 'card panel wide' }, h('h3', {}, 'Ask Nidan about this case', h('span', { class: 'ai-tag' }, 'Gemini')),
    box, h('div', { class: 'row', style: 'margin-top:10px;flex-wrap:nowrap' }, input, h('button', { class: 'btn btn-primary', onclick: send }, 'Ask')));
}

async function regenerate(r, btn) {
  btn.disabled = true;
  btn.textContent = 'Generating…';
  try {
    const summary = await generateSummary(buildCaseContext(r.patient, r));
    await update(r.id, { summary });
    toast('Summary updated', 'ok');
  } catch (e) { toast(e.message, 'error'); }
  renderQueue();
  renderCase();
}

async function signOff(r, notes, dx) {
  const doctor = nameInput.value.trim();
  if (!doctor) { nameInput.focus(); return toast('Enter your name (top right) to sign off.', 'error'); }
  if (!confirm(`Sign off ${r.patient?.full_name}'s case and export FHIR bundle?`)) return;
  try {
    await update(r.id, { status: 'completed', doctor_notes: notes, final_diagnosis: dx, signed_off_by: doctor, signed_off_at: new Date().toISOString() });
    downloadJson(buildFhirBundle(r.patient, intakes.get(r.id)), `nidan-${tokenLabel(r.token_no)}-fhir.json`);
    toast('Signed off · FHIR bundle exported', 'ok');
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
      h('p', { class: 'small' }, 'See README → Setup.'))));
    $('#live-pill').className = 'pill bad';
    $('#live-pill').lastChild.textContent = 'Offline';
  }
})();
