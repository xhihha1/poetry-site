// Interactive 簡譜 + lyrics under a song page. Reads the editor `source` text of a
// song JSON (same syntax as SPEC.md) plus lyric lines:
//
//   w1: 第一節的歌詞……
//   w2: 第二節的歌詞……
//
// Each Chinese character (or space-separated ASCII word) goes under one note; notes
// inside a slur ( … ) after the first and rests get no syllable, `_` leaves a note
// empty. A verse shorter than the melody borrows the rest from w1, so a chorus
// only needs typing once. Playback highlights the note and syllable, and tapping
// either one plays from there.
var songScore = (function () {
  var roadmap = typeof jianpuRoadmap !== 'undefined' ? jianpuRoadmap : require('./jianpuRoadmap.js');
  var HEADER = /^(title|number|key|time|tempo)\s*:\s*(.*)$/i;
  var LYRIC = /^w(\d*)\s*[:：]\s*(.*)$/i;
  var PUNCT = /[\s，。、；：！？「」『』（）《》〈〉〔〕…—～．☆,.;:!?"'`()\[\]\-]/;
  var ACC = { '#': '♯', b: '♭', n: '♮' };

  function parseToken(tok) {
    var s = tok;
    var marks = roadmap.strip(s);
    var m = /^([#bn])?([0-7])([',._=]*)$/.exec(marks.core);
    if (!m) return null;
    var up = 0, down = 0, dot = false, under = 0, sixteen = false;
    for (var i = 0; i < m[3].length; i++) {
      var ch = m[3].charAt(i);
      if (ch === "'") up++;
      else if (ch === ',') down++;
      else if (ch === '.') dot = true;
      else if (ch === '_') under++;
      else if (ch === '=') sixteen = true;
    }
    var n = parseInt(m[2], 10);
    var base = (sixteen || under >= 2) ? 0.25 : under === 1 ? 0.5 : 1;
    return {
      n: n, acc: n === 0 ? null : (m[1] || null), oct: n === 0 ? 0 : up - down,
      dur: dot ? base * 1.5 : base, dot: dot, lines: sixteen ? 2 : Math.min(under, 2),
      slurStart: marks.slurStart, slurEnd: marks.slurEnd, triStart: marks.triStart, triEnd: marks.triEnd
    };
  }

  function splitLyric(text) {
    var out = [];
    var word = '';
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (/[A-Za-z0-9']/.test(ch)) { word += ch; continue; }
      if (/[A-Za-z0-9]/.test(word)) out.push(word);
      word = '';
      if (ch === '_') out.push('');
      else if (!PUNCT.test(ch)) out.push(ch);
    }
    if (/[A-Za-z0-9]/.test(word)) out.push(word);
    return out;
  }

  // source text -> { header, rows, notes, slots, verses }
  //   rows:  [{type:'label', text} | {type:'music', measures: [measure]}], measures as in
  //          jianpuRoadmap.scan plus cells: {kind:'note'|'rest'|'dash', note?, dur, tied?}
  //   notes: every sounding note/rest as written (repeats once)
  //   slots: indexes into notes that take a syllable
  //   measures: all measures, for jianpuRoadmap
  function parse(source) {
    var lines = source.replace(/\r\n/g, '\n').split('\n');
    var header = { key: 'C', time: '4/4', tempo: 72 };
    var i = 0;
    for (; i < lines.length; i++) {
      var hm = HEADER.exec(lines[i].trim());
      if (!hm) break;
      header[hm[1].toLowerCase()] = hm[1].toLowerCase() === 'tempo' ? (parseFloat(hm[2]) || 72) : hm[2].trim();
    }

    var rows = [];
    var notes = [];
    var verses = [];
    var last = null;
    var tie = false;
    var inSlur = false;

    var tri = false;
    var music = [];           // token arrays of the music rows
    for (; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      var lm = LYRIC.exec(line);
      if (lm) {
        var v = Math.max(1, parseInt(lm[1] || '1', 10)) - 1;
        verses[v] = (verses[v] || []).concat(splitLyric(lm[2]));
        continue;
      }
      if (line.charAt(0) === '#' && !/[0-9]/.test(line.charAt(1) || '')) {
        rows.push({ type: 'label', text: line.replace(/^#\s*/, '') });
        continue;
      }
      music.push(roadmap.tokenize(line));
      rows.push({ type: 'music', measures: null });
    }

    var scanned = roadmap.scan(music);
    rows.forEach(function (row) {
      if (row.type === 'label') { last = null; tie = false; return; }
      row.measures = scanned.shift().filter(function (m) { return m.tokens.length; });
      row.measures.forEach(function (m) {
        m.cells = [];
        m.tokens.forEach(function (it) {
          if (it.tok === '-') {
            if (last) { last.dur += 1; m.cells.push({ kind: 'dash', dur: 1 }); }
            return;
          }
          if (it.tok === '~') { tie = true; return; }
          var p = parseToken(it.tok);
          if (!p) return;
          if (p.triStart) tri = true;
          p.tri = tri;
          if (tri) p.dur *= 2 / 3;
          if (p.triEnd) tri = false;
          var cell = { kind: p.n === 0 ? 'rest' : 'note', note: p, n: p.n, acc: p.acc, oct: p.oct, dur: p.dur, dot: p.dot, tied: tie };
          var same = last && last.n === p.n && last.acc === p.acc && last.oct === p.oct;
          // a tie into a later ending comes from before the first one, not from the note printed last
          if (tie && p.n !== 0 && (same || m.endingStart && !m.cells.length)) {
            if (same && !m.endingStart) last.dur += p.dur;
            p.index = last ? last.index : 0;
          } else {
            cell.tied = false;
            p.slurCont = inSlur && !p.slurStart;
            p.index = notes.length;
            notes.push(p);
            last = p;
          }
          m.cells.push(cell);
          if (p.slurStart) inSlur = true;
          if (p.slurEnd) inSlur = false;
          tie = false;
        });
      });
    });
    var measures = rows.reduce(function (all, r) { return r.type === 'music' ? all.concat(r.measures) : all; }, []);

    var slots = [];
    notes.forEach(function (n) {
      if (n.n !== 0 && !n.slurCont) { n.slot = slots.length; slots.push(n.index); }
    });
    return { header: header, rows: rows, notes: notes, slots: slots, measures: measures, verses: verses.filter(Boolean) };
  }

  // What to play, and which syllable each sounding note takes. Lyrics fit the notes in one of
  // two ways: one syllable per printed note, or (each: true) one per sung note, when the text
  // writes a repeated part out twice. In the first case a repeat that starts with the song
  // and has several verses means "sing the next verse" (byVerse).
  function plan(score) {
    var counted = [], seen = {}, total = 0;
    function read(openingPasses) {
      counted = [];
      seen = {};
      total = 0;
      roadmap.sequence(score.measures, openingPasses).forEach(function (g) {
        g.forEach(function (p) {
          var note = score.notes[p.cell.note.index];
          var occ = seen[note.index] = (seen[note.index] || 0) + 1;
          var item = { n: p.n, acc: p.acc, oct: p.oct, dot: p.dot, dur: p.dur, key: p.key, index: note.index, pass: p.pass, occ: occ - 1, measure: p.index };
          if (note.slot !== undefined && !p.cell.tied) item.sung = total++;
          counted.push(item);
        });
      });
    }
    read();
    var size = score.verses[0] ? score.verses[0].length : 0;
    var each = total !== score.slots.length && size === total;
    var opening = roadmap.openingRepeat(score.measures);
    var numbered = score.measures.reduce(function (n, m) { return Math.max.apply(null, [n].concat(m.endings || [])); }, 0);
    var byVerse = !each && score.verses.length > 1 && opening >= 0 && (!numbered || numbered === score.verses.length);
    if (byVerse) read(score.verses.length);
    return { items: counted, sungCount: total, each: each, byVerse: byVerse, opening: opening };
  }

  function hasLyrics(song) {
    return !!(song && typeof song.source === 'string' && /^\s*w\d*\s*[:：]/im.test(song.source));
  }

  // A copy of `song` with lyric lines made from lyrics imported on this device
  // ([[label, text], ...], chorus labelled 副歌), replacing any lines it came with; null
  // when the characters don't fit the notes one to one.
  function withLyrics(song, stanzas) {
    if (!song || typeof song.source !== 'string' || !stanzas) return null;
    var isChorus = function (s) { return s[0] === '副歌'; };
    var chorus = stanzas.filter(isChorus)[0];
    var verses = stanzas.filter(function (s) { return !isChorus(s); }).map(function (s) { return s[1]; });
    if (!verses.length) return null;
    var score = parse(song.source);
    // a song sung straight through, its stanzas following the repeats: one long verse
    var all = verses.join('');
    if (verses.length > 1 && !chorus && splitLyric(all).length === plan(score).sungCount) verses = [all];
    var size = splitLyric(verses[0]).length;
    if (verses.some(function (v) { return splitLyric(v).length !== size; })) return null;
    if (chorus) verses[0] += chorus[1];
    size = splitLyric(verses[0]).length;
    if (size !== score.slots.length && size !== plan(score).sungCount) return null;
    return Object.assign({}, song, {
      source: song.source.replace(/^\s*w\d*\s*[:：].*$/gim, '') + '\n' + verses.map(function (v, i) { return 'w' + (i + 1) + ': ' + v; }).join('\n') + '\n'
    });
  }

  // syllable at position `at` of verse v, and whether it was borrowed from verse 1
  function syllable(score, v, at) {
    var own = score.verses[v] || [];
    if (at < own.length) return { text: own[at], own: true };
    return { text: (score.verses[0] || [])[at] || '', own: false };
  }

  function noteHtml(n) {
    var dotsUp = n.oct > 0 ? '•'.repeat(n.oct) : '';
    var dotsDown = n.oct < 0 ? '•'.repeat(-n.oct) : '';
    return '<span class="sc-oct">' + dotsUp + '</span>' +
      '<span class="sc-num sc-u' + n.lines + '">' + (n.acc ? '<small>' + ACC[n.acc] + '</small>' : '') + n.n +
      (n.dot ? '<b>·</b>' : '') + '</span>' +
      '<span class="sc-oct">' + dotsDown + '</span>';
  }

  // Render into `container`; returns nothing. `player` is jianpuPlayer.
  function render(container, song, player) {
    var score = parse(song.source);
    var verseCount = Math.max(1, score.verses.length);
    var playing = plan(score);
    var items = playing.items;
    var playSong = { key: score.header.key, time: score.header.time, tempo: song.tempo || score.header.tempo,
      measures: [items] };
    var noteEls = [];          // note index -> element
    var sylEls = [];           // verse -> syllable position -> element
    for (var v = 0; v < verseCount; v++) sylEls.push([]);
    // syllable positions of each note: one, or one per time it is sung
    var positions = [];
    items.forEach(function (it) {
      if (it.sung === undefined) return;
      var list = positions[it.index] = positions[it.index] || [];
      if (playing.each) list.push(it.sung);
      else if (!list.length) list.push(score.notes[it.index].slot);
    });
    // where to start for a note: the first time it sounds (in that verse / that time round)
    function find(index, verse, time) {
      var hit = -1;
      items.forEach(function (it, k) {
        if (it.index !== index) return;
        if (hit < 0 || playing.byVerse && it.pass === verse + 1 && items[hit].pass !== verse + 1 || it.occ === time) hit = k;
      });
      return Math.max(hit, 0);
    }
    var current = { verse: 0, playing: false, el: [] };

    container.innerHTML = '';
    container.className = 'song-score';

    var bar = document.createElement('div');
    bar.className = 'sc-bar';
    var playBtn = document.createElement('button');
    playBtn.className = 'sc-play';
    playBtn.textContent = '▶ 播放';
    bar.appendChild(playBtn);
    var verseBtns = [];
    for (var vb = 0; vb < verseCount && verseCount > 1; vb++) {
      (function (v) {
        var b = document.createElement('button');
        b.className = 'sc-verse';
        b.textContent = '第' + (v + 1) + '節';
        b.addEventListener('click', function () { selectVerse(v); if (current.playing) start(v, first(v)); });
        verseBtns.push(b);
        bar.appendChild(b);
      })(vb);
    }
    var hint = document.createElement('span');
    hint.className = 'sc-hint';
    hint.textContent = score.verses.length ? '點歌詞或音符可從那裡開始' : '點音符可從那裡開始';
    bar.appendChild(hint);
    container.appendChild(bar);

    var sheet = document.createElement('div');
    sheet.className = 'sc-sheet';
    container.appendChild(sheet);

    score.rows.forEach(function (row) {
      if (row.type === 'label') {
        var label = document.createElement('div');
        label.className = 'sc-label';
        label.textContent = row.text;
        sheet.appendChild(label);
        return;
      }
      var triplet = [];
      // the lyric lines this row needs: verses that have their own words here, and the words
      // of the second time round where they differ from the first
      var lyricLines = [];
      for (var lv = 0; lv < verseCount; lv++) {
        for (var time = 0; time < 9; time++) {
          var needed = lv === 0 && time === 0, any = false;
          row.measures.forEach(function (m) {
            m.cells.forEach(function (c) {
              var at = c.note && !c.tied && positions[c.note.index];
              if (!at || at[time] === undefined) return;
              any = true;
              var s = syllable(score, lv, at[time]);
              if (s.own && (time === 0 || s.text !== syllable(score, lv, at[0]).text)) needed = true;
            });
          });
          if (needed) lyricLines.push({ verse: lv, time: time });
          if (!any) break;
        }
      }
      var rowEl = document.createElement('div');
      rowEl.className = 'sc-row';
      row.measures.forEach(function (m) {
        var mEl = document.createElement('div');
        mEl.className = 'sc-measure' + (m.start ? ' sc-start' : '') + (m.end ? ' sc-end' : '') +
          (m.bar === 'final' ? ' sc-final' : m.bar === 'split' ? ' sc-split' : '') + (m.endings ? ' sc-ending' : '') + (m.endingStart ? ' sc-ending-first' : '');
        var above = (m.endingStart ? m.endings.join('.') + '.' : '') + (m.segno ? ' Segno' : '') + (m.keyStart ? ' 1=' + m.key.replace('b', '♭').replace('#', '♯').replace(/[',]/g, '') : '') +
          (m.fine ? ' Fine' : '') + (m.ds ? ' D.S.' : m.dc ? ' D.C.' : '');
        if (above) {
          var mark = document.createElement('span');
          mark.className = 'sc-mark';
          mark.textContent = above.trim();
          mEl.appendChild(mark);
        }
        m.cells.forEach(function (c) {
          var cell = document.createElement('div');
          cell.className = 'sc-cell';
          var head = document.createElement('div');
          head.className = 'sc-note';
          if (c.kind === 'dash') head.innerHTML = '<span class="sc-oct"></span><span class="sc-num">–</span><span class="sc-oct"></span>';
          else head.innerHTML = noteHtml(c.note);
          cell.appendChild(head);
          if (c.note && c.note.tri) cell.classList.add('sc-tri');
          if (c.note && c.note.triStart) { cell.classList.add('sc-tri-first'); triplet = []; }
          if (c.note && c.note.tri) triplet.push(cell);
          if (c.note && c.note.triEnd) {
            cell.classList.add('sc-tri-last');
            var three = document.createElement('i');
            three.className = 'sc-three';
            three.textContent = '3';
            triplet[triplet.length >> 1].appendChild(three);
          }
          var n = c.note && !c.tied ? c.note : null;
          if (n) {
            noteEls[n.index] = head;
            head.addEventListener('click', function () { start(current.verse, find(n.index, current.verse, 0)); });
          }
          lyricLines.forEach(function (ln) {
            var syl = document.createElement('div');
            syl.className = 'sc-syl';
            var at = n && positions[n.index] && positions[n.index][ln.time];
            if (at !== undefined && at !== null) {
              var s = syllable(score, ln.verse, at);
              // a borrowed line (chorus) is shown once, on the first verse's row
              if (s.own || ln.verse === 0) {
                syl.textContent = s.text;
                syl.addEventListener('click', function () { selectVerse(ln.verse); start(ln.verse, find(n.index, ln.verse, ln.time)); });
              }
              sylEls[ln.verse][at] = syl;
            }
            cell.appendChild(syl);
          });
          mEl.appendChild(cell);
        });
        rowEl.appendChild(mEl);
      });
      sheet.appendChild(rowEl);
    });

    function selectVerse(v) {
      current.verse = v;
      verseBtns.forEach(function (b, i) { b.classList.toggle('on', i === v); });
    }

    function clearHighlight() {
      current.el.forEach(function (el) { el.classList.remove('sc-now'); });
      current.el = [];
    }

    function highlight(k) {
      clearHighlight();
      var it = items[k];
      if (playing.byVerse && it.measure >= playing.opening && it.pass > current.verse + 1) selectVerse(it.pass - 1);
      var els = [noteEls[it.index]];
      // during a slur keep the syllable of the note that started it lit
      while (k > 0 && items[k].sung === undefined && score.notes[items[k].index].slurCont) k--;
      if (items[k].sung !== undefined && it.n !== 0) {
        var list = positions[items[k].index];
        var at = playing.each ? items[k].sung : list[0];
        var v = syllable(score, current.verse, at).own ? current.verse : 0;
        // the same words the second time round are shown once
        els.push(sylEls[v][at] || sylEls[v][list[0]]);
      }
      els.forEach(function (el) {
        if (!el) return;
        el.classList.add('sc-now');
        current.el.push(el);
      });
      if (els[0]) els[0].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }

    function setPlaying(on) {
      current.playing = on;
      playBtn.textContent = on ? '■ 停止' : '▶ 播放';
      playBtn.classList.toggle('playing', on);
    }

    // a verse sung on a repeat starts where that time round starts
    function first(verse) {
      if (!playing.byVerse || !verse) return 0;
      for (var k = 0; k < items.length; k++) if (items[k].pass === verse + 1) return k;
      return 0;
    }

    function start(verse, index) {
      selectVerse(verse);
      // play() first stops what was playing, which runs the old onEnd; mark playing after
      player.stop();
      setPlaying(true);
      player.play(playSong, {
        startIndex: index,
        onNote: highlight,
        onEnd: function (finished) {
          clearHighlight();
          setPlaying(false);
          // sing on through the remaining verses
          if (finished && !playing.byVerse && current.verse < verseCount - 1) start(current.verse + 1, 0);
        }
      });
    }

    playBtn.addEventListener('click', function () {
      if (current.playing) player.stop();
      else start(current.verse, first(current.verse));
    });
    selectVerse(0);
  }

  return { parse: parse, plan: plan, hasLyrics: hasLyrics, withLyrics: withLyrics, render: render };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = songScore;
