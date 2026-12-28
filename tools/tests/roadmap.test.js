// usage: node tools/tests/roadmap.test.js
// Playing order of repeats, endings, Fine / D.C.; triplet lengths; and every song in jianpu/:
// its stored `measures` must equal what its `source` gives now.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const roadmap = require('../../script/jianpuRoadmap.js');
const songScore = require('../../script/songScore.js');

const parse = (music, lyrics = '') => songScore.parse('key: C\ntime: 4/4\n\n' + music + '\n' + lyrics);
const measures = (music) => roadmap.exportMeasures(parse(music).measures);
const sung = (music) => measures(music).map((m) => m.map((n) => n.n).join('')).join(' ');
const durs = (music) => measures(music).map((m) => m.map((n) => n.dur));

assert.equal(sung('1 | 2 | 3 ||'), '1 2 3');
assert.equal(sung('1 | 2 :| 3 ||'), '1 2 1 2 3', 'no |: = from the start');
assert.equal(sung('1 |: 2 | 3 :|: 4 :| 5 ||'), '1 2 3 2 3 4 4 5');
assert.equal(sung('|: 1 | [1. 2 :| [2. 3 ] | 4 ||'), '1 2 1 3 4');
assert.equal(sung('|: 1 | [1.2. 2 :| [3. 3 ||'), '1 2 1 2 1 3');
assert.equal(sung('|: 1 | [1.2. 2 :| |: [3. 3 | 4 :|'), '1 2 1 2 1 3 4 3 4', 'an ending that begins a repeat');
assert.equal(sung('1 | 2 Fine | 3 | D.C.'), '1 2 3 1 2');
assert.equal(sung('|: 1 | [1. 2 Fine :| [2. 3 ] | 4 | D.C.'), '1 2 1 3 4 1 2', 'at D.C. the ending with Fine');

assert.equal(sung('1 | 2 | 3 - Segno 4 | 5 Fine | 6 D.S. |'), '1 2 3 4 5 6 4 5', 'D.S. al Fine, Segno inside a bar');
assert.equal(sung('1 | Segno 2 | 3 Fine D.S. ||'), '1 2 3 2 3', 'D.S. and Fine at the same bar');
assert.equal(sung('1 | Segno 2 | [1.2. 3 Fine :| [3. 4 ] | 5 D.S. |'), '1 2 3 1 2 3 1 2 4 5 2 3', 'D.S. takes the ending with Fine');
assert.equal(sung('1 | Segno 2 | [1. 3 D.S. ] [2. 4 ] | 5 ||'), '1 2 3 2 4 5', 'D.S. without Fine goes on to the end');
assert.deepEqual(measures("1 | 1=F' 2 | 3").map((m) => m[0].key), [undefined, "F'", "F'"]);
assert.deepEqual(['C', 'F', "F'", 'Bb,', 'x'].map(roadmap.keyRoot), [60, 65, 77, 58, 60]);

assert.deepEqual(durs('{1_ 2_ 3_} {1 2 3} 5'), [[1 / 3, 1 / 3, 1 / 3, 2 / 3, 2 / 3, 2 / 3, 1].map((d) => Math.round(d * 1e6) / 1e6)]);
assert.deepEqual(durs('(3. {4__ 5__ 4__}) 3 1'), [[1.5, 0.166667, 0.166667, 0.166667, 1, 1]]);
assert.deepEqual(durs('1 - | [1. ~ 1 - :| [2. ~ 1 ||'), [[4], [], [3], []], 'a tie into either ending');

// lyrics: one syllable per printed note, or one per sung note, or the next verse at each repeat
assert.equal(songScore.plan(parse('|: 1 2 :| 3 ||', 'w1: 一二三')).each, false);
assert.equal(songScore.plan(parse('|: 1 2 :| 3 ||', 'w1: 一二三四五')).each, true);
assert.equal(songScore.plan(parse('|: 1 2 | 3 4 :|', 'w1: 一二三四\nw2: 五六七八\nw3: 九十百千')).items.length, 12);
const through = songScore.withLyrics({ source: 'key: C\n\n|: 1 | [1. 2 Fine :| [2. 3 ] | 4 | D.C.\n' }, [['一', '天地'], ['二', '日月'], ['三', '山河海']]);
assert.ok(through && through.source.includes('w1: 天地日月山河海'), 'stanzas sung straight through');

let songs = 0;
const root = path.join(__dirname, '../../jianpu');
for (const book of fs.readdirSync(root).filter((d) => d.length === 1)) {
  for (const file of fs.readdirSync(path.join(root, book)).filter((f) => f.endsWith('.json'))) {
    const song = JSON.parse(fs.readFileSync(path.join(root, book, file), 'utf8'));
    const now = roadmap.exportMeasures(songScore.parse(song.source).measures);
    const bare = (ms) => ms.map((m) => m.map((n) => [n.n, n.oct, n.acc || null, n.dur, n.key || null]));
    assert.deepEqual(bare(now), bare(song.measures), file);
    songs++;
  }
}
console.log('roadmap: all checks passed,', songs, 'songs');
