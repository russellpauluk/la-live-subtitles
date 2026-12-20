// LA Live Subtitles: runs entirely in the browser.
// Microphone -> Deepgram (speech to text) -> Claude (translation) -> OBS (via OBS's built-in WebSocket).
'use strict';
const VERSION = '2.7.0';
// GitHub Pages lets browsers keep a page for up to 10 minutes, so an ordinary reload can bring back an old copy.
// The page checks version.json itself and switches to the newest copy whenever the subtitles are not running.
const ORIGINAL_SEARCH = location.search;
const SECRET_KEYS = ['dgKey', 'anKey', 'obsPw', 'remote'];
function isRunningNow() { try { return running || starting; } catch (_) { return false; } }
function checkForUpdate() {
  if (location.protocol === 'file:' || isRunningNow()) return;
  fetch('version.json?t=' + Date.now(), { cache: 'no-store' }).then(r => r.json()).then(j => {
    if (!j || !j.version || j.version === VERSION) return;
    if (isRunningNow()) return;
    const p = new URLSearchParams(ORIGINAL_SEARCH);
    if (p.get('u') === j.version) return;   // already tried; don't loop
    p.set('u', j.version);
    location.replace(location.pathname + '?' + p.toString());
  }).catch(() => {});
}
checkForUpdate();
setInterval(checkForUpdate, 5 * 60 * 1000);
const SOURCE_NAME = 'LA Subtitles';
const MODEL = 'claude-haiku-5-5';
const DEEPGRAM_HOST = 'api.eu.deepgram.com';   // EU processing
const DRAFT_EVERY_MS = 250, MAX_DRAFTS_IN_FLIGHT = 3, FORCE_SPLIT_WORDS = 7;

const $ = id => document.getElementById(id);
const LANGS = window.LA_LANGUAGES;
const store = {
  // On a borrowed computer the secrets live only in this tab (sessionStorage) and vanish when it closes.
  area(k) { return SECRET_KEYS.includes(k) && sessionStorage.getItem('la.temp') === '1' ? sessionStorage : localStorage; },
  get(k, d) { try { const v = this.area(k).getItem('la.' + k); return v === null ? d : JSON.parse(v); } catch (_) { return d; } },
  set(k, v) { this.area(k).setItem('la.' + k, JSON.stringify(v)); },
};
function forgetKeys() {
  for (const k of SECRET_KEYS.concat(['vault'])) { localStorage.removeItem('la.' + k); sessionStorage.removeItem('la.' + k); }
  sessionStorage.removeItem('la.temp');
}
$('ver').textContent = 'version ' + VERSION;
$('forgetBtn').addEventListener('click', () => {
  try { if (running) stop(); } catch (_) {}
  forgetKeys();
  location.replace(location.pathname);
});

// ---------- status chips ----------
function chip(id, state, text) { const c = $(id); c.className = 'chip ' + (state || ''); c.querySelector('span').textContent = text; }
function msg(text, cls) { $('mainMsg').textContent = text || ''; $('mainMsg').className = 'msg' + (cls ? ' ' + cls : ''); }

// ---------- settings ----------
const DEFAULT_LOOK = { fontSize: 54, bottomMargin: 50, clearAfterSeconds: 6, maxLines: 1, showEnglish: false, showDrafts: false };
const LOOK_VERSION = 2;   // bump to replace everyone's saved look with the new defaults
if (store.get('lookVersion', 0) < LOOK_VERSION) { store.set('look', {}); store.set('lookVersion', LOOK_VERSION); }
let look = Object.assign({}, DEFAULT_LOOK, store.get('look', {}));
function keys() { return { dg: store.get('dgKey', ''), an: store.get('anKey', '') }; }
function keysReady() { const k = keys(); const en = (LANGS.find(l => l.id === $('lang').value) || {}).passthrough; return !!(k.dg && (k.an || en)); }

for (const l of LANGS) { const o = document.createElement('option'); o.value = l.id; o.textContent = l.label; $('lang').appendChild(o); }
$('lang').value = store.get('lang', 'fr');
$('dgKey').value = store.get('dgKey', ''); $('anKey').value = store.get('anKey', ''); $('obsPw').value = store.get('obsPw', '');
$('fontSize').value = look.fontSize; $('bottomMargin').value = look.bottomMargin; $('maxLines').value = String(look.maxLines);
$('clearAfter').value = look.clearAfterSeconds; $('showEnglish').checked = !!look.showEnglish; $('showDrafts').checked = !!look.showDrafts;
if (!keysReady()) $('setup').open = true;

// ---------- keys on any computer ----------
// The keys can be locked with a passphrase (PBKDF2 600,000 rounds + AES-GCM). The locked copy, keys.enc.json,
// sits next to this page; on a new computer you type the passphrase once and the keys are filled in.
const VAULT_ITER = 600000;
const b64 = u8 => btoa(String.fromCharCode(...u8));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function vaultKey(pw, salt, iter) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function lockKeys(pw) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const secret = { dgKey: store.get('dgKey', ''), anKey: store.get('anKey', ''), obsPw: store.get('obsPw', ''), remote: remoteTopic() };
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await vaultKey(pw, salt, VAULT_ITER), new TextEncoder().encode(JSON.stringify(secret))));
  return { v: 1, kdf: 'PBKDF2-SHA256', iter: VAULT_ITER, salt: b64(salt), iv: b64(iv), data: b64(data) };
}
async function unlockKeys(blob, pw) {
  const key = await vaultKey(pw, unb64(blob.salt), blob.iter);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(blob.iv) }, key, unb64(blob.data));
  return JSON.parse(new TextDecoder().decode(plain));
}
let vaultBlob = null;
fetch('keys.enc.json?t=' + Date.now(), { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(j => {
  vaultBlob = j && j.data ? j : null;
  if (vaultBlob && !keys().dg) { $('unlockBar').classList.remove('hidden'); $('setup').open = false; $('unlockPw').focus(); }
}).catch(() => {});
async function doUnlock() {
  if (!vaultBlob) return;
  $('unlockBtn').disabled = true; $('unlockBtn').textContent = 'Unlocking…';
  try {
    const k = await unlockKeys(vaultBlob, $('unlockPw').value);
    if ($('unlockTemp').checked) sessionStorage.setItem('la.temp', '1'); else sessionStorage.removeItem('la.temp');
    store.set('dgKey', k.dgKey || ''); store.set('anKey', k.anKey || ''); store.set('obsPw', k.obsPw || '');
    if (k.remote) store.set('remote', k.remote);
    location.replace(location.pathname);   // start again with the keys in place
  } catch (_) {
    $('unlockBtn').disabled = false; $('unlockBtn').textContent = 'Unlock';
    msg('That passphrase did not unlock the keys. Try again.', 'err');
  }
}
$('unlockBtn').addEventListener('click', doUnlock);
$('unlockPw').addEventListener('keydown', e => { if (e.key === 'Enter') doUnlock(); });
$('vaultBtn').addEventListener('click', async () => {
  const pw = $('vaultPw').value;
  if (pw.length < 12) { $('vaultMsg').textContent = 'Use at least 12 characters.'; $('vaultMsg').className = 'msg err'; return; }
  if (pw !== $('vaultPw2').value) { $('vaultMsg').textContent = 'The two passphrases differ.'; $('vaultMsg').className = 'msg err'; return; }
  if (!keys().dg) { $('vaultMsg').textContent = 'Save your keys above first.'; $('vaultMsg').className = 'msg err'; return; }
  $('vaultBtn').disabled = true;
  const blob = await lockKeys(pw);
  store.set('vault', blob);
  $('vaultPw').value = $('vaultPw2').value = ''; $('vaultBtn').disabled = false;
  $('vaultMsg').textContent = 'Locked copy made. It needs adding to the site once (Claude does this), then it works on any computer.';
  $('vaultMsg').className = 'msg ok';
});

$('saveSetup').addEventListener('click', () => {
  store.set('dgKey', $('dgKey').value.trim()); store.set('anKey', $('anKey').value.trim());
  const pwChanged = store.get('obsPw', '') !== $('obsPw').value;
  store.set('obsPw', $('obsPw').value);
  store.set('mic', $('mic').value);
  $('setupMsg').textContent = keysReady() ? 'Saved.' : 'Saved, but both keys are needed before subtitles can start.';
  $('setupMsg').className = 'msg ' + (keysReady() ? 'ok' : 'err');
  if (pwChanged) obs.reconnect();
  refreshIdleChips();
});
$('mic').addEventListener('change', () => store.set('mic', $('mic').value));
for (const id of ['fontSize', 'bottomMargin', 'maxLines', 'clearAfter', 'showEnglish', 'showDrafts']) {
  $(id).addEventListener('change', () => {
    look = { fontSize: +$('fontSize').value, bottomMargin: +$('bottomMargin').value, maxLines: +$('maxLines').value,
             clearAfterSeconds: +$('clearAfter').value, showEnglish: $('showEnglish').checked, showDrafts: $('showDrafts').checked };
    store.set('look', look);
    toScreen({ type: 'style' });
  });
}

// ---------- Stream Deck links ----------
// Stream Deck buttons send a background web request to a private channel on our relay (remote.luxuryacademy.ac); this page listens to it.
// So pressing a button never opens or focuses a browser tab. The channel name is random and kept in this browser.
function remoteTopic() {
  let t = store.get('remote', '');
  if (!/^[A-Za-z0-9_-]{12,64}$/.test(t)) {
    const b = new Uint8Array(12); crypto.getRandomValues(b);
    t = 'la-subs-' + [...b].map(x => x.toString(16).padStart(2, '0')).join('');
    store.set('remote', t);
  }
  return t;
}
const REMOTE_BASE = 'https://remote.luxuryacademy.ac/';
function remoteUrl(word) { return REMOTE_BASE + remoteTopic() + '/publish?message=' + encodeURIComponent(word); }
function buildDeckTable() {
  const table = $('deckTable'); table.textContent = '';
  const base = location.href.split(/[?#]/)[0];
  const rows = [['Open this page (before class only)', base]]
    .concat(LANGS.map(l => [l.label, remoteUrl('lang-' + l.id)]))
    .concat([['Start/stop toggle', remoteUrl('toggle')], ['Start', remoteUrl('start')], ['Stop', remoteUrl('stop')], ['Clear the screen', remoteUrl('clear')]]);
  for (const [name, url] of rows) {
    const tr = document.createElement('tr');
    const a = document.createElement('td'); a.textContent = name;
    const b = document.createElement('td'); const c = document.createElement('code'); c.textContent = url; b.appendChild(c);
    const d = document.createElement('td'); const btn = document.createElement('button'); btn.textContent = 'Copy';
    btn.addEventListener('click', () => navigator.clipboard.writeText(url).then(() => { btn.textContent = 'Copied'; setTimeout(() => btn.textContent = 'Copy', 1500); }));
    d.appendChild(btn); tr.append(a, b, d); table.appendChild(tr);
  }
}
buildDeckTable();
function remoteWordToCommand(w) {
  w = String(w || '').trim().toLowerCase();
  if (w.startsWith('lang-') && LANGS.some(l => l.id === w.slice(5))) return { cmd: 'lang', arg: w.slice(5) };
  if (['start', 'stop', 'toggle', 'clear'].includes(w)) return { cmd: w };
  return null;
}
let remoteSource = null, remotePoll = null, remoteLast = null; const remoteSeen = new Set();
function remoteHandle(m) {
  if (!m || m.event !== 'message' || remoteSeen.has(m.id)) return;
  remoteSeen.add(m.id);
  if (m.time && Date.now() / 1000 - m.time > 30) return;   // ignore anything stale after a reconnect
  runCommand(remoteWordToCommand(m.message));
}
function remoteStatus(text, cls) { $('deckStatus').textContent = text; $('deckStatus').className = 'small ' + cls; }
// The live stream is fastest; a light check every second runs alongside it as a safety net
// (and every 0.3 s if the stream never opens), so a proxy holding back the stream can't break the buttons.
let remotePollMs = 1000;
async function startRemotePolling() {
  if (remotePoll) return;
  remotePoll = true;
  const url = REMOTE_BASE + remoteTopic() + '/poll';
  let first = true;
  while (remotePoll) {
    try {
      const list = await (await fetch(url + '?since=' + (remoteLast || 'none'), { cache: 'no-store' })).json();
      for (const m of list) { remoteLast = m.id; if (first) remoteSeen.add(m.id); else remoteHandle(m); }
      first = false;
      if (remotePollMs < 1000) remoteStatus('Stream Deck link: connected.', 'ok');
    } catch (_) { if (remotePollMs < 1000) remoteStatus('Stream Deck link: reconnecting...', 'warn'); await new Promise(r => setTimeout(r, 2000)); }
    await new Promise(r => setTimeout(r, remotePollMs));
  }
}
function startRemote() {
  if (remoteSource) remoteSource.close();
  let opened = false;
  remoteSource = new EventSource(REMOTE_BASE + remoteTopic() + '/sse');
  remoteSource.onerror = () => { if (remotePollMs >= 1000) remoteStatus('Stream Deck link: reconnecting...', 'warn'); };
  remoteSource.onmessage = e => {
    let m; try { m = JSON.parse(e.data); } catch (_) { return; }
    if (m.event === 'open') { opened = true; remotePollMs = 1000; remoteStatus('Stream Deck link: connected.', 'ok'); return; }
    if (m.id) remoteLast = m.id;
    remoteHandle(m);
  };
  startRemotePolling();
  setTimeout(() => { if (!opened) remotePollMs = 300; }, 5000);
}

// ---------- sending to the screen ----------
// Every message carries the look settings, so the overlay never needs its own configuration.
function toScreen(m) {
  m = Object.assign({}, m, { style: look });
  try { $('preview').contentWindow.postMessage({ laSubs: m }, '*'); } catch (_) {}
  obs.emit('la-subs', m);
}

// ---------- OBS ----------
function overlayInputSettings(w, h) {
  const url = new URL('overlay.html?v=' + VERSION, location.href);
  if (url.protocol === 'file:') {
    return { is_local_file: true, local_file: decodeURIComponent(url.pathname).replace(/^\/([A-Za-z]:)/, '$1'), width: w, height: h, shutdown: false, restart_when_active: false, css: '' };
  }
  return { is_local_file: false, url: url.href, width: w, height: h, shutdown: false, restart_when_active: false, css: '' };
}
let ourItems = new Map();   // sceneName -> sceneItemId of our source
async function setupObs() {
  try {
    const video = await obs.request('GetVideoSettings');
    const want = overlayInputSettings(video.baseWidth, video.baseHeight);
    const { inputs } = await obs.request('GetInputList', { inputKind: 'browser_source' });
    let ours = inputs.find(i => i.inputName === SOURCE_NAME);
    if (!ours) {
      // An overlay left over from the old local app (localhost:8787) is reused rather than duplicated.
      for (const i of inputs) {
        const s = (await obs.request('GetInputSettings', { inputName: i.inputName })).inputSettings || {};
        if (/(127\.0\.0\.1|localhost):87\d\d\/overlay/.test(s.url || '')) {
          await obs.request('SetInputName', { inputName: i.inputName, newInputName: SOURCE_NAME });
          ours = { inputName: SOURCE_NAME }; break;
        }
      }
    }
    const { scenes } = await obs.request('GetSceneList');
    if (!ours) {
      const { currentProgramSceneName } = await obs.request('GetCurrentProgramScene');
      await obs.request('CreateInput', { sceneName: currentProgramSceneName, inputName: SOURCE_NAME, inputKind: 'browser_source', inputSettings: want, sceneItemEnabled: true });
      for (const s of scenes) {
        if (s.sceneName === currentProgramSceneName) continue;
        await obs.request('CreateSceneItem', { sceneName: s.sceneName, sourceName: SOURCE_NAME, sceneItemEnabled: true }).catch(() => {});
      }
      for (const s of scenes) await moveToTop(s.sceneName).catch(() => {});
      msg('Added the subtitle layer "' + SOURCE_NAME + '" to your OBS scenes.', 'ok');
    } else {
      const cur = (await obs.request('GetInputSettings', { inputName: SOURCE_NAME })).inputSettings || {};
      if (cur.url !== want.url || cur.local_file !== want.local_file || cur.width !== want.width || cur.height !== want.height || cur.shutdown) {
        await obs.request('SetInputSettings', { inputName: SOURCE_NAME, inputSettings: want, overlay: true });
      }
    }
    await mapOurItems(scenes);
    if (!ourItems.size) {
      // The layer exists but sits in no scene: put it in every scene, on top.
      for (const s of scenes) await obs.request('CreateSceneItem', { sceneName: s.sceneName, sourceName: SOURCE_NAME, sceneItemEnabled: true }).catch(() => {});
      for (const s of scenes) await moveToTop(s.sceneName).catch(() => {});
      await mapOurItems(scenes);
    }
    const n = ourItems.size;
    chip('chipObs', n ? 'good' : 'warn', n ? 'Connected. Subtitle layer in ' + n + ' scene' + (n === 1 ? '' : 's') : 'Connected, but "' + SOURCE_NAME + '" is in no scene');
    toScreen({ type: 'style' });
  } catch (e) {
    chip('chipObs', 'warn', 'Connected, but setup failed: ' + e.message);
  }
}
async function moveToTop(sceneName) {
  const { sceneItems } = await obs.request('GetSceneItemList', { sceneName });
  const it = sceneItems.find(i => i.sourceName === SOURCE_NAME);
  if (it) await obs.request('SetSceneItemIndex', { sceneName, sceneItemId: it.sceneItemId, sceneItemIndex: sceneItems.length - 1 });
}
async function mapOurItems(scenes) {
  ourItems = new Map();
  for (const s of scenes || (await obs.request('GetSceneList')).scenes) {
    const { sceneItems } = await obs.request('GetSceneItemList', { sceneName: s.sceneName }).catch(() => ({ sceneItems: [] }));
    const it = sceneItems.find(i => i.sourceName === SOURCE_NAME);
    if (it) ourItems.set(s.sceneName, it.sceneItemId);
  }
}
function onObsEvent(type, d) {
  if (type === 'SceneItemEnableStateChanged' && ourItems.get(d.sceneName) === d.sceneItemId) {
    // Stream Deck "Source Visibility" on LA Subtitles: hidden pauses, shown starts.
    if (!d.sceneItemEnabled && running) stop('Paused because "' + SOURCE_NAME + '" was hidden in OBS.');
    else if (d.sceneItemEnabled && !running && !starting) start();
  } else if (['SceneItemCreated', 'SceneItemRemoved', 'SceneCreated', 'SceneRemoved', 'InputNameChanged'].includes(type)) {
    clearTimeout(onObsEvent.t); onObsEvent.t = setTimeout(() => setupObsSoft(), 500);
  }
}
async function setupObsSoft() {
  await mapOurItems().catch(() => {});
  const n = ourItems.size;
  if (obs.ready) chip('chipObs', n ? 'good' : 'warn', n ? 'Connected. Subtitle layer in ' + n + ' scene' + (n === 1 ? '' : 's') : 'Connected, but "' + SOURCE_NAME + '" is in no scene');
}
async function showOurLayer() {
  // Starting from this page also makes sure the subtitle layer is visible in the scene on air.
  if (!obs.ready) return;
  try {
    const { currentProgramSceneName } = await obs.request('GetCurrentProgramScene');
    const id = ourItems.get(currentProgramSceneName);
    if (id) await obs.request('SetSceneItemEnabled', { sceneName: currentProgramSceneName, sceneItemId: id, sceneItemEnabled: true });
  } catch (_) {}
}
const obs = new OBSClient({
  getPassword: () => store.get('obsPw', ''),
  onReady: setupObs,
  onEvent: onObsEvent,
  onStatus: (s, text) => {
    if (s === 'up') chip('chipObs', 'good', text);
    else if (s === 'auth') chip('chipObs', 'bad', text + ': open Setup below and paste it');
    else chip('chipObs', 'bad', text + '. Is OBS open, with its WebSocket server switched on? (Setup below)');
  },
});

// ---------- one copy only ----------
// If the page is already open in another tab (for example a Stream Deck button opened a new one),
// pass the instruction to that tab and close this one.
const channel = new BroadcastChannel('la-live-subtitles');
function urlCommand() {
  const p = new URLSearchParams(location.search);
  if (p.get('lang') && LANGS.some(l => l.id === p.get('lang'))) return { cmd: 'lang', arg: p.get('lang') };
  if (['start', 'stop', 'toggle', 'clear'].includes(p.get('do'))) return { cmd: p.get('do') };
  return null;
}
function runCommand(c) {
  if (!c) return;
  if (c.cmd === 'lang') { setLanguage(c.arg); if (!running) start(); }
  else if (c.cmd === 'start' && !running) start();
  else if (c.cmd === 'stop' && running) stop();
  else if (c.cmd === 'toggle') running ? stop() : start();
  else if (c.cmd === 'clear') toScreen({ type: 'clear' });
}
function becomeMain() {
  channel.onmessage = e => { if (e.data && e.data.cmd) { runCommand(e.data); try { window.focus(); } catch (_) {} } };
  history.replaceState(null, '', location.pathname);   // a reload should not repeat the command
  obs.start();
  startRemote();
  listMics().then(() => {
    // Without microphone permission Chrome hides device names; ask once so Setup shows "Broadcast Stream Mix" etc.
    if ([...$('mic').options].every(o => !o.textContent || o.textContent === 'Microphone' || /^Windows default \(microphone\)$/.test(o.textContent))) {
      navigator.mediaDevices.getUserMedia({ audio: true }).then(s => { s.getTracks().forEach(t => t.stop()); listMics(); }).catch(() => {});
    }
  });
  refreshIdleChips();
}
const firstCommand = urlCommand();
if (navigator.locks) {
  navigator.locks.request('la-live-subtitles-main', { ifAvailable: true }, lock => {
    if (!lock) {
      // Another tab is the live one.
      if (firstCommand) channel.postMessage(firstCommand);
      $('cover').classList.remove('hidden');
      $('cover').textContent = firstCommand ? 'Sent to your open subtitles tab. You can close this tab.' : 'Live Subtitles is already open in another tab. Use that one.';
      setTimeout(() => window.close(), firstCommand ? 300 : 4000);
      return;
    }
    becomeMain();
    runCommand(firstCommand);
    return new Promise(() => {});    // hold the lock for as long as this tab is open
  }).catch(() => { becomeMain(); runCommand(firstCommand); });   // locks unavailable (e.g. opened as a file)
} else setTimeout(() => { becomeMain(); runCommand(firstCommand); }, 0);

// ---------- language ----------
function lang() { return LANGS.find(l => l.id === $('lang').value) || LANGS[0]; }
function setLanguage(id) { if ($('lang').value === id) return; $('lang').value = id; onLanguageChanged(); }
function onLanguageChanged() {
  store.set('lang', $('lang').value);
  trHistory = new Map(); recentSource = [];
  toScreen({ type: 'clear' });
  if (running) { warmUp(); msg('Now translating into ' + lang().label + '.', 'ok'); }
}
$('lang').addEventListener('change', onLanguageChanged);

// ---------- glossary ----------
function parseCsv(text) {
  const rows = []; let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (c === '"') q = false; else field += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(field); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(f => f.trim()) && !r[0].trim().startsWith('#'));
}
const GLOSSARY = (() => { const r = parseCsv(window.LA_GLOSSARY_CSV || ''); return r.length ? { headers: r[0].map(h => h.trim().toLowerCase()), rows: r.slice(1) } : { headers: [], rows: [] }; })();
function glossaryPairs(l) {
  const en = GLOSSARY.headers.indexOf('en'), col = l.column ? GLOSSARY.headers.indexOf(l.column) : -1;
  if (en < 0 || col < 0) return [];
  return GLOSSARY.rows.map(r => [(r[en] || '').trim(), (r[col] || '').trim()]).filter(([a, b]) => a && b);
}
function keyterms() {
  const t = new Set(window.LA_KEYTERMS || []);
  const en = GLOSSARY.headers.indexOf('en');
  if (en >= 0) for (const r of GLOSSARY.rows) if ((r[en] || '').trim()) t.add(r[en].trim());
  return [...t].map(x => x.replace(/,/g, ' ').trim()).filter(Boolean).slice(0, 100);
}

// ---------- translation (Claude) ----------
function systemPrompt(l) {
  const lines = [
    'You produce live subtitles. A lecturer is teaching a corporate training class in English on consumer psychology and behavioural science for the luxury sector.',
    'Each message gives you the next short piece of his speech, transcribed automatically as he talks. Earlier pieces and your translations of them appear before it in the conversation; they are already on screen.',
    'Translate only the newest piece into ' + l.name + '. Never repeat or re-translate earlier pieces: your reply must cover exactly the words of the newest piece and nothing else. Use the earlier pieces only to resolve meaning, pronouns and terminology, and to continue a sentence that an earlier piece began.',
    'Write natural, fluent subtitle language that a native-speaking professional would read easily. Keep the meaning faithful; do not add, explain, summarise or soften anything.',
    'The input is unedited speech: drop filler words and false starts, and quietly fix obvious transcription slips when the intended word is clear from context.',
    'If the piece ends mid-sentence, translate it as a fragment that the next piece can continue.',
    l.register || 'Use a professional register.',
    'Reply with the translation only: no quotation marks, notes, labels or alternatives.',
  ];
  const pairs = glossaryPairs(l);
  if (pairs.length) {
    lines.push('', 'Always use these fixed translations for the following terms, adjusting grammar (case, plural, articles) as the sentence needs:');
    for (const [en, t] of pairs) lines.push('- ' + en + ' => ' + t);
  }
  return lines.join('\n');
}
let trHistory = new Map();   // langId -> last few [english, translation] pairs, replayed as context
async function translate(text, l, isDraft) {
  if (l.passthrough) return text;   // English captions: show what Deepgram heard, no translation
  const messages = [];
  for (const [a, b] of (trHistory.get(l.id) || [])) messages.push({ role: 'user', content: a }, { role: 'assistant', content: b });
  messages.push({ role: 'user', content: text });
  let res;
  try {
    res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': keys().an,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: MODEL, max_tokens: 600,
        thinking: { type: 'disabled' }, output_config: { effort: 'low' },
        system: [{ type: 'text', text: systemPrompt(l), cache_control: { type: 'ephemeral' } }],
        messages,
      }),
    });
  } catch (_) { throw new Error('Could not reach Claude. Check the internet connection.'); }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const m = (body.error && body.error.message) || '';
    if (res.status === 401) throw new Error('Claude rejected the Anthropic key. Check it under Setup.');
    if (res.status === 403) throw new Error('This Anthropic key is not allowed to use ' + MODEL + '.');
    if (res.status === 429) throw new Error('Claude rate limit reached; a subtitle was skipped.');
    if (res.status === 529) throw new Error('Claude is overloaded for a moment; a subtitle was skipped.');
    if (/credit/i.test(m)) throw new Error('Your Anthropic account is out of credit. Add credit in the Claude Console.');
    throw new Error('Claude error ' + res.status + ': ' + m.slice(0, 160));
  }
  if (body.stop_reason === 'refusal') throw new Error('Claude declined to translate one piece.');
  let out = (body.content || []).filter(b => b.type === 'text').map(b => b.text).join('').trim();
  if (l.swiss) out = out.replace(/ß/g, 'ss');
  if (!isDraft) { const h = trHistory.get(l.id) || []; h.push([text, out]); while (h.length > 3) h.shift(); trHistory.set(l.id, h); }
  return out;
}
function warmUp() { if (lang().passthrough) { chip('chipTr', 'good', 'English captions, no translation'); return; } translate('Good morning.', lang(), true).then(() => chip('chipTr', 'good', 'Claude ready: ' + lang().label)).catch(e => chip('chipTr', 'bad', e.message)); }

// ---------- in-order release ----------
// Pieces are translated in parallel; they go on screen strictly in the order they were spoken.
let nextSeq = 1, lastDraft = { seq: 0, id: 0 }, held = new Map();
function releaseInOrder() {
  while (held.has(nextSeq)) { const h = held.get(nextSeq); held.delete(nextSeq); nextSeq++; if (h.payload && !liveMode()) toScreen(Object.assign({ type: 'caption' }, h.payload)); }
}
function hold(s, payload) { if (s < nextSeq) return; held.set(s, { payload, at: Date.now() }); releaseInOrder(); }
function skipStuck() {
  // If a piece is stuck for more than 3 seconds, skip it rather than freeze the subtitles.
  if (!held.size) return;
  if (Date.now() - Math.min(...[...held.values()].map(h => h.at)) > 3000) { nextSeq = Math.min(...held.keys()); releaseInOrder(); }
}
setInterval(skipStuck, 300);
function resetPipeline() { nextSeq = 1; lastDraft = { seq: 0, id: 0 }; held.clear(); seq = 0; recentSource = []; trHistory = new Map(); }

// ---------- live state ----------
let running = false, starting = false;
let ws = null, recorder = null, stream = null, audioCtx = null, meterTimer = null, keepAliveTimer = null, minuteTimer = null;
let reconnectAttempts = 0, sessionStart = 0, chunker = null, seq = 0, recentSource = [];
let draftsInFlight = 0, lastDraftAt = 0, lastDraftText = '', draftId = 0, chunkStartAt = 0, lastFinalAt = 0;
let translateErrors = 0;

function sendForTranslation(text) {
  text = text.trim(); if (!text) return;
  const mySeq = ++seq, heardAt = chunkStartAt || performance.now(), l = lang();
  chunkStartAt = 0; lastDraftText = '';
  recentSource.push(text); if (recentSource.length > 3) recentSource.shift();
  addPane('srcPane', text);
  const t0 = performance.now();
  translate(text, l, false).then(out => {
    hold(mySeq, { seq: mySeq, source: text, text: out });
    addPane('tgtPane', out);
    const now = performance.now();
    $('lat').textContent = ((now - t0) / 1000).toFixed(1) + ' s';
    $('total').textContent = ((now - heardAt) / 1000).toFixed(1) + ' s';
    translateErrors = 0;
    chip('chipTr', 'good', 'Working: ' + l.label + ', ' + ((now - t0) / 1000).toFixed(1) + ' s');
  }).catch(e => {
    hold(mySeq, null);
    translateErrors++;
    chip('chipTr', translateErrors > 2 ? 'bad' : 'warn', e.message);
  });
  skipStuck();
}
function maybeDraft(text) {
  if (!look.showDrafts) return;   // calm mode: only finished phrases go on screen
  const now = performance.now();
  if (draftsInFlight >= MAX_DRAFTS_IN_FLIGHT || now - lastDraftAt < DRAFT_EVERY_MS || !text.trim() || text === lastDraftText) return;
  draftsInFlight++; lastDraftAt = now; lastDraftText = text;
  const s = seq + 1, id = ++draftId, l = lang();
  translate(text, l, true).then(out => {
    if (s >= nextSeq && (s > lastDraft.seq || id > lastDraft.id)) { lastDraft = { seq: s, id }; toScreen({ type: 'draft', seq: s, source: text, text: out }); }
  }).catch(() => {}).finally(() => { draftsInFlight--; });
}

// ---------- transcript panes ----------
let interimEl = null;
function addPane(id, text) {
  const pane = $(id);
  if (id === 'srcPane' && interimEl) { interimEl.remove(); interimEl = null; }
  const p = document.createElement('p'); p.textContent = text; pane.appendChild(p);
  while (pane.children.length > 60) pane.removeChild(pane.firstChild);
  pane.scrollTop = pane.scrollHeight;
}
// English captions need no translation, so they can go up word by word as you speak (live mode).
let livePhrase = 0;
function liveMode() { return !!lang().passthrough && !look.showDrafts; }
function emitChunk(out) {
  if (liveMode()) toScreen({ type: 'live', phrase: livePhrase++, text: out, done: true });
  sendForTranslation(out);
}
function showInterim(text) {
  const pane = $('srcPane');
  if (!interimEl) { interimEl = document.createElement('p'); interimEl.className = 'interim'; pane.appendChild(interimEl); }
  interimEl.textContent = text; pane.scrollTop = pane.scrollHeight;
}

// ---------- microphone ----------
// GoXLR: "Broadcast Stream Mix" carries your voice plus any video you play; "Chat Mic" is your voice only.
const PREFERRED_MICS = [/broadcast stream mix/i, /chat mic/i, /goxlr/i];
async function listMics() {
  try {
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput' && d.deviceId !== 'communications');
    const sel = $('mic'); sel.innerHTML = '';
    for (const d of devices) { const o = document.createElement('option'); o.value = d.deviceId; o.textContent = d.deviceId === 'default' ? 'Windows default (' + (d.label.replace(/^Default - /, '') || 'microphone') + ')' : (d.label || 'Microphone'); sel.appendChild(o); }
    const saved = store.get('mic', '');
    let pick = devices.find(d => d.deviceId === saved);
    if (!pick && devices.some(d => d.label)) for (const re of PREFERRED_MICS) { pick = devices.find(d => d.deviceId !== 'default' && re.test(d.label)); if (pick) break; }
    sel.value = pick ? pick.deviceId : (devices[0] ? devices[0].deviceId : '');
  } catch (_) {}
}
function micLabel() { const o = $('mic').selectedOptions[0]; return o ? o.textContent : 'microphone'; }
async function openMic() {
  const id = $('mic').value;
  const constraints = { audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false } };
  if (id && id !== 'default') constraints.audio.deviceId = { exact: id };
  try { return await navigator.mediaDevices.getUserMedia(constraints); }
  catch (e) {
    if (e.name === 'OverconstrainedError' || e.name === 'NotFoundError') { delete constraints.audio.deviceId; return navigator.mediaDevices.getUserMedia(constraints); }
    throw e;
  }
}
function startMeter() {
  try {
    audioCtx = new AudioContext();
    const an = audioCtx.createAnalyser(); an.fftSize = 512; audioCtx.createMediaStreamSource(stream).connect(an);
    const buf = new Uint8Array(an.fftSize); let quietSince = Date.now();
    meterTimer = setInterval(() => {
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      an.getByteTimeDomainData(buf);
      let sum = 0; for (const v of buf) { const x = (v - 128) / 128; sum += x * x; }
      const level = Math.sqrt(sum / buf.length);
      $('meter').style.width = Math.min(100, level * 400) + '%';
      if (level > 0.01) quietSince = Date.now();
      if (Date.now() - quietSince > 20000) chip('chipMic', 'warn', micLabel() + ': no sound for 20 s. Wrong microphone? (Setup)');
      else chip('chipMic', 'good', micLabel());
    }, 100);
  } catch (_) {}
}

// ---------- numbers ----------
// Deepgram writes British "two thousand and four" as "2000 and 4", years as "19 86", and sometimes leaves
// amounts as words ("two thousand dollars"). Put them right before they are shown or translated.
const NUM_WORDS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES = { hundred: 100, thousand: 1000, thousands: 1000, million: 1e6, millions: 1e6, billion: 1e9, billions: 1e9 };
const NUM_TOKEN = '(?:\\d+(?:\\.\\d+)?|' + Object.keys(NUM_WORDS).concat(Object.keys(SCALES)).join('|') + '|a|point)';
const NUM_RUN = new RegExp('\\b' + NUM_TOKEN + '(?:(?:[\\s-]+|\\s+and\\s+)' + NUM_TOKEN + ')*\\b', 'gi');
function runToNumber(run) {
  const parts = run.toLowerCase().split(/[\s-]+/).filter(w => w !== 'and');
  let total = 0, cur = 0, any = false, dec = null;
  for (const w of parts) {
    if (w === 'a') { cur = cur || 1; continue; }
    if (w === 'point') { dec = ''; continue; }
    if (dec !== null && !(w in SCALES)) { const d = /^\d$/.test(w) ? w : (NUM_WORDS[w] < 10 ? String(NUM_WORDS[w]) : null); if (d === null) return null; dec += d; continue; }
    if (dec !== null) { cur += parseFloat('0.' + (dec || '0')); dec = null; }
    if (/^\d/.test(w)) { cur += parseFloat(w); any = true; }
    else if (w in NUM_WORDS) { cur += NUM_WORDS[w]; any = true; }
    else if (w in SCALES) { any = true; if (SCALES[w] === 100) cur = (cur || 1) * 100; else { total += (cur || 1) * SCALES[w]; cur = 0; } }
  }
  if (dec !== null) cur += parseFloat('0.' + (dec || '0'));
  return any ? total + cur : null;
}
const CURRENCY = { dollar: '$', dollars: '$', bucks: '$', pound: '£', pounds: '£', quid: '£', euro: '€', euros: '€' };
function fmt(n) { return n.toLocaleString('en-GB', { maximumFractionDigits: 2 }); }
function fixNumbers(t) {
  t = t
    .replace(/\b(\d{1,3})(?:,000| ?000| thousand) and (\d{1,3})\b/g, (m, a, b) => String(+a * 1000 + +b))
    .replace(/\b(\d{1,2})00 and (\d{1,2})\b/g, (m, a, b) => String(+a * 100 + +b))
    .replace(/\b(1[1-9]|20) ([1-9]\d)\b/g, (m, a, b) => a + b)   // years said in pairs: "19 86" -> 1986
    .replace(/\b(\d{1,3}),(\d{3})\b/g, (m, a, b) => (+a >= 1 && +a < 3) ? a + b : m);   // 2,004 -> 2004 (years)
  // Amounts of money: "two thousand dollars" / "2000 dollars" / "5 thousand pounds" -> $2,000 / £5,000
  t = t.replace(new RegExp('(' + NUM_RUN.source.slice(2, -2) + ')\\s+(dollars?|bucks|pounds?|quid|euros?)\\b', 'gi'), (m, run, cur) => {
    const n = runToNumber(run); if (n === null || (/^a$/i.test(run.trim()))) return m;
    return CURRENCY[cur.toLowerCase()] + fmt(n);
  });
  // "$2000" -> "$2,000"
  t = t.replace(/([$£€])(\d{4,})(?![\d,])/g, (m, c, d) => c + fmt(+d));
  return t;
}

// ---------- Deepgram ----------
function openDeepgram() {
  const params = new URLSearchParams({
    model: 'nova-3', language: 'en', smart_format: 'true', punctuate: 'true',
    interim_results: 'true', endpointing: '200', utterance_end_ms: '1000', mip_opt_out: 'true',
  });
  for (const t of keyterms()) params.append('keyterm', t);
  return new Promise((resolve, reject) => {
    const sock = new WebSocket('wss://' + DEEPGRAM_HOST + '/v1/listen?' + params, ['token', keys().dg]);
    let opened = false;
    sock.onopen = () => { opened = true; resolve(sock); };
    sock.onerror = () => { if (!opened) reject(new Error('Deepgram refused the connection. Check the Deepgram key under Setup, and the internet connection.')); };
    sock.onmessage = ev => {
      let m; try { m = JSON.parse(ev.data); } catch (_) { return; }
      if (m.type === 'Results') {
        const t = fixNumbers((m.channel && m.channel.alternatives && m.channel.alternatives[0] && m.channel.alternatives[0].transcript) || '');
        if (t && !chunkStartAt) chunkStartAt = performance.now();
        if (t) chip('chipDg', 'good', 'Hearing you');
        if (m.is_final) {
          lastFinalAt = performance.now();
          for (const out of chunker.addFinal(t, !!m.speech_final)) emitChunk(out);
        } else if (t) {
          const all = chunker.peek(t);
          showInterim(all); maybeDraft(all);
          if (liveMode()) toScreen({ type: 'live', phrase: livePhrase, text: all });
          if (t.trim().split(/\s+/).length >= FORCE_SPLIT_WORDS && performance.now() - lastFinalAt > 900 && sock.readyState === 1) {
            sock.send(JSON.stringify({ type: 'Finalize' })); lastFinalAt = performance.now();
          }
        }
      } else if (m.type === 'UtteranceEnd') {
        for (const out of chunker.flush()) emitChunk(out);
      }
    };
    sock.onclose = () => {
      if (!opened || sock !== ws) return;
      if (running) { for (const out of chunker.flush()) emitChunk(out); reconnect(); }
    };
  });
}
async function reconnect() {
  if (!running) return;
  reconnectAttempts++;
  chip('chipDg', 'warn', 'Reconnecting to Deepgram…');
  await new Promise(r => setTimeout(r, Math.min(5000, 500 * reconnectAttempts)));
  if (!running) return;
  try { stopRecorder(); ws = await openDeepgram(); startRecorder(); reconnectAttempts = 0; chip('chipDg', 'good', 'Listening'); }
  catch (e) { chip('chipDg', 'bad', e.message); reconnect(); }
}
function startRecorder() {
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'].find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
  recorder = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined);
  recorder.ondataavailable = e => { if (e.data && e.data.size > 0 && ws && ws.readyState === 1) ws.send(e.data); };
  recorder.start(100);
}
function stopRecorder() { try { if (recorder && recorder.state !== 'inactive') recorder.stop(); } catch (_) {} recorder = null; }

// ---------- start / stop ----------
async function start() {
  if (running || starting) return;
  msg('');
  if (!keysReady()) { $('setup').open = true; msg('Paste your Deepgram and Anthropic keys under Setup first.', 'err'); return; }
  starting = true; $('goBtn').disabled = true;
  try {
    chip('chipMic', '', 'Opening…');
    const chosen = $('mic').value;
    stream = await openMic();
    await listMics();   // device names are only visible once the microphone is allowed
    if ($('mic').value !== chosen) { stream.getTracks().forEach(t => t.stop()); stream = await openMic(); }
    chip('chipMic', 'good', micLabel());
    chunker = new SubtitleChunker();
    resetPipeline();
    warmUp();
    chip('chipDg', '', 'Connecting…');
    ws = await openDeepgram();
    running = true;
    startRecorder(); startMeter();
    chip('chipDg', 'good', 'Listening');
    keepAliveTimer = setInterval(() => { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'KeepAlive' })); }, 8000);
    sessionStart = Date.now();
    minuteTimer = setInterval(() => { $('mins').textContent = Math.floor((Date.now() - sessionStart) / 60000); }, 5000);
    $('goBtn').textContent = 'Stop subtitles'; $('goBtn').classList.add('on');
    document.title = '● ' + lang().label + ' · LA Live Subtitles';
    showOurLayer();
    if (!obs.ready) msg('Subtitles are running, but OBS is not connected, so they only show in the preview below.', 'err');
  } catch (e) {
    cleanup();
    if (e.name === 'NotAllowedError') { chip('chipMic', 'bad', 'Chrome blocked the microphone'); msg('Chrome was not allowed to use the microphone. Click the icon at the left of the address bar, allow the microphone, then press Start.', 'err'); }
    else if (/Deepgram/.test(e.message)) chip('chipDg', 'bad', e.message);
    else msg(e.message, 'err');
  } finally { starting = false; $('goBtn').disabled = false; }
}
function cleanup() {
  running = false;
  stopRecorder();
  const s = ws; ws = null;
  if (s) { try { if (s.readyState === 1) s.send(JSON.stringify({ type: 'CloseStream' })); s.close(); } catch (_) {} }
  if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
  if (audioCtx) { audioCtx.close().catch(() => {}); audioCtx = null; }
  clearInterval(meterTimer); clearInterval(keepAliveTimer); clearInterval(minuteTimer);
  $('meter').style.width = '0';
}
function stop(why) {
  if (chunker && running) for (const out of chunker.flush()) sendForTranslation(out);
  cleanup();
  $('goBtn').textContent = 'Start subtitles'; $('goBtn').classList.remove('on');
  document.title = 'LA Live Subtitles';
  refreshIdleChips();
  msg(why || 'Stopped.');
}
function refreshIdleChips() {
  if (running) return;
  chip('chipMic', '', 'Off');
  chip('chipDg', keys().dg ? '' : 'bad', keys().dg ? 'Off' : 'No Deepgram key (Setup)');
  chip('chipTr', keys().an ? '' : 'bad', keys().an ? 'Off' : 'No Anthropic key (Setup)');
}
$('goBtn').addEventListener('click', () => running ? stop() : start());
$('clearBtn').addEventListener('click', () => toScreen({ type: 'clear' }));
$('testBtn').addEventListener('click', async () => {
  if (!keys().an) { $('setup').open = true; msg('Paste your Anthropic key under Setup first.', 'err'); return; }
  chip('chipTr', '', 'Translating test…');
  try {
    const t0 = performance.now();
    const out = await translate('Loss aversion explains why a client feels the downgrade more than the upgrade.', lang(), true);
    toScreen({ type: 'caption', seq: 0, source: 'Test', text: out });
    chip('chipTr', 'good', 'Working: ' + lang().label + ', ' + ((performance.now() - t0) / 1000).toFixed(1) + ' s');
    msg(obs.ready ? 'Test sent. It should be on your OBS picture now.' : 'Translation works, but OBS is not connected, so it only shows in the preview.', obs.ready ? 'ok' : 'err');
  } catch (e) { chip('chipTr', 'bad', e.message); }
});
window.addEventListener('beforeunload', e => { if (running) { e.preventDefault(); e.returnValue = ''; } });
