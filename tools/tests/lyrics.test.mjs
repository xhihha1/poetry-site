// Drives headless Chrome over CDP: lyric search, importing lyrics, and both with no network.
// usage: node tools/tests/lyrics.test.mjs . [lyrics.json] [screenshot folder]
// (needs Google Chrome; starts its own server on 8768; run tools/build_offline_index.py first)
// Without a lyrics.json it imports a made-up one.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [SITE, LYRICS, SHOTS] = process.argv.slice(2);
const BASE = 'http://127.0.0.1:8768';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sample = LYRICS ? readFileSync(LYRICS, 'utf8') : JSON.stringify({ format: 'poetry-lyrics', version: 1, songs: {
  D_001: ['測試歌', [['一', '紅色氣球，飛上藍天。'], ['副歌', '<b>啦啦</b>啦！']]], D_178: ['有簡譜', [['一', '測試。']]], N_081: ['字數不合', [['一', '測試。']]] } });
const count = Object.keys(JSON.parse(sample).songs).length;

const server = spawn('python3', ['-m', 'http.server', '8768', '--bind', '127.0.0.1'], { cwd: SITE, stdio: 'ignore' });
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--remote-debugging-port=9335', '--no-first-run', '--no-default-browser-check', '--window-size=390,844',
  `--user-data-dir=${mkdtempSync(join(tmpdir(), 'chrome-lyrics-'))}`, 'about:blank'], { stdio: 'ignore' });

let ws, id = 0, failed = 0;
const pending = new Map();
const errors = [];
async function connect() {
  for (let i = 0; i < 50; i++) {
    try {
      const page = (await (await fetch('http://127.0.0.1:9335/json')).json()).find((t) => t.type === 'page');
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
const search = (q) => evaluate(`
  toSearchPage(); const f = document.getElementById('searchField'); f.value = ${JSON.stringify(q)}; await runSearch();
  return { info: document.getElementById('search-info').textContent, hits: [...document.querySelectorAll('.search-hit')].map(b => b.innerText),
    note: !document.getElementById('search-note').hidden };`);
const open = (book, num) => evaluate(`await openSong('${book}', ${num}); await new Promise(r => setTimeout(r, 500));
  return { imgs: document.querySelectorAll('#book-song img').length, text: document.getElementById('song-lyrics')?.innerText || null,
    last: document.getElementById('book-song').lastElementChild.id, html: document.querySelectorAll('#song-lyrics b').length,
    score: !!document.getElementById('song-score'), hint: !!document.querySelector('#song-score .search-note') };`);
const importFile = (text) => evaluate(`
  const dt = new DataTransfer(); dt.items.add(new File([${JSON.stringify(text)}], 'lyrics.json'));
  const input = document.getElementById('lyricsFile'); input.files = dt.files; input.dispatchEvent(new Event('change'));
  await new Promise(r => setTimeout(r, 800)); return document.getElementById('lyricsInfo').textContent;`);

try {
  await connect();
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });

  await go('/index.html');
  await evaluate(`await navigator.serviceWorker.ready; for (let i = 0; i < 50 && !navigator.serviceWorker.controller; i++) await new Promise(r => setTimeout(r, 100));`);
  let r = await search('神聖愛筵');
  check('search works without imported lyrics', r.hits.some((h) => h.includes('大本詩歌 178')) && r.note, r);
  r = await open('N', 81);
  check('簡譜 without lyrics still shows a playable score', r.score && r.text === null && r.hint, r);
  r = await open('D', 1);
  check('no lyrics text before importing', r.imgs > 0 && r.text === null, r);

  await go('/apps/offline.html');
  r = await importFile('{"hello":1}');
  check('wrong file refused', r.includes('不是歌詞檔'), r);
  r = await importFile(sample);
  check('lyrics imported', r.includes(`已匯入 ${count} 首`), r);
  await shot('import');
  r = await importFile('oops');
  const kept = await evaluate(`return Object.keys(await lyricsStore.load(ROOT)).length;`);
  check('wrong file keeps the old lyrics', kept === count, kept);

  await go('/index.html');
  r = await open('D', 1);
  check('lyrics shown under the image', r.imgs > 0 && !!r.text && r.last === 'song-lyrics' && r.html === 0, r);
  r = await open('D', 178);
  check('song with interactive score shows no second copy', r.score && r.text === null, r);

  if (LYRICS) {
    r = await evaluate(`const want = myLyrics.D_178[1].filter(s => s[0] !== '副歌').map(s => s[1]);
      const got = songScore.parse(scoreSong().source).verses.map(v => v.join(''));
      const han = t => songSearch.terms({ fold: {} }, t).join('');
      return { verses: got.length, same: want.every((t, i) => got[i].startsWith(han(t))) };`);
    check('imported lyrics win over the ones in the JSON', r.verses === 4 && r.same, r);
  }
  r = await open('N', 81);
  check('melody-only 簡譜 takes the imported lyrics', LYRICS ? r.score && r.text === null : r.score && !!r.text, r);
  if (LYRICS) {
    r = await evaluate(`const s = [...document.querySelectorAll('.sc-syl')].map(e => e.textContent).join('');
      document.querySelector('.sc-play').click(); await new Promise(r => setTimeout(r, 900));
      const lit = document.querySelectorAll('.sc-now').length; document.getElementById('song-score').scrollIntoView();
      return { all: s === songSearch.terms({ fold: {} }, myLyrics.N_081[1][0][1]).join(''), lit };`);
    check('every character sits under a note and lights up', r.all && r.lit === 2, r);
    await shot('score');
    await evaluate(`document.querySelector('.sc-play').click();`);
  }

  const phrase = await evaluate(`return songSearch.terms(searchIndex || (await loadSearchIndex(), searchIndex), myLyrics.D_001[1][0][1])[0].slice(0, 5);`);
  r = await search(phrase);
  check('search shows the matching line', r.hits.some((h) => h.includes('大本詩歌 1\n')) && !r.note, r);
  await shot('search');
  r = await evaluate(`[...document.querySelectorAll('.search-hit')].find(b => b.innerText.startsWith('大本詩歌 1\\n')).click();
    await new Promise(r => setTimeout(r, 1200));
    document.getElementById('song-lyrics').scrollIntoView();
    return { url: location.search, mark: document.querySelector('#song-lyrics mark')?.textContent };`);
  check('result opens the song with the words marked', r.url === '?song=D_001' && !!r.mark, r);
  await shot('song');

  // no network from here on
  server.kill();
  await sleep(400);
  await go('/index.html');
  r = await search('神聖愛筵 福杯');
  check('offline: search', LYRICS ? r.hits.some((h) => h.includes('178')) : !r.info.includes('讀不到'), r);
  r = await open('D', 1);
  check('offline: viewed song with lyrics', r.imgs > 0 && !!r.text, r);
  await go('/apps/offline.html');
  r = await evaluate(`window.confirm = () => true; document.getElementById('removeLyrics').click();
    await new Promise(r => setTimeout(r, 400)); return { has: await caches.has('my-lyrics'), info: document.getElementById('lyricsInfo').textContent };`);
  check('lyrics can be deleted', !r.has && r.info === '還沒匯入。', r);
  check('no page errors', errors.length === 0, errors);
} catch (e) {
  failed++;
  console.log('ERROR', e.message);
} finally {
  chrome.kill();
  server.kill();
  process.exit(failed ? 1 : 0);
}
