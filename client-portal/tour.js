/* ─── Portal Tour ──────────────────────────────────────────────────────────
   A short guided walk-through of the client portal (about 2 minutes). A card
   on the Start Line starts it; a bouncing arrow and a spotlight point at each
   stop while a bubble explains it in a line or two.

   ADDING A STOP: when a new client-facing tool or tab ships, add it to STEPS
   below (in the order a client would meet it) and bump TOUR_VERSION so
   clients who already took the tour see "New stops added". See CLAUDE.md →
   "Portal tour" for the checklist.

   Each step: { target, title, text } and optionally
     tab:  true when the target is a tab button (on phones the tab menu is
           opened so the arrow can point inside it)
   A step whose target isn't on the page (or is hidden) is skipped, so stops
   for tabs a client doesn't have simply don't show. A step with no target
   is shown in the middle of the screen. */
(function(){
  'use strict';

  var TOUR_VERSION = 2;
  var DONE_KEY = 'cc-portal-tour-done';

  var STEPS = [
    { title: 'Welcome to your portal', text: 'A quick look around: about two minutes. Use Next, or the arrow keys.' },
    { target: '[data-portal-tab="portal"]', tab: true, title: 'Your Start Line',
      text: 'Home base. You land here every time you sign in, with your whole week at a glance.' },
    { target: '#cpVisionImg', title: 'Your vision board',
      text: 'Your board stays at the top of every tab. Tap it to see the whole thing full screen.' },
    { target: '#cpCoreList', title: 'The Six Cores',
      text: 'Body, Art, Mind, Soul, Career and Life. Tap any core to open its page. Already have a list? Import a CSV or Excel file, or paste it in.' },
    { target: '#cpCoreList [data-core="body"]', title: 'Body: Fitness, Nutrition & Review',
      text: 'Tap Body for Fitness (training week, cardio, Strong lifts), Nutrition (cook book, meal plans, grocery list, food log) and Review (your body scans).' },
    { target: '[data-portal-tab="habits"]', tab: true, title: 'Habits',
      text: 'Your daily habits. Check them off each day and watch your streaks grow. They show on the Start Line too.' },
    { target: '[data-portal-tab="goals"]', tab: true, title: 'Goals',
      text: 'Your goals across the six cores, with deadlines laid out on a timeline.' },
    { target: '[data-portal-tab="homework"]', tab: true, title: 'To Do List',
      text: 'Assignments, to-dos and any race-plan runs you haven’t logged. Steps for a goal are tucked under Goal to-dos.' },
    { target: '#cpSessionCard', title: 'Next Session',
      text: 'When your next call is, what we’ll cover, and the button to join.' },
    { target: '#cpPreCallCard', title: 'Weekly Check-in',
      text: 'Fill this in before each call so we can make the most of our time.' },
    { target: '[data-portal-tab="uploads"]', tab: true, title: 'Uploads',
      text: 'Everything you’ve handed in, kept in one place.' },
    { target: '[data-portal-tab="education"]', tab: true, title: 'Education',
      text: 'Lessons and skills picked for you, sorted by core.' },
    { target: '[data-portal-tab="calendar"]', tab: true, title: 'Calendar',
      text: 'Connect Google or Outlook to see sessions and workouts alongside the rest of your week.' },
    { target: '[data-portal-tab="details"]', tab: true, title: 'Profile',
      text: 'Your details, all in one spot.' },
    { title: 'You’re all set', text: 'That’s the tour. You can take it again any time from the card on your Start Line.' }
  ];

  function $(id){ return document.getElementById(id); }
  function doneVersion(){ try { return parseInt(localStorage.getItem(DONE_KEY), 10) || 0; } catch (e) { return 0; } }
  function markDone(){ try { localStorage.setItem(DONE_KEY, String(TOUR_VERSION)); } catch (e) {} renderCard(); }
  function reduceMotion(){ return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches; }
  function phoneTabs(){ var b = $('cpPortalMenuBtn'); return !!(b && getComputedStyle(b).display !== 'none'); }

  // ─── Styles ──────────────────────────────────────────────────────────────
  var css = ''
    + '.cp-tour-card{display:flex;align-items:center;gap:18px;flex-wrap:wrap;background:#071f35;color:#fff;border-color:#071f35;cursor:default;}'
    + '.cp-tour-card .cp-kicker{color:rgba(255,255,255,.55);}'
    + '.cp-tour-card .cp-card-title{color:#fff;margin:6px 0 4px;}'
    + '.cp-tour-card p.cp-tour-card-sub{margin:0;font-size:14px;color:rgba(255,255,255,.7);}'
    + '.cp-tour-card-text{flex:1;min-width:200px;}'
    + '.cp-tour-card-btn{all:unset;cursor:pointer;display:inline-flex;align-items:center;gap:8px;height:42px;padding:0 22px;border-radius:21px;background:#fff;color:#071f35;font-family:"Raleway",sans-serif;font-weight:800;font-size:14px;}'
    + '.cp-tour-card-btn:focus-visible{outline:2px solid #fff;outline-offset:3px;}'
    + '.cp-tour-card--done{background:#fff;color:#071f35;border-color:rgba(7,31,53,.1);padding:16px 22px;}'
    + '.cp-tour-card--done .cp-kicker{color:rgba(7,31,53,.45);}'
    + '.cp-tour-card--done .cp-card-title{color:#071f35;font-size:16px;margin:4px 0 0;}'
    + '.cp-tour-card--done p.cp-tour-card-sub{display:none;}'
    + '.cp-tour-card--done .cp-tour-card-btn{background:#071f35;color:#fff;height:36px;padding:0 18px;font-size:13px;}'
    + '.cp-tour{position:fixed;inset:0;z-index:10400;font-family:"Muli","Mulish",system-ui,sans-serif;}'
    + '.cp-tour-catch{position:absolute;inset:0;}'
    + '.cp-tour-spot{position:fixed;border-radius:14px;box-shadow:0 0 0 3px #77d770,0 0 0 9999px rgba(7,31,53,.55);pointer-events:none;transition:top .3s ease,left .3s ease,width .3s ease,height .3s ease;}'
    + '.cp-tour--center .cp-tour-spot{top:50%!important;left:50%!important;width:0!important;height:0!important;box-shadow:0 0 0 9999px rgba(7,31,53,.55);}'
    + '.cp-tour-arrow{position:fixed;width:44px;height:44px;margin-left:-22px;color:#77d770;pointer-events:none;filter:drop-shadow(0 4px 10px rgba(0,0,0,.3));transition:top .3s ease,left .3s ease;}'
    + '.cp-tour-arrow svg{display:block;width:100%;height:100%;animation:cpTourBob 1s ease-in-out infinite;}'
    + '.cp-tour-arrow.is-down svg{transform:rotate(180deg);animation-name:cpTourBobDown;}'
    + '.cp-tour--center .cp-tour-arrow{display:none;}'
    + '@keyframes cpTourBob{0%,100%{transform:translateY(0)}50%{transform:translateY(-8px)}}'
    + '@keyframes cpTourBobDown{0%,100%{transform:rotate(180deg) translateY(0)}50%{transform:rotate(180deg) translateY(-8px)}}'
    + '@media (prefers-reduced-motion: reduce){.cp-tour-arrow svg{animation:none!important;}.cp-tour-spot,.cp-tour-arrow,.cp-tour-bubble{transition:none!important;}}'
    + '.cp-tour-bubble{position:fixed;width:min(340px,calc(100vw - 32px));box-sizing:border-box;background:#fff;color:#071f35;border-radius:18px;padding:20px 20px 16px;box-shadow:0 18px 50px rgba(7,31,53,.35);transition:top .3s ease,left .3s ease;}'
    + '.cp-tour-step{margin:0;font-family:"Raleway",sans-serif;font-size:11px;font-weight:800;letter-spacing:.16em;text-transform:uppercase;color:rgba(7,31,53,.45);}'
    + '.cp-tour-title{margin:6px 0 6px;font-family:"Raleway",sans-serif;font-weight:800;font-size:19px;letter-spacing:-.01em;line-height:1.25;}'
    + '.cp-tour-text{margin:0;font-size:15px;line-height:1.5;color:rgba(7,31,53,.75);}'
    + '.cp-tour-bar{height:4px;border-radius:2px;background:rgba(7,31,53,.08);margin:16px 0 14px;overflow:hidden;}'
    + '.cp-tour-bar span{display:block;height:100%;background:#77d770;border-radius:2px;transition:width .3s ease;}'
    + '.cp-tour-actions{display:flex;align-items:center;gap:8px;}'
    + '.cp-tour-skip{all:unset;cursor:pointer;font-size:13px;font-weight:700;color:rgba(7,31,53,.5);margin-right:auto;}'
    + '.cp-tour-back,.cp-tour-next{all:unset;cursor:pointer;height:38px;padding:0 18px;border-radius:19px;font-family:"Raleway",sans-serif;font-weight:800;font-size:14px;display:inline-flex;align-items:center;}'
    + '.cp-tour-back{color:#071f35;border:1px solid rgba(7,31,53,.15);box-sizing:border-box;}'
    + '.cp-tour-next{background:#071f35;color:#fff;}'
    + '.cp-tour-skip:focus-visible,.cp-tour-back:focus-visible,.cp-tour-next:focus-visible{outline:2px solid #77d770;outline-offset:2px;}';
  var style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);

  // ─── Start Line card ─────────────────────────────────────────────────────
  var card = null;
  function renderCard(){
    // Sits in the left rail, right under the Next Session card.
    var session = $('cpSessionCard');
    var grid = document.querySelector('#cpClientView .cp-card-grid');
    if (!session && !grid) return;
    if (!card) {
      card = document.createElement('div');
      card.className = 'cp-card cp-tour-card';
      card.id = 'cpTourCard';
      if (session) session.parentNode.insertBefore(card, session.nextSibling);
      else grid.insertBefore(card, grid.firstChild);
    }
    var seen = doneVersion();
    var done = seen >= TOUR_VERSION;
    var updated = seen > 0 && !done;
    card.classList.toggle('cp-tour-card--done', done);
    card.innerHTML = '<div class="cp-tour-card-text">'
      + '<p class="cp-kicker">' + (updated ? 'New stops added' : 'Portal Tour') + '</p>'
      + '<h3 class="cp-card-title">' + (done ? 'Need a refresher? Take the tour again.' : updated ? 'The tour has new stops. Take a look.' : 'New here? Take the 2-minute tour.') + '</h3>'
      + '<p class="cp-tour-card-sub">We’ll point out your Start Line, habits, goals, to-dos, and the Body page for fitness and nutrition.</p>'
      + '</div>'
      + '<button type="button" class="cp-tour-card-btn" id="cpTourStart">' + (done ? 'Retake tour' : 'Start tour →') + '</button>';
  }
  document.addEventListener('click', function(e){
    if (e.target.closest('#cpTourStart')) start();
  });

  // ─── The tour itself ─────────────────────────────────────────────────────
  var root, spot, arrow, bubble, steps = [], idx = 0, current = null, lastFocus = null;

  function build(){
    root = document.createElement('div');
    root.className = 'cp-tour';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-labelledby', 'cpTourTitle');
    root.innerHTML = '<div class="cp-tour-catch"></div>'
      + '<div class="cp-tour-spot"></div>'
      + '<div class="cp-tour-arrow" aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2 3 13h6v9h6v-9h6z"/></svg></div>'
      + '<div class="cp-tour-bubble">'
      +   '<p class="cp-tour-step" id="cpTourStep"></p>'
      +   '<h2 class="cp-tour-title" id="cpTourTitle"></h2>'
      +   '<p class="cp-tour-text" id="cpTourText" aria-live="polite"></p>'
      +   '<div class="cp-tour-bar"><span id="cpTourBar"></span></div>'
      +   '<div class="cp-tour-actions">'
      +     '<button type="button" class="cp-tour-skip" data-tour="skip">Skip tour</button>'
      +     '<button type="button" class="cp-tour-back" data-tour="back">Back</button>'
      +     '<button type="button" class="cp-tour-next" data-tour="next">Next</button>'
      +   '</div>'
      + '</div>';
    spot = root.querySelector('.cp-tour-spot');
    arrow = root.querySelector('.cp-tour-arrow');
    bubble = root.querySelector('.cp-tour-bubble');
    // Keep tour clicks from reaching the portal (it closes the phone tab menu
    // on any outside click).
    root.addEventListener('click', function(e){
      e.stopPropagation();
      var b = e.target.closest('[data-tour]'); if (!b) return;
      var a = b.getAttribute('data-tour');
      if (a === 'next') go(idx + 1);
      else if (a === 'back') go(idx - 1);
      else finish();
    });
  }

  function visible(el){
    if (!el || el.closest('[hidden]')) return false;
    if (el.hasAttribute('hidden')) return false;
    return true;
  }

  function stepTarget(s){
    if (!s.target) return null;
    var el = document.querySelector(s.target);
    return visible(el) ? el : null;
  }

  function start(){
    // Only the stops this client actually has.
    steps = STEPS.filter(function(s){ return !s.target || stepTarget(s); });
    if (!steps.length) return;
    // The tour lives on the Start Line.
    var home = document.querySelector('[data-portal-tab="portal"]');
    if (home && !home.classList.contains('is-active')) home.click();
    if (!root) build();
    lastFocus = document.activeElement;
    document.body.appendChild(root);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    go(0);
  }

  function setMenu(open){
    var tabs = $('cpPortalTabs'); if (!tabs) return;
    tabs.classList.toggle('is-menu-open', open);
    var b = $('cpPortalMenuBtn'); if (b) b.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  function go(n){
    if (n < 0) return;
    if (n >= steps.length) { finish(); return; }
    idx = n;
    var s = steps[n];
    var useMenu = !!(s.tab && phoneTabs());
    setMenu(useMenu);
    current = stepTarget(s);
    $('cpTourStep').textContent = (n + 1) + ' of ' + steps.length;
    $('cpTourTitle').textContent = s.title;
    $('cpTourText').textContent = s.text;
    $('cpTourBar').style.width = Math.round((n + 1) / steps.length * 100) + '%';
    root.querySelector('[data-tour="back"]').style.visibility = n === 0 ? 'hidden' : '';
    root.querySelector('[data-tour="next"]').textContent = n === steps.length - 1 ? 'Finish' : n === 0 ? 'Let’s go' : 'Next';
    root.querySelector('[data-tour="skip"]').style.visibility = n === steps.length - 1 ? 'hidden' : '';
    root.classList.toggle('cp-tour--center', !current);
    if (current) {
      // On phones the tabs sit at the top in the menu: scroll to the menu.
      var scrollEl = useMenu ? $('cpPortalTabs') : current;
      var r = scrollEl.getBoundingClientRect();
      var inView = r.top >= 70 && r.bottom <= window.innerHeight - 220;
      if (!inView) scrollEl.scrollIntoView({ block: useMenu ? 'start' : 'center', behavior: reduceMotion() ? 'auto' : 'smooth' });
    }
    place();
    setTimeout(place, 350); // after the smooth scroll settles
    root.querySelector('[data-tour="next"]').focus({ preventScroll: true });
  }

  function place(){
    if (!root || !root.parentNode) return;
    var bw = bubble.offsetWidth, bh = bubble.offsetHeight;
    var vw = window.innerWidth, vh = window.innerHeight, pad = 16;
    if (!current) {
      bubble.style.left = Math.round((vw - bw) / 2) + 'px';
      bubble.style.top = Math.round((vh - bh) / 2) + 'px';
      return;
    }
    var r = current.getBoundingClientRect(), gap = 6;
    spot.style.top = (r.top - gap) + 'px';
    spot.style.left = (r.left - gap) + 'px';
    spot.style.width = (r.width + gap * 2) + 'px';
    spot.style.height = (r.height + gap * 2) + 'px';
    var arrowH = 44, cx = Math.max(pad + 22, Math.min(vw - pad - 22, r.left + r.width / 2));
    // Bubble goes below the target when there's room, otherwise above.
    var below = r.bottom + gap + arrowH + bh + pad <= vh || r.top < vh / 2;
    var top;
    if (below) {
      arrow.classList.remove('is-down');
      arrow.style.top = (r.bottom + gap + 2) + 'px';
      top = r.bottom + gap + arrowH + 6;
    } else {
      arrow.classList.add('is-down');
      arrow.style.top = (r.top - gap - arrowH - 2) + 'px';
      top = r.top - gap - arrowH - 6 - bh;
    }
    arrow.style.left = cx + 'px';
    top = Math.max(pad, Math.min(vh - bh - pad, top));
    var left = Math.max(pad, Math.min(vw - bw - pad, cx - bw / 2));
    bubble.style.top = Math.round(top) + 'px';
    bubble.style.left = Math.round(left) + 'px';
  }

  function onKey(e){
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); go(idx + 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); go(idx - 1); }
    else if (e.key === 'Tab') {
      // Keep focus inside the bubble.
      var f = [].slice.call(bubble.querySelectorAll('button')).filter(function(b){ return b.style.visibility !== 'hidden'; });
      var i = f.indexOf(document.activeElement);
      e.preventDefault();
      f[(i + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
    }
  }

  function finish(){
    if (!root || !root.parentNode) return;
    setMenu(false);
    root.parentNode.removeChild(root);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', place);
    window.removeEventListener('scroll', place, true);
    current = null;
    markDone();
    var back = $('cpTourStart') || lastFocus;
    if (back && back.focus) back.focus({ preventScroll: true });
  }

  renderCard();
  window.ccPortalTour = { start: start };
})();
