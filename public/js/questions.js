// Deterministic intake engine: fixed question bank + rule-based branching, triage and
// Ayurvedic Dashavidha scoring. The AI never decides what to ask, so it cannot hallucinate
// a question; it only transcribes, translates and summarises.
//
// AYUSH is part of every visit: all patients answer a short core (causes, digestion, bowels, urine, sleep, diet
// and routine), which doubles as the personal history. Each AYUSH system then adds its own case-taking:
//   Ayurveda          Dashavidha Pariksha (Prakriti, Vikriti, Samhanana, Pramana, Satmya, Sattva, Ahara / Vyayama Shakti)
//   Siddha, Sowa-Rigpa  constitution by the three humours (Vatham-Pitham-Kabam / rLung-mKhris-pa-Bad-kan) + imbalance
//   Unani             Mizaj (temperament) on the hot-cold / moist-dry axes
//   Homoeopathy       generals, mind and modalities for repertorisation
//   Yoga & Naturopathy  activity, stress, breathing, water, natural diet, screen time, yoga practice

import { SYSTEMS, MIZAJ } from './ayush.js';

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
const isTridosha = (s) => ['ayurvedic', 'integrative', 'siddha', 'sowa_rigpa'].includes(s.system);
const isUnani = (s) => s.system === 'unani';
const isHomoeo = (s) => s.system === 'homoeopathy';
const isYoga = (s) => s.system === 'yoga_naturopathy';
const always = () => true;
const PAIN_KEYS = ['chest_pain', 'headache', 'abdominal_pain', 'joint_pain'];
const hasPain = (s) => PAIN_KEYS.some((k) => has(s, k));
const fertileFemale = (s) => s.gender === 'female' && s.age >= 12 && s.age <= 50;

/** Review-of-systems options that unlock symptom branches when ticked. */
const ROS_TO_SYMPTOM = {
  fever: 'fever', cough: 'cough', breathlessness: 'breathlessness', chest_pain: 'chest_pain', vomiting: 'vomiting',
  urinary: 'urinary', headache: 'headache', rash: 'rash', joint_pain: 'joint_pain', low_mood: 'anxiety_low_mood',
};

/** Section headings, in standard clinical case-sheet order. */
export const SECTIONS = {
  hpi: 'Presenting illness (SOCRATES)',
  ros: 'Review of systems',
  past: 'Past medical & surgical history',
  drug: 'Drug & allergy history',
  family: 'Family history',
  personal: 'Personal history',
  ayurveda: 'AYUSH assessment',
};

export const QUESTIONS = [
  // ---- Presenting complaint --------------------------------------------------------------
  { id: 'onset', type: 'single', text: 'When did this problem start?',
    options: [['today', 'Today'], ['1_3d', '1–3 days ago'], ['4_7d', '4–7 days ago'], ['1_4w', '1–4 weeks ago'], ['gt_1m', 'More than a month ago']] },
  { id: 'severity', type: 'scale', text: 'How bad is it right now? (0 = no trouble, 10 = worst ever)', min: 0, max: 10 },
  { id: 'course', type: 'single', text: 'Is it getting better or worse?',
    options: [['better', 'Getting better'], ['same', 'Staying the same'], ['worse', 'Getting worse'], ['on_off', 'Comes and goes']] },

  // ---- SOCRATES for any pain: Character, Timing, Exacerbating / relieving factors -------------
  { id: 'pain_character', when: hasPain, type: 'single', text: 'What does the pain feel like?',
    options: [['dull', 'Dull ache'], ['sharp', 'Sharp or stabbing'], ['burning', 'Burning'], ['pressure', 'Pressure or tightness'],
      ['throbbing', 'Throbbing'], ['cramping', 'Cramping, comes in waves']] },
  { id: 'pain_timing', when: hasPain, type: 'single', text: 'When is the pain there?',
    options: [['constant', 'All the time'], ['episodic', 'Comes and goes'], ['morning', 'Worse in the morning'], ['night', 'Worse at night']] },
  { id: 'pain_worse', when: hasPain, type: 'multi', exclusive: 'nothing', text: 'What makes the pain worse?',
    options: [['movement', 'Moving or walking'], ['exertion', 'Hard work or climbing stairs'], ['eating', 'After eating'],
      ['empty_stomach', 'Empty stomach'], ['breathing', 'Deep breath or cough'], ['lying', 'Lying down'], ['stress', 'Stress'], ['nothing', 'Nothing specific']] },
  { id: 'pain_better', when: hasPain, type: 'multi', exclusive: 'nothing', text: 'What makes the pain better?',
    options: [['rest', 'Rest'], ['medicine', 'Painkiller or medicine'], ['food', 'Eating something'], ['position', 'Changing position'],
      ['heat', 'Heat or massage'], ['nothing', 'Nothing helps']] },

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
  { id: 'lmp', when: fertileFemale, section: 'personal', type: 'single', text: 'When was your last period?',
    options: [['lt4w', 'Within the last 4 weeks'], ['1_2m', '1–2 months ago'], ['gt2m', 'More than 2 months ago'], ['na', 'Stopped / not applicable']] },
  { id: 'pregnant', when: fertileFemale, section: 'personal', type: 'single',
    text: 'Could you be pregnant?', options: [['yes', 'Yes'], ['no', 'No'], ['unsure', 'Not sure']] },

  // ---- Review of systems -----------------------------------------------------------------
  { id: 'ros', section: 'ros', type: 'multi', exclusive: 'none', text: 'In the last 2 weeks, have you had any of these?',
    options: [['fever', 'Fever or chills'], ['night_sweats', 'Night sweats'], ['weight_loss', 'Weight loss without trying'],
      ['cough', 'Cough'], ['breathlessness', 'Breathlessness'], ['chest_pain', 'Chest discomfort'], ['palpitations', 'Heart racing'],
      ['swelling', 'Swelling of feet'], ['vomiting', 'Nausea or vomiting'], ['bowel_change', 'Change in bowel habit'],
      ['urinary', 'Burning or frequent urine'], ['headache', 'Headache'], ['numbness', 'Numbness or weakness in arm/leg'],
      ['vision', 'Blurred vision'], ['rash', 'Skin rash or itching'], ['joint_pain', 'Joint pain or swelling'],
      ['low_mood', 'Low mood or anxiety'], ['none', 'None of these']] },

  // ---- Past medical & surgical history ----------------------------------------------------
  { id: 'chronic', section: 'past', type: 'multi', exclusive: 'none', text: 'Do you have any long-term illness?',
    options: [['diabetes', 'Diabetes / sugar'], ['hypertension', 'High BP'], ['heart', 'Heart disease'], ['asthma_copd', 'Asthma / COPD'],
      ['thyroid', 'Thyroid'], ['kidney', 'Kidney disease'], ['tb_past', 'TB (past or current)'], ['epilepsy', 'Fits / epilepsy'], ['none', 'None']] },
  { id: 'surgery', section: 'past', type: 'single', options: YES_NO, text: 'Have you ever had an operation or been admitted to hospital?' },
  { id: 'surgery_detail', section: 'past', when: (s) => s.answers.surgery === 'yes', type: 'text', text: 'Which operation or illness, and when?' },

  // ---- Drug & allergy history -------------------------------------------------------------
  { id: 'meds', section: 'drug', type: 'text', optional: true, text: 'Which medicines do you take regularly?' },
  { id: 'allergy', section: 'drug', type: 'single', text: 'Are you allergic to any medicine?',
    options: [['no', 'No'], ['yes', 'Yes'], ['unknown', "Don't know"]] },
  { id: 'allergy_detail', section: 'drug', when: (s) => s.answers.allergy === 'yes', type: 'text', text: 'Which medicine are you allergic to?' },

  // ---- Family history ---------------------------------------------------------------------
  { id: 'family', section: 'family', type: 'multi', exclusive: 'none', text: 'Does anyone in your family (parents, brothers, sisters) have these?',
    options: [['diabetes', 'Diabetes'], ['hypertension', 'High BP'], ['heart', 'Heart disease'], ['stroke', 'Stroke'],
      ['cancer', 'Cancer'], ['tb', 'TB'], ['asthma', 'Asthma / allergy'], ['mental', 'Mental illness'], ['none', 'None / don’t know']] },

  // ---- Personal history -------------------------------------------------------------------
  { id: 'habits', section: 'personal', type: 'multi', exclusive: 'none', text: 'Do you use any of these?',
    options: [['smoking', 'Smoking / bidi'], ['alcohol', 'Alcohol'], ['tobacco', 'Chewing tobacco / gutka'], ['none', 'None']] },
  { id: 'occupation', section: 'personal', type: 'single', text: 'What kind of work do you do?',
    options: [['farm', 'Farming / outdoor labour'], ['factory', 'Factory / mining / construction'], ['office', 'Office / desk work'],
      ['driver', 'Driving'], ['home', 'Homemaker'], ['student', 'Student'], ['retired', 'Retired / not working'], ['other', 'Other']] },

  // ---- Ayurveda: Nidana, Dashavidha Pariksha, Agni/Koshtha, Ahara-Vihara ------------------
  { id: 'ay_nidana', when: always, core: true, dasha: 'nidana', type: 'multi', exclusive: 'unknown', text: 'What do you think started or worsened this problem?',
    options: [['food', 'Change in food / outside food'], ['weather', 'Change in weather'], ['stress', 'Stress or worry'],
      ['late_nights', 'Late nights / poor sleep'], ['overwork', 'Overwork / heavy exertion'], ['travel', 'Travel'],
      ['suppression', 'Holding urine / stool / sneezes'], ['injury', 'Injury'], ['unknown', 'I don’t know']] },
  { id: 'ay_frame', when: isTridosha, dasha: 'prakriti', type: 'single', text: 'How is your natural body frame?',
    options: [['v', 'Thin and light, hard to gain weight'], ['p', 'Medium and muscular'], ['k', 'Broad and heavy, gain weight easily']] },
  { id: 'ay_skin', when: isTridosha, dasha: 'prakriti', type: 'single', text: 'How is your skin usually?',
    options: [['v', 'Dry, rough, feels cold'], ['p', 'Warm, soft, gets rashes or acne'], ['k', 'Thick, smooth and oily']] },
  { id: 'ay_hunger', when: isTridosha, dasha: 'prakriti', type: 'single', text: 'How is your hunger usually?',
    options: [['v', 'Irregular — sometimes hungry, sometimes not'], ['p', 'Strong — irritable if a meal is missed'], ['k', 'Steady but low — can skip meals easily']] },
  { id: 'ay_sleep', when: isTridosha, dasha: 'prakriti', type: 'single', text: 'How do you usually sleep?',
    options: [['v', 'Light, easily disturbed'], ['p', 'Moderate and sound'], ['k', 'Deep and long, hard to wake']] },
  { id: 'ay_mind', when: isTridosha, dasha: 'prakriti', type: 'single', text: 'Under stress you usually become…',
    options: [['v', 'Anxious or worried'], ['p', 'Irritable or angry'], ['k', 'Calm, quiet or slow']] },
  { id: 'ay_climate', when: isTridosha, dasha: 'prakriti', type: 'single', text: 'Which weather troubles you the most?',
    options: [['v', 'Cold and windy'], ['p', 'Hot and sunny'], ['k', 'Cold and damp']] },
  { id: 'ay_vikriti', when: isTridosha, dasha: 'vikriti', type: 'multi', exclusive: 'none', text: 'Which of these are troubling you these days?',
    options: [['v_gas', 'Gas, bloating or constipation'], ['v_joint', 'Joint pain or cracking'], ['v_dry', 'Dryness or restlessness'],
      ['p_acid', 'Acidity or burning'], ['p_loose', 'Loose stools'], ['p_heat', 'Feeling hot, rashes'],
      ['k_heavy', 'Heaviness or lethargy'], ['k_mucus', 'Congestion or mucus'], ['k_slow', 'Slow digestion after meals'], ['none', 'None']] },
  { id: 'ay_samhanana', when: isAyur, dasha: 'samhanana', type: 'single', text: 'How firm and compact is your body?',
    options: [['avara', 'Loose and weak'], ['madhyama', 'Moderately firm'], ['pravara', 'Very firm and well-knit']] },
  { id: 'ay_height', when: isAyur, dasha: 'pramana', type: 'number', optional: true, min: 50, max: 230, unit: 'cm', text: 'What is your height (cm)?' },
  { id: 'ay_weight', when: isAyur, dasha: 'pramana', type: 'number', optional: true, min: 3, max: 250, unit: 'kg', text: 'What is your weight (kg)?' },
  { id: 'ay_satmya', when: isAyur, dasha: 'satmya', type: 'multi', text: 'Which tastes do you eat most or crave?',
    options: [['sweet', 'Sweet'], ['sour', 'Sour'], ['salty', 'Salty'], ['pungent', 'Spicy'], ['bitter', 'Bitter'], ['astringent', 'Astringent']] },
  { id: 'ay_diet', when: always, core: true, dasha: 'satmya', type: 'single', text: 'What is your diet?',
    options: [['veg', 'Vegetarian'], ['egg', 'Vegetarian + eggs'], ['nonveg', 'Non-vegetarian']] },
  { id: 'ay_meals', when: always, core: true, dasha: 'ahara', type: 'single', text: 'When do you usually eat?',
    options: [['regular', 'At fixed times every day'], ['irregular', 'At irregular times'], ['skip', 'I often skip meals'], ['late', 'Dinner late at night']] },
  { id: 'ay_food_habits', when: always, core: true, dasha: 'ahara', type: 'multi', exclusive: 'none', text: 'Which of these do you have often?',
    options: [['fried', 'Fried or oily food'], ['spicy', 'Very spicy food'], ['junk', 'Packaged / junk food'], ['cold', 'Cold drinks or ice cream'],
      ['curd_night', 'Curd at night'], ['tea', 'Tea / coffee more than 3 cups a day'], ['incompatible', 'Milk with fish, salt or sour fruit'], ['none', 'None of these']] },
  { id: 'ay_day_sleep', when: isAyur, dasha: 'vihara', type: 'single', options: YES_NO, text: 'Do you usually sleep during the day?' },
  { id: 'ay_nidra', when: always, core: true, dasha: 'nidra', type: 'single', text: 'How is your sleep these days?',
    options: [['sound', 'Sound and refreshing'], ['less', 'Less than usual, wake up often'], ['more', 'More than usual, feel heavy'],
      ['disturbed', 'Hard to fall asleep']] },
  { id: 'ay_night', when: always, core: true, dasha: 'vihara', type: 'single', text: 'When do you usually go to sleep?',
    options: [['early', 'Before 11 pm'], ['late', 'After midnight'], ['shift', 'Night shifts / changing times']] },
  { id: 'ay_exercise', when: always, core: true, dasha: 'vihara', type: 'single', text: 'How often do you exercise, walk or do yoga?',
    options: [['daily', 'Daily'], ['sometimes', '2–3 times a week'], ['rarely', 'Rarely or never']] },
  { id: 'ay_sattva', when: isAyur, dasha: 'sattva', type: 'single', text: 'When facing pain or bad news, you…',
    options: [['avara', 'Get easily overwhelmed'], ['madhyama', 'Cope with some support'], ['pravara', 'Stay steady and composed']] },
  { id: 'ay_ahara', when: isAyur, dasha: 'aharashakti', type: 'single', text: 'How much food can you eat and digest comfortably?',
    options: [['avara', 'Little — feel heavy easily'], ['madhyama', 'A normal amount'], ['pravara', 'A lot — digest easily']] },
  { id: 'ay_agni', when: always, core: true, dasha: 'agni', type: 'single', text: 'After meals, how does your digestion feel?',
    options: [['vishama', 'Irregular — sometimes fine, sometimes gas or bloating'], ['tikshna', 'Very strong — hungry soon, acidity if a meal is late'],
      ['manda', 'Slow — heavy and sleepy after meals'], ['sama', 'Normal and comfortable']] },
  { id: 'ay_vyayama', when: isAyur, dasha: 'vyayamashakti', type: 'single', text: 'How much physical work can you do before tiring?',
    options: [['avara', 'I tire quickly'], ['madhyama', 'Moderate work'], ['pravara', 'Heavy work without tiring']] },
  { id: 'ay_bowel', when: always, core: true, dasha: 'mala', type: 'single', text: 'How are your bowel movements?',
    options: [['regular', 'Regular, daily'], ['constipated', 'Hard / constipated'], ['loose', 'Loose / frequent'], ['variable', 'Irregular']] },
  { id: 'ay_mutra', when: always, core: true, dasha: 'mutra', type: 'single', text: 'How is your urine?',
    options: [['normal', 'Normal'], ['frequent', 'Very frequent'], ['scanty', 'Less and dark yellow'], ['burning', 'Burning while passing']] },

  // ---- Unani: Mizaj. Option codes: h/c = hot/cold, m/d = moist/dry -------------------------------------
  { id: 'un_body', when: isUnani, dasha: 'mizaj', type: 'single', text: 'How does your body usually feel?',
    options: [['hm', 'Warm and soft'], ['hd', 'Warm and dry'], ['cm', 'Cool, soft and heavy'], ['cd', 'Cool, dry and thin']] },
  { id: 'un_skin', when: isUnani, dasha: 'mizaj', type: 'single', text: 'How is your skin?',
    options: [['hm', 'Smooth, reddish and warm'], ['hd', 'Dry, yellowish and warm'], ['cm', 'Soft, pale and moist'], ['cd', 'Dry, rough and darker']] },
  { id: 'un_build', when: isUnani, dasha: 'mizaj', type: 'single', text: 'How is your body build?',
    options: [['hm', 'Well built and muscular'], ['hd', 'Lean and firm'], ['cm', 'Heavy and soft'], ['cd', 'Thin and bony']] },
  { id: 'un_temper', when: isUnani, dasha: 'mizaj', type: 'single', text: 'What is your nature usually like?',
    options: [['hm', 'Cheerful and sociable'], ['hd', 'Quick and sharp, angry easily'], ['cm', 'Calm, slow and patient'], ['cd', 'Thoughtful, serious, worry a lot']] },
  { id: 'un_sleep', when: isUnani, dasha: 'mizaj', type: 'single', text: 'How do you usually sleep?',
    options: [['hm', 'Moderate and sound'], ['hd', 'Light and short'], ['cm', 'Deep and long'], ['cd', 'Disturbed, difficulty sleeping']] },
  { id: 'un_season', when: isUnani, dasha: 'mizaj', type: 'single', text: 'Which season troubles you the most?',
    options: [['hm', 'Spring'], ['hd', 'Summer'], ['cm', 'Winter and rainy season'], ['cd', 'Autumn and dry cold']] },

  // ---- Homoeopathy: generals, mind, modalities ----------------------------------------------------------
  { id: 'hm_thermal', when: isHomoeo, dasha: 'generals', type: 'single', text: 'Do you generally feel cold or hot compared with others?',
    options: [['chilly', 'I feel cold easily, like warm clothes and covers'], ['hot', 'I feel hot easily, like a fan or cool air'], ['ambi', 'Neither, or it keeps changing']] },
  { id: 'hm_thirst', when: isHomoeo, dasha: 'generals', type: 'single', text: 'How is your thirst?',
    options: [['thirstless', 'Hardly thirsty'], ['sips', 'Small sips, often'], ['large', 'Large amounts of water at a time'], ['normal', 'Normal']] },
  { id: 'hm_cravings', when: isHomoeo, dasha: 'generals', type: 'multi', exclusive: 'none', text: 'Do you strongly crave any of these?',
    options: [['sweet', 'Sweets'], ['salt', 'Salty food'], ['sour', 'Sour things'], ['spicy', 'Spicy food'], ['fatty', 'Fatty or fried food'],
      ['cold', 'Cold drinks'], ['warm', 'Warm drinks'], ['none', 'None of these']] },
  { id: 'hm_aversions', when: isHomoeo, dasha: 'generals', type: 'multi', exclusive: 'none', text: 'Do you dislike any of these?',
    options: [['milk', 'Milk'], ['fatty', 'Fatty food'], ['sweet', 'Sweets'], ['meat', 'Meat'], ['eggs', 'Eggs'], ['none', 'None of these']] },
  { id: 'hm_sweat', when: isHomoeo, dasha: 'generals', type: 'single', text: 'How do you sweat?',
    options: [['profuse', 'A lot'], ['scanty', 'Very little'], ['head', 'Mostly on the head or face'], ['odour', 'With a strong smell'], ['normal', 'Normal']] },
  { id: 'hm_fears', when: isHomoeo, dasha: 'mind', type: 'multi', exclusive: 'none', text: 'Do you have strong fears of any of these?',
    options: [['dark', 'Dark'], ['alone', 'Being alone'], ['death', 'Death'], ['crowds', 'Crowds'], ['heights', 'Heights'],
      ['disease', 'Illness'], ['future', 'The future'], ['none', 'None of these']] },
  { id: 'hm_temper', when: isHomoeo, dasha: 'mind', type: 'single', text: 'When you are unwell, you are usually…',
    options: [['irritable', 'Irritable, want to be left alone'], ['weepy', 'Emotional, want company and comfort'],
      ['anxious', 'Anxious and restless'], ['reserved', 'Quiet, keep it to myself']] },
  { id: 'hm_worse', when: isHomoeo, dasha: 'modalities', type: 'multi', exclusive: 'none', text: 'Your problem gets worse with…',
    options: [['cold', 'Cold air or cold food'], ['heat', 'Heat or sun'], ['morning', 'Morning'], ['night', 'Night'], ['motion', 'Movement'],
      ['rest', 'Rest'], ['damp', 'Damp, rainy weather'], ['touch', 'Touch or pressure'], ['none', 'Nothing specific']] },
  { id: 'hm_better', when: isHomoeo, dasha: 'modalities', type: 'multi', exclusive: 'none', text: 'Your problem gets better with…',
    options: [['warmth', 'Warmth'], ['cold', 'Cold applications'], ['rest', 'Rest'], ['motion', 'Gentle movement'], ['pressure', 'Firm pressure'],
      ['open_air', 'Open air'], ['none', 'Nothing specific']] },

  // ---- Yoga & Naturopathy: lifestyle ------------------------------------------------------------------
  { id: 'yn_activity', when: isYoga, dasha: 'lifestyle', type: 'single', text: 'How active are you on most days?',
    options: [['sedentary', 'Mostly sitting'], ['light', 'Light work or short walks'], ['active', 'Active work or exercise every day']] },
  { id: 'yn_stress', when: isYoga, dasha: 'lifestyle', type: 'single', text: 'How stressed do you feel these days?',
    options: [['low', 'Relaxed'], ['moderate', 'Somewhat stressed'], ['high', 'Very stressed']] },
  { id: 'yn_breath', when: isYoga, dasha: 'lifestyle', type: 'single', text: 'How is your breathing when you are resting?',
    options: [['easy', 'Easy and calm'], ['shallow', 'Shallow or fast'], ['breathless', 'I get breathless easily']] },
  { id: 'yn_water', when: isYoga, dasha: 'lifestyle', type: 'single', text: 'How much water do you drink in a day?',
    options: [['lt1', 'Less than 1 litre'], ['1_2', '1 to 2 litres'], ['gt2', 'More than 2 litres']] },
  { id: 'yn_fresh', when: isYoga, dasha: 'lifestyle', type: 'single', text: 'How much of your food is fresh fruit, vegetables or salad?',
    options: [['little', 'Very little'], ['some', 'Some of it'], ['most', 'Most of it']] },
  { id: 'yn_screen', when: isYoga, dasha: 'lifestyle', type: 'single', text: 'How many hours a day do you spend on phone, TV or computer?',
    options: [['lt2', 'Less than 2 hours'], ['2_5', '2 to 5 hours'], ['gt5', 'More than 5 hours']] },
  { id: 'yn_yoga', when: isYoga, dasha: 'lifestyle', type: 'single', text: 'Do you practise yoga, pranayama or meditation?',
    options: [['regular', 'Regularly'], ['sometimes', 'Sometimes'], ['never', 'Never']] },
];

export const sectionOf = (q) => q.section ?? (q.dasha ? 'ayurveda' : 'hpi');

/** Patient-friendly names for the AYUSH chip on each question. */
export const DASHA_LABEL = {
  nidana: 'Possible causes', prakriti: 'Body type (constitution)', vikriti: 'Current imbalance', samhanana: 'Samhanana · build',
  pramana: 'Pramana · measurements', satmya: 'Food habits', ahara: 'Food and meals', vihara: 'Daily routine',
  sattva: 'Sattva · mind', aharashakti: 'Ahara Shakti · digestion', agni: 'Digestion',
  vyayamashakti: 'Vyayama Shakti · stamina', mala: 'Bowels', mutra: 'Urine', nidra: 'Sleep',
  mizaj: 'Mizaj · temperament', generals: 'Your general nature', mind: 'Mind and emotions', modalities: 'What makes it better or worse',
  lifestyle: 'Lifestyle',
};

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

/** Review-of-systems answers can reveal new symptoms that unlock more branches. */
export function syncSymptomKeys(state) {
  for (const v of state.answers.ros ?? []) if (ROS_TO_SYMPTOM[v]) state.symptomKeys.add(ROS_TO_SYMPTOM[v]);
}

/**
 * Human-readable Q&A list (English) for the doctor + the summary prompt, in case-sheet order.
 * The AI adaptive follow-ups live in answers._ai and are appended to the presenting illness.
 */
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
    out.push({ id: q.id, section: sectionOf(q), dasha: q.dasha ?? null, question: q.text, answer: text });
  }
  for (const f of answers._ai ?? []) {
    out.push({ id: f.id, section: 'hpi', dasha: null, question: f.question, answer: f.answer ?? 'Skipped', ai: true });
  }
  if (answers._correction) {
    out.push({ id: '_correction', section: 'hpi', dasha: null, question: 'Patient correction after reviewing the summary', answer: answers._correction });
  }
  const order = Object.keys(SECTIONS);
  return out.sort((x, y) => order.indexOf(x.section) - order.indexOf(y.section));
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
  const ros = a.ros ?? [];
  if (ros.includes('weight_loss') && (has(state, 'cough') || has(state, 'fever'))) amber.push('Weight loss with cough / fever — screen for TB');
  if (ros.includes('numbness') && (a.onset === 'today' || has(state, 'headache'))) red.push('New limb numbness / weakness — rule out stroke');
  else if (ros.includes('numbness')) amber.push('Limb numbness / weakness');
  if (ros.includes('swelling') && has(state, 'breathlessness')) amber.push('Breathlessness with pedal oedema');
  if (ros.includes('palpitations') && (has(state, 'chest_pain') || a.faint_lost === 'yes')) red.push('Palpitations with chest pain / syncope');
  if (a.pain_character === 'pressure' && has(state, 'chest_pain') && a.pain_worse?.includes('exertion')) red.push('Exertional pressure-type chest pain');
  if (state.age >= 75) amber.push('Elderly patient');
  for (const [re, label] of RED_KEYWORDS) if (re.test(englishText)) red.push(label);

  const flags = [...new Set(red)].map((f) => ({ flag: f, level: 'red', source: 'rules' }))
    .concat([...new Set(amber)].map((f) => ({ flag: f, level: 'amber', source: 'rules' })));
  return { level: red.length ? 'red' : amber.length ? 'amber' : 'green', flags };
}

const RANK = { red: 0, amber: 1, green: 2 };
export const worstLevel = (...levels) => levels.filter(Boolean).sort((x, y) => RANK[x] - RANK[y])[0] ?? 'green';

// ---- AYUSH: deterministic computation (Dashavidha, three humours, Mizaj, homoeopathic generals, lifestyle) ----
const GRADE = { avara: 'Avara (low)', madhyama: 'Madhyama (medium)', pravara: 'Pravara (high)' };
const DOSHA = { v: 'Vata', p: 'Pitta', k: 'Kapha' };

/** v/p/k scores -> { pct, label, humours } with the system's own humour names (Vata / Vatham / rLung, ...). */
function doshaMix(scores, humours = ['Vata', 'Pitta', 'Kapha']) {
  const total = scores.v + scores.p + scores.k;
  if (!total) return null;
  const name = { v: humours[0], p: humours[1], k: humours[2] };
  const pct = Object.fromEntries(Object.entries(scores).map(([d, n]) => [d, Math.round((n / total) * 100)]));
  const sorted = Object.entries(pct).sort((a, b) => b[1] - a[1]);
  const label = sorted[0][1] - sorted[1][1] <= 15 ? `${name[sorted[0][0]]}-${name[sorted[1][0]]}` : name[sorted[0][0]];
  return { pct, label, humours, dominant: sorted[0][1] - sorted[1][1] <= 15 ? [sorted[0][0], sorted[1][0]] : [sorted[0][0]] };
}

/** Unani Mizaj from hot/cold and moist/dry answers. */
function mizajOf(a) {
  const codes = QUESTIONS.filter((q) => q.dasha === 'mizaj').map((q) => a[q.id]).filter((c) => MIZAJ[c]);
  if (!codes.length) return null;
  const count = (fn) => codes.filter(fn).length;
  const hot = Math.round((count((c) => c[0] === 'h') / codes.length) * 100);
  const moist = Math.round((count((c) => c[1] === 'm') / codes.length) * 100);
  const code = `${hot >= 50 ? 'h' : 'c'}${moist >= 50 ? 'm' : 'd'}`;
  return { code, label: MIZAJ[code].name, english: MIZAJ[code].english, hot, moist };
}

export function computeAyush(state) {
  const a = state.answers;
  const sys = SYSTEMS[state.system] ?? SYSTEMS.allopathic;
  const humours = sys.humours ?? ['Vata', 'Pitta', 'Kapha'];
  const prak = { v: 0, p: 0, k: 0 };
  for (const q of QUESTIONS) if (q.dasha === 'prakriti' && DOSHA[a[q.id]]) prak[a[q.id]]++;
  const vik = { v: 0, p: 0, k: 0 };
  for (const v of a.ay_vikriti ?? []) if (v !== 'none') vik[v[0]]++;

  const bmi = a.ay_height && a.ay_weight ? +(a.ay_weight / (a.ay_height / 100) ** 2).toFixed(1) : null;
  const vaya = state.age == null ? null : state.age < 16 ? 'Bala (childhood)' : state.age <= 70 ? 'Madhya (middle age)' : 'Vriddha (old age)';
  const label = (id) => questionById(id).options.find(([k]) => k === a[id])?.[1];

  const prakriti = doshaMix(prak, humours);
  const vikriti = doshaMix(vik, humours);
  const NIDRA = { sound: 'Samyak nidra (sound)', less: 'Alpa nidra (reduced)', more: 'Ati nidra (excess)', disturbed: 'Anidra (difficulty sleeping)' };
  const AGNI = { vishama: 'Vishamagni (irregular, Vata)', tikshna: 'Tikshnagni (sharp, Pitta)', manda: 'Mandagni (slow, Kapha)', sama: 'Samagni (balanced)' };
  const KOSHTHA = { constipated: 'Krura (hard, Vata)', loose: 'Mridu (soft, Pitta)', regular: 'Madhya (moderate)', variable: 'Krura–Madhya (irregular)' };
  const list = (id) => (a[id] ?? []).filter((v) => v !== 'none' && v !== 'unknown').map((v) => questionById(id).options.find(([k]) => k === v)?.[1] ?? v);
  const pick = (ids) => ids.map((id) => {
    const q = questionById(id);
    const v = a[id];
    if (v == null) return null;
    const text = Array.isArray(v) ? list(id).join(', ') || 'None' : label(id);
    return [q.text.replace(/[?…]$/, ''), text];
  }).filter(Boolean);
  return {
    system: state.system,
    system_name: sys.name,
    constitution_name: sys.constitution ?? null,
    prakriti,
    vikriti,
    mizaj: isUnani(state) ? mizajOf(a) : null,
    homoeopathy: isHomoeo(state) ? pick(['hm_thermal', 'hm_thirst', 'hm_cravings', 'hm_aversions', 'hm_sweat', 'hm_fears', 'hm_temper', 'hm_worse', 'hm_better']) : null,
    lifestyle: isYoga(state) ? pick(['yn_activity', 'yn_stress', 'yn_breath', 'yn_water', 'yn_fresh', 'yn_screen', 'yn_yoga']) : null,
    core: pick(['ay_agni', 'ay_bowel', 'ay_mutra', 'ay_nidra', 'ay_diet', 'ay_meals', 'ay_food_habits', 'ay_night', 'ay_exercise']),
    agni: AGNI[a.ay_agni] ?? null,
    koshtha: KOSHTHA[a.ay_bowel] ?? null,
    mutra: label('ay_mutra') ?? null,
    nidra: NIDRA[a.ay_nidra] ?? null,
    full: isAyur(state),
    nidana: list('ay_nidana'),
    ahara: [label('ay_meals'), ...list('ay_food_habits')].filter(Boolean),
    vihara: [
      a.ay_day_sleep === 'yes' && 'Divaswapna (day sleep)',
      a.ay_night && `Sleeps: ${label('ay_night')}`,
      a.ay_exercise && `Exercise: ${label('ay_exercise')}`,
    ].filter(Boolean),
    dashavidha: [
      { key: 'prakriti', name: 'Prakriti', meaning: 'Constitution', value: prakriti ? `${prakriti.label} (V${prakriti.pct.v} P${prakriti.pct.p} K${prakriti.pct.k})` : null },
      { key: 'vikriti', name: 'Vikriti', meaning: 'Current imbalance', value: vikriti ? `${vikriti.label} aggravation` : (a.ay_vikriti?.includes('none') ? 'No imbalance reported' : null) },
      { key: 'sara', name: 'Sara', meaning: 'Tissue excellence', value: null, exam: true },
      { key: 'samhanana', name: 'Samhanana', meaning: 'Body compactness', value: GRADE[a.ay_samhanana] ?? null },
      { key: 'pramana', name: 'Pramana', meaning: 'Body measurements', value: bmi ? `${a.ay_height} cm, ${a.ay_weight} kg, BMI ${bmi}` : null },
      { key: 'satmya', name: 'Satmya', meaning: 'Habituation / suitability', value: [(a.ay_satmya ?? []).join(', '), label('ay_diet')].filter(Boolean).join(' · ') || null },
      { key: 'sattva', name: 'Sattva', meaning: 'Mental strength', value: GRADE[a.ay_sattva] ?? null },
      { key: 'aharashakti', name: 'Aharashakti', meaning: 'Digestive capacity', value: [GRADE[a.ay_ahara], AGNI[a.ay_agni]].filter(Boolean).join(' · ') || null },
      { key: 'vyayamashakti', name: 'Vyayamashakti', meaning: 'Exercise capacity', value: GRADE[a.ay_vyayama] ?? null },
      { key: 'vaya', name: 'Vaya', meaning: 'Age group', value: vaya },
    ],
    bmi,
    mala: label('ay_bowel') ?? null,
  };
}

/** Flat English string table for translating the question bank in one AI call. */
export function questionStrings() {
  const out = {};
  for (const q of QUESTIONS) {
    out[`q.${q.id}`] = q.text;
    for (const [v, l] of q.options ?? []) out[`q.${q.id}.${v}`] = l;
  }
  for (const s of SYMPTOMS) out[`sym.${s.key}`] = s.label;
  for (const [k, l] of Object.entries(DASHA_LABEL)) out[`dasha.${k}`] = l;
  return out;
}

/** Plain-English label for an option value (used when the AI maps a spoken answer to options). */
export const optionLabel = (q, v) => q.options?.find(([k]) => k === v)?.[1] ?? v;
