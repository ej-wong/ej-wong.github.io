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
    if (a === 'fullscreen' && box.requestFullscreen) box.requestFullscreen().then(function () {
      if (frame) frame.contentWindow.focus();
    });
  });
});
