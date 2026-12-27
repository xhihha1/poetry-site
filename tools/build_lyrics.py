"""Turn the downloaded lyric pages into the two files the lyric features use.

    python3 tools/build_lyrics.py ../pySpace/poetry

The argument is the folder holding da_html/, bu_html/ and xin_html/
(made by download_da.py). Only songs that have a page image here are included.

  lyrics/search-index.json   commit it. Song titles plus hashed character pairs:
                             enough to search by lyrics, but it holds no lyrics.
  lyrics-private/lyrics.json never commit it (.gitignore). The full text, to be
                             imported on your own devices in apps/offline.html.

The site is public and most of these lyrics are under copyright, hence the split.
"""
import base64
import json
import os
import re
import sys
from html.parser import HTMLParser

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# download name -> (book code, image directory, digits); keep in sync with index.html
BOOKS = [
    ('da', 'D', 'shi_ge', 3),
    ('bu', 'B', 'bu_chong_ben', 4),
    ('xin', 'N', 'xin_ge_song_yong', 3),
]

# Characters people type interchangeably. Written into the index so that
# script/songSearch.js folds queries exactly the same way.
FOLD = {'祂': '他', '牠': '他', '她': '他', '祢': '你', '妳': '你', '裏': '裡', '臺': '台',
        '着': '著', '爲': '為', '衆': '眾', '啓': '啟', '麽': '麼', '甚': '什', '讃': '讚',
        '贊': '讚', '羣': '群', '峯': '峰', '借': '藉', '牀': '床', '恆': '恒', '眞': '真'}
HASH_BITS = 20

PARTS = {'con', 'chapf', 'chap', 'center1'}   # verse, chorus, verse number, heading


class Page(HTMLParser):
    """Collects (part id, text) for the lyric <div>s, and the page <title>."""

    def __init__(self):
        super().__init__()
        self.divs = []
        self.parts = []
        self.title = ''
        self.in_title = False
        self.skip = 0        # inside <sup>: footnote numbers

    def handle_starttag(self, tag, attrs):
        if tag == 'div':
            name = dict(attrs).get('id')
            part = [name, ''] if name in PARTS else None
            if part:
                self.parts.append(part)
            self.divs.append(part)
        elif tag == 'title':
            self.in_title = True
        elif tag == 'sup':
            self.skip += 1

    def handle_endtag(self, tag):
        if tag == 'div' and self.divs:
            self.divs.pop()
        elif tag == 'title':
            self.in_title = False
        elif tag == 'sup' and self.skip:
            self.skip -= 1

    def handle_data(self, data):
        if self.in_title:
            self.title += data
        elif self.divs and self.divs[-1] and not self.skip:
            self.divs[-1][1] += data


def read_song(path):
    page = Page()
    with open(path, encoding='utf-8') as f:
        page.feed(f.read())
    title = re.sub(r'^.*?#\d+\s*', '', page.title).strip()
    stanzas = []            # [label, text]
    label = ''
    for name, text in page.parts:
        text = re.sub(r'\s+', ' ', text).strip()
        if name in ('chap', 'center1'):
            text = text.strip('_： ')
            label = (label + ' ' + text).strip() if name == 'chap' else text
        elif text:
            stanzas.append(['副歌' if name == 'chapf' else label, text])
            label = ''
    return title, stanzas


def fold(text):
    """Only the Han characters, with variants folded."""
    return ''.join(FOLD.get(c, c) for c in text if '\u4e00' <= c <= '\u9fff')


def pair_hash(pair):
    h = 0x811c9dc5                       # FNV-1a over the two code units
    for c in pair:
        h = ((h ^ ord(c)) * 0x01000193) & 0xffffffff
    return (h ^ (h >> HASH_BITS)) & ((1 << HASH_BITS) - 1)


def pack(hashes):
    """Sorted hashes as base64 of variable-length gaps."""
    out = bytearray()
    last = 0
    for h in sorted(hashes):
        gap, last = h - last, h
        while gap > 127:
            out.append(gap & 127 | 128)
            gap >>= 7
        out.append(gap)
    return base64.b64encode(bytes(out)).decode()


def write(rel, data):
    path = os.path.join(ROOT, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
    print('%s  %.0f KB' % (rel, os.path.getsize(path) / 1024))


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    index, lyrics = [], {}
    for prefix, code, folder, pad in BOOKS:
        source = os.path.join(sys.argv[1], prefix + '_html')
        numbers = sorted(int(re.sub(r'\D', '', n)) for n in os.listdir(source) if n.endswith('.html'))
        used, no_image, empty = 0, [], []
        for num in numbers:
            key = '%s_%0*d' % (code, pad, num)
            if not os.path.exists(os.path.join(ROOT, folder, key + '.webp')):
                no_image.append(num)
                continue
            title, stanzas = read_song(os.path.join(source, '%s%d.html' % (prefix, num)))
            if not stanzas:
                empty.append(num)
                continue
            pairs = set()
            for _, text in stanzas:
                t = fold(text)
                pairs.update(pair_hash(t[i:i + 2]) for i in range(len(t) - 1))
            index.append([key, title, pack(pairs)])
            lyrics[key] = [title, stanzas]
            used += 1
        print('%s: %d songs; no image: %s; no lyrics: %s' % (code, used, no_image or '-', empty or '-'))
    # 新詩紅本 and 藍本: titles only, typed in from the images
    with open(os.path.join(ROOT, 'tools', 'jianpu_titles.json'), encoding='utf-8') as f:
        for key, title in json.load(f).items():
            t = fold(title)
            index.append([key, title, pack({pair_hash(t[i:i + 2]) for i in range(len(t) - 1)})])
    write('lyrics/search-index.json', {'version': 1, 'bits': HASH_BITS, 'fold': FOLD, 'songs': index})
    write('lyrics-private/lyrics.json', {'format': 'poetry-lyrics', 'version': 1, 'songs': lyrics})


if __name__ == '__main__':
    main()
