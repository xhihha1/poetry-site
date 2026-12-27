// usage: node tools/tests/search.test.js   (uses the committed lyrics/search-index.json)
// Checks matching with the public index, then with made-up "imported" lyrics.
const assert = require('node:assert');
const songSearch = require('../../script/songSearch.js');
const raw = require('../../lyrics/search-index.json');
const index = songSearch.prepare(raw);
const keys = (q, lyrics) => songSearch.search(index, q, lyrics).map((r) => r.key);

assert.equal(raw.songs.length, new Set(raw.songs.map((s) => s[0])).size);
assert.ok(raw.songs.every((s) => s.length === 3 && s[1] && /^[A-Za-z0-9+/=]+$/.test(s[2])), 'title + hashes only');

// title, lyric words, punctuation and variants
assert.equal(keys('興起')[0], 'N_001');
assert.ok(keys('神聖愛筵').includes('D_178'), 'lyric phrase');
assert.deepEqual(keys('神聖，愛筵'), keys('神聖愛筵'), 'punctuation ignored');
assert.ok(keys('祢的救贖之死').includes('D_178') && keys('你的救贖之死').includes('D_178'), 'variants');
assert.ok(keys('愛筵 福杯').includes('D_178'), 'separate words');
// nothing typed / nothing found
assert.deepEqual(keys('  ，'), []);
assert.deepEqual(keys('量子電腦'), []);
// one wrong character still finds it, marked as near
const near = songSearch.search(index, '神聖愛筵何超越');
assert.ok(near.some((r) => r.key === 'D_178' && r.kind === 'near'));

// imported lyrics: exact order, snippet, single characters
const lyrics = { D_001: ['測試', [['一', '紅色氣球，飛上藍天。']]] };
const hit = songSearch.search(index, '氣球飛上', lyrics).find((r) => r.key === 'D_001');
assert.deepEqual(hit.snippet, ['紅色', '氣球，飛上', '藍天。']);
assert.ok(!keys('飛上氣球', lyrics).includes('D_001'));
assert.ok(keys('藍', lyrics).includes('D_001'));
console.log('search tests passed');
