// Speed check for the Claude translation step. Run from the app folder:
//   node tools/bench.js [language] [rounds]
// Uses the Anthropic key saved in config.json (never printed). Costs a fraction of a cent.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const appdata = process.env.APPDATA ? path.join(process.env.APPDATA, 'LA Live Subtitles', 'config.json') : null;
let cfg = {};
for (const f of [path.join(root, 'config.json'), appdata]) {
  try { const c = JSON.parse(fs.readFileSync(f, 'utf8')); if (c.anthropicApiKey) { cfg = c; break; } } catch (_) {}
}
if (!cfg.anthropicApiKey) { console.log('No Anthropic key found in config.json.'); process.exit(1); }
const mod = require(path.join(root, 'node_modules', '@anthropic-ai', 'sdk'));
const Anthropic = mod.default || mod;
const client = new Anthropic({ apiKey: cfg.anthropicApiKey, maxRetries: 0 });
const model = cfg.claudeModel || 'claude-haiku-5-5';
const lang = process.argv[2] || 'French';
const rounds = Number(process.argv[3] || 6);

const pieces = [
  'Good morning everyone, and welcome back.',
  'Today we are looking at how clients make decisions',
  'when the price is not the main concern.',
  'Think about the last time you bought something expensive.',
  'What made you trust the person selling it to you?',
  'That feeling of trust is what we will unpick this morning.',
];
const system = 'You translate live spoken English into ' + lang + ' subtitles for a luxury-sector training class. ' +
  'Reply with the translation only. Keep it natural and concise.';

const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? Math.round(s[Math.floor(s.length / 2)]) : null; };

async function plain(text, history) {
  const t0 = performance.now();
  const r = await client.messages.create({
    model, max_tokens: 300, thinking: { type: 'disabled' }, output_config: { effort: 'low' },
    system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
    messages: [...history, { role: 'user', content: text }],
  });
  return { total: performance.now() - t0, out: r.content.map(b => b.text || '').join(''), usage: r.usage };
}
async function streamed(text, history) {
  const t0 = performance.now(); let first = null; let out = '';
  const s = client.messages.stream({
    model, max_tokens: 300, thinking: { type: 'disabled' }, output_config: { effort: 'low' },
    system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
    messages: [...history, { role: 'user', content: text }],
  });
  s.on('text', d => { if (first === null) first = performance.now() - t0; out += d; });
  await s.finalMessage();
  return { first, total: performance.now() - t0, out };
}

(async () => {
  console.log('Model ' + model + ', ' + lang + ', ' + rounds + ' rounds');
  // Network round trip: a request that fails fast at the API (no charge).
  const net = [];
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    try { await fetch('https://api.anthropic.com/v1/models', { headers: { 'anthropic-version': '2023-06-01' } }); } catch (_) {}
    net.push(performance.now() - t0);
  }
  console.log('Network round trip to Anthropic (ms): median ' + median(net.slice(1)) + ', all ' + net.map(Math.round).join(' '));
  await plain('Hello.', []); // warm the connection

  const res = { plainNoHist: [], plainHist: [], streamFirst: [], streamTotal: [] };
  for (let r = 0; r < rounds; r++) {
    const text = pieces[r % pieces.length];
    const hist = [];
    for (let k = 1; k <= 3; k++) { const p = pieces[(r + pieces.length - k) % pieces.length]; hist.unshift({ role: 'user', content: p }, { role: 'assistant', content: '(' + p + ')' }); }
    const a = await plain(text, []); res.plainNoHist.push(a.total);
    const b = await plain(text, hist); res.plainHist.push(b.total);
    const c = await streamed(text, hist); res.streamFirst.push(c.first); res.streamTotal.push(c.total);
    if (r === 0) console.log('Sample: "' + text + '" -> "' + c.out.trim() + '"; cache read tokens ' + (b.usage.cache_read_input_tokens || 0));
  }
  console.log('Whole reply, no history (ms): median ' + median(res.plainNoHist));
  console.log('Whole reply, 3 pieces history (ms): median ' + median(res.plainHist) + '  [what the app does now]');
  console.log('Streaming, first words (ms): median ' + median(res.streamFirst));
  console.log('Streaming, whole reply (ms): median ' + median(res.streamTotal));
})().catch(e => { console.log('Error: ' + (e.status || '') + ' ' + String(e.message).slice(0, 200)); process.exit(1); });
