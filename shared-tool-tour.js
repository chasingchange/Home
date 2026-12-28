/* ─── Tool Tours ───────────────────────────────────────────────────────────
   A "Take a tour" button that sits in the same spot (bottom-left corner) on
   every tool page in the Body / Art / Mind / Soul / Career / Life menus. It
   runs a 30–60 second walk-through of that tool: a spotlight and a bouncing
   arrow point at each part while a bubble explains it in a line or two.

   shared-global-nav.js loads this file on every page. The button only shows
   on pages that have a tour in TOURS below, so nothing else changes.

   KEEP IT CURRENT (see CLAUDE.md → "Tool tours"): whenever a tool is added,
   removed, renamed, moved, or gains/loses a feature a user sees, update its
   entry here and bump that tour's `v` so people who already took it see a
   "New" dot on the button again.

   Each tour: { path, title, v, steps } where
     path   the tool's page, the same as its `path` in shared-tools.js
     v      version; bump when stops are added or changed in a way worth
            re-showing
     steps  [{ target, title, text, area }]
              target  CSS selector of the thing to point at (first visible
                      match wins; a comma list is fine). Leave it out for a
                      stop in the middle of the screen.
              area    optional: spotlight the nearest ancestor matching this
                      selector instead of the target itself (e.g. a whole card).
   A stop whose target isn't on the page (or is hidden right now) is skipped,
   so stops for a mode or screen the user isn't on simply don't show. */
(function () {
  'use strict';
  if (window.ccToolTour) return;

  var TOURS = {
    // ── Body · Fitness ────────────────────────────────────────────────────
    'strength-calculator': {
      path: '1RM Calculator/Index.html', title: 'Strength Calculator', v: 1,
      steps: [
        { title: 'Strength Calculator', text: 'Estimate your one-rep max and see how you stack up. Takes about 30 seconds.' },
        { target: '.mode-btn', area: 'div', title: 'Pick a mode',
          text: 'General Strength works for any lift. Powerlifting scores a squat, bench and deadlift total.' },
        { target: '#weight', area: 'section, .rounded-3xl', title: 'About you',
          text: 'Sex, age, bodyweight and height set the standards you’re measured against.' },
        { target: '#exercise', title: 'Pick a lift', text: 'Search or browse by category to choose the exercise.' },
        { target: '#calcSetBtn', title: 'Enter a recent set',
          text: 'Type the weight and reps of a hard set, then tap Calculate 1RM.' },
        { target: '#tiersBody', area: 'table', title: 'Where you stand',
          text: 'Your level for this lift, from Beginner to Athlete, and what the next level takes.' },
        { target: '#workBody', area: 'table', title: 'Training weights',
          text: 'What to load for each rep range, worked out from your 1RM.' },
        { target: '#plLiftsBody', area: 'table', title: 'Your three lifts',
          text: 'Enter a top set for squat, bench and deadlift to get your estimated total and score.' },
        { target: '#oneRmExportActions, #plExportActions', title: 'Save it', text: 'Download your numbers as a PDF.' }
      ]
    },
    'split-sculptor': {
      path: 'split-sculptor/', title: 'Split Sculptor', v: 2,
      steps: [
        { title: 'Split Sculptor', text: 'Answer a few questions and get a training week built around your goal, schedule and equipment.' },
        { target: '#step-progress', title: 'Your progress', text: 'Shows which of the 8 steps you’re on. Tap a segment to jump to it.' },
        { target: '#s1.active, #s2.active, #s3.active, #s4.active, #s5.active, #s6.active', title: 'One question at a time',
          text: 'Tap the option that fits. You can change any answer later.' },
        { target: '#s7.active #builder-day-tabs', title: 'Your days', text: 'Your week comes filled in. Tap a day to see it, or add one.' },
        { target: '#s7.active [data-priority]', area: '.ss-seg', title: 'Priority Target', text: 'The muscle that day focuses on. Change it and the day updates.' },
        { target: '#s7.active [data-swap]', area: '.ss-ex', title: 'Swap an exercise', text: 'Don’t like one? Tap Swap for top picks, search, or type your own. Tap the sets and reps to change them.' },
        { target: '#s7.active #weekly-volume-summary', title: 'Weekly sets', text: 'How many sets each muscle gets, next to its target.' },
        { target: '#next-btn', title: 'Next and Back', text: 'Move through the steps and your training days.' },
        { title: 'Your split', text: 'At the end you get your full week of sessions, ready to save, print or send.' }
      ]
    },
    'exercise-matrix': {
      path: 'exercise-matrix/', title: 'Exercise Matrix', v: 1,
      steps: [
        { title: 'Exercise Matrix', text: 'Every exercise we use, with the muscles it hits, the equipment and how hard it is.' },
        { target: '#searchInput', title: 'Search', text: 'Type a name, a pattern like “hinge”, or a word like “unilateral”.' },
        { target: '#muscleFilter', area: '.grid', title: 'Filters',
          text: 'Narrow the list by muscle, equipment, type and difficulty.' },
        { target: '#resultCount', title: 'How many match', text: 'Updates as you search and filter.' },
        { target: '#matrixBody', area: 'table', title: 'The matrix', text: 'Each row is one exercise with its main and helper muscles.' }
      ]
    },
    'race-planner': {
      path: 'race-planner/', title: 'Race Planner', v: 2,
      steps: [
        { title: 'Race Planner', text: 'Build a week-by-week running plan for your race. About a minute to set up.' },
        { target: '#distanceGroup', area: 'section', title: 'Your race', text: 'Pick the distance, the race date and how many weeks to train.' },
        { target: '#goalGroup', area: 'section', title: 'Your goal', text: 'Just finish, or aim for a goal time.' },
        { target: '#longRunInput', area: 'section', title: 'Where you are now',
          text: 'Your current longest run and easy run, so the plan starts at the right level.' },
        { target: '#countGroup', area: 'section', title: 'Your week',
          text: 'How many days you run, which day is the long run, and which days you lift.' },
        { target: '#paceList', area: 'section', title: 'Your paces', text: 'Target pace for each kind of run, worked out from your goal.' },
        { target: '#saveBtn', area: 'section', title: 'Save, print or copy', text: 'Keep your plan, print it, or copy it to send.' },
        { target: '#rpVersions', title: 'Go back to an older plan', text: 'Saving over a plan keeps the old one here. Restore it any time.' },
        { target: '#gcalCard', title: 'Add to your calendar', text: 'Put every run on your Google Calendar at the time you choose.' },
        { target: '#weeksList', area: 'section', title: 'Week by week', text: 'Every week of the plan. Tap a week to open it.' }
      ]
    },
    'strong-analysis': {
      path: 'strong-analysis/', title: 'Strong Analysis Tool', v: 1,
      steps: [
        { title: 'Strong Analysis Tool', text: 'Turn your Strong app history into charts of your lifts, volume and progress.' },
        { target: '#sxDrop', area: 'section', title: 'Upload your export',
          text: 'Drop in the CSV from Strong. The steps to get it are right underneath.' },
        { target: '#sxUnit', title: 'Pounds or kilos', text: 'Pick the unit your Strong file uses.' },
        { target: '#sxPicker', title: 'Choose a client', text: 'Coaches: pick whose workouts to save this to.' },
        { target: '#sxSaveStatus', area: 'section, aside', title: 'Saved for you',
          text: 'Signed in, your workouts are saved and show on your Body page.' },
        { target: '#sxView', title: 'Your results', text: 'Charts and records appear here once a file is loaded.' }
      ]
    },
    // ── Body · Review ─────────────────────────────────────────────────────
    'body-scan-reader': {
      path: 'body-scan-reader/', title: 'Body Scan Reader', v: 2,
      steps: [
        { title: 'Body Scan Reader', text: 'Turn an InBody, BodySpec or DEXA report into clear charts. About 30 seconds.' },
        { target: '#bsDrop', area: 'section', title: 'Add your report',
          text: 'Drop in the PDF, a screenshot or a photo. You can also paste a link, or type the numbers by hand.' },
        { target: '#bsUnit', area: 'section', title: 'Units and ranges', text: 'Show pounds or kilos, and pick male or female for the body fat ranges.' },
        { target: '#bsPicker', title: 'Choose a client', text: 'Coaches: pick whose Body page to save scans to.' },
        { target: '#bsScans', area: 'section', title: 'Your scans',
          text: 'Every scan you add is listed here. Signed in, they save to your Body page under Review.' },
        { target: '.bs-tiles', title: 'The headline numbers', text: 'Weight, body fat, lean and fat mass, with the change since your last scan.' },
        { target: '#bsMap', title: 'Body map', text: 'Lean and fat for each arm, leg and your trunk, and whether your sides are balanced.' },
        { target: '#bsTrend', title: 'Over time', text: 'With two or more scans, pick any value to chart its change.' },
        { target: '#bsEdit', title: 'Check the numbers', text: 'Reading reports isn’t perfect. Fix or fill in any value here and save.' }
      ]
    },
    // ── Body · Nutrition ──────────────────────────────────────────────────
    'macro-calculator': {
      path: 'macro/', title: 'Macro Calculator', v: 1,
      steps: [
        { title: 'Macro Calculator', text: 'Find your daily calories and protein, carbs and fat for your goal. About 30 seconds.' },
        { target: '#weightInput', area: 'section', title: 'About you', text: 'Units, weight, age, height, sex, and body fat if you know it.' },
        { target: '#activityList', area: 'section', title: 'Activity level', text: 'Pick how active a normal week is for you.' },
        { target: '#lookLean', area: 'section', title: 'Physique ranges', text: 'See what lean, athletic and muscular look like at your height.' },
        { target: '#modeStandard', area: 'section', title: 'Your goal',
          text: 'Lose, maintain or gain, or aim for a target weight or body fat, at the pace you choose.' },
        { target: '#mcHero', title: 'Your calories', text: 'Your daily target, updated as you change anything.' },
        { target: '#mcMacros', title: 'Your macros', text: 'Protein, carbs and fat in grams for each day.' },
        { target: '#saveTargetsBtn', title: 'Save it', text: 'Save your targets to your profile, or save them as an image.' }
      ]
    },
    'meal-prep-matrix': {
      path: 'meal-prep-matrix/', title: 'Meal Prep Matrix', v: 3,
      steps: [
        { title: 'Meal Prep Matrix', text: 'Pick a day of meals from recipes that fit your macros.' },
        { target: '#mxMeals', title: 'Choose a meal', text: 'Breakfast, lunch, dinner or snacks.' },
        { target: '#mxSearch', title: 'Search and filter', text: 'Find a recipe by name, or tap a tag to narrow the list.' },
        { target: '#mxCols', title: 'Macros', text: 'Calories, protein, carbs and fat for one serving. Tap a column to sort by it.' },
        { target: '#mxList', title: 'Recipes', text: 'Tap a recipe to see how to make it and add it to your Cook Book or a meal plan. Tap + to shortlist it.' },
        { target: '#mxDay', area: 'aside, section', title: 'Your picks', text: 'Your day adds up here with its totals.' },
        { target: '#mxPicksSave', title: 'Save your picks', text: 'Add them all to your Cook Book or a meal plan, like your ideal day, in one tap.' },
        { target: '#mxCopy, #mxDayActions', title: 'Take it with you', text: 'Copy your day to share it.' }
      ]
    },
    'meal-delivery': {
      path: 'meal-delivery/', title: 'Meal Service Delivery', v: 1,
      steps: [
        { title: 'Meal Service Delivery', text: 'Compare meal kits and pre-made meals side by side.' },
        { target: '#mdPrice', area: '#mdFilters', title: 'Filter', text: 'Set your max cost per serving, how much cooking you want, and fridge or frozen.' },
        { target: '#mdDiets', title: 'Diet', text: 'Tap a diet to only see services that fit it.' },
        { target: '#mdList .md-svc', title: 'Each service', text: 'Price, time to eat and plan sizes. Tap the logo to visit the site.' },
        { target: '#mdLocal', title: 'Go local', text: 'A local meal prep kitchen is often cheaper and fresher. Here’s how to find one.' }
      ]
    },
    'food-log': {
      path: 'food-log/', title: 'The Food Log', v: 6,
      steps: [
        { title: 'The Food Log', text: 'Turn your food log into charts of your calories, macros and habits. About 30 seconds.' },
        { target: '#flDrop', area: 'section', title: 'Upload your log',
          text: 'Drop in the PDF, Excel or CSV file from your tracking app. Where to find it is right underneath.' },
        { target: '#flTargets', area: 'section', title: 'Your targets', text: 'Type your daily goals and they show on the charts.' },
        { target: '#flPicker', title: 'Choose a client', text: 'Coaches: pick whose Nutrition page to save this to.' },
        { target: '#flStatus', area: 'section', title: 'Saved for you',
          text: 'Signed in, your log saves to your Nutrition page. Older copies are kept so you can go back.' },
        { target: '#flSample', title: 'Just looking?', text: 'Try sample data to see how it works before you upload.' },
        { target: '#fdFilters', title: 'Pick what to see', text: 'Choose the dates, then calories or a macro. The charts follow.' },
        { target: '#fdTiles', title: 'Your averages', text: 'What you eat on a typical logged day, next to your targets.' },
        { target: '#fdMain', area: 'section', title: 'Over time', text: 'Point at a bar for its number. Tap a day to see its foods.' },
        { target: '.fd-dayview', title: 'What you ate', text: 'Every food that day, meal by meal, with amounts and times if your file has them.' },
        { target: '.fd-timescard', title: 'Meal times', text: 'When you usually eat each meal, and how much that moves around.' },
        { target: '.fd-over', title: 'Where overeating might happen', text: 'Patterns behind your high days. The cards below it show likely culprits, meals and your highest days.' },
        { target: '#fdWeek', area: 'section', title: 'Your week', text: 'See which days run high or low.' },
        { target: '#fdFoods', area: 'section', title: 'Top foods', text: 'Your top 15. Rank them by calories, protein, carbs, fat or times logged.' },
        { target: '#fdDays', title: 'Every number', text: 'Open this for the full list, day by day.' }
      ]
    },
    // ── Art ───────────────────────────────────────────────────────────────
    'word-counter': {
      path: 'art/scriptor-system/', title: 'The Word Counter', v: 1,
      steps: [
        { title: 'The Word Counter', text: 'Set a word goal for your novel and log what you write each day.' },
        { target: '#app form', title: 'Start a project', text: 'Create a novel, or a series that holds several books.' },
        { target: '[data-np="projTitle"]', title: 'Your project', text: 'The novel you’re working on. Switch projects any time.' },
        { target: '#wordSetupForm', title: 'Set your goal', text: 'Your target word count and the date you want to finish.' },
        { target: '#wordUpdateForm', title: 'Write today', text: 'Log today’s words. Your pace and finish date update.' },
        { title: 'Progress', text: 'Your progress bar and writing log sit below, so you can see every day you showed up.' }
      ]
    },
    'moments-map': {
      path: 'art/moments-map/', title: 'The Moments Map', v: 1,
      steps: [
        { title: 'The Moments Map', text: 'Plan your story beat by beat, act by act.' },
        { target: '#app form', title: 'Start a project', text: 'Create a novel, or a series that holds several books.' },
        { target: '[data-np="projTitle"]', title: 'Your project', text: 'The novel you’re mapping. Switch projects any time.' },
        { target: '[data-ending]', area: 'section', title: 'Pick your ending', text: 'Choose the kind of ending first. It shapes every moment before it.' },
        { target: '[data-moment]', area: 'section', title: 'The moments',
          text: 'Each act has key moments. Write what happens in each one and tick it off when it’s done.' }
      ]
    },
    'character-studio': {
      path: 'art/characters/', title: 'The Character Studio', v: 1,
      steps: [
        { title: 'The Character Studio', text: 'Keep your whole cast in one place: who they are, and how they’re related.' },
        { target: '#app form', title: 'Start a project', text: 'Create a novel, or a series that holds several books.' },
        { target: '[data-np="projTitle"]', title: 'Your project', text: 'Characters are kept per novel or series.' },
        { target: '[data-view="cast"]', title: 'Cast', text: 'Add characters and fill in their role, looks and story.' },
        { target: '[data-view="families"]', title: 'Families', text: 'Group characters into families and see how they connect.' }
      ]
    },
    // ── Mind ──────────────────────────────────────────────────────────────
    'gagging-the-critic': {
      path: 'gagging-the-critic/', title: 'Gagging the Critic', v: 1,
      steps: [
        { title: 'Gagging the Critic', text: 'Five short steps to take the sting out of a harsh thought.' },
        { target: '#negativeThought', title: '1. Write the thought', text: 'Put down exactly what your inner critic is saying.' },
        { target: '#evidence', title: '2. Fact or feeling?', text: 'Decide which it is, and note the evidence for it.' },
        { target: '#worstCase', title: '3. Worst case', text: 'What’s the worst that could really happen?' },
        { target: '#likelyCase', title: '4. Likely case', text: 'What’s most likely to happen?' },
        { target: '#wiserResponse', title: '5. A wiser answer', text: 'What would you tell a friend who thought this?' },
        { target: '#generateSummaryBtn', title: 'Perspective Shift', text: 'Pull your answers into one summary.' },
        { target: '#copyBtn', area: 'div', title: 'Keep it', text: 'Copy, print or download it. Reset to start a new one.' }
      ]
    },
    'i-am-worksheet': {
      path: 'i-am-worksheet/', title: 'I AM Worksheet', v: 1,
      steps: [
        { title: 'I AM Worksheet', text: 'Name who you are today, the habits behind it, and who you want to be.' },
        { target: '#worksheet article', title: 'The steps', text: 'Read these first. The worksheet follows them in order.' },
        { target: '[data-group="iam"]', area: 'article', title: 'I AM', text: 'Write the identities that describe you right now, good and bad.' },
        { target: '#worksheet article:nth-of-type(3)', title: 'Habits', text: 'Next to each one, add the habits that keep it true.' },
        { target: '#worksheet article:nth-of-type(4)', title: 'I AM Redux', text: 'Rewrite the ones you want to change into who you’re becoming.' },
        { target: '#downloadImageBtn', area: 'div', title: 'Save it', text: 'Download it as an image or PDF.' }
      ]
    },
    // ── Career ────────────────────────────────────────────────────────────
    'career-fit-calculator': {
      path: 'career-core/', title: '5 Ps Career Fit Calculator', v: 1,
      steps: [
        { title: '5 Ps Career Fit Calculator', text: 'Score a job or career against what matters to you.' },
        { target: '#passion1', area: 'section > div, .rounded-3xl', title: '1. Define your 5 Ps',
          text: 'Passion, Place, Problem, People and Pay: write what you want for each.' },
        { target: '#calculateBtn', area: 'div', title: '2. Score it', text: 'Rate how well the role fits each P, then calculate.' },
        { target: '#scorePrompt', area: 'div', title: '3. Results', text: 'Your fit score and a reality check on pay.' },
        { target: '#reflection', title: '4. Reflect', text: 'One honest answer about what the score tells you.' },
        { target: '#copySummaryBtn', area: 'div', title: '5. Save it', text: 'Copy or print your summary.' }
      ]
    },
    'proletariat': {
      path: 'career-core/proletariat/', title: 'The Proletariat', v: 1,
      steps: [
        { title: 'The Proletariat', text: 'What a job search really takes, and how to make each application count.' },
        { target: '#cold-apps', area: 'section', title: 'Run your numbers',
          text: 'Enter applications, interviews and offers for each approach to see which works best for you.' },
        { title: 'Then read on', text: 'How to follow up, a simple weekly plan, and when to let an application go.' }
      ]
    },
    // ── Life ──────────────────────────────────────────────────────────────
    'founders-calendar': {
      path: 'founders-calendar/', title: 'Founder’s Calendar', v: 1,
      steps: [
        { title: 'Founder’s Calendar', text: 'Plan your week around the six cores before it starts.' },
        { target: '#dayGrid', title: 'Your days', text: 'Add what you’ll do each day and tag it with a core.' },
        { target: '#coreTotals', area: 'section', title: 'Weekly core balance', text: 'See how your time splits across Body, Art, Mind, Soul, Career and Life.' },
        { target: '#saveWeekBtn', area: 'div', title: 'Save and share', text: 'Save the week, export it, or save it as an image.' }
      ]
    },
    'companion-chart': {
      path: 'companion-chart/', title: 'The Companion Chart', v: 1,
      steps: [
        { title: 'The Companion Chart', text: 'Weigh the people you’re considering against what matters to you.' },
        { target: '#chartGrid', title: 'The chart', text: 'Name what matters, weight it, then score each person.' },
        { target: '#copyBtn', area: 'div', title: 'Keep it', text: 'Copy or print your chart. Reset to start over.' }
      ]
    }
  };

  // ─── Which tool is this page? ────────────────────────────────────────────
  var script = document.currentScript;
  var root = script && script.src ? new URL(script.src, location.href).pathname.replace(/[^/]*$/, '') : '/';
  function norm(p) {
    try { p = decodeURIComponent(p); } catch (e) {}
    return p.replace(/index\.html$/i, '').toLowerCase();
  }
  var here = location.pathname;
  if (here.indexOf(root) === 0) here = here.slice(root.length);
  here = norm(here);
  var toolId = null, tour = null;
  Object.keys(TOURS).forEach(function (id) {
    if (norm(TOURS[id].path) === here) { toolId = id; tour = TOURS[id]; }
  });
  if (!tour) return;

  var DONE_KEY = 'cc-tool-tour-done:' + toolId;
  function doneVersion() { try { return parseInt(localStorage.getItem(DONE_KEY), 10) || 0; } catch (e) { return 0; } }
  function markDone() { try { localStorage.setItem(DONE_KEY, String(tour.v)); } catch (e) {} renderButton(); }
  function reduceMotion() { return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches; }
  function $(id) { return document.getElementById(id); }

  // ─── Styles ──────────────────────────────────────────────────────────────
  var css = ''
    + '.cc-tt-btn{position:fixed;left:max(16px,env(safe-area-inset-left,0px));bottom:max(16px,env(safe-area-inset-bottom,0px));z-index:9000;display:inline-flex;align-items:center;gap:8px;height:42px;padding:0 18px 0 8px;border:0;border-radius:21px;background:#071f35;color:#fff;font-family:"Raleway","Muli",system-ui,sans-serif;font-weight:800;font-size:14px;letter-spacing:.01em;cursor:pointer;box-shadow:0 10px 26px rgba(7,31,53,.28);}'
    + '.cc-tt-btn:hover{background:#0c2d4c;}'
    + '.cc-tt-btn:focus-visible{outline:3px solid #77d770;outline-offset:3px;}'
    + '.cc-tt-btn-q{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:50%;background:#77d770;color:#071f35;font-size:15px;font-weight:900;}'
    + '.cc-tt-btn-new{position:absolute;top:-3px;right:-3px;width:12px;height:12px;border-radius:50%;background:#f02348;border:2px solid #fff;}'
    + '@media (max-width:640px){.cc-tt-btn{height:38px;font-size:13px;padding:0 14px 0 6px;}.cc-tt-btn-q{width:26px;height:26px;}}'
    + '@media print{.cc-tt-btn,.cc-tt{display:none!important;}}'
    + '.cc-tt{position:fixed;inset:0;z-index:10400;font-family:"Muli","Mulish",system-ui,sans-serif;}'
    + '.cc-tt-catch{position:absolute;inset:0;}'
    + '.cc-tt-spot{position:fixed;border-radius:14px;box-shadow:0 0 0 3px #77d770,0 0 0 9999px rgba(7,31,53,.55);pointer-events:none;transition:top .3s ease,left .3s ease,width .3s ease,height .3s ease;}'
    + '.cc-tt--center .cc-tt-spot{top:50%!important;left:50%!important;width:0!important;height:0!important;box-shadow:0 0 0 9999px rgba(7,31,53,.55);}'
    + '.cc-tt-arrow{position:fixed;width:44px;height:44px;margin-left:-22px;color:#77d770;pointer-events:none;filter:drop-shadow(0 4px 10px rgba(0,0,0,.3));transition:top .3s ease,left .3s ease;}'
    + '.cc-tt-arrow svg{display:block;width:100%;height:100%;animation:ccTtBob 1s ease-in-out infinite;}'
    + '.cc-tt-arrow.is-down svg{transform:rotate(180deg);animation-name:ccTtBobDown;}'
    + '.cc-tt--center .cc-tt-arrow{display:none;}'
    + '@keyframes ccTtBob{0%,100%{transform:translateY(0)}50%{transform:translateY(-8px)}}'
    + '@keyframes ccTtBobDown{0%,100%{transform:rotate(180deg) translateY(0)}50%{transform:rotate(180deg) translateY(-8px)}}'
    + '@media (prefers-reduced-motion: reduce){.cc-tt-arrow svg{animation:none!important;}.cc-tt-spot,.cc-tt-arrow,.cc-tt-bubble{transition:none!important;}}'
    + '.cc-tt-bubble{position:fixed;width:min(340px,calc(100vw - 32px));box-sizing:border-box;background:#fff;color:#071f35;border-radius:18px;padding:20px 20px 16px;box-shadow:0 18px 50px rgba(7,31,53,.35);transition:top .3s ease,left .3s ease;text-align:left;}'
    + '.cc-tt-step{margin:0;font-family:"Raleway",sans-serif;font-size:11px;font-weight:800;letter-spacing:.16em;text-transform:uppercase;color:rgba(7,31,53,.45);}'
    + '.cc-tt-title{margin:6px 0;font-family:"Raleway",sans-serif;font-weight:800;font-size:19px;letter-spacing:-.01em;line-height:1.25;color:#071f35;}'
    + '.cc-tt-text{margin:0;font-size:15px;line-height:1.5;color:rgba(7,31,53,.75);}'
    + '.cc-tt-bar{height:4px;border-radius:2px;background:rgba(7,31,53,.08);margin:16px 0 14px;overflow:hidden;}'
    + '.cc-tt-bar span{display:block;height:100%;background:#77d770;border-radius:2px;transition:width .3s ease;}'
    + '.cc-tt-actions{display:flex;align-items:center;gap:8px;}'
    + '.cc-tt-skip{all:unset;cursor:pointer;font-size:13px;font-weight:700;color:rgba(7,31,53,.5);margin-right:auto;}'
    + '.cc-tt-back,.cc-tt-next{all:unset;cursor:pointer;height:38px;padding:0 18px;border-radius:19px;font-family:"Raleway",sans-serif;font-weight:800;font-size:14px;display:inline-flex;align-items:center;}'
    + '.cc-tt-back{color:#071f35;border:1px solid rgba(7,31,53,.15);box-sizing:border-box;}'
    + '.cc-tt-next{background:#071f35;color:#fff;}'
    + '.cc-tt-skip:focus-visible,.cc-tt-back:focus-visible,.cc-tt-next:focus-visible{outline:2px solid #77d770;outline-offset:2px;}';

  // ─── The button ──────────────────────────────────────────────────────────
  var btn = null;
  function renderButton() {
    if (!btn) return;
    var seen = doneVersion();
    var isNew = seen < tour.v;
    btn.innerHTML = '<span class="cc-tt-btn-q" aria-hidden="true">?</span>'
      + (seen > 0 && isNew ? 'New stops: take the tour' : 'Take a tour')
      + (isNew ? '<span class="cc-tt-btn-new" aria-hidden="true"></span>' : '');
    btn.setAttribute('aria-label', 'Take a tour of the ' + tour.title);
  }
  function mount() {
    var style = document.createElement('style');
    style.id = 'ccToolTourCss';
    style.textContent = css;
    document.head.appendChild(style);
    btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cc-tt-btn';
    btn.id = 'ccToolTourBtn';
    btn.addEventListener('click', start);
    document.body.appendChild(btn);
    renderButton();
  }

  // ─── The tour ────────────────────────────────────────────────────────────
  var layer, spot, arrow, bubble, steps = [], idx = 0, current = null, lastFocus = null;

  function build() {
    layer = document.createElement('div');
    layer.className = 'cc-tt';
    layer.setAttribute('role', 'dialog');
    layer.setAttribute('aria-modal', 'true');
    layer.setAttribute('aria-labelledby', 'ccTtTitle');
    layer.innerHTML = '<div class="cc-tt-catch"></div>'
      + '<div class="cc-tt-spot"></div>'
      + '<div class="cc-tt-arrow" aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2 3 13h6v9h6v-9h6z"/></svg></div>'
      + '<div class="cc-tt-bubble">'
      +   '<p class="cc-tt-step" id="ccTtStep"></p>'
      +   '<h2 class="cc-tt-title" id="ccTtTitle"></h2>'
      +   '<p class="cc-tt-text" id="ccTtText" aria-live="polite"></p>'
      +   '<div class="cc-tt-bar"><span id="ccTtBar"></span></div>'
      +   '<div class="cc-tt-actions">'
      +     '<button type="button" class="cc-tt-skip" data-tt="skip">Skip tour</button>'
      +     '<button type="button" class="cc-tt-back" data-tt="back">Back</button>'
      +     '<button type="button" class="cc-tt-next" data-tt="next">Next</button>'
      +   '</div>'
      + '</div>';
    spot = layer.querySelector('.cc-tt-spot');
    arrow = layer.querySelector('.cc-tt-arrow');
    bubble = layer.querySelector('.cc-tt-bubble');
    layer.addEventListener('click', function (e) {
      e.stopPropagation();
      var b = e.target.closest('[data-tt]'); if (!b) return;
      var a = b.getAttribute('data-tt');
      if (a === 'next') go(idx + 1);
      else if (a === 'back') go(idx - 1);
      else finish();
    });
  }

  function shown(el) {
    if (!el || el.closest('[hidden]')) return false;
    if (!el.getClientRects().length) return false;
    if (getComputedStyle(el).visibility === 'hidden') return false;
    // An empty heading or box (e.g. a title not filled in yet) isn't worth a stop.
    if (!/^(INPUT|SELECT|TEXTAREA|BUTTON|IMG|SVG|CANVAS)$/i.test(el.tagName)
      && !(el.innerText || '').trim() && !el.querySelector('input,select,textarea,button,img,svg,canvas')) return false;
    return true;
  }
  function stepTarget(s) {
    if (!s.target) return null;
    var list = document.querySelectorAll(s.target), el = null;
    for (var i = 0; i < list.length; i++) { if (shown(list[i])) { el = list[i]; break; } }
    if (!el) return null;
    if (s.area) {
      var a = el.parentElement && el.parentElement.closest(s.area);
      // Only widen to the area when it stays a sensible size.
      if (a && shown(a) && a !== document.body && a.getBoundingClientRect().height < window.innerHeight * 0.85) el = a;
    }
    return el;
  }

  function start() {
    steps = tour.steps.filter(function (s) { return !s.target || stepTarget(s); });
    if (!steps.length) return;
    if (!layer) build();
    lastFocus = document.activeElement;
    document.body.appendChild(layer);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    go(0);
  }

  function go(n) {
    if (n < 0) return;
    if (n >= steps.length) { finish(); return; }
    idx = n;
    var s = steps[n];
    current = stepTarget(s);
    $('ccTtStep').textContent = (n + 1) + ' of ' + steps.length;
    $('ccTtTitle').textContent = s.title;
    $('ccTtText').textContent = s.text;
    $('ccTtBar').style.width = Math.round((n + 1) / steps.length * 100) + '%';
    layer.querySelector('[data-tt="back"]').style.visibility = n === 0 ? 'hidden' : '';
    layer.querySelector('[data-tt="next"]').textContent = n === steps.length - 1 ? 'Finish' : n === 0 ? 'Let’s go' : 'Next';
    layer.querySelector('[data-tt="skip"]').style.visibility = n === steps.length - 1 ? 'hidden' : '';
    layer.classList.toggle('cc-tt--center', !current);
    if (current) {
      var r = current.getBoundingClientRect();
      var tall = r.height > window.innerHeight * 0.55;
      var inView = tall ? r.top >= 70 && r.top <= 160 : r.top >= 70 && r.bottom <= window.innerHeight - 220;
      // A long table or grid: show its top, with the bubble over its lower part.
      if (!inView) current.scrollIntoView({ block: tall ? 'start' : 'center', behavior: reduceMotion() ? 'auto' : 'smooth' });
    }
    place();
    setTimeout(place, 400); // after the smooth scroll settles
    layer.querySelector('[data-tt="next"]').focus({ preventScroll: true });
  }

  function place() {
    if (!layer || !layer.parentNode) return;
    var bw = bubble.offsetWidth, bh = bubble.offsetHeight;
    var vw = window.innerWidth, vh = window.innerHeight, pad = 16;
    if (!current) {
      bubble.style.left = Math.round((vw - bw) / 2) + 'px';
      bubble.style.top = Math.round((vh - bh) / 2) + 'px';
      return;
    }
    var full = current.getBoundingClientRect(), gap = 6;
    // Clip to the screen so a very tall target doesn't push the bubble away.
    var top0 = Math.max(full.top, 8), bot0 = Math.min(full.bottom, vh - 8);
    var r = { top: top0, bottom: Math.max(bot0, top0), left: full.left, width: full.width, height: Math.max(0, bot0 - top0) };
    spot.style.top = (r.top - gap) + 'px';
    spot.style.left = (r.left - gap) + 'px';
    spot.style.width = (r.width + gap * 2) + 'px';
    spot.style.height = (r.height + gap * 2) + 'px';
    if (r.height > vh * 0.55) {
      // Tall target: bubble sits over its bottom part, no arrow.
      arrow.style.display = 'none';
      bubble.style.left = Math.round(Math.max(pad, Math.min(vw - bw - pad, r.left + r.width / 2 - bw / 2))) + 'px';
      bubble.style.top = Math.round(vh - bh - pad - 60) + 'px';
      return;
    }
    arrow.style.display = '';
    var arrowH = 44, cx = Math.max(pad + 22, Math.min(vw - pad - 22, r.left + r.width / 2));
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

  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); go(idx + 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); go(idx - 1); }
    else if (e.key === 'Tab') {
      var f = [].slice.call(bubble.querySelectorAll('button')).filter(function (b) { return b.style.visibility !== 'hidden'; });
      var i = f.indexOf(document.activeElement);
      e.preventDefault();
      f[(i + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
    }
  }

  function finish() {
    if (!layer || !layer.parentNode) return;
    layer.parentNode.removeChild(layer);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', place);
    window.removeEventListener('scroll', place, true);
    current = null;
    markDone();
    var back = btn || lastFocus;
    if (back && back.focus) back.focus({ preventScroll: true });
  }

  if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);
  window.ccToolTour = { start: start, tools: Object.keys(TOURS) };
})();
