// The full lyrics, imported by the user on this device (apps/offline.html) and kept in
// Cache Storage only. They are never part of the site: see tools/build_lyrics.py.
// `root` is the site root URL, so index.html and apps/ pages share one copy.
var lyricsStore = (function () {
  var CACHE = 'my-lyrics';

  function url(root) { return new URL('./__my-lyrics', root).href; }

  function parse(text) {
    var data;
    try { data = JSON.parse(text); } catch (e) { data = null; }
    var ok = data && data.format === 'poetry-lyrics' && data.version === 1 && data.songs &&
      typeof data.songs === 'object' && Object.keys(data.songs).length > 0 &&
      Object.keys(data.songs).every(function (k) {
        var s = data.songs[k];
        return /^[DBNXL]_\d{3,4}$/.test(k) && Array.isArray(s) && typeof s[0] === 'string' && Array.isArray(s[1]) &&
          s[1].every(function (st) { return Array.isArray(st) && typeof st[0] === 'string' && typeof st[1] === 'string'; });
      });
    if (!ok) throw new Error('not a lyrics file');
    return data.songs;
  }

  // -> { 'D_178': [title, [[label, text], ...]] } or null when nothing was imported
  function load(root) {
    if (!window.caches) return Promise.resolve(null);
    return caches.has(CACHE).then(function (has) {
      if (!has) return null;
      return caches.open(CACHE).then(function (c) { return c.match(url(root)); })
        .then(function (r) { return r ? r.text().then(parse) : null; });
    }).catch(function () { return null; });
  }

  // rejects without touching the stored copy when `text` is not a lyrics file
  function save(root, text) {
    return Promise.resolve(text).then(parse).then(function (songs) {
      return caches.open(CACHE).then(function (c) {
        return c.put(url(root), new Response(text, { headers: { 'Content-Type': 'application/json' } }));
      }).then(function () { return songs; });
    });
  }

  function remove() { return caches.delete(CACHE); }

  return { load: load, save: save, remove: remove };
})();
