// Tiny relay for the LA live subtitles page.
// A Stream Deck key does GET /<topic>/publish?message=toggle ; the page listens on /<topic>/sse.
// Message format matches ntfy ({id, time, event:'message', message}) so the page code stays simple.
// Messages are kept in a small file per topic so it works even if the host runs several processes.
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const DIR = path.join(__dirname, 'data');
fs.mkdirSync(DIR, { recursive: true });
const TOPIC = /^[A-Za-z0-9_-]{12,64}$/;
const KEEP = 20;

function file(topic) { return path.join(DIR, topic + '.json'); }
function read(topic) { try { return JSON.parse(fs.readFileSync(file(topic), 'utf8')); } catch (_) { return []; } }

app.use((req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Cache-Control', 'no-store');
  next();
});

app.get('/', (req, res) => res.type('text').send('LA remote relay is running.'));

function publish(req, res) {
  const topic = req.params.topic;
  if (!TOPIC.test(topic)) return res.status(400).type('text').send('bad topic');
  const message = String(req.query.message || req.query.m || '').slice(0, 64);
  if (!message) return res.status(400).type('text').send('no message');
  const m = { id: crypto.randomBytes(6).toString('hex'), time: Math.floor(Date.now() / 1000), event: 'message', topic, message };
  const list = read(topic); list.push(m);
  fs.writeFileSync(file(topic), JSON.stringify(list.slice(-KEEP)));
  res.type('application/json').send(JSON.stringify(m));
}
app.get('/:topic/publish', publish);
app.post('/:topic/publish', publish);

// Short poll, as a fallback for the page if a proxy buffers SSE: /<topic>/poll?since=<id>
app.get('/:topic/poll', (req, res) => {
  const topic = req.params.topic;
  if (!TOPIC.test(topic)) return res.status(400).end();
  const list = read(topic);
  const i = list.findIndex(m => m.id === req.query.since);
  res.json(req.query.since ? (i >= 0 ? list.slice(i + 1) : list) : list.slice(-1).map(m => Object.assign({}, m, { event: 'last' })));
});

app.get('/:topic/sse', (req, res) => {
  const topic = req.params.topic;
  if (!TOPIC.test(topic)) return res.status(400).end();
  res.set({ 'Content-Type': 'text/event-stream', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  res.write(':' + ' '.repeat(2048) + '\n\n');            // push past any proxy buffer
  res.write('data: ' + JSON.stringify({ event: 'open', time: Math.floor(Date.now() / 1000) }) + '\n\n');
  let lastId = (read(topic).slice(-1)[0] || {}).id;
  let lastMtime = 0;
  const tick = setInterval(() => {
    let st; try { st = fs.statSync(file(topic)); } catch (_) { return; }
    if (st.mtimeMs === lastMtime) return;
    lastMtime = st.mtimeMs;
    const list = read(topic);
    const i = lastId ? list.findIndex(m => m.id === lastId) : -1;
    const fresh = i >= 0 ? list.slice(i + 1) : list.filter(m => Date.now() / 1000 - m.time < 30);
    for (const m of fresh) res.write('data: ' + JSON.stringify(m) + '\n\n');
    if (list.length) lastId = list[list.length - 1].id;
  }, 100);
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  req.on('close', () => { clearInterval(tick); clearInterval(ping); });
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log('relay on ' + port));
