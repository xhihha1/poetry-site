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
// 新詩紅本 and 藍本 have no lyrics text: jianpu_ocr.py compared each note with the characters
// printed under it instead, and whatever it reported was looked at by eye.
const titles = JSON.parse(read('tools/jianpu_titles.json'));

// Notes compared with the image one by one: the lyrics text itself drops characters, writes a
// repeated line once, or splits a slurred syllable differently, so its count proves nothing.
const checkedByEye = new Set(['D_068', 'D_331', 'D_735', 'N_028', 'N_042', 'N_043', 'N_044', 'N_045',
  'N_053', 'N_056', 'N_059', 'N_119',
  // every character printed in the image stands under its own note (jianpu_ocr.py's align_check),
  // only the downloaded text differs
  'B_0020', 'B_0035', 'B_0114', 'B_0136', 'B_0137', 'B_0140', 'B_0141', 'B_0146', 'B_0150',
  'B_0205', 'B_0211', 'B_0219', 'B_0220', 'B_0222', 'B_0223', 'B_0254', 'B_0306', 'B_0334',
  'B_0335', 'B_0337', 'B_0340', 'B_0341', 'B_0342', 'B_0346', 'B_0420', 'B_0436', 'B_0441',
  'B_0449', 'B_0452', 'B_0459', 'B_0460', 'B_0461', 'B_0463', 'B_0464', 'B_0466', 'B_0467',
  'B_0469', 'B_0470', 'B_0502', 'B_0530', 'B_0531', 'B_0534', 'B_0539', 'B_0540', 'B_0618',
  'B_0622', 'B_0623', 'B_0626', 'B_0728', 'B_0753', 'B_0755', 'B_0810', 'B_0821', 'B_0824',
  'B_0826', 'B_0835', 'B_0838', 'B_0839', 'B_0841', 'B_0845', 'B_0851', 'B_0856', 'B_0859',
  'B_0861', 'B_0862', 'B_0866', 'B_0867', 'B_0869', 'B_0873', 'B_0876', 'B_0907', 'B_0913',
  'B_0915', 'B_0916', 'B_0917', 'B_0919', 'B_0920', 'B_0921', 'B_0924', 'B_0925', 'B_0929',
  'B_0930', 'B_1005', 'D_043', 'D_047', 'D_051', 'D_090', 'D_139', 'D_209', 'D_261',
  'D_283', 'D_424', 'D_485', 'D_526', 'D_527', 'D_723', 'D_753', 'D_772', 'N_004',
  'N_006', 'N_011', 'N_015', 'N_017', 'N_061', 'N_066', 'N_111', 'N_127', 'N_129',
  // counted against the image: the text has part labels, an extra character, or the repeat written out
  'B_0104', 'B_0109', 'B_0243', 'B_0812', 'B_0313', 'B_0314', 'B_0423', 'B_0428', 'B_0456',
  'B_0468', 'B_0513', 'B_0527', 'B_0827', 'B_0926', 'D_027', 'D_712', 'N_072',
  // same; echo songs (two voices) hold the leading voice only, D.S. repeats are not in the text
  'B_0235', 'B_0308', 'B_0343', 'B_0601', 'B_0628', 'B_0815', 'B_0857', 'N_008', 'N_052']);

let written = 0, bad = 0, kept = 0;
const plain = [];
for (const [key, [k, time, tempo = 72]] of Object.entries(headers)) {
  const [book, num] = key.split('_');
  const file = path.join(root, 'jianpu', book, key + '.json');
  if (fs.existsSync(file)) { kept++; continue; }
  const [title, stanzas] = lyrics[key] || [titles[key], null];
  const number = String(+num);
  let notes = fs.readFileSync(path.join(dir, key + '.txt'), 'utf8').trim();
  for (const [from, to, all] of fixes[key] || []) {
    if (from === '') { notes = to; continue; }  // the whole song, copied from the image by hand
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
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!stanzas) {
    song.savedAt = new Date().toISOString();
    fs.writeFileSync(file, JSON.stringify(song) + '\n');
    written++;
    continue;
  }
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
