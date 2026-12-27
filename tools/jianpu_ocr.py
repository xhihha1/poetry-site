"""Read the melody off a song page image, on this computer (no AI, no network).

    python3 tools/jianpu_ocr.py N 81          one song: print the 簡譜 source text
    python3 tools/jianpu_ocr.py N all         every song: one line each with the checks
    python3 tools/jianpu_ocr.py N 1 5 --out DIR   also write N_001.txt ... into DIR

Needs: pip install numpy scipy pillow

The pages were typeset by one program, so everything sits at a fixed height relative
to the 24 px barlines; digits are matched against tools/jianpu_glyphs.json. Anything
that does not fit is reported, never guessed silently. Checks: every measure must fill
the time signature, and notes that take a syllable must match the lyrics
(lyrics-private/lyrics.json, if present).
"""
import argparse
import glob
import json
import os
import re
import sys

import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BOOKS = {'D': ('shi_ge', 3), 'B': ('bu_chong_ben', 4), 'N': ('xin_ge_song_yong', 3),
         'X': ('hong_ben', 3), 'L': ('lan_ben', 3)}
GLYPHS = os.path.join(ROOT, 'tools', 'jianpu_glyphs.json')
INK = 90            # darkness (0-255) that counts as ink
BAR = 24            # barline height


def load_page(path, scale=1.0):
    im = Image.open(path).convert('RGBA')
    page = Image.new('RGBA', im.size, 'white')
    page.alpha_composite(im)
    if scale != 1:
        page = page.resize((round(im.width * scale), round(im.height * scale)), Image.LANCZOS)
    rgb = np.asarray(page.convert('RGB')).astype(int)
    dark = 255 - rgb.mean(2)
    dark[rgb[..., 0] - rgb[..., 1] > 40] = 0        # chord names are magenta
    return dark


class Box:
    def __init__(self, s, y0=0):
        self.y0, self.y1 = s[0].start - y0, s[0].stop - y0
        self.x0, self.x1 = s[1].start, s[1].stop
        self.w, self.h = self.x1 - self.x0, self.y1 - self.y0
        self.cx = (self.x0 + self.x1) / 2

    def __repr__(self):
        return 'x%d-%d y%d-%d' % (self.x0, self.x1, self.y0, self.y1)


def boxes(dark):
    lab, _ = ndimage.label(dark > INK, np.ones((3, 3)))
    return [Box(s) for s in ndimage.find_objects(lab)]


def find_rows(all_boxes):
    """Tops of the note rows: where full-height barlines stand."""
    tops = sorted(b.y0 for b in all_boxes if b.w <= 5 and BAR - 1 <= b.h <= BAR + 1)
    rows = []
    for y in tops:
        if not rows or y - rows[-1][0] > 6:
            rows.append([y, 0])
        rows[-1][1] += 1
    return [y for y, _ in rows]


def patch(dark, x0, y1, w):
    """A digit's pixels, 13 rows up from its baseline, centred in 11 columns."""
    left = x0 - (11 - w) // 2
    p = dark[y1 - 13:y1, max(0, left):left + 11]
    return np.pad(p, ((0, 0), (0, 11 - p.shape[1])))


def ncc(a, b):
    a, b = a - a.mean(), b - b.mean()
    return float((a * b).sum() / (np.sqrt((a * a).sum() * (b * b).sum()) + 1e-9))


def page_rows(path):
    """[(dark, boxes, top)] for each note row, enlarged so its barlines are 24 px.
    Some songs, or some lines of a song, were set a little smaller."""
    pages = {}

    def page(scale):
        if scale not in pages:
            dark = load_page(path, scale)
            pages[scale] = (dark, boxes(dark))
        return pages[scale]

    groups = []                     # [top, barline heights]
    for b in sorted((b for b in page(1)[1] if b.w <= 5 and 19 <= b.h <= BAR + 1), key=lambda b: b.y0):
        if not groups or b.y0 - groups[-1][0] > 8:
            groups.append([b.y0, []])
        groups[-1][1].append((b.h, b.w))
    out = []
    for top, bars in groups:
        thin = [h for h, w in bars if w <= 2]
        if len(thin) < 2:
            continue                # a stroke in the lyrics, not a note row
        height = max(set(thin), key=lambda h: (thin.count(h), h))
        scale = 1 if height >= BAR - 1 else BAR / height
        dark, bs = page(scale)
        tops = [t for t in find_rows(bs) if abs(t - top * scale) <= 5]
        if tops:
            out.append((dark, bs, min(tops, key=lambda t: abs(t - top * scale))))
    return out


class Glyphs:
    def __init__(self):
        with open(GLYPHS) as f:
            data = json.load(f)
        self.items = [(d, np.array(p, float)) for d, p in data['digits']]
        self.accidentals = [(a, np.array(p, float)) for a, p in data['accidentals']]

    def accidental(self, dark, x0, y0):
        """-> ('#' | 'b' | 'n', score)"""
        p = dark[y0 - 1:y0 + 13, x0 - 1:x0 + 8].copy()
        p[9:, 6:] = 0               # the corner of the digit
        s, a = max((ncc(p, t), a) for a, t in self.accidentals)
        return a, s

    def read(self, p):
        """-> (digit, score, margin to the best other digit)"""
        best = {}
        for d, t in self.items:
            s = max(ncc(p[:, 1:-1], t[:, 1 + dx:t.shape[1] - 1 + dx]) for dx in (-1, 0, 1))
            best[d] = max(best.get(d, -1), s)
        order = sorted(best, key=best.get, reverse=True)
        return order[0], best[order[0]], best[order[0]] - (best[order[1]] if len(order) > 1 else 0)


def low_dot(dark, n, top, dots):
    """Is there a dot right under the digit or its underlines?"""
    y = n['base'] + 2 + 3 * n['lines']
    if any(abs(b.cx - n['x']) <= 2.5 and abs(b.y0 - y) <= (1.2 if n['lines'] < 2 else 2.2) for b in dots):
        return True
    # it may touch the top of a lyric character: look for the 2x2 spot itself
    y += top
    x = int(round(n['x']))
    for xx in (x - 1, x, x - 2):
        spot = dark[y:y + 2, xx:xx + 2]
        beside = np.concatenate([dark[y, xx - 4:xx - 1], dark[y, xx + 3:xx + 6]])
        if spot.min() > INK and beside.max() < 60 and dark[y - 1, xx:xx + 2].max() < 80:
            return True
    return False


def cusps(dark, a, top):
    """x positions where two arcs drawn as one component meet."""
    part = dark[top + a.y0:top + a.y1 + 1, a.x0:a.x1 + 1] > INK
    y = np.where(part.any(0), part.argmax(0), 0)
    found = []

    def split(lo, hi):
        for c in sorted(range(lo + 3, hi - 3), key=lambda c: -y[c]):
            if y[lo:c].min() <= y[c] - 3 and y[c + 1:hi].min() <= y[c] - 3:
                found.append(a.x0 + c)
                split(lo, c)
                split(c + 1, hi)
                return

    split(0, len(y))
    return sorted(found)


def carry(out, bars):
    """An accidental holds for the same note until the barline."""
    for i, n in enumerate(out):
        for m in reversed(out[:i]):
            if any(m['x'] < b.cx < n['x'] for b in bars):
                break
            if (m['n'], m['oct']) == (n['n'], n['oct']):
                if n['acc'] is None and m['acc'] in ('#', 'b'):
                    n['acc'] = m['acc']
                break


def read_row(dark, all_boxes, top, glyphs, problems, where):
    items = [b for b in all_boxes if top - 9 <= b.y0 and b.y1 <= top + 31 and b.x0 > 25]
    row = []
    for b in items:
        r = Box.__new__(Box)
        r.__dict__.update(b.__dict__)
        r.y0 -= top
        r.y1 -= top
        row.append(r)
    row.sort(key=lambda b: b.x0)
    # a label such as 副) set before the first note: the bracket is thin, but no barline
    label = [b for b in row if b.x1 <= 45 and b.w <= 4 and 13 <= b.h <= 18 and 4 <= b.y0 <= 8 and b.y1 >= 20]
    if label:
        row = [b for b in row if b.x0 > label[-1].x1]
    # a high 1 whose dot has run into the digit and a fermata above
    for b in list(row):
        if b.w <= 7 and 17 <= b.h <= 21 and -2 <= b.y0 <= 1 and 17 <= b.y1 <= 21:
            b.y0 = b.y1 - 15
            b.h = 15
        # any high digit whose dot has run into the end of an arc
        elif 8 <= b.w <= 11 and 18 <= b.h <= 20 and -1 <= b.y0 <= 1 and 18 <= b.y1 <= 20:
            b.y0 = b.y1 - 15
            b.h = 15

    notes, bars, dashes, lines, dots, arcs, threes, sharps, other = [], [], [], [], [], [], [], [], []
    for b in row:
        if b.h >= BAR - 4 and b.w <= 5 and -2 <= b.y0 <= 4:
            bars.append(b)
        elif 17 <= b.y1 <= 24 and 11 <= b.h <= 17 and 3 <= b.w <= 11:
            notes.append(b)
        elif 9 <= b.y0 and b.y1 <= 19 and b.h <= 3 and 5 <= b.w <= 13:
            dashes.append(b)
        elif 20 <= b.y0 <= 29 and b.h <= 3 and b.w >= 7:
            lines.append(b)
        elif b.w <= 3 and b.h <= 3:
            dots.append(b)
        elif b.y0 <= -2 and b.y1 <= 5 and b.h <= 9 and (b.w >= 9 or b.w >= 7 and b.h <= 4 and b.y0 >= -3):
            arcs.append(b)
        elif b.y0 == -1 and b.y1 <= 5 and b.h <= 6 and b.w >= 14:
            arcs.append(b)          # set a little lower
        elif b.y0 <= -4 and b.y1 <= -1 and 6 <= b.w <= 10 and 3 <= b.h <= 5 and \
                any(o.h >= 15 and 17 <= o.y1 <= 24 and o.w <= 11 and abs(o.cx - b.cx) <= 2 for o in row):
            continue                # a fermata over a high note, touching nothing
        elif b.y0 <= -4 and b.y1 <= 4 and 4 <= b.w <= 8 and 6 <= b.h <= 10:
            threes.append(b)
        elif b.y0 <= 3 and b.y1 <= 13 and 3 <= b.w <= 7 and 7 <= b.h <= 13:
            sharps.append(b)
        else:
            other.append(b)

    # a fermata (small arc with a dot in it) changes neither pitch nor counting
    fermatas = [a for a in arcs if a.w <= 10 and any(abs(d.cx - a.cx) <= 2 and a.y0 <= d.y0 <= a.y1 + 2 for d in dots)]
    # ... over a high 1 its dot may have run into the digit's own
    fermatas += [a for a in arcs if a not in fermatas and a.w <= 10 and any(n.h >= 15 and abs(n.cx - a.cx) <= 2 for n in notes)]
    arcs = [a for a in arcs if a not in fermatas]
    dots = [d for d in dots if not any(abs(d.cx - a.cx) <= 2 and a.y0 <= d.y0 <= a.y1 + 2 for a in fermatas)]

    # ... also when it has merged with the end of a slur, which then reaches past its note
    dots = [d for d in dots if not any(3 <= a.x1 - d.cx <= 7 and a.y0 <= d.y0 <= a.y1 + 2 and
                                       any(abs(n.cx - d.cx) <= 2 for n in notes) for a in arcs)]

    # the foot of a triplet's small 3 may be loose; it is no octave dot
    dots = [d for d in dots if not any(d.y1 <= t.y1 + 1 and t.x0 - 2 <= d.x0 and d.x1 <= t.x1 + 1 for t in threes)]

    out = []
    for b in notes:
        d, score, margin = glyphs.read(patch(dark, b.x0, b.y1 + top, b.w))
        if score < 0.75 and b.x0 <= 54 and any(c.x0 > b.x0 + 8 for c in notes):
            continue                # a stroke of a label such as 副)
        if score < 0.8 or margin < 0.05:
            problems.append('%s x%d: 數字不確定（%s，%.2f）' % (where, b.x0, d, score))
        n = {'n': d, 'oct': 0, 'acc': None, 'dur': 1.0, 'dot': False, 'lines': 0, 'dash': 0, 'x': b.cx,
             'x0': b.x0, 'x1': b.x1, 'base': b.y1, 'slur0': False, 'slur1': False, 'tie': False, 'tri': False}
        if b.h >= 15:
            n['oct'] += 1
        out.append(n)
    if not out:
        return None
    first_x = min(n['x0'] for n in out)     # what stands before it is a label, 副) or 1-4
    other = [b for b in other if b.x1 > first_x or b.x0 > 60]
    dots = [b for b in dots if b.x1 > first_x or b.x0 > 60 or
            any(0 < abs(r.cx - b.cx) < 9 for r in bars)]

    def nearest(x, limit, pool=out):
        c = min(pool, key=lambda n: abs(n['x'] - x), default=None)
        return c if c is not None and abs(c['x'] - x) <= limit else None

    for l in lines:
        for n in out:
            if l.x0 - 2 <= n['x'] <= l.x1 + 2 and 1 <= l.y0 - n['base'] <= 6:
                n['lines'] += 1
    repeat = []
    for b in dots:
        if b.y0 >= 19:
            continue                # low dots are looked up per note, below
        if b.y1 <= 8:
            if b.w * b.h < 2:
                continue            # the tip of an arc
            n = nearest(b.cx, 2.5)
            if n is not None and b.y0 >= 0:
                n['oct'] += 1
            elif b.y0 >= 0:
                problems.append('%s: 多出的點 %r' % (where, b))
        elif 12 <= b.y0 and b.y1 <= 18:
            prev = [n for n in out if n['x'] < b.x0]
            bar = [r for r in bars if (not prev or r.x0 > prev[-1]['x']) and r.x0 < b.x0]
            near_bar = [r for r in bars if abs(r.cx - b.cx) < 9]
            if near_bar and any(abs(o.cx - b.cx) < 2 and o is not b for o in dots if 5 <= o.y0 < 12):
                repeat.append(b)
            elif prev and not bar:
                prev[-1]['dot'] = True
            else:
                problems.append('%s: 多出的附點 %r' % (where, b))
        elif not any(abs(r.cx - b.cx) < 9 for r in bars):
            problems.append('%s: 多出的點 %r' % (where, b))
    for n in out:                   # under a high note it can only be the top of a character
        if n['oct'] <= 0 and low_dot(dark, n, top, dots):
            n['oct'] -= 1
    for b in dashes:
        prev = [n for n in out if n['x'] < b.x0]
        if prev:
            prev[-1]['dash'] += 1
        else:
            out[0].setdefault('lead', 0)
            out[0]['lead'] += 1     # a line that starts by holding the last note
    for b in sharps:
        n = min((n for n in out if -2 <= n['x0'] - b.x1 <= 5), key=lambda n: n['x0'], default=None)
        if n is None:
            problems.append('%s: 看不懂的記號 %r' % (where, b))
        else:
            n['acc'], score = glyphs.accidental(dark, b.x0, b.y0 + top)
            if score < 0.8:
                problems.append('%s x%d: 升降記號不確定（%s，%.2f）' % (where, b.x0, n['acc'], score))
            n['accbox'] = (b.x0, b.y0 + top, b.x1, b.y1 + top)

    # triplets: a small 3 sitting in the gap between two halves of an arc
    used = set()
    for t in threes:
        left = [a for a in arcs if -4 <= t.x0 - a.x1 <= 3]
        right = [a for a in arcs if -4 <= a.x0 - t.x1 <= 3]
        if not left or not right:
            problems.append('%s: 看不懂的記號 %r' % (where, t))
            continue
        used.update((id(left[0]), id(right[0])))
        joined = cusps(dark, left[0], top)
        if joined:                  # a slur or tie that runs into the triplet's arc
            slur, tri = Box.__new__(Box), Box.__new__(Box)
            for part in (slur, tri):
                part.__dict__.update(left[0].__dict__)
            slur.x1 = tri.x0 = joined[-1]
            arcs.append(slur)
            left = [tri]
        for n in out:
            if left[0].x0 - 6 <= n['x'] <= right[0].x1 + 6:
                n['tri'] = True
        group = [n for n in out if left[0].x0 - 6 <= n['x'] <= right[0].x1 + 6]
        if group:
            group[0]['tri0'] = group[-1]['tri1'] = True

    carry(out, bars)

    endings(dark, all_boxes, top, out, problems, where)

    left_edge = min(n['x0'] for n in out)
    right_edge = max([b.x1 for b in bars] + [n['x1'] for n in out])
    arcs_open = {'in': False, 'out': False}
    for a in arcs:
        if id(a) in used:
            continue
        first, last = nearest(a.x0, 9), nearest(a.x1, 9)
        inside = [n for n in out if a.x0 - 4 <= n['x'] <= a.x1 + 4]
        if last is None and inside and a.x1 >= right_edge - 14:
            inside[0]['slur0'] = True
            arcs_open['out'] = True
        elif first is None and inside and a.x0 <= left_edge + 4 or (inside and first is last and a.x0 < first['x']):
            inside[-1]['slur1'] = True
            arcs_open['in'] = True
        elif first is None or last is None or first is last:
            problems.append('%s: 弧線兩端對不到音 %r' % (where, a))
        elif len({pitch(n) for n in out[out.index(first):out.index(last) + 1]}) == 1:
            for n in out[out.index(first) + 1:out.index(last) + 1]:
                n['tie'] = True     # equal neighbours; a longer slur may start here too
        else:
            # two arcs may meet over a note: a joined pair of equal pitches is a tie
            ends = [first] + [nearest(x, 9) for x in cusps(dark, a, top)] + [last]
            slurred = []
            for m, n in zip(ends, ends[1:]):
                if m and n and out.index(n) == out.index(m) + 1 and pitch(m) == pitch(n):
                    n['tie'] = True
                else:
                    slurred += [m or first, n or last]
            if slurred:
                slurred[0]['slur0'] = slurred[-1]['slur1'] = True
    for b in other:
        if b.w <= 8 and b.h <= 4 and -3 <= b.y0 and b.y1 <= 3 and \
                any(min(abs(b.x1 - a.x0), abs(b.x0 - a.x1), abs(b.x0 - a.x0), abs(b.x1 - a.x1)) <= 4 for a in arcs):
            continue                # the loose tip of an arc
        if 3 <= b.w <= 6 and 3 <= b.h <= 6 and 3 <= b.y0 <= 6:      # the bowl of a flat, its stem too pale
            n = min((n for n in out if 0 <= n['x0'] - b.x1 <= 6), key=lambda n: n['x0'], default=None)
            tries = [glyphs.accidental(dark, b.x0 + dx, b.y0 + top + dy) for dx in (-2, -1, 0, 1) for dy in range(-8, -2)]
            a, score = max(tries, key=lambda t: t[1])
            if n is not None and a == 'b' and score >= 0.6:
                n['acc'] = 'b'
                carry(out, bars)
                continue
        if b.y0 >= 20 or b.y1 <= 2 and b.h <= 2:
            continue                # tops of the lyrics
        problems.append('%s: 看不懂的記號 %r' % (where, b))

    for n in out:
        n['dur'] = {0: 1.0, 1: 0.5, 2: 0.25}.get(n['lines'], 0.125) * (1.5 if n['dot'] else 1)
        if n['tri']:
            n['dur'] *= 2 / 3
        n['dur'] += n['dash']
    # merge the thin + thick pair of a double bar
    marks = []
    for b in sorted(bars, key=lambda b: b.x0):
        if marks and b.x0 - marks[-1][1] <= 6:
            marks[-1] = (marks[-1][0], b.x1, True)
        else:
            marks.append((b.x0, b.x1, False))
    measures, cur = [], []
    # what each bar prints as: a repeat has its dots on one side (or both)
    def sign(m):
        after = any(0 < d.cx - m[1] <= 9 for d in repeat)
        before = any(0 < m[0] - d.cx <= 9 for d in repeat)
        return ':| |:' if after and before else '|:' if after else ':|' if before else '||' if m[2] else '|'

    seps, opening = [], ''
    k = 0
    for n in out:
        while k < len(marks) and marks[k][0] < n['x']:
            if cur:
                measures.append(cur)
                seps.append(sign(marks[k]).replace('||', '|'))
            elif not measures and sign(marks[k]) == '|:':
                opening = '|: '
            cur = []
            k += 1
        cur.append(n)
    if cur:
        measures.append(cur)
    closed = bool(marks) and marks[-1][0] > out[-1]['x']
    seps.append(sign(marks[-1]) if closed else '')
    return {'measures': measures, 'closed': closed, 'seps': seps, 'opening': opening, 'open': arcs_open,
            'dark': dark, 'top': top}


def endings(dark, all_boxes, top, out, problems, where):
    """The brackets 1. 2. above a row. Marks the first note under a bracket with 'ending' (how
    many numbers it shows; 0: the bracket goes on from the row before) and the last with 'close'."""
    lines = [b for b in all_boxes if b.w >= 25 and b.h <= 10 and -32 <= b.y0 - top <= -12 and b.y1 - top <= -5]
    for b in list(lines):           # brackets drawn as one: cut where the next one begins
        part = (dark[b.y0 + 1:b.y1 - 1, b.x0:b.x1] > INK).all(0)
        cuts = [b.x0 + i for i in range(20, b.w - 20) if part[i] and not part[i - 1] and
                not any(d.w <= 2 and d.h <= 2 and 0 < d.x0 - b.x0 - i <= 8 and b.y0 + 5 <= d.y0 <= b.y0 + 8 for d in all_boxes)]
        for x in cuts:
            rest = Box.__new__(Box)
            rest.__dict__.update(b.__dict__)
            rest.x0, b.x1 = x, x
            lines.append(rest)
            b = rest
        for o in lines:
            o.w = o.x1 - o.x0
    for b in lines:
        if any(o is not b and min(o.x1, b.x1) - max(o.x0, b.x0) > 25 for o in lines):
            continue                # 1. and 2. over the same notes: nothing to choose
        under = [n for n in out if b.x0 - 3 <= n['x'] <= b.x1 + 3]
        if not under:
            problems.append('%s: 房子下面沒有音 %r' % (where, b))
            continue
        dots = [d for d in all_boxes if d.w <= 2 and d.h <= 2 and b.y0 + 5 <= d.y0 <= b.y0 + 8 and b.x0 < d.x0 < min(b.x1, b.x0 + 80)]
        tick = dark[b.y1 - 2, b.x0] > INK
        under[0]['ending'] = max(1, len(dots)) if tick else 0
        under[-1]['close'] = True


def read_song(path, glyphs):
    problems = []
    rows = []
    for i, (dark, bs, top) in enumerate(page_rows(path)):
        r = read_row(dark, bs, top, glyphs, problems, '第%d行' % (i + 1))
        if r:
            rows.append(r)
    imply_bars(rows)
    number_endings(rows)
    resolve_slurs(rows, problems)
    return rows, problems


def imply_bars(rows):
    """Many songs leave out the barline at the end of a printed line. Where the measures on
    both sides of the line end are full by themselves, there is one."""
    beats = guess_beats(rows)
    for r, s in zip(rows, rows[1:]):
        full = [abs(sum(n['dur'] for n in m) + m[0].get('lead', 0) - beats) < 0.02
                for m in (r['measures'][-1], s['measures'][0])]
        if not r['closed'] and not s['opening'] and all(full):
            r['closed'], r['seps'][-1] = True, '|'


def number_endings(rows):
    """Turns the brackets into '[1.' '[2.' in reading order, and ends the last one with ']'
    when the song goes on after it."""
    seq = []
    for r in rows:
        for i, m in enumerate(r['measures']):
            begins = r['opening'] if i == 0 else r['seps'][i - 1]
            for j, n in enumerate(m):
                seq.append((n, j == 0 and '|:' in begins))
    if not any(':|' in s for r in rows for s in r['seps']):
        for n, _ in seq:            # endings of nothing: one line per verse, not a repeat
            n.pop('ending', None)
            n.pop('close', None)
    count = 0
    last = None                     # last note of the bracket read last
    for k, (n, starts) in enumerate(seq):
        shown = n.pop('ending', None)
        if starts and not shown:
            count = 0
        if shown == 0 and last:
            last['close'] = False   # goes on in this row
        if shown:
            if last:
                last['close'] = False
            n['ending'] = '[' + ''.join('%d.' % (count + i + 1) for i in range(shown))
            count += shown
        if n.get('close'):
            last = n
            if k == len(seq) - 1:
                n['close'] = False


def pitch(n):
    return n['n'], n['oct'], n['acc']


def resolve_slurs(rows, problems):
    """An arc joining two equal pitches with nothing between is a tie."""
    seq = [n for r in rows for m in r['measures'] for n in m]
    # half an arc into the second ending continues the note before the first
    before, inside = None, False
    for i, n in enumerate(seq):
        if n.get('ending', '').startswith('[1.') and i:
            before = seq[i - 1]
        elif n.get('ending') and n['slur1'] and not n['slur0'] and before and not inside:
            n['slur1'] = False
            if pitch(before) == pitch(n):
                n['tie'] = True
            else:
                problems.append('第二個房子開頭的弧線看不懂')
        inside = (inside or n['slur0']) and not n['slur1']
    for i, n in enumerate(seq[:-1]):
        m = seq[i + 1]
        if n['slur0'] and m['slur1'] and pitch(n) == pitch(m):
            n['slur0'] = m['slur1'] = False
            m['tie'] = True


def token(n, before=None, after=None):
    first, last = n['tri'] and not (before and before['tri']), n['tri'] and not (after and after['tri'])
    first, last = first or n.get('tri0', False), last or n.get('tri1', False)
    s = ('(' if n['slur0'] else '') + ('{' if first else '') + (n['acc'] or '') + str(n['n'])
    s += ("'" * n['oct'] if n['oct'] > 0 else ',' * -n['oct']) + ('.' if n['dot'] else '') + '_' * n['lines']
    s += ('}' if last and not n['dash'] else '') + (')' if n['slur1'] else '')
    s = (n['ending'] + ' ' if n.get('ending') else '') + ('~ ' if n['tie'] else '') + s
    return s + ' -' * n['dash'] + (' ]' if n.get('close') else '')


def source(rows):
    """The 簡譜 text the editors read."""
    out = []
    for r in rows:
        seq = [n for m in r['measures'] for n in m]
        at = 0
        line = r['opening']
        for m, sep in zip(r['measures'], r['seps']):
            for n in m:
                line += token(n, seq[at - 1] if at else None, seq[at + 1] if at + 1 < len(seq) else None) + ' '
                at += 1
            line += sep + ' ' if sep else ''
        out.append('- ' * r['measures'][0][0].get('lead', 0) + line.strip())
    return '\n'.join(out)


def joined(rows):
    """[beats, closed, next to a repeat sign, last of its row] per measure; one split by a line
    end counts once."""
    ms = []
    cut = False
    for r in rows:
        cut = cut or bool(r['opening'])
        if r['opening'] and ms:
            ms[-1] = ms[-1][:2] + (True, ms[-1][3])
        for i, m in enumerate(r['measures']):
            total = sum(n['dur'] for n in m) + m[0].get('lead', 0)
            sep = r['seps'][i]
            if i == 0 and ms and not ms[-1][1] and not r['opening']:
                ms[-1] = (ms[-1][0] + total, bool(sep), ms[-1][2] or ':' in sep, i == len(r['measures']) - 1)
            else:
                ms.append((total, bool(sep), cut or ':' in sep, i == len(r['measures']) - 1))
            if sep:
                cut = ':' in sep
    return ms


def beats_check(rows, beats):
    """Measures that do not fill the time signature."""
    ms = joined(rows)
    if any(m[2] for m in ms):
        ms[-1] = ms[-1][:2] + (True, True)  # the upbeat of a repeated part is taken from the end
    bad = [i + 1 for i, (t, _, near, _) in enumerate(ms) if abs(t - beats) > 0.02 and not (near and t < beats)]
    if bad and bad[0] == 1 and ms[0][0] < beats:
        bad = bad[1:]               # pickup at the start
        if bad and bad[-1] == len(ms) and abs(ms[-1][0] + ms[0][0] - beats) < 0.02:
            bad = bad[:-1]          # ... completed by the last measure
    # the last line of the verse leaves room for the upbeat of the chorus
    for i, m in enumerate(ms[:-1]):
        if m[3] and i + 1 in bad and i + 2 in bad and abs(m[0] + ms[i + 1][0] - beats) < 0.02:
            bad = [b for b in bad if b not in (i + 1, i + 2)]
    return bad, len(ms)


def slots(rows):
    count, inside = 0, False
    for r in rows:
        for m in r['measures']:
            for n in m:
                if n['n'] and not n['tie'] and (not inside or n['slur0']):
                    count += 1
                if n['slur0']:
                    inside = True
                if n['slur1']:
                    inside = False
    return count


def lyric_chars(dark, top, bottom, left):
    """x centres of the characters in each line of lyrics between a note row and the next."""
    part = dark[top + 30:bottom, :] > INK
    ys = part[:, left:].any(1)
    lines, start = [], None
    for y, on in enumerate(list(ys) + [False]):
        if on and start is None:
            start = y
        elif not on and start is not None:
            if y - start >= 10:
                lines.append((start, y))
            start = None
    out = []
    for a, b in lines:
        for k in range(max(1, round((b - a) / 25))):    # lines that touch
            n = max(1, round((b - a) / 25))
            strip = part[a + (b - a) * k // n:a + (b - a) * (k + 1) // n]
            cols = strip.any(0)
            runs, x = [], 0
            while x < len(cols):
                if cols[x]:
                    e = x
                    while e < len(cols) and cols[e]:
                        e += 1
                    runs.append([x, e])
                    x = e
                x += 1
            cells = []
            for r in runs:          # radicals side by side make one character
                if cells and r[1] - cells[-1][0] <= 19:
                    cells[-1][1] = r[1]
                else:
                    cells.append(list(r))
            line = []
            for x0, x1 in cells:
                m = max(1, round((x1 - x0) / 18.5))
                for i in range(m):
                    p, q = x0 + (x1 - x0) * i / m, x0 + (x1 - x0) * (i + 1) / m
                    rows_on = np.where(strip[:, int(p):int(q) + 1].any(1))[0]
                    if q - p >= 9 and rows_on[-1] - rows_on[0] >= 8 or m == 1 and q - p >= 12:
                        line.append((p + q) / 2)
            out.append(line)
    return [l for l in out if len(l) >= 2 or out == [l]]


def align_check(rows):
    """Compares the notes with the characters printed under them, without any lyrics text:
    -> [notes that need a syllable but have none in any verse, notes that take none but have one
    in every verse, characters under no note], as (row, x)."""
    empty, extra, stray = [], [], []
    inside = False
    for i, r in enumerate(rows):
        need, rest = [], []
        for m in r['measures']:
            for n in m:
                (need if n['n'] and not n['tie'] and (not inside or n['slur0']) else rest).append(n['x'])
                inside = (inside or n['slur0']) and not n['slur1']
        nxt = rows[i + 1] if i + 1 < len(rows) and rows[i + 1]['dark'] is r['dark'] else None
        lines = lyric_chars(r['dark'], r['top'], nxt['top'] - 12 if nxt and nxt['top'] > r['top'] else r['top'] + 160,
                            int(min(need + rest) - 12))
        near = lambda x, xs, d: any(abs(x - y) <= d for y in xs)
        empty += [(i + 1, round(x)) for x in need if not any(near(x, l, 9) for l in lines)]
        extra += [(i + 1, round(x)) for x in rest if lines and all(near(x, l, 4) for l in lines)]
        stray += [(i + 1, round(x)) for l in lines[:1] for x in l if x > min(need + rest) - 9 and not near(x, need, 10)]
    return empty, extra, stray


def syllables(stanzas):
    han = lambda t: len(re.findall('[\u4e00-\u9fff]', t))
    verse = next((han(t) for l, t in stanzas if l != '副歌'), 0)
    chorus = next((han(t) for l, t in stanzas if l == '副歌'), 0)
    return verse + chorus


def guess_beats(rows):
    totals = {}
    for m in joined(rows)[1:] or joined(rows):
        t = round(m[0], 2)
        totals[t] = totals.get(t, 0) + 1
    return max(totals, key=totals.get) if totals else 4


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('book', choices=BOOKS)
    ap.add_argument('songs', nargs='+')
    ap.add_argument('--out')
    args = ap.parse_args()
    folder, pad = BOOKS[args.book]
    pages = sorted(glob.glob(os.path.join(ROOT, folder, args.book + '_*.webp')))
    first = [p for p in pages if re.search(r'/%s_\d{%d}\.webp$' % (args.book, pad), p)]
    if args.songs != ['all']:
        want = {'%s_%0*d.webp' % (args.book, pad, int(n)) for n in args.songs}
        first = [p for p in first if os.path.basename(p) in want]
    glyphs = Glyphs()
    lyrics = {}
    lp = os.path.join(ROOT, 'lyrics-private', 'lyrics.json')
    if os.path.exists(lp):
        with open(lp, encoding='utf-8') as f:
            lyrics = json.load(f)['songs']
    good = 0
    for p in first:
        key = os.path.basename(p)[:-5]
        rows, problems = [], []
        # in 紅本 and 藍本 the further pages are the same song in another key or language
        more = [] if args.book in 'XL' else sorted(x for x in pages if os.path.basename(x).startswith(key + '-'))
        for q in [p] + more:
            r, pr = read_song(q, glyphs)
            if rows and source(r) == source(rows):
                continue            # the same song again, with other chords
            rows += r
            problems += pr
        beats = guess_beats(rows)
        bad, total = beats_check(rows, beats)
        have, want = slots(rows), syllables(lyrics[key][1]) if key in lyrics else 0
        tri = any(n['tri'] for r in rows for m in r['measures'] for n in m)
        rep = any(':' in s for r in rows for s in r['seps'])
        ok = bool(rows) and not problems and not bad
        empty, extra, stray = align_check(rows)
        good += ok and have == want
        print('%s %s 拍數 %d/%d 小節對（每小節 %g 拍）  配字 %d / 歌詞 %d%s%s' % (
            key, '✓' if ok and have == want else '○' if ok else '✗', total - len(bad), total, beats, have, want,
            ('  三連音' if tri else '') + ('  有反覆（字數由 build_jianpu.mjs 檢查）' if rep else ''), ('  不對的小節 %s' % bad) if bad else ''))
        if key not in lyrics or have != want:
            print('     圖上對字：缺字 %s 多字 %s 無音的字 %s' % (empty, extra, stray))
        for x in problems[:6]:
            print('     ' + x)
        if len(first) == 1:
            print(source(rows))
        if args.out:
            os.makedirs(args.out, exist_ok=True)
            with open(os.path.join(args.out, key + '.txt'), 'w', encoding='utf-8') as f:
                f.write(source(rows) + '\n')
    if len(first) > 1:
        print('全部檢查通過 %d / %d 首（✓ 全過，○ 只有字數不同，✗ 有問題）' % (good, len(first)))


if __name__ == '__main__':
    sys.exit(main())
