// Search songs by title or by words of the lyrics. No DOM; also runs under node.
//
// lyrics/search-index.json (made by tools/build_lyrics.py) holds each song's title and
// the hashed pairs of neighbouring characters in its lyrics. A phrase matches when all
// its pairs are present; the order is not checked, so a rare false hit is possible.
// When the lyrics themselves have been imported on this device (script/lyricsStore.js),
// pass them in: matches are then exact and come with a snippet.
var songSearch = (function () {
  function isHan(c) { return c >= '\u4e00' && c <= '\u9fff'; }

  function hash(a, b, bits) {
    var h = 0x811c9dc5;
    h = Math.imul(h ^ a.charCodeAt(0), 0x01000193) >>> 0;
    h = Math.imul(h ^ b.charCodeAt(0), 0x01000193) >>> 0;
    return (h ^ (h >>> bits)) & ((1 << bits) - 1);
  }

  function unpack(b64) {
    var bin = atob(b64);
    var out = new Set();
    var last = 0;
    var gap = 0;
    var shift = 0;
    for (var i = 0; i < bin.length; i++) {
      var byte = bin.charCodeAt(i);
      gap |= (byte & 127) << shift;
      shift += 7;
      if (byte < 128) { last += gap; out.add(last); gap = 0; shift = 0; }
    }
    return out;
  }

  // Han characters only, variants folded, with each one's position in `text`
  function fold(text, map) {
    var s = '';
    var at = [];
    for (var i = 0; i < text.length; i++) {
      var c = text.charAt(i);
      if (!isHan(c)) continue;
      s += map[c] || c;
      at.push(i);
    }
    return { s: s, at: at };
  }

  function prepare(raw) {
    return {
      bits: raw.bits,
      fold: raw.fold,
      songs: raw.songs.map(function (r) {
        return { key: r[0], title: r[1], t: fold(r[1], raw.fold).s, packed: r[2], pairs: null };
      })
    };
  }

  // spaces separate words that may be in different places; punctuation is ignored
  function terms(index, query) {
    return query.split(/\s+/).map(function (w) { return fold(w, index.fold).s; }).filter(Boolean);
  }

  // [start, end) of a folded term in the original text, or null
  function locate(index, text, term) {
    var f = fold(text, index.fold);
    var i = f.s.indexOf(term);
    return i < 0 ? null : [f.at[i], f.at[i + term.length - 1] + 1];
  }

  function snippet(index, stanzas, words) {
    for (var w = 0; w < words.length; w++) {
      for (var i = 0; i < stanzas.length; i++) {
        var text = stanzas[i][1];
        var r = locate(index, text, words[w]);
        if (!r) continue;
        var from = Math.max(0, r[0] - 10);
        var to = Math.min(text.length, r[1] + 16);
        return [(from ? '…' : '') + text.slice(from, r[0]), text.slice(r[0], r[1]),
          text.slice(r[1], to) + (to < text.length ? '…' : '')];
      }
    }
    return null;
  }

  // -> [{ key, title, kind: 'title'|'lyric'|'near', snippet }]; lyrics is optional
  // ({ key: [title, [[label, text]]] }). 'near' results appear only when nothing
  // matches completely, for half-remembered phrases.
  function search(index, query, lyrics) {
    var words = terms(index, query);
    if (!words.length) return [];
    var pairs = [];
    words.forEach(function (w) {
      for (var i = 0; i + 1 < w.length; i++) pairs.push(hash(w.charAt(i), w.charAt(i + 1), index.bits));
    });
    var joined = words.join('');
    var titles = [];
    var hits = [];
    var near = [];

    index.songs.forEach(function (song) {
      var own = lyrics && lyrics[song.key];
      if (!song.pairs) song.pairs = unpack(song.packed);
      var inTitle = words.filter(function (w) { return song.t.indexOf(w) >= 0; }).length;
      var all = words.every(function (w) {
        if (song.t.indexOf(w) >= 0) return true;
        if (own) return own[1].some(function (st) { return fold(st[1], index.fold).s.indexOf(w) >= 0; });
        if (w.length < 2) return false;
        for (var i = 0; i + 1 < w.length; i++) {
          if (!song.pairs.has(hash(w.charAt(i), w.charAt(i + 1), index.bits))) return false;
        }
        return true;
      });
      var res = { key: song.key, title: song.title, kind: 'lyric', snippet: own ? snippet(index, own[1], words) : null };
      if (all) {
        if (inTitle === words.length) {
          res.kind = 'title';
          res.rank = song.t === joined ? 0 : 1;
          titles.push(res);
        } else hits.push(res);
      } else if (pairs.length >= 3) {
        var found = pairs.filter(function (p) { return song.pairs.has(p); }).length / pairs.length;
        if (found >= 0.6) { res.kind = 'near'; res.rank = -found; near.push(res); }
      }
    });
    var byRank = function (a, b) { return a.rank - b.rank; };   // sort is stable: book order stays
    var full = titles.sort(byRank).concat(hits);
    return full.length ? full : near.sort(byRank).slice(0, 20);
  }

  return { prepare: prepare, search: search, terms: terms, locate: locate };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = songSearch;
