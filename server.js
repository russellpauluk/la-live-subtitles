// Luxury Academy live subtitles: local server.
// No npm packages needed. Requires Node.js 18 or later.
// Serves the control panel and the OBS overlay, translates with DeepL,
// and pushes subtitles to the overlay over Server-Sent Events.

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const CONFIG_PATH = path.join(ROOT, 'config.json');
const GLOSSARY_CSV = path.join(ROOT, 'glossary.csv');
const KEYTERMS_TXT = path.join(ROOT, 'keyterms.txt');
const STATE_PATH = path.join(ROOT, '.glossary-state.json');
const HOST = '127.0.0.1';
const APP_VERSION = require('./package.json').version;
// A second copy of the settings outside the app folder, so keys survive a reinstall or a fresh download.
const BACKUP_DIR = path.join(process.env.APPDATA || require('os').homedir(), 'LA Live Subtitles');
const BACKUP_CONFIG = path.join(BACKUP_DIR, 'config.json');

// Target languages offered in the dropdown.
// deepl: code for /v2/translate. glossary: code for the glossary dictionary (null = none).
// column: header name in glossary.csv.
const LANGUAGES = [
  { id: 'fr', label: 'French', deepl: 'FR', glossary: 'fr', column: 'fr' },
  { id: 'de', label: 'German', deepl: 'DE', glossary: 'de', column: 'de' },
  { id: 'de-ch', label: 'German (Swiss spelling, ss for ß)', deepl: 'DE', glossary: 'de', column: 'de', swiss: true },
  { id: 'it', label: 'Italian', deepl: 'IT', glossary: 'it', column: 'it' },
  { id: 'nl', label: 'Dutch', deepl: 'NL', glossary: 'nl', column: 'nl' },
  { id: 'zh-hans', label: 'Chinese (Simplified)', deepl: 'ZH-HANS', glossary: 'zh', column: 'zh' },
  { id: 'zh-hant', label: 'Chinese (Traditional)', deepl: 'ZH-HANT', glossary: null, column: null },
  { id: 'es', label: 'Spanish', deepl: 'ES', glossary: 'es', column: 'es' },
  { id: 'pt-pt', label: 'Portuguese (Portugal)', deepl: 'PT-PT', glossary: 'pt', column: 'pt' },
  { id: 'pt-br', label: 'Portuguese (Brazil)', deepl: 'PT-BR', glossary: 'pt', column: 'pt' },
  { id: 'ja', label: 'Japanese', deepl: 'JA', glossary: 'ja', column: 'ja' },
  { id: 'ko', label: 'Korean', deepl: 'KO', glossary: 'ko', column: 'ko' },
  { id: 'hi', label: 'Hindi', deepl: 'HI', glossary: 'hi', column: 'hi' },
  { id: 'ar', label: 'Arabic', deepl: 'AR', glossary: 'ar', column: 'ar' },
  { id: 'ru', label: 'Russian', deepl: 'RU', glossary: 'ru', column: 'ru' },
  { id: 'pl', label: 'Polish', deepl: 'PL', glossary: 'pl', column: 'pl' },
  { id: 'sv', label: 'Swedish', deepl: 'SV', glossary: 'sv', column: 'sv' },
  { id: 'da', label: 'Danish', deepl: 'DA', glossary: 'da', column: 'da' },
  { id: 'tr', label: 'Turkish', deepl: 'TR', glossary: 'tr', column: 'tr' },
];

const DEFAULT_CONFIG = {
  deepgramApiKey: '',
  deeplApiKey: '',
  anthropicApiKey: '',
  translationEngine: 'claude', // 'claude' or 'deepl'
  claudeModel: 'claude-haiku-5-5',
  deepgramRegion: 'eu', // 'eu' keeps audio processing in the EU
  port: 8787,
  defaultLanguage: 'fr',
  formality: 'prefer_more', // formal register (vous, Sie, u) where the language supports it
  overlay: {
    fontSize: 46,
    fontFamily: '"Segoe UI", "Microsoft YaHei", "Nirmala UI", Arial, sans-serif',
    textColour: '#ffffff',
    bandColour: 'rgba(0,0,0,0.62)',
    bottomMargin: 60,
    maxWidthPercent: 86,
    clearAfterSeconds: 7,
    maxLines: 2,
    showEnglish: false,
  },
};

// ---------- config ----------
function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } }
function loadConfig() {
  const local = readJson(CONFIG_PATH), backup = readJson(BACKUP_CONFIG);
  let cfg = local || backup || {};
  // Never lose a key: fill any empty key from the backup copy.
  if (backup) for (const k of ['deepgramApiKey', 'anthropicApiKey', 'deeplApiKey']) if (!cfg[k] && backup[k]) cfg[k] = backup[k];
  return {
    ...DEFAULT_CONFIG,
    ...cfg,
    overlay: { ...DEFAULT_CONFIG.overlay, ...(cfg.overlay || {}) },
  };
}
function saveConfig(cfg) {
  const text = JSON.stringify(cfg, null, 2);
  fs.writeFileSync(CONFIG_PATH + '.tmp', text);
  fs.renameSync(CONFIG_PATH + '.tmp', CONFIG_PATH);   // write-then-rename, so a crash can't leave a half-written file
  try { fs.mkdirSync(BACKUP_DIR, { recursive: true }); fs.writeFileSync(BACKUP_CONFIG, text); } catch (_) {}
}
let config = loadConfig();
if (config.deepgramApiKey || config.anthropicApiKey || config.deeplApiKey) { try { saveConfig(config); } catch (_) {} }

// Free and Developer keys normally end in :fx and use api-free.deepl.com; paid keys use api.deepl.com.
// If DeepL answers 403 on one host, deeplFetch tries the other and remembers which worked.
let deeplHostOverride = null;
function deeplBase() {
  if (process.env.DEEPL_BASE_URL) return process.env.DEEPL_BASE_URL; // used for testing
  if (deeplHostOverride) return deeplHostOverride;
  return config.deeplApiKey.trim().endsWith(':fx') ? 'https://api-free.deepl.com' : 'https://api.deepl.com';
}
async function deeplFetch(pathname, opts) {
  let res = await fetch(deeplBase() + pathname, opts);
  if (res.status === 403 && !process.env.DEEPL_BASE_URL) {
    const other = deeplBase().includes('api-free') ? 'https://api.deepl.com' : 'https://api-free.deepl.com';
    const res2 = await fetch(other + pathname, opts);
    if (res2.status !== 403) { deeplHostOverride = other; return res2; }
  }
  return res;
}
function deeplHeaders() {
  return {
    'Authorization': 'DeepL-Auth-Key ' + config.deeplApiKey.trim(),
    'Content-Type': 'application/json',
    'User-Agent': 'la-live-subtitles/1.0',
  };
}

// ---------- glossary ----------
// glossary.csv: first row is headers, first column "en", then one column per language.
// Empty cells are skipped. Lines starting with # are comments.
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', inQuotes = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') inQuotes = false;
      else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',' || c === ';') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(f => f.trim()) && !String(r[0]).trim().startsWith('#'));
}

function readGlossaryTable() {
  if (!fs.existsSync(GLOSSARY_CSV)) return { headers: [], rows: [] };
  const rows = parseCsv(fs.readFileSync(GLOSSARY_CSV, 'utf8'));
  if (!rows.length) return { headers: [], rows: [] };
  const headers = rows[0].map(h => h.trim().toLowerCase());
  return { headers, rows: rows.slice(1) };
}

// Returns { zh: "term\ttranslation\n...", de: ... }
function buildDictionaries() {
  const { headers, rows } = readGlossaryTable();
  const enIdx = headers.indexOf('en');
  const dicts = {};
  if (enIdx < 0) return dicts;
  for (const lang of new Set(LANGUAGES.map(l => l.glossary).filter(Boolean))) {
    const col = headers.indexOf(LANGUAGES.find(l => l.glossary === lang).column);
    if (col < 0) continue;
    const seen = new Set();
    const lines = [];
    for (const r of rows) {
      const src = (r[enIdx] || '').trim().replace(/\s+/g, ' ');
      const tgt = (r[col] || '').trim().replace(/\s+/g, ' ');
      if (!src || !tgt || seen.has(src.toLowerCase())) continue;
      seen.add(src.toLowerCase());
      lines.push(src + '\t' + tgt);
    }
    if (lines.length) dicts[lang] = lines.join('\n');
  }
  return dicts;
}

function readKeyterms() {
  const terms = new Set();
  if (fs.existsSync(KEYTERMS_TXT)) {
    for (const line of fs.readFileSync(KEYTERMS_TXT, 'utf8').split(/\r?\n/)) {
      const t = line.trim();
      if (t && !t.startsWith('#')) terms.add(t);
    }
  }
  const { headers, rows } = readGlossaryTable();
  const enIdx = headers.indexOf('en');
  if (enIdx >= 0) for (const r of rows) { const t = (r[enIdx] || '').trim(); if (t) terms.add(t); }
  // Deepgram keyterms: no commas allowed; keep the list a sensible size.
  return [...terms].map(t => t.replace(/,/g, ' ').trim()).filter(Boolean).slice(0, 100);
}

function readState() { try { return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')); } catch (_) { return {}; } }
function writeState(s) { fs.writeFileSync(STATE_PATH, JSON.stringify(s, null, 2)); }

function fingerprint(obj) {
  const s = JSON.stringify(obj);
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return String(h);
}

// Uploads glossary.csv to DeepL as one multilingual glossary. Re-uploads only when the file changed.
async function syncGlossary(force = false) {
  const dicts = buildDictionaries();
  const langs = Object.keys(dicts);
  const state = readState();
  if (!langs.length) return { ok: true, glossaryId: null, languages: [], message: 'Glossary is empty.' };
  const fp = fingerprint(dicts);
  if (!force && state.glossaryId && state.fingerprint === fp) {
    return { ok: true, glossaryId: state.glossaryId, languages: state.languages, message: 'Glossary already up to date.' };
  }
  if (state.glossaryId) {
    try { await deeplFetch('/v3/glossaries/' + state.glossaryId, { method: 'DELETE', headers: deeplHeaders() }); } catch (_) {}
  }
  const body = {
    name: 'Luxury Academy live subtitles',
    dictionaries: langs.map(l => ({ source_lang: 'en', target_lang: l, entries: dicts[l], entries_format: 'tsv' })),
  };
  const res = await deeplFetch('/v3/glossaries', { method: 'POST', headers: deeplHeaders(), body: JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) {
    writeState({});
    return { ok: false, message: 'DeepL refused the glossary (' + res.status + '): ' + text.slice(0, 300) };
  }
  const data = JSON.parse(text);
  writeState({ glossaryId: data.glossary_id, fingerprint: fp, languages: langs });
  return { ok: true, glossaryId: data.glossary_id, languages: langs, message: 'Glossary uploaded for: ' + langs.join(', ') };
}

// ---------- translation ----------
const stats = { characters: 0, chunks: 0, since: Date.now() };

// Claude needs the official SDK (installed by the start file with npm install).
let anthropicClient = null, anthropicKeyUsed = null;
function getAnthropic() {
  const key = (config.anthropicApiKey || '').trim();
  if (anthropicClient && anthropicKeyUsed === key) return anthropicClient;
  let mod;
  try { mod = require('@anthropic-ai/sdk'); }
  catch (_) { throw new Error('The Claude library is not installed. Close this window and run "Start Live Subtitles.bat" again; it installs it automatically.'); }
  const Anthropic = mod.default || mod;
  // With no key pasted in, the SDK falls back to ANTHROPIC_API_KEY or an `ant auth login` profile.
  anthropicClient = key ? new Anthropic({ apiKey: key, maxRetries: 1, timeout: 8000 }) : new Anthropic({ maxRetries: 1, timeout: 8000 });
  anthropicKeyUsed = key;
  return anthropicClient;
}

const REGISTER = {
  fr: 'Use the formal register (vous).', de: 'Use the formal register (Sie).', it: 'Use the formal register (Lei).',
  nl: 'Use the polite register (u).', es: 'Use the formal register (usted).', pt: 'Use a formal, professional register.',
  zh: 'Use a professional register; use 您 where a direct address is needed.', ja: 'Use polite desu/masu form.',
  ko: 'Use polite formal speech.', ru: 'Use the formal register (Вы).', pl: 'Use the formal register (Pan/Pani).',
  sv: 'Use a professional register.', da: 'Use a professional register.', tr: 'Use the formal register (siz).', hi: 'Use the respectful register (आप). Keep widely used English business terms in Devanagari transliteration where Hindi speakers would normally say them in English.', ar: 'Use Modern Standard Arabic.',
};
const CLAUDE_LANG_NAME = {
  'fr': 'French', 'de': 'German', 'de-ch': 'Swiss Standard German (never use ß; write ss)', 'it': 'Italian', 'nl': 'Dutch',
  'zh-hans': 'Simplified Chinese', 'zh-hant': 'Traditional Chinese', 'es': 'Spanish', 'pt-pt': 'European Portuguese',
  'pt-br': 'Brazilian Portuguese', 'ja': 'Japanese', 'ko': 'Korean', 'hi': 'Hindi (Devanagari script)', 'ar': 'Arabic', 'ru': 'Russian', 'pl': 'Polish',
  'sv': 'Swedish', 'da': 'Danish', 'tr': 'Turkish',
};

// Glossary pairs for one language, straight from glossary.csv (no upload needed for Claude).
function glossaryPairs(lang) {
  if (!lang.column) return [];
  const { headers, rows } = readGlossaryTable();
  const enIdx = headers.indexOf('en'), col = headers.indexOf(lang.column);
  if (enIdx < 0 || col < 0) return [];
  return rows.map(r => [(r[enIdx] || '').trim(), (r[col] || '').trim()]).filter(([a, b]) => a && b);
}

function claudeSystemPrompt(lang) {
  const base = lang.glossary || lang.column;
  const pairs = glossaryPairs(lang);
  const lines = [
    'You produce live subtitles. A lecturer is teaching a corporate training class in English on consumer psychology and behavioural science for the luxury sector.',
    'Each message gives you the next short piece of his speech, transcribed automatically as he talks. Earlier pieces and your translations of them appear before it in the conversation; they are already on screen.',
    'Translate only the newest piece into ' + CLAUDE_LANG_NAME[lang.id] + '. Never repeat or re-translate earlier pieces: your reply must cover exactly the words of the newest piece and nothing else. Use the earlier pieces only to resolve meaning, pronouns and terminology, and to continue a sentence that an earlier piece began.',
    'Write natural, fluent subtitle language that a native-speaking professional would read easily. Keep the meaning faithful; do not add, explain, summarise or soften anything.',
    'The input is unedited speech: drop filler words and false starts, and quietly fix obvious transcription slips when the intended word is clear from context.',
    'If the piece ends mid-sentence, translate it as a fragment that the next piece can continue.',
    (REGISTER[base] || 'Use a professional register.'),
    'Reply with the translation only: no quotation marks, notes, labels or alternatives.',
  ];
  if (pairs.length) {
    lines.push('', 'Always use these fixed translations for the following terms, adjusting grammar (case, plural, articles) as the sentence needs:');
    for (const [en, t] of pairs) lines.push('- ' + en + ' => ' + t);
  }
  return lines.join('\n');
}

// The last few finished pieces and their translations, per language, replayed as conversation history.
const claudeHistory = new Map();
function rememberPair(langId, text, translation) {
  const h = claudeHistory.get(langId) || [];
  h.push([text, translation]); while (h.length > 3) h.shift();
  claudeHistory.set(langId, h);
}

async function translateWithClaude(text, lang, context, isDraft) {
  const client = getAnthropic();
  const mod = require('@anthropic-ai/sdk');
  const Anthropic = mod.default || mod;
  const messages = [];
  for (const [src, tr] of (claudeHistory.get(lang.id) || []).filter(([a, b]) => a && b)) {
    messages.push({ role: 'user', content: src }, { role: 'assistant', content: tr });
  }
  messages.push({ role: 'user', content: text });
  let response;
  try {
    response = await client.messages.create({
      model: config.claudeModel || 'claude-haiku-5-5',
      max_tokens: 600,
      // Subtitles need speed more than deliberation: thinking off, low effort.
      thinking: { type: 'disabled' },
      output_config: { effort: 'low' },
      system: [{ type: 'text', text: claudeSystemPrompt(lang), cache_control: { type: 'ephemeral' } }],
      messages,
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new Error('Claude rejected the Anthropic API key. Check it under "Change API keys".');
    if (e instanceof Anthropic.PermissionDeniedError) throw new Error('This Anthropic key is not allowed to use ' + config.claudeModel + '.');
    if (e instanceof Anthropic.RateLimitError) throw new Error('Claude rate limit reached; this subtitle was skipped.');
    if (e instanceof Anthropic.APIConnectionError) throw new Error('Could not reach Claude. Check the internet connection.');
    if (e instanceof Anthropic.APIError) {
      if (e.status === 402) throw new Error('Your Anthropic account has run out of credit. Add credit in the Claude Console.');
      throw new Error('Claude error ' + e.status + ': ' + String(e.message).slice(0, 200));
    }
    throw e;
  }
  if (response.stop_reason === 'refusal') throw new Error('Claude declined to translate this piece.');
  const out = response.content.filter(b => b.type === 'text').map(b => b.text).join('').trim();
  if (!isDraft) rememberPair(lang.id, text, out);
  return out;
}

function applySwiss(text) { return text.replace(/ß/g, 'ss'); }

async function translate(text, langId, context, isDraft) {
  const lang = LANGUAGES.find(l => l.id === langId);
  if (!lang) throw new Error('Unknown language ' + langId);
  if ((config.translationEngine || 'claude') === 'claude') {
    let out = await translateWithClaude(text, lang, context, isDraft);
    if (lang.swiss) out = applySwiss(out);
    stats.characters += text.length; stats.chunks += 1;
    return out;
  }
  return translateWithDeepl(text, lang, context);
}

async function translateWithDeepl(text, lang, context) {
  const state = readState();
  const body = {
    text: [text],
    source_lang: 'EN',
    target_lang: lang.deepl,
    formality: config.formality || 'prefer_more',
    model_type: 'latency_optimized',
  };
  if (translate.noModelType) delete body.model_type;
  if (context) body.context = context;
  if (lang.glossary && state.glossaryId && (state.languages || []).includes(lang.glossary)) body.glossary_id = state.glossaryId;

  const send = () => deeplFetch('/v2/translate', { method: 'POST', headers: deeplHeaders(), body: JSON.stringify(body) });
  let res = await send();
  if (res.status === 400 && body.model_type && !translate.noModelType) {
    // Some option combinations may be refused; retry with DeepL's default model and remember that.
    delete body.model_type; translate.noModelType = true;
    console.log('  DeepL refused the fast model setting; using its default model from now on.');
    res = await send();
  }
  if (!res.ok && body.glossary_id) {
    // If the glossary has gone missing on DeepL's side, carry on without it rather than drop the subtitle.
    console.log('  DeepL refused the glossary (' + res.status + '); translating without it. Press "Upload glossary" in the control panel.');
    delete body.glossary_id;
    res = await send();
  }
  if (res.status === 456) throw new Error('DeepL character allowance used up (456). Check your DeepL API plan.');
  if (!res.ok) throw new Error('DeepL error ' + res.status + ': ' + (await res.text()).slice(0, 200));
  const data = await res.json();
  let out = data.translations[0].text;
  if (lang.swiss) out = applySwiss(out);
  stats.characters += text.length;
  stats.chunks += 1;
  return out;
}

// ---------- overlay push (SSE) ----------
const clients = new Set();
const controlClients = new Set();
function sendTo(set, event, payload) {
  const msg = 'event: ' + event + '\ndata: ' + JSON.stringify(payload) + '\n\n';
  for (const res of set) { try { res.write(msg); } catch (_) {} }
}
function broadcast(event, payload) {
  const msg = 'event: ' + event + '\ndata: ' + JSON.stringify(payload) + '\n\n';
  for (const res of clients) { try { res.write(msg); } catch (_) {} }
}
setInterval(() => { for (const res of [...clients, ...controlClients]) { try { res.write(': ping\n\n'); } catch (_) {} } }, 15000);

// ---------- in-order release ----------
// Pieces are translated in parallel; captions go to the screen strictly in the order they were spoken.
let nextSeq = 1;
let lastDraft = { seq: 0, id: 0 };
const held = new Map(); // seq -> { payload | null, at }
function releaseInOrder() {
  while (held.has(nextSeq)) {
    const h = held.get(nextSeq); held.delete(nextSeq); nextSeq++;
    if (h.payload) broadcast('caption', h.payload);
  }
}
function hold(seq, payload) {
  if (!seq) { if (payload) broadcast('caption', payload); return; }
  if (seq < nextSeq) return;            // too late; already skipped
  held.set(seq, { payload, at: Date.now() });
  releaseInOrder();
}
setInterval(() => {
  // If one piece is stuck for more than 3 seconds, skip it rather than freeze the subtitles.
  if (!held.size) return;
  const oldest = Math.min(...[...held.values()].map(h => h.at));
  if (Date.now() - oldest > 3000) { nextSeq = Math.min(...held.keys()); releaseInOrder(); }
}, 300);

// ---------- http helpers ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
function serveFile(res, file) {
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(buf);
  });
}

// ---------- routes ----------
async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  // Only accept requests from this machine's own pages.
  const origin = req.headers.origin;
  if (origin && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) { res.writeHead(403); res.end(); return; }

  if (req.method === 'GET' && (p === '/' || p === '/control')) return serveFile(res, path.join(PUBLIC_DIR, 'control.html'));
  if (req.method === 'GET' && p === '/overlay') return serveFile(res, path.join(PUBLIC_DIR, 'overlay.html'));
  if (req.method === 'GET' && p.startsWith('/static/')) {
    const f = path.normalize(path.join(PUBLIC_DIR, p.slice(8)));
    if (!f.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end(); return; }
    return serveFile(res, f);
  }

  // Control panel's own channel, used for Stream Deck and other remote commands.
  if (req.method === 'GET' && p === '/control-events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'Connection': 'keep-alive' });
    res.write(': hello\n\n');
    controlClients.add(res);
    req.on('close', () => controlClients.delete(res));
    return;
  }

  // Stream Deck / remote control: simple GET links, e.g. http://localhost:8787/remote/lang/fr
  if (req.method === 'GET' && p.startsWith('/remote/')) {
    const parts = p.split('/').filter(Boolean);   // ['remote', cmd, arg]
    const cmd = parts[1], arg = (parts[2] || '').toLowerCase();
    const ok = { lang: !!LANGUAGES.find(l => l.id === arg), start: true, stop: true, toggle: true, clear: true, quit: true, close: true }[cmd];
    if (!ok) return sendJson(res, 404, { ok: false, message: 'Unknown command. Try /remote/lang/fr, /remote/start, /remote/stop, /remote/toggle, /remote/clear or /remote/quit.' });
    if (cmd === 'quit' || cmd === 'close') {
      sendJson(res, 200, { ok: true, cmd: 'quit', message: 'Live subtitles is closing.' });
      broadcast('clear', {}); sendTo(controlClients, 'remote', { cmd: 'quit' });
      console.log('\n  Live subtitles was closed from Stream Deck.\n');
      setTimeout(() => process.exit(0), 400);
      return;
    }
    if (cmd === 'clear') broadcast('clear', {});
    if (cmd === 'lang') { config.defaultLanguage = arg; saveConfig(config); }
    sendTo(controlClients, 'remote', { cmd, arg });
    return sendJson(res, 200, { ok: true, cmd, arg, controlPanelOpen: controlClients.size > 0,
      note: controlClients.size ? undefined : 'The control panel is not open, so start/stop cannot work until it is.' });
  }

  if (req.method === 'GET' && p === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'Connection': 'keep-alive' });
    res.write('event: style\ndata: ' + JSON.stringify(config.overlay) + '\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  if (req.method === 'GET' && p === '/api/status') {
    const state = readState();
    return sendJson(res, 200, {
      version: APP_VERSION,
      hasDeepgramKey: !!config.deepgramApiKey,
      hasDeeplKey: !!config.deeplApiKey,
      hasAnthropicKey: !!config.anthropicApiKey,
      engine: config.translationEngine || 'claude',
      claudeModel: config.claudeModel,
      deeplPlan: config.deeplApiKey ? (config.deeplApiKey.trim().endsWith(':fx') ? 'Free/Developer' : 'Paid') : null,
      deepgramRegion: config.deepgramRegion,
      defaultLanguage: config.defaultLanguage,
      languages: LANGUAGES.map(l => ({ id: l.id, label: l.label, glossary: (config.translationEngine || 'claude') === 'claude'
        ? glossaryPairs(l).length > 0
        : !!(l.glossary && (state.languages || []).includes(l.glossary)) })),
      overlay: config.overlay,
      overlayClients: clients.size,
      glossary: { id: state.glossaryId || null, languages: state.languages || [] },
      keytermCount: readKeyterms().length,
      stats,
    });
  }

  // The Deepgram key is handed only to the control page on this machine, which streams audio directly to Deepgram.
  if (req.method === 'GET' && p === '/api/deepgram') {
    return sendJson(res, 200, {
      key: config.deepgramApiKey,
      host: config.deepgramRegion === 'eu' ? 'api.eu.deepgram.com' : 'api.deepgram.com',
      keyterms: readKeyterms(),
    });
  }

  if (req.method === 'POST' && p === '/api/keys') {
    const b = await readBody(req);
    if (typeof b.deepgramApiKey === 'string' && b.deepgramApiKey.trim()) config.deepgramApiKey = b.deepgramApiKey.trim();
    if (typeof b.deeplApiKey === 'string' && b.deeplApiKey.trim()) config.deeplApiKey = b.deeplApiKey.trim();
    if (typeof b.anthropicApiKey === 'string' && b.anthropicApiKey.trim()) config.anthropicApiKey = b.anthropicApiKey.trim();
    saveConfig(config);
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && p === '/api/settings') {
    const b = await readBody(req);
    if (b.defaultLanguage && LANGUAGES.some(l => l.id === b.defaultLanguage)) config.defaultLanguage = b.defaultLanguage;
    if (b.engine === 'claude' || b.engine === 'deepl') config.translationEngine = b.engine;
    if (b.overlay && typeof b.overlay === 'object') config.overlay = { ...config.overlay, ...b.overlay };
    saveConfig(config);
    broadcast('style', config.overlay);
    return sendJson(res, 200, { ok: true, overlay: config.overlay });
  }

  if (req.method === 'POST' && p === '/api/glossary/sync') {
    if (!config.deeplApiKey) return sendJson(res, 400, { ok: false, message: 'Add your DeepL key first.' });
    const b = await readBody(req).catch(() => ({}));
    try { return sendJson(res, 200, await syncGlossary(!!b.force)); }
    catch (e) { return sendJson(res, 500, { ok: false, message: String(e.message || e) }); }
  }

  if (req.method === 'POST' && p === '/api/translate') {
    const b = await readBody(req);
    const text = String(b.text || '').trim();
    const seq = Number(b.seq) || 0;
    if (!text) return sendJson(res, 400, { error: 'No text' });
    try {
      const t0 = Date.now();
      const translation = await translate(text, b.language, b.context ? String(b.context).slice(-600) : '', !!b.draft);
      const payload = { seq, source: text, text: translation, ms: Date.now() - t0 };
      if (b.draft) {
        // Drafts overlap, so only show one if it is newer than the draft already on screen.
        const id = Number(b.draftId) || 0;
        if ((!seq || seq >= nextSeq) && (seq > lastDraft.seq || id > lastDraft.id)) { lastDraft = { seq, id }; broadcast('draft', payload); }
      }
      else hold(seq, payload);
      return sendJson(res, 200, payload);
    } catch (e) {
      if (!b.draft) hold(seq, null);
      return sendJson(res, 502, { error: String(e.message || e) });
    }
  }

  if (req.method === 'POST' && p === '/api/reset') { nextSeq = 1; lastDraft = { seq: 0, id: 0 }; held.clear(); claudeHistory.clear(); broadcast('clear', {}); return sendJson(res, 200, { ok: true }); }

  // Warm up the connection and Claude's prompt cache when Start is pressed, so the first subtitle is quick.
  if (req.method === 'POST' && p === '/api/warmup') {
    const b = await readBody(req).catch(() => ({}));
    const lang = LANGUAGES.find(l => l.id === b.language);
    if (lang && (config.translationEngine || 'claude') === 'claude') {
      translateWithClaude('Good morning.', lang, '', true).catch(() => {});
    }
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && p === '/api/shutdown') {
    sendJson(res, 200, { ok: true });
    console.log('\n  Live subtitles was closed from the control panel.\n');
    setTimeout(() => process.exit(0), 300);
    return;
  }

  if (req.method === 'POST' && p === '/api/clear') { broadcast('clear', {}); return sendJson(res, 200, { ok: true }); }
  if (req.method === 'POST' && p === '/api/stats/reset') { stats.characters = 0; stats.chunks = 0; stats.since = Date.now(); return sendJson(res, 200, stats); }

  res.writeHead(404); res.end('Not found');
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(e => { try { sendJson(res, 500, { error: String(e.message || e) }); } catch (_) {} });
});

const port = Number(process.env.PORT || config.port || 8787);
server.listen(port, HOST, async () => {
  console.log('');
  console.log('  Live subtitles is running.');
  console.log('  Control panel:   http://localhost:' + port + '/');
  console.log('  OBS overlay URL: http://localhost:' + port + '/overlay');
  console.log('');
  console.log('  Leave this window open while you teach. Close it to stop.');
  console.log('');
  if (process.argv.includes('--open')) openBrowser();
  // Also answer on the IPv6 loopback, because some programs (Stream Deck, for one) turn "localhost" into ::1.
  const v6 = http.createServer(server.listeners('request')[0]);
  v6.on('error', () => {});
  v6.listen(port, '::1');
  console.log('  Translation engine: ' + ((config.translationEngine || 'claude') === 'claude' ? 'Claude (' + config.claudeModel + ')' : 'DeepL'));
  if (config.deeplApiKey) {
    try { const r = await syncGlossary(false); console.log('  ' + r.message); } catch (e) { console.log('  Glossary not uploaded: ' + e.message); }
  }
});
function openBrowser() {
  if (process.platform === 'win32') require('child_process').exec('start "" "http://localhost:' + port + '/"');
}
let replacedOld = false;
server.on('error', async e => {
  if (e.code !== 'EADDRINUSE') { console.log(e); return; }
  // Something already holds the port. If it is an earlier copy of this app, just reopen its control panel.
  try {
    const r = await fetch('http://127.0.0.1:' + port + '/api/status', { signal: AbortSignal.timeout(2000) });
    const st = r.ok ? await r.json() : null;
    if (st && 'hasDeepgramKey' in st && st.version !== APP_VERSION && !replacedOld) {
      // An older copy is still running: close it and take over, so updates always load.
      replacedOld = true;
      console.log('\n  Closing the older copy (version ' + st.version + ') that was still running...');
      await fetch('http://127.0.0.1:' + port + '/api/shutdown', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(2000) }).catch(() => {});
      setTimeout(() => server.listen(port, HOST), 1500);
      return;
    }
    if (st && 'hasDeepgramKey' in st && st.version !== APP_VERSION) {
      console.log('\n  An older copy of Live subtitles is still running in the background.');
      console.log('  Double-click "Stop Live Subtitles.bat", then start it again.\n');
      return;
    }
    if (st && 'hasDeepgramKey' in st) {
      console.log('\n  Live subtitles is already running (probably in a hidden or minimised window).');
      console.log('  Opening the control panel: http://localhost:' + port + '/\n');
      if (process.argv.includes('--open')) openBrowser();
      setTimeout(() => process.exit(0), 1500);
      return;
    }
  } catch (_) {}
  console.log('\n  Port ' + port + ' is being used by another program, so Live subtitles cannot start.');
  console.log('  Restart the computer, or change "port" in config.json to another number such as 8788');
  console.log('  (then use http://localhost:8788/overlay in OBS).\n');
});
process.on('uncaughtException', e => { console.log('\n  Unexpected error: ' + (e && e.stack || e) + '\n'); });
