// Minimal FHIR R4 collection bundle for EMR / ABDM hand-off after doctor sign-off.
// Deterministic mapping — no AI involved.

const uuid = () => crypto.randomUUID();
const ref = (e) => ({ reference: `urn:uuid:${e.id}` });

export function buildFhirBundle(patient, intake) {
  const s = intake.summary ?? {};
  const pat = {
    id: uuid(),
    resourceType: 'Patient',
    identifier: patient.abha_id ? [{ system: 'https://healthid.abdm.gov.in', value: patient.abha_id }] : [],
    name: [{ text: patient.full_name }],
    gender: ['male', 'female', 'other'].includes(patient.gender) ? patient.gender : 'unknown',
    telecom: patient.phone ? [{ system: 'phone', value: patient.phone }] : [],
    extension: [{ url: 'age-years', valueInteger: patient.age }],
  };
  const enc = {
    id: uuid(),
    resourceType: 'Encounter',
    status: 'finished',
    class: { system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode', code: 'AMB', display: 'ambulatory' },
    subject: ref(pat),
    period: { start: intake.created_at, end: intake.signed_off_at ?? new Date().toISOString() },
    priority: { text: intake.triage_level },
    reasonCode: [{ text: s.chief_complaint ?? intake.transcript_english ?? '' }],
  };
  const resources = [pat, enc];

  const condition = (text, code, system, category) => ({
    id: uuid(),
    resourceType: 'Condition',
    clinicalStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/condition-clinical', code: 'active' }] },
    verificationStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/condition-ver-status', code: category === 'final' ? 'confirmed' : 'provisional' }] },
    code: { text, ...(code ? { coding: [{ system, code, display: text }] } : {}) },
    subject: ref(pat),
    encounter: ref(enc),
  });

  if (intake.final_diagnosis) resources.push(condition(intake.final_diagnosis, null, null, 'final'));
  for (const c of s.icd11 ?? []) resources.push(condition(c.title, c.code, 'http://id.who.int/icd/release/11/mms', 'provisional'));
  for (const n of s.ayush?.namaste ?? []) resources.push(condition(n.term, n.code, 'https://namaste.ayush.gov.in', 'provisional'));

  for (const m of s.current_medications ?? []) {
    resources.push({ id: uuid(), resourceType: 'MedicationStatement', status: 'active', medicationCodeableConcept: { text: m }, subject: ref(pat), context: ref(enc) });
  }
  for (const a of s.allergies ?? []) {
    resources.push({ id: uuid(), resourceType: 'AllergyIntolerance', code: { text: a }, patient: ref(pat) });
  }
  for (const doc of intake.documents ?? []) {
    for (const l of doc.extracted?.lab_results ?? []) {
      const num = parseFloat(l.value);
      resources.push({
        id: uuid(),
        resourceType: 'Observation',
        status: 'final',
        category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/observation-category', code: 'laboratory' }] }],
        code: { text: l.test },
        subject: ref(pat),
        effectiveDateTime: /^\d{4}-\d{2}-\d{2}$/.test(doc.extracted.date) ? doc.extracted.date : undefined,
        ...(Number.isFinite(num) ? { valueQuantity: { value: num, unit: l.unit } } : { valueString: l.value }),
        interpretation: l.flag && l.flag !== 'unknown' ? [{ text: l.flag }] : undefined,
        referenceRange: l.reference_range ? [{ text: l.reference_range }] : undefined,
      });
    }
  }
  resources.push({
    id: uuid(),
    resourceType: 'ClinicalImpression',
    status: 'completed',
    subject: ref(pat),
    encounter: ref(enc),
    assessor: { display: intake.signed_off_by },
    summary: [s.hpi, intake.doctor_notes].filter(Boolean).join('\n\nDoctor notes: '),
  });

  return {
    resourceType: 'Bundle',
    id: uuid(),
    type: 'collection',
    timestamp: new Date().toISOString(),
    entry: resources.map((r) => ({ fullUrl: `urn:uuid:${r.id}`, resource: r })),
  };
}

export function downloadJson(obj, filename) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: 'application/fhir+json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
