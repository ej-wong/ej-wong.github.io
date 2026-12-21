// shared by all pages: frosted top bar on scroll + light/dark toggle
var nav = document.querySelector('.nav');
// The name heading on the home page; project pages have no name heading, so the name shows once scrolled.
var nameHeading = document.querySelector('body:not(.sub) main h1, body:not(.sub) header h1');
function onScroll() {
  nav.classList.toggle('scrolled', window.scrollY > 12);
  var show = nameHeading
    ? nameHeading.getBoundingClientRect().bottom <= nav.offsetHeight - 6   // heading fully tucked under the bar
    : true;
  nav.classList.toggle('show-name', show);
}
window.addEventListener('scroll', onScroll, { passive: true });
onScroll();

document.getElementById('theme-toggle').addEventListener('click', function () {
  var r = document.documentElement;
  r.dataset.theme = r.dataset.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('theme', r.dataset.theme);
});
  

// Embedded games: nothing is downloaded until the visitor presses Play. Then the game is created in
// an iframe, paused automatically when scrolled out of view, and fully unloaded with "stop".
document.querySelectorAll('.game').forEach(function (box) {
  var playBtn = box.querySelector('.game-play');
  var bar = box.nextElementSibling;
  var actions = bar && bar.querySelector('.game-actions');
  var frame = null, observer = null;

  function start() {
    if (location.protocol === 'file:') {  // local preview opened by double-click: the game needs http
      playBtn.querySelector('.game-play-text').textContent = 'Open the site with preview_website.bat to play';
      return;
    }
    frame = document.createElement('iframe');
    frame.src = box.dataset.src;
    frame.title = box.dataset.title || 'Game';
    frame.allow = 'fullscreen';
    frame.addEventListener('load', function () { try { frame.contentWindow.focus(); } catch (e) {} });
    box.appendChild(frame);
    box.querySelector('picture').hidden = true;
    playBtn.hidden = true;
    if (actions) actions.hidden = false;
    // Leaving the game on screen idle costs little, but pause it (it pauses on losing focus)
    // when it scrolls out of view so keys go back to the page.
    observer = new IntersectionObserver(function (entries) {
      if (!entries[0].isIntersecting && document.activeElement === frame) frame.blur();
    }, { threshold: 0.2 });
    observer.observe(box);
  }

  function stop() {
    if (observer) observer.disconnect();
    if (frame) { frame.src = 'about:blank'; frame.remove(); frame = null; }  // frees memory and the GPU
    box.querySelector('picture').hidden = false;
    playBtn.hidden = false;
    if (actions) actions.hidden = true;
  }

  playBtn.addEventListener('click', start);
  if (actions) actions.addEventListener('click', function (e) {
    var a = e.target.dataset.action;
    if (a === 'stop') stop();
    if (a === 'fullscreen') enterFull();
  });

  // Fullscreen: the real API where it exists (desktop, Android), else (iPhone Safari has no
  // element fullscreen) the game box is pinned over the whole page. An exit button sits inside.
  var exitBtn = document.createElement('button');
  exitBtn.type = 'button'; exitBtn.className = 'game-exit'; exitBtn.setAttribute('aria-label', 'Exit fullscreen');
  exitBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  box.appendChild(exitBtn);
  function focusGame() { try { if (frame) frame.contentWindow.focus(); } catch (e) {} }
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
    pseudoFull(true); focusGame();
  }
  function exitFull() {
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    }
    pseudoFull(false);
  }
  exitBtn.addEventListener('click', exitFull);
  ['fullscreenchange', 'webkitfullscreenchange'].forEach(function (ev) {
    document.addEventListener(ev, function () {
      if (!(document.fullscreenElement || document.webkitFullscreenElement)) box.classList.remove('is-real-full');
    });
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && box.classList.contains('is-full')) pseudoFull(false); });
  var origStop = stop;
  stop = function () { exitFull(); origStop(); };
});
