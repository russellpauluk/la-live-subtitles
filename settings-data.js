// Edit this file to change the languages, glossary and the words Deepgram should listen out for.
// After editing, commit it to GitHub; the app picks it up next time the page is opened.
'use strict';

// Languages in the dropdown. "name" is what Claude is told to translate into.
// "column" is the glossary column used for that language.
window.LA_LANGUAGES = [
  { id: 'en',      label: 'English (captions, no translation)', name: 'English', column: null, passthrough: true },
  { id: 'fr',      label: 'French',                  name: 'French',                    column: 'fr', register: 'Use the formal register (vous).' },
  { id: 'de',      label: 'German',                  name: 'German',                    column: 'de', register: 'Use the formal register (Sie).' },
  { id: 'de-ch',   label: 'German (Swiss)',          name: 'Swiss Standard German (never use ß; write ss)', column: 'de', register: 'Use the formal register (Sie).', swiss: true },
  { id: 'it',      label: 'Italian',                 name: 'Italian',                   column: 'it', register: 'Use the formal register (Lei).' },
  { id: 'nl',      label: 'Dutch',                   name: 'Dutch',                     column: 'nl', register: 'Use the polite register (u).' },
  { id: 'zh-hans', label: 'Chinese (Simplified)',    name: 'Simplified Chinese',        column: 'zh', register: 'Use a professional register; use 您 where a direct address is needed.' },
  { id: 'zh-hant', label: 'Chinese (Traditional)',   name: 'Traditional Chinese',       column: null, register: 'Use a professional register; use 您 where a direct address is needed.' },
  { id: 'es',      label: 'Spanish',                 name: 'Spanish',                   column: 'es', register: 'Use the formal register (usted).' },
  { id: 'pt-pt',   label: 'Portuguese (Portugal)',   name: 'European Portuguese',       column: 'pt', register: 'Use a formal, professional register.' },
  { id: 'pt-br',   label: 'Portuguese (Brazil)',     name: 'Brazilian Portuguese',      column: 'pt', register: 'Use a formal, professional register.' },
  { id: 'ja',      label: 'Japanese',                name: 'Japanese',                  column: 'ja', register: 'Use polite desu/masu form.' },
  { id: 'ko',      label: 'Korean',                  name: 'Korean',                    column: 'ko', register: 'Use polite formal speech.' },
  { id: 'hi',      label: 'Hindi',                   name: 'Hindi (Devanagari script)', column: 'hi', register: 'Use the respectful register (आप). Keep widely used English business terms in Devanagari transliteration where Hindi speakers would normally say them in English.' },
  { id: 'ar',      label: 'Arabic',                  name: 'Arabic',                    column: 'ar', register: 'Use Modern Standard Arabic.' },
  { id: 'ru',      label: 'Russian',                 name: 'Russian',                   column: 'ru', register: 'Use the formal register (Вы).' },
  { id: 'pl',      label: 'Polish',                  name: 'Polish',                    column: 'pl', register: 'Use the formal register (Pan/Pani).' },
  { id: 'sv',      label: 'Swedish',                 name: 'Swedish',                   column: 'sv', register: 'Use a professional register.' },
  { id: 'da',      label: 'Danish',                  name: 'Danish',                    column: 'da', register: 'Use a professional register.' },
  { id: 'tr',      label: 'Turkish',                 name: 'Turkish',                   column: 'tr', register: 'Use the formal register (siz).' },
];

// Glossary: first row is the header. Column "en" is your English term; each other column is the
// translation you always want for that language. Leave a cell empty to let Claude decide.
// Have a native speaker check each column before client use.
window.LA_GLOSSARY_CSV = `
en,fr,de,it,nl,zh,es
loss aversion,aversion à la perte,Verlustaversion,avversione alla perdita,verliesaversie,损失厌恶,aversión a la pérdida
anchoring,ancrage,Ankereffekt,ancoraggio,verankering,锚定效应,anclaje
social proof,preuve sociale,sozialer Beweis,riprova sociale,sociale bewijskracht,社会认同,prueba social
cognitive dissonance,dissonance cognitive,kognitive Dissonanz,dissonanza cognitiva,cognitieve dissonantie,认知失调,disonancia cognitiva
confirmation bias,biais de confirmation,Bestätigungsfehler,bias di conferma,bevestigingsbias,确认偏误,sesgo de confirmación
endowment effect,effet de dotation,Besitztumseffekt,effetto dotazione,bezitseffect,禀赋效应,efecto dotación
framing effect,effet de cadrage,Framing-Effekt,effetto framing,framingeffect,框架效应,efecto marco
peak-end rule,règle du pic et de la fin,Peak-End-Regel,regola del picco e della fine,piek-eindregel,峰终定律,regla del pico y el final
reciprocity,réciprocité,Reziprozität,reciprocità,wederkerigheid,互惠,reciprocidad
behavioural science,sciences comportementales,Verhaltenswissenschaft,scienze comportamentali,gedragswetenschappen,行为科学,ciencias del comportamiento
clienteling,clienteling,Clienteling,clienteling,clienteling,clienteling,clienteling
HNW,HNW,HNW,HNW,HNW,HNW,HNW
UHNW,UHNW,UHNW,UHNW,UHNW,UHNW,UHNW
Luxury Academy,Luxury Academy,Luxury Academy,Luxury Academy,Luxury Academy,Luxury Academy,Luxury Academy
`;

// Extra words and names Deepgram should recognise reliably (glossary English terms are added automatically).
window.LA_KEYTERMS = [
  'Paul Russell', 'maison', 'ultra-high-net-worth', 'high-net-worth', 'Kahneman', 'Tversky', 'Cialdini', 'ICD-11', 'heuristic',
];
