// Playing order of a 簡譜: repeats, numbered endings, Fine / D.C., ties and triplets.
// Shared by songScore.js and both editors (pure functions, also runs under node).
//
//   |: … :|        play the part again (no |: means from the start, or after the last :|)
//   [1. … :| [2. … ]   endings; [1.2. is allowed; an ending stops at :| ] || |: or the next [
//   |: [3. …       an ending may itself begin a part that is repeated
//   Fine … D.C.    at D.C. go back to the start and stop at Fine (repeats not taken again)
//   Segno … D.S.   at D.S. go back to Segno instead (then to Fine, or on to the end)
//   1=F            key change from here on; 1=F' / 1=F, put it an octave higher / lower
//   {2_ 1_ 2_}     triplet: the notes inside last 2/3 of what they show
var jianpuRoadmap = (function () {
  var KEY_TO_MIDI = {
    C: 60, Db: 61, D: 62, Eb: 63, E: 64, F: 65,
    'F#': 66, Gb: 66, G: 67, Ab: 68, A: 69, Bb: 70, B: 71
  };

  // 'F' -> 65, "F'" -> 77
  function keyRoot(key) {
    var m = /^([A-G][#b]?)([',]*)$/.exec(key || '');
    var root = m && KEY_TO_MIDI[m[1]] != null ? KEY_TO_MIDI[m[1]] : 60;
    return root + (m ? 12 * (m[2].split("'").length - m[2].split(',').length) : 0);
  }

  function tokenize(line) {
    return line.replace(/:\|:/g, ':| |:').replace(/\|\|:/g, '|:')
      .replace(/(:\|\|?|\|:|\|\|?|\[(?:\d\.?)+|\])/g, ' $1 ').trim().split(/\s+/).filter(Boolean);
  }

  // 'bar' | 'final' | 'start' | 'end' | 'ending' | 'close' | 'fine' | 'dc' | 'ds' | 'segno' | 'key',
  // or null for notes etc.
  function markKind(tok) {
    if (tok === '|') return 'bar';
    if (tok === '||') return 'final';
    if (tok === '|:') return 'start';
    if (tok === ':|' || tok === ':||') return 'end';
    if (/^\[(\d\.?)+$/.test(tok)) return 'ending';
    if (tok === ']') return 'close';
    if (/^fine$/i.test(tok)) return 'fine';
    if (/^d\.?c\.?$/i.test(tok)) return 'dc';
    if (/^d\.?s\.?$/i.test(tok)) return 'ds';
    if (/^segno$/i.test(tok)) return 'segno';
    if (/^1=[A-G][#b]?[',]*$/.test(tok)) return 'key';
    return null;
  }

  // Outer marks of a note token: ( ) slur, { } triplet.
  function strip(tok) {
    var m = /^([({]*)(.*?)([)}]*)$/.exec(tok);
    return {
      core: m[2],
      slurStart: m[1].indexOf('(') >= 0, triStart: m[1].indexOf('{') >= 0,
      slurEnd: m[3].indexOf(')') >= 0, triEnd: m[3].indexOf('}') >= 0
    };
  }

  // rows: token arrays, one per line of music. Returns for each row its measures:
  //   { tokens: [{tok, ti}], marks: [{tok, ti, kind}], all: both in order,
  //     bar: kind that closed it or null, start, end, endings: [numbers]|null,
  //     endingStart, endingEnd, fine, dc, ds (dc is set too), segno, key: in force or null, keyStart }
  function scan(rows) {
    var start = false, ending = null, first = false, segno = false, key = null, keyStart = false, last = null;
    return rows.map(function (toks) {
      var ms = [], cur = null, pending = [];
      function open() {
        cur = { tokens: [], all: pending, bar: null, start: start, end: false, endings: ending,
          endingStart: first, endingEnd: false, fine: false, dc: false, ds: false,
          segno: segno, key: key, keyStart: keyStart };
        pending = [];
        start = first = segno = keyStart = false;
        ms.push(cur);
        last = cur;
      }
      toks.forEach(function (tok, ti) {
        var kind = markKind(tok), it = { tok: tok, ti: ti, kind: kind };
        if (!kind) {
          if (!cur) open();
          cur.tokens.push(it);
          cur.all.push(it);
          return;
        }
        if (kind === 'start' || kind === 'ending' || kind === 'segno' || kind === 'key') {
          if (cur) { cur.bar = 'split'; cur = null; }  // no barline of its own here
          pending.push(it);
          if (kind === 'segno') segno = true;
          else if (kind === 'key') { key = tok.slice(2); keyStart = true; }
          else if (kind === 'start') { start = true; ending = null; }
          else { ending = tok.match(/\d/g).map(Number); first = true; }
          return;
        }
        // the other marks belong to the measure they follow
        var m = cur || (pending.length ? null : last);
        if (cur || ms.length && !pending.length) ms[ms.length - 1].all.push(it);
        else pending.push(it);
        if (kind === 'fine' || kind === 'dc') { if (m) m[kind] = true; return; }
        if (kind === 'ds') { if (m) m.dc = m.ds = true; return; }
        if (kind === 'close') { if (m) m.endingEnd = true; ending = null; return; }
        if (m && cur) m.bar = kind;
        if (m && !cur && kind !== 'bar') m.bar = kind;
        if (kind === 'end' && m) m.end = true;
        if (kind !== 'bar') ending = null;
        cur = null;
      });
      if (pending.length) {
        if (ms.length) pending.forEach(function (it) { ms[ms.length - 1].all.push(it); });
        else ms.push({ tokens: [], all: pending, bar: null, empty: true });
      }
      return ms;
    });
  }

  // A measure cut in two by a repeat sign, an ending, a Segno or a key change may be short of beats.
  function cutByRepeat(ms, i) {
    var m = ms[i], next = ms[i + 1], prev = ms[i - 1];
    return !!(m.segno || m.ds || m.keyStart || next && (next.segno || next.keyStart) || m.start || m.end || m.endingStart || m.endingEnd || prev && (prev.end || prev.endingEnd) ||
      next && (next.start || next.endingStart));
  }

  function beats(m) { return m.cells.reduce(function (s, c) { return s + (c.dur || 0); }, 0); }

  // Where the first repeat begins if it covers the song from its start (a short pickup may
  // stand before |:), else -1.
  function openingRepeat(ms) {
    for (var i = 0; i < ms.length; i++) {
      if (ms[i].start && i > 0) return i === 1 && beats(ms[0]) <= 1 ? 1 : -1;
      if (ms[i].end) return 0;
    }
    return -1;
  }

  // ms: measures (from scan, all rows joined). Returns [{index, pass}] in playing order.
  // openingPasses: how often to play an opening repeat without endings (default 2).
  function order(ms, openingPasses) {
    var out = [], i = 0, begin = 0, pass = 1, dc = false, inEnding = false, guard = 0;
    var opening = openingPasses ? openingRepeat(ms) : -1;
    var entered = null;           // an ending that begins a repeated part: always taken inside it
    // the endings around measure k, up to the next part: [{numbers, fine}]
    function group(k) {
      var from = k, list = [];
      while (from > 0 && ms[from - 1].endings && !(ms[from].start && !ms[from].endingStart)) from--;
      for (; from < ms.length && ms[from].endings; from++) {
        if (!list.length || list[list.length - 1].numbers !== ms[from].endings) list.push({ numbers: ms[from].endings, fine: false });
        if (ms[from].fine) list[list.length - 1].fine = true;
      }
      return list;
    }
    function taken(k) {
      var numbers = ms[k].endings;
      if (numbers === entered) return true;
      if (!dc) return numbers.indexOf(pass) >= 0;
      var all = group(k), chosen = all.filter(function (e) { return e.fine; })[0] || all[all.length - 1];
      return chosen.numbers === numbers;
    }
    while (i < ms.length && guard++ < 5000) {
      var m = ms[i];
      if (!dc && inEnding && !m.endings) {
        if (!entered) { begin = i; pass = 1; }
        inEnding = false;
      }
      if (m.endings) {
        inEnding = true;
        if (!taken(i)) { i++; continue; }
      }
      if (!dc && m.start && begin !== i) { begin = i; pass = 1; entered = m.endings; }
      out.push({ index: i, pass: pass });
      if (dc && m.fine) break;
      if (m.dc && !dc) {
        dc = true;
        if (m.ds) {
          for (i = ms.length - 1; i > 0 && !ms[i].segno;) i--;
          continue;
        }
        // a pickup is not sung again when this measure already holds it
        i = ms[1] && beats(ms[0]) < beats(ms[1]) && beats(m) >= beats(ms[1]) ? 1 : 0;
        continue;
      }
      if (m.end && !dc) {
        var again = m.endings && m.endings !== entered
          ? group(i).some(function (e) { return e.numbers.indexOf(pass + 1) >= 0; })
          : pass < (begin === opening ? openingPasses : 2);
        if (again) {
          pass++;
          i = begin;
          inEnding = !!entered;
          continue;
        }
        if (!m.endings || m.endings === entered) { begin = i + 1; pass = 1; entered = null; }
      }
      i++;
    }
    return out;
  }

  // The notes as they sound. Measures need cells: {kind: 'note'|'rest'|'dash'|'error', n, acc,
  // oct, dur (its own), dot, tied}. Returns one array per played measure of
  // {cell, cells, n, acc, oct, dot, dur, index (measure), pass}; dashes and ties are merged
  // into the note they extend, following the playing order (so into either ending).
  // linear: as written, repeats ignored.
  function sequence(ms, openingPasses, linear) {
    var last = null;
    var played = linear ? ms.map(function (m, i) { return { index: i, pass: 1 }; }) : order(ms, openingPasses);
    return played.map(function (o) {
      var group = [];
      ms[o.index].cells.forEach(function (c) {
        if (c.kind === 'dash') {
          if (last) { last.dur += c.dur; last.cells.push(c); }
          return;
        }
        if (c.tied && last && last.n && last.n === c.n && last.acc === c.acc && last.oct === c.oct) {
          last.dur += c.dur;
          last.cells.push(c);
          return;
        }
        last = { cell: c, cells: [c], n: c.kind === 'note' ? c.n : 0, acc: c.acc || null, oct: c.oct || 0,
          dot: !!c.dot, dur: c.dur, index: o.index, pass: o.pass, key: ms[o.index].key || null };
        group.push(last);
      });
      return group;
    });
  }

  // The JSON's `measures`: what jianpuPlayer plays, repeats written out.
  function exportMeasures(ms) {
    return sequence(ms).map(function (g) {
      return g.map(function (p) {
        var note = { n: p.n, oct: p.oct, acc: p.acc, dur: Math.round(p.dur * 1e6) / 1e6, dot: p.dot };
        if (p.key) note.key = p.key;
        return note;
      });
    });
  }

  return { keyRoot: keyRoot, tokenize: tokenize, markKind: markKind, strip: strip, scan: scan, order: order, cutByRepeat: cutByRepeat,
    sequence: sequence, openingRepeat: openingRepeat, exportMeasures: exportMeasures };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = jianpuRoadmap;
