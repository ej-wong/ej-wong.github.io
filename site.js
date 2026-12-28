// Shared by all pages.
//  1. top bar: frosted on scroll, name / "all projects" link fade in
//  2. light / dark toggle
//  3. embedded game (BFM page)
//  4. smooth in-page scrolling and the glide back to a project card
//  5. news list fade

// ---------- 1. top bar ----------
(function () {
  var nav = document.querySelector('.nav');
  // Home: the name shows once the name heading has scrolled under the bar.
  // Project pages have no name heading, so the name shows from the start.
  var nameHeading = document.querySelector('body:not(.sub) main h1');
  // Project pages: once the page's own "all projects" link has scrolled under
  // the bar, the name cross-fades into the same link.
  var backLink = document.querySelector('body.sub main .back');
  function tuckedUnderBar(el) { return el.getBoundingClientRect().bottom <= nav.offsetHeight - 6; }
  function onScroll() {
    // hysteresis so the bar can't flick on/off around one scroll position
    var y = window.scrollY, on = nav.classList.contains('scrolled');
    if (!on && y > 12) nav.classList.add('scrolled');
    else if (on && y < 4) nav.classList.remove('scrolled');
    nav.classList.toggle('show-name', nameHeading ? tuckedUnderBar(nameHeading) : true);
    if (backLink) nav.classList.toggle('show-back', tuckedUnderBar(backLink));
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();
})();

// ---------- 2. light / dark toggle (the <head> script applies the saved theme) ----------
document.getElementById('theme-toggle').addEventListener('click', function () {
  var r = document.documentElement;
  r.dataset.theme = r.dataset.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('theme', r.dataset.theme);
});

// ---------- 3. embedded game ----------
// Nothing is downloaded until the visitor presses play. Then the game is created in an
// iframe, paused automatically when scrolled out of view, and fully unloaded with "stop".
document.querySelectorAll('.game').forEach(function (box) {
  var playBtn = box.querySelector('.game-play');
  var poster = box.querySelector('picture');
  var bar = box.nextElementSibling;
  var actions = bar && bar.querySelector('.game-actions');
  var frame = null, observer = null;

  function focusGame() { try { if (frame) frame.contentWindow.focus(); } catch (e) {} }

  function start() {
    if (location.protocol === 'file:') {  // local preview opened by double-click: the game needs http
      playBtn.querySelector('.game-play-text').textContent = 'Open the site with preview_website.bat to play';
      playBtn.classList.remove('icon-only');
      return;
    }
    frame = document.createElement('iframe');
    frame.src = box.dataset.src;
    frame.title = box.dataset.title || 'Game';
    frame.allow = 'fullscreen';
    frame.addEventListener('load', focusGame);
    box.appendChild(frame);
    poster.hidden = true;
    playBtn.hidden = true;
    if (actions) actions.hidden = false;
    // The game pauses when it loses focus: hand the keys back to the page once it scrolls away.
    observer = new IntersectionObserver(function (entries) {
      if (!entries[0].isIntersecting && document.activeElement === frame) frame.blur();
    }, { threshold: 0.2 });
    observer.observe(box);
  }

  function stop() {
    exitFull();
    if (observer) observer.disconnect();
    if (frame) { frame.src = 'about:blank'; frame.remove(); frame = null; }  // frees memory and the GPU
    poster.hidden = false;
    playBtn.hidden = false;
    if (actions) actions.hidden = true;
  }

  // Fullscreen: the real API where it exists (desktop, Android), else (iPhone Safari has no
  // element fullscreen) the game box is pinned over the whole page. An exit button sits inside.
  var exitBtn = document.createElement('button');
  exitBtn.type = 'button';
  exitBtn.className = 'game-exit';
  exitBtn.setAttribute('aria-label', 'Exit fullscreen');
  exitBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  box.appendChild(exitBtn);

  function pseudoFull(on) {
    box.classList.toggle('is-full', on);
    document.documentElement.classList.toggle('game-open', on);
  }
  function enterFull() {
    var req = box.requestFullscreen || box.webkitRequestFullscreen;
    var done = function () {
      box.classList.add('is-real-full');
      try { screen.orientation.lock('landscape').catch(function () {}); } catch (e) {}
      focusGame();
    };
    if (req) {
      try {
        var p = req.call(box);
        if (p && p.then) p.then(done, function () { pseudoFull(true); focusGame(); });
        else done();
        return;
      } catch (e) {}
    }
    pseudoFull(true);
    focusGame();
  }
  function exitFull() {
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    }
    pseudoFull(false);
  }

  playBtn.addEventListener('click', start);
  exitBtn.addEventListener('click', exitFull);
  if (actions) actions.addEventListener('click', function (e) {
    var a = e.target.dataset.action;
    if (a === 'stop') stop();
    if (a === 'fullscreen') enterFull();
  });
  ['fullscreenchange', 'webkitfullscreenchange'].forEach(function (ev) {
    document.addEventListener(ev, function () {
      if (!(document.fullscreenElement || document.webkitFullscreenElement)) box.classList.remove('is-real-full');
    });
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && box.classList.contains('is-full')) pseudoFull(false);
  });
});

// ---------- 4. smooth scrolling ----------
// In-page links ("home", "news", "projects" on the home page) and the glide back to a
// project card when returning from a project page (index.html?from=p-...; used by both
// the "all projects" link and the top-bar "projects" link). One animation runs at a time;
// a new one takes over from the current position and speed (cubic Hermite curve), so
// quick re-clicks stay smooth.
(function () {
  var html = document.documentElement;
  var nav = document.querySelector('.nav');
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var anim = null, lastY = 0, lastT = 0, vel = 0;  // vel in px per ms

  function maxScroll() { return html.scrollHeight - innerHeight; }
  function clamp(y) { return Math.max(0, Math.min(y, maxScroll())); }
  // scroll position that puts el just below the top bar
  function sectionY(el) {
    return clamp(el.getBoundingClientRect().top + scrollY - (nav ? nav.offsetHeight : 0) - 24);
  }

  function stop() { anim = null; vel = 0; html.style.scrollBehavior = ''; }
  function frame(now) {
    if (!anim) return;
    var a = anim, u = Math.min(1, (now - a.t0) / a.dur), u2 = u * u, u3 = u2 * u;
    var y = (2*u3 - 3*u2 + 1) * a.p0 + (u3 - 2*u2 + u) * a.m0 + (3*u2 - 2*u3) * a.p1;
    if (lastT) vel = (y - lastY) / Math.max(1, now - lastT);
    lastY = y; lastT = now;
    scrollTo(0, y);
    if (u < 1) requestAnimationFrame(frame);
    else { history.replaceState(null, '', a.url); stop(); }
  }
  function glideTo(p1, url) {
    var p0 = scrollY, dist = Math.abs(p1 - p0);
    if (reduce || (dist < 1 && !anim)) { scrollTo(0, p1); history.replaceState(null, '', url); return; }
    var dur = Math.min(1250, 700 + dist * 0.3);
    var running = !!anim;
    html.style.scrollBehavior = 'auto';
    anim = { p0: p0, p1: p1, m0: (running ? vel : 0) * dur, t0: performance.now(), dur: dur, url: url };
    lastY = p0; lastT = 0;
    if (!running) requestAnimationFrame(frame);
  }

  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href^="#"]');
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
    var id = a.getAttribute('href').slice(1), el = id && document.getElementById(id);
    if (!el) return;
    e.preventDefault();
    glideTo(id === 'about' ? 0 : sectionY(el), '#' + id);
  });
  // the reader takes over: stop on wheel, touch or keys
  ['wheel', 'touchstart', 'keydown'].forEach(function (ev) {
    addEventListener(ev, function () { if (anim) stop(); }, { passive: true });
  });

  // Returning from a project page. The <head> script hid the page
  // (html.arriving) so the top of the page never flashes.
  var m = /[?&]from=(p-[a-z]+)/.exec(location.search);
  var card = m && document.getElementById(m[1]);
  var projects = document.getElementById('projects');
  if (!card || !projects) { html.classList.remove('arriving'); return; }
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  history.replaceState(null, '', location.pathname);
  // frosted top bar right away, without its fade
  html.classList.add('no-anim');
  if (nav) nav.classList.add('scrolled');
  html.style.scrollBehavior = 'auto';
  scrollTo(0, sectionY(projects));
  html.style.scrollBehavior = '';
  html.classList.remove('arriving');
  requestAnimationFrame(function () { requestAnimationFrame(function () { html.classList.remove('no-anim'); }); });
  // after fonts settle, glide down to centre the card (never upwards)
  (document.fonts ? document.fonts.ready : Promise.resolve()).then(function () {
    setTimeout(function () {
      var r = card.getBoundingClientRect();
      var y = clamp(r.top + scrollY - (innerHeight - r.height) / 2);
      if (y > scrollY) glideTo(y, location.pathname);
    }, 120);
  });
})();

// ---------- 5. news list: drop the bottom fade once scrolled to the end ----------
(function () {
  var list = document.querySelector('.news-list');
  if (!list) return;
  function check() { list.classList.toggle('at-end', list.scrollTop + list.clientHeight >= list.scrollHeight - 2); }
  list.addEventListener('scroll', check, { passive: true });
  addEventListener('resize', check);
  check();
})();
