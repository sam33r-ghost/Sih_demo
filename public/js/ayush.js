// The AYUSH umbrella in one place: Ayurveda, Yoga & Naturopathy, Unani, Siddha, Sowa-Rigpa and Homoeopathy.
// Each system keeps its own case-taking vocabulary (constitution, examination) so the kiosk, the OPD console, the
// health record and the FHIR export all describe a visit in that system's terms.

export const SYSTEMS = {
  ayurvedic: { name: 'Ayurveda', icon: '🌿', desc: 'Dashavidha Pariksha, Prakriti and Agni',
    constitution: 'Prakriti', humours: ['Vata', 'Pitta', 'Kapha'], imbalance: 'Vikriti' },
  unani: { name: 'Unani', icon: '🌙', desc: 'Mizaj (temperament) and the six essentials of health',
    constitution: 'Mizaj' },
  siddha: { name: 'Siddha', icon: '🪔', desc: 'Udal Thathuvam (Vatham, Pitham, Kabam) and Envagai Thervu',
    constitution: 'Udal Thathuvam', humours: ['Vatham', 'Pitham', 'Kabam'], imbalance: 'Mukkutram imbalance' },
  homoeopathy: { name: 'Homoeopathy', icon: '💧', desc: 'Totality of symptoms: mind, generals and modalities',
    constitution: 'Homoeopathic generals' },
  yoga_naturopathy: { name: 'Yoga & Naturopathy', icon: '🧘', desc: 'Lifestyle, stress, breathing and natural diet',
    constitution: 'Lifestyle profile' },
  sowa_rigpa: { name: 'Sowa-Rigpa', icon: '🏔️', desc: 'Constitution by rLung, mKhris-pa and Bad-kan',
    constitution: 'Constitution (nyes-pa)', humours: ['rLung', 'mKhris-pa', 'Bad-kan'], imbalance: 'Nyes-pa imbalance' },
  integrative: { name: 'AYUSH + modern medicine', icon: '🤝', desc: 'Integrated care: Ayurveda with modern medicine',
    constitution: 'Prakriti', humours: ['Vata', 'Pitta', 'Kapha'], imbalance: 'Vikriti' },
  allopathic: { name: 'Modern medicine', icon: '🩺', desc: 'Allopathy (MBBS doctor)' },
};

/** Order on the consultation-choice screen: the AYUSH systems first, modern medicine last. */
export const SYSTEM_ORDER = ['ayurvedic', 'unani', 'siddha', 'homoeopathy', 'yoga_naturopathy', 'sowa_rigpa', 'integrative', 'allopathic'];
export const systemName = (k) => SYSTEMS[k]?.name ?? k ?? '';

/**
 * The visit's system. The chosen system is always kept in answers._system: databases created before all six AYUSH
 * systems were allowed store only allopathic / ayurvedic / integrative in medical_system.
 */
export const systemOf = (intake) => intake?.answers?._system ?? intake?.medical_system ?? 'allopathic';

// ---- physician examination, per system: key -> [name, meaning, options | null for free text] ----------------------
const ASHTAVIDHA = {
  nadi: ['Nadi', 'Pulse', ['Vataja (sarpa gati, snake-like)', 'Pittaja (manduka gati, frog-like)', 'Kaphaja (hamsa gati, swan-like)',
    'Vata-Pittaja', 'Pitta-Kaphaja', 'Vata-Kaphaja', 'Sannipatika']],
  mutra: ['Mutra', 'Urine', ['Prakrita (normal)', 'Peeta (yellow)', 'Rakta (reddish)', 'Avila (turbid)', 'Alpa (scanty)', 'Bahu (excess)']],
  mala: ['Mala', 'Stool', ['Prakrita (normal)', 'Sama (with Ama, sticky / foul)', 'Baddha (hard)', 'Drava (loose)', 'Shushka (dry)']],
  jihva: ['Jihva', 'Tongue', ['Alipta (clean)', 'Lipta / Sama (coated, Ama)', 'Ruksha, sphutita (dry, cracked: Vata)',
    'Rakta-peeta (red-yellow: Pitta)', 'Shweta, pichchhila (white, slimy: Kapha)']],
  shabda: ['Shabda', 'Voice', ['Prakrita (normal)', 'Ruksha, kshama (dry, weak: Vata)', 'Tikshna, spashta (sharp: Pitta)', 'Guru, gambhira (heavy, deep: Kapha)']],
  sparsha: ['Sparsha', 'Touch / skin', ['Prakrita (normal)', 'Ushna (warm)', 'Sheeta (cold)', 'Ruksha (dry)', 'Snigdha (oily, smooth)', 'Ardra (moist)']],
  drik: ['Drik', 'Eyes', ['Prakrita (normal)', 'Pandu (pale)', 'Peeta (yellowish)', 'Rakta (reddish)', 'Ruksha, dhumra (dry, dusky)']],
  akriti: ['Akriti', 'Build', ['Krisha (lean)', 'Madhyama (medium)', 'Sthula (heavy)']],
  sara: ['Sara', 'Tissue excellence (Dashavidha)', ['Pravara (excellent)', 'Madhyama (medium)', 'Avara (low)']],
  darshana: ['Darshana', 'Inspection', null],
  sparshana: ['Sparshana', 'Palpation', null],
};

export const EXAMS = {
  ayurvedic: { title: 'Ashtavidha · Trividha Pariksha', fields: ASHTAVIDHA },
  integrative: { title: 'Ashtavidha · Trividha Pariksha', fields: ASHTAVIDHA },
  siddha: { title: 'Envagai Thervu (eightfold examination)', fields: {
    naadi: ['Naadi', 'Pulse', ['Vatham', 'Pitham', 'Kabam', 'Vatha-Pitham', 'Pitha-Kabam', 'Vatha-Kabam', 'Thontham (all three)']],
    sparisam: ['Sparisam', 'Touch', ['Normal', 'Veppam (warm)', 'Thatpam (cold)', 'Dry', 'Moist / sweaty']],
    naa: ['Naa', 'Tongue', ['Normal', 'Coated', 'Dry, cracked', 'Pale', 'Red']],
    niram: ['Niram', 'Complexion', ['Normal', 'Dark', 'Yellowish', 'Pale', 'Reddish']],
    mozhi: ['Mozhi', 'Voice', ['Normal', 'Low', 'High-pitched', 'Hoarse']],
    vizhi: ['Vizhi', 'Eyes', ['Normal', 'Pale', 'Yellowish', 'Reddish', 'Dry']],
    malam: ['Malam', 'Stool', ['Normal', 'Hard', 'Loose', 'Dark', 'With mucus']],
    moothiram: ['Moothiram', 'Urine', ['Normal', 'Yellow', 'Reddish', 'Scanty', 'Frothy']],
    neikuri: ['Neikuri', 'Oil-drop sign on urine', ['Snake-like spread (Vatham)', 'Ring-like spread (Pitham)', 'Pearl-like drop (Kabam)', 'Mixed']],
  } },
  unani: { title: 'Nabz · Baul · Baraz (Unani examination)', fields: {
    nabz: ['Nabz', 'Pulse', ['Mutawassit (moderate)', 'Qawi (strong)', 'Zaeef (weak)', 'Sare (fast)', 'Batee (slow)']],
    baul_colour: ['Baul', 'Urine colour', ['Normal', 'Asfar (yellow)', 'Ahmar (reddish)', 'Abyaz (pale / white)', 'Aswad (dark)']],
    baul_quality: ['Baul', 'Urine consistency', ['Normal', 'Thick', 'Thin', 'Frothy', 'With sediment']],
    baraz: ['Baraz', 'Stool', ['Normal', 'Hard', 'Loose', 'With mucus', 'Dark']],
    lisan: ['Lisan', 'Tongue', ['Normal', 'Coated', 'Dry', 'Red', 'Pale']],
    mizaj_physician: ['Mizaj', 'Temperament (physician)', ['Damvi (sanguine: hot-moist)', 'Safravi (bilious: hot-dry)',
      'Balghami (phlegmatic: cold-moist)', 'Saudavi (melancholic: cold-dry)']],
    notes: ['Asbab-e-Sitta Zarooriya', 'Six essentials: notes', null],
  } },
  homoeopathy: { title: 'Homoeopathic case analysis', fields: {
    thermal: ['Thermal reaction', 'Physician confirmed', ['Chilly', 'Hot', 'Ambithermal']],
    miasm: ['Miasm', 'Dominant miasm', ['Psoric', 'Sycotic', 'Syphilitic', 'Tubercular', 'Mixed']],
    constitution: ['Constitution', 'Constitutional type', null],
    rubrics: ['Key rubrics', 'For repertorisation', null],
    remedy: ['Remedy considered', 'Physician decision', null],
  } },
  yoga_naturopathy: { title: 'Yoga & Naturopathy assessment', fields: {
    posture: ['Posture', 'Observation', ['Normal', 'Forward head', 'Rounded shoulders', 'Increased lordosis', 'Kyphosis']],
    breathing: ['Breathing pattern', 'Observation', ['Abdominal (diaphragmatic)', 'Chest / shallow', 'Mouth breathing', 'Irregular']],
    flexibility: ['Flexibility', 'Sit-and-reach / general', ['Good', 'Fair', 'Poor']],
    plan: ['Plan', 'Asanas, pranayama, diet therapy', null],
  } },
  sowa_rigpa: { title: 'Sowa-Rigpa examination', fields: {
    pulse: ['Pulse', 'Reading', ['rLung', 'mKhris-pa', 'Bad-kan', 'Mixed']],
    urine: ['Urine', 'Analysis', ['Normal', 'Clear, bubbly (rLung)', 'Yellow, thick (mKhris-pa)', 'White, thin (Bad-kan)']],
    tongue: ['Tongue', 'Observation', ['Normal', 'Red, dry (rLung)', 'Yellow coating (mKhris-pa)', 'Pale, moist (Bad-kan)']],
    notes: ['Notes', 'Physician', null],
  } },
};
EXAMS.allopathic = EXAMS.ayurvedic;

/** Systems whose pathogenesis is recorded as Samprapti Ghataka. */
export const HAS_SAMPRAPTI = new Set(['ayurvedic', 'integrative']);

// ---- Unani Mizaj ------------------------------------------------------------------------------------------------
export const MIZAJ = {
  hm: { name: 'Damvi', english: 'sanguine: hot and moist' },
  hd: { name: 'Safravi', english: 'bilious: hot and dry' },
  cm: { name: 'Balghami', english: 'phlegmatic: cold and moist' },
  cd: { name: 'Saudavi', english: 'melancholic: cold and dry' },
};
