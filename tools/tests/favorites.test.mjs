// Drives headless Chrome over CDP: starring songs of every book and opening them from the list.
// usage: node tools/tests/favorites.test.mjs . [screenshot folder]
// (needs Google Chrome; starts its own server on 8771)
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [SITE, SHOTS] = process.argv.slice(2);
const BASE = 'http://127.0.0.1:8771';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = spawn('python3', ['-m', 'http.server', '8771', '--bind', '127.0.0.1'], { cwd: SITE, stdio: 'ignore' });
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--remote-debugging-port=9338', '--no-first-run', '--no-default-browser-check', '--window-size=390,844',
  `--user-data-dir=${mkdtempSync(join(tmpdir(), 'chrome-favorites-'))}`, 'about:blank'], { stdio: 'ignore' });

let ws, id = 0, failed = 0;
const pending = new Map();
const errors = [];
async function connect() {
  for (let i = 0; i < 50; i++) {
    try {
      const page = (await (await fetch('http://127.0.0.1:9338/json')).json()).find((t) => t.type === 'page');
      ws = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise((r) => ws.addEventListener('open', r));
      ws.addEventListener('message', (m) => {
        const msg = JSON.parse(m.data);
        if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description);
        if (pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
      });
      return;
    } catch { await sleep(200); }
  }
  throw new Error('chrome did not start');
}
const send = (method, params = {}) => new Promise((r) => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
async function evaluate(expr) {
  const r = await send('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
  if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description);
  return r.result.result.value;
}
async function go(path) { await send('Page.navigate', { url: BASE + path }); await sleep(1500); }
async function shot(name) {
  if (SHOTS) writeFileSync(join(SHOTS, name + '.png'), Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64'));
}
function check(name, ok, detail) {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + JSON.stringify(detail)}`);
}
const open = (book, num) => evaluate(`await openSong('${book}', ${num}); await new Promise(r => setTimeout(r, 300)); return star();`);
const tap = () => evaluate(`document.getElementById('fav-btn').click(); await new Promise(r => setTimeout(r, 700)); return star();`);
const list = () => evaluate(`toBookPage(); return { rows: [...document.querySelectorAll('.fav-item')].map(b => b.textContent),
  shown: !document.getElementById('fav-wrap').hidden, star: star(),
  more: document.getElementById('fav-more').hidden ? null : document.getElementById('fav-more').textContent };`);
const load = async (path) => {
  await go(path);
  await evaluate(`window.star = () => { const b = document.getElementById('fav-btn'); return b.offsetWidth ? b.getAttribute('aria-pressed') : 'hidden'; };`);
};

try {
  await connect();
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });

  await load('/index.html');
  let r = await list();
  check('no list and no star before anything is starred', !r.shown && r.star === 'hidden', r);
  for (const [book, num] of [['D', 178], ['B', 1], ['N', 81], ['X', 1], ['L', 1]]) {
    const before = await open(book, num), after = await tap();
    check(`star ${book} ${num}`, before === 'false' && after === 'true', { before, after });
  }
  await shot('song');
  r = await list();
  check('five books listed, newest first', r.rows.length === 5 && r.rows[0].startsWith('新詩藍 1') && r.rows[4].startsWith('大本 178') && !r.more && r.star === 'hidden', r);
  check('titles shown, X and L too', r.rows[3] === '補充 1開口讚美' && r.rows[1] === '新詩紅 1歡迎你', r);
  await shot('list');

  await load('/index.html');
  r = await list();
  check('kept after reload', r.rows.length === 5, r);
  r = await evaluate(`document.querySelectorAll('.fav-item')[3].click(); await new Promise(r => setTimeout(r, 1200));
    return { url: location.search, star: star(), imgs: document.querySelectorAll('#book-song img').length };`);
  check('tapping a favorite opens it, starred', r.url === '?song=B_0001' && r.star === 'true' && r.imgs > 0, r);
  r = await tap();
  check('unstar', r === 'false' && (await list()).rows.length === 4, r);
  r = await open('D', 9999);
  check('no star on a missing song', r === 'hidden', r);

  await open('D', 2); await tap(); await open('D', 3); await tap();
  r = await list();
  check('long list is folded', r.rows.length === 5 && r.more === '顯示全部 6 首', r);
  r = await evaluate(`document.getElementById('fav-more').click(); return document.querySelectorAll('.fav-item').length;`);
  check('and unfolds', r === 6, r);

  await evaluate(`localStorage.setItem('poetry:favorites-v1', 'oops'); renderFavorites();`);
  r = await list();
  check('damaged data is ignored', !r.shown, r);
  check('no page errors', errors.length === 0, errors);
} finally {
  chrome.kill();
  server.kill();
  process.exit(failed ? 1 : 0);
}
