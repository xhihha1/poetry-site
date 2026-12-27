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
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = process.argv[2];
if (!dir) { console.error('usage: node tools/build_jianpu.mjs OCR_DIR'); process.exit(2); }
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const box = { window: {}, module: undefined };
vm.runInNewContext(read('script/songScore.js') + '\n;this.songScore = typeof songScore !== "undefined" ? songScore : window.songScore;', box);
const { songScore } = box;
const headers = JSON.parse(read('tools/jianpu_headers.json'));
const fixes = JSON.parse(read('tools/jianpu_fixes.json')); // misprints in the book itself
const lyrics = JSON.parse(read('lyrics-private/lyrics.json')).songs;

let written = 0, bad = 0, kept = 0;
const plain = [];
for (const [key, [k, time, tempo = 72]] of Object.entries(headers)) {
  const [book, num] = key.split('_');
  const file = path.join(root, 'jianpu', book, key + '.json');
  if (fs.existsSync(file)) { kept++; continue; }
  const [title, stanzas] = lyrics[key];
  const number = String(+num);
  let notes = fs.readFileSync(path.join(dir, key + '.txt'), 'utf8').trim();
  for (const [from, to] of fixes[key] || []) {
    if (notes.split(from).length !== 2) throw new Error(`${key}: "${from}" must occur once`);
    notes = notes.replace(from, to);
  }
  const source = `title: ${title}\nnumber: ${number}\nkey: ${k}\ntime: ${time}\ntempo: ${tempo}\n\n${notes}\n`;
  const song = { format: 'jianpu-editor', version: 1, book, title, number, key: k, time, tempo, source };
  const score = songScore.parse(source);
  song.measures = score.rows.filter((r) => r.type === 'music').flatMap((r) => r.measures).map((m) =>
    m.filter((c) => c.kind === 'note' && !c.tied).map(({ note: n }) =>
      ({ n: n.n, oct: n.oct, acc: n.acc || null, dur: n.dur, dot: !!n.dot })));
  // the first verse and chorus must fit; when only a later verse has more or fewer characters,
  // the song page shows the lyrics as plain text below the score instead of under the notes
  const chorus = stanzas.find((s) => s[0] === '副歌');
  if (!songScore.withLyrics(song, chorus ? [stanzas[0], chorus] : [stanzas[0]])) {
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
