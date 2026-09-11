// Deterministic intake engine: fixed question bank + rule-based branching, triage and
// Ayurvedic Dashavidha scoring. Gemini never decides what to ask, so it cannot hallucinate
// a question; it only transcribes, translates and summarises.

export const SYMPTOMS = [
  { key: 'fever', label: 'Fever', icon: '🌡️' },
  { key: 'cough', label: 'Cough / cold', icon: '😷' },
  { key: 'breathlessness', label: 'Breathlessness', icon: '🫁' },
  { key: 'chest_pain', label: 'Chest pain', icon: '💔' },
  { key: 'headache', label: 'Headache', icon: '🤕' },
  { key: 'abdominal_pain', label: 'Stomach pain', icon: '😖' },
  { key: 'vomiting', label: 'Vomiting / nausea', icon: '🤮' },
  { key: 'diarrhoea', label: 'Loose motions', icon: '🚽' },
  { key: 'dizziness', label: 'Dizziness / fainting', icon: '😵‍💫' },
  { key: 'joint_pain', label: 'Joint / back pain', icon: '🦴' },
  { key: 'rash', label: 'Skin rash / itching', icon: '🩹' },
  { key: 'fatigue', label: 'Weakness / tiredness', icon: '😴' },
  { key: 'bleeding', label: 'Bleeding / injury', icon: '🩸' },
  { key: 'urinary', label: 'Urine problems', icon: '💧' },
  { key: 'eye_ear', label: 'Eye / ear / throat', icon: '👁️' },
  { key: 'anxiety_low_mood', label: 'Stress / low mood', icon: '😟' },
];
export const SYMPTOM_KEYS = SYMPTOMS.map((s) => s.key);

const YES_NO = [['yes', 'Yes'], ['no', 'No']];
const has = (s, k) => s.symptomKeys.has(k);
const isAyur = (s) => s.system === 'ayurvedic' || s.system === 'integrative';

export const QUESTIONS = [
  // ---- Presenting complaint --------------------------------------------------------------
  { id: 'onset', type: 'single', text: 'When did this problem start?',
    options: [['today', 'Today'], ['1_3d', '1–3 days ago'], ['4_7d', '4–7 days ago'], ['1_4w', '1–4 weeks ago'], ['gt_1m', 'More than a month ago']] },
  { id: 'severity', type: 'scale', text: 'How bad is it right now? (0 = no trouble, 10 = worst ever)', min: 0, max: 10 },
  { id: 'course', type: 'single', text: 'Is it getting better or worse?',
    options: [['better', 'Getting better'], ['same', 'Staying the same'], ['worse', 'Getting worse'], ['on_off', 'Comes and goes']] },

  // ---- Symptom-specific branches ---------------------------------------------------------
  { id: 'chest_radiation', when: (s) => has(s, 'chest_pain'), type: 'single', options: YES_NO,
    text: 'Does the chest pain spread to your arm, jaw or back?' },
  { id: 'chest_sweat', when: (s) => has(s, 'chest_pain'), type: 'single', options: YES_NO,
    text: 'With the pain, are you sweating, feeling faint or short of breath?' },
  { id: 'breath_when', when: (s) => has(s, 'breathlessness'), type: 'single', text: 'When do you feel short of breath?',
    options: [['exertion', 'Only when walking or working'], ['night', 'When lying down at night'], ['rest', 'Even while resting']] },
  { id: 'fever_grade', when: (s) => has(s, 'fever'), type: 'single', text: 'How high has the fever been?',
    options: [['mild', 'Mild, below 100°F'], ['moderate', '100–102°F'], ['very_high', 'Above 103°F'], ['unknown', 'Not measured']] },
  { id: 'fever_chills', when: (s) => has(s, 'fever'), type: 'single', options: YES_NO, text: 'Do you get chills or shivering?' },
  { id: 'cough_type', when: (s) => has(s, 'cough'), type: 'single', text: 'What kind of cough is it?',
    options: [['dry', 'Dry cough'], ['phlegm', 'With phlegm'], ['blood', 'With blood']] },
  { id: 'headache_sudden', when: (s) => has(s, 'headache'), type: 'single', options: YES_NO,
    text: 'Did the headache start suddenly, and is it the worst you have ever had?' },
  { id: 'abdo_site', when: (s) => has(s, 'abdominal_pain'), type: 'multi', text: 'Where is the stomach pain?',
    options: [['upper', 'Upper belly'], ['around_navel', 'Around the navel'], ['lower_right', 'Lower right'], ['lower_left', 'Lower left'], ['all_over', 'All over']] },
  { id: 'vomit_blood', when: (s) => has(s, 'vomiting'), type: 'single', options: YES_NO,
    text: 'Is there blood or dark coffee-coloured material in the vomit?' },
  { id: 'stool_blood', when: (s) => has(s, 'diarrhoea'), type: 'single', options: YES_NO,
    text: 'Is there blood in the stool, or is it black?' },
  { id: 'faint_lost', when: (s) => has(s, 'dizziness'), type: 'single', options: YES_NO,
    text: 'Did you fall down or lose consciousness?' },
  { id: 'bleeding_amount', when: (s) => has(s, 'bleeding'), type: 'single', text: 'How much bleeding is there?',
    options: [['minor', 'A little, it has stopped'], ['ongoing', 'Still bleeding slowly'], ['heavy', 'Heavy, not stopping']] },
  { id: 'self_harm', when: (s) => has(s, 'anxiety_low_mood'), type: 'single', text: 'Have you had thoughts of harming yourself?',
    options: [['yes', 'Yes'], ['no', 'No'], ['skip', 'Prefer not to say']] },
  { id: 'pregnant', when: (s) => s.gender === 'female' && s.age >= 12 && s.age <= 50, type: 'single',
    text: 'Could you be pregnant?', options: [['yes', 'Yes'], ['no', 'No'], ['unsure', 'Not sure']] },
  { id: 'associated', type: 'multi', exclusive: 'none', text: 'Do you also have any of these?',
    options: [['fever', 'Fever'], ['cough', 'Cough'], ['breathlessness', 'Breathlessness'], ['vomiting', 'Vomiting'],
      ['weight_loss', 'Weight loss'], ['poor_sleep', 'Poor sleep'], ['none', 'None of these']] },

  // ---- History ---------------------------------------------------------------------------
  { id: 'chronic', type: 'multi', exclusive: 'none', text: 'Do you have any long-term illness?',
    options: [['diabetes', 'Diabetes / sugar'], ['hypertension', 'High BP'], ['heart', 'Heart disease'], ['asthma_copd', 'Asthma / COPD'],
      ['thyroid', 'Thyroid'], ['kidney', 'Kidney disease'], ['tb_past', 'TB (past or current)'], ['none', 'None']] },
  { id: 'meds', type: 'text', optional: true, text: 'Which medicines do you take regularly?' },
  { id: 'allergy', type: 'single', text: 'Are you allergic to any medicine?',
    options: [['no', 'No'], ['yes', 'Yes'], ['unknown', "Don't know"]] },
  { id: 'allergy_detail', when: (s) => s.answers.allergy === 'yes', type: 'text', text: 'Which medicine are you allergic to?' },
  { id: 'habits', type: 'multi', exclusive: 'none', text: 'Do you use any of these?',
    options: [['smoking', 'Smoking'], ['alcohol', 'Alcohol'], ['tobacco', 'Chewing tobacco / gutka'], ['none', 'None']] },

  // ---- Ayurveda: Dashavidha Pariksha (patient-reportable parts) --------------------------
  { id: 'ay_frame', when: isAyur, dasha: 'prakriti', type: 'single', text: 'How is your natural body frame?',
    options: [['v', 'Thin and light, hard to gain weight'], ['p', 'Medium and muscular'], ['k', 'Broad and heavy, gain weight easily']] },
  { id: 'ay_skin', when: isAyur, dasha: 'prakriti', type: 'single', text: 'How is your skin usually?',
    options: [['v', 'Dry, rough, feels cold'], ['p', 'Warm, soft, gets rashes or acne'], ['k', 'Thick, smooth and oily']] },
  { id: 'ay_hunger', when: isAyur, dasha: 'prakriti', type: 'single', text: 'How is your hunger usually?',
    options: [['v', 'Irregular — sometimes hungry, sometimes not'], ['p', 'Strong — irritable if a meal is missed'], ['k', 'Steady but low — can skip meals easily']] },
  { id: 'ay_sleep', when: isAyur, dasha: 'prakriti', type: 'single', text: 'How do you usually sleep?',
    options: [['v', 'Light, easily disturbed'], ['p', 'Moderate and sound'], ['k', 'Deep and long, hard to wake']] },
  { id: 'ay_mind', when: isAyur, dasha: 'prakriti', type: 'single', text: 'Under stress you usually become…',
    options: [['v', 'Anxious or worried'], ['p', 'Irritable or angry'], ['k', 'Calm, quiet or slow']] },
  { id: 'ay_climate', when: isAyur, dasha: 'prakriti', type: 'single', text: 'Which weather troubles you the most?',
    options: [['v', 'Cold and windy'], ['p', 'Hot and sunny'], ['k', 'Cold and damp']] },
  { id: 'ay_vikriti', when: isAyur, dasha: 'vikriti', type: 'multi', exclusive: 'none', text: 'Which of these are troubling you these days?',
    options: [['v_gas', 'Gas, bloating or constipation'], ['v_joint', 'Joint pain or cracking'], ['v_dry', 'Dryness or restlessness'],
      ['p_acid', 'Acidity or burning'], ['p_loose', 'Loose stools'], ['p_heat', 'Feeling hot, rashes'],
      ['k_heavy', 'Heaviness or lethargy'], ['k_mucus', 'Congestion or mucus'], ['k_slow', 'Slow digestion after meals'], ['none', 'None']] },
  { id: 'ay_samhanana', when: isAyur, dasha: 'samhanana', type: 'single', text: 'How firm and compact is your body?',
    options: [['avara', 'Loose and weak'], ['madhyama', 'Moderately firm'], ['pravara', 'Very firm and well-knit']] },
  { id: 'ay_height', when: isAyur, dasha: 'pramana', type: 'number', optional: true, min: 50, max: 230, unit: 'cm', text: 'What is your height (cm)?' },
  { id: 'ay_weight', when: isAyur, dasha: 'pramana', type: 'number', optional: true, min: 3, max: 250, unit: 'kg', text: 'What is your weight (kg)?' },
  { id: 'ay_satmya', when: isAyur, dasha: 'satmya', type: 'multi', text: 'Which tastes do you eat most or crave?',
    options: [['sweet', 'Sweet'], ['sour', 'Sour'], ['salty', 'Salty'], ['pungent', 'Spicy'], ['bitter', 'Bitter'], ['astringent', 'Astringent']] },
  { id: 'ay_diet', when: isAyur, dasha: 'satmya', type: 'single', text: 'What is your diet?',
    options: [['veg', 'Vegetarian'], ['egg', 'Vegetarian + eggs'], ['nonveg', 'Non-vegetarian']] },
  { id: 'ay_sattva', when: isAyur, dasha: 'sattva', type: 'single', text: 'When facing pain or bad news, you…',
    options: [['avara', 'Get easily overwhelmed'], ['madhyama', 'Cope with some support'], ['pravara', 'Stay steady and composed']] },
  { id: 'ay_ahara', when: isAyur, dasha: 'aharashakti', type: 'single', text: 'How much food can you eat and digest comfortably?',
    options: [['avara', 'Little — feel heavy easily'], ['madhyama', 'A normal amount'], ['pravara', 'A lot — digest easily']] },
  { id: 'ay_vyayama', when: isAyur, dasha: 'vyayamashakti', type: 'single', text: 'How much physical work can you do before tiring?',
    options: [['avara', 'I tire quickly'], ['madhyama', 'Moderate work'], ['pravara', 'Heavy work without tiring']] },
  { id: 'ay_bowel', when: isAyur, dasha: 'mala', type: 'single', text: 'How are your bowel movements?',
    options: [['regular', 'Regular, daily'], ['constipated', 'Hard / constipated'], ['loose', 'Loose / frequent'], ['variable', 'Irregular']] },
];

const byId = Object.fromEntries(QUESTIONS.map((q) => [q.id, q]));
export const questionById = (id) => byId[id];

/** state: { system, age, gender, symptomKeys:Set, answers:{} } */
export function applicable(state) {
  return QUESTIONS.filter((q) => !q.when || q.when(state));
}

export function nextQuestion(state) {
  return applicable(state).find((q) => !(q.id in state.answers)) ?? null;
}

export function progress(state) {
  const list = applicable(state);
  return { done: list.filter((q) => q.id in state.answers).length, total: list.length };
}

/** Answers to "associated" can reveal new symptoms that unlock more branches. */
export function syncSymptomKeys(state) {
  for (const v of state.answers.associated ?? []) if (SYMPTOM_KEYS.includes(v)) state.symptomKeys.add(v);
}

/** Human-readable Q&A list (English) for the doctor + the summary prompt. */
export function answersForDoctor(answers) {
  const out = [];
  for (const q of QUESTIONS) {
    if (!(q.id in answers)) continue;
    const a = answers[q.id];
    let text;
    if (a === null || a === '') text = 'Skipped';
    else if (q.options) {
      const label = (v) => q.options.find(([k]) => k === v)?.[1] ?? v;
      text = Array.isArray(a) ? a.map(label).join(', ') : label(a);
    } else text = `${a}${q.unit ? ' ' + q.unit : ''}`;
    out.push({ id: q.id, dasha: q.dasha ?? null, question: q.text, answer: text });
  }
  return out;
}

// ---- Rule-based red-flag triage ------------------------------------------------------------
const RED_KEYWORDS = [
  [/unconscious|passed out|fainted|behosh/i, 'Loss of consciousness reported'],
  [/seizure|convulsion|fits\b/i, 'Seizure reported'],
  [/stroke|face (is )?droop|slurred speech|one side (of the )?body (is )?weak|paralys/i, 'Possible stroke signs'],
  [/can(no|')t breathe|unable to breathe|choking/i, 'Severe breathing difficulty'],
  [/suicid|kill myself|end my life|self[- ]harm/i, 'Risk of self-harm'],
  [/vomit(ing)? blood|blood in vomit|black stool|blood in stool/i, 'Possible GI bleed'],
  [/snake ?bite|poison|swallowed (acid|pesticide)/i, 'Envenomation / poisoning'],
  [/crushing chest|chest (pain|tightness).*(arm|jaw|sweat)/i, 'Possible cardiac chest pain'],
];

export function ruleTriage(state, englishText = '') {
  const a = state.answers;
  const red = [], amber = [];
  if (has(state, 'chest_pain') && (a.chest_radiation === 'yes' || a.chest_sweat === 'yes')) red.push('Chest pain with radiation / sweating — rule out ACS');
  if (has(state, 'chest_pain') && state.age >= 40 && !red.length) amber.push('Chest pain, age ≥ 40');
  if (a.breath_when === 'rest') red.push('Breathless at rest');
  if (a.headache_sudden === 'yes') red.push('Sudden worst-ever headache');
  if (a.cough_type === 'blood') red.push('Coughing blood');
  if (a.vomit_blood === 'yes' || a.stool_blood === 'yes') red.push('Possible GI bleed');
  if (a.bleeding_amount === 'heavy') red.push('Uncontrolled bleeding');
  if (a.faint_lost === 'yes') red.push('Syncope / loss of consciousness');
  if (a.self_harm === 'yes') red.push('Thoughts of self-harm');
  if (a.pregnant === 'yes' && (has(state, 'abdominal_pain') || has(state, 'bleeding'))) red.push('Pregnant with pain / bleeding');
  if (a.fever_grade === 'very_high') amber.push('High-grade fever > 103°F');
  if (has(state, 'fever') && ['1_4w', 'gt_1m'].includes(a.onset)) amber.push('Prolonged fever');
  if (has(state, 'fever') && has(state, 'rash')) amber.push('Fever with rash');
  if (typeof a.severity === 'number' && a.severity >= 8) amber.push(`Severity ${a.severity}/10`);
  if ((a.associated ?? []).includes('weight_loss') && (has(state, 'cough') || has(state, 'fever'))) amber.push('Weight loss with cough / fever — screen for TB');
  if (state.age >= 75) amber.push('Elderly patient');
  for (const [re, label] of RED_KEYWORDS) if (re.test(englishText)) red.push(label);

  const flags = [...new Set(red)].map((f) => ({ flag: f, level: 'red', source: 'rules' }))
    .concat([...new Set(amber)].map((f) => ({ flag: f, level: 'amber', source: 'rules' })));
  return { level: red.length ? 'red' : amber.length ? 'amber' : 'green', flags };
}

const RANK = { red: 0, amber: 1, green: 2 };
export const worstLevel = (...levels) => levels.filter(Boolean).sort((x, y) => RANK[x] - RANK[y])[0] ?? 'green';

// ---- Ayurveda: deterministic Dashavidha computation ----------------------------------------
const GRADE = { avara: 'Avara (low)', madhyama: 'Madhyama (medium)', pravara: 'Pravara (high)' };
const DOSHA = { v: 'Vata', p: 'Pitta', k: 'Kapha' };

function doshaMix(scores) {
  const total = scores.v + scores.p + scores.k;
  if (!total) return null;
  const pct = Object.fromEntries(Object.entries(scores).map(([d, n]) => [d, Math.round((n / total) * 100)]));
  const sorted = Object.entries(pct).sort((a, b) => b[1] - a[1]);
  const label = sorted[0][1] - sorted[1][1] <= 15 ? `${DOSHA[sorted[0][0]]}-${DOSHA[sorted[1][0]]}` : DOSHA[sorted[0][0]];
  return { pct, label };
}

export function computeAyush(state) {
  const a = state.answers;
  const prak = { v: 0, p: 0, k: 0 };
  for (const q of QUESTIONS) if (q.dasha === 'prakriti' && DOSHA[a[q.id]]) prak[a[q.id]]++;
  const vik = { v: 0, p: 0, k: 0 };
  for (const v of a.ay_vikriti ?? []) if (v !== 'none') vik[v[0]]++;

  const bmi = a.ay_height && a.ay_weight ? +(a.ay_weight / (a.ay_height / 100) ** 2).toFixed(1) : null;
  const vaya = state.age == null ? null : state.age < 16 ? 'Bala (childhood)' : state.age <= 70 ? 'Madhya (middle age)' : 'Vriddha (old age)';
  const label = (id) => questionById(id).options.find(([k]) => k === a[id])?.[1];

  const prakriti = doshaMix(prak);
  const vikriti = doshaMix(vik);
  return {
    prakriti,
    vikriti,
    dashavidha: [
      { key: 'prakriti', name: 'Prakriti', meaning: 'Constitution', value: prakriti ? `${prakriti.label} (V${prakriti.pct.v} P${prakriti.pct.p} K${prakriti.pct.k})` : null },
      { key: 'vikriti', name: 'Vikriti', meaning: 'Current imbalance', value: vikriti ? `${vikriti.label} aggravation` : (a.ay_vikriti?.includes('none') ? 'No imbalance reported' : null) },
      { key: 'sara', name: 'Sara', meaning: 'Tissue excellence', value: null, exam: true },
      { key: 'samhanana', name: 'Samhanana', meaning: 'Body compactness', value: GRADE[a.ay_samhanana] ?? null },
      { key: 'pramana', name: 'Pramana', meaning: 'Body measurements', value: bmi ? `${a.ay_height} cm, ${a.ay_weight} kg, BMI ${bmi}` : null },
      { key: 'satmya', name: 'Satmya', meaning: 'Habituation / suitability', value: [(a.ay_satmya ?? []).join(', '), label('ay_diet')].filter(Boolean).join(' · ') || null },
      { key: 'sattva', name: 'Sattva', meaning: 'Mental strength', value: GRADE[a.ay_sattva] ?? null },
      { key: 'aharashakti', name: 'Aharashakti', meaning: 'Digestive capacity', value: GRADE[a.ay_ahara] ?? null },
      { key: 'vyayamashakti', name: 'Vyayamashakti', meaning: 'Exercise capacity', value: GRADE[a.ay_vyayama] ?? null },
      { key: 'vaya', name: 'Vaya', meaning: 'Age group', value: vaya },
    ],
    bmi,
    mala: label('ay_bowel') ?? null,
  };
}

/** Flat English string table for translating the question bank in one Gemini call. */
export function questionStrings() {
  const out = {};
  for (const q of QUESTIONS) {
    out[`q.${q.id}`] = q.text;
    for (const [v, l] of q.options ?? []) out[`q.${q.id}.${v}`] = l;
  }
  for (const s of SYMPTOMS) out[`sym.${s.key}`] = s.label;
  return out;
}
