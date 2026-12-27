// Turns the text jianpu_ocr.py read from the song images into song library JSON.
//
//   python3 tools/jianpu_ocr.py N all --out /tmp/ocr
//   node tools/build_jianpu.mjs /tmp/ocr
//
// Only songs listed in tools/jianpu_headers.json are written: { "N_003": [key, time, tempo?] },
// typed in from the header printed on the image (minor keys as their relative major, because
// the notation is la-based; the time is what the measures really hold; tempo counts the
// denominator, so x/8 songs get 144 and x/2 songs 54). Existing files are kept.
// Titles come from lyrics-private/lyrics.json; its text is only used as a check (one syllable
// per note) and is never written.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = process.argv[2];
if (!dir) { console.error('usage: node tools/build_jianpu.mjs OCR_DIR'); process.exit(2); }
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const require = createRequire(import.meta.url);
const roadmap = require('../script/jianpuRoadmap.js');
const songScore = require('../script/songScore.js');
const headers = JSON.parse(read('tools/jianpu_headers.json'));
const fixes = JSON.parse(read('tools/jianpu_fixes.json')); // misprints and slurs the book leaves out: [from, to] or [from, to, 'all']
const lyrics = JSON.parse(read('lyrics-private/lyrics.json')).songs;

// Notes compared with the image one by one: the lyrics text itself drops characters, writes a
// repeated line once, or splits a slurred syllable differently, so its count proves nothing.
const checkedByEye = new Set(['D_068', 'D_331', 'D_735', 'N_028', 'N_042', 'N_043', 'N_044', 'N_045',
  'N_053', 'N_056', 'N_059', 'N_119']);

let written = 0, bad = 0, kept = 0;
const plain = [];
for (const [key, [k, time, tempo = 72]] of Object.entries(headers)) {
  const [book, num] = key.split('_');
  const file = path.join(root, 'jianpu', book, key + '.json');
  if (fs.existsSync(file)) { kept++; continue; }
  const [title, stanzas] = lyrics[key];
  const number = String(+num);
  let notes = fs.readFileSync(path.join(dir, key + '.txt'), 'utf8').trim();
  for (const [from, to, all] of fixes[key] || []) {
    const times = notes.split(from).length - 1;
    if (all ? !times : times !== 1) throw new Error(`${key}: "${from}" occurs ${times} times`);
    notes = notes.replaceAll(from, () => to);
  }
  const source = `title: ${title}\nnumber: ${number}\nkey: ${k}\ntime: ${time}\ntempo: ${tempo}\n\n${notes}\n`;
  const song = { format: 'jianpu-editor', version: 1, book, title, number, key: k, time, tempo, source };
  const score = songScore.parse(source);
  song.measures = roadmap.exportMeasures(score.measures); // repeats written out
  // one whole verse (with the chorus) must fit; when other verses have more or fewer characters,
  // the song page shows the lyrics as plain text below the score instead of under the notes
  const chorus = stanzas.find((s) => s[0] === '副歌');
  const fits = songScore.withLyrics(song, stanzas) || stanzas.some((s) => s !== chorus &&
    songScore.withLyrics(song, chorus ? [s, chorus] : [s]));
  if (!fits && !checkedByEye.has(key)) {
    console.log(key, 'lyrics do not fit the notes: not written');
    bad++;
    continue;
  }
  if (!songScore.withLyrics(song, stanzas)) plain.push(key);
  song.savedAt = new Date().toISOString();
  fs.writeFileSync(file, JSON.stringify(song) + '\n');
  written++;
}
console.log(`${written} written, ${kept} already there, ${bad} refused; ${plain.length} with uneven verses (plain lyrics): ${plain.join(' ')}`);
process.exit(bad ? 1 : 0);
