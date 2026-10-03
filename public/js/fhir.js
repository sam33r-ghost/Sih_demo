// FHIR R4 document bundle shaped like the ABDM / NRCeS OPConsultRecord: a Composition whose sections follow
// the case sheet, plus the referenced Patient, Encounter, Condition, MedicationStatement, AllergyIntolerance and
// Observation resources. Pushed to the HIS outbox on sign-off. Deterministic mapping — no AI involved.

import { SYSTEMS, EXAMS, systemOf, systemName } from './ayush.js';

const uuid = () => crypto.randomUUID();
const ref = (e) => ({ reference: `urn:uuid:${e.id}` });
const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const narrative = (lines) => ({ status: 'generated', div: `<div xmlns="http://www.w3.org/1999/xhtml">${lines.filter(Boolean).map((l) => `<p>${esc(l)}</p>`).join('')}</div>` });

export function buildFhirBundle(patient, intake) {
  const s = intake.summary ?? {};
  const consent = intake.consent ?? {};
  const linkAbha = patient.abha_id && consent.abha_link !== false;
  const now = new Date().toISOString();

  const pat = {
    id: uuid(),
    resourceType: 'Patient',
    identifier: linkAbha ? [{ system: 'https://healthid.abdm.gov.in', value: patient.abha_id }] : [],
    name: [{ text: patient.full_name }],
    gender: ['male', 'female', 'other'].includes(patient.gender) ? patient.gender : 'unknown',
    telecom: patient.phone ? [{ system: 'phone', value: patient.phone }] : [],
    extension: patient.age != null ? [{ url: 'age-years', valueInteger: patient.age }] : [],
  };
  const enc = {
    id: uuid(),
    resourceType: 'Encounter',
    status: 'finished',
    class: { system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode', code: 'AMB', display: 'ambulatory' },
    subject: ref(pat),
    period: { start: intake.created_at, end: intake.signed_off_at ?? now },
    priority: { text: intake.triage_level },
    serviceType: { text: systemName(systemOf(intake)) },
    reasonCode: [{ text: s.chief_complaint ?? intake.transcript_english ?? '' }],
  };

  const condition = (text, code, system, verification, category) => ({
    id: uuid(),
    resourceType: 'Condition',
    clinicalStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/condition-clinical', code: 'active' }] },
    verificationStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/condition-ver-status', code: verification }] },
    category: [{ text: category }],
    code: { text, ...(code ? { coding: [{ system, code, display: text }] } : {}) },
    subject: ref(pat),
    encounter: ref(enc),
  });

  const complaints = [condition(s.chief_complaint ?? intake.transcript_english ?? 'Not recorded', null, null, 'unconfirmed', 'chief-complaint')];
  const diagnoses = [
    intake.final_diagnosis && condition(intake.final_diagnosis, null, null, 'confirmed', 'encounter-diagnosis'),
    ...(s.icd11 ?? []).map((c) => condition(c.title, c.code, 'http://id.who.int/icd/release/11/mms', 'provisional', 'encounter-diagnosis')),
    ...(s.ayush?.namaste ?? []).map((n) => condition(n.term, n.code, 'https://namaste.ayush.gov.in', 'provisional', 'ayush-diagnosis')),
  ].filter(Boolean);
  const history = [...(s.past_history ?? []), ...(s.past_surgical ?? [])].map((x) => condition(x, null, null, 'unconfirmed', 'problem-list-item'));
  const meds = (s.current_medications ?? []).map((m) => ({
    id: uuid(), resourceType: 'MedicationStatement', status: 'active', medicationCodeableConcept: { text: m }, subject: ref(pat), context: ref(enc),
  }));
  const allergies = (s.allergies ?? []).map((a) => ({ id: uuid(), resourceType: 'AllergyIntolerance', code: { text: a }, patient: ref(pat) }));
  const labs = (intake.documents ?? []).flatMap((doc) => (doc.extracted?.lab_results ?? []).map((l) => {
    const num = parseFloat(l.value);
    return {
      id: uuid(),
      resourceType: 'Observation',
      status: 'final',
      category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/observation-category', code: 'laboratory' }] }],
      code: { text: l.test },
      subject: ref(pat),
      effectiveDateTime: /^\d{4}-\d{2}-\d{2}$/.test(doc.extracted.date ?? '') ? doc.extracted.date : undefined,
      ...(Number.isFinite(num) && /^[\d.]+$/.test(String(l.value).trim()) ? { valueQuantity: { value: num, unit: l.unit } } : { valueString: l.value }),
      interpretation: l.flag && l.flag !== 'unknown' ? [{ text: l.flag }] : undefined,
      referenceRange: l.reference_range ? [{ text: l.reference_range }] : undefined,
    };
  }));

  // AYUSH assessment in the visit's system: patient-reported (constitution / Mizaj / generals / lifestyle / core) and the
  // physician examination of that system (Ashtavidha, Envagai Thervu, Nabz-Baul-Baraz, ...), as Observations.
  const ay = intake.ayush ?? {};
  const sysKey = systemOf(intake);
  const sys = SYSTEMS[ay.system ?? sysKey] ?? SYSTEMS.ayurvedic;
  const ayObs = (name, value) => value && {
    id: uuid(), resourceType: 'Observation', status: 'final',
    category: [{ text: 'ayush-assessment' }], code: { text: name }, subject: ref(pat), encounter: ref(enc), valueString: String(value),
  };
  const humours = ay.prakriti?.humours ?? sys.humours ?? ['Vata', 'Pitta', 'Kapha'];
  const pct = (m) => m && `${m.label} (${['v', 'p', 'k'].map((d, i) => `${humours[i]} ${m.pct[d]}%`).join(', ')})`;
  const examSys = ay.exam_system ?? (sysKey === 'allopathic' ? 'ayurvedic' : sysKey);
  const exam = EXAMS[examSys] ?? EXAMS.ayurvedic;
  const sm = ay.samprapti ?? {};
  const ayurveda = [
    ayObs(`${sys.constitution ?? 'Prakriti'} (constitution)`, pct(ay.prakriti)),
    ayObs(`${sys.imbalance ?? 'Vikriti'} (current imbalance)`, ay.vikriti && `${ay.vikriti.label} aggravation`),
    ayObs('Mizaj (Unani temperament)', ay.mizaj && `${ay.mizaj.label} (${ay.mizaj.english})`),
    ...(ay.homoeopathy ?? []).map(([k, v]) => ayObs(`Homoeopathic general / modality: ${k}`, v)),
    ...(ay.lifestyle ?? []).map(([k, v]) => ayObs(`Lifestyle (Yoga & Naturopathy): ${k}`, v)),
    ayObs(ay.full ? 'Agni (digestive capacity)' : 'Digestion', ay.agni), ayObs(ay.full ? 'Koshtha (bowel nature)' : 'Bowel habit', ay.koshtha),
    ayObs(ay.full ? 'Nidra (sleep)' : 'Sleep', ay.nidra),
    ...Object.entries(exam.fields).map(([k, [name, meaning]]) => ayObs(`${name} (${meaning}) - ${systemName(examSys)} physician examination`, ay.exam?.[k])),
    ayObs('Samprapti (pathogenesis)', [sm.dosha?.length && `Dosha: ${sm.dosha.join(', ')}`, sm.dushya?.length && `Dushya: ${sm.dushya.join(', ')}`,
      sm.srotas?.length && `Srotas: ${sm.srotas.join(', ')}`, sm.agni && `Agni: ${sm.agni}`, sm.ama, sm.site && `Site: ${sm.site}`].filter(Boolean).join('; ')),
  ].filter(Boolean);

  const section = (title, entries, lines = []) => ({
    title,
    code: { text: title },
    ...(entries.length ? { entry: entries.map(ref) } : {}),
    text: narrative(lines.length ? lines : entries.length ? [] : ['Not recorded']),
  });
  const ros = s.review_of_systems ?? {};
  const composition = {
    id: uuid(),
    resourceType: 'Composition',
    meta: { profile: ['https://nrces.in/ndhm/fhir/r4/StructureDefinition/OPConsultRecord'] },
    status: 'final',
    type: { coding: [{ system: 'http://snomed.info/sct', code: '371530004', display: 'Clinical consultation report' }], text: 'OP Consult Record' },
    subject: ref(pat),
    encounter: ref(enc),
    date: intake.signed_off_at ?? now,
    author: [{ display: intake.signed_off_by ?? 'Nidan intake (unsigned)' }],
    title: 'OP Consultation — Nidan pre-consultation history',
    attester: intake.signed_off_by ? [{ mode: 'legal', time: intake.signed_off_at, party: { display: intake.signed_off_by } }] : undefined,
    section: [
      section('Chief complaints', complaints, [s.chief_complaint, s.hpi]),
      section('Medical history', history),
      section('Allergies', allergies),
      section('Medications', meds),
      section('Family history', [], s.family_history ?? []),
      section('Personal history', [], s.personal_history ?? s.social_history ?? []),
      section('Review of systems', [], [ros.positives?.length && `Positive: ${ros.positives.join('; ')}`, ros.negatives?.length && `Negative: ${ros.negatives.join('; ')}`]),
      section('Investigations', labs, s.prior_investigations ?? []),
      section(`AYUSH assessment (${systemName(sysKey)})`, ayurveda, [s.ayush?.system_assessment, s.ayush?.vikriti_assessment, s.ayush?.agni_koshtha,
        ...(ay.nidana ?? []).length ? [`Nidana: ${ay.nidana.join(', ')}`] : []].filter(Boolean)),
      section('Diagnosis', diagnoses),
      section('Clinical notes', [], [intake.doctor_notes, `Summary review: ${intake.summary_status ?? 'draft'}`]),
    ],
  };

  const resources = [composition, pat, enc, ...complaints, ...history, ...allergies, ...meds, ...labs, ...ayurveda, ...diagnoses];
  return {
    resourceType: 'Bundle',
    id: uuid(),
    meta: { profile: ['https://nrces.in/ndhm/fhir/r4/StructureDefinition/DocumentBundle'], lastUpdated: now },
    identifier: { system: 'https://nidan.demo/bundle', value: intake.id },
    type: 'document',
    timestamp: now,
    entry: resources.map((r) => ({ fullUrl: `urn:uuid:${r.id}`, resource: JSON.parse(JSON.stringify(r)) })),
  };
}

export function downloadJson(obj, filename) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: 'application/fhir+json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
