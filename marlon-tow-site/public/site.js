// The front page: the extra demo video the owner may set (shown under the built-in demo), the app's log-in address and the year. Everything else is plain HTML.
(function () {
  var y = document.querySelector('[data-year]');
  if (y) y.textContent = String(new Date().getFullYear());
  if (window.MT_PREVIEW) return;
  fetch('/api/config', { headers: { accept: 'application/json' } })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (c) {
      if (!c) return;
      if (c.app_url) {
        document.querySelectorAll('[data-app-login]').forEach(function (a) { a.href = c.app_url + '/?login=1'; });
      }
      var v = c.video;
      var frame = document.getElementById('video-frame');
      if (!v || !frame) return;
      var el;
      if (v.kind === 'file') {
        el = document.createElement('video');
        el.src = v.src;
        el.controls = true;
        el.playsInline = true;
        el.preload = 'metadata';
      } else {
        el = document.createElement('iframe');
        el.src = v.src;
        el.title = 'Marlon Tow demo video';
        el.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
        el.loading = 'lazy';
        el.referrerPolicy = 'strict-origin-when-cross-origin';
        // YouTube and Vimeo links are usually wide videos.
        frame.classList.add('wide');
        document.getElementById('video-box').classList.add('wide');
      }
      frame.appendChild(el);
      document.getElementById('video-box').classList.remove('hidden');
    })
    .catch(function () {});
})();
