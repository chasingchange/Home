(function () {

  // Read the auth link type (recovery / invite / magiclink) before Supabase
  // processes and clears the URL hash.
  var urlAuthType = (function(){
    var raw = (window.location.hash || '') + ' ' + (window.location.search || '');
    var m = raw.match(/type=([a-z]+)/);
    return m ? m[1] : null;
  })();

  // A link that failed (expired, already used, or replaced by a newer one)
  // comes back with #error=…&error_code=otp_expired instead of a session.
  // Without this the client just lands on the sign-in screen with no idea
  // why. Remember it so the sign-in screen can say what to do.
  var urlAuthError = (function(){
    var raw = (window.location.hash || '').replace(/^#/, '') + '&' + (window.location.search || '').replace(/^\?/, '');
    var q = new URLSearchParams(raw);
    if (!q.get('error') && !q.get('error_code')) return null;
    return { code: q.get('error_code') || q.get('error'), description: q.get('error_description') || '' };
  })();

  // The tab named in the hash at load (e.g. #goals). Kept so a coach's
  // refresh can reopen the client on that tab after the roster loads.
  var initialHashTab = (window.location.hash || '').replace(/^#/, '');

  // Pre-call gate (chasingchange.co/join, scripts/client_call_gate.sql).
  // ?next=join  — /join sent a signed-out client here to sign in; send them
  //               back once they're in.
  // ?from=join  — /join sent them to fill out the pre-call form; send them
  //               back to /join (where the call link now shows) once it's in.
  // Kept in sessionStorage so it survives the portal rewriting the URL.
  var JOIN_FLAG_KEY = 'ccJoinReturn';
  (function(){
    var q = new URLSearchParams(window.location.search);
    var v = q.get('next') === 'join' ? 'signin' : q.get('from') === 'join' ? 'form' : null;
    if (!v) return;
    try { sessionStorage.setItem(JOIN_FLAG_KEY, v); } catch (e) {}
    q.delete('next'); q.delete('from');
    var search = q.toString() ? '?' + q.toString() : '';
    try { history.replaceState(history.state, '', window.location.pathname + search + window.location.hash); } catch (e) {}
  })();
  function joinFlag(){ try { return sessionStorage.getItem(JOIN_FLAG_KEY); } catch (e) { return null; } }
  function clearJoinFlag(){ try { sessionStorage.removeItem(JOIN_FLAG_KEY); } catch (e) {} }
  var JOIN_PAGE_URL = '../join/';

  // ─── Config ───────────────────────────────────────────────────────────
  // Falls back to the known project values if shared-supabase-config.js
  // wasn't loaded first, so this still works standalone.
  var SUPABASE_URL = window.CC_SUPABASE_URL || 'https://datrgkjqwyfcbmtwwifm.supabase.co';
  var SUPABASE_KEY = window.CC_SUPABASE_KEY || 'sb_publishable_HrGR9fNaldor1FvDa0sDWA_VM3EPTZ9';
  var COACH_EMAIL  = 'tywadebusiness@gmail.com';

  // Calendar connect (Google Calendar / Outlook). Fill in real OAuth client
  // IDs before this goes live — setup steps for both providers are in
  // scripts/client_calendar_connections.sql. Outlook runs entirely in the
  // browser (MSAL keeps it signed in). Google stays connected through the
  // google-calendar-token Edge Function, which holds the refresh token
  // server-side — see scripts/client_google_tokens.sql. Without that
  // function deployed, Google falls back to browser-only sign-in.
  var CALENDAR_CONFIG = {
    googleClientId:    '976458437286-ufpguk5m0aoa3ob8ghjhf1bvqih747h0.apps.googleusercontent.com',
    // calendar.events = read + write events (add / move / remove from the
    // Calendar tab); email = show "Google · you@gmail.com" on the button.
    googleScope:       'https://www.googleapis.com/auth/calendar.events email',
    googleTokenFunction: 'google-calendar-token',
    microsoftClientId: 'YOUR_MICROSOFT_ENTRA_APPLICATION_CLIENT_ID',
    microsoftScopes:   ['Calendars.ReadWrite']
  };
  var CAL_WINDOW_DAYS = 365;   // a year ahead, so far-off events show up too

  var sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

  // The six cores are a fixed set — every client has exactly these six,
  // scored week to week, and always listed in this order: Body, Art, Mind,
  // Soul, Career, Life. Everything else (tasks, notes, metrics, resources,
  // wins) is a free-form list per client, loaded from Supabase.
  var CORE_DEFS = [
    { key:"body",   label:"Body",   color:"#77d770" },
    { key:"art",    label:"Art",    color:"#ffbd59" },
    { key:"mind",   label:"Mind",   color:"#2a9df0" },
    { key:"soul",   label:"Soul",   color:"#aa70d7" },
    { key:"career", label:"Career", color:"#f02348" },
    { key:"life",   label:"Life",   color:"#f58b1c" }
  ];

  function coreColor(key){
    var d = CORE_DEFS.filter(function(c){ return c.key === key; })[0];
    return d ? d.color : '#77d770';
  }

  // Preferred cardio: as broad a menu as makes sense for a general
  // coaching roster, each with a unit-appropriate goal hint (time for
  // steady-state/interval work, distance units that match the modality —
  // yards for swimming, meters for erg work, miles for biking/hiking).
  var CARDIO_OPTIONS = [
    { value:"running",         label:"Running",                          hint:"e.g. 5 miles @ 9:00/mi" },
    { value:"jogging",         label:"Jogging",                          hint:"e.g. 2 miles, easy pace" },
    { value:"walking",         label:"Walking",                          hint:"e.g. 45 min brisk pace" },
    { value:"incline_walking", label:"Incline Walking / Rucking",        hint:"e.g. 30 min @ 12% incline" },
    { value:"hiking",          label:"Hiking",                           hint:"e.g. 4 miles" },
    { value:"cycling_outdoor", label:"Cycling / Biking (Outdoor)",       hint:"e.g. 12 miles" },
    { value:"indoor_cycling",  label:"Indoor Cycling / Spin",            hint:"e.g. 40 min class" },
    { value:"swimming",        label:"Swimming",                        hint:"e.g. 1,000 yards" },
    { value:"rowing",          label:"Rowing (Erg)",                    hint:"e.g. 2,000 meters" },
    { value:"ski_erg",         label:"Ski Erg",                         hint:"e.g. 1,000 meters" },
    { value:"elliptical",      label:"Elliptical",                      hint:"e.g. 30 min" },
    { value:"stairmaster",     label:"Stairmaster / StepMill",          hint:"e.g. 20 min / 60 floors" },
    { value:"stair_climbing",  label:"Stair Climbing (Real Stairs)",    hint:"e.g. 10 flights x 5" },
    { value:"assault_bike",    label:"Assault Bike / Air Bike",         hint:"e.g. 20 cal/min x 10" },
    { value:"jump_rope",       label:"Jump Rope",                       hint:"e.g. 15 min, 3x5min rounds" },
    { value:"hiit",            label:"HIIT / Sprint Intervals",         hint:"e.g. 8x30s sprint / 90s rest" },
    { value:"boxing",          label:"Boxing / Kickboxing Cardio",      hint:"e.g. 30 min bag work" },
    { value:"dance",           label:"Dance Cardio",                    hint:"e.g. 45 min class" },
    { value:"sled",            label:"Sled Push / Pull",                hint:"e.g. 10x20yd pushes" },
    { value:"other",           label:"Other",                           hint:"Describe the goal" }
  ];

  function cardioLabel(value){
    var d = CARDIO_OPTIONS.filter(function(c){ return c.value === value; })[0];
    return d ? d.label : value;
  }

  var FLAG_COLORS = { 'On track':'#77d770', 'Needs a nudge':'#f58b1c', 'At risk':'#f02348' };

  var remDays  = ["Monday","Tuesday","Sunday"];
  var remChans = ["text","email","push"];

  // ─── Program milestone forms ────────────────────────────────────────────
  // Three one-off check-ins tied to where a client is in their program,
  // on top of the weekly pre-call form:
  //
  //   midpoint     halfway through (week 6 of 12, week 12 of 24…)
  //   renewal      a couple of weeks before the end: continuing? same split?
  //                cut or bulk next?
  //   offboarding  the final week: the end-of-program reflection (was the
  //                Notion "Chasing Change Offboarding" form)
  //
  // The coach edits each form's questions and when it's due from the form
  // editor; that version is stored in public.form_settings (key 'pf_<form>',
  // fields = { questions:[…], due:{…} }) and replaces the defaults below.
  // Answers live in public.client_program_forms, one row per client, form
  // and program (scripts/client_program_forms.sql), as an `answers` jsonb
  // keyed by question key — so every question can be reworded, retyped,
  // hidden or deleted.
  //
  // due.mode 'half'       → week ceil(total / 2)
  // due.mode 'before_end' → week total − due.weeks
  var PF_FIELD_TYPES = [
    { key:"text",     label:"Short answer" },
    { key:"textarea", label:"Long answer" },
    { key:"choice",   label:"Pick one" },
    { key:"multi",    label:"Pick any" },
    { key:"scale",    label:"1–5 rating" },
    { key:"date",     label:"Date" }
  ];
  var PROGRAM_FORMS = [
    { key:"midpoint", label:"Midpoint check-in", short:"Midpoint", color:"#f58b1c",
      lede:"You’re halfway through the program. Take a few minutes to look back on the first half and set up the second.",
      due:{ mode:"half", weeks:0 },
      defaults:[
        { key:"overall",           label:"Overall, how is the program going so far?", type:"scale", required:true },
        { key:"biggest_win",       label:"What’s your biggest win from the first half?", type:"textarea", required:true },
        { key:"hardest_part",      label:"What’s been the hardest part so far?", type:"textarea" },
        { key:"goals_still_right", label:"Are the goals you started with still the right goals?", type:"choice", options:["Yes","Mostly — a few tweaks","No, they’ve changed"] },
        { key:"goals_changed",     label:"What’s changed?", type:"textarea", showIf:{ key:"goals_still_right", values:["Mostly — a few tweaks","No, they’ve changed"] } },
        { key:"second_half_focus", label:"What do you want the second half to focus on?", type:"textarea" },
        { key:"more_or_less",      label:"Anything you’d like more (or less) of from me?", type:"textarea" }
      ] },
    // Client-facing names stay neutral: "Next phase" and "Reflection" read the
    // same whether or not the client keeps going (keys stay renewal / offboarding).
    { key:"renewal", label:"Next phase planning", short:"Next phase", color:"#aa70d7",
      lede:"Let’s look ahead. A few questions about where you want to go from here, so we can map out your next phase together.",
      due:{ mode:"before_end", weeks:2 },
      defaults:[
        { key:"continue",         label:"Are you thinking about continuing coaching after this program?", type:"choice", options:["Yes","Maybe — I’d like to talk it through","No, I’m ready to go solo"], required:true },
        { key:"next_length",      label:"If you continue, how long would you like the next block to be?", type:"choice", options:["12 weeks","24 weeks","Month to month","Not sure yet"], showIf:{ key:"continue", values:["Yes","Maybe — I’d like to talk it through"] } },
        { key:"keep_split",       label:"Do you want to keep your current training split?", type:"choice", options:["Keep it","Tweak it","Try something new"] },
        { key:"split_changes",    label:"What would you change about your split?", type:"textarea", showIf:{ key:"keep_split", values:["Tweak it","Try something new"] } },
        { key:"nutrition_phase",  label:"For the next phase, are we…", type:"choice", options:["Continuing the cut","Switching to a bulk","Maintenance / recomp","Not sure — let’s decide together"] },
        { key:"next_focus",       label:"What’s the main thing you want the next phase to focus on?", type:"textarea" },
        { key:"plan_around",      label:"Anything coming up (travel, schedule, life changes) we should plan around?", type:"textarea" },
        { key:"questions",        label:"Any questions about next steps?", type:"textarea" }
      ] },
    // coachFills: the coach fills it in with the client on the final call, so
    // clients never see it (their final week is a regular check-in).
    { key:"offboarding", label:"Program reflection", short:"Reflection", color:"#f02348", coachFills:true,
      lede:"Fill this in with the client during their final call. They don’t see this form; their final week is a regular check-in.",
      due:{ mode:"before_end", weeks:0 },
      defaults:[
        { key:"hoped_for",              label:"When you started, what were you hoping would change most?", type:"textarea" },
        { key:"what_changed",           label:"What actually changed?", type:"textarea" },
        { key:"surprised",              label:"What surprised you about your progress?", type:"textarea" },
        { key:"habits_stuck",           label:"Which habits stuck the strongest?", type:"textarea" },
        { key:"most_proud",             label:"What are you most proud of from this program?", type:"textarea" },
        { key:"old_you",                label:"What are you doing now that “old you” wouldn’t have done?", type:"textarea" },
        { key:"do_differently",         label:"What would you do differently if you restarted the program?", type:"textarea" },
        { key:"still_unclear",          label:"What still feels unclear?", type:"textarea" },
        { key:"most_helpful",           label:"What part of coaching helped you the most?", type:"textarea" },
        { key:"improve_structurally",   label:"What could I improve structurally?", type:"textarea" },
        { key:"tools_confusing",        label:"What tools felt confusing or unnecessary?", type:"textarea" },
        { key:"clarity_of_plan",        label:"Clarity of plan", type:"scale" },
        { key:"accountability_support", label:"Accountability support", type:"scale" },
        { key:"check_ins",              label:"Check-ins", type:"scale" },
        { key:"communication_speed",    label:"Communication speed", type:"scale" },
        { key:"next_goal",              label:"What’s the next goal from here?", type:"textarea" },
        { key:"continued_structure",    label:"Would continued structure help with the next phase?", type:"textarea" },
        { key:"continuation_signal",    label:"Would you be open to any of these?", type:"multi", options:["Testimonial","Referral","Check-in call later","Next phase coaching"] }
      ] }
  ];
  // ─── Onboarding form ────────────────────────────────────────────────────
  // Was the Notion "Chasing Change Audit" form (Onboarding Audit database).
  // A new client fills it in right after they first sign in and set their
  // password, before they see anything else (see the onboarding gate). It
  // shares the milestone forms' machinery (same question types, editor and
  // client_program_forms table, form_key 'onboarding', program_start NULL)
  // but isn't tied to a program week, so it isn't in PROGRAM_FORMS.
  //
  // Question keys match what Import from Notion writes (notion-client-import,
  // AUDIT_FIELDS), so a client brought over from Notion shows the same
  // answers. Like the Notion form, questions for a core only show when the
  // client picks that core. `legacy` = in the Notion database but no longer
  // asked; still shown when an imported audit has them.
  var ONB_CORE_OPTIONS = ['Body', 'Art', 'Mind', 'Soul', 'Career', 'Life'];
  function onbIf(core){ return { key:'cores', values:[core] }; }
  var ONBOARDING_FORM = {
    key:"onboarding", label:"Onboarding form", short:"Onboarding", color:"#77d770",
    lede:"Before we get started, a few questions so your coach can build your personalized program and make the most of your first session. Plan on 10–15 minutes. You can save a draft and come back.",
    defaults:[
      { key:"emergency_contact", label:"Emergency contact", hint:"In the event of a perceived emergency (physical or mental), your coach will contact this person. Ideally someone local to you. Include their name, number and email.", type:"textarea", required:true },
      { key:"ship_address",      label:"Address to ship required equipment", hint:"Chasing Change covers the cost of required equipment like body scales and food scales. Include an address packages can be delivered to (address, city, state, zip), or a local pick-up location (e.g. Whole Foods Market).", type:"textarea", required:true },
      { key:"birthday",          label:"When’s your birthday?", hint:"Used to work out your calorie and macro targets.", type:"date", required:true },
      { key:"cores",             label:"Which core(s) will you be improving on during the program?", hint:"This should be what you and your coach agreed on during your discovery call.", type:"multi", options:ONB_CORE_OPTIONS, required:true },
      { key:"health",            label:"Health & life circumstances", hint:"Any medication, medical or mental health conditions, injuries, physical limitations, major life responsibilities, or anything else that may impact your participation in coaching. If none, put NA.", type:"textarea", required:true },
      // Addictive behaviors & binge patterns (every client, optional)
      { key:"addictive_behaviors", label:"Are there any habits or substances you find hard to moderate or stop?", hint:"Pick any that apply. Only your coach sees this. It helps us plan around triggers, not judge them.", type:"multi", options:["Alcohol","Nicotine / vaping","Cannabis","None of these"] },
      { key:"addictive_details",   label:"Please explain the habit", hint:"How often, how long it’s been a pattern, and whether you want to cut back, quit or just be more aware of it.", type:"textarea", showIf:{ key:"addictive_behaviors", values:["Alcohol","Nicotine / vaping","Cannabis"] } },
      { key:"binge_patterns",      label:"Do any of these binge patterns show up for you?", hint:"Pick any that apply.", type:"multi", options:["Binge eating","Binge drinking","All-or-nothing cycles (a perfect week, then off the rails)","None of these"] },
      { key:"binge_details",       label:"What usually sets off a binge, and what does it look like?", hint:"e.g. stress, boredom, being alone at night, after a hard workout or a strict diet day, weekends. Include how often it happens and how you feel after.", type:"textarea", showIf:{ key:"binge_patterns", values:["Binge eating","Binge drinking","All-or-nothing cycles (a perfect week, then off the rails)"] } },
      { key:"goal",              label:"One goal that would change your identity and life for the better", hint:"Short or long term. e.g. “I want to publish a book that captures gay romance authentically.”", type:"textarea" },
      // Body
      { key:"height",            label:"How tall are you?", hint:"e.g. 5'10\" or 178 cm.", type:"text", showIf:onbIf('Body') },
      { key:"current_weight",    label:"What’s your current weight?", hint:"In lbs.", type:"text", showIf:onbIf('Body') },
      { key:"goal_weight",       label:"What’s your goal weight?", hint:"In lbs. Safe and realistic fat loss is up to 2 lbs per week. Safe and realistic muscle gain is up to 1 lb per week.", type:"text", showIf:onbIf('Body') },
      { key:"nutrition",         label:"Dietary restrictions, allergies or foods you avoid", hint:"e.g. gluten, shellfish, dairy, nuts. If none, put NA.", type:"textarea", showIf:onbIf('Body') },
      { key:"gym_type",          label:"Equipment access", type:"multi", options:["Apartment Gym","Commercial or Local Gym","Home Gym","Currently No Gym Access"], showIf:onbIf('Body') },
      { key:"equipment",         label:"Select the equipment you have", hint:"As in, you know where it is and it works.", type:"multi", options:["I have a working body scale that tracks my body %","I have a working food scale","I have a wearable (Apple Watch/Garmin/Etc.)","I don't have any of this equipment"], showIf:onbIf('Body') },
      { key:"gym_days",          label:"Gym days", hint:"Select 3 days you can realistically work out. Plan to set aside at least an hour per session.", type:"multi", options:["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"], showIf:onbIf('Body') },
      { key:"cardio_days",       label:"Cardio days", hint:"Select 2 days you can realistically do cardio, at least 30 minutes each. They can be the same as or different from your gym days.", type:"multi", options:["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"], showIf:onbIf('Body') },
      { key:"preferred_cardio",  label:"Preferred cardio", hint:"e.g. bike, swim, run, tennis, volleyball.", type:"text", showIf:onbIf('Body') },
      { key:"cardio_goal",       label:"Do you have a cardio goal in mind?", hint:"e.g. if the furthest you’ve run is a mile, maybe a 5K, or bike 25 miles, a half marathon, swim yardage, a HYROX competition.", type:"textarea", showIf:onbIf('Body') },
      { key:"current_split",     label:"Your current split / workout plan", hint:"If you have one, describe it or paste a link (a shared doc, app link or photo link).", type:"textarea", showIf:onbIf('Body') },
      // Mind
      { key:"skill_to_master",   label:"What is one skill you have always wanted to learn or master?", hint:"e.g. coding, horseback riding, gymnastics, painting, writing, public speaking, designing.", type:"textarea", showIf:onbIf('Mind') },
      { key:"passions",          label:"What passions do you have?", hint:"Anything from creative endeavors like writing books to being interested in the mysteries of space.", type:"textarea", showIf:onbIf('Mind') },
      // Art
      { key:"art_goal",          label:"What is your long term art goal?", hint:"e.g. publish a book, film a movie, be on Broadway.", type:"textarea", showIf:onbIf('Art') },
      // Soul
      { key:"religion",          label:"Are you more interested in religion or general mindfulness? Please explain.", hint:"If religion, describe your current relationship with your faith. If mindfulness, your current strategies.", type:"textarea", showIf:onbIf('Soul') },
      // Career
      { key:"employment",        label:"What’s your current role / title / position?", type:"text", showIf:onbIf('Career') },
      { key:"pay",               label:"What’s your ideal yearly salary?", hint:"Try to be realistic. A good rule of thumb is your monthly expenses × 18.", type:"text", showIf:onbIf('Career') },
      { key:"problems",          label:"What problems do you enjoy solving?", type:"textarea", showIf:onbIf('Career') },
      // Life
      { key:"life_systems",      label:"Which of these systems do you currently have in place?", type:"multi", options:["Calendar system","Task management system","Budget system","Fitness routine","Weekly review or reflection","None of the above"], showIf:onbIf('Life') },
      { key:"ideal_life",        label:"If your life felt fully aligned, what would be different?", type:"textarea", showIf:onbIf('Life') },
      { key:"afraid_to_do",      label:"What is one thing you’re afraid to do but always wanted to do?", hint:"e.g. hike Half Dome, skydive, live on my own, start posting on social media, start my own business.", type:"textarea", showIf:onbIf('Life') },
      { key:"additional_notes",  label:"Anything else your coach should know?", hint:"If none, put NA.", type:"textarea" },
      // In the Notion database, not on the form any more.
      { key:"stress_gauge",      label:"Stress gauge", type:"multi", options:["Fitness / Self Image","Artistic Expression / Creation","Mental Health / Emotional Wellbeing","Time Management","Feeling Unfulfilled / Not Challenged","Work / Career","School / Education","Finances","Friendships","Family","Romantic Relationships","Living Environment"], legacy:true },
      { key:"decision_fatigue",  label:"Decision fatigue", type:"multi", options:["Rarely","Sometimes","Often"], legacy:true },
      { key:"timeline",          label:"Timeline", type:"text", legacy:true },
      { key:"job_search",        label:"Job search", type:"text", legacy:true }
    ]
  };
  // Forms that aren't tied to a program week (only onboarding, for now).
  var EXTRA_FORMS = [ONBOARDING_FORM];

  // Live question lists + due rules, replaced by the coach's saved version on load.
  var PF_FIELDS = {}, PF_DUE = {};

  function pfDef(key){ return PROGRAM_FORMS.concat(EXTRA_FORMS).filter(function(p){ return p.key === key; })[0] || null; }

  // Cleans a stored question list. Everything here answers into jsonb, so
  // every question is fully editable (custom:true in the editor's terms).
  function normalizePfFields(list){
    var out = [], seen = {};
    (Array.isArray(list) ? list : []).forEach(function(f){
      if (!f || typeof f.key !== 'string' || seen[f.key] || !/^[a-z0-9_]+$/.test(f.key)) return;
      if (!PF_FIELD_TYPES.some(function(t){ return t.key === f.type; })) return;
      seen[f.key] = true;
      var o = {
        key: f.key, type: f.type, custom: true,
        label: String(f.label || '').trim() || 'Untitled question',
        hint: String(f.hint || '').trim(),
        required: !!f.required,
        legacy: !!f.legacy || !!f.removed
      };
      if (f.removed) o.removed = true;  // deleted by the coach (shared-precall-form.js)
      if (f.type === 'choice' || f.type === 'multi') {
        var opts = (Array.isArray(f.options) ? f.options : []).map(function(x){ return String(x).trim(); }).filter(Boolean);
        o.options = opts.length ? opts : ['Yes','No'];
      }
      if (f.showIf && typeof f.showIf.key === 'string' && Array.isArray(f.showIf.values) && f.showIf.values.length) {
        o.showIf = { key: f.showIf.key, values: f.showIf.values.map(String) };
      }
      out.push(o);
    });
    return out;
  }
  function normalizePfDue(due, fallback){
    var mode = due && (due.mode === 'half' || due.mode === 'before_end') ? due.mode : fallback.mode;
    var weeks = due && isFinite(parseInt(due.weeks, 10)) ? Math.max(0, Math.min(52, parseInt(due.weeks, 10))) : fallback.weeks;
    return { mode: mode, weeks: mode === 'half' ? 0 : weeks };
  }
  PROGRAM_FORMS.forEach(function(p){
    PF_FIELDS[p.key] = normalizePfFields(p.defaults);
    PF_DUE[p.key] = normalizePfDue(null, p.due);
  });
  EXTRA_FORMS.forEach(function(p){ PF_FIELDS[p.key] = normalizePfFields(p.defaults); });

  async function loadProgramForms(){
    var { data, error } = await sb.from('form_settings').select('key, fields').in('key', PROGRAM_FORMS.concat(EXTRA_FORMS).map(function(p){ return 'pf_' + p.key; }));
    if (error || !data) return;
    data.forEach(function(r){
      var p = pfDef(String(r.key).replace(/^pf_/, '')); if (!p || !r.fields) return;
      if (Array.isArray(r.fields.questions) && r.fields.questions.length) PF_FIELDS[p.key] = normalizePfFields(r.fields.questions);
      if (p.key === 'onboarding') PF_FIELDS.onboarding = onbEnsureProfileQs(PF_FIELDS.onboarding);
      if (p.due) PF_DUE[p.key] = normalizePfDue(r.fields.due, p.due);
    });
  }

  // The onboarding form builds the client's profile (birthday, height,
  // current and goal weight), so a saved question list always keeps those
  // questions, unless the coach deleted one (it's still in the list, `removed`). An old "Age" question becomes the birthday one; a missing one
  // goes back where the default form has it.
  var ONB_PROFILE_KEYS = ['birthday', 'height', 'current_weight', 'goal_weight'];
  function onbEnsureProfileQs(list){
    list = list.slice();
    var defs = normalizePfFields(ONBOARDING_FORM.defaults);
    function has(k){ return list.some(function(f){ return f.key === k; }); }
    if (!has('birthday')) {
      var ai = -1;
      list.forEach(function(f, i){ if (ai === -1 && (f.key === 'age' || /^\s*(what(’|'|\s+i)?s\s+your\s+)?age\b/i.test(f.label))) ai = i; });
      if (ai !== -1) list[ai] = Object.assign({}, defs.filter(function(f){ return f.key === 'birthday'; })[0], { required: list[ai].required || true });
    }
    ONB_PROFILE_KEYS.forEach(function(k){
      if (has(k)) return;
      var di = -1;
      defs.forEach(function(f, i){ if (f.key === k) di = i; });
      var at = list.length;
      for (var j = di - 1; j >= 0; j--) {
        var prevKey = defs[j].key, pi = -1;
        list.forEach(function(f, i){ if (f.key === prevKey) pi = i; });
        if (pi !== -1) { at = pi + 1; break; }
      }
      list.splice(at, 0, defs[di]);
    });
    return list;
  }

  // The week a form is due in a program of `total` weeks.
  function pfDueWeek(key, total){
    if (!total) return 0;
    var due = PF_DUE[key];
    var w = due.mode === 'half' ? Math.ceil(total / 2) : total - due.weeks;
    return Math.max(1, Math.min(total, w));
  }
  function pfDueLabel(key){
    var due = PF_DUE[key];
    if (due.mode === 'half') return 'Halfway (week 6 of 12, week 12 of 24)';
    if (!due.weeks) return 'Final week';
    return due.weeks + ' week' + (due.weeks === 1 ? '' : 's') + ' before the end (week ' + (12 - due.weeks) + ' of 12)';
  }
  // Milestone forms that fall in program week `week` of `total`.
  function pfFormsForWeek(week, total){
    if (!week || !total) return [];
    var own = isOwnPortal();
    return PROGRAM_FORMS.filter(function(p){ return pfDueWeek(p.key, total) === week && !(own && p.coachFills); });
  }
  function pfChip(p, text, solid){
    return '<span class="cp-pf-chip' + (solid ? ' cp-pf-chip--solid' : '') + '" style="--pf:' + p.color + '">' + esc(text || p.short) + '</span>';
  }

  // Weekly pre-call form, mirrored from the coach's Notion "Client Pre Call
  // Form". Keys are client_pre_call_submissions columns, so Notion-synced
  // rows and portal submissions render through the same definitions.
  // `showIf` copies the Notion form's conditional logic: a field only
  // appears when the field it depends on has one of the listed answers
  // (e.g. weight, food tracking and workouts only for Body Core clients).
  // `legacy` fields are no longer asked but still show in history.
  //
  // These are the defaults. The coach can reword, reorder, hide and add
  // questions from the "Check-in form" editor; that version is stored in
  // public.form_settings and replaces this list on load (see
  // loadPreCallForm). Questions the coach adds are `custom` and save their
  // answers in the submission's `answers` jsonb column instead of a column
  // of their own.
  var DEFAULT_PRECALL_FIELDS = window.CC_PRECALL.defaults;  // ../shared-precall-form.js
  var PRECALL_FIELDS = DEFAULT_PRECALL_FIELDS.slice();
  var PRECALL_FIELD_TYPES = window.CC_PRECALL.types;
  var preCallFormReady = Promise.resolve();
  var normalizePreCallFields = window.CC_PRECALL.normalize;

  async function loadPreCallForm(){
    var { data, error } = await sb.from('form_settings').select('fields').eq('key', 'pre_call').maybeSingle();
    // No saved version yet (or the table isn't set up): keep the defaults.
    if (error || !data || !Array.isArray(data.fields) || !data.fields.length) return;
    PRECALL_FIELDS = normalizePreCallFields(data.fields);
  }

  // Homework lifecycle: assigned -> in_progress -> submitted -> complete,
  // with needs_revision sending it back to the client. Overdue, On hold and
  // In review are set by the coach only.
  var HW_STATUSES = [
    { key:"assigned",       label:"Not started",    color:"#5b6b7a" },
    { key:"in_progress",    label:"In progress",    color:"#2a9df0" },
    { key:"submitted",      label:"Submitted",      color:"#aa70d7" },
    { key:"review",         label:"In review",      color:"#6a5acd" },
    { key:"needs_revision", label:"Needs revision", color:"#f58b1c" },
    { key:"overdue",        label:"Overdue",        color:"#c01a38" },
    { key:"on_hold",        label:"On hold",        color:"#8a96a3" },
    { key:"complete",       label:"Complete",       color:"#3d9b37" }
  ];
  var HW_CLIENT_STATUSES = ["assigned","in_progress","submitted"];
  // Statuses the client can't move an assignment out of on their own.
  var HW_COACH_LOCKED = ["complete","review","on_hold"];
  // Articles are read, not handed in: the only statuses that make sense.
  var HW_ARTICLE_STATUSES = ["assigned","in_progress","complete"];
  function hwIsArticle(a){ return hwParse(a.instructions).some(function(s){ return s.heading === 'ARTICLE'; }); }
  function isHwAwaitingCoach(a){ return a.status === 'submitted' || a.status === 'review'; }

  var GOAL_STATUSES = [
    { key:"not_started", label:"Not started" },
    { key:"in_progress", label:"In progress" },
    { key:"on_hold",     label:"On hold" },
    { key:"achieved",    label:"Achieved" }
  ];

  // Notion's "Quest" on a goal (scripts/notion_client_import.sql).
  var GOAL_QUESTS = { the_quest:'The Quest', main:'Main Quest', side:'Side Quest' };

  function normalizeGoalStatus(s){
    if (s === 'active' || !s) return 'in_progress';
    return GOAL_STATUSES.some(function(g){ return g.key === s; }) ? s : 'in_progress';
  }

  // Private bucket for homework + check-in uploads (see scripts/client_portal_alpha.sql).
  var UPLOAD_BUCKET = 'client-uploads';
  var MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

  // ─── Runtime state ──────────────────────────────────────────────────────
  var state = { view:"client", openCard:null, openRows:{} };
  var pwOpen = true;
  var pendingUser = null;
  var pendingProfile = null;
  var needsPassword = (urlAuthType === 'invite');
  var currentUser = null;
  var biometricOfferedThisLoad = false;
  // isCoachUser drives every coach-vs-client difference in the UI. In
  // client mode (the coach previewing a client's portal exactly as the
  // client sees it) it is switched off; isCoachSession always keeps the
  // signed-in user's real role, for things that must not change with the
  // preview (calendar tokens, the roster).
  var isCoachUser = false;
  var isCoachSession = false;
  var clientMode = false;
  // The coach's own portal ("My portal" coach tab): the coach uses the portal
  // as a client of their own, so the coach flags are off while it's open.
  var ownPortal = false;
  var coachUser = null;
  var coachProfile = null;
  var ownProfile = null;   // the signed-in client's own profile row (nickname editing)
  // Profile whose nickname the ✎ beside the welcome edits: the client's own
  // row, or — for the coach — the client whose portal is open.
  var nicknameProfile = null;

  var roster = [];          // coach view: [{id,name,route,weekNow,weekTotal,adh,flag,color,next,...}]
  var remQueue = [];
  var hwReviewQueue = [];   // coach view: homework clients have submitted
  var ciWeekByClient = {};  // coach view: client_id -> this week's latest pre-call submission time
  var ciClosedByClient = {}; // coach view: client_id -> every form this week marked Completed
  var ciSubIdsByClient = {}; // coach view: client_id -> ids of this week's pre-call forms
  var ciCoachByClient = {}; // coach view: client_id -> this week's coach note { reviewed, next } (next null = go by calendar)
  var ciCalNext = { status:'idle', ids:{}, week:{} };  // coach view: clients with a meeting on the calendar after this week; week = client_id -> this week's meeting time

  var viewingClientId = null;   // client_id currently shown in the client view
  var viewingClientName = '';   // their first name, for coach-facing copy
  var portalData = null;        // that client's loaded dashboard content

  var calState = { google:calBlankState('google'), outlook:calBlankState('outlook'), meta:{}, ops:[] };
  var googleTokenClient = null;
  var msalInstance = null;
  var msalReady = null;   // promise, resolves once msalInstance.initialize() has run

  var editState = null;         // client being edited in the "Edit portal" form

  // ─── Face ID / Touch ID sign-in (passkeys) ─────────────────────────────
  // Real sign-in, not just a screen lock: the device signs a one-time
  // challenge with a passkey that Face ID / Touch ID unlocks, and the
  // passkey-auth Edge Function checks it against the stored public key
  // before handing back a session. See scripts/client_passkeys.sql.
  var PASSKEY_FUNCTION      = 'passkey-auth';
  var PASSKEY_EMAIL_KEY     = 'cpPasskeyEmail';     // who turned it on, on this device
  // emails already asked on this device ("2": asks once more, since the sign-in
  // service wasn't live when the first offer went out).
  var PASSKEY_OFFERED_KEY   = 'cpPasskeyOffered2';
  // After a sign-in the portal stays open on this device for 24 hours; only
  // then does it ask for Face ID again.
  var BIOMETRIC_UNLOCKED_KEY = 'cpBiometricUnlockedAt';
  var BIOMETRIC_LOCK_AFTER_MS = 24 * 60 * 60 * 1000;

  function b64urlToBuf(s){
    s = String(s).replace(/-/g,'+').replace(/_/g,'/');
    while (s.length % 4) s += '=';
    var bin = atob(s), buf = new Uint8Array(bin.length);
    for (var i=0;i<bin.length;i++) buf[i] = bin.charCodeAt(i);
    return buf.buffer;
  }

  function bufToB64url(buf){
    var bytes = new Uint8Array(buf), bin = '';
    for (var i=0;i<bytes.length;i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  }

  function lsGet(k){ try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v){ try { localStorage.setItem(k, v); } catch (e) {} }

  // Face ID / Touch ID sign-in is switched off: it wasn't working reliably.
  // With this false the sign-in button, the unlock screen and the "turn it
  // on" banner never show, and everyone signs in with email. Flip it back to
  // re-enable passkeys (passkey-auth Edge Function is still deployed).
  var BIOMETRIC_ENABLED = false;
  function biometricSupported(){
    return BIOMETRIC_ENABLED && !!(window.PublicKeyCredential && navigator.credentials && window.isSecureContext);
  }

  function platformAuthAvailable(){
    if (!biometricSupported()) return Promise.resolve(false);
    return PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(function(){ return false; });
  }

  // What the device calls it, for button labels.
  var BIOMETRIC_NAME = (function(){
    var ua = navigator.userAgent || '';
    var touchMac = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;   // iPadOS reports as Mac
    if (/iPhone|iPad|iPod/.test(ua) || touchMac) return 'Face ID';
    if (/Macintosh/.test(ua)) return 'Touch ID';
    if (/Windows/.test(ua)) return 'Windows Hello';
    if (/Android/.test(ua)) return 'fingerprint';
    return 'Face ID';
  })();

  function biometricEnabledFor(email){
    return !!(email && biometricSupported() && lsGet(PASSKEY_EMAIL_KEY) === email);
  }

  function markUnlocked(email){
    if (!email) return;
    lsSet(BIOMETRIC_UNLOCKED_KEY, JSON.stringify({ email: email, at: Date.now() }));
  }

  function biometricLockDue(email){
    if (!biometricEnabledFor(email)) return false;
    var last = null;
    try { last = JSON.parse(lsGet(BIOMETRIC_UNLOCKED_KEY) || 'null'); } catch (e) {}
    if (!last || last.email !== email || !isFinite(last.at)) return true;
    var age = Date.now() - last.at;
    return age < 0 || age >= BIOMETRIC_LOCK_AFTER_MS;
  }

  async function passkeyCall(payload){
    var res = await sb.functions.invoke(PASSKEY_FUNCTION, { body: payload });
    if (res.error) {
      var msg = 'unavailable';
      try { var b = await res.error.context.json(); if (b && b.error) msg = b.error; } catch (e) {}
      throw new Error(msg);
    }
    if (!res.data || !res.data.ok) throw new Error((res.data && res.data.error) || 'failed');
    return res.data;
  }

  // Adds a passkey for the signed-in user on this device.
  async function registerBiometric(user){
    var start = await passkeyCall({ action:'register-options' });
    var o = start.options;
    var cred = await navigator.credentials.create({
      publicKey: {
        challenge: b64urlToBuf(o.challenge),
        rp: o.rp,
        user: { id: b64urlToBuf(o.user.id), name: o.user.name, displayName: o.user.displayName },
        pubKeyCredParams: o.pubKeyCredParams,
        timeout: o.timeout,
        attestation: o.attestation,
        excludeCredentials: (o.excludeCredentials || []).map(function(c){ return { id: b64urlToBuf(c.id), type: c.type, transports: c.transports }; }),
        authenticatorSelection: o.authenticatorSelection,
        extensions: o.extensions
      }
    });
    if (!cred) throw new Error('No credential created.');
    var r = cred.response;
    await passkeyCall({
      action: 'register-verify',
      challenge_id: start.challenge_id,
      device_label: BIOMETRIC_NAME + ' · ' + (navigator.platform || ''),
      response: {
        id: cred.id,
        rawId: bufToB64url(cred.rawId),
        type: cred.type,
        authenticatorAttachment: cred.authenticatorAttachment || undefined,
        clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {},
        response: {
          clientDataJSON: bufToB64url(r.clientDataJSON),
          attestationObject: bufToB64url(r.attestationObject),
          transports: r.getTransports ? r.getTransports() : []
        }
      }
    });
    lsSet(PASSKEY_EMAIL_KEY, user.email);
    rememberBiometricAnswer(user.email);
    markUnlocked(user.email);
  }

  // Face ID → verified on the server → a fresh Supabase session.
  async function passkeySignIn(){
    var start = await passkeyCall({ action:'login-options' });
    var o = start.options;
    var assertion = await navigator.credentials.get({
      publicKey: {
        challenge: b64urlToBuf(o.challenge),
        rpId: o.rpId,
        timeout: o.timeout,
        userVerification: o.userVerification,
        allowCredentials: (o.allowCredentials || []).map(function(c){ return { id: b64urlToBuf(c.id), type: c.type, transports: c.transports }; })
      }
    });
    if (!assertion) throw new Error('cancelled');
    var r = assertion.response;
    var done = await passkeyCall({
      action: 'login-verify',
      challenge_id: start.challenge_id,
      response: {
        id: assertion.id,
        rawId: bufToB64url(assertion.rawId),
        type: assertion.type,
        authenticatorAttachment: assertion.authenticatorAttachment || undefined,
        clientExtensionResults: assertion.getClientExtensionResults ? assertion.getClientExtensionResults() : {},
        response: {
          clientDataJSON: bufToB64url(r.clientDataJSON),
          authenticatorData: bufToB64url(r.authenticatorData),
          signature: bufToB64url(r.signature),
          userHandle: r.userHandle ? bufToB64url(r.userHandle) : undefined
        }
      }
    });
    var v = await sb.auth.verifyOtp({ token_hash: done.token_hash, type: 'email' });
    if (v.error) v = await sb.auth.verifyOtp({ token_hash: done.token_hash, type: 'magiclink' });
    if (v.error || !v.data || !v.data.user) throw new Error('session_failed');
    lsSet(PASSKEY_EMAIL_KEY, v.data.user.email);
    markUnlocked(v.data.user.email);
    return v.data.user;
  }

  function passkeyErrorText(e){
    var name = e && e.name, msg = e && e.message;
    if (name === 'NotAllowedError' || name === 'AbortError' || msg === 'cancelled') {
      return BIOMETRIC_NAME + " didn't finish, or there's no passkey for this portal on this device yet. Sign in with email once, then turn on " + BIOMETRIC_NAME + '.';
    }
    if (msg === 'unknown_passkey') return "That passkey isn't linked to a portal account anymore. Sign in with email, then turn " + BIOMETRIC_NAME + ' back on.';
    return "Couldn't sign in with " + BIOMETRIC_NAME + ' right now. Use email instead.';
  }

  function showBiometricLock(user){
    pendingUser = user;
    $('cpAuth').hidden = false;
    $('cpDash').hidden = true;
    showStep('cpStepBiometric');
  }

  // Remembers, per email on this device, that the Face ID offer was answered
  // (turned on, declined, or tried and cancelled) so the banner never asks
  // the same person twice.
  function biometricAnsweredList(){
    var list = [];
    try { list = JSON.parse(lsGet(PASSKEY_OFFERED_KEY) || '[]'); } catch (e) {}
    return Array.isArray(list) ? list : [];
  }

  function rememberBiometricAnswer(email){
    if (!email) return;
    var list = biometricAnsweredList();
    if (list.indexOf(email) === -1) list.push(email);
    lsSet(PASSKEY_OFFERED_KEY, JSON.stringify(list));
  }

  function forgetBiometricAnswer(email){
    lsSet(PASSKEY_OFFERED_KEY, JSON.stringify(biometricAnsweredList().filter(function(e){ return e !== email; })));
  }

  function maybeOfferBiometric(user){
    if (biometricOfferedThisLoad || !user || !user.email) return;
    if (biometricAnsweredList().indexOf(user.email) !== -1) return;
    if (biometricEnabledFor(user.email)) return;
    platformAuthAvailable().then(function(avail){
      if (!avail) return;
      biometricOfferedThisLoad = true;
      $('cpBiometricBannerText').textContent = 'Sign in with ' + BIOMETRIC_NAME + ' next time? No email or password needed on this device.';
      $('cpBiometricBanner').querySelector('.cp-biometric-banner-actions').style.display = '';
      $('cpBiometricBanner').hidden = false;
    });
  }

  var $ = function(id){ return document.getElementById(id); };

  function esc(s){ return String(s).replace(/[&<>"']/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];}); }

  // ─── Browser history ──────────────────────────────────────────────────
  // The portal is one page, so moving between coach tabs, clients and
  // portal tabs only rewrites the URL. A move the user makes (a click or a
  // key press) adds a history entry, so Back returns to where they were;
  // everything else (restoring on load, bouncing off a hidden tab, Back
  // itself) just updates the current entry. One action = one entry, even
  // when it rewrites the URL more than once (open client, then its tab).
  var navTurn = false, navPushed = false;
  ['click', 'keydown'].forEach(function(type){
    document.addEventListener(type, function(){
      if (navTurn) return;
      navTurn = true; navPushed = false;
      setTimeout(function(){ navTurn = false; }, 0);
    }, true);
  });
  function writeUrl(url){
    if (url === window.location.pathname + window.location.search + window.location.hash) return;
    var push = navTurn && !navPushed;
    try {
      if (push) history.pushState(null, '', url); else history.replaceState(history.state, '', url);
    } catch (e) {}
    if (push) navPushed = true;
  }

  // Back / forward can hand back a frozen copy of this page (bfcache) whose
  // auth lock, realtime socket and half-done loads are stale, and it shows
  // up broken. Start fresh instead.
  window.addEventListener('pageshow', function(e){ if (e.persisted) location.reload(); });

  // ─── Check existing session on load ───────────────────────────────────
  (async function(){
    var session = null;
    try { session = (await sb.auth.getSession()).data.session; } catch (e) {}
    if (!session) $('cpAuth').hidden = false;
    if (!session && urlAuthError) {
      setEmailFormOpen(true);
      showErr('cpEmailError', 'That link has expired or was already used. Enter your email and tap “Forgot password?” and we’ll send you a fresh link to set your password.');
      $('cpEmailInput').focus();
      try { history.replaceState(history.state, '', window.location.pathname + window.location.search.replace(/[?&](error|error_code|error_description)=[^&]*/g, '').replace(/^&/, '?')); } catch (e) {}
    }
    if (session) {
      if (urlAuthType === 'recovery') { showSetPasswordStep(session.user); return; }
      if (biometricLockDue(session.user.email)) { showBiometricLock(session.user); return; }
      showDash(session.user);
      return;
    }

    // Handle magic link / invite / recovery tokens in the URL (Supabase
    // handles the hash automatically and fires the matching event below).
    sb.auth.onAuthStateChange(function(event, session){
      if (event === 'PASSWORD_RECOVERY' && session) {
        showSetPasswordStep(session.user);
        return;
      }
      if (session && event === 'SIGNED_IN' && (!currentUser || currentUser.id !== session.user.id)) {
        markUnlocked(session.user.email);
        showDash(session.user);
      }
    });
  })();

  // ─── Sign-in screen: Face ID first, email as the fallback ──────────────
  function setEmailFormOpen(open){
    $('cpEmailForm').classList.toggle('is-open', open);
    $('cpUseEmailToggle').setAttribute('aria-expanded', open ? 'true' : 'false');
    $('cpUseEmailToggle').textContent = open ? 'Hide email sign-in' : 'Use email instead';
  }

  // ─── Remember me: prefill the last address signed in on this device ───
  var REMEMBER_KEY     = 'cpRememberEmail';
  var REMEMBER_OFF_KEY = 'cpRememberOff';      // '1' = they unticked it
  function rememberOn(){ return lsGet(REMEMBER_OFF_KEY) !== '1'; }
  function lsDel(k){ try { localStorage.removeItem(k); } catch (e) {} }
  function rememberLogin(addr){
    if (!addr) return;
    if (rememberOn()) lsSet(REMEMBER_KEY, addr); else lsDel(REMEMBER_KEY);
  }
  (function(){
    var box = $('cpRememberMe');
    box.checked = rememberOn();
    var last = rememberOn() ? lsGet(REMEMBER_KEY) : null;
    if (last && !$('cpEmailInput').value) $('cpEmailInput').value = last;
    box.addEventListener('change', function(){
      if (box.checked) { lsDel(REMEMBER_OFF_KEY); rememberLogin($('cpEmailInput').value.trim()); }
      else { lsSet(REMEMBER_OFF_KEY, '1'); lsDel(REMEMBER_KEY); }
    });
  })();

  if (biometricSupported()) {
    $('cpPasskeyLabel').textContent = 'Sign in with ' + BIOMETRIC_NAME;
    $('cpBiometricLede').textContent = 'Unlock with ' + BIOMETRIC_NAME + ' to continue.';
    $('cpBiometricUnlock').textContent = 'Unlock with ' + BIOMETRIC_NAME;
    $('cpPasskeyBlock').hidden = false;
    setEmailFormOpen(false);
  }

  $('cpUseEmailToggle').addEventListener('click', function(){
    var open = !$('cpEmailForm').classList.contains('is-open');
    setEmailFormOpen(open);
    if (open) $('cpEmailInput').focus();
  });

  $('cpPasskeySignIn').addEventListener('click', async function(){
    var btn = $('cpPasskeySignIn');
    btn.disabled = true;
    hideErr('cpPasskeyError');
    try {
      var user = await passkeySignIn();
      btn.disabled = false;
      if (!currentUser || currentUser.id !== user.id) showDash(user);
    } catch (e) {
      btn.disabled = false;
      showErr('cpPasskeyError', passkeyErrorText(e));
      setEmailFormOpen(true);
    }
  });

  // ─── Password reveal ──────────────────────────────────────────────────
  $('cpPwRevealBtn').addEventListener('click', function(){
    pwOpen = !pwOpen;
    $('cpPwField').classList.toggle('is-open', pwOpen);
    $('cpPasswordSubmit').hidden = !pwOpen;
    $('cpEmailSubmit').hidden = pwOpen;
    $('cpPwRevealBtn').textContent = pwOpen ? 'Email me a sign-in link instead' : 'I know my password';
    $('cpEmailHint').hidden = pwOpen;
    if (pwOpen) $('cpPasswordInput').focus(); else $('cpEmailInput').focus();
  });

  // What went wrong with a sign-in or email request, in plain words. Only says
  // there's no account when Supabase says so.
  function authErrorText(error, fallback){
    var code = String((error && error.code) || ''), msg = String((error && error.message) || ''), status = error && error.status;
    if (code === 'otp_disabled' || code === 'user_not_found' || /signups not allowed|user not found/i.test(msg)) return 'No account found for that email. Ask your coach for an invite.';
    if (code === 'invalid_credentials' || /invalid login credentials/i.test(msg)) return 'Incorrect email or password.';
    if (code === 'email_not_confirmed') return 'Your invite hasn’t been accepted yet. Open the link in your invite email, or ask your coach to resend it.';
    if (status === 429 || /rate_limit/.test(code)) return 'Too many tries in a short time. Wait a few minutes, then try again.';
    if (code === 'email_address_invalid' || code === 'validation_failed') return 'That email address doesn’t look right. Check it and try again.';
    if (!status || /failed to fetch|network|load failed/i.test(msg)) return 'We couldn’t connect. Check your internet and try again.';
    return fallback;
  }

  // ─── Send magic link ──────────────────────────────────────────────────
  $('cpEmailSubmit').addEventListener('click', async function(){
    var email = $('cpEmailInput').value.trim();
    if (!email) { showErr('cpEmailError','Enter your email address.'); return; }

    setLoading($('cpEmailSubmit'), true, 'Sending…');
    hideErr('cpEmailError');

    var { error } = await sb.auth.signInWithOtp({
      email: email,
      options: { emailRedirectTo: window.location.href, shouldCreateUser: false }
    });

    setLoading($('cpEmailSubmit'), false, 'Email me a sign-in link');

    if (error) {
      showErr('cpEmailError', authErrorText(error, 'We couldn’t send your sign-in link. Try again in a moment.'));
      return;
    }

    $('cpMagicEmail').textContent = email;
    showStep('cpStepMagic');
  });

  // ─── Password sign in ─────────────────────────────────────────────────
  $('cpPasswordSubmit').addEventListener('click', async function(){
    var email    = $('cpEmailInput').value.trim();
    var password = $('cpPasswordInput').value;
    if (!email || !password) { showErr('cpEmailError','Enter your email and password.'); return; }

    setLoading($('cpPasswordSubmit'), true, 'Signing in…');
    hideErr('cpEmailError');

    var { data, error } = await sb.auth.signInWithPassword({ email, password });

    setLoading($('cpPasswordSubmit'), false, 'Sign in with password');

    if (error) { showErr('cpEmailError', authErrorText(error, 'We couldn’t sign you in. Try again in a moment.')); return; }
    // Signing in with a password proves one is set — self-heal the flag.
    await sb.from('profiles').upsert({ id: data.user.id, has_password: true }, { onConflict: 'id' });
    markUnlocked(data.user.email);
    showDash(data.user);
  });

  $('cpBackFromMagic').addEventListener('click', function(){ showStep('cpStepEmail'); });

  // ─── Helpers ──────────────────────────────────────────────────────────
  function showStep(id){
    ['cpStepEmail','cpStepMagic','cpStepName','cpStepSetPassword','cpStepForgotSent','cpStepBiometric','cpStepLoadError'].forEach(function(s){ $(s).hidden = s!==id; });
    hideErr('cpEmailError'); hideErr('cpNameError'); hideErr('cpSetPasswordError'); hideErr('cpBiometricError'); hideErr('cpPasskeyError');
  }

  function showErr(id, msg){ var e=$(id); e.textContent=msg; e.classList.add('show'); }
  function hideErr(id){ var e=$(id); e.textContent=''; e.classList.remove('show'); }

  function setLoading(btn, loading, label){
    btn.disabled = loading;
    btn.textContent = label;
  }

  function firstNameOf(profile, user){
    return profile && profile.full_name ? profile.full_name.split(' ')[0] : user.email.split('@')[0];
  }

  function preferredNameOf(profile, user){
    return (profile && profile.preferred_name) ? profile.preferred_name : firstNameOf(profile, user);
  }

  // ─── Show dashboard ───────────────────────────────────────────────────
  async function showDash(user){
    rememberLogin(user && user.email);
    document.dispatchEvent(new CustomEvent('cc-auth-change'));
    // Get profile from Supabase (role + name)
    var got = await loadOwnProfile(user.id);
    if (got.error) { showLoadError(user); return; }
    var profile = got.data;

    if (needsPassword || !profile || profile.has_password !== true) {
      needsPassword = false;
      pendingProfile = profile;
      showSetPasswordStep(user);
      return;
    }

    continueAfterAuthSteps(user, profile);
  }

  // { data, error }: data is null with no error only when there really is no
  // row, so a dropped connection never looks like a brand-new client.
  async function loadOwnProfile(id){
    var res = await sb.from('profiles').select('*').eq('id', id).maybeSingle();
    if (res.error) {
      await new Promise(function(done){ setTimeout(done, 800); });
      res = await sb.from('profiles').select('*').eq('id', id).maybeSingle();
    }
    return res;
  }

  function showLoadError(user){
    pendingUser = user;
    $('cpAuth').hidden = false;
    $('cpDash').hidden = true;
    showStep('cpStepLoadError');
  }

  $('cpLoadRetry').addEventListener('click', async function(){
    var btn = $('cpLoadRetry');
    if (!pendingUser) { location.reload(); return; }
    setLoading(btn, true, 'Loading…');
    await showDash(pendingUser);
    setLoading(btn, false, 'Try again');
  });

  function continueAfterAuthSteps(user, profile){
    if (!profile || !profile.full_name) {
      pendingUser = user;
      $('cpAuth').hidden = false;
      $('cpDash').hidden = true;
      showStep('cpStepName');
      return;
    }

    // Signed in from /join: go back there (clients only — the coach stays).
    if (joinFlag() === 'signin') {
      clearJoinFlag();
      if (!(profile && profile.role === 'coach')) { window.location.replace(JOIN_PAGE_URL); return; }
    }

    renderDash(user, profile);
  }

  function showSetPasswordStep(user){
    pendingUser = user;
    $('cpAuth').hidden = false;
    $('cpDash').hidden = true;
    showStep('cpStepSetPassword');
  }

  function renderDash(user, profile){
    $('cpAuth').hidden = true;
    $('cpDash').hidden = false;

    isCoachUser  = (profile && profile.role === 'coach') || user.email === COACH_EMAIL;
    isCoachSession = isCoachUser;
    clientMode   = false;
    ownPortal    = false;
    coachUser    = isCoachUser ? user : null;
    coachProfile = isCoachUser ? profile : null;

    currentUser = user;
    maybeOfferBiometric(user);
    preCallFormReady = Promise.all([loadPreCallForm(), loadProgramForms()]);

    $('cpBackToRoster').hidden = true;
    renderClientModeUi();

    if (isCoachUser) {
      startNotionImport();
      state.view = 'coach';
      ownProfile = null;
      nicknameProfile = null;
      $('cpNicknameEdit').hidden = true;
      $('cpNicknameForm').hidden = true;
      $('cpWelcome').textContent   = 'Welcome back, ' + firstNameOf(profile, user) + '.';
      $('cpRouteLine').textContent = 'Coach Dashboard';
      renderViewToggle();
      if (new URLSearchParams(window.location.search).get('me')) { loadRoster(); enterOwnPortal(); }
      else loadRoster().then(openDeepLinkedClient).then(openDeepLinkedTool);
    } else {
      state.view = 'client';
      // ../body/ links here with #calendar so adding a workout is one tap away.
      // A refresh keeps whichever tab was open (setPortalTab writes it to the hash).
      state.portalTab = tabFromHash() || 'portal';
      ownProfile = profile;
      enterClientPortal(user, profile);
    }
  }

  // ─── Onboarding gate ──────────────────────────────────────────────────
  // A client who hasn't sent their onboarding form (ONBOARDING_FORM) sees
  // only that form after signing in — no Start Line, calendar or anything
  // else — until it's sent. Clients who were onboarded before the portal
  // (marked 'existing' by scripts/client_onboarding_form.sql, imported from
  // their Notion Onboarding Audit, or marked by the coach) go straight in.
  // If the onboarding migration hasn't been run, nobody is held back.
  var onbGate = null; // { user, profile, row } while the gate is up

  function onbDone(row){ return !!(row && (row.status === 'submitted' || row.status === 'reviewed')); }

  async function enterClientPortal(user, profile){
    $('cpDash').hidden = true;
    var got = await Promise.all([
      sb.from('client_program_forms').select('id, form_key, program_start, answers, status, submitted_at, source')
        .eq('client_id', user.id).eq('form_key', 'onboarding').limit(1),
      preCallFormReady
    ]);
    if (currentUser !== user) return; // signed out / switched meanwhile
    var r = got[0];
    var row = r.error ? null : ((r.data || [])[0] || null);
    if (r.error || onbDone(row)) { openClientPortal(user, profile); return; }
    onbGate = { user: user, profile: profile, row: row ? mapProgramForm(row) : null };
    renderOnbGate();
  }

  function openClientPortal(user, profile){
    onbGate = null;
    $('cpOnbGate').hidden = true;
    $('cpDash').hidden = false;
    loadClientPortal(user.id, preferredNameOf(profile, user));
    loadCallGate();
  }

  function renderOnbGate(done){
    var g = onbGate; if (!g) return;
    $('cpDash').hidden = true;
    $('cpOnbGate').hidden = false;
    var name = preferredNameOf(g.profile, g.user);
    $('cpOnbSteps').innerHTML = [['Set your password', true], ['Onboarding form', !!done], ['Your portal', false]].map(function(s, i){
      var cur = !s[1] && (i === 1 || (i === 2 && done));
      return '<li class="' + (s[1] ? 'is-done' : '') + (cur ? ' is-current' : '') + '"><span class="cp-onb-num">' + (s[1] ? '✓' : (i + 1)) + '</span>' + esc(s[0]) + '</li>';
    }).join('');
    if (done) {
      $('cpOnbTitle').textContent = 'You’re all set, ' + name + '.';
      $('cpOnbLede').textContent = 'Your coach has your answers and will use them to build your program before your first session.';
      $('cpOnbBody').innerHTML = '<div class="cp-onb-done"><div class="cp-onb-check" aria-hidden="true">✓</div>'
        + '<p class="cp-body-text" style="margin:0 0 22px;">Next up: your Start Line, where you’ll find your route, goals and calendar.</p>'
        + '<button type="button" class="cp-btn-primary" id="cpOnbEnter">Open my portal</button></div>';
      $('cpOnbEnter').focus();
      return;
    }
    $('cpOnbTitle').textContent = 'Welcome, ' + name + '. Let’s get you set up.';
    $('cpOnbLede').textContent = ONBOARDING_FORM.lede;
    var row = g.row;
    $('cpOnbBody').innerHTML = (row && row.status === 'draft' && pfHasAnswers(row) ? '<p class="cp-ci-hint cp-onb-resume">Picking up where you left off.</p>' : '')
      + pfFormHtml('onboarding', PF_FIELDS.onboarding, row ? row.answers : {}, { idPrefix: 'cpOnb', noteId: 'cpOnbNote', submitLabel: 'Finish onboarding' });
    window.scrollTo(0, 0);
  }

  // Saves the gate form. status 'draft' keeps them on the gate; 'submitted'
  // lets them in.
  async function onbSave(status){
    var g = onbGate; if (!g) return;
    var form = $('cpOnbBody').querySelector('[data-pf-form="onboarding"]'); if (!form) return;
    var fields = PF_FIELDS.onboarding;
    var got = pfCollect(form, fields, g.row ? g.row.answers : {});
    if (status === 'submitted' && got.missing) {
      setNote('cpOnbNote', 'Please answer: ' + got.missing.label, true);
      var wrap = form.querySelector('[data-pf-wrap="' + got.missing.key + '"]');
      if (wrap) {
        wrap.scrollIntoView({ block: 'center', behavior: 'smooth' });
        var inp = wrap.querySelector('textarea, input'); if (inp) inp.focus({ preventScroll: true });
      }
      return;
    }
    var now = new Date().toISOString();
    var patch = { answers: got.answers, status: status, source: 'portal', updated_at: now };
    if (status === 'submitted') patch.submitted_at = now;
    var buttons = form.querySelectorAll('button');
    Array.prototype.forEach.call(buttons, function(b){ b.disabled = true; });
    setNote('cpOnbNote', 'Saving…');
    var res = g.row
      ? await sb.from('client_program_forms').update(patch).eq('id', g.row.id).select().single()
      : await sb.from('client_program_forms').insert(Object.assign({ client_id: g.user.id, form_key: 'onboarding', program_start: null }, patch)).select().single();
    if (onbGate !== g) return;
    Array.prototype.forEach.call(buttons, function(b){ b.disabled = false; });
    if (res.error) { setNote('cpOnbNote', 'Could not save: ' + res.error.message + '. Try again in a moment.', true); return; }
    g.row = mapProgramForm(res.data);
    if (status === 'draft') { setNote('cpOnbNote', 'Draft saved. You can come back and finish any time.'); return; }
    await Promise.all([onbSeedQuest(g.user.id, got.answers.goal), onbFillProfile(g.user.id, got.answers)]);
    renderOnbGate(true);
  }

  // Profile fields from the onboarding answers: birthday, height, weights,
  // address (and the time zone it's in) and emergency contact. Only blanks
  // are filled, so anything the coach already set stays. Best-effort.
  function onbProfilePatch(a, cur){
    var P = window.CCProfile, patch = {};
    if (!P) return patch;
    cur = cur || {};
    function blank(v){ return v == null || String(v).trim() === ''; }
    function txt(v){ return typeof v === 'string' ? v.trim() : ''; }
    if (blank(cur.birthday) && /^\d{4}-\d{2}-\d{2}$/.test(txt(a.birthday))) patch.birthday = txt(a.birthday);
    var h = P.parseHeight(a.height);
    if (blank(cur.height_in) && h) patch.height_in = h;
    var cw = P.num(a.current_weight), gw = P.num(a.goal_weight);
    if (blank(cur.current_weight) && cw != null) patch.current_weight = cw;
    if (blank(cur.weight) && cw != null) patch.weight = cw;
    if (blank(cur.goal_weight) && gw != null) patch.goal_weight = gw;
    if (blank(cur.address) && txt(a.ship_address)) patch.address = txt(a.ship_address).slice(0, 500);
    if (blank(cur.emergency_contact) && txt(a.emergency_contact)) patch.emergency_contact = txt(a.emergency_contact).slice(0, 1000);
    var addr = patch.address || cur.address;
    if (blank(cur.time_zone) && addr) { var tz = P.tzFromAddress(addr); if (tz) patch.time_zone = tz; }
    return patch;
  }
  async function onbFillProfile(clientId, answers){
    try {
      var cur = await window.CCProfile.load(sb, clientId);
      if (!cur || cur.missing || cur.error) return;
      var patch = onbProfilePatch(answers || {}, cur);
      if (Object.keys(patch).length) await sb.rpc('save_client_profile', { target: clientId, patch: patch });
    } catch (e) { /* the coach can still copy them over from the Onboarding tab */ }
  }

  // Their onboarding goal becomes The Quest (as Import from Notion does with
  // the Notion audit), unless they already have one. Best-effort.
  async function onbSeedQuest(clientId, goal){
    goal = String(goal || '').trim();
    if (!goal || /^n\/?a$/i.test(goal)) return;
    try {
      var cur = await sb.from('client_goals').select('id').eq('client_id', clientId).eq('quest', 'the_quest').limit(1);
      if (cur.error || (cur.data || []).length) return;
      var m = goal.match(/^[\s\S]*?[.!?](?=\s|$)/);
      var first = (m ? m[0] : goal).trim();
      await sb.from('client_goals').insert({
        client_id: clientId, created_by: 'client', title: first.length > 140 ? first.slice(0, 137) + '…' : first,
        description: goal, status: 'in_progress', quest: 'the_quest'
      });
    } catch (e) { /* the coach still has the answer on the Onboarding & Offboarding tab */ }
  }

  $('cpOnbBody').addEventListener('change', function(e){
    var form = e.target.closest('[data-pf-form]');
    if (form && e.target.matches('input[name^="pf_"]')) pfApplyVisibility(form, PF_FIELDS.onboarding);
  });
  $('cpOnbBody').addEventListener('submit', function(e){
    if (!e.target.closest('[data-pf-form]')) return;
    e.preventDefault();
    onbSave('submitted');
  });
  $('cpOnbBody').addEventListener('click', function(e){
    if (e.target.closest('#cpOnbEnter')) { var g = onbGate; if (g) openClientPortal(g.user, g.profile); return; }
    var btn = e.target.closest('[data-pf-act="draft"]');
    if (btn) onbSave('draft');
  });

  // ─── Failed loads ──────────────────────────────────────────────────────
  // A setup script that hasn't been run (missing table, column or function)
  // is expected and stays quiet; anything else means data is missing on screen.
  function realLoadError(res){
    var e = res && res.error;
    return !!e && !/^(42P01|42703|42883|PGRST202|PGRST204|PGRST205)$/.test(e.code || '');
  }

  // names: what didn't load, in plain words. Empty hides the notice.
  function showLoadIssue(names, retry){
    var list = names.filter(function(n, i){ return names.indexOf(n) === i; });
    $('cpLoadIssue').hidden = !list.length;
    loadIssueRetry = retry || null;
    if (!list.length) return;
    var shown = list.length > 4 ? 'Some of this page' : list.join(', ');
    $('cpLoadIssueText').textContent = 'Didn’t load: ' + shown + '. Nothing was deleted, it just isn’t showing. Check your connection and try again before making changes.';
  }
  var loadIssueRetry = null;
  $('cpLoadIssueRetry').addEventListener('click', async function(){
    var btn = $('cpLoadIssueRetry');
    if (!loadIssueRetry) return;
    setLoading(btn, true, 'Loading…');
    await loadIssueRetry();
    setLoading(btn, false, 'Try again');
  });

  // What each fetchPortalData query holds, in the same order.
  var PORTAL_LOADS = ['your program details', 'cores', 'tasks', 'notes', 'metrics', 'resources', 'wins', 'onboarding steps', 'program forms', 'non-negotiables', 'check-ins', 'habits', 'goals', 'assignments', 'education', 'habit history', 'coach notes', 'call prep', 'documents', 'education', 'education', 'education', 'program status'];

  // ─── Data loading: one client's full portal ────────────────────────────
  async function fetchPortalData(clientId){
    var results = await Promise.all([
      sb.from('client_dashboard').select('*').eq('client_id', clientId).maybeSingle(),
      sb.from('client_cores').select('*').eq('client_id', clientId).order('position'),
      sb.from('client_tasks').select('*').eq('client_id', clientId).order('position'),
      sb.from('client_notes').select('*').eq('client_id', clientId).order('created_at', { ascending:false }),
      sb.from('client_metrics').select('*').eq('client_id', clientId).order('position'),
      sb.from('client_resources').select('*').eq('client_id', clientId).order('position'),
      sb.from('client_wins').select('*').eq('client_id', clientId).order('position'),
      sb.from('client_onboarding_items').select('*').eq('client_id', clientId).order('position'),
      // Milestone forms (scripts/client_program_forms.sql); a missing table just leaves them empty.
      sb.from('client_program_forms').select('*').eq('client_id', clientId).order('updated_at', { ascending:false }),
      sb.from('client_nonnegotiables').select('*').eq('client_id', clientId).order('position'),
      sb.from('client_pre_call_submissions').select('*').eq('client_id', clientId).order('submitted_at', { ascending:false }).limit(52),
      sb.from('client_habits').select('*').eq('client_id', clientId).order('position'),
      sb.from('client_goals').select('*').eq('client_id', clientId).order('created_at', { ascending:true }),
      sb.from('client_assignments').select('*').eq('client_id', clientId).order('created_at', { ascending:false }),
      sb.from('education_questions').select('*').order('position'),
      sb.from('client_habit_logs').select('habit_label,day').eq('client_id', clientId).gte('day', dayKey(addDays(new Date(), -HABIT_LOG_DAYS))),
      // Missing table (client_checkin_coach_notes.sql not run yet) just leaves notes empty.
      sb.from('client_checkin_coach_notes').select('*').eq('client_id', clientId).order('week_start', { ascending:false }).limit(104),
      // Call prep is coach-only (RLS has no client policy); a client's session never asks for it.
      isCoachSession
        ? sb.from('client_checkin_prep').select('*').eq('client_id', clientId).order('week_start', { ascending:false }).limit(104)
        : Promise.resolve({ data: [] }),
      // Documents (scripts/client_todo_goals_documents.sql); a missing table just leaves them empty.
      sb.from('client_documents').select('*').eq('client_id', clientId).order('created_at', { ascending:false }),
      // Competencies (scripts/education_competencies.sql); missing table / function just leaves them empty.
      sb.from('education_competencies').select('*').order('position'),
      sb.rpc('competency_assignments'),
      // Question ticks (scripts/client_competency_question_checks.sql); a missing table leaves none ticked.
      sb.from('client_competency_question_checks').select('question_id').eq('client_id', clientId),
      // Status + pauses (client_status.sql, client_pause.sql): paused weeks don't count.
      sb.from('client_status').select('*').eq('client_id', clientId).maybeSingle()
    ]);

    var failed = PORTAL_LOADS.filter(function(_n, i){ return realLoadError(results[i]); });

    var d = results[0].data || {};
    var st = results[results.length - 1].data || null;
    var coreRows = results[1].data || [];
    var coreByKey = {};
    coreRows.forEach(function(c){ coreByKey[c.core_key] = c; });
    var cores = CORE_DEFS.map(function(def){
      var c = coreByKey[def.key];
      return { key:def.key, label:def.label, color:def.color, pct: c ? c.pct : 0, note: c ? c.note : '' };
    });

    var timeline = programTimeline(d, st);

    return {
      clientId: clientId,
      failed: failed,
      statusRow: st,
      paused: timeline.paused,
      onboardDate: d.onboard_date || '',
      offboardDate: d.offboard_date || '',
      route: timeline.route,
      weekNow: timeline.weekNow,
      weekTotal: timeline.weekTotal,
      startsOn: timeline.startsOn,
      flagStatus: d.flag_status || 'On track',
      flagColor: d.flag_color || '#77d770',
      nextSessionLabel: d.next_session_label || '',
      nextSessionAgenda: d.next_session_agenda || '',
      reminderDay: d.reminder_day || 'Tuesday',
      reminderChannel: d.reminder_channel || 'text',
      reminderOn: d.reminder_on !== false,
      preferredCardio: d.preferred_cardio || '',
      cardioGoal: d.cardio_goal || '',
      visionBoardUrl: d.vision_board_url || '',
      cores: cores,
      tasks: (results[2].data || []).map(function(t){ return { id:t.id, label:t.label, coreKey:t.core_key, color:t.color, done:t.done }; }),
      notes: (results[3].data || []).map(function(n){ return { id:n.id, label:n.label, meta:n.meta, body:n.body }; }),
      metrics: (results[4].data || []).map(function(m){ return { id:m.id, label:m.label, value:m.value }; }),
      resources: (results[5].data || []).map(function(r){ return { id:r.id, label:r.label, color:r.color }; }),
      wins: (results[6].data || []).map(function(w){ return { id:w.id, label:w.label, meta:w.meta, color:w.color }; }),
      onboardingItems: (results[7].data || []).map(function(t){ return { id:t.id, label:t.label, done:t.done }; }),
      programForms: (results[8].data || []).map(mapProgramForm),
      nonNegotiables: (results[9].data || []).map(function(t){ return { id:t.id, label:t.label, status:t.status, claimedAt:t.claimed_at, archivedAt:t.archived_at }; }),
      preCallSubmissions: (results[10].data || []).map(mapPreCall),
      habits: (results[11].data || []).map(function(h){ return { id:h.id, label:h.label, origLabel:h.label, coreKey:h.core_key||'', done:h.done }; }),
      goals: (results[12].data || []).map(mapGoal),
      assignments: (results[13].data || []).map(mapAssignment),
      eduQuestions: (results[14].data || []).map(curMap),
      habitLogs: mapHabitLogs(results[15].data || []),
      coachNotes: mapCoachNotes(results[16].data || []),
      callPrep: mapCallPrep(results[17].data || []),
      documents: (results[18].data || []).map(mapDocument),
      competencies: (results[19].data || []).map(compMap),
      compLib: compLibMap(results[20].data || []),
      eduChecks: eduCheckMap(results[21].data || [])
    };
  }

  // Row -> portal-shape mappers, shared by the initial load and every
  // targeted re-fetch after a save.
  function mapProgramForm(r){
    return { id:r.id, formKey:r.form_key, programStart:r.program_start || '', answers:r.answers || {}, status:r.status || 'draft', submittedAt:r.submitted_at || null, source:r.source || 'portal', updatedAt:r.updated_at || null };
  }

  function mapGoal(g){
    return { id:g.id, title:g.title, description:g.description||'', coreKey:g.core_key||'', targetDate:g.target_date||'', status:normalizeGoalStatus(g.status), createdBy:g.created_by||'client', milestones:mapMilestones(g.milestones), coachNote:g.coach_note||'', quest:g.quest||'' };
  }

  function mapMilestones(ms){
    return (Array.isArray(ms) ? ms : []).filter(function(m){ return m && m.label; }).map(function(m){ var o = { label:String(m.label), done:!!m.done };
      if (m.date) o.date = String(m.date);
      return o;
    });
  }

  function mapDocument(d){
    return { id: d.id, title: d.title || '', url: d.url || '', createdBy: d.created_by || 'coach', createdAt: d.created_at };
  }

  function mapAssignment(a){
    return {
      id: a.id, title: a.title, instructions: a.instructions || '', coreKey: a.core_key || '', component: a.component || '', coverUrl: a.cover_url || '',
      dueDate: a.due_date || '', status: a.status || 'assigned', clientNote: a.client_note || '',
      coachFeedback: a.coach_feedback || '', files: a.files || [], submittedAt: a.submitted_at,
      reviewedAt: a.reviewed_at, createdAt: a.created_at,
      kind: a.kind === 'todo' ? 'todo' : 'assignment', habitId: a.habit_id || null, goalId: a.goal_id || null,
      libraryId: a.library_id || null,
      // Order within its goal and its subtasks (scripts/goal_todo_order_subtasks.sql).
      goalPosition: a.goal_position == null ? null : a.goal_position,
      subtasks: Array.isArray(a.subtasks) ? a.subtasks.filter(function(s){ return s && s.label; }).map(function(s){ return { label: String(s.label), done: !!s.done }; }) : []
    };
  }



  // Pre-call rows keep their DB column names (PRECALL_FIELDS keys) so the
  // weekly form and the history view can read/write them directly.
  function mapPreCall(row){
    var answers = (row.answers && typeof row.answers === 'object') ? row.answers : {};
    var s = { id: row.id, submittedAt: row.submitted_at, status: row.status || '', source: row.source || 'notion', answers: answers, _row: row };
    PRECALL_FIELDS.forEach(function(f){
      var v = f.custom ? answers[f.key] : row[f.key];
      s[f.key] = (f.type === 'multi' || f.type === 'files') ? (Array.isArray(v) ? v : []) : (v || '');
    });
    s.url_upload = row.url_upload || '';
    return s;
  }

  async function loadClientPortal(clientId, displayName){
    viewingClientId = clientId;
    viewingClientFullName = String(displayName || '');
    viewingClientName = String(displayName || '').split(' ')[0];
    renderClientModeUi();
    portalData = null;
    showLoadIssue([]);
    ciEditing = false; ciNew = false;
    ciDraft = null;
    if (hwOpenId) closeHwSheet();
    $('cpWelcome').textContent = 'Welcome to Your Race, ' + firstWord(displayName) + '.';
    $('cpRouteLine').textContent = 'Loading…';
    setNicknameTarget(clientId);

    var data = await Promise.all([fetchPortalData(clientId), preCallFormReady]).then(function(r){ return r[0]; });
    if (viewingClientId !== clientId) return; // superseded by a newer view

    portalData = data;
    showLoadIssue(data.failed, function(){ return loadClientPortal(clientId, displayName); });
    renderRouteHeader(data);
    $('cpWeekLine2').textContent = weekLabel(data);

    renderClientPortal();
    renderViewToggle();
    renderVisionBand();
    if (hwOpenFromDash && hwOpenFromDash.clientId === clientId) {
      var hwId = hwOpenFromDash.id, stay = !!hwOpenFromDash.stay;
      hwOpenFromDash = null;
      if ((data.assignments || []).some(function(a){ return a.id === hwId; })) {
        openHwSheet(hwId);
        hwSheetFromDash = !stay;
      }
    }
    loadCrmCard(clientId);
    loadProfileCard(clientId);
    calLoadForClient(clientId);
    subscribePortalRealtime(clientId);
  }

  // ─── Coach: roster (loaded from every client's profile + dashboard row) ─
  async function loadRoster(){
    var profRes = await sb.from('profiles').select('*');
    if (profRes.error) {
      if (state.view === 'coach') showLoadIssue(['your client list'], loadRoster);
      return;
    }
    var profs = profRes.data;
    var missed = [];
    var clients = (profs || []).filter(function(p){ return p.role !== 'coach' && p.email !== COACH_EMAIL; });
    var ids = clients.map(function(p){ return p.id; });

    var dashRows = [], taskRows = [], hwRows = [], ciRows = [], statusRows = [], crmRows = [], pfRows = [], cnRows = [], loginRows = [];
    if (ids.length) {
      var results = await Promise.all([
        sb.from('client_dashboard').select('*').in('client_id', ids),
        sb.from('client_tasks').select('client_id, done').in('client_id', ids),
        // Only what the client actually turned in: a plain to-do (or one
        // imported from Notion as "In review") with nothing submitted stays off.
        sb.from('client_assignments').select('id, client_id, title, submitted_at').in('client_id', ids).in('status',['submitted','review']).not('submitted_at', 'is', null).order('submitted_at'),
        sb.from('client_pre_call_submissions').select('id, client_id, submitted_at, status').in('client_id', ids).gte('submitted_at', startOfWeek(new Date()).toISOString()),
        // Missing table (client_status.sql not run yet) just leaves statuses blank.
        // '*' so pause columns (client_pause.sql) come along when they exist.
        sb.from('client_status').select('*').in('client_id', ids),
        // Missing table (client_crm.sql not run yet) just leaves the database's CRM columns blank.
        sb.from('client_crm').select('*').in('client_id', ids),
        // Missing table (client_program_forms.sql not run yet) just leaves milestone chips off.
        sb.from('client_program_forms').select('id, client_id, form_key, program_start, status, submitted_at').in('client_id', ids),
        // This week's coach side (Went over routine / Next meeting scheduled). '*' so a
        // missing scheduling column (client_checkin_scheduling.sql not run) just reads as unticked.
        sb.from('client_checkin_coach_notes').select('*').in('client_id', ids).eq('week_start', weekKeyOf(new Date())),
        // Invited / first / last sign-in (auth.users). Missing function
        // (client_portal_logins.sql not run yet) falls back to the profile.
        sb.rpc('coach_client_logins')
      ]);
      missed = ['program details', 'tasks', 'assignments to review', 'check-ins', 'client statuses', 'CRM details', 'program forms', 'coach notes', 'sign-in dates']
        .filter(function(_n, i){ return realLoadError(results[i]); });
      dashRows = results[0].data || [];
      taskRows = results[1].data || [];
      hwRows = results[2].data || [];
      ciRows = results[3].data || [];
      statusRows = results[4].data || [];
      crmRows = results[5].data || [];
      pfRows = results[6].data || [];
      cnRows = results[7].data || [];
      loginRows = results[8].data || [];
    }
    if (state.view === 'coach') showLoadIssue(missed, loadRoster);
    var loginByClient = {};
    loginRows.forEach(function(r){ loginByClient[r.client_id] = r; });
    ciCoachByClient = {};
    cnRows.forEach(function(r){
      ciCoachByClient[r.client_id] = { reviewed: !!r.calendar_reviewed, next: r.next_scheduled == null ? null : !!r.next_scheduled,
        notes: !!(String(r.wins || '').trim() || String(r.coach_objectives || '').trim()) };
    });
    crmByClient = {};
    crmRows.forEach(function(r){ crmByClient[r.client_id] = r; });
    var statusByClient = {}, statusRowByClient = {};
    statusRows.forEach(function(r){ statusByClient[r.client_id] = r.status; statusRowByClient[r.client_id] = r; });

    var dashByClient = {};
    dashRows.forEach(function(d){ dashByClient[d.client_id] = d; });
    var pfByClient = {};
    pfRows.forEach(function(r){ (pfByClient[r.client_id] = pfByClient[r.client_id] || []).push(mapProgramForm(r)); });

    var taskCounts = {};
    taskRows.forEach(function(t){
      var c = taskCounts[t.client_id] || (taskCounts[t.client_id] = { open:0, total:0 });
      c.total++;
      if (!t.done) c.open++;
    });

    roster = clients.map(function(p){
      var d = dashByClient[p.id] || {};
      var t = programTimeline(d, statusRowByClient[p.id]);
      var lg = loginByClient[p.id] || {};
      return {
        id: p.id,
        profile: p,
        name: p.preferred_name || p.full_name || p.email,
        route: t.route || 'No route set',
        weekNow: t.weekNow,
        weekTotal: t.weekTotal,
        startsOn: t.startsOn,
        onboardDate: d.onboard_date || '',
        offboardDate: d.offboard_date || '',
        progress: t.weekTotal ? Math.round(t.weekNow / t.weekTotal * 100) : 0,
        flag: d.flag_status || 'On track',
        color: d.flag_color || '#77d770',
        next: d.next_session_label || 'Not scheduled',
        reminderOn: d.reminder_on !== false,
        reminderDay: d.reminder_day || 'Tuesday',
        reminderChannel: d.reminder_channel || 'text',
        statusRow: statusRowByClient[p.id] || null,
        paused: t.paused,
        taskCounts: taskCounts[p.id] || { open:0, total:0 },
        status: statusByClient[p.id] || '',
        email: p.email || '',
        // Never set a password → still hasn't accepted the portal invite.
        invitePending: p.has_password !== true,
        invitedAt: lg.invited_at || p.invited_at || null,
        firstSignInAt: lg.first_sign_in_at || null,
        lastSignInAt: lg.last_sign_in_at || null,
        // Last time they opened or used the portal (client_last_active.sql);
        // falls back to last sign-in until that script is run.
        lastActiveAt: lg.last_active_at || lg.last_sign_in_at || null,
        onboarding: (pfByClient[p.id] || []).filter(function(r){ return r.formKey === 'onboarding'; })[0] || null,
        milestones: pfStates({ onboardDate: d.onboard_date || '', weekNow: t.weekNow, weekTotal: t.weekTotal, startsOn: t.startsOn }, pfByClient[p.id] || [])
      };
    });
    // Graduated / Terminated clients sink to the bottom of the roster.
    roster.sort(function(a, b){ return isInactiveStatus(a.status) - isInactiveStatus(b.status); });

    remQueue = roster.filter(function(c){ return c.reminderOn; }).map(function(c){
      var tc = c.taskCounts;
      return { name: c.name, why: tc.open + ' of ' + tc.total + ' open · sends ' + c.reminderDay + ' by ' + c.reminderChannel, color: c.color };
    });

    var nameById = {};
    clients.forEach(function(p){ nameById[p.id] = p.preferred_name || p.full_name || p.email; });
    hwReviewQueue = hwRows.map(function(r){
      return { id: r.id, clientId: r.client_id, clientName: nameById[r.client_id] || 'Client', title: r.title, submittedAt: r.submitted_at };
    });
    ciWeekByClient = {};
    // This week's form(s) all marked Completed (reviewed) on their Check-ins tab.
    ciClosedByClient = {};
    ciSubIdsByClient = {};
    ciRows.forEach(function(r){
      (ciSubIdsByClient[r.client_id] = ciSubIdsByClient[r.client_id] || []).push(r.id);
      var closed = isReviewedStatus(r.status);
      ciClosedByClient[r.client_id] = (ciClosedByClient[r.client_id] !== false) && closed;
      if (!ciWeekByClient[r.client_id] || r.submitted_at > ciWeekByClient[r.client_id]) ciWeekByClient[r.client_id] = r.submitted_at;
    });

    renderRoster(); renderDatabase(); renderQueue(); renderHwQueue(); renderCiQueue();
    ciLoadRosterCalendar();
  }

  // Reads the coach's Google Calendar from Monday on: this week's meeting with
  // each client (orders the check-in list), and, for "Next meeting scheduled"
  // left on auto (as Check-in Notes does), any meeting with them after this week.
  async function ciLoadRosterCalendar(){
    if (!isCoachUser || ciCalNext.status === 'loading' || !roster.length) return;
    var need = roster.filter(function(c){ var n = ciCoachByClient[c.id]; return !n || n.next == null; });
    ciCalNext.status = 'loading';
    var ids = {}, week = {};
    try {
      var token = await ciCoachGoogleToken();
      if (!token) throw new Error('not connected');
      var weekStart = startOfWeek(new Date()), weekEnd = addDays(weekStart, 7);
      var from = weekStart, to = addDays(weekEnd, CI_CAL_WEEKS * 7), pageToken = '';
      for (var i = 0; i < 5; i++) {
        var r = await fetch('https://www.googleapis.com/calendar/v3/calendars/primary/events?singleEvents=true&orderBy=startTime&maxResults=250'
          + '&timeMin=' + encodeURIComponent(from.toISOString()) + '&timeMax=' + encodeURIComponent(to.toISOString())
          + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''), { headers: { Authorization: 'Bearer ' + token } });
        if (!r.ok) throw new Error('Google Calendar said ' + r.status);
        var d = await r.json();
        (d.items || []).forEach(function(ev){
          var at = new Date(ev.start && ev.start.dateTime);
          if (isNaN(at)) return;
          if (at < weekEnd) {
            // Events come in start order, so the first match is their earliest this week.
            roster.forEach(function(c){ if (!week[c.id] && ciEventIsClient(ev, c)) week[c.id] = at; });
          } else {
            need.forEach(function(c){ if (!ids[c.id] && ciEventIsClient(ev, c)) ids[c.id] = true; });
          }
        });
        if (!d.nextPageToken) break;
        pageToken = d.nextPageToken;
      }
      ciCalNext = { status:'on', ids: ids, week: week };
    } catch (e) {
      ciCalNext = { status:'off', ids:{}, week:{} };
    }
    if (state.view === 'coach') renderCiQueue();
  }

  // ─── Coach: homework review + weekly check-in queues ───────────────────
  // The dashboard's To do card: onboarding forms that came in (review them and
  // set goals, on the client's Onboarding tab), then homework to review.
  function renderHwQueue(){
    var onb = roster.filter(function(c){ return c.onboarding && c.onboarding.status === 'submitted'; })
      .sort(function(a, b){ return String(a.onboarding.submittedAt || '').localeCompare(String(b.onboarding.submittedAt || '')); });
    // Check-ins to close out: their form is in this week but not marked
    // Completed yet. Either your write-up still needs doing, or it's done and
    // the check-in just needs ticking off.
    var cis = roster.filter(function(c){ return !isInactiveStatus(c.status) && ciWeekByClient[c.id] && !ciClosedByClient[c.id]; })
      .sort(function(a, b){ return String(ciWeekByClient[a.id]).localeCompare(String(ciWeekByClient[b.id])); });
    var bits = [];
    if (onb.length) bits.push(onb.length + ' onboarding form' + (onb.length === 1 ? '' : 's'));
    if (hwReviewQueue.length) bits.push(hwReviewQueue.length + ' assignment' + (hwReviewQueue.length === 1 ? '' : 's') + ' to review');
    if (cis.length) bits.push(cis.length + ' check-in' + (cis.length === 1 ? '' : 's') + ' to finish');
    $('cpHwQueueSummary').textContent = bits.length ? bits.join(' · ') + ' waiting on you.' : 'You’re all caught up.';
    // Each section collapses and keeps whatever you had open/closed across re-renders.
    function group(key, label, n, rows){
      if (!n) return '';
      var el = document.querySelector('#cpHwQueueList .cp-ci-group[data-group="' + key + '"]');
      return '<details class="cp-ci-group cp-todo-group" data-group="' + key + '"' + (!el || el.open ? ' open' : '') + '>'
        + '<summary>' + label + ' · ' + n + '</summary>' + rows + '</details>';
    }
    var h = '';
    if (onb.length) {
      h += group('onb', 'Onboarding forms', onb.length, onb.map(function(c){
        var when = c.onboarding.submittedAt ? 'Sent ' + shortDate(new Date(c.onboarding.submittedAt)) + ' · ' : '';
        // Same checklist as assignments: tick marks the form reviewed.
        return '<div class="cp-flag-row cp-queue-click cp-todo-onb cp-hwq-row" role="button" tabindex="0" data-queue-client="'+esc(c.id)+'" data-queue-tab="onboarding">'
          + '<button type="button" class="cp-hw-rev" data-onbq-done="'+esc(c.onboarding.id)+'" aria-pressed="false" title="Mark reviewed" aria-label="Mark '+esc(c.name)+'’s onboarding form reviewed">✓</button>'
          + '<div class="cp-hwq-text"><p class="cp-flag-name">'+esc(c.name)+'</p><p class="cp-flag-why">'+esc(when)+'Review their form and set goals</p></div></div>';
      }).join(''));
    }
    if (hwReviewQueue.length) {
      // A checklist: tick to mark the assignment complete (reviewed), or click
      // the row to open the assignment itself (a quick view over the dashboard).
      h += group('hw', 'Review assignments', hwReviewQueue.length, hwReviewQueue.map(function(r){
        var when = r.submittedAt ? ' · Submitted ' + shortDate(new Date(r.submittedAt)) : '';
        return '<div class="cp-flag-row cp-queue-click cp-hwq-row" role="button" tabindex="0" data-queue-client="'+esc(r.clientId)+'" data-queue-tab="homework" data-queue-hw="'+esc(r.id)+'">'
          + '<button type="button" class="cp-hw-rev" data-hwq-done="'+esc(r.id)+'" aria-pressed="false" title="Mark complete" aria-label="Mark '+esc(r.title)+' complete">✓</button>'
          + '<div class="cp-hwq-text"><p class="cp-flag-name">'+esc(r.title)+'</p><p class="cp-flag-why">'+esc(r.clientName)+esc(when)+'</p></div></div>';
      }).join(''));
    }
    if (cis.length) {
      // Tick = this week's check-in Completed (same as "Mark reviewed" on the
      // Check-ins card); click the row for their Check-ins tab to write it up.
      h += group('ci', 'Check-ins', cis.length, cis.map(function(c){
        var wrote = !!(ciCoachByClient[c.id] && ciCoachByClient[c.id].notes);
        var why = 'Form in ' + shortDate(new Date(ciWeekByClient[c.id])) + ' · '
          + (wrote ? 'Write-up done, just mark it finished' : 'Needs your write-up');
        return '<div class="cp-flag-row cp-queue-click cp-hwq-row" role="button" tabindex="0" data-queue-client="'+esc(c.id)+'" data-queue-tab="checkins">'
          + '<button type="button" class="cp-hw-rev" data-ci-quick="1" aria-pressed="false" title="Mark this week’s check-in finished" aria-label="Mark '+esc(c.name)+'’s check-in finished">✓</button>'
          + '<div class="cp-hwq-text"><p class="cp-flag-name">'+esc(c.name)+'</p><p class="cp-flag-why'+(wrote ? '' : ' cp-todo-due')+'">'+esc(why)+'</p></div></div>';
      }).join(''));
    }
    $('cpHwQueueList').innerHTML = h;
  }

  function renderCiQueue(){
    // Your side of the week: went over their routine and the next meeting is booked
    // (same two ticks as Check-in Notes; "next" left on auto follows your calendar).
    function ciReviewed(c){ var n = ciCoachByClient[c.id]; return !!(n && n.reviewed); }
    function ciBooked(c){
      var n = ciCoachByClient[c.id];
      if (n && n.next != null) return n.next;
      return ciCalNext.status === 'on' && !!ciCalNext.ids[c.id];
    }
    // Both ticked and no milestone form waiting → folded under "Completed".
    // The client's own form is still shown but no longer completes it.
    // Completed = this week's form marked Completed, or both of your ticks.
    // Both parties in = the client's form is in this week and your Wins /
    // Coach's Objectives are filled in (both pills green).
    function bothIn(c){ return !!ciWeekByClient[c.id] && !!(ciCoachByClient[c.id] && ciCoachByClient[c.id].notes); }
    function isDone(c){
      return (ciClosedByClient[c.id] || bothIn(c) || (ciReviewed(c) && ciBooked(c))) &&!(!isInactiveStatus(c.status) && pfAttention(c.milestones).length);
    }
    // Ordered by this week's meeting time (earliest first); no meeting found → after, by name.
    function meetingAt(c){ return (ciCalNext.week && ciCalNext.week[c.id]) || null; }
    function byMeeting(a, b){
      var ma = meetingAt(a), mb = meetingAt(b);
      if (ma && mb) return ma - mb;
      if (ma || mb) return ma ? -1 : 1;
      return String(a.name || '').localeCompare(String(b.name || ''));
    }
    var forms = roster.filter(function(c){ return ciWeekByClient[c.id]; }).length;
    var pending = roster.filter(function(c){ return !isDone(c); }).sort(byMeeting);
    var completed = roster.filter(isDone).sort(byMeeting);
    var due = roster.filter(function(c){ return !isInactiveStatus(c.status) && pfAttention(c.milestones).length; }).length;
    var currentCi = roster.filter(isCurrentClient);
    rosterCiDone = { done: currentCi.filter(isDone).length, total: currentCi.length };
    renderRosterStats();
    $('cpCiQueueSummary').textContent = roster.length
      ? (completed.length + ' of ' + roster.length + ' completed this week · ' + forms + ' form' + (forms === 1 ? '' : 's') + ' in since Monday.'
        + (due ? ' ' + due + ' with a milestone check-in.' : ''))
      : '';
    function ciRow(c){
      var at = ciWeekByClient[c.id];
      var wk = c.weekTotal && !c.startsOn ? 'Week ' + c.weekNow + ' of ' + c.weekTotal : (c.startsOn ? weekLabel(c) : '');
      var chips = isInactiveStatus(c.status) ? '' : pfRosterChips(c);
      var left = [];
      if (!ciReviewed(c)) left.push('go over routine');
      if (!ciBooked(c)) left.push('book next meeting');
      var todo = left.length && !ciClosedByClient[c.id] && !isInactiveStatus(c.status) ?'To do: ' + left.join(' · ') : '';
      var signedIn = c.lastActiveAt && !isNaN(new Date(c.lastActiveAt)) ? 'Active ' + slashDateTime(new Date(c.lastActiveAt)) : '';
      var mt = meetingAt(c);
      var meet = mt ? 'Meeting ' + mt.toLocaleDateString(undefined, { weekday:'short' }) + ' ' + slashDateTime(mt) : '';
      var why = [meet, wk, signedIn, todo].filter(Boolean).join(' · ');
      // Client: when their form came in. Coach: whether your Wins / Coach's
      // Objectives are filled in for this week (just in or not).
      var coachIn = !!(ciCoachByClient[c.id] && ciCoachByClient[c.id].notes);
      // One click: their form(s) this week reviewed (moves them to Completed).
      var rev = !!ciClosedByClient[c.id];
      var quick = at ? '<button type="button" class="cp-ci-quick' + (rev ? ' is-on' : '') + '" data-ci-quick="' + (rev ? '0' : '1') + '" aria-pressed="' + rev + '"'
        + ' title="' + (rev ? 'Reviewed. Click to mark it not reviewed' : 'Mark this week’s check-in reviewed') + '">' + (rev ? '✓ Reviewed' : 'Mark reviewed') + '</button>' : '';
      return '<div class="cp-flag-row cp-queue-click" role="button" tabindex="0" data-queue-client="'+esc(c.id)+'" data-queue-tab="checkins">'
        + '<p class="cp-flag-name">'+esc(c.name)+chips+'</p>'
        + '<div class="cp-ci-sides">'
        + (at ? statusPill(slashDateTime(new Date(at)), '#3d9b37') : statusPill('Not in yet', '#5b6b7a'))
        + (coachIn ? statusPill('Coach ✓', '#3d9b37') : statusPill('Coach · not in', '#5b6b7a'))
        + quick
        + '</div>'
        + (why ? '<p class="cp-flag-why cp-pf-why">' + esc(why) + '</p>' : '')
        + '</div>';
    }
    // Both groups collapse and keep whatever you had open/closed across
    // re-renders (Incomplete starts open, Completed starts closed).
    function groupOpen(key, dflt){
      var el = document.querySelector('#cpCiQueueList .cp-ci-group[data-group="' + key + '"]');
      return el ? el.open : dflt;
    }
    function group(key, label, list, dflt){
      if (!list.length) return '';
      return '<details class="cp-ci-group" data-group="' + key + '"' + (groupOpen(key, dflt) ? ' open' : '') + '>'
        + '<summary>' + label + ' · ' + list.length + '</summary>' + list.map(ciRow).join('') + '</details>';
    }
    $('cpCiQueueList').innerHTML = group('pending', 'Incomplete', pending, true)
      + group('completed', 'Completed', completed, false);
  }

  // ─── Milestone check-ins: where each client is on midpoint / renewal /
  // offboarding (see PROGRAM_FORMS). t: { onboardDate, weekNow, weekTotal,
  // startsOn }; rows: that client's mapped client_program_forms rows. Only
  // rows for the current program (program_start = onboarding date) count,
  // so a client who renews gets a fresh set.
  function pfStates(t, rows){
    if (!t.weekTotal) return [];
    var start = t.onboardDate || '';
    return PROGRAM_FORMS.map(function(p){
      var dueWeek = pfDueWeek(p.key, t.weekTotal);
      var row = rows.filter(function(r){ return r.formKey === p.key && (r.programStart || '') === start; })[0] || null;
      var reached = !t.startsOn && t.weekNow >= dueWeek;
      var state = row && row.status === 'reviewed' ? 'reviewed'
        : row && row.status === 'submitted' ? 'submitted'
        : reached ? 'due' : 'upcoming';
      return { p: p, dueWeek: dueWeek, row: row, state: state, thisWeek: !t.startsOn && t.weekNow === dueWeek };
    });
  }
  // Milestones that need something: due and not in, or in and not reviewed.
  function pfAttention(ms){
    return (ms || []).filter(function(m){ return m.state === 'due' || m.state === 'submitted'; });
  }
  function pfStateText(m){
    if (m.state === 'reviewed') return 'Reviewed';
    if (m.state === 'submitted') return 'In · to review';
    if (m.state === 'due') return m.thisWeek ? 'Due this week' : 'Due since week ' + m.dueWeek;
    return 'Upcoming';
  }
  // Only the latest milestone that needs something shows: week 11 of 12 reads
  // "Next phase", week 12 reads "Reflection" (not every one still open).
  function pfRosterChips(c){
    var ms = pfAttention(c.milestones).slice(-1);
    if (!ms.length) return '';
    return ' <span class="cp-pf-chips">' + ms.map(function(m){
      return pfChip(m.p, m.p.short + (m.state === 'submitted' ? ' ✓' : ''), m.state === 'due');
    }).join('') + '</span>';
  }

  // "Mark reviewed" on a Check-ins this week row: reviews without opening the portal.
  async function onCiQuickReview(btn){
    var cid = btn.closest('[data-queue-client]').getAttribute('data-queue-client');
    var subIds = ciSubIdsByClient[cid] || []; if (!subIds.length) return;
    var on = btn.getAttribute('data-ci-quick') === '1', status = on ? 'Reviewed' : 'Submitted';
    // The To Do List's tick bubble: check it and fade the row while it saves.
    var tick = btn.classList.contains('cp-hw-rev') ? btn.closest('.cp-hwq-row') : null;
    btn.disabled = true;
    if (tick) { btn.classList.add('is-on'); btn.setAttribute('aria-pressed', 'true'); tick.classList.add('is-done'); }
    var res = await sb.from('client_pre_call_submissions').update({ status: status }).in('id', subIds);
    btn.disabled = false;
    if (res.error) {
      if (tick) { btn.classList.remove('is-on'); btn.setAttribute('aria-pressed', 'false'); tick.classList.remove('is-done'); }
      alert('Could not update: ' + res.error.message); return;
    }
    ciClosedByClient[cid] = on;
    // Keep the open portal's Check-ins tab in step if it's this client.
    if (viewingClientId === cid && portalData && portalData.preCallSubmissions) {
      portalData.preCallSubmissions.forEach(function(s){ if (subIds.indexOf(s.id) !== -1) s.status = status; });
    }
    renderCiQueue();
    if (tick) setTimeout(renderHwQueue, 350); else renderHwQueue();
  }

  // To Do List tick: the assignment is marked complete (and reviewed) without
  // opening it, then drops off the list.
  async function onHwQueueDone(btn){
    var id = btn.getAttribute('data-hwq-done');
    var row = btn.closest('.cp-hwq-row');
    btn.disabled = true;
    btn.classList.add('is-on'); btn.setAttribute('aria-pressed', 'true');
    if (row) row.classList.add('is-done');
    var now = new Date().toISOString();
    var res = await sb.from('client_assignments').update({ status: 'complete', reviewed_at: now }).eq('id', id);
    if (res.error) {
      btn.disabled = false;
      btn.classList.remove('is-on'); btn.setAttribute('aria-pressed', 'false');
      if (row) row.classList.remove('is-done');
      alert('Could not mark it complete: ' + res.error.message);
      return;
    }
    setTimeout(function(){
      hwReviewQueue = hwReviewQueue.filter(function(r){ return r.id !== id; });
      renderHwQueue();
    }, 350);
  }

  // An assignment opened from the dashboard's To Do List: its client's portal
  // loads behind it, and closing it goes back to the dashboard.
  var hwOpenFromDash = null; // { clientId, id } until the portal has loaded and opened it
  var hwSheetFromDash = false;

  // To Do List tick on an onboarding form: marked reviewed without opening it.
  async function onOnbQueueDone(btn){
    var id = btn.getAttribute('data-onbq-done');
    var row = btn.closest('.cp-hwq-row');
    btn.disabled = true;
    btn.classList.add('is-on'); btn.setAttribute('aria-pressed', 'true');
    if (row) row.classList.add('is-done');
    var res = await sb.from('client_program_forms').update({ status: 'reviewed', updated_at: new Date().toISOString() }).eq('id', id);
    if (res.error) {
      btn.disabled = false;
      btn.classList.remove('is-on'); btn.setAttribute('aria-pressed', 'false');
      if (row) row.classList.remove('is-done');
      alert('Could not mark it reviewed: ' + res.error.message);
      return;
    }
    roster.forEach(function(c){ if (c.onboarding && c.onboarding.id === id) c.onboarding.status = 'reviewed'; });
    setTimeout(function(){ renderHwQueue(); renderRoster(); }, 350);
  }

  function onQueueActivate(e){
    var onbDone = e.target.closest('[data-onbq-done]');
    if (onbDone) {
      if (e.type === 'keydown') return;  // the button handles its own Enter / Space as a click
      e.preventDefault(); e.stopPropagation();
      if (!onbDone.disabled) onOnbQueueDone(onbDone);
      return;
    }
    var done = e.target.closest('[data-hwq-done]');
    if (done) {
      if (e.type === 'keydown') return;  // the button handles its own Enter / Space as a click
      e.preventDefault(); e.stopPropagation();
      if (!done.disabled) onHwQueueDone(done);
      return;
    }
    var quick = e.target.closest('[data-ci-quick]');
    if (quick) {
      if (e.type === 'keydown') return;  // the button handles its own Enter / Space as a click
      e.preventDefault(); e.stopPropagation();
      if (!quick.disabled) onCiQuickReview(quick);
      return;
    }
    var row = e.target.closest('[data-queue-client]'); if (!row) return;
    if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    var cid = row.getAttribute('data-queue-client');
    var c = findRosterClient(cid);
    // An assignment opens as a quick view over the dashboard.
    var hwId = row.getAttribute('data-queue-hw');
    if (hwId) { openHwQuick(cid, hwId); return; }
    hwOpenFromDash = null;
    enterClientPortalView(cid, c ? c.name : '', row.getAttribute('data-queue-tab'));
  }
  ['cpHwQueueList','cpCiQueueList'].forEach(function(id){
    $(id).addEventListener('click', onQueueActivate);
    $(id).addEventListener('keydown', onQueueActivate);
  });

  // ─── Coach: open a client's portal to see what they see ───────────────
  // ?client=<id> in the URL while the coach is in a client's portal, so a
  // refresh reopens that client instead of dropping back to the roster.
  function writeClientParam(clientId){
    var q = new URLSearchParams(window.location.search);
    q.delete('tab');
    q.delete('me');
    if (clientId) q.set('client', clientId); else q.delete('client');
    if (clientId && clientMode) q.set('as', 'client'); else q.delete('as');
    // Back on the roster: the coach tab they were on (Forms, Competencies…).
    if (!clientId && coachSection && coachSection !== 'dashboard') q.set('open', coachSection); else q.delete('open');
    var search = q.toString() ? '?' + q.toString() : '';
    writeUrl(window.location.pathname + search + (clientId ? window.location.hash : ''));
  }

  function enterClientPortalView(clientId, name, tab, asClient){
    setClientModeFlag(!!asClient);
    writeClientParam(clientId);
    state.view = 'client';
    state.portalTab = tab || 'portal';
    $('cpBackToRoster').hidden = false;
    renderViewToggle();
    loadClientPortal(clientId, name);
  }

  function exitClientPortalView(){
    setClientModeFlag(false);
    writeClientParam(null);
    closeQuickEdit();
    qeFlush();
    unsubscribePortalRealtime();
    viewingClientId = null;
    portalData = null;
    crmRow = null;
    $('cpCrmCard').hidden = true;
    nicknameProfile = null;
    $('cpNicknameEdit').hidden = true;
    $('cpNicknameForm').hidden = true;
    state.view = 'coach';
    $('cpWelcome').textContent   = 'Welcome back, ' + firstNameOf(coachProfile, coachUser) + '.';
    $('cpRouteLine').textContent = 'Coach Dashboard';
    $('cpBackToRoster').hidden = true;
    if (hwOpenId) closeHwSheet();
    renderViewToggle();
    loadRoster();
  }

  $('cpBackToRoster').addEventListener('click', function(){
    if (ownPortal) exitOwnPortal(); else exitClientPortalView();
  });

  // ─── Coach: my own portal ─────────────────────────────────────────────
  // The "My portal" coach tab opens the coach's own portal: their own goals,
  // habits, to-dos, calendar and Body / Mind / Life, saved under their own
  // id. It runs exactly as a client's session would (the coach flags are
  // off), so the calendar connects the coach's own Google / Outlook account
  // and there are no coach controls. ?me=1 keeps it open on refresh.
  function enterOwnPortal(){
    if (!coachUser || ownPortal) return;
    if (state.view === 'client') exitClientPortalView();
    ownPortal = true;
    clientMode = false;
    isCoachSession = false;
    isCoachUser = false;
    ownProfile = coachProfile;
    var q = new URLSearchParams(window.location.search);
    ['client', 'as', 'open', 'tab'].forEach(function(k){ q.delete(k); });
    q.set('me', '1');
    writeUrl(window.location.pathname + '?' + q.toString() + window.location.hash);
    state.view = 'client';
    state.portalTab = tabFromHash() || 'portal';
    $('cpBackToRoster').hidden = false;
    $('cpBackToRoster').textContent = '← Back to coach dashboard';
    renderViewToggle();
    loadClientPortal(coachUser.id, preferredNameOf(coachProfile, coachUser));
  }

  function exitOwnPortal(){
    if (!ownPortal) return;
    ownPortal = false;
    isCoachSession = true;
    isCoachUser = true;
    ownProfile = null;
    $('cpBackToRoster').textContent = '← Back to dashboard';
    exitClientPortalView();
    setCoachSection('dashboard');
  }

  // ─── Coach: import a client from Notion (client-portal/notion-import.js) ─
  var viewingClientFullName = '';
  var notionImportStarted = false;
  function startNotionImport(){
    if (notionImportStarted || !window.NotionClientImport) return;
    notionImportStarted = true;
    window.NotionClientImport.start(sb, {
      client: function(){ return viewingClientId ? { id: viewingClientId, name: viewingClientFullName || viewingClientName } : null; },
      clients: function(){ return roster.map(function(c){ return { id: c.id, name: c.name, status: c.status || '' }; }); },
      done: function(id){ if (state.view === 'client' && viewingClientId === id) return loadClientPortal(id, viewingClientFullName); },
      rosterDone: function(){ if (state.view === 'coach') return loadRoster(); },
      invite: function(email){ return sendPortalInvite({ email: email }); }
    });
  }

  // ─── Coach: CRM details (client_crm, filled by Import from Notion) ─────
  // Coach only — the table isn't readable by clients and the card is hidden
  // in client mode. Days left counts down to the offboarding date.
  var crmRow = null;
  var crmByClient = {};   // client_id → client_crm row, for the roster's Client database

  // The CRM fields the coach can change from the portal. Options match the
  // Notion CRM ("Current Clients"); a change is written to Notion as well
  // (notion-client-import, action "crm_set"), so a re-import keeps it.
  var CRM_FIELDS = {
    testimonial: { label: 'Testimonial', options: ['Not started', 'Asked', 'Recontacted', 'NA', 'Done'] },
    case_study:  { label: 'Case study',  options: ['Potential', 'Not started', 'In progress', 'NA', 'Done'] },
    renewal:     { label: 'Renewal',     options: ['', 'Contacted', 'Considering', '1st Renewal', 'Declined', 'NA'] }
  };
  function crmOptions(field, value){
    var opts = CRM_FIELDS[field].options.slice(), h = '';
    value = value || '';
    if (opts.indexOf(value) === -1) opts.unshift(value); // keep an unknown / blank Notion value visible
    opts.forEach(function(o){ h += '<option value="' + esc(o) + '"' + (o === value ? ' selected' : '') + '>' + esc(o || '—') + '</option>'; });
    return h;
  }
  function crmSelect(clientId, field, value, label){
    return '<select class="cp-crm-select" data-crm-client="' + clientId + '" data-crm-field="' + field + '" aria-label="' + esc(label || CRM_FIELDS[field].label) + '">' + crmOptions(field, value) + '</select>';
  }
  function weightGoal(c){
    var cw = c.current_weight != null ? c.current_weight : c.weight;
    var w = cw != null ? String(+cw) : '', g = c.goal_weight != null ? String(+c.goal_weight) : '';
    return w && g ? w + ' → ' + g : (w || (g ? 'Goal ' + g : ''));
  }

  // → { ok } or { error }. Writes Notion first; the portal copy follows.
  async function saveCrmField(clientId, field, value){
    var r = await sb.functions.invoke('notion-client-import', { body: { action: 'crm_set', client_id: clientId, field: field, value: value } });
    var err = r.error ? (r.error.message || String(r.error)) : (r.data && r.data.error);
    if (err) return { error: err };
    var row = crmByClient[clientId] || (crmRow && viewingClientId === clientId ? crmRow : null);
    if (row) row[field] = value;
    if (viewingClientId === clientId) { if (!crmRow) crmRow = row || { client_id: clientId }; crmRow[field] = value; }
    return { ok: true, notion: !!(r.data && r.data.notion) };
  }

  // Any Testimonial / Case study select (Info card or Client database).
  document.addEventListener('change', async function(e){
    var sel = e.target.closest && e.target.closest('[data-crm-field]'); if (!sel) return;
    var cid = sel.getAttribute('data-crm-client'), field = sel.getAttribute('data-crm-field');
    var row = crmByClient[cid] || (viewingClientId === cid ? crmRow : null);
    var prev = row ? (row[field] || '') : '';
    sel.disabled = true;
    var out = await saveCrmField(cid, field, sel.value);
    sel.disabled = false;
    if (out.error) {
      sel.value = prev;
      alert('Couldn\'t save ' + CRM_FIELDS[field].label.toLowerCase() + ': ' + out.error);
      return;
    }
    if (viewingClientId === cid && state.view === 'client') { renderCrmCard(); crmSetStatus('ok', 'Saved'); }
    if (state.view === 'coach') renderDatabase();
  });

  var crmLoaded = false, crmMissing = false;
  var callLinkRow = null; // { meet_url } from client_call_links (the pre-call gate)

  async function loadCrmCard(clientId){
    crmRow = null;
    crmLoaded = false;
    $('cpCrmCard').hidden = true;
    syncDetailsTab();
    if (!isCoachSession) return;
    var got = await Promise.all([
      sb.from('client_crm').select('*').eq('client_id', clientId).maybeSingle(),
      sb.from('client_call_links').select('meet_url').eq('client_id', clientId).maybeSingle()
    ]);
    var r = got[0];
    if (viewingClientId !== clientId) return;
    // null = scripts/client_call_gate.sql not run yet
    callLinkRow = got[1].error ? null : { meet_url: (got[1].data && got[1].data.meet_url) || '' };
    crmMissing = !!(r.error && /client_crm/.test(r.error.message || '')); // client_crm.sql not run
    crmRow = r.data || null;
    crmLoaded = true;
    renderCrmCard();
    loadOclClient(clientId);
  }

  // Free-text / number CRM fields the coach edits on the Info tab.
  // Import from Notion seeds them (CRM + Onboarding Audit), but most are
  // rollups / formulas in Notion, so edits stay in the portal. Each edited
  // field is added to client_crm.edited_fields so a later import leaves it
  // alone (unless "Replace…" is ticked).
  var CRM_TEXT_FIELDS = {
    email:       { type: 'email',  max: 320 },
    time_zone:   { type: 'text',   max: 120, placeholder: 'e.g. America/New_York' },
    address:     { type: 'text',   max: 500 },
    weight:      { type: 'number' },
    goal_weight: { type: 'number' }
  };

  // "Body, Mind" (Notion rollup or our own save) ↔ ['body', 'mind'].
  function crmCoreKeys(v){
    var parts = String(v || '').toLowerCase().split(/[,;\/]+/).map(function(x){ return x.trim(); });
    return CORE_DEFS.filter(function(c){ return parts.indexOf(c.key) !== -1; }).map(function(c){ return c.key; });
  }
  function crmCoresText(keys){
    return CORE_DEFS.filter(function(c){ return keys.indexOf(c.key) !== -1; }).map(function(c){ return c.label; }).join(', ');
  }

  function crmSetStatus(kind, text){
    var el = $('cpCrmSaveState'); if (!el) return;
    el.className = 'cp-crm-save' + (kind ? ' is-' + kind : '');
    el.textContent = text || '';
  }

  // → { ok } or { error }. Portal-only fields, straight to client_crm.
  async function saveCrmLocal(clientId, patch){
    var row = crmByClient[clientId] || (viewingClientId === clientId ? crmRow : null);
    var edited = ((row && row.edited_fields) || []).slice();
    Object.keys(patch).forEach(function(k){ if (edited.indexOf(k) === -1) edited.push(k); });
    var body = Object.assign({ client_id: clientId, updated_at: new Date().toISOString(), edited_fields: edited }, patch);
    var r = await sb.from('client_crm').upsert(body, { onConflict: 'client_id' }).select('*').maybeSingle();
    if (r.error && /edited_fields/.test(r.error.message || '')) {
      // client_crm.sql not re-run yet: still save, but a re-import may undo it.
      delete body.edited_fields;
      r = await sb.from('client_crm').upsert(body, { onConflict: 'client_id' }).select('*').maybeSingle();
    }
    if (r.error) return { error: /client_crm/.test(r.error.message) ? 'Run scripts/client_crm.sql in Supabase first.' : r.error.message };
    if (r.data) {
      crmByClient[clientId] = r.data;
      if (viewingClientId === clientId) crmRow = r.data;
    }
    return { ok: true };
  }

  // The same status the roster and the Chasing Change Dashboard CRM use.
  async function saveClientStatus(clientId, value){
    var { error } = await sb.from('client_status').upsert(
      { client_id: clientId, status: value, updated_at: new Date().toISOString() },
      { onConflict: 'client_id' }
    );
    if (error) return { error: 'run scripts/client_status.sql in Supabase (' + error.message + ')' };
    var c = findRosterClient(clientId);
    if (c) c.status = value;
    await refreshClientTimeline(clientId);
    return { ok: true };
  }

  // After a status change: pausing starts the pause clock and un-pausing
  // moves the offboarding date later (scripts/client_pause.sql), so re-read
  // both and recompute the week for the roster and the open portal.
  async function refreshClientTimeline(clientId){
    var res = await Promise.all([
      sb.from('client_status').select('*').eq('client_id', clientId).maybeSingle(),
      sb.from('client_dashboard').select('*').eq('client_id', clientId).maybeSingle()
    ]);
    var st = res[0].data || null, d = res[1].data;
    if (!d) return;
    var t = programTimeline(d, st);
    var c = findRosterClient(clientId);
    if (c) {
      Object.assign(c, { statusRow: st, onboardDate: d.onboard_date || '', offboardDate: d.offboard_date || '',
        route: t.route || 'No route set', weekNow: t.weekNow, weekTotal: t.weekTotal, startsOn: t.startsOn, paused: t.paused,
        progress: t.weekTotal ? Math.round(t.weekNow / t.weekTotal * 100) : 0 });
    }
    if (portalData && portalData.clientId === clientId) {
      Object.assign(portalData, { statusRow: st, onboardDate: d.onboard_date || '', offboardDate: d.offboard_date || '' }, t);
      renderRouteHeader(portalData);
    }
  }

  function crmField(label, html, cls){
    return '<label class="cp-crm-field' + (cls ? ' ' + cls : '') + '"><span>' + esc(label) + '</span>' + html + '</label>';
  }
  function crmReadout(label, text){
    return '<div class="cp-crm-field cp-crm-readout"><span>' + esc(label) + '</span><b>' + esc(text) + '</b></div>';
  }
  function crmInput(field, value){
    var f = CRM_TEXT_FIELDS[field];
    var v = value == null ? '' : String(f.type === 'number' ? +value : value);
    return '<input class="cp-crm-input" type="' + f.type + '"'
      + (f.type === 'number' ? ' step="0.1" min="0" inputmode="decimal"' : '')
      + (f.max ? ' maxlength="' + f.max + '"' : '')
      + (f.placeholder ? ' placeholder="' + esc(f.placeholder) + '"' : '')
      + ' data-crm-text="' + field + '" value="' + esc(v) + '">';
  }

  function renderCrmCard(){
    var el = $('cpCrmCard');
    if (!crmLoaded || !viewingClientId) { el.hidden = true; el.innerHTML = ''; syncDetailsTab(); return; }
    if (crmMissing) {
      el.innerHTML = '<p class="cp-caption" style="margin:0;">Run scripts/client_crm.sql in Supabase to turn on the Info tab.</p>';
      el.hidden = clientMode; syncDetailsTab(); return;
    }
    var c = crmRow || {}, d = portalData || {};
    var rc = findRosterClient(viewingClientId) || {};

    // Program: dates + status are editable; week and days left follow from the dates.
    var on = parseDay(d.onboardDate), off = parseDay(d.offboardDate);
    var left = off ? daysBetween(todayStart(), off) : null;
    var statusOpts = '<option value="">No status</option>';
    CLIENT_STATUSES.forEach(function(s){ statusOpts += '<option' + (s === rc.status ? ' selected' : '') + '>' + s + '</option>'; });
    var program = crmField('Client status', '<select class="cp-crm-input" data-crm-status>' + statusOpts + '</select>')
      + crmField('Program start', '<input class="cp-crm-input" type="date" data-crm-date="onboard_date" value="' + esc(d.onboardDate || '') + '">')
      + crmField('Program end', '<input class="cp-crm-input" type="date" data-crm-date="offboard_date" value="' + esc(d.offboardDate || '') + '">')
      + crmReadout('Week', d.weekTotal ? weekLabel(d) : '—')
      + crmReadout('Days left', left == null ? '—' : left >= 0 ? String(left) : 'Ended ' + shortDate(off));
    var hint = on && off && off <= on ? '<p class="cp-crm-hint">Program end needs to be after the start.</p>' : '';

    var keys = crmCoreKeys(c.cores);
    var chips = CORE_DEFS.map(function(core){
      var sel = keys.indexOf(core.key) !== -1;
      return '<button type="button" class="cp-crm-core' + (sel ? ' is-on' : '') + '" data-crm-core="' + core.key + '" aria-pressed="' + sel + '" style="--core:' + core.color + '">' + esc(core.label) + '</button>';
    }).join('');

    function section(title, body, cls){
      return '<div class="cp-crm-section"><h3>' + esc(title) + '</h3><div class="cp-crm-row' + (cls ? ' ' + cls : '') + '">' + body + '</div></div>';
    }
    el.innerHTML = '<div class="cp-crm-head"><p>Coach only</p><div class="cp-crm-meta">'
      + '<span id="cpCrmSaveState" class="cp-crm-save"></span>'
      + '<span>' + (c.synced_at ? 'Imported from Notion ' + esc(shortDate(new Date(c.synced_at))) : 'Not imported from Notion yet') + '</span>'
      + (c.notion_url ? '<a href="' + esc(c.notion_url) + '" target="_blank" rel="noopener">Open in Notion ↗</a>' : '')
      + '</div></div>'
      + section('Program', program, 'cp-crm-row--5') + programLengthChips() + hint
      // Contact and body details are on the Profile card above (the client
      // sees and edits that one too). Renewal / Testimonial / Case study
      // live on the Client Database, coach eyes only.
      + section('Coaching', '<div class="cp-crm-field cp-crm-wide"><span>Cores</span><div class="cp-crm-cores" role="group" aria-label="Cores">' + chips + '</div></div>'
          + crmField('Start weight', crmInput('weight', c.weight)))
      + section('Coaching call', callLinkRow
          ? crmField('Google Meet link', '<input class="cp-crm-input" type="url" maxlength="500" placeholder="https://meet.google.com/abc-defg-hij" data-call-link value="' + esc(callLinkRow.meet_url) + '">', 'cp-crm-wide')
            + '<p class="cp-crm-wide" style="margin:0;font-size:13px;opacity:.75;">Kept off the calendar invite. The client gets it at <b>chasingchange.co/join</b> only after sending their pre-call form (within the last 6 days). Put that address in the invite instead of the Meet link.</p>'
          : '<p class="cp-crm-hint" style="margin:0;">Run scripts/client_call_gate.sql in Supabase to require the pre-call form before calls.</p>');
    el.hidden = clientMode;
    syncAllLenGroups();
    syncDetailsTab();
    renderOnbCard();
    onbSyncCrm();
  }

  // ─── Profile tab (clients and coach) ──────────────────────────────────
  // Name, contact, address (its time zone is worked out from it), birthday,
  // height, current / goal weight and emergency contact. The onboarding form
  // fills it in; the client edits it here, and so does the coach. Read and
  // written through get_client_profile / save_client_profile
  // (scripts/client_profile_fields.sql), so a client only ever touches these
  // fields of their client_crm row. Fields save when you leave them.
  var profRow = null, profLoaded = false, profMissing = false;

  var PROF_FIELDS = {
    full_name:         { label: 'Name',              type: 'text',   max: 200, required: true },
    email:             { label: 'Email',             type: 'email',  max: 320 },
    birthday:          { label: 'Birthday',          type: 'date' },
    emergency_contact: { label: 'Emergency contact', type: 'area',   max: 1000, placeholder: 'Name, phone number and email' },
    address:           { label: 'Address',           type: 'area',   max: 500, placeholder: 'Street, city, state, ZIP' },
    time_zone:         { label: 'Time zone',         type: 'text',   max: 120, placeholder: 'e.g. America/New_York' },
    height_in:         { label: 'Height',            type: 'height' },
    current_weight:    { label: 'Current weight',    type: 'number', unit: 'lbs' },
    goal_weight:       { label: 'Goal weight',       type: 'number', unit: 'lbs' }
  };

  async function loadProfileCard(clientId){
    profRow = null; profLoaded = false; profMissing = false;
    $('cpProfileCard').hidden = true;
    syncDetailsTab();
    if (!window.CCProfile) return;
    var r = await window.CCProfile.load(sb, clientId);
    if (viewingClientId !== clientId) return;
    profMissing = !!(r.missing || r.error);
    profRow = profMissing ? null : r;
    profLoaded = true;
    // No contact email on the profile yet: use the one they sign in with.
    if (profRow && !profRow.email && profRow.login_email) {
      profRow.email = profRow.login_email;
      saveProfile(clientId, { email: profRow.login_email });
    }
    renderProfileCard();
    maybeAskMissingProfile(clientId);
  }

  // A client missing their birthday, emergency contact or address is asked
  // for them once each time they sign in (Later waits until the next
  // sign-in). Only on their own portal, never for the coach.
  var PF_ASK = ['birthday', 'emergency_contact', 'address'];
  var pfAskClient = null;
  function maybeAskMissingProfile(clientId){
    if (!profRow || isCoachSession || clientMode || ownPortal || !isOwnPortal() || viewingClientId !== clientId) return;
    var missing = PF_ASK.filter(function(k){ return !profRow[k]; });
    if (!missing.length) return;
    var key = 'cc_pf_ask_' + clientId;
    try { if (sessionStorage.getItem(key)) return; sessionStorage.setItem(key, '1'); } catch (e) {}
    pfAskClient = clientId;
    $('cpPfAskError').textContent = '';
    $('cpPfAskFields').innerHTML = missing.map(function(k){
      var f = PROF_FIELDS[k], id = 'cpPfAsk_' + k;
      var input = f.type === 'date'
        ? '<input type="date" class="cp-goal-form-input" id="' + id + '" data-pf-ask="' + k + '" max="' + todayKeyPf() + '" />'
        : '<textarea class="cp-goal-form-input cp-goal-form-input--ta" id="' + id + '" data-pf-ask="' + k + '" maxlength="' + f.max + '" placeholder="' + esc(f.placeholder || '') + '"></textarea>';
      return '<div class="cp-goal-form-field"><label for="' + id + '">' + esc(f.label) + '</label>' + input + '</div>';
    }).join('');
    openModal('cpPfAskOverlay');
  }
  document.addEventListener('click', function(e){
    if (e.target.closest('[data-pf-ask-later]')) closeModal('cpPfAskOverlay');
  });
  $('cpPfAskSave').addEventListener('click', async function(){
    var cid = pfAskClient; if (!cid || !profRow) return;
    var patch = {};
    $('cpPfAskFields').querySelectorAll('[data-pf-ask]').forEach(function(el){
      var v = el.value.trim(); if (v) patch[el.getAttribute('data-pf-ask')] = v;
    });
    if (!Object.keys(patch).length) { $('cpPfAskError').textContent = 'Fill in at least one, or tap Later.'; return; }
    if (patch.address && window.CCProfile) { var tz = window.CCProfile.tzFromAddress(patch.address); if (tz) patch.time_zone = tz; }
    var btn = this; btn.disabled = true; btn.textContent = 'Saving…';
    var out = await saveProfile(cid, patch);
    btn.disabled = false; btn.textContent = 'Save';
    if (out.error) { $('cpPfAskError').textContent = 'Couldn’t save: ' + out.error; return; }
    closeModal('cpPfAskOverlay');
    if (viewingClientId === cid) renderProfileCard();
  });

  function profSetStatus(kind, text){
    var el = $('cpProfSaveState'); if (!el) return;
    el.className = 'cp-crm-save' + (kind ? ' is-' + kind : '');
    el.textContent = text || '';
  }

  function profInput(key){
    var f = PROF_FIELDS[key], p = profRow || {}, v = p[key];
    var attrs = ' data-prof="' + key + '" aria-label="' + esc(f.label) + '"' + (f.max ? ' maxlength="' + f.max + '"' : '') + (f.placeholder ? ' placeholder="' + esc(f.placeholder) + '"' : '');
    if (f.type === 'area') return '<textarea class="cp-crm-input" rows="2" style="resize:vertical;"' + attrs + '>' + esc(v || '') + '</textarea>';
    if (f.type === 'date') return '<input class="cp-crm-input" type="date" max="' + todayKeyPf() + '"' + attrs + ' value="' + esc(v || '') + '">';
    if (f.type === 'height') return '<input class="cp-crm-input" type="text" placeholder="e.g. 5\'10&quot; or 178 cm"' + attrs + ' value="' + esc(v ? window.CCProfile.heightText(+v) : '') + '">';
    if (f.type === 'number') return '<input class="cp-crm-input" type="number" step="0.1" min="0" inputmode="decimal"' + attrs + ' value="' + esc(v == null ? '' : String(+v)) + '">';
    return '<input class="cp-crm-input" type="' + f.type + '"' + attrs + ' value="' + esc(v || '') + '">';
  }

  function renderProfileCard(){
    var el = $('cpProfileCard');
    if (!profLoaded || !viewingClientId) { el.hidden = true; el.innerHTML = ''; syncDetailsTab(); return; }
    var coachView = isCoachSession && !clientMode;
    if (profMissing) {
      el.innerHTML = coachView ? '<p class="cp-caption" style="margin:0;">Run scripts/client_profile_fields.sql in Supabase to turn on the Profile tab for you and your clients.</p>' : '';
      el.hidden = !coachView; syncDetailsTab(); return;
    }
    var p = profRow || {}, P = window.CCProfile;
    var age = P.ageFrom(p.birthday);
    var who = coachView ? 'Their' : 'Your';
    function section(title, body){ return '<div class="cp-crm-section"><h3>' + esc(title) + '</h3><div class="cp-crm-row">' + body + '</div></div>'; }
    function field(key, cls, extra){ return crmField(PROF_FIELDS[key].label + (PROF_FIELDS[key].unit ? ' (' + PROF_FIELDS[key].unit + ')' : ''), profInput(key) + (extra || ''), cls); }

    var tz = p.time_zone || '';
    var tzHtml = coachView
      ? field('time_zone', '', '<small class="cp-prof-note">Set from the address. Type to override.</small>')
      : crmReadout('Time zone', tz ? P.tzLabel(tz) : 'Add your address');
    var cw = p.current_weight != null ? +p.current_weight : null, gw = p.goal_weight != null ? +p.goal_weight : null;
    var toGo = cw != null && gw != null ? Math.abs(cw - gw) : null;
    var toGoText = toGo == null ? '—' : toGo < 0.5 ? 'At goal' : (Math.round(toGo * 10) / 10) + ' lbs to ' + (gw < cw ? 'lose' : 'gain');
    var toGoNote = '';
    if (toGo != null && toGo >= 0.5) {
      var wk = Math.ceil(toGo / (gw < cw ? 2 : 1));   // safe pace: lose 2 lbs or gain 1 lb a week
      toGoNote = 'About ' + wk + ' week' + (wk === 1 ? '' : 's') + ' at a safe pace';
    }
    var sw = p.weight != null && p.weight !== '' && isFinite(+p.weight) ? +p.weight : null;
    var sinceNote = sw != null && cw != null && Math.abs(cw - sw) >= 0.5
      ? (cw < sw ? '−' : '+') + (Math.round(Math.abs(cw - sw) * 10) / 10) + ' lbs since ' + (coachView ? 'they' : 'you') + ' started (' + (Math.round(sw * 10) / 10) + ' lbs)' : '';

    el.innerHTML = '<div class="cp-crm-head"><p>' + who + ' profile</p><div class="cp-crm-meta"><span id="cpProfSaveState" class="cp-crm-save"></span>'
      + (p.updated_at ? '<span>Updated ' + esc(shortDate(new Date(p.updated_at))) + '</span>' : '') + '</div></div>'
      + section('About', field('full_name') + field('email')
          + field('birthday', '', '<small class="cp-prof-note">' + (age != null ? age + ' years old' : '&nbsp;') + '</small>')
          + field('emergency_contact', 'cp-crm-wide'))
      + section('Address', field('address', 'cp-crm-wide') + tzHtml)
      + section('Body', field('height_in')
          + field('current_weight', '', sinceNote ? '<small class="cp-prof-note">' + esc(sinceNote) + '</small>' : '')
          + field('goal_weight')
          + crmReadout('To go', toGoText)
          + '<p class="cp-crm-wide cp-prof-note" style="margin:0;">' + (toGoNote ? esc(toGoNote) + '. ' : '') + 'These feed ' + (coachView ? 'their' : 'your') + ' Body page and the macro calculator.</p>');
    el.hidden = false;
    syncDetailsTab();
  }

  // → { ok } or { error }
  async function saveProfile(clientId, patch){
    var r = await sb.rpc('save_client_profile', { target: clientId, patch: patch });
    if (r.error) return { error: /save_client_profile|function/.test(r.error.message || '') ? 'Run scripts/client_profile_fields.sql in Supabase first.' : r.error.message };
    if (viewingClientId === clientId && r.data) profRow = r.data;
    // Keep the coach's copies (Client Database, Info) in step.
    var row = crmByClient[clientId] || (viewingClientId === clientId ? crmRow : null);
    if (row) Object.keys(patch).forEach(function(k){ if (k !== 'full_name') row[k] = r.data && k in r.data ? r.data[k] : patch[k]; });
    if (patch.full_name && viewingClientId === clientId) viewingClientFullName = patch.full_name;
    return { ok: true };
  }

  $('cpProfileCard').addEventListener('change', async function(e){
    var t = e.target, key = t.getAttribute && t.getAttribute('data-prof');
    var cid = viewingClientId; if (!key || !cid || !profRow) return;
    var f = PROF_FIELDS[key], P = window.CCProfile, v = t.value.trim();
    if (f.type === 'number') {
      if (v !== '' && (!isFinite(+v) || +v <= 0)) { profSetStatus('error', 'Enter a weight in lbs'); return; }
      v = v === '' ? null : +v;
    } else if (f.type === 'height') {
      if (v === '') v = null;
      else { v = P.parseHeight(v); if (!v || v < 36 || v > 100) { profSetStatus('error', 'Enter a height like 5\'10" or 178 cm'); return; } }
    } else if (f.type === 'date') {
      v = v || null;
    } else if (f.required && !v) {
      t.value = profRow[key] || ''; profSetStatus('error', f.label + ' can’t be blank'); return;
    }
    var cur = profRow[key];
    if (String(cur == null ? '' : cur) === String(v == null ? '' : v)) { if (f.type === 'height' && v) t.value = P.heightText(v); return; }
    var patch = {}; patch[key] = v;
    // Moving house moves the time zone with it.
    if (key === 'address' && v) { var tz = P.tzFromAddress(v); if (tz && tz !== profRow.time_zone) patch.time_zone = tz; }
    profSetStatus('saving', 'Saving…');
    var out = await saveProfile(cid, patch);
    if (viewingClientId !== cid) return;
    if (out.error) { profSetStatus('error', 'Couldn’t save: ' + out.error); return; }
    renderProfileCard();
    if (state.view === 'coach') renderDatabase();
    profSetStatus('ok', patch.time_zone && key === 'address' ? 'Saved · time zone set to ' + P.tzLabel(patch.time_zone) : 'Saved');
  });

  // ─── Coach: onboarding checklist (Onboarding & Offboarding tab) ───────
  // Was the "Onboarding" page under each client in the Notion CRM. The
  // template is edited from the Forms tab ("Onboarding checklist") and saved
  // in public.form_settings (key 'onboarding_checklist'). Every client shows
  // that one template; their ticks are saved in
  // public.client_onboarding_checklist (scripts/client_onboarding_checklist.sql)
  // and matched by task id, so template edits reach every client.
  //
  // Item types: section (a card; `core` colours it), heading, task (`url`
  // turns its label into a link).
  var ONB_CHECKLIST_DEFAULT = [
    { id:'pre',            type:'section', label:'Pre/Post Onboarding' },
    { id:'payment',        type:'task',    label:'Payment' },
    { id:'waiver',         type:'task',    label:'Waiver' },
    { id:'welcome_letter', type:'task',    label:'Welcome Letter' },
    { id:'portal_mailer',  type:'task',    label:'Portal Mailer' },
    { id:'fitness_mailer', type:'task',    label:'Fitness App Mailer' },
    { id:'updated_crm',    type:'task',    label:'Updated CRM' },
    { id:'expectations',   type:'task',    label:'Client Expectations' },
    { id:'weekly_checkin', type:'task',    label:'Set Weekly Check-in' },
    { id:'body',           type:'section', label:'Body Onboarding', core:'body' },
    { id:'h_review',       type:'heading', label:'Review System' },
    { id:'review_tracker', type:'task',    label:'Review Progress Tracker' },
    { id:'review_home',    type:'task',    label:'Review Notion Homepage' },
    { id:'h_equipment',    type:'heading', label:'Equipment Procurement' },
    { id:'body_scale',     type:'task',    label:'Body Scale', url:'https://www.amazon.com/dp/B095YJW56C' },
    { id:'food_scale',     type:'task',    label:'Food Scale', url:'https://www.amazon.com/dp/B0B2R6VG5Z' },
    { id:'h_nutrition',    type:'heading', label:'Nutrition' },
    { id:'weight_goal',    type:'task',    label:'Weight Goal' },
    { id:'macro_target',   type:'task',    label:'Calorie & Macro Target' },
    { id:'cardio_goal',    type:'task',    label:'Cardio Goal' },
    { id:'h_fitness',      type:'heading', label:'Fitness' },
    { id:'first_week',     type:'task',    label:'The First Week Checklist' },
    { id:'exercise_1',     type:'task',    label:'Set Exercise Day 1' },
    { id:'cardio_1',       type:'task',    label:'Set Cardio Day 1' },
    { id:'exercise_2',     type:'task',    label:'Set Exercise Day 2' },
    { id:'cardio_2',       type:'task',    label:'Set Cardio Day 2' },
    { id:'exercise_3',     type:'task',    label:'Set Exercise Day 3' }
  ];
  var OCL_TYPES = [{ key:'task', label:'Task' }, { key:'heading', label:'Heading' }, { key:'section', label:'Card' }];

  function oclNewId(){ return 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function oclCoreDef(k){ return CORE_DEFS.filter(function(c){ return c.key === k; })[0] || null; }
  // Cleans a stored list. keepDone keeps a client's ticks; the template has none.
  function oclNormalize(list, keepDone){
    var out = [], seen = {};
    (Array.isArray(list) ? list : []).forEach(function(it){
      if (!it || typeof it.label !== 'string') return;
      var label = it.label.trim().slice(0, 200); if (!label) return;
      var type = it.type === 'section' || it.type === 'heading' ? it.type : 'task';
      var id = typeof it.id === 'string' && it.id && !seen[it.id] ? it.id : oclNewId();
      seen[id] = true;
      var o = { id:id, type:type, label:label };
      var url = typeof it.url === 'string' ? it.url.trim() : '';
      if (type === 'task' && /^https?:\/\/\S+$/i.test(url)) o.url = url.slice(0, 1000);
      if (type === 'section' && oclCoreDef(it.core)) o.core = it.core;
      if (keepDone && type === 'task' && it.done) o.done = true;
      out.push(o);
    });
    return out;
  }
  var oclTemplate = oclNormalize(ONB_CHECKLIST_DEFAULT);

  async function loadOclTemplate(){
    var r = await sb.from('form_settings').select('fields').eq('key', 'onboarding_checklist').maybeSingle();
    if (r.error || !r.data || !r.data.fields) return;
    var items = oclNormalize(r.data.fields.items);
    if (items.length) oclTemplate = items;
  }

  var oclClient = null;   // { clientId, items (null until their first tick), missing }
  async function loadOclClient(clientId){
    oclClient = null;
    var res = await Promise.all([
      sb.from('client_onboarding_checklist').select('items').eq('client_id', clientId).maybeSingle(),
      loadOclTemplate().catch(function(){})
    ]);
    if (viewingClientId !== clientId) return;
    var r = res[0];
    oclClient = {
      clientId: clientId,
      missing: !!(r.error && /client_onboarding_checklist/.test(r.error.message || '')),
      items: r.data ? oclNormalize(r.data.items, true) : null
    };
    renderOnbCard();
  }
  // The checklist is always the coach's template, so edits (new Body
  // Onboarding tasks, renames, removals) reach every client, including ones
  // already under way. A client's saved copy only carries their ticks,
  // matched by task id.
  function oclItems(){
    var done = {};
    if (oclClient && oclClient.items) oclClient.items.forEach(function(i){ if (i.done) done[i.id] = true; });
    return oclTemplate.map(function(i){
      var o = Object.assign({}, i);
      if (o.type === 'task' && done[o.id]) o.done = true; else delete o.done;
      return o;
    });
  }
  function oclCount(items){
    var t = items.filter(function(i){ return i.type === 'task'; });
    return { done: t.filter(function(i){ return i.done; }).length, total: t.length };
  }

  // Sections (cards) with their headings and tasks.
  function oclGroups(items){
    var groups = [], cur = null;
    items.forEach(function(it){
      if (it.type === 'section') { cur = { sec: it, items: [] }; groups.push(cur); return; }
      if (!cur) { cur = { sec: null, items: [] }; groups.push(cur); }
      cur.items.push(it);
    });
    return groups;
  }

  // Which cards the coach has collapsed (this browser only).
  function oclClosed(){ try { return JSON.parse(localStorage.getItem('cp_onb_closed') || '{}') || {}; } catch (e) { return {}; } }
  function oclSetClosed(id, closed){
    var m = oclClosed();
    if (closed) m[id] = 1; else delete m[id];
    try { localStorage.setItem('cp_onb_closed', JSON.stringify(m)); } catch (e) {}
  }

  function oclHtml(){
    if (!oclClient) return '<p class="cp-caption" style="margin:0;">Loading checklist…</p>';
    if (oclClient.missing) return '<p class="cp-caption" style="margin:0;">Run scripts/client_onboarding_checklist.sql in Supabase to turn on the onboarding checklist.</p>';
    var closed = oclClosed();
    return '<div class="cp-ocl-grid">' + oclGroups(oclItems()).map(function(g){
      var core = g.sec && oclCoreDef(g.sec.core);
      var n = oclCount(g.items);
      var body = g.items.map(function(it){
        if (it.type === 'heading') return '<p class="cp-ocl-h">' + esc(it.label) + '</p>';
        var text = it.url ? '<a href="' + esc(it.url) + '" target="_blank" rel="noopener">' + esc(it.label) + ' ↗</a>' : esc(it.label);
        return '<label class="cp-ocl-task' + (it.done ? ' is-done' : '') + '"><input type="checkbox" data-ocl-id="' + esc(it.id) + '"' + (it.done ? ' checked' : '') + ' /><span>' + text + '</span></label>';
      }).join('') || '<p class="cp-caption" style="margin:0;">No tasks yet.</p>';
      var id = g.sec ? g.sec.id : '_top';
      return '<details class="cp-ocl-sec" data-ocl-sec="' + esc(id) + '"' + (closed['sec:' + id] ? '' : ' open') + (core ? ' style="--core:' + core.color + '"' : '') + '>'
        + '<summary><span class="cp-ocl-caret" aria-hidden="true"></span><span class="cp-ocl-sec-title">' + esc(g.sec ? g.sec.label : 'Checklist') + '</span>'
        + '<span class="cp-ocl-n">' + n.done + '/' + n.total + '</span></summary>'
        + '<div class="cp-ocl-body">' + body + '</div></details>';
    }).join('') + '</div>';
  }

  // ─── Coach: the client's onboarding (Onboarding & Offboarding tab) ──────────────────
  // One collapsible card: the onboarding checklist, then their onboarding
  // form (answers, mark reviewed, ask again, edit questions).
  function onbRow(){
    return ((portalData && portalData.programForms) || []).filter(function(r){ return r.formKey === 'onboarding'; })[0] || null;
  }
  var ONB_SOURCE = { portal: 'Filled in on the portal', notion: 'Imported from their Notion Onboarding Audit', existing: 'Marked as already onboarded' };

  // ─── Coach: Onboarding & Offboarding answers (its tab, right side) ─
  // Read only. What the client wrote on their onboarding form and on their
  // end-of-program reflection (form key "offboarding"), beside the
  // Onboarding card. Reviewing, asking again and editing questions stay on the
  // Onboarding card and the Check-ins tab.
  function renderIntakeCard(){
    var el = $('cpIntakeCard'); if (!el) return;
    if (!isCoachSession || clientMode || !portalData || !viewingClientId) { el.hidden = true; el.innerHTML = ''; return; }
    var forms = portalData.programForms || [];
    function when(r){ return r.submittedAt || r.updatedAt || ''; }
    function meta(r){
      if (!r) return '';
      var bits = [r.status === 'reviewed' ? 'Reviewed' : r.status === 'submitted' ? 'Sent' : 'Started, not sent'];
      if (r.formKey === 'onboarding' && ONB_SOURCE[r.source] && r.source !== 'portal') bits.push(ONB_SOURCE[r.source]);
      if (when(r)) bits.push(shortDate(new Date(when(r))));
      return bits.join(' · ');
    }
    function sec(title, r, emptyText){
      return '<div class="cp-intake-sec"><div class="cp-intake-sec-head"><h3>' + esc(title) + '</h3>'
        + (r ? '<span>' + esc(meta(r)) + '</span>' : '') + '</div>'
        + (r && pfHasAnswers(r) ? pfAnswersHtml(PF_FIELDS[r.formKey] || [], r.answers) : '<p class="cp-intake-empty">' + esc(emptyText) + '</p>')
        + '</div>';
    }
    var onb = onbRow();
    var offs = forms.filter(function(r){ return r.formKey === 'offboarding'; })
      .sort(function(a, b){ return String(when(b)).localeCompare(String(when(a))); });
    var h = '<div class="cp-crm-head"><p>Onboarding &amp; Offboarding</p><div class="cp-crm-meta"><span>Read only</span></div></div>'
      + sec('Onboarding', onb, 'No onboarding answers yet.');
    if (!offs.length) h += sec('Offboarding', null, 'Their end-of-program reflection shows here once you fill it in on their final call (Check-ins tab).');
    else offs.forEach(function(r){
      h += sec(offs.length > 1 && r.programStart ? 'Offboarding · program from ' + shortDate(parseDay(r.programStart)) : 'Offboarding', r, 'No answers yet.');
    });
    el.innerHTML = h;
    el.hidden = false;
  }

  function renderOnbCard(){
    renderIntakeCard();
    var el = $('cpOnbCard'); if (!el) return;
    if (!isCoachSession || clientMode || !portalData || !viewingClientId) { el.hidden = true; el.innerHTML = ''; return; }
    var row = onbRow(), done = onbDone(row);
    var pill = !row ? statusPill('Form not started', '#9aa3ad')
      : row.status === 'draft' ? statusPill('Form started · not sent', '#f58b1c')
      : row.status === 'submitted' ? statusPill('Form in · to review', '#2a9df0')
      : statusPill('Form reviewed', '#3d9b37');
    var meta = row && done ? (ONB_SOURCE[row.source] || '') + (row.submittedAt ? ' · ' + shortDate(new Date(row.submittedAt)) : '') : '';
    var body;
    // The answers themselves are on the read-only card to the right.
    if (done && pfHasAnswers(row)) body = '<p class="cp-body-text" style="margin:0;">Their answers are on the right.</p>';
    else if (done) body = '<p class="cp-body-text" style="margin:0;">They don’t have to fill it in. No answers on file yet: Import from Notion copies their Onboarding Audit here if they have one.</p>';
    else if (row && pfHasAnswers(row)) body = '<p class="cp-body-text" style="margin:0 0 10px;">They’ve started it but haven’t sent it. Until they do, they only see the form when they sign in.</p><details class="cp-onb-answers"><summary>What they’ve filled in so far</summary>' + pfAnswersHtml(PF_FIELDS.onboarding, row.answers) + '</details>';
    else body = '<p class="cp-body-text" style="margin:0;">Not filled in yet. When they sign in, they’ll be asked to fill it in before they can see the rest of their portal. Already onboarded them in Notion? Import from Notion, or mark them as already onboarded.</p>';
    var btns = '';
    if (row && row.status === 'submitted') btns += '<button type="button" class="cp-btn-sm cp-btn-sm--primary" data-onb-act="review">Mark reviewed</button>';
    if (row && row.status === 'reviewed' && row.source !== 'existing') btns += '<button type="button" class="cp-btn-sm" data-onb-act="unreview">Mark not reviewed</button>';
    if (!done) btns += '<button type="button" class="cp-btn-sm" data-onb-act="skip">Mark as already onboarded</button>';
    if (row) btns += '<button type="button" class="cp-btn-sm" data-onb-act="reset">' + (done ? 'Ask them to fill it in' : 'Clear their answers') + '</button>';
    btns += '<button type="button" class="cp-btn-sm" data-onb-act="editq">Edit questions</button>';
    // Suggested goals: read automatically once the form is in, before review,
    // but only while they have no goals yet and the coach hasn't already gone
    // through suggestions for them. After that it's the "Suggest goals" button.
    if (row && pfHasAnswers(row) && isCoachSession && !clientMode) {
      if (row.status === 'submitted' && (!onbSug || onbSug.clientId !== viewingClientId)
        && !((portalData && portalData.goals) || []).length && !onbSugSeen(viewingClientId).handled) setTimeout(onbSuggest, 0);
      body += onbSugHtml(row);
    }
    var n = oclClient && !oclClient.missing ? oclCount(oclItems()) : null;
    el.innerHTML = '<details class="cp-onb-wrap"' + (oclClosed().card ? '' : ' open') + ' data-ocl-card>'
      + '<summary class="cp-crm-head"><p><span class="cp-ocl-caret" aria-hidden="true"></span>Onboarding</p><div class="cp-crm-meta">'
      + (n ? '<span class="cp-ocl-total">' + n.done + ' of ' + n.total + ' done</span>' : '') + pill + '</div></summary>'
      + oclHtml()
      + '<div class="cp-btn-row" style="margin-top:12px;"><button type="button" class="cp-btn-sm" data-onb-act="editcl">Edit checklist</button><span class="cp-save-note" id="cpOclNote"></span></div>'
      + '<div class="cp-onb-form"><div class="cp-onb-form-head"><h3>Onboarding form</h3>' + (meta ? '<span>' + esc(meta) + '</span>' : '') + '</div>'
      + body
      + '<div class="cp-btn-row" style="margin-top:14px;">' + btns + '<span class="cp-save-note" id="cpOnbCardNote"></span></div></div>'
      + '</details>';
    el.hidden = false;
  }

  // ─── Coach: goals suggested from the onboarding form ─────────────────
  // Suggestions come straight from their answers (goal weight, cardio goal,
  // salary…), worked out here with no AI; each can be added as is, edited
  // first, or dismissed.
  var onbSug = null;   // { clientId, status: ok, goals, note }

  // Per client, on this device: suggestions already added, edited or
  // dismissed (by title) so they aren't offered again, and whether the coach
  // has gone through them (stops the automatic read).
  var ONB_SUG_KEY = 'cp-onb-sug-seen-v1';
  function onbSugAll(){ try { return JSON.parse(localStorage.getItem(ONB_SUG_KEY) || '{}') || {}; } catch (e) { return {}; } }
  function onbSugSeen(cid){ var s = onbSugAll()[cid] || {}; return { handled: !!s.handled, titles: s.titles || [] }; }
  function onbSugMark(cid, title){
    var all = onbSugAll(), s = all[cid] || (all[cid] = { titles: [] });
    s.handled = true; s.titles = s.titles || [];
    var t = String(title || '').trim().toLowerCase();
    if (t && s.titles.indexOf(t) === -1) s.titles.push(t);
    try { localStorage.setItem(ONB_SUG_KEY, JSON.stringify(all)); } catch (e) { /* storage off */ }
  }

  function onbAnswerText(v){ return Array.isArray(v) ? v.filter(Boolean).join(', ') : String(v == null ? '' : v).trim(); }
  function onbClip(s, n){ s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : s; }
  function onbIsNa(s){ return !s || /^(n\/?a|none|no|nope|-)\.?$/i.test(s.trim()); }

  // Goals straight from the answers, no AI.
  function onbRuleGoals(a){
    var out = [];
    function add(title, core, desc, ms){ out.push({ title: onbClip(title, 90), core_key: core, description: desc, milestones: ms || [] }); }
    var g = onbAnswerText(a.goal);
    if (!onbIsNa(g)) add(g, '', 'Their identity goal from onboarding.', []);
    var cw = onbNum(a.current_weight), gw = onbNum(a.goal_weight);
    if (gw != null) {
      var weeks = cw != null ? Math.ceil(Math.abs(cw - gw) / (cw > gw ? 2 : 1)) : null;
      add('Reach ' + gw + ' lbs', 'body', (cw != null ? 'From ' + cw + ' lbs' + (weeks ? ', about ' + weeks + ' weeks at a safe pace' : '') + '. ' : '') + 'From their onboarding weight goal.',
        ['Set calorie & macro targets', 'Weigh in daily on the body scale', 'Hit every gym day for 2 weeks']);
    }
    var cg = onbAnswerText(a.cardio_goal);
    if (!onbIsNa(cg)) add(cg, 'body', 'Their cardio goal' + (onbAnswerText(a.preferred_cardio) ? ' (prefers ' + onbAnswerText(a.preferred_cardio) + ')' : '') + '.', ['Do both cardio days every week', 'Log a baseline time or distance']);
    var sk = onbAnswerText(a.skill_to_master);
    if (!onbIsNa(sk)) add('Learn ' + sk.replace(/^(to\s+)?(learn|master)\s+/i, ''), 'mind', 'The skill they’ve always wanted to learn or master.', ['Pick a course or teacher', 'Practice 3 times a week']);
    var ag = onbAnswerText(a.art_goal);
    if (!onbIsNa(ag)) add(ag, 'art', 'Their long-term art goal.', ['Set a weekly creative block', 'Finish a first small piece']);
    var rel = onbAnswerText(a.religion);
    if (!onbIsNa(rel)) add(/relig|faith|church|god|pray/i.test(rel) ? 'Build a steady faith practice' : 'Build a daily mindfulness practice', 'soul', onbClip(rel, 200), ['Choose a time of day for it', 'Keep it up 5 days a week']);
    var pay = onbAnswerText(a.pay);
    if (!onbIsNa(pay)) add('Reach a ' + pay + ' salary', 'career', 'Their ideal yearly salary' + (onbAnswerText(a.employment) ? ', from ' + onbAnswerText(a.employment) : '') + '.', ['Update résumé and LinkedIn', 'List 10 target roles or companies']);
    var af = onbAnswerText(a.afraid_to_do);
    if (!onbIsNa(af)) add(af, 'life', 'The thing they’re afraid to do but always wanted to.', ['Break it into a first small step', 'Put a date on it']);
    return out.slice(0, 6);
  }

  function onbSuggest(){
    var cid = viewingClientId, row = onbRow();
    if (!cid || !row || !pfHasAnswers(row)) return;
    var a = row.answers || {};
    var existing = ((portalData && portalData.goals) || []).map(function(g){ return g.title; });
    var have = {};
    existing.concat(onbSugSeen(cid).titles).forEach(function(t){ have[String(t).trim().toLowerCase()] = true; });
    onbSug = {
      clientId: cid, status: 'ok', note: 'Quick suggestions from their answers. Add what fits; nothing is set until you do.',
      goals: onbRuleGoals(a).filter(function(g){ return g.title && !have[g.title.trim().toLowerCase()]; })
    };
    renderOnbCard();
  }

  function onbSugHtml(row){
    var h = '<div class="cp-onb-sug"><div class="cp-onb-sug-head"><h4>Suggested goals</h4>';
    if (!onbSug || onbSug.clientId !== viewingClientId) {
      return h + '<button type="button" class="cp-btn-sm" data-onb-sug="run">Suggest goals</button></div>'
        + '<p class="cp-onb-sug-note">Read their onboarding answers and suggest goals to set with them.</p></div>';
    }
    if (onbSug.status === 'loading') return h + '</div><p class="cp-onb-sug-note">Reading their onboarding form…</p></div>';
    h += '<button type="button" class="cp-onb-sug-again" data-onb-sug="run" title="Suggest again">↻ Again</button></div>';
    h += '<p class="cp-onb-sug-note">' + esc(onbSug.note) + '</p>';
    if (!onbSug.goals.length) return h + '<p class="cp-onb-sug-note">Nothing left to suggest.</p></div>';
    h += onbSug.goals.map(function(g, i){
      var core = g.core_key ? CORE_DEFS.filter(function(d){ return d.key === g.core_key; })[0] : null;
      return '<div class="cp-onb-sug-card"' + (core ? ' style="--core:' + core.color + '"' : '') + '>'
        + '<p class="cp-onb-sug-core">' + esc(core ? core.label : 'Any core') + '</p>'
        + '<p class="cp-onb-sug-title">' + esc(g.title) + '</p>'
        + (g.description ? '<p class="cp-onb-sug-desc">' + esc(g.description) + '</p>' : '')
        + (g.milestones && g.milestones.length ? '<ul class="cp-onb-sug-ms">' + g.milestones.map(function(m){ return '<li>' + esc(m) + '</li>'; }).join('') + '</ul>' : '')
        + '<div class="cp-onb-sug-btns"><button type="button" class="cp-btn-sm cp-btn-sm--primary" data-onb-sug="add" data-i="' + i + '">Add goal</button>'
        + '<button type="button" class="cp-btn-sm" data-onb-sug="edit" data-i="' + i + '">Edit first</button>'
        + '<button type="button" class="cp-onb-sug-x" data-onb-sug="dismiss" data-i="' + i + '">Dismiss</button></div></div>';
    }).join('');
    return h + '</div>';
  }

  $('cpOnbCard').addEventListener('click', async function(e){
    var b = e.target.closest('[data-onb-sug]'); if (!b || !isCoachSession) return;
    var act = b.getAttribute('data-onb-sug');
    if (act === 'run') { onbSug = null; onbSuggest(); return; }
    if (!onbSug || onbSug.clientId !== viewingClientId) return;
    var i = +b.getAttribute('data-i'), g = onbSug.goals[i]; if (!g) return;
    var ms = (g.milestones || []).map(function(m){ return { label: m, done: false }; });
    if (act === 'dismiss') { onbSugMark(viewingClientId, g.title); onbSug.goals.splice(i, 1); renderOnbCard(); return; }
    if (act === 'edit') {
      onbSugMark(viewingClientId, g.title);
      onbSug.goals.splice(i, 1);
      renderOnbCard();
      openGoalForm(null);
      $('cpGoalTitle').value = g.title;
      $('cpGoalDesc').value = g.description || '';
      $('cpGoalCoreGrid').querySelectorAll('input[type=radio]').forEach(function(r){ r.checked = r.value === (g.core_key || ''); });
      geSetNewTodos(g.milestones || []);
      return;
    }
    if (act === 'add') {
      var cid = viewingClientId;
      b.disabled = true;
      var res = await sb.from('client_goals').insert({ client_id: cid, created_by: 'coach', title: g.title, description: g.description || '',
        core_key: g.core_key || '', status: 'not_started', milestones: ms }).select().single();
      if (viewingClientId !== cid) return;
      if (res.error) { b.disabled = false; setNote('cpOnbCardNote', 'Couldn’t add the goal: ' + res.error.message, true); return; }
      portalData.goals = (portalData.goals || []).concat([mapGoal(res.data)]);
      onbSugMark(cid, g.title);
      onbSug.goals = onbSug.goals.filter(function(x){ return x !== g; });
      renderOnbCard();
      if (typeof renderGoalsTab === 'function') renderGoalsTab();
      setNote('cpOnbCardNote', 'Added “' + onbClip(g.title, 40) + '” to their Goals');
    }
  });

  // Remember which cards are collapsed. (toggle doesn't bubble: capture it.)
  $('cpOnbCard').addEventListener('toggle', function(e){
    var d = e.target;
    if (!d.hasAttribute) return;
    if (d.hasAttribute('data-ocl-card')) oclSetClosed('card', !d.open);
    else if (d.hasAttribute('data-ocl-sec')) oclSetClosed('sec:' + d.getAttribute('data-ocl-sec'), !d.open);
  }, true);

  // Ticking a task: the client's first tick saves their copy of the checklist.
  $('cpOnbCard').addEventListener('change', async function(e){
    var box = e.target.closest('[data-ocl-id]'); if (!box || !oclClient || !isCoachSession) return;
    var cid = oclClient.clientId, id = box.getAttribute('data-ocl-id');
    var prev = oclClient.items;
    var items = JSON.parse(JSON.stringify(oclItems()));
    var it = items.filter(function(x){ return x.id === id; })[0]; if (!it) return;
    if (box.checked) it.done = true; else delete it.done;
    oclClient.items = items;
    renderOnbCard();
    var r = await sb.from('client_onboarding_checklist').upsert({ client_id: cid, items: items, updated_at: new Date().toISOString() }, { onConflict: 'client_id' });
    if (!oclClient || oclClient.clientId !== cid) return;
    if (r.error) {
      oclClient.items = prev;
      renderOnbCard();
      setNote('cpOclNote', 'Couldn’t save: ' + (/client_onboarding_checklist/.test(r.error.message) ? 'run scripts/client_onboarding_checklist.sql in Supabase first' : r.error.message), true);
    }
  });

  $('cpOnbCard').addEventListener('click', async function(e){
    var b = e.target.closest('[data-onb-act]'); if (!b || !isCoachSession) return;
    var act = b.getAttribute('data-onb-act'), cid = viewingClientId, row = onbRow();
    if (act === 'editq') { openFormEditor('onboarding'); return; }
    if (act === 'editcl') { openOclEditor(); return; }
    var res;
    if (act === 'reset') {
      var msg = onbDone(row)
        ? 'Ask ' + (viewingClientName || 'this client') + ' to fill in the onboarding form? They’ll see it the next time they sign in, before anything else.' + (pfHasAnswers(row) ? ' The answers on file now will be cleared.' : '')
        : 'Clear the answers they’ve started? They’ll start the form from scratch.';
      if (!confirm(msg)) return;
      b.disabled = true;
      res = await sb.from('client_program_forms').delete().eq('id', row.id);
      if (viewingClientId !== cid) return;
      if (res.error) { b.disabled = false; setNote('cpOnbCardNote', 'Couldn’t update: ' + res.error.message, true); return; }
      portalData.programForms = portalData.programForms.filter(function(r){ return r.id !== row.id; });
    } else {
      var now = new Date().toISOString();
      var patch = act === 'skip' ? { status: 'reviewed', source: 'existing', submitted_at: now, updated_at: now }
        : { status: act === 'review' ? 'reviewed' : 'submitted', updated_at: now };
      b.disabled = true;
      res = row
        ? await sb.from('client_program_forms').update(patch).eq('id', row.id).select().single()
        : await sb.from('client_program_forms').insert(Object.assign({ client_id: cid, form_key: 'onboarding', program_start: null, answers: {} }, patch)).select().single();
      if (viewingClientId !== cid) return;
      if (res.error) {
        b.disabled = false;
        setNote('cpOnbCardNote', 'Couldn’t update: ' + (/source|form_key/.test(res.error.message) ? 'run scripts/client_onboarding_form.sql in Supabase first' : res.error.message), true);
        return;
      }
      pfStore(cid, res.data);
    }
    renderOnbCard();
    onbSyncCrm();
    var rc = findRosterClient(cid);
    if (rc) { rc.onboarding = onbRow(); }
  });

  // Client details pull from the onboarding form: any blank address, cores,
  // start weight or goal weight is filled from their answers (once per
  // client per visit). Fields that already have a value are left alone.
  var onbCrmSynced = {};
  function onbNum(v){ var m = String(v == null ? '' : v).replace(/,/g, '').match(/\d+(\.\d+)?/); return m ? +m[0] : null; }
  async function onbSyncCrm(){
    var cid = viewingClientId;
    if (!isCoachSession || clientMode || !cid || !crmLoaded || crmMissing || onbCrmSynced[cid]) return;
    var row = onbRow(); if (!row || !pfHasAnswers(row)) return;
    onbCrmSynced[cid] = true;
    var a = row.answers || {}, c = crmRow || {}, patch = onbProfilePatch(a, c);
    if (!crmCoreKeys(c.cores).length) {
      var keys = crmCoreKeys([].concat(a.cores || []).join(','));
      if (keys.length) patch.cores = crmCoresText(keys);
    }
    if (!Object.keys(patch).length) return;
    var r = await sb.from('client_crm').upsert(Object.assign({ client_id: cid, updated_at: new Date().toISOString() }, patch), { onConflict: 'client_id' }).select('*').maybeSingle();
    if (r.error || !r.data || viewingClientId !== cid) return;
    crmRow = r.data;
    crmByClient[cid] = r.data;
    renderCrmCard();
    crmSetStatus('ok', 'Filled in from their onboarding form');
  }

  // ─── Coach: onboarding checklist editor (Forms tab / Onboarding tab) ──────
  // Edits a draft of the template. Saving changes the checklist for every
  // client at once (see oclItems); their ticks are kept by task id.
  var oclDraft = [], oclDirty = false;
  function oclSetDirty(d){ oclDirty = d; setNote('cpOclEdNote', d ? 'Unsaved changes' : ''); }

  async function openOclEditor(){
    if (!isCoachSession) return;
    $('cpOclOverlay').hidden = false;
    document.body.style.overflow = 'hidden';
    $('cpOclEdList').innerHTML = '<p class="cp-caption">Loading…</p>';
    await loadOclTemplate().catch(function(){});
    oclDraft = JSON.parse(JSON.stringify(oclTemplate));
    oclSetDirty(false);
    renderOclEditor();
  }
  function closeOclEditor(){
    if (oclDirty && !confirm('Discard your unsaved changes to the onboarding checklist?')) return;
    $('cpOclOverlay').hidden = true;
    document.body.style.overflow = '';
  }

  function renderOclEditor(){
    var last = oclDraft.length - 1;
    $('cpOclEdList').innerHTML = oclDraft.map(function(it, i){
      var types = OCL_TYPES.map(function(t){ return '<option value="' + t.key + '"' + (t.key === it.type ? ' selected' : '') + '>' + t.label + '</option>'; }).join('');
      var extra = '';
      if (it.type === 'task') extra = '<input class="cp-crm-input" type="url" data-ocl-ed="url" placeholder="Link (optional)" value="' + esc(it.url || '') + '" aria-label="Link" />';
      if (it.type === 'section') extra = '<select class="cp-crm-input" data-ocl-ed="core" aria-label="Colour"><option value="">No colour</option>'
        + CORE_DEFS.map(function(c){ return '<option value="' + c.key + '"' + (c.key === it.core ? ' selected' : '') + '>' + c.label + ' colour</option>'; }).join('') + '</select>';
      var core = it.type === 'section' && oclCoreDef(it.core);
      return '<div class="cp-ocl-ed-row is-' + it.type + '" data-ocl-i="' + i + '"' + (core ? ' style="--core:' + core.color + '"' : '') + '>'
        + '<select class="cp-crm-input cp-ocl-ed-type" data-ocl-ed="type" aria-label="Type">' + types + '</select>'
        + '<div class="cp-ocl-ed-main"><input class="cp-crm-input" type="text" maxlength="200" data-ocl-ed="label" value="' + esc(it.label) + '" placeholder="' + (it.type === 'section' ? 'Card name' : it.type === 'heading' ? 'Heading' : 'Task') + '" aria-label="Text" />' + extra + '</div>'
        + '<div class="cp-ocl-ed-btns">'
        + '<button type="button" data-ocl-mv="-1"' + (i === 0 ? ' disabled' : '') + ' aria-label="Move up">↑</button>'
        + '<button type="button" data-ocl-mv="1"' + (i === last ? ' disabled' : '') + ' aria-label="Move down">↓</button>'
        + '<button type="button" data-ocl-add aria-label="Add a task below" title="Add a task below">+</button>'
        + '<button type="button" data-ocl-del aria-label="Delete" title="Delete">×</button></div></div>';
    }).join('') || '<p class="cp-caption">No tasks. Add one below.</p>';
  }

  $('cpOclOverlay').addEventListener('click', function(e){
    if (e.target.closest('[data-close-ocl]')) { closeOclEditor(); return; }
    var row = e.target.closest('[data-ocl-i]'), i = row ? +row.getAttribute('data-ocl-i') : -1, b, focusAt = -1;
    if ((b = e.target.closest('[data-ocl-mv]')) && row) {
      var j = i + (+b.getAttribute('data-ocl-mv'));
      if (j < 0 || j >= oclDraft.length) return;
      var t = oclDraft[i]; oclDraft[i] = oclDraft[j]; oclDraft[j] = t;
    } else if (e.target.closest('[data-ocl-add]') && row) {
      oclDraft.splice(i + 1, 0, { id: oclNewId(), type: 'task', label: '' });
      focusAt = i + 1;
    } else if (e.target.closest('[data-ocl-del]') && row) {
      oclDraft.splice(i, 1);
    } else if ((b = e.target.closest('[data-ocl-new]'))) {
      oclDraft.push({ id: oclNewId(), type: b.getAttribute('data-ocl-new'), label: '' });
      focusAt = oclDraft.length - 1;
    } else return;
    oclSetDirty(true);
    renderOclEditor();
    if (focusAt !== -1) {
      var inp = document.querySelector('#cpOclEdList [data-ocl-i="' + focusAt + '"] [data-ocl-ed="label"]');
      if (inp) inp.focus();
    }
  });
  $('cpOclOverlay').addEventListener('input', function(e){
    var f = e.target.getAttribute('data-ocl-ed'), row = e.target.closest('[data-ocl-i]'); if (!f || !row) return;
    var it = oclDraft[+row.getAttribute('data-ocl-i')]; if (!it) return;
    if (f === 'label') it.label = e.target.value;
    else if (f === 'url') it.url = e.target.value;
    else return;
    oclSetDirty(true);
  });
  $('cpOclOverlay').addEventListener('change', function(e){
    var f = e.target.getAttribute('data-ocl-ed'), row = e.target.closest('[data-ocl-i]'); if (!f || !row) return;
    var it = oclDraft[+row.getAttribute('data-ocl-i')]; if (!it) return;
    if (f === 'type') { it.type = e.target.value; if (it.type !== 'task') delete it.url; if (it.type !== 'section') delete it.core; }
    else if (f === 'core') { if (e.target.value) it.core = e.target.value; else delete it.core; }
    else return;
    oclSetDirty(true);
    renderOclEditor();
  });

  $('cpOclSave').addEventListener('click', async function(){
    var bad = oclDraft.filter(function(it){ return it.type === 'task' && it.url && String(it.url).trim() && !/^https?:\/\/\S+$/i.test(String(it.url).trim()); })[0];
    if (bad) { setNote('cpOclEdNote', 'The link on “' + (bad.label || 'a task') + '” needs to start with https://', true); return; }
    var items = oclNormalize(oclDraft);
    if (!items.some(function(it){ return it.type === 'task'; })) { setNote('cpOclEdNote', 'Keep at least one task.', true); return; }
    var btn = $('cpOclSave'); btn.disabled = true;
    setNote('cpOclEdNote', 'Saving…');
    var r = await sb.from('form_settings').upsert({ key: 'onboarding_checklist', fields: { items: items }, updated_at: new Date().toISOString() });
    btn.disabled = false;
    if (r.error) { setNote('cpOclEdNote', 'Could not save: ' + r.error.message, true); return; }
    oclTemplate = items;
    oclDraft = JSON.parse(JSON.stringify(items));
    oclSetDirty(false);
    renderOclEditor();
    setNote('cpOclEdNote', 'Saved. Every client’s checklist shows this now; their ticks stay.');
    renderOnbCard();
    if (coachSection === 'forms') renderFormsList(false);
  });
  $('cpOclReset').addEventListener('click', function(){
    if (!confirm('Reset the checklist to the default tasks? Nothing changes until you save.')) return;
    oclDraft = oclNormalize(ONB_CHECKLIST_DEFAULT);
    oclSetDirty(true);
    renderOclEditor();
  });

  // Text / number fields save when you leave the field; dates, status and
  // cores save straight away. Renewal / Testimonial / Case study go through
  // the document-level [data-crm-field] handler (which also writes Notion).
  $('cpCrmCard').addEventListener('change', async function(e){
    var cid = viewingClientId; if (!cid) return;
    var t = e.target, out;
    if (t.hasAttribute('data-call-link')) {
      var url = t.value.trim();
      if (url && !/^https:\/\/[^\s]+$/i.test(url)) { crmSetStatus('error', 'The call link needs to start with https://'); return; }
      if (callLinkRow && callLinkRow.meet_url === url) return;
      crmSetStatus('saving', 'Saving…');
      var cl = await sb.from('client_call_links').upsert({ client_id: cid, meet_url: url, updated_at: new Date().toISOString() }, { onConflict: 'client_id' });
      if (!cl.error && viewingClientId === cid) callLinkRow = { meet_url: url };
      out = cl.error ? { error: cl.error.message } : { ok: true };
    } else if (t.hasAttribute('data-crm-text')) {
      var field = t.getAttribute('data-crm-text'), v = t.value.trim();
      if (CRM_TEXT_FIELDS[field].type === 'number') v = v === '' || !isFinite(+v) ? null : +v;
      var cur = crmRow ? crmRow[field] : null;
      if (String(cur == null ? '' : cur) === String(v == null ? '' : v)) return;
      var patch = {}; patch[field] = v;
      crmSetStatus('saving', 'Saving…');
      out = await saveCrmLocal(cid, patch);
    } else if (t.hasAttribute('data-crm-status')) {
      crmSetStatus('saving', 'Saving…');
      out = await saveClientStatus(cid, t.value);
      if (out.ok && state.view === 'coach') renderRoster();
      // Un-pausing may have moved the program end date.
      if (out.ok && crmLoaded) renderCrmCard();
    } else if (t.hasAttribute('data-crm-date')) {
      if (!portalData) return;
      portalData[t.getAttribute('data-crm-date') === 'onboard_date' ? 'onboardDate' : 'offboardDate'] = t.value;
      var p = timelinePatch(portalData.onboardDate, portalData.offboardDate, portalData.statusRow);
      Object.assign(portalData, programTimeline(Object.assign({ route: portalData.route, week_now: portalData.weekNow, week_total: portalData.weekTotal }, p), portalData.statusRow));
      crmSetStatus('saving', 'Saving…');
      var r = await persistDashPatch(p);
      out = r && r.error ? { error: r.error.message } : { ok: true };
      if (viewingClientId === cid) { renderDashBehind(); renderCrmCard(); }
    } else return;
    if (viewingClientId !== cid) return;
    crmSetStatus(out.error ? 'error' : 'ok', out.error ? 'Couldn’t save: ' + out.error : 'Saved');
  });

  $('cpCrmCard').addEventListener('click', async function(e){
    var b = e.target.closest('[data-crm-core]'); if (!b || !viewingClientId) return;
    var cid = viewingClientId, k = b.getAttribute('data-crm-core');
    var keys = crmCoreKeys(crmRow && crmRow.cores);
    keys = keys.indexOf(k) === -1 ? keys.concat(k) : keys.filter(function(x){ return x !== k; });
    b.classList.toggle('is-on');
    b.setAttribute('aria-pressed', b.classList.contains('is-on') ? 'true' : 'false');
    crmSetStatus('saving', 'Saving…');
    var out = await saveCrmLocal(cid, { cores: crmCoresText(keys) });
    if (viewingClientId !== cid) return;
    if (out.error) { renderCrmCard(); crmSetStatus('error', 'Couldn’t save: ' + out.error); return; }
    crmSetStatus('ok', 'Saved');
  });

  // The Info tab shows only to the coach (not in client mode), once
  // the CRM lookup is done (an empty row is fine: everything's editable).
  // Switching to client mode while it's open drops back to Start Line.
  // The Onboarding & Offboarding tab follows the same rule, but doesn't wait
  // on the CRM row.
  // The Profile tab (key 'details', #profile) shows to everyone once their
  // profile has loaded: clients see and edit their own; the coach also gets
  // the coach-only card under it (outside client mode).
  function syncDetailsTab(){
    var here = state.view === 'client' && !!viewingClientId;
    var coachHere = isCoachSession && !clientMode && here;
    var profShown = profLoaded && (!profMissing || coachHere);
    $('cpTabDetails').hidden = !(here && (profShown || (coachHere && crmLoaded)));
    $('cpTabOnboarding').hidden = !coachHere;
    $('cpTabReminders').hidden = !canSeeReminders();
    if (state.portalTab === 'onboarding' && here && (clientMode || !isCoachSession)) setPortalTab('portal');
    if (state.portalTab === 'reminders' && here && !canSeeReminders()) setPortalTab('portal');
  }

  // Reminders (the coach's private /reminders page) is a tab in the coach's
  // own portal ("My portal") only, never on a client's portal.
  function canSeeReminders(){
    return ownPortal && !!coachUser && state.view === 'client' && viewingClientId === coachUser.id;
  }

  // ─── Coach: client mode ───────────────────────────────────────────────
  // Lets the coach see a client's portal exactly as that client does: no
  // coach controls, the client's own prompts and forms. Anything done in
  // client mode is saved to that client's portal (the coach is still the
  // one signed in). The calendar keeps its coach view, since connecting
  // Google / Outlook here would link the coach's account, not the client's.
  function setClientModeFlag(on){
    clientMode = !!(on && isCoachSession);
    isCoachUser = isCoachSession && !clientMode;
    renderClientModeUi();
  }

  function renderClientModeUi(){
    var inClient = isCoachSession && state.view === 'client' && !!viewingClientId;
    var btn = $('cpClientModeBtn');
    btn.hidden = !inClient;
    $('cpNotionImportBtn').hidden = !inClient || clientMode;
    $('cpCrmCard').hidden = !inClient || clientMode || !crmLoaded;
    if (profLoaded) renderProfileCard(); // coach / client wording and time zone field
    syncDetailsTab();
    btn.textContent = clientMode ? 'Exit client mode' : '👁 Client mode';
    btn.classList.toggle('is-on', clientMode);
    btn.setAttribute('aria-pressed', clientMode ? 'true' : 'false');
    $('cpClientModeBanner').hidden = !(inClient && clientMode);
    $('cpClientModeName').textContent = viewingClientName || 'this client';
  }

  function toggleClientMode(){
    if (!isCoachSession || !viewingClientId) return;
    setClientModeFlag(!clientMode);
    writeClientParam(viewingClientId);
    // Drop anything half-open from the other mode before re-rendering.
    closeQuickEdit();
    qeFlush();
    if (hwOpenId) closeHwSheet();
    ciEditing = false; ciNew = false;
    ciDraft = null;
    renderClientPortal();
    renderViewToggle();
    renderVisionBand();
    setNicknameTarget(viewingClientId);
  }

  $('cpClientModeBtn').addEventListener('click', toggleClientMode);
  $('cpClientModeExit').addEventListener('click', toggleClientMode);

  // ─── First-time name capture ───────────────────────────────────────────
  $('cpNameSubmit').addEventListener('click', async function(){
    var first = $('cpFirstNameInput').value.trim();
    var last  = $('cpLastNameInput').value.trim();
    if (!first || !last) { showErr('cpNameError','Enter your first and last name.'); return; }

    setLoading($('cpNameSubmit'), true, 'Saving…');
    hideErr('cpNameError');

    var fullName = first + ' ' + last;
    var { error } = await sb
      .from('profiles')
      .upsert({ id: pendingUser.id, email: pendingUser.email, full_name: fullName }, { onConflict: 'id' });

    setLoading($('cpNameSubmit'), false, 'Continue');

    // Surface the real reason (usually a missing RLS policy on `profiles`,
    // see scripts/client_portal_profile.sql) instead of a generic message —
    // and don't depend on a SELECT-returning upsert, since a SELECT policy
    // gap alone shouldn't block a successful save.
    if (error) { showErr('cpNameError','Could not save your name: ' + error.message); return; }

    var user = pendingUser;
    pendingUser = null;
    renderDash(user, { full_name: fullName });
  });

  // ─── Preferred name / nickname (shown instead of first name) ──────────
  // The client sets their own; the coach can set it for any client from
  // that client's portal (needs scripts/coach_edit_client_profiles.sql).
  async function setNicknameTarget(clientId){
    $('cpNicknameForm').hidden = true;
    var prof = null;
    if (!isCoachSession) {
      prof = ownProfile;
    } else {
      var c = findRosterClient(clientId);
      prof = c && c.profile;
      if (!prof) {
        var res = await sb.from('profiles').select('*').eq('id', clientId).maybeSingle();
        prof = res.data || null;
      }
    }
    if (viewingClientId !== clientId) return; // superseded by a newer view
    nicknameProfile = prof;
    var forClient = isCoachSession && !clientMode;
    $('cpNicknameEdit').title = forClient ? 'Change what ' + (viewingClientName || 'this client') + ' is called' : 'Go by a different name?';
    $('cpNicknameInput').placeholder = forClient ? 'What should we call ' + (viewingClientName || 'them') + '?' : 'What should we call you?';
    $('cpNicknameEdit').hidden = !nicknameProfile;
  }

  // Welcome-line name: clients see their nickname or first name; the coach
  // sees the nickname or full name, matching the roster.
  function welcomeNameFor(prof){
    if (prof.preferred_name) return prof.preferred_name;
    if (isCoachSession) return prof.full_name || prof.email || '';
    return firstNameOf(prof, currentUser);
  }

  $('cpNicknameEdit').addEventListener('click', function(){
    $('cpNicknameInput').value = (nicknameProfile && nicknameProfile.preferred_name) || '';
    $('cpNicknameForm').hidden = false;
    $('cpNicknameInput').focus();
  });

  $('cpNicknameCancel').addEventListener('click', function(){
    $('cpNicknameForm').hidden = true;
  });

  $('cpNicknameInput').addEventListener('keydown', function(e){
    if (e.key === 'Enter') $('cpNicknameSave').click();
    if (e.key === 'Escape') $('cpNicknameForm').hidden = true;
  });

  $('cpNicknameSave').addEventListener('click', async function(){
    var prof = nicknameProfile;
    if (!currentUser || !prof) return;
    var nickname = $('cpNicknameInput').value.trim();
    setLoading($('cpNicknameSave'), true, 'Saving…');
    // .select() so an update RLS silently blocks (0 rows) shows up as a failure.
    var { data, error } = await sb.from('profiles').update({ preferred_name: nickname }).eq('id', prof.id).select('id');
    setLoading($('cpNicknameSave'), false, 'Save');
    if (!error && (!data || !data.length)) {
      error = { message: isCoachSession
        ? 'you don’t have permission to edit client profiles yet. Run scripts/coach_edit_client_profiles.sql in Supabase.'
        : 'no profile row was updated.' };
    }
    if (error) { window.alert('Could not save the name: ' + error.message); return; }
    prof.preferred_name = nickname;
    $('cpNicknameForm').hidden = true;
    if (viewingClientId === prof.id) {
      var name = welcomeNameFor(prof);
      $('cpWelcome').textContent = 'Welcome to Your Race, ' + firstWord(name) + '.';
      if (isCoachSession) {
        var c = findRosterClient(prof.id);
        if (c) c.name = prof.preferred_name || prof.full_name || prof.email;
        viewingClientName = String(name).split(' ')[0];
        renderClientModeUi();
      }
    }
  });

  // ─── Set / reset password (invite + forgot-password flows) ────────────
  $('cpSetPasswordSubmit').addEventListener('click', async function(){
    var pw1 = $('cpNewPasswordInput').value;
    var pw2 = $('cpConfirmPasswordInput').value;
    if (!pw1 || pw1.length < 8) { showErr('cpSetPasswordError','Password must be at least 8 characters.'); return; }
    if (pw1 !== pw2) { showErr('cpSetPasswordError','Passwords do not match.'); return; }

    setLoading($('cpSetPasswordSubmit'), true, 'Saving…');
    hideErr('cpSetPasswordError');

    var { data, error } = await sb.auth.updateUser({ password: pw1 });

    setLoading($('cpSetPasswordSubmit'), false, 'Set password');

    if (error) { showErr('cpSetPasswordError','Could not set password. Try again.'); return; }

    var user = (data && data.user) || pendingUser;

    await sb.from('profiles').upsert({ id: user.id, email: user.email, has_password: true }, { onConflict: 'id' });

    if (!pendingProfile) {
      var res = await loadOwnProfile(user.id);
      if (res.error) { needsPassword = false; showLoadError(user); return; }
      pendingProfile = res.data;
    } else {
      pendingProfile.has_password = true;
    }

    var profile = pendingProfile;
    pendingProfile = null;
    continueAfterAuthSteps(user, profile);
  });

  // ─── Forgot password ────────────────────────────────────────────────────
  $('cpForgotPassword').addEventListener('click', async function(e){
    e.preventDefault();
    var email = $('cpEmailInput').value.trim();
    if (!email) { showErr('cpEmailError','Enter your email above first, then tap "Forgot password?" again.'); return; }

    var { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: window.location.origin + window.location.pathname });
    if (error) { showErr('cpEmailError', authErrorText(error, 'We couldn’t send the reset email. Try again in a moment.')); return; }
    $('cpForgotEmail').textContent = email;
    showStep('cpStepForgotSent');
  });

  $('cpBackFromForgot').addEventListener('click', function(){ showStep('cpStepEmail'); });

  // ─── Sign out (the button lives in the global nav, top-right) ─────────
  window.ccSignOut = async function(){
    calForgetGoogleToken();
    await sb.auth.signOut();
    location.reload();
  };

  // ─── Biometric unlock step ─────────────────────────────────────────────
  $('cpBiometricUnlock').addEventListener('click', async function(){
    var label = 'Unlock with ' + BIOMETRIC_NAME;
    setLoading($('cpBiometricUnlock'), true, 'Verifying…');
    hideErr('cpBiometricError');
    try {
      var user = await passkeySignIn();
      setLoading($('cpBiometricUnlock'), false, label);
      pendingUser = null;
      // Re-locked while the dashboard was already open: just reveal it again.
      if (currentUser && currentUser.id === user.id) { $('cpAuth').hidden = true; $('cpDash').hidden = false; }
      else showDash(user);
    } catch (e) {
      setLoading($('cpBiometricUnlock'), false, label);
      showErr('cpBiometricError','Could not verify. Try again or use email.');
    }
  });

  // A tab left open past the 24-hour window locks the next time it's looked at.
  document.addEventListener('visibilitychange', function(){
    if (document.visibilityState !== 'visible' || !currentUser || $('cpDash').hidden) return;
    if (biometricLockDue(currentUser.email)) showBiometricLock(currentUser);
  });

  $('cpBiometricUseEmail').addEventListener('click', async function(){
    calForgetGoogleToken();
    await sb.auth.signOut();
    location.reload();
  });

  // ─── Biometric opt-in banner (shown once after sign-in on this device) ─
  $('cpBiometricEnable').addEventListener('click', async function(){
    $('cpBiometricBanner').hidden = true;
    if (!currentUser) return;
    // Remember the answer up front, so a cancelled or failed Face ID prompt
    // doesn't bring the banner back on every visit.
    rememberBiometricAnswer(currentUser.email);
    try {
      await registerBiometric(currentUser);
      $('cpBiometricBannerText').textContent = BIOMETRIC_NAME + ' is on. Next time, just tap “Sign in with ' + BIOMETRIC_NAME + '”.';
      $('cpBiometricBanner').querySelector('.cp-biometric-banner-actions').style.display = 'none';
      $('cpBiometricBanner').hidden = false;
      setTimeout(function(){ $('cpBiometricBanner').hidden = true; }, 5000);
    } catch (e) {
      // A cancelled prompt stays answered. Anything else (server down, not set
      // up yet) shouldn't count, so the offer comes back on the next sign-in.
      if (e && (e.name === 'NotAllowedError' || e.name === 'AbortError')) return;
      forgetBiometricAnswer(currentUser.email);
      $('cpBiometricBannerText').textContent = "Couldn't turn on " + BIOMETRIC_NAME + ' right now. We’ll offer it again next time you sign in.';
      $('cpBiometricBanner').querySelector('.cp-biometric-banner-actions').style.display = 'none';
      $('cpBiometricBanner').hidden = false;
      setTimeout(function(){ $('cpBiometricBanner').hidden = true; }, 6000);
    }
  });

  $('cpBiometricDecline').addEventListener('click', function(){
    $('cpBiometricBanner').hidden = true;
    if (currentUser && currentUser.email) rememberBiometricAnswer(currentUser.email);
  });

  // ─── Render: client portal (from portalData) ───────────────────────────
  function renderClientPortal(){
    if (!portalData) return;
    renderCoreList();
    renderTasks();
    renderNotesCard();
    renderSessionCard();
    renderReminder();
    renderCardioBox();
    renderOnboarding();
    renderNonNegotiables();
    renderArchive();
    renderGoalsTab();
    renderHabitsTab();
    renderHomeworkTab();
    renderCheckinsTab();
    renderEducationTab();
    renderUploadsTab();
  }

  // ─── Uploads tab ───────────────────────────────────────────────────────
  // A library of everything the client has handed in: files and written
  // answers on assignments and to-dos, links pasted into them, and files /
  // links sent on weekly check-ins. Each item says where it came from and
  // "Open" jumps to that assignment, to-do or check-in. Nothing new is
  // stored — it's read from client_assignments and pre-call submissions.
  var uploadsUi = { filter: 'all', files: [] };
  var UP_FILTERS = [
    { key: 'all', label: 'All' }, { key: 'img', label: 'Images' }, { key: 'pdf', label: 'PDFs' },
    { key: 'video', label: 'Videos' }, { key: 'file', label: 'Other files' }, { key: 'link', label: 'Links' }, { key: 'text', label: 'Written' }
  ];
  var URL_RE = /https?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?]/g;

  function uploadItems(){
    var items = [];
    (portalData.assignments || []).forEach(function(a){
      var src = { type: isTodo(a) ? 'todo' : 'assignment', id: a.id, label: (isTodo(a) ? 'To-do: ' : 'Assignment: ') + a.title };
      var when = a.submittedAt || a.createdAt;
      (a.files || []).forEach(function(f){
        items.push({ kind: filePreviewKind(f) || 'file', name: f.name || 'File', file: f, date: f.uploaded_at || when, src: src });
      });
      var note = String(a.clientNote || '');
      (note.match(URL_RE) || []).forEach(function(u){ items.push({ kind: 'link', name: u, url: u, date: when, src: src }); });
      var prose = note.replace(URL_RE, '').trim();
      if (prose) items.push({ kind: 'text', name: a.title, text: note, date: when, src: src });
    });
    (portalData.preCallSubmissions || []).forEach(function(s){
      var label = 'Check-in: ' + (s.submittedAt ? 'week of ' + shortDate(startOfWeek(new Date(s.submittedAt))) : 'undated');
      var src = { type: 'checkin', id: s.id, label: label };
      PRECALL_FIELDS.forEach(function(fd){
        if (fd.type !== 'files') return;
        (s[fd.key] || []).forEach(function(f){
          items.push({ kind: filePreviewKind(f) || 'file', name: f.name || 'File', file: f, date: f.uploaded_at || s.submittedAt, src: src, field: fd.label });
        });
      });
      (String(s.url_upload || '').match(URL_RE) || []).forEach(function(u){ items.push({ kind: 'link', name: u, url: u, date: s.submittedAt, src: src }); });
    });
    items.sort(function(a, b){ return String(b.date || '').localeCompare(String(a.date || '')); });
    return items;
  }

  var UP_ICON = { img: '🖼', pdf: '📄', video: '🎬', file: '📎', link: '🔗', text: '✍️' };
  var UP_KIND = { img: 'Image', pdf: 'PDF', video: 'Video', file: 'File', link: 'Link', text: 'Written' };

  // ─── Documents ─────────────────────────────────────────────────────────
  // Links kept on their own at the top of Uploads (a finished memoir, a
  // plan, a shared sheet) instead of buried in a note. Stored in
  // client_documents. Google Docs / Sheets / Slides / Drive files open in
  // the viewer on this page; "Open ↗" pops the real thing out beside it.
  var docsUi = { adding: false, editingId: null, busy: false };

  function docEmbed(url){
    var m = /^https:\/\/docs\.google\.com\/(document|spreadsheets|presentation|forms)\/d\/([\w-]+)/.exec(url);
    if (m) return { url: 'https://docs.google.com/' + m[1] + '/d/' + m[2] + (m[1] === 'forms' ? '/viewform?embedded=true' : '/preview'), kind: { document:'Google Doc', spreadsheets:'Google Sheet', presentation:'Google Slides', forms:'Google Form' }[m[1]] };
    m = /^https:\/\/drive\.google\.com\/(?:file\/d\/|open\?id=)([\w-]+)/.exec(url);
    if (m) return { url: 'https://drive.google.com/file/d/' + m[1] + '/preview', kind: 'Google Drive file' };
    var k = window.CCFileViewer && window.CCFileViewer.kindOf(url);
    if (k === 'pdf') return { url: url, kind: 'PDF' };
    return null;   // most other sites refuse to be shown inside a page
  }
  var DOC_ICON = { 'Google Doc':'📝', 'Google Sheet':'📊', 'Google Slides':'📽', 'Google Form':'🗒', 'Google Drive file':'📁', 'PDF':'📄' };

  function cleanDocUrl(v){
    v = String(v || '').trim();
    if (!v) return '';
    if (!/^https?:\/\//i.test(v)) v = 'https://' + v;
    try { var u = new URL(v); return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : ''; } catch (e) { return ''; }
  }
  function docHost(url){ try { return new URL(url).host.replace(/^www\./, ''); } catch (e) { return url; } }

  function renderDocs(){
    var box = $('cpDocs'); if (!box || !portalData) return;
    var docs = portalData.documents || [];
    var canEdit = isCoachUser || isOwnPortal();
    if (!docs.length && !canEdit) { box.hidden = true; return; }
    box.hidden = false;
    var editing = docsUi.editingId ? docs.filter(function(d){ return d.id === docsUi.editingId; })[0] : null;
    var h = '<div class="cp-docs-head"><p class="cp-goals-section-label">Documents</p>'
      + (canEdit && !docsUi.adding && !editing ? '<button type="button" class="cp-btn-sm" data-doc-add>+ Add document</button>' : '') + '</div>';
    if (docsUi.adding || editing) {
      h += '<form class="cp-docs-form" data-doc-form>'
        + '<input type="text" class="cp-goal-form-input" name="title" placeholder="Name, e.g. Memoir (final)" maxlength="140" aria-label="Document name" value="'+esc(editing ? editing.title : '')+'" />'
        + '<input type="url" class="cp-goal-form-input" name="url" placeholder="Paste the link (Google Doc, Drive, PDF…)" aria-label="Document link" value="'+esc(editing ? editing.url : '')+'" required />'
        + '<button type="submit" class="cp-btn-sm cp-btn-sm--primary"'+(docsUi.busy ? ' disabled' : '')+'>'+(docsUi.busy ? 'Saving…' : 'Save')+'</button>'
        + '<button type="button" class="cp-btn-sm" data-doc-cancel>Cancel</button></form>';
    }
    if (!docs.length) {
      h += '<p class="cp-docs-empty">'+(isCoachUser ? 'Keep links like a finished memoir or plan here instead of in your notes.' : 'Keep links to your documents here.')+'</p>';
    } else {
      h += '<div class="cp-docs-list">' + docs.map(function(d){
        var em = docEmbed(d.url);
        var kind = em ? em.kind : docHost(d.url);
        return '<div class="cp-doc">'
          + '<span class="cp-doc-icon" aria-hidden="true">'+(em && DOC_ICON[em.kind] || '🔗')+'</span>'
          + '<button type="button" class="cp-doc-main" data-doc-view="'+esc(d.id)+'" title="'+(em ? 'View here' : 'Open in a new window')+'">'
            + '<span class="cp-doc-title">'+esc(d.title || docHost(d.url))+'</span><span class="cp-doc-host">'+esc(kind)+'</span></button>'
          + '<a class="cp-doc-act" href="'+esc(d.url)+'" target="_blank" rel="noopener" data-doc-pop="'+esc(d.id)+'" title="Open beside this window" aria-label="Open '+esc(d.title || 'document')+' beside this window">↗</a>'
          + (canEdit ? '<button type="button" class="cp-doc-act" data-doc-edit="'+esc(d.id)+'" title="Edit" aria-label="Edit '+esc(d.title || 'document')+'">✎</button>'
            + '<button type="button" class="cp-doc-act" data-doc-del="'+esc(d.id)+'" title="Remove" aria-label="Remove '+esc(d.title || 'document')+'">×</button>' : '')
          + '</div>';
      }).join('') + '</div>';
    }
    box.innerHTML = h;
    var first = box.querySelector('[data-doc-form] input');
    if (first && !first.value) first.focus();
  }

  // The real document in its own window on the right half of the screen.
  function popOutDoc(url){
    var sw = screen.availWidth || 1440, sh = screen.availHeight || 900;
    var w = window.open(url, 'ccDocPop', 'popup=yes,left=' + ((screen.availLeft || 0) + Math.round(sw / 2)) + ',top=' + (screen.availTop || 0) + ',width=' + Math.round(sw / 2) + ',height=' + sh);
    if (w) { try { w.focus(); } catch (e) {} } else window.open(url, '_blank', 'noopener');
  }

  function docById(id){ return (portalData.documents || []).filter(function(d){ return d.id === id; })[0] || null; }

  $('cpDocs').addEventListener('click', async function(e){
    if (!portalData) return;
    if (e.target.closest('[data-doc-add]')) { docsUi.adding = true; docsUi.editingId = null; renderDocs(); return; }
    if (e.target.closest('[data-doc-cancel]')) { docsUi.adding = false; docsUi.editingId = null; renderDocs(); return; }
    var v = e.target.closest('[data-doc-view]');
    if (v) {
      var d = docById(v.getAttribute('data-doc-view')); if (!d) return;
      var em = docEmbed(d.url);
      if (em && window.CCFileViewer) window.CCFileViewer.show(d.title || docHost(d.url), 'web', em.url, { openUrl: d.url, openLabel: 'Open beside ↗', onOpen: function(){ popOutDoc(d.url); } });
      else popOutDoc(d.url);
      return;
    }
    var p = e.target.closest('[data-doc-pop]');
    if (p && !(e.metaKey || e.ctrlKey || e.shiftKey)) { e.preventDefault(); var pd = docById(p.getAttribute('data-doc-pop')); if (pd) popOutDoc(pd.url); return; }
    var ed = e.target.closest('[data-doc-edit]');
    if (ed) { docsUi.editingId = ed.getAttribute('data-doc-edit'); docsUi.adding = false; renderDocs(); return; }
    var del = e.target.closest('[data-doc-del]');
    if (del) {
      var dd = docById(del.getAttribute('data-doc-del')); if (!dd) return;
      if (!confirm('Remove “' + (dd.title || docHost(dd.url)) + '” from Documents? The document itself isn’t touched.')) return;
      var r = await sb.from('client_documents').delete().eq('id', dd.id);
      if (r.error) { alert('Could not remove it: ' + r.error.message); return; }
      portalData.documents = portalData.documents.filter(function(x){ return x.id !== dd.id; });
      renderDocs();
    }
  });

  $('cpDocs').addEventListener('submit', async function(e){
    var f = e.target.closest('[data-doc-form]'); if (!f) return;
    e.preventDefault();
    if (!portalData || !viewingClientId || docsUi.busy) return;
    var url = cleanDocUrl(f.elements.url.value);
    if (!url) { f.elements.url.focus(); return; }
    var title = f.elements.title.value.trim() || docHost(url);
    var clientId = viewingClientId;
    docsUi.busy = true; renderDocs();
    var r = docsUi.editingId
      ? await sb.from('client_documents').update({ title: title, url: url, updated_at: new Date().toISOString() }).eq('id', docsUi.editingId).select().single()
      : await sb.from('client_documents').insert({ client_id: clientId, title: title, url: url, created_by: isCoachUser ? 'coach' : 'client' }).select().single();
    docsUi.busy = false;
    if (r.error) { renderDocs(); alert('Could not save the document: ' + r.error.message); return; }
    if (viewingClientId !== clientId) return;
    var m = mapDocument(r.data);
    portalData.documents = docsUi.editingId
      ? portalData.documents.map(function(x){ return x.id === m.id ? m : x; })
      : [m].concat(portalData.documents || []);
    docsUi.adding = false; docsUi.editingId = null;
    renderDocs();
  });

  function renderUploadsTab(){
    if (!portalData || !$('cpUploadsView')) return;
    renderDocs();
    var all = uploadItems();
    var counts = {};
    all.forEach(function(it){ counts[it.kind] = (counts[it.kind] || 0) + 1; });
    counts.all = all.length;
    if (uploadsUi.filter !== 'all' && !counts[uploadsUi.filter]) uploadsUi.filter = 'all';
    $('cpUpFilters').innerHTML = UP_FILTERS.filter(function(f){ return f.key === 'all' || counts[f.key]; }).map(function(f){
      return '<button type="button" class="cp-up-filter" data-up-filter="' + f.key + '" aria-pressed="' + (uploadsUi.filter === f.key) + '">' + esc(f.label) + ' <small>' + (counts[f.key] || 0) + '</small></button>';
    }).join('');
    var own = isOwnPortal();
    $('cpUpSummary').textContent = all.length
      ? (own ? 'Everything you’ve turned in, in one place. ' : 'Everything ' + (viewingClientName || 'this client') + ' has turned in. ') + 'Open one to see the assignment, to-do or check-in it was for.'
      : '';
    var q = $('cpUpSearch').value.trim().toLowerCase();
    var shown = all.filter(function(it){
      if (uploadsUi.filter !== 'all' && it.kind !== uploadsUi.filter) return false;
      return !q || (it.name + ' ' + it.src.label + ' ' + (it.text || '')).toLowerCase().indexOf(q) >= 0;
    });
    uploadsUi.files = [];
    if (!all.length) {
      $('cpUpList').innerHTML = '<div class="cp-goal-empty">' + (own ? 'Nothing uploaded yet. Files, links and answers you turn in on to-dos, assignments and check-ins show up here.' : 'Nothing uploaded yet. Files, links and answers turned in on to-dos, assignments and check-ins show up here.') + '</div>';
      return;
    }
    if (!shown.length) { $('cpUpList').innerHTML = '<div class="cp-goal-empty">Nothing matches.</div>'; return; }
    var h = '', month = null;
    shown.forEach(function(it, i){
      var d = it.date ? new Date(it.date) : null;
      var m = d ? d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) : 'Undated';
      if (m !== month) { h += (month !== null ? '</div>' : '') + '<p class="cp-up-month">' + esc(m) + '</p><div class="cp-up-grid">'; month = m; }
      var thumb;
      if (it.file) {
        var idx = uploadsUi.files.push(it.file) - 1;
        thumb = '<button type="button" class="cp-up-thumb cp-file-open" data-file-ctx="up" data-file-idx="' + idx + '" aria-label="View ' + esc(it.name) + '">'
          + (it.kind === 'img' ? '<span data-up-img="' + idx + '">' + UP_ICON.img + '</span>' : UP_ICON[it.kind]) + '</button>';
      } else if (it.kind === 'link') {
        thumb = '<a class="cp-up-thumb" href="' + esc(it.url) + '" target="_blank" rel="noopener" aria-label="Open link">' + UP_ICON.link + '</a>';
      } else {
        thumb = '<button type="button" class="cp-up-thumb cp-up-thumb--text" data-up-open="' + i + '">' + esc(it.text.slice(0, 400)) + '</button>';
      }
      var name = it.kind === 'link'
        ? '<a href="' + esc(it.url) + '" target="_blank" rel="noopener">' + esc(it.url.replace(/^https?:\/\/(www\.)?/, '')) + '</a>'
        : esc(it.kind === 'text' ? 'Written answer' : it.name);
      h += '<div class="cp-up-card">' + thumb + '<div class="cp-up-body">'
        + '<p class="cp-up-name" title="' + esc(it.name) + '">' + name + '</p>'
        + '<p class="cp-up-meta"><span class="cp-up-kind">' + UP_KIND[it.kind] + '</span>' + (d ? esc(shortDate(d)) : '') + (it.file && it.file.size ? ' · ' + fmtBytes(it.file.size) : '') + (it.field ? ' · ' + esc(it.field) : '') + '</p>'
        + '<button type="button" class="cp-up-from" data-up-open="' + i + '" title="Open the original"><span>↗ ' + esc(it.src.label) + '</span></button>'
        + '</div></div>';
    });
    $('cpUpList').innerHTML = h + '</div>';
    uploadsUi.shown = shown;
    // Image thumbnails: private files need a signed URL first.
    Array.prototype.forEach.call($('cpUpList').querySelectorAll('[data-up-img]'), function(slot){
      var f = uploadsUi.files[+slot.getAttribute('data-up-img')];
      storedFileUrl(f).then(function(url){ if (url && slot.isConnected) slot.outerHTML = '<img src="' + esc(url) + '" alt="" loading="lazy" />'; });
    });
  }

  // Jump to where an upload came from.
  function openUploadSource(src){
    if (src.type === 'assignment') { openHwSheet(src.id); return; }
    if (src.type === 'todo') {
      todoUi.turnInId = src.id; todoUi.turnInDraft = null;
      var t = findTodo(src.id);
      if (t && isGoalTodo(t)) setHwPref('goalTodos', true);
      if (t && t.status === 'complete') setHwPref(isGoalTodo(t) ? 'goalTodosDone' : 'todos', true);
      setPortalTab('homework');
      renderTodoList();
      var el = document.querySelector('[data-turnin-for="' + src.id + '"]');
      if (el) el.scrollIntoView({ block: 'center', behavior: hwReducedMotion() ? 'auto' : 'smooth' });
      return;
    }
    if (src.type === 'checkin') {
      setPortalTab('checkins');
      var sub = document.getElementById('cpCiSub-' + src.id);
      if (sub) {
        var det = sub.closest('details'); if (det) det.open = true;
        sub.scrollIntoView({ block: 'center', behavior: hwReducedMotion() ? 'auto' : 'smooth' });
        sub.classList.add('is-flash'); setTimeout(function(){ sub.classList.remove('is-flash'); }, 1600);
      }
    }
  }

  $('cpUpFilters').addEventListener('click', function(e){
    var b = e.target.closest('[data-up-filter]'); if (!b) return;
    uploadsUi.filter = b.getAttribute('data-up-filter');
    renderUploadsTab();
  });
  $('cpUpSearch').addEventListener('input', function(){ renderUploadsTab(); });
  $('cpUpList').addEventListener('click', function(e){
    var b = e.target.closest('[data-up-open]'); if (!b || !uploadsUi.shown) return;
    var it = uploadsUi.shown[+b.getAttribute('data-up-open')];
    if (it) openUploadSource(it.src);
  });

  var PORTAL_TABS = {
    portal:'cpClientView', homework:'cpHomeworkView', goals:'cpGoalsView', habits:'cpHabitsView',
    checkins:'cpCheckinsView', uploads:'cpUploadsView', education:'cpEducationView', calendar:'cpCalendarView',
    details:'cpDetailsView', onboarding:'cpOnboardingView', reminders:'cpRemindersView'
  };
  var COACH_TABS = { onboarding: true }; // coach only, never in client mode

  function tabFromHash(){
    var h = (window.location.hash || '').replace(/^#/, '');
    if (h === 'profile') h = 'details';
    return PORTAL_TABS.hasOwnProperty(h) ? h : null;
  }

  // Mirror the open tab in the URL so a refresh lands back on it.
  function writeTabHash(tab){
    var hash = tab && tab !== 'portal' ? '#' + (tab === 'details' ? 'profile' : tab) : '';
    if (window.location.hash === hash) return;
    writeUrl(window.location.pathname + window.location.search + hash);
  }

  function setPortalTab(tab){
    if (!PORTAL_TABS[tab]) tab = 'portal';
    if (COACH_TABS[tab] && !isCoachUser) tab = 'portal';
    if (tab === 'reminders' && !canSeeReminders()) tab = 'portal';
    if (tab === 'reminders' && !$('cpRemindersFrame').getAttribute('src')) $('cpRemindersFrame').setAttribute('src', '../reminders/?embed=1');
    state.portalTab = tab;
    writeTabHash(tab);
    $('cpPortalTabs').querySelectorAll('[data-portal-tab]').forEach(function(btn){
      var on = btn.getAttribute('data-portal-tab') === tab;
      btn.classList.toggle('is-active', on);
      if (on) $('cpPortalMenuLabel').textContent = btn.firstChild.textContent;
    });
    setPortalMenuOpen(false);
    Object.keys(PORTAL_TABS).forEach(function(k){ $(PORTAL_TABS[k]).hidden = k !== tab; });
    if (tab === 'goals') renderGoalsTab(); // the timeline measures its width once visible
    if (tab === 'uploads') renderUploadsTab();
    if (tab === 'homework') loadRunsDue(true); // pick up runs logged on the Body page
    renderVisionBand(); // the vision board stays up on every tab
  }

  function hideAllPortalTabs(){
    if (tabFromHash()) writeTabHash(null);
    Object.keys(PORTAL_TABS).forEach(function(k){ $(PORTAL_TABS[k]).hidden = true; });
    $('cpVisionBand').hidden = true;
  }

  // Phones: the tabs fold into a hamburger menu (CSS shows it under 640px).
  function setPortalMenuOpen(open){
    $('cpPortalTabs').classList.toggle('is-menu-open', open);
    $('cpPortalMenuBtn').setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  $('cpPortalMenuBtn').addEventListener('click', function(){
    setPortalMenuOpen(!$('cpPortalTabs').classList.contains('is-menu-open'));
  });
  document.addEventListener('keydown', function(e){ if (e.key === 'Escape') setPortalMenuOpen(false); });

  // Touch screens: the cover photo's Reposition/Change/Remove buttons show only
  // after the photo is tapped, and hide again on a tap anywhere else. The tap
  // also opens the board full screen (openVisionFull), so taps inside that
  // viewer don't count: the buttons are there once it's closed.
  document.addEventListener('click', function(e){
    if (!e.target.closest('#cpPortalTabs')) setPortalMenuOpen(false);
    var band = $('cpVisionBand');
    if (e.target.closest('#cpVisionControls, .cc-viewer')) return;
    var onPhoto = !!e.target.closest('#cpVisionFrame') && band.classList.contains('has-image') && !band.classList.contains('is-repositioning');
    band.classList.toggle('show-controls', onPhoto);
  });

  $('cpPortalTabs').addEventListener('click', function(e){
    var btn = e.target.closest('[data-portal-tab]'); if (!btn) return;
    setPortalTab(btn.getAttribute('data-portal-tab'));
  });

  // Summary cards on the Portal tab jump straight to their tab.
  document.addEventListener('click', function(e){
    var t = e.target.closest('[data-goto-tab]'); if (!t) return;
    setPortalTab(t.getAttribute('data-goto-tab'));
    window.scrollTo({ top: $('cpPortalTabs').getBoundingClientRect().top + window.scrollY - 90, behavior:'smooth' });
  });

  // Whether the signed-in user is looking at their own portal (vs the
  // coach browsing a client's).
  function isOwnPortal(){
    if (clientMode && viewingClientId) return true;
    return !!(currentUser && viewingClientId && currentUser.id === viewingClientId);
  }

  function setBadge(id, n){
    var el = $(id);
    el.hidden = !n;
    el.textContent = n ? String(n) : '';
  }

  // ─── Goals tab ─────────────────────────────────────────────────────────
  // An overview card (Six Cores rail, or a twelve-month deadline timeline),
  // status filter chips, then one section per core. Each goal row expands
  // to its milestones, the coach's note and quick status/edit controls.
  var GOAL_STATUS_COLORS = { not_started:'#5b6b7b', in_progress:'#1a6fa8', on_hold:'#a07820', achieved:'#3d8c39' };
  var goalsUi = { view:'cores', status:'all', quest:'all', core:null, open:null, collapsed:glLoadCollapsed() };

  // Quest filter chips: every goal, or only The Quest / Main / Side.
  var GOAL_QUEST_FILTERS = [
    { key:'all', label:'All quests' },
    { key:'the_quest', label:'The Quest' },
    { key:'main', label:'Main Quest' },
    { key:'side', label:'Side Quest' }
  ];

  // Which core sections are folded shut, remembered on this device.
  function glLoadCollapsed(){
    try { return JSON.parse(localStorage.getItem('cpGoalsCollapsed') || '{}') || {}; } catch (e) { return {}; }
  }
  function glSaveCollapsed(){
    try { localStorage.setItem('cpGoalsCollapsed', JSON.stringify(goalsUi.collapsed)); } catch (e) {}
  }
  // Jumping to a goal (timeline, a to-do's 🎯) opens its core if folded.
  function glUnfoldFor(g){
    if (!g) return;
    var sk = g.quest === 'the_quest' ? '__quest' : (CORE_DEFS.some(function(d){ return d.key === g.coreKey; }) ? g.coreKey : '__none');
    if (goalsUi.collapsed[sk]) { delete goalsUi.collapsed[sk]; glSaveCollapsed(); }
  }

  // Smooth open/close: animates the real height (not a max-height guess),
  // with a soft ease that opens like an exhale and settles like a breath in.
  var GL_EASE_OPEN = 'cubic-bezier(.22,1,.36,1)';
  var GL_EASE_SHUT = 'cubic-bezier(.65,0,.35,1)';
  function glAnimateHeight(el, open, done){
    if (!el) { if (done) done(); return; }
    if (hwReducedMotion() || !el.animate) { if (done) done(); return; }
    if (el._glAnim) el._glAnim.cancel();
    var cs = getComputedStyle(el);
    var pt = cs.paddingTop, pb = cs.paddingBottom;
    var h = el.getBoundingClientRect().height || el.scrollHeight;
    el.style.overflow = 'hidden';
    var shown = { height:h + 'px', paddingTop:pt, paddingBottom:pb, opacity:1, transform:'none', boxSizing:'border-box' };
    var gone = { height:'0px', paddingTop:'0px', paddingBottom:'0px', opacity:0, transform: open ? 'translateY(-6px)' : 'translateY(-4px)', boxSizing:'border-box' };
    var frames = open ? [gone, shown] : [shown, gone];
    var dur = open ? Math.min(620, 380 + h * 0.25) : Math.min(480, 300 + h * 0.18);
    var a = el.animate(frames, { duration:dur, easing: open ? GL_EASE_OPEN : GL_EASE_SHUT, fill: open ? 'none' : 'forwards' });
    el._glAnim = a;
    a.onfinish = function(){
      el._glAnim = null; el.style.overflow = '';
      if (done) done();
      // A shut animation holds its last frame (height 0). Let go of it once
      // the element is hidden, or the next open would snap shut when it ends.
      a.cancel();
    };
  }

  function goalDateLabel(iso, withYear){
    if (!iso) return '';
    var d = new Date(iso + 'T00:00:00');
    return d.toLocaleDateString(undefined, withYear === false ? { month:'short', day:'numeric' } : { month:'short', day:'numeric', year:'numeric' });
  }

  function todayMidnight(){
    var t = new Date(); t.setHours(0, 0, 0, 0); return t;
  }

  function goalStatusLabel(key){
    var st = GOAL_STATUSES.filter(function(s){ return s.key === key; })[0];
    return st ? st.label : key;
  }

  // Due line under the date: weeks out, days out, or overdue.
  function goalDue(g){
    if (g.status === 'achieved') return { text:'Achieved', cls:'' };
    if (!g.targetDate) return { text:'No deadline', cls:'' };
    var days = Math.round((new Date(g.targetDate + 'T00:00:00') - todayMidnight()) / 864e5);
    if (days < 0) return { text: (-days) + (days === -1 ? ' day' : ' days') + ' overdue', cls:'is-late' };
    if (days === 0) return { text:'Due today', cls:'is-soon' };
    if (days <= 45) return { text: days + (days === 1 ? ' day' : ' days') + ' left', cls:'is-soon' };
    return { text: Math.round(days / 7) + ' weeks left', cls:'' };
  }

  function goalById(id){
    return (portalData && portalData.goals || []).filter(function(g){ return g.id === id; })[0];
  }

  function goalByDate(a, b){
    return (a.targetDate || '9999') < (b.targetDate || '9999') ? -1 : (a.targetDate || '9999') > (b.targetDate || '9999') ? 1 : 0;
  }

  // Goal completion: how many of these goals are achieved.
  function goalDoneStats(list){
    var d = list.filter(function(g){ return g.status === 'achieved'; }).length;
    return { total:list.length, done:d, pct: list.length ? Math.round(d / list.length * 100) : 0 };
  }

  function goalQuestKey(g){
    return g.quest === 'the_quest' || g.quest === 'main' || g.quest === 'side' ? g.quest : '';
  }

  // useStatus / useQuest: whether that filter applies (chip counts leave
  // their own filter out so each chip shows what clicking it would give).
  function goalMatches(g, useStatus, useQuest){
    if (useQuest === undefined) useQuest = useStatus;
    return (!goalsUi.core || g.coreKey === goalsUi.core)
      && (!useStatus || goalsUi.status === 'all' || g.status === goalsUi.status)
      && (!useQuest || goalsUi.quest === 'all' || goalQuestKey(g) === goalsUi.quest);
  }

  function renderGoalsTab(){
    if (!portalData) return;
    var goals = portalData.goals || [];
    var active = goals.filter(function(g){ return g.status !== 'achieved'; });
    var next = active.filter(function(g){ return g.targetDate; }).sort(goalByDate)[0];

    // Overview toggle + meta line
    $('cpGoalsViewToggle').querySelectorAll('[data-goal-view]').forEach(function(b){
      var on = b.getAttribute('data-goal-view') === goalsUi.view;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $('cpGoalsRail').hidden = goalsUi.view !== 'cores';
    $('cpGoalsTimelineWrap').hidden = goalsUi.view !== 'deadlines';
    $('cpGoalsMeta').textContent = goalsUi.view === 'cores'
      ? active.length + ' active · ' + (goals.length - active.length) + ' achieved' + (next ? ' · next deadline ' + goalDateLabel(next.targetDate, false) : '')
      : timelineRange().label;

    // Six Cores rail: "All cores" plus one cell per core
    $('cpGoalsRail').innerHTML = [{ key:null, label:'All cores', color:'#071f35' }].concat(CORE_DEFS).map(function(c){
      var list = goals.filter(function(g){ return !c.key || g.coreKey === c.key; });
      var p = goalDoneStats(list);
      var sub = !list.length ? 'No goals' : p.done + ' of ' + p.total + ' achieved';
      return '<button type="button" class="cp-gl-cell'+(goalsUi.core === c.key ? ' is-active' : '')+'" data-goal-core="'+(c.key || '')+'" aria-pressed="'+(goalsUi.core === c.key)+'">'
        + '<span class="cp-gl-cell-name"><i style="background:'+c.color+'"></i>'+esc(c.label)+'</span>'
        + '<span class="cp-gl-cell-num"><b>'+list.length+'</b><span>'+sub+'</span></span>'
        + '<span class="cp-gl-bar"><i style="background:'+c.color+';width:'+p.pct+'%"></i></span>'
      + '</button>';
    }).join('');

    if (goalsUi.view === 'deadlines') renderGoalsTimeline(goals);

    // Status chips, then quest chips. Each row's counts respect the core
    // filter and the other row's choice.
    var forStatus = goals.filter(function(g){ return goalMatches(g, false, true); });
    var forQuest = goals.filter(function(g){ return goalMatches(g, true, false); });
    var coreDef = goalsUi.core ? CORE_DEFS.filter(function(c){ return c.key === goalsUi.core; })[0] : null;
    $('cpGoalsChips').innerHTML = '<div class="cp-gl-chip-group" role="group" aria-label="Filter by status">'
      + [{ key:'all', label:'All' }].concat(GOAL_STATUSES).map(function(o){
        var n = forStatus.filter(function(g){ return o.key === 'all' || g.status === o.key; }).length;
        return '<button type="button" class="cp-gl-chip'+(goalsUi.status === o.key ? ' is-active' : '')+'" data-goal-filter="'+o.key+'" aria-pressed="'+(goalsUi.status === o.key)+'">'+esc(o.label)+'<span>'+n+'</span></button>';
      }).join('')
      + (coreDef
        ? '<button type="button" class="cp-gl-chip cp-gl-chip--core" data-goal-core="" title="Show every core"><i style="background:'+coreDef.color+'"></i>'+esc(coreDef.label)+' ✕</button>'
        : '')
      + '</div><div class="cp-gl-chip-group" role="group" aria-label="Filter by quest">'
      + GOAL_QUEST_FILTERS.map(function(o){
        var n = forQuest.filter(function(g){ return o.key === 'all' || goalQuestKey(g) === o.key; }).length;
        return '<button type="button" class="cp-gl-chip cp-gl-chip--quest'+(goalsUi.quest === o.key ? ' is-active' : '')+'" data-goal-quest="'+o.key+'" aria-pressed="'+(goalsUi.quest === o.key)+'">'+esc(o.label)+'<span>'+n+'</span></button>';
      }).join('')
      + '</div>';

    // The Quest (the client's overall goal) first, then one section per
    // core (plus "No core" for goals without one). Main quests lead each core.
    var questRank = { main:0, side:2 };
    var groups = [{ key:'__quest', label:'The Quest', color:'#071f35' }].concat(CORE_DEFS, [{ key:'', label:'No core', color:'rgba(7,31,53,.3)' }]).map(function(c){
      var list = goals.filter(function(g){
        if (!goalMatches(g, true)) return false;
        if (g.quest === 'the_quest') return c.key === '__quest';
        var key = CORE_DEFS.some(function(d){ return d.key === g.coreKey; }) ? g.coreKey : '';
        return key === c.key;
      }).sort(function(a, b){
        return ((a.status === 'achieved') - (b.status === 'achieved'))
          || ((questRank[a.quest] != null ? questRank[a.quest] : 1) - (questRank[b.quest] != null ? questRank[b.quest] : 1))
          || goalByDate(a, b);
      });
      return { def:c, goals:list };
    }).filter(function(s){ return s.goals.length; });

    if (!groups.length) {
      $('cpGoalsSections').innerHTML = '<div class="cp-goal-empty" style="margin:0;text-align:left;">'
        + (goals.length ? 'No goals match this filter.' : (isCoachUser ? 'No goals yet — add one to give ' + esc(viewingClientName || 'the client') + ' something to aim at.' : 'No goals yet — add one to get started.'))
        + '</div>';
      return;
    }
    // Each core folds shut from its header; folded ones show a one-line
    // summary so nothing is lost.
    $('cpGoalsSections').innerHTML = groups.map(function(s){
      var sk = s.def.key || '__none';
      var shut = !!goalsUi.collapsed[sk];
      var ach = s.goals.filter(function(g){ return g.status === 'achieved'; }).length;
      return '<div class="cp-gl-section'+(shut ? ' is-collapsed' : '')+'" data-goal-section="'+esc(sk)+'">'
        + '<button type="button" class="cp-gl-section-head" data-goal-section-toggle aria-expanded="'+!shut+'">'
          + '<i style="background:'+s.def.color+'"></i><b>'+esc(s.def.label)+'</b>'
          + '<span>'+s.goals.length+(s.goals.length === 1 ? ' goal' : ' goals')+(ach ? ' · ' + ach + ' achieved' : '')+'</span>'
          + '<svg class="cp-gl-section-chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>'
        + '</button>'
        + '<div class="cp-gl-section-body"'+(shut ? ' hidden' : '')+'>'
          + s.goals.map(function(g){ return goalRowHtml(g, s.def.color); }).join('')
        + '</div>'
      + '</div>';
    }).join('');
  }

  // A goal's steps: its linked to-dos, then any milestones saved on the goal
  // itself (from before to-dos could be linked, or added by the client).
  function goalTodos(g){
    return (portalData && portalData.assignments || []).filter(function(a){ return isTodo(a) && a.goalId === g.id; })
      .sort(function(a, b){
        var pa = a.goalPosition == null ? 1e9 : a.goalPosition, pb = b.goalPosition == null ? 1e9 : b.goalPosition;
        return (pa - pb) || (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || String(a.createdAt).localeCompare(String(b.createdAt));
      });
  }
  function goalSteps(g){
    return goalTodos(g).map(function(t){ return { done: t.status === 'complete' }; }).concat(g.milestones);
  }

  function goalRowHtml(g, color){
    var open = goalsUi.open === g.id;
    var steps = goalSteps(g);
    var done = steps.filter(function(m){ return m.done; }).length;
    var due = goalDue(g);
    var pill = GOAL_STATUS_COLORS[g.status] || '#5b6b7b';
    var segs = steps.length
      ? steps.map(function(m){ return '<i'+(m.done ? ' style="background:'+color+'"' : '')+'></i>'; }).join('')
      : '<i'+(g.status === 'achieved' ? ' style="background:'+color+'"' : '')+'></i>';
    var h = '<div class="cp-gl-goal'+(open ? ' is-open' : '')+(g.status === 'achieved' ? ' is-achieved' : '')+'" data-goal-id="'+esc(g.id)+'">'
      + '<button type="button" class="cp-gl-row" data-goal-toggle aria-expanded="'+open+'">'
        + '<span class="cp-gl-row-main" style="min-width:0;"><span class="cp-gl-row-title">'+esc(g.title)+'</span>'
          + (g.description ? '<span class="cp-gl-row-desc">'+esc(g.description)+'</span>' : '') + '</span>'
        + '<span class="cp-gl-row-meta">'
          + '<span class="cp-gl-quest-col">'+(g.quest === 'main' || g.quest === 'side' ? '<span class="cp-gl-quest cp-gl-quest--'+g.quest+'">'+GOAL_QUESTS[g.quest]+'</span>' : '')+'</span>'
          + '<span class="cp-gl-progress"><span class="cp-gl-segs">'+segs+'</span><span class="cp-gl-small">'
            + (steps.length ? done + ' of ' + steps.length + ' to-dos' : 'No to-dos') + '</span></span>'
          + '<span class="cp-gl-due"><b>'+(g.targetDate ? esc(goalDateLabel(g.targetDate)) : '—')+'</b><span class="'+due.cls+'">'+esc(due.text)+'</span></span>'
          + '<span>'+statusPill(goalStatusLabel(g.status), pill)+'</span>'
        + '</span>'
        + '<svg class="cp-gl-chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="rgba(7,31,53,.4)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>'
      + '</button>';
    if (open) h += goalDetailHtml(g);
    return h + '</div>';
  }

  function goalDetailHtml(g){
    var who = viewingClientName || 'the client';
    var check = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
    var canTick = isOwnPortal() || isCoachUser;
    var todos = goalTodos(g).map(function(t){
      var tdone = t.status === 'complete';
      return '<div class="cp-gl-ms'+(tdone ? ' is-done' : '')+'">'
        + '<button type="button" class="cp-gl-ms-box" data-goal-todo="'+esc(t.id)+'" role="checkbox" aria-checked="'+tdone+'" aria-label="'+esc(t.title)+'"'+(canTick ? '' : ' disabled')+'>'+(tdone ? check : '')+'</button>'
        + '<span class="cp-gl-ms-label">'+esc(t.title)+'</span>'
        + (t.subtasks && t.subtasks.length ? '<span class="cp-gl-ms-date" title="Subtasks done">'+t.subtasks.filter(function(s){ return s.done; }).length+'/'+t.subtasks.length+' subtasks</span>' : '')
        + ((t.clientNote || t.files.length) ? '<button type="button" class="cp-gl-ms-turned" data-goal-todo-open="'+esc(t.id)+'" title="See what was turned in">📎</button>' : '')
        + (t.dueDate ? '<span class="cp-gl-ms-date">'+esc(goalDateLabel(t.dueDate, false))+'</span>' : '')
        + '</div>';
    }).join('');
    var addTodo = (isCoachUser || isOwnPortal())
      ? '<form class="cp-gl-todo-add" data-goal-todo-add><input type="text" class="cp-goal-form-input" placeholder="Add a to-do for this goal…" maxlength="140" aria-label="New to-do for '+esc(g.title)+'" /><button type="submit" class="cp-btn-sm">Add</button></form>'
      : '';
    var ms = (g.milestones.length || todos)
      ? todos + g.milestones.map(function(m, j){
          return '<div class="cp-gl-ms'+(m.done ? ' is-done' : '')+'">'
            + '<button type="button" class="cp-gl-ms-box" data-goal-ms="'+j+'" role="checkbox" aria-checked="'+!!m.done+'" aria-label="'+esc(m.label)+'">'+(m.done ? '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>' : '')+'</button>'
            + '<span class="cp-gl-ms-label">'+esc(m.label)+'</span>'
            + (m.date ? '<span class="cp-gl-ms-date">'+esc(goalDateLabel(m.date, false))+'</span>' : '')
            + '</div>';
        }).join('')
      : '<p class="cp-gl-ms-empty">No to-dos yet' + (isCoachUser ? ' — add one below, or pick this goal on a to-do.' : '.') + '</p>';
    ms += addTodo;
    var by = g.createdBy === 'coach'
      ? (isCoachUser ? 'Set by you' : 'Set by your coach')
      : (isCoachUser ? 'Set by ' + who : 'Set by you');
    // Left: How you'll know (and the goal's controls). Right: its to-dos.
    return '<div class="cp-gl-detail">'
      + '<div class="cp-gl-side">'
        + '<div><p class="cp-gl-kicker">How you’ll know</p>'
          + '<p class="cp-gl-fulldesc'+(g.description ? '' : ' is-empty')+'">'+esc(g.description || 'Not written yet. Use Edit to add it.')+'</p></div>'
        + '<div class="cp-gl-actions">'
          + '<select class="cp-goal-status-select" data-goal-status aria-label="Status for '+esc(g.title)+'">'
            + GOAL_STATUSES.map(function(st){ return '<option value="'+st.key+'"'+(st.key === g.status ? ' selected' : '')+'>'+esc(st.label)+'</option>'; }).join('')
          + '</select>'
          + '<button type="button" class="cp-goal-edit-btn" data-goal-edit>Edit</button>'
          + '<button type="button" class="cp-goal-delete-btn" data-goal-del title="Delete goal" aria-label="Delete goal">✕</button>'
          + '<span class="cp-gl-by">'+esc(by)+'</span>'
        + '</div>'
      + '</div>'
      + '<div><p class="cp-gl-kicker">To-dos</p>' + ms + '</div>'
    + '</div>';
  }

  // Twelve months from the start of this month.
  function timelineRange(){
    var t = todayMidnight();
    var start = new Date(t.getFullYear(), t.getMonth(), 1);
    var end = new Date(t.getFullYear(), t.getMonth() + 12, 1);
    var months = [];
    for (var i = 0; i < 12; i++) {
      var m = new Date(t.getFullYear(), t.getMonth() + i, 1);
      months.push(m.toLocaleDateString(undefined, (i === 0 || m.getMonth() === 0) ? { month:'short', year:'numeric' } : { month:'short' }));
    }
    var last = new Date(end.getTime() - 864e5);
    return { start:start, end:end, months:months,
      label: start.toLocaleDateString(undefined, { month:'short', year:'numeric' }) + ' – ' + last.toLocaleDateString(undefined, { month:'short', year:'numeric' }) };
  }

  function renderGoalsTimeline(goals){
    var r = timelineRange(), s = r.start.getTime(), e = r.end.getTime();
    var pos = function(t){ return Math.max(0, Math.min(100, (t - s) / (e - s) * 100)); };
    var list = goals.filter(function(g){ return g.targetDate && goalMatches(g, true); }).sort(goalByDate);
    var inRange = [], overdue = 0, later = 0;
    list.forEach(function(g){
      var t = new Date(g.targetDate + 'T00:00:00').getTime();
      if (t < s) { if (g.status !== 'achieved') overdue++; }
      else if (t >= e) later++;
      else inRange.push({ g:g, t:t });
    });

    // Stack labels into lanes so they never overlap; labels near the right
    // edge flip to point left.
    var width = Math.max(960, $('cpGoalsTimeline').clientWidth || $('cpGoalsTimelineWrap').clientWidth - 44 || 960);
    var lanes = [];
    var markers = inRange.map(function(m){
      var left = pos(m.t), flip = left > 72, px = left / 100 * width;
      var span = flip ? [px - 198, px + 7] : [px - 7, px + 198];
      var lane = lanes.findIndex(function(occ){ return occ.every(function(o){ return span[1] + 6 <= o[0] || span[0] - 6 >= o[1]; }); });
      if (lane < 0) { lane = lanes.length; lanes.push([]); }
      lanes[lane].push(span);
      var color = coreColor(m.g.coreKey);
      return '<button type="button" class="cp-gl-marker'+(flip ? ' is-flip' : '')+(goalsUi.open === m.g.id ? ' is-active' : '')+'" data-goal-jump="'+esc(m.g.id)+'"'
        + ' style="left:'+left+'%;top:'+(30 + lane * 32)+'px;transform:'+(flip ? 'translateX(calc(-100% + 7px))' : 'translateX(-7px)')+';"'
        + ' title="'+esc(m.g.title + ' · ' + goalDateLabel(m.g.targetDate))+'">'
        + '<i style="background:'+color+'"></i><span>'+esc(m.g.title)+'</span></button>';
    });
    var height = Math.max(200, 30 + lanes.length * 32 + 34);
    var extra = [];
    if (overdue) extra.push(overdue + ' overdue');
    if (later) extra.push(later + ' later');
    var today = pos(todayMidnight().getTime());
    $('cpGoalsTimeline').style.height = height + 'px';
    $('cpGoalsTimeline').innerHTML = '<div class="cp-gl-months">'+r.months.map(function(m){ return '<div>'+esc(m)+'</div>'; }).join('')+'</div>'
      + '<div class="cp-gl-today" style="left:'+today+'%"></div><div class="cp-gl-today-tag" style="left:'+today+'%">Today</div>'
      + markers.join('')
      + (!markers.length ? '<div class="cp-gl-timeline-empty" style="position:absolute;left:10px;top:40px;">No deadlines in the next twelve months'+(goalsUi.core || goalsUi.status !== 'all' ? ' for this filter' : '')+'.</div>' : '')
      + (extra.length ? '<div class="cp-gl-timeline-note" style="top:auto;bottom:0;">'+esc(extra.join(' · '))+'</div>' : '');
  }

  // Persist a patch to one goal, optimistically; roll back on failure.
  async function patchGoal(goal, patch, rowPatch){
    var prev = {};
    Object.keys(patch).forEach(function(k){ prev[k] = goal[k]; goal[k] = patch[k]; });
    renderGoalsTab();
    var { error } = await sb.from('client_goals').update(rowPatch).eq('id', goal.id);
    if (error) {
      Object.keys(prev).forEach(function(k){ goal[k] = prev[k]; });
      renderGoalsTab();
      alert('Could not update goal: ' + error.message);
      return false;
    }
    return true;
  }

  $('cpGoalsViewToggle').addEventListener('click', function(e){
    var b = e.target.closest('[data-goal-view]'); if (!b) return;
    goalsUi.view = b.getAttribute('data-goal-view');
    renderGoalsTab();
  });

  $('cpGoalsView').addEventListener('click', async function(e){
    if (!portalData) return;
    var coreBtn = e.target.closest('[data-goal-core]');
    if (coreBtn) { goalsUi.core = coreBtn.getAttribute('data-goal-core') || null; renderGoalsTab(); return; }
    var filterBtn = e.target.closest('[data-goal-filter]');
    if (filterBtn) { goalsUi.status = filterBtn.getAttribute('data-goal-filter'); renderGoalsTab(); return; }
    var questBtn = e.target.closest('[data-goal-quest]');
    if (questBtn) { goalsUi.quest = questBtn.getAttribute('data-goal-quest'); renderGoalsTab(); return; }
    var secBtn = e.target.closest('[data-goal-section-toggle]');
    if (secBtn) {
      var sec = secBtn.closest('[data-goal-section]'), sk = sec.getAttribute('data-goal-section');
      var body = sec.querySelector('.cp-gl-section-body');
      var shut = !goalsUi.collapsed[sk];
      if (shut) goalsUi.collapsed[sk] = true; else delete goalsUi.collapsed[sk];
      glSaveCollapsed();
      sec.classList.toggle('is-collapsed', shut);
      secBtn.setAttribute('aria-expanded', String(!shut));
      if (shut) glAnimateHeight(body, false, function(){ if (goalsUi.collapsed[sk]) body.hidden = true; });
      else { body.hidden = false; glAnimateHeight(body, true); }
      return;
    }
    var jump = e.target.closest('[data-goal-jump]');
    if (jump) {
      goalsUi.open = jump.getAttribute('data-goal-jump');
      glUnfoldFor(goalById(goalsUi.open));
      renderGoalsTab();
      var row = $('cpGoalsSections').querySelector('.cp-gl-goal.is-open');
      if (row) row.scrollIntoView({ behavior:'smooth', block:'center' });
      return;
    }

    var wrap = e.target.closest('[data-goal-id]'); if (!wrap) return;
    var goal = goalById(wrap.getAttribute('data-goal-id')); if (!goal) return;

    if (e.target.closest('[data-goal-toggle]')) {
      // Open and close in place, together: the old one settles shut while
      // the new one opens, with no redraw of the list in between.
      var next = goalsUi.open === goal.id ? null : goal.id;
      var oldRow = $('cpGoalsSections').querySelector('.cp-gl-goal.is-open');
      if (oldRow) {
        var oldDetail = oldRow.querySelector('.cp-gl-detail');
        oldRow.classList.remove('is-open');
        oldRow.querySelector('[data-goal-toggle]').setAttribute('aria-expanded', 'false');
        if (oldDetail) glAnimateHeight(oldDetail, false, function(){ oldDetail.remove(); });
      }
      goalsUi.open = next;
      if (next) {
        // Reopened while still settling shut: drop the old copy first.
        wrap.querySelectorAll('.cp-gl-detail').forEach(function(d){ d.remove(); });
        wrap.classList.add('is-open');
        wrap.querySelector('[data-goal-toggle]').setAttribute('aria-expanded', 'true');
        var holder = document.createElement('div');
        holder.innerHTML = goalDetailHtml(goal);
        var detail = holder.firstElementChild;
        wrap.appendChild(detail);
        glAnimateHeight(detail, true);
      }
      return;
    }
    var gtd = e.target.closest('[data-goal-todo]');
    if (gtd && !gtd.disabled) {
      var td = findTodo(gtd.getAttribute('data-goal-todo')); if (!td) return;
      var was = td.status, wasSubs = td.subtasks;
      td.status = was === 'complete' ? 'assigned' : 'complete';
      // Ticking a to-do ticks its subtasks with it.
      var tdone = td.status === 'complete';
      td.subtasks = (td.subtasks || []).map(function(s){ return { label:s.label, done:tdone }; });
      if (tdone) goalAutoStart(goal);
      renderGoalsTab();
      var tr = await sb.from('client_assignments').update({ status: td.status, subtasks: td.subtasks }).eq('id', td.id).select().single();
      if (tr.error) { td.status = was; td.subtasks = wasSubs; renderGoalsTab(); alert('Could not update the to-do: ' + tr.error.message); return; }
      replaceAssignment(tr.data); renderGoalsTab(); renderHomeworkTab();
      return;
    }
    var gto = e.target.closest('[data-goal-todo-open]');
    if (gto) { openUploadSource({ type: 'todo', id: gto.getAttribute('data-goal-todo-open') }); return; }
    var msBtn = e.target.closest('[data-goal-ms]');
    if (msBtn) {
      var j = parseInt(msBtn.getAttribute('data-goal-ms'), 10);
      var ms = goal.milestones.map(function(m, k){ return k === j ? Object.assign({}, m, { done:!m.done }) : m; });
      patchGoal(goal, { milestones:ms }, { milestones:ms });
      if (ms[j] && ms[j].done) goalAutoStart(goal);
      return;
    }
    if (e.target.closest('[data-goal-edit]')) { openGoalForm(goal); return; }
    if (e.target.closest('[data-goal-del]')) deleteGoal(goal);
  });

  // Delete a goal (row ✕ or the editor's "Delete goal"). Its to-dos stay.
  async function deleteGoal(goal){
    if (!confirm('Delete the goal “' + goal.title + '”? Its to-dos stay on the To Do’s tab.\n\nThis can’t be undone.')) return false;
    var { error } = await sb.from('client_goals').delete().eq('id', goal.id);
    if (error) { alert('Could not delete goal: ' + error.message); return false; }
    portalData.goals = portalData.goals.filter(function(g){ return g.id !== goal.id; });
    portalData.assignments.forEach(function(a){ if (a.goalId === goal.id) a.goalId = null; });
    if (goalsUi.open === goal.id) goalsUi.open = null;
    renderGoalsTab(); renderHomeworkTab(); // its to-dos move back to the main list
    return true;
  }

  // "Add a to-do for this goal…" inside an open goal.
  $('cpGoalsView').addEventListener('submit', async function(e){
    var f = e.target.closest('[data-goal-todo-add]'); if (!f) return;
    e.preventDefault();
    if (!portalData || !(isCoachUser || isOwnPortal()) || !viewingClientId) return;
    var wrap = f.closest('[data-goal-id]');
    var goal = wrap && goalById(wrap.getAttribute('data-goal-id')); if (!goal) return;
    var inp = f.querySelector('input'), title = inp.value.trim();
    if (!title) { inp.focus(); return; }
    var clientId = viewingClientId, btn = f.querySelector('button');
    btn.disabled = true;
    var gt = goalTodos(goal);
    var pos = gt.reduce(function(mx, t){ return Math.max(mx, t.goalPosition == null ? -1 : t.goalPosition); }, gt.length - 1) + 1;
    var r = await sb.from('client_assignments').insert({ client_id: clientId, kind: 'todo', title: title, core_key: goal.coreKey || '', status: 'assigned', goal_id: goal.id, goal_position: pos, subtasks: [] }).select().single();
    btn.disabled = false;
    if (r.error) { alert('Could not add the to-do: ' + r.error.message); return; }
    if (viewingClientId !== clientId) return;
    portalData.assignments.unshift(mapAssignment(r.data));
    renderGoalsTab(); renderHomeworkTab();
    var again = document.querySelector('.cp-gl-goal[data-goal-id="'+goal.id+'"] [data-goal-todo-add] input');
    if (again) again.focus();
  });

  // "🎯 Goal" on a to-do: open that goal on the Goals tab.
  function openGoalFromTodo(id){
    if (!goalById(id)) return;
    goalsUi.open = id; goalsUi.status = 'all'; goalsUi.quest = 'all'; goalsUi.core = null;
    glUnfoldFor(goalById(id));
    setPortalTab('goals');
    renderGoalsTab();
    var row = document.querySelector('.cp-gl-goal[data-goal-id="'+id+'"]');
    if (row) row.scrollIntoView({ behavior: hwReducedMotion() ? 'auto' : 'smooth', block: 'center' });
  }

  $('cpGoalsView').addEventListener('change', async function(e){
    if (!portalData) return;
    var wrap = e.target.closest('[data-goal-id]'); if (!wrap) return;
    var goal = goalById(wrap.getAttribute('data-goal-id')); if (!goal) return;
    if (e.target.matches('[data-goal-status]')) {
      patchGoal(goal, { status:e.target.value }, { status:e.target.value });
      return;
    }
  });

  window.addEventListener('resize', function(){
    if (goalsUi.view === 'deadlines' && state.portalTab === 'goals' && portalData) renderGoalsTimeline(portalData.goals || []);
  });

  // Build core picker for goal form
  function buildGoalCoreGrid(){
    var h = '';
    CORE_DEFS.forEach(function(c){
      h += '<input type="radio" name="cpGoalCore" id="cpGoalCore_'+c.key+'" value="'+c.key+'" class="cp-goal-core-opt">';
      h += '<label for="cpGoalCore_'+c.key+'" style="--core:'+c.color+'"><span class="cp-dot"></span>'+c.label+'</label>';
    });
    $('cpGoalCoreGrid').innerHTML = h;
  }

  $('cpGoalStatus').innerHTML = GOAL_STATUSES.map(function(st){ return '<option value="'+st.key+'">'+esc(st.label)+'</option>'; }).join('');

  // ─── Goal editor (centered, two columns) ───────────────────────────────
  // Left: the project — title, "how you'll know", and its to-dos. Each to-do
  // can be dragged into order (client_assignments.goal_position) and broken
  // into subtasks (client_assignments.subtasks, [{label, done}]); see
  // scripts/goal_todo_order_subtasks.sql. Right: status, core, quest,
  // deadline and the coach's note.
  //
  // On a saved goal, to-do changes (tick, add, reorder, subtasks) save as
  // they happen; the fields on the right and the title save with "Save goal".
  // On a new goal, the to-dos wait and are created with it.
  // Ticking anything on a Not started goal moves it to In progress.
  var goalEditingId = null;
  var goalFormMs = [];    // older steps saved on the goal itself (client_goals.milestones)
  var goalFormNew = [];   // to-dos waiting to be created with a new goal
  var geOpen = {};        // which to-dos have their subtasks showing, by key

  var GE_CHECK = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
  var GE_CHEV = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';

  function geCanTick(){ return isOwnPortal() || isCoachUser; }
  function geSubsClean(list){
    return (Array.isArray(list) ? list : []).filter(function(s){ return s && s.label; }).map(function(s){ return { label: String(s.label), done: !!s.done }; });
  }

  // Every row in the list, in order: saved to-dos, waiting to-dos, older steps.
  function geItems(){
    var out = [];
    if (goalEditingId && portalData) goalTodos({ id: goalEditingId }).forEach(function(t){
      out.push({ key:'t:' + t.id, group:'t', label:t.title, done:t.status === 'complete', date:t.dueDate, subs:t.subtasks || [], removable:isCoachUser, turnedIn:!!(t.clientNote || (t.files && t.files.length)), todoId:t.id });
    });
    goalFormNew.forEach(function(m, i){ out.push({ key:'n:' + i, group:'n', label:m.label, done:!!m.done, date:m.date, subs:m.subtasks, removable:true }); });
    goalFormMs.forEach(function(m, i){ if (!m.subs) m.subs = []; out.push({ key:'m:' + i, group:'m', label:m.label, done:!!m.done, date:m.date, subs:m.subs, removable:true, tag:'Step' }); });
    return out;
  }

  // To-do and subtask names are edited in place: click the words and type.
  function geCanEdit(){ return isCoachUser || isOwnPortal(); }
  function geLabelHtml(label, attr, max){
    if (!geCanEdit()) return '<span class="cp-ge-label">'+esc(label)+'</span>';
    return '<input type="text" class="cp-ge-label cp-ge-label-in" '+attr+' value="'+esc(label)+'" maxlength="'+max+'" aria-label="Edit '+esc(label)+'" title="Click to edit" />';
  }
  // "Move to another goal" on a saved to-do.
  function geMoveHtml(it){
    if (!geCanEdit() || !portalData) return '';
    var others = (portalData.goals || []).filter(function(g){ return g.id !== goalEditingId; });
    if (!others.length) return '';
    return '<select class="cp-ge-move" data-ge-move aria-label="Move '+esc(it.label)+' to another goal" title="Move to another goal">'
      + '<option value="">Move…</option>'
      + others.map(function(g){ return '<option value="'+esc(g.id)+'">'+esc(g.title)+'</option>'; }).join('')
      + '</select>';
  }

  function geItemHtml(it){
    var open = !!geOpen[it.key], can = geCanTick();
    var subsDone = it.subs.filter(function(s){ return s.done; }).length;
    return '<div class="cp-ge-item'+(it.done ? ' is-done' : '')+'" data-ge-key="'+esc(it.key)+'">'
      + '<div class="cp-ge-row">'
        + '<button type="button" class="cp-ge-grip" data-ge-grip aria-label="Reorder '+esc(it.label)+' (arrow keys move it)" title="Drag to reorder">&#x2807;&#x2807;</button>'
        + '<button type="button" class="cp-ge-exp'+(open ? ' is-open' : '')+'" data-ge-exp aria-expanded="'+open+'" aria-label="Subtasks for '+esc(it.label)+'" title="Subtasks">'+GE_CHEV+'</button>'
        + '<button type="button" class="cp-ge-box" data-ge-tick role="checkbox" aria-checked="'+it.done+'" aria-label="'+esc(it.label)+'"'+(can ? '' : ' disabled')+'>'+(it.done ? GE_CHECK : '')+'</button>'
        + geLabelHtml(it.label, 'data-ge-label', 140)
        + (it.subs.length ? '<span class="cp-ge-meta" title="Subtasks done">'+subsDone+'/'+it.subs.length+'</span>' : '')
        + (it.turnedIn ? '<button type="button" class="cp-gl-ms-turned" data-goal-todo-open="'+esc(it.todoId)+'" title="See what was turned in">📎</button>' : '')
        + (it.date ? '<span class="cp-ge-meta">'+esc(goalDateLabel(it.date, false))+'</span>' : '')
        + (it.tag ? '<span class="cp-ge-tag">'+esc(it.tag)+'</span>' : '')
        + (it.group === 't' ? geMoveHtml(it) : '')
        + (it.removable ? '<button type="button" class="cp-ge-rm" data-ge-rm aria-label="Remove '+esc(it.label)+'" title="Remove">&#x2715;</button>' : '')
      + '</div>'
      + '<div class="cp-ge-subs"'+(open ? '' : ' hidden')+'>'
        + it.subs.map(function(s, j){
            return '<div class="cp-ge-sub'+(s.done ? ' is-done' : '')+'">'
              + '<button type="button" class="cp-ge-box" data-ge-subtick="'+j+'" role="checkbox" aria-checked="'+!!s.done+'" aria-label="'+esc(s.label)+'"'+(can ? '' : ' disabled')+'>'+(s.done ? GE_CHECK : '')+'</button>'
              + geLabelHtml(s.label, 'data-ge-sublabel="'+j+'"', 140)
              + '<button type="button" class="cp-ge-rm" data-ge-subrm="'+j+'" aria-label="Remove '+esc(s.label)+'" title="Remove">&#x2715;</button>'
            + '</div>';
          }).join('')
        + '<form class="cp-ge-sub-add" data-ge-subadd><input type="text" maxlength="140" placeholder="Add a subtask…" aria-label="New subtask for '+esc(it.label)+'" /></form>'
      + '</div>'
    + '</div>';
  }

  // Progress counts subtasks where a to-do has them, the to-do itself where not.
  function geProgress(items){
    var total = 0, done = 0;
    items.forEach(function(it){
      if (it.subs.length) { total += it.subs.length; done += it.subs.filter(function(s){ return s.done; }).length; }
      else { total++; if (it.done) done++; }
    });
    return { total:total, done:done, pct: total ? Math.round(done / total * 100) : 0 };
  }

  function renderGoalFormMs(){
    var items = geItems();
    $('cpGoalMsList').innerHTML = items.length
      ? items.map(geItemHtml).join('')
      : '<p class="cp-ge-empty">No to-dos yet. Break the goal into steps below.</p>';
    var p = geProgress(items);
    $('cpGoalProg').innerHTML = p.total
      ? '<span class="cp-ge-bar"><i style="width:'+p.pct+'%"></i></span>' + p.done + ' of ' + p.total + (p.total === 1 ? ' step' : ' steps')
      : '';
  }

  function geStatusPaint(){
    var sel = $('cpGoalStatus');
    sel.style.setProperty('--st', GOAL_STATUS_COLORS[sel.value] || '#7a8592');
  }
  function geCrumbPaint(){
    var coreEl = $('cpGoalCoreGrid').querySelector('input[type=radio]:checked');
    var qEl = $('cpGoalQuestGrid').querySelector('input[type=radio]:checked');
    var def = coreEl ? CORE_DEFS.filter(function(c){ return c.key === coreEl.value; })[0] : null;
    var q = qEl && GOAL_QUESTS[qEl.value];
    var crumb = $('cpGoalCrumb');
    crumb.querySelector('i').style.background = def ? def.color : 'rgba(7,31,53,.3)';
    crumb.querySelector('span').textContent = (def ? def.label : 'No core') + (q ? ' · ' + q : '');
  }
  $('cpGoalStatus').addEventListener('change', geStatusPaint);
  $('cpGoalCoreGrid').addEventListener('change', geCrumbPaint);
  $('cpGoalQuestGrid').addEventListener('change', geCrumbPaint);

  var geToastTimer = null;
  function geToast(msg){
    var t = $('cpGoalToast');
    t.textContent = msg; t.classList.add('is-on');
    clearTimeout(geToastTimer);
    geToastTimer = setTimeout(function(){ t.classList.remove('is-on'); }, 3200);
  }

  // A tick on a Not started goal starts it. Used by the editor, the goal
  // rows and the To Do list.
  function goalAutoStart(goal){
    if (!goal || goal.status !== 'not_started') return false;
    patchGoal(goal, { status:'in_progress' }, { status:'in_progress' });
    return true;
  }
  function geAutoStart(){
    var sel = $('cpGoalStatus');
    var started = false;
    if (goalEditingId) started = goalAutoStart(goalById(goalEditingId));
    if (sel.value === 'not_started') { sel.value = 'in_progress'; started = true; }
    if (!started) return;
    geStatusPaint();
    sel.classList.remove('is-flash'); void sel.offsetWidth; sel.classList.add('is-flash');
    geToast('Status moved to In progress because you ticked a to-do.');
  }

  // Older steps live on the goal row: save them as they change on a saved goal.
  async function geSaveMs(){
    if (!goalEditingId) return;
    var goal = goalById(goalEditingId); if (!goal) return;
    var ms = goalFormMs.map(function(m){ var o = { label:m.label, done:!!m.done }; if (m.date) o.date = m.date; if (m.subs && m.subs.length) o.subs = geSubsClean(m.subs); return o; });
    goal.milestones = ms;
    var r = await sb.from('client_goals').update({ milestones: ms }).eq('id', goal.id);
    if (r.error) alert('Could not save that step: ' + r.error.message);
    renderGoalsTab();
  }

  // Save one to-do's changes; roll back if it fails.
  async function geSaveTodo(id, patch){
    var t = findTodo(id); if (!t) return false;
    var prev = { status:t.status, subtasks:t.subtasks, goalPosition:t.goalPosition };
    if ('status' in patch) t.status = patch.status;
    if ('subtasks' in patch) t.subtasks = patch.subtasks;
    renderGoalFormMs(); renderGoalsTab();
    var r = await sb.from('client_assignments').update(patch).eq('id', id).select().single();
    if (r.error) {
      var again = findTodo(id);
      if (again) { again.status = prev.status; again.subtasks = prev.subtasks; }
      renderGoalFormMs(); renderGoalsTab();
      alert('Could not update the to-do: ' + r.error.message);
      return false;
    }
    replaceAssignment(r.data);
    renderGoalFormMs(); renderGoalsTab(); renderHomeworkTab();
    return true;
  }

  function geFind(key){
    var kind = key.slice(0, 1), ref = key.slice(2);
    if (kind === 't') { var t = findTodo(ref); return t ? { kind:kind, todo:t, done:t.status === 'complete', subs:geSubsClean(t.subtasks) } : null; }
    var arr = kind === 'n' ? goalFormNew : goalFormMs, i = +ref, m = arr[i];
    if (!m) return null;
    var subsKey = kind === 'n' ? 'subtasks' : 'subs';
    if (!m[subsKey]) m[subsKey] = [];
    return { kind:kind, obj:m, arr:arr, i:i, done:!!m.done, subs:m[subsKey], subsKey:subsKey };
  }

  // Write a ticked / edited item back: done + subtasks together.
  async function geCommit(f, done, subs){
    if (f.kind === 't') return geSaveTodo(f.todo.id, { status: done ? 'complete' : 'assigned', subtasks: subs });
    f.obj.done = done; f.obj[f.subsKey] = subs;
    renderGoalFormMs();
    if (f.kind === 'm') await geSaveMs();
    return true;
  }

  async function addGoalFormMs(){
    var inp = $('cpGoalMsInput'), v = inp.value.trim(); if (!v) return;
    inp.value = '';
    if (!goalEditingId) {
      goalFormNew.push({ label:v, done:false, subtasks:[] });
      renderGoalFormMs(); inp.focus();
      return;
    }
    var goal = goalById(goalEditingId), clientId = viewingClientId;
    if (!goal || !clientId) return;
    var todos = goalTodos(goal);
    var pos = todos.reduce(function(mx, t){ return Math.max(mx, t.goalPosition == null ? -1 : t.goalPosition); }, todos.length - 1) + 1;
    $('cpGoalMsAdd').disabled = true;
    var r = await sb.from('client_assignments').insert({ client_id: clientId, kind:'todo', title:v, core_key: goal.coreKey || '', status:'assigned', goal_id: goal.id, goal_position: pos, subtasks: [] }).select().single();
    $('cpGoalMsAdd').disabled = false;
    if (r.error) { inp.value = v; alert('Could not add the to-do: ' + r.error.message); return; }
    if (viewingClientId !== clientId) return;
    portalData.assignments.unshift(mapAssignment(r.data));
    renderGoalFormMs(); renderGoalsTab(); renderHomeworkTab();
    inp.focus();
  }

  $('cpGoalMsAdd').addEventListener('click', addGoalFormMs);
  $('cpGoalMsInput').addEventListener('keydown', function(e){
    if (e.key === 'Enter') { e.preventDefault(); addGoalFormMs(); }
  });

  $('cpGoalMsList').addEventListener('click', async function(e){
    if (e.target.closest('[data-goal-todo-open]')) { openUploadSource({ type:'todo', id: e.target.closest('[data-goal-todo-open]').getAttribute('data-goal-todo-open') }); return; }
    var itemEl = e.target.closest('[data-ge-key]'); if (!itemEl) return;
    var key = itemEl.getAttribute('data-ge-key');

    if (e.target.closest('[data-ge-exp]')) {
      var subsEl = itemEl.querySelector('.cp-ge-subs'), btn = e.target.closest('[data-ge-exp]');
      var open = !geOpen[key];
      if (open) geOpen[key] = true; else delete geOpen[key];
      btn.classList.toggle('is-open', open);
      btn.setAttribute('aria-expanded', String(open));
      if (open) { subsEl.hidden = false; glAnimateHeight(subsEl, true); var si = subsEl.querySelector('input'); if (si && !itemEl.querySelector('.cp-ge-sub')) si.focus({ preventScroll:true }); }
      else glAnimateHeight(subsEl, false, function(){ if (!geOpen[key]) { subsEl.hidden = true; if (subsEl._glAnim) subsEl._glAnim.cancel(); } });
      return;
    }

    var f = geFind(key); if (!f) return;
    var tick = e.target.closest('[data-ge-tick]');
    if (tick && !tick.disabled) {
      var done = !f.done;
      var subs = f.subs.map(function(s){ return { label:s.label, done:done }; });
      if (done) geAutoStart();
      geCommit(f, done, subs);
      return;
    }
    var st = e.target.closest('[data-ge-subtick]');
    if (st && !st.disabled) {
      var j = +st.getAttribute('data-ge-subtick');
      var subs2 = f.subs.map(function(s, k){ return k === j ? { label:s.label, done:!s.done } : { label:s.label, done:!!s.done }; });
      var allDone = subs2.length > 0 && subs2.every(function(s){ return s.done; });
      if (subs2[j].done) geAutoStart();
      geCommit(f, allDone, subs2);
      return;
    }
    var srm = e.target.closest('[data-ge-subrm]');
    if (srm) {
      var subs3 = f.subs.filter(function(_, k){ return k !== +srm.getAttribute('data-ge-subrm'); });
      geCommit(f, subs3.length ? subs3.every(function(s){ return s.done; }) : f.done, subs3);
      return;
    }
    if (e.target.closest('[data-ge-rm]')) {
      if (f.kind === 't') {
        if (!confirm('Delete the to-do “' + f.todo.title + '”? It comes off the To Do list too.')) return;
        var del = await sb.from('client_assignments').delete().eq('id', f.todo.id);
        if (del.error) { alert('Could not delete the to-do: ' + del.error.message); return; }
        portalData.assignments = portalData.assignments.filter(function(a){ return a.id !== f.todo.id; });
        renderGoalFormMs(); renderGoalsTab(); renderHomeworkTab();
        return;
      }
      f.arr.splice(f.i, 1);
      geOpen = {};
      renderGoalFormMs();
      if (f.kind === 'm') geSaveMs();
    }
  });

  // Enter finishes an in-place edit.
  $('cpGoalMsList').addEventListener('keydown', function(e){
    if (e.key === 'Enter' && e.target.matches('.cp-ge-label-in')) { e.preventDefault(); e.target.blur(); }
  });

  $('cpGoalMsList').addEventListener('change', async function(e){
    var itemEl = e.target.closest('[data-ge-key]'); if (!itemEl) return;
    var key = itemEl.getAttribute('data-ge-key');
    var f = geFind(key); if (!f) return;

    // Rename a to-do, a waiting to-do or an older step.
    if (e.target.matches('[data-ge-label]')) {
      var v = e.target.value.trim();
      var old = f.kind === 't' ? f.todo.title : f.obj.label;
      if (!v) { e.target.value = old; return; }
      if (v === old) return;
      if (f.kind === 't') {
        f.todo.title = v;
        var r = await sb.from('client_assignments').update({ title: v }).eq('id', f.todo.id).select().single();
        if (r.error) { f.todo.title = old; renderGoalFormMs(); alert('Could not rename the to-do: ' + r.error.message); return; }
        replaceAssignment(r.data); renderGoalsTab(); renderHomeworkTab();
        return;
      }
      f.obj.label = v;
      if (f.kind === 'm') geSaveMs();
      return;
    }

    // Rename a subtask.
    if (e.target.matches('[data-ge-sublabel]')) {
      var j = +e.target.getAttribute('data-ge-sublabel'), sv = e.target.value.trim();
      if (!f.subs[j]) return;
      if (!sv) { e.target.value = f.subs[j].label; return; }
      if (sv === f.subs[j].label) return;
      var subs = f.subs.map(function(s, k){ return { label: k === j ? sv : s.label, done: !!s.done }; });
      geCommit(f, f.done, subs);
      return;
    }

    // Move a saved to-do to another goal (it goes to the end of that goal's list).
    if (e.target.matches('[data-ge-move]') && f.kind === 't') {
      var target = goalById(e.target.value);
      if (!target) return;
      var t = f.todo, prevGoal = t.goalId, prevPos = t.goalPosition;
      var tt = goalTodos(target);
      var pos = tt.reduce(function(mx, x){ return Math.max(mx, x.goalPosition == null ? -1 : x.goalPosition); }, tt.length - 1) + 1;
      t.goalId = target.id; t.goalPosition = pos;
      renderGoalFormMs(); renderGoalsTab();
      var mr = await sb.from('client_assignments').update({ goal_id: target.id, goal_position: pos }).eq('id', t.id).select().single();
      if (mr.error) {
        t.goalId = prevGoal; t.goalPosition = prevPos;
        renderGoalFormMs(); renderGoalsTab();
        alert('Could not move the to-do: ' + mr.error.message);
        return;
      }
      replaceAssignment(mr.data);
      renderGoalFormMs(); renderGoalsTab(); renderHomeworkTab();
      geToast('Moved “' + t.title + '” to ' + target.title + '.');
    }
  });

  $('cpGoalMsList').addEventListener('submit', function(e){
    var form = e.target.closest('[data-ge-subadd]'); if (!form) return;
    e.preventDefault();
    var itemEl = form.closest('[data-ge-key]'), key = itemEl.getAttribute('data-ge-key');
    var inp = form.querySelector('input'), v = inp.value.trim(); if (!v) return;
    var f = geFind(key); if (!f) return;
    var subs = f.subs.map(function(s){ return { label:s.label, done:!!s.done }; }).concat([{ label:v, done:false }]);
    // A new open subtask means the to-do isn't finished any more.
    Promise.resolve(geCommit(f, false, subs)).then(function(){
      var again = $('cpGoalMsList').querySelector('[data-ge-key="'+key+'"] [data-ge-subadd] input');
      if (again) again.focus({ preventScroll:true });
    });
  });

  // ─── Reordering: drag the grip (mouse or touch), or arrow keys on it ──
  // Any row can move anywhere in the list. Older steps (saved on the goal
  // itself) can't share an order with real to-dos, so the first time a list
  // holds both, the steps become to-dos on the goal (geMoveMixed).
  var geBusy = false;
  async function geMove(from, to){
    if (from === to || geBusy) return;
    var items = geItems(), groups = {};
    items.forEach(function(it){ groups[it.group] = 1; });
    var kinds = Object.keys(groups);
    if (kinds.length > 1) return geMoveMixed(items, from, to);
    var group = kinds[0];
    if (group === 't') {
      var list = goalTodos({ id: goalEditingId });
      var moved = list.splice(from, 1)[0]; list.splice(to, 0, moved);
      var changed = [];
      list.forEach(function(t, i){ if (t.goalPosition !== i) { t.goalPosition = i; changed.push(t); } });
      renderGoalFormMs(); renderGoalsTab();
      var res = await Promise.all(changed.map(function(t){ return sb.from('client_assignments').update({ goal_position: t.goalPosition }).eq('id', t.id); }));
      var bad = res.filter(function(r){ return r.error; })[0];
      if (bad) alert('Could not save the new order: ' + bad.error.message);
      return;
    }
    var arr = group === 'n' ? goalFormNew : goalFormMs;
    var m = arr.splice(from, 1)[0]; arr.splice(to, 0, m);
    geOpen = {};
    renderGoalFormMs();
    if (group === 'm') geSaveMs();
  }

  async function geMoveMixed(items, from, to){
    var order = items.slice(), moved = order.splice(from, 1)[0];
    order.splice(to, 0, moved);
    geOpen = {};

    // A goal that isn't saved yet: everything waits in goalFormNew.
    if (!goalEditingId) {
      goalFormNew = order.map(function(it){
        var src = (it.group === 'n' ? goalFormNew : goalFormMs)[+it.key.slice(2)];
        return { label:src.label, done:!!src.done, date:src.date, subtasks: src.subtasks || src.subs || [] };
      });
      goalFormMs = [];
      renderGoalFormMs();
      return;
    }

    var goal = goalById(goalEditingId), owner = viewingClientId;
    if (!goal || !owner) return;
    geBusy = true;
    try {
      // Turn the older steps into to-dos, each at its new spot.
      var rows = [];
      order.forEach(function(it, i){
        if (it.group !== 'm') return;
        var m = goalFormMs[+it.key.slice(2)];
        rows.push({ client_id: owner, kind:'todo', title: m.label, core_key: goal.coreKey || '', due_date: m.date || null,
          status: m.done ? 'complete' : 'assigned', goal_id: goal.id, goal_position: i, subtasks: geSubsClean(m.subs) });
      });
      var ins = await sb.from('client_assignments').insert(rows).select();
      if (ins.error) { renderGoalFormMs(); alert('Could not save the new order: ' + ins.error.message); return; }
      if (viewingClientId !== owner) return;
      ins.data.forEach(function(row){ portalData.assignments.unshift(mapAssignment(row)); });
      var cleared = await sb.from('client_goals').update({ milestones: [] }).eq('id', goal.id);
      if (cleared.error) alert('The steps became to-dos, but the old copies could not be removed: ' + cleared.error.message);
      else { goal.milestones = []; goalFormMs = []; }

      // Then put the existing to-dos in their new spots.
      var changed = [];
      order.forEach(function(it, i){
        if (it.group !== 't') return;
        var t = findTodo(it.todoId);
        if (t && t.goalPosition !== i) { t.goalPosition = i; changed.push(t); }
      });
      renderGoalFormMs(); renderGoalsTab(); renderHomeworkTab();
      var res = await Promise.all(changed.map(function(t){ return sb.from('client_assignments').update({ goal_position: t.goalPosition }).eq('id', t.id); }));
      var bad = res.filter(function(r){ return r.error; })[0];
      if (bad) alert('Could not save the new order: ' + bad.error.message);
    } finally {
      geBusy = false;
    }
  }

  function geAllEls(){
    return Array.prototype.slice.call($('cpGoalMsList').querySelectorAll('.cp-ge-item'));
  }

  $('cpGoalMsList').addEventListener('keydown', function(e){
    var grip = e.target.closest('[data-ge-grip]'); if (!grip) return;
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    var itemEl = grip.closest('[data-ge-key]');
    var els = geAllEls(), from = els.indexOf(itemEl), to = from + (e.key === 'ArrowUp' ? -1 : 1);
    if (to < 0 || to >= els.length) return;
    Promise.resolve(geMove(from, to)).then(function(){
      var now = geAllEls()[to];
      if (now) now.querySelector('[data-ge-grip]').focus();
    });
  });

  var geDrag = null;
  $('cpGoalMsList').addEventListener('pointerdown', function(e){
    var grip = e.target.closest('[data-ge-grip]'); if (!grip || e.button > 0 || geBusy) return;
    var itemEl = grip.closest('[data-ge-key]');
    var els = geAllEls(); if (els.length < 2) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    var rects = els.map(function(el){ return el.getBoundingClientRect(); });
    var from = els.indexOf(itemEl);
    geDrag = { grip:grip, item:itemEl, els:els, rects:rects, from:from, to:from, startY:e.clientY, h:rects[from].height, id:e.pointerId };
    itemEl.classList.add('is-dragging');
    $('cpGoalMsList').classList.add('is-sorting');
  });
  $('cpGoalMsList').addEventListener('pointermove', function(e){
    if (!geDrag || e.pointerId !== geDrag.id) return;
    var d = geDrag, dy = e.clientY - d.startY;
    // Keep the dragged row within the list.
    var top = d.rects[0].top - d.rects[d.from].top, bottom = d.rects[d.rects.length - 1].bottom - d.rects[d.from].bottom;
    dy = Math.max(top, Math.min(bottom, dy));
    d.item.style.transform = 'translateY(' + dy + 'px)';
    // A row above stays above while the dragged row's top is past its middle;
    // a row below moves up once the dragged row's bottom passes its middle.
    var dTop = d.rects[d.from].top + dy, dBottom = d.rects[d.from].bottom + dy, to = 0;
    d.rects.forEach(function(r, j){
      var c = r.top + r.height / 2;
      if (j < d.from ? dTop > c : j > d.from && dBottom > c) to++;
    });
    d.to = to;
    d.els.forEach(function(el, j){
      if (j === d.from) return;
      var shift = (j > d.from && j <= to) ? -d.h : (j < d.from && j >= to) ? d.h : 0;
      el.style.transform = shift ? 'translateY(' + shift + 'px)' : '';
    });
  });
  function geDragEnd(e){
    if (!geDrag || (e && e.pointerId !== geDrag.id)) return;
    var d = geDrag; geDrag = null;
    d.els.forEach(function(el){ el.style.transform = ''; });
    d.item.classList.remove('is-dragging');
    $('cpGoalMsList').classList.remove('is-sorting');
    // Show the new spot right away, before any save finishes.
    if (d.to !== d.from) {
      var rest = d.els.filter(function(el){ return el !== d.item; });
      $('cpGoalMsList').insertBefore(d.item, rest[d.to] || null);
    }
    geMove(d.from, d.to);
  }
  $('cpGoalMsList').addEventListener('pointerup', geDragEnd);
  $('cpGoalMsList').addEventListener('pointercancel', geDragEnd);

  // Suggested goals (onboarding) open here with their steps as waiting to-dos.
  function geSetNewTodos(labels){
    goalFormNew = (labels || []).map(function(l){ return { label:l, done:false, subtasks:[] }; });
    renderGoalFormMs();
  }

  function openGoalForm(goal){
    goalEditingId = goal ? goal.id : null;
    geOpen = {};
    buildGoalCoreGrid();
    $('cpGoalFormHeading').textContent = goal ? 'Edit goal' : 'New goal';
    $('cpGoalTitle').value = goal ? goal.title : '';
    $('cpGoalDesc').value = goal ? goal.description : '';
    $('cpGoalDate').value = goal ? goal.targetDate : '';
    $('cpGoalStatus').value = goal ? goal.status : 'not_started';
    goalFormMs = goal ? goal.milestones.map(function(m){ var o = Object.assign({}, m); o.subs = geSubsClean(m.subs); return o; }) : [];
    goalFormNew = [];
    $('cpGoalMsInput').value = '';
    $('cpGoalToast').classList.remove('is-on');
    renderGoalFormMs();
    // Main / Side Quest: the client and the coach both choose. Only the coach
    // can make a goal The Quest; a client editing The Quest leaves it as is.
    var quest = goal ? (goal.quest || '') : '';
    $('cpGoalQuestField').hidden = !isCoachUser && quest === 'the_quest';
    $('cpGoalQuestGrid').querySelectorAll('[data-coach-only]').forEach(function(el){ el.hidden = !isCoachUser; });
    $('cpGoalQuestGrid').querySelectorAll('input[type=radio]').forEach(function(r){ r.checked = r.value === quest; });
    var radios = $('cpGoalCoreGrid').querySelectorAll('input[type=radio]');
    // New goals start in the core being filtered on, if any.
    var core = goal ? goal.coreKey : (goalsUi.core || '');
    radios.forEach(function(r){ r.checked = r.value === core; });
    $('cpGoalFormDelete').hidden = !goal;
    geNudgeHide(); geNudgeDone = false;
    geStatusPaint(); geCrumbPaint();
    clearTimeout(goalFormTimer);
    $('cpGoalFormOverlay').classList.remove('is-closing');
    $('cpGoalFormOverlay').hidden = false;
    document.body.style.overflow = 'hidden';
    var grid = $('cpGoalFormOverlay').querySelector('.cp-ge-grid'); if (grid) grid.scrollTop = 0;
    if (!goal) $('cpGoalTitle').focus({ preventScroll: true });
  }

  // Settles out, then hides.
  var goalFormTimer = null;
  function closeGoalForm(){
    var ov = $('cpGoalFormOverlay');
    if (ov.hidden) return;
    document.body.style.overflow = '';
    if (hwReducedMotion()) { ov.hidden = true; return; }
    ov.classList.add('is-closing');
    clearTimeout(goalFormTimer);
    goalFormTimer = setTimeout(function(){ ov.hidden = true; ov.classList.remove('is-closing'); }, 260);
  }

  $('cpGoalAddBtn').addEventListener('click', function(){ openGoalForm(null); });
  $('cpGoalFormCancel').addEventListener('click', closeGoalForm);
  $('cpGoalFormX').addEventListener('click', closeGoalForm);
  $('cpGoalFormBackdrop').addEventListener('click', closeGoalForm);
  $('cpGoalFormDelete').addEventListener('click', async function(){
    var goal = goalEditingId && goalById(goalEditingId); if (!goal) return;
    if (await deleteGoal(goal)) closeGoalForm();
  });

  // On Save, a goal with no to-dos or no deadline asks once whether the editor
  // would like to add them. "Save without" saves it as it is.
  var geNudgeDone = false;
  function geNudgeHide(){ $('cpGoalNudge').hidden = true; }
  function geMissing(){
    var goal = goalEditingId && goalById(goalEditingId);
    var hasTodo = !!($('cpGoalMsInput').value.trim() || goalFormMs.length || goalFormNew.length || (goal && goalTodos(goal).length));
    return { todo: !hasTodo, date: !$('cpGoalDate').value };
  }
  function geWant(el, focusEl){
    el.classList.remove('cp-ge-want'); void el.offsetWidth; el.classList.add('cp-ge-want');
    setTimeout(function(){ el.classList.remove('cp-ge-want'); }, 2100);
    el.scrollIntoView({ behavior: hwReducedMotion() ? 'auto' : 'smooth', block: 'center' });
    (focusEl || el).focus({ preventScroll: true });
  }
  $('cpGoalNudgeTodo').addEventListener('click', function(){
    geNudgeHide();
    geWant($('cpGoalMsInput').closest('.cp-gl-form-ms-add'), $('cpGoalMsInput'));
  });
  $('cpGoalNudgeDate').addEventListener('click', function(){
    geNudgeHide();
    var d = $('cpGoalDate');
    geWant(d.closest('.cp-goal-form-field'), d);
    try { if (d.showPicker) d.showPicker(); } catch (err) {}
  });
  $('cpGoalNudgeSkip').addEventListener('click', function(){
    geNudgeHide();
    $('cpGoalFormSave').click();
  });

  $('cpGoalFormSave').addEventListener('click', async function(){
    var title = $('cpGoalTitle').value.trim();
    if (!title) { $('cpGoalTitle').focus(); return; }
    if (!viewingClientId) return;
    var miss = geMissing();
    if (!geNudgeDone && $('cpGoalStatus').value !== 'achieved' && (miss.todo || miss.date)) {
      $('cpGoalNudgeText').textContent = miss.todo && miss.date
        ? 'This goal has no to-dos or deadline yet. Would you like to add a to-do or set a deadline?'
        : miss.todo ? 'This goal has no to-dos yet. Would you like to add one?'
        : 'This goal has no deadline yet. Would you like to set one?';
      $('cpGoalNudgeTodo').hidden = !miss.todo;
      $('cpGoalNudgeDate').hidden = !miss.date;
      $('cpGoalNudge').hidden = false;
      geNudgeDone = true;
      return;
    }
    geNudgeHide();
    var clientId = viewingClientId;

    // A to-do typed but not yet added still counts.
    if ($('cpGoalMsInput').value.trim()) await addGoalFormMs();

    var coreEl = $('cpGoalCoreGrid').querySelector('input[type=radio]:checked');
    var status = $('cpGoalStatus').value;
    var fields = {
      title: title,
      description: $('cpGoalDesc').value.trim(),
      core_key: coreEl ? coreEl.value : '',
      target_date: $('cpGoalDate').value || null,
      status: status,
      milestones: goalFormMs.map(function(m){ var o = { label:m.label, done:!!m.done }; if (m.date) o.date = m.date; if (m.subs && m.subs.length) o.subs = geSubsClean(m.subs); return o; })
    };
    var newTodos = goalFormNew.slice();
    var questEl = $('cpGoalQuestGrid').querySelector('input[type=radio]:checked');
    if (!$('cpGoalQuestField').hidden) {
      var quest = questEl ? questEl.value : '';
      if (isCoachUser || quest !== 'the_quest') fields.quest = quest;
    }

    setLoading($('cpGoalFormSave'), true, 'Saving…');
    var res = goalEditingId
      ? await sb.from('client_goals').update(fields).eq('id', goalEditingId).select().single()
      : await sb.from('client_goals').insert(Object.assign({ client_id: clientId, created_by: isCoachUser ? 'coach' : 'client' }, fields)).select().single();
    setLoading($('cpGoalFormSave'), false, 'Save goal');
    if (res.error) { alert('Could not save goal: ' + res.error.message); return; }
    var saved = mapGoal(res.data);
    if (newTodos.length) {
      var ti = await sb.from('client_assignments').insert(newTodos.map(function(m, i){
        return { client_id: clientId, kind: 'todo', title: m.label, core_key: saved.coreKey || '', due_date: m.date || null, status: m.done ? 'complete' : 'assigned', goal_id: saved.id, goal_position: i, subtasks: geSubsClean(m.subtasks) };
      })).select();
      if (ti.error) alert('Saved the goal, but could not add its to-dos: ' + ti.error.message);
      else if (viewingClientId === clientId) portalData.assignments = (ti.data || []).map(mapAssignment).concat(portalData.assignments);
    }
    goalFormNew = [];
    // Only one goal is The Quest: making this one it takes the title off any other.
    var demoted = [];
    if (saved.quest === 'the_quest') {
      demoted = (portalData.goals || []).filter(function(g){ return g.id !== saved.id && g.quest === 'the_quest'; }).map(function(g){ return g.id; });
      if (demoted.length) {
        var dem = await sb.from('client_goals').update({ quest:'' }).in('id', demoted);
        if (dem.error) { alert('Saved, but could not take The Quest off the other goal: ' + dem.error.message); demoted = []; }
      }
    }
    if (viewingClientId !== clientId) return;
    if (demoted.length) portalData.goals.forEach(function(g){ if (demoted.indexOf(g.id) >= 0) g.quest = ''; });

    var exists = portalData.goals.some(function(g){ return g.id === saved.id; });
    portalData.goals = exists
      ? portalData.goals.map(function(g){ return g.id === saved.id ? saved : g; })
      : portalData.goals.concat([saved]);
    // Make sure the saved goal is visible and open.
    if (!exists) { goalsUi.status = 'all'; goalsUi.quest = 'all'; goalsUi.core = null; }
    goalsUi.open = saved.id;
    glUnfoldFor(saved);
    renderGoalsTab();
    if (newTodos.length) renderHomeworkTab();
    closeGoalForm();
  });

  // ─── Preferred cardio + goal (set by the coach) ───
  // No longer shown under the Six Cores; still edited and kept on the Info tab.
  function renderCardioBox(){
    var box = $('cpCardioBox');
    if (!box) return;
    if (!portalData.preferredCardio && !portalData.cardioGoal) { box.hidden = true; return; }
    box.hidden = false;
    $('cpCardioType').textContent = portalData.preferredCardio ? cardioLabel(portalData.preferredCardio) : 'Not set yet';
    $('cpCardioGoal').textContent = portalData.cardioGoal || 'No goal set yet';
  }

  // ─── Onboarding checklist (coach-managed, either side can check items) ─
  function renderOnboarding(){
    var items = portalData.onboardingItems || [];
    $('cpOnboardingCard').hidden = items.length === 0;
    var h = '';
    items.forEach(function(t,i){
      h += '<div class="cp-task-row"><button type="button" class="cp-task-check'+(t.done?' is-done':'')+'" data-idx="'+i+'">'+(t.done?'✓':'')+'</button><span class="cp-task-label'+(t.done?' is-done':'')+'">'+esc(t.label)+'</span></div>';
    });
    $('cpOnboardingList').innerHTML = h;
    var done = items.filter(function(t){ return t.done; }).length;
    $('cpOnboardingCount').textContent = done + ' of ' + items.length + ' done';
  }

  $('cpOnboardingList').addEventListener('click', function(e){
    var btn = e.target.closest('.cp-task-check'); if (!btn || !portalData) return;
    var idx = parseInt(btn.getAttribute('data-idx'),10);
    var item = portalData.onboardingItems[idx]; if (!item) return;
    item.done = !item.done;
    renderOnboarding();
    sb.from('client_onboarding_items').update({ done: item.done }).eq('id', item.id);
  });

  // ─── Non-negotiables (coach sets, client claims, coach does final review) ─
  // Status lifecycle: active -> claimed (client says it's done, pending
  // review) -> archived (coach confirmed). A rejected claim goes back to
  // active so the client can re-claim it.
  function activeNonNegotiables(){
    return (portalData.nonNegotiables || []).filter(function(t){ return t.status !== 'archived'; });
  }

  function renderNonNegotiables(){
    var items = activeNonNegotiables();
    $('cpNonNegCard').hidden = items.length === 0;
    var h = '';
    items.forEach(function(t,i){
      var claimed = t.status === 'claimed';
      h += '<div class="cp-task-row"><button type="button" class="cp-task-check'+(claimed?' is-done':'')+'" data-idx="'+i+'">'+(claimed?'✓':'')+'</button><span class="cp-task-label'+(claimed?' is-done':'')+'">'+esc(t.label)+'</span><span class="cp-task-meta">'+(claimed?'Pending review':'')+'</span></div>';
    });
    $('cpNonNegList').innerHTML = h;
    var claimedCount = items.filter(function(t){ return t.status === 'claimed'; }).length;
    $('cpNonNegCount').textContent = claimedCount ? (claimedCount + ' awaiting review') : (items.length + (items.length===1?' non-negotiable':' non-negotiables'));
  }

  $('cpNonNegList').addEventListener('click', async function(e){
    var btn = e.target.closest('.cp-task-check'); if (!btn || !portalData) return;
    var items = activeNonNegotiables();
    var idx = parseInt(btn.getAttribute('data-idx'),10);
    var item = items[idx]; if (!item) return;
    var newStatus = item.status === 'claimed' ? 'active' : 'claimed';
    item.status = newStatus;
    item.claimedAt = newStatus === 'claimed' ? new Date().toISOString() : null;
    renderNonNegotiables();
    await sb.from('client_nonnegotiables').update({ status: newStatus, claimed_at: item.claimedAt }).eq('id', item.id);
  });

  // ─── Archive: non-negotiables the coach has confirmed ──────────────────
  // (Its Start Line card was removed; kept so it can come back.)
  function renderArchive(){
    if (!$('cpArchiveList')) return;
    var items = (portalData.nonNegotiables || []).filter(function(t){ return t.status === 'archived'; });
    var h = '';
    items.forEach(function(t){
      var when = t.archivedAt ? new Date(t.archivedAt).toLocaleDateString() : '';
      h += '<div class="cp-note-row"><span class="cp-note-label">'+esc(t.label)+'</span><span class="cp-note-meta">'+esc(when)+'</span></div>';
    });
    $('cpArchiveList').innerHTML = h || '<p class="cp-caption" style="margin:0;">Nothing archived yet.</p>';
  }

  // Each core links to that client's page for the core, e.g. /client-portal/body/?client=<id>.
  function coreHref(key, clientId){
    return './' + key + '/?client=' + encodeURIComponent(clientId);
  }

  function renderCoreList(){
    var hasHabits = portalData.habits.length > 0;
    // The six cores always show; the client's habits sit underneath them.
    $('cpHabitKicker').hidden = !hasHabits;
    $('cpHabitList').hidden = !hasHabits;
    if (hasHabits) renderHabits(); else $('cpHabitList').innerHTML = '';
    var h=''; portalData.cores.forEach(function(c){ h+='<a class="cp-core-row cp-core-link" data-core="'+esc(c.key)+'" href="'+coreHref(c.key, portalData.clientId)+'"><span class="cp-dot" style="background:'+c.color+'"></span><span class="cp-core-label">'+esc(c.label)+'</span><span class="cp-core-arrow" aria-hidden="true">→</span></a>'; });
    $('cpCoreList').innerHTML=h;
  }

  // ─── Core pop-up ───────────────────────────────────────────────────────
  // Clicking a core opens it over the portal instead of leaving the page.
  // Cores with a page load it in a frame (?embed=1 hides the site nav and
  // footer); the rest show "Coming soon". Ctrl/Cmd/middle-click still opens
  // the full page in a new tab.
  var CORE_PAGES = { body: true, mind: true, life: true };
  var corePopReturnFocus = null;
  var corePopClosing = false;

  // The pop-up grows out of the word that was clicked: the sheet is revealed
  // through a clip window that starts on the word's box and opens to the full
  // sheet, and shrinks back into the word on close.
  function corePopClipFrom(trigger, sheet){
    if (!trigger || !document.contains(trigger)) return null;
    var r = trigger.getBoundingClientRect(), b = sheet.getBoundingClientRect();
    if (!r.width || !b.width) return null;
    function clamp(v, max){ return Math.max(0, Math.min(v, max)); }
    var top = clamp(r.top - b.top, b.height), left = clamp(r.left - b.left, b.width);
    var bottom = clamp(b.bottom - r.bottom, b.height - top), right = clamp(b.right - r.right, b.width - left);
    return 'inset(' + top + 'px ' + right + 'px ' + bottom + 'px ' + left + 'px round 12px)';
  }
  function corePopStopAnims(overlay){
    overlay.querySelectorAll('.cp-core-pop-sheet, .cp-goal-form-backdrop').forEach(function(el){
      if (el.getAnimations) el.getAnimations().forEach(function(a){ a.cancel(); });
    });
  }
  function corePopAnimate(overlay, closing, done){
    var sheet = overlay.querySelector('.cp-core-pop-sheet');
    var backdrop = overlay.querySelector('.cp-goal-form-backdrop');
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    corePopStopAnims(overlay);
    var from = sheet.animate && !reduce ? corePopClipFrom(corePopReturnFocus, sheet) : null;
    if (!from) { if (done) done(); return; }
    var frames = [{ clipPath: from, opacity: .4 }, { clipPath: 'inset(0px 0px 0px 0px round 0px)', opacity: 1 }];
    var opts = { duration: closing ? 300 : 460, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'both' };
    if (closing) frames.reverse();
    var anim = sheet.animate(frames, opts);
    if (backdrop) backdrop.animate([{ opacity: 0 }, { opacity: 1 }], { duration: opts.duration, easing: 'ease', fill: 'both', direction: closing ? 'reverse' : 'normal' });
    anim.onfinish = function(){
      if (!closing) corePopStopAnims(overlay);   // drop the clip so the sheet's rounded corners show
      if (done) done();
    };
  }

  // "Open full page" follows the tab you're on inside the pop-up, e.g. Body ›
  // Cardio opens body/#fitness/cardio rather than the Body landing tab.
  function corePopFullHref(){
    var link = $('cpCorePopOpen'), base = link.getAttribute('data-base');
    if (!base) return;
    var hash = '';
    try { hash = $('cpCorePopFrame').contentWindow.location.hash || ''; } catch (e) {}
    link.href = base + hash;
  }
  ['pointerdown', 'focus', 'click', 'contextmenu'].forEach(function(ev){
    $('cpCorePopOpen').addEventListener(ev, corePopFullHref);
  });

  // hash: a tab on the page, e.g. 'nutrition/cookbook' (Body's navigator).
  function openCorePopup(key, trigger, hash){
    var def = CORE_DEFS.filter(function(c){ return c.key === key; })[0];
    if (!def || !portalData) return;
    var hasPage = !!CORE_PAGES[key];
    var overlay = $('cpCorePopOverlay');
    corePopReturnFocus = trigger || null;
    corePopClosing = false;
    overlay.classList.toggle('cp-core-pop--soon', !hasPage);
    $('cpCorePopTitle').textContent = def.label;
    $('cpCorePopDot').style.background = def.color;
    $('cpCorePopSoonDot').style.background = def.color;
    $('cpCorePopOpen').hidden = !hasPage;
    $('cpCorePopFrame').hidden = !hasPage;
    $('cpCorePopSoon').hidden = hasPage;
    if (hasPage) {
      var href = coreHref(key, portalData.clientId);
      var tab = hash ? '#' + String(hash).replace(/^#/, '') : '';
      $('cpCorePopOpen').href = href + tab;
      $('cpCorePopOpen').setAttribute('data-base', href);
      $('cpCorePopFrame').title = def.label;
      $('cpCorePopFrame').src = href + '&embed=1' + tab;
    } else {
      $('cpCorePopSoonText').textContent = 'Your ' + def.label + ' page is on its way. Check back soon.';
    }
    overlay.hidden = false;
    document.body.style.overflow = 'hidden';
    corePopAnimate(overlay, false);
    $('cpCorePopClose').focus({ preventScroll: true });
  }

  function closeCorePopup(){
    var overlay = $('cpCorePopOverlay');
    if (overlay.hidden || corePopClosing) return;
    corePopClosing = true;
    corePopAnimate(overlay, true, function(){
      corePopClosing = false;
      overlay.hidden = true;
      corePopStopAnims(overlay);
      document.body.style.overflow = '';
      $('cpCorePopFrame').src = 'about:blank';
      var back = corePopReturnFocus && (corePopReturnFocus.closest('a, button') || corePopReturnFocus);
      if (back && document.contains(back)) back.focus({ preventScroll: true });
      corePopReturnFocus = null;
    });
  }

  $('cpCoreList').addEventListener('click', function(e){
    var a = e.target.closest('a[data-core]');
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    openCorePopup(a.getAttribute('data-core'), a.querySelector('.cp-core-label') || a);
  });
  $('cpCorePopOverlay').addEventListener('click', function(e){
    if (e.target.closest('[data-core-pop-close]')) closeCorePopup();
  });
  // "My portal" links in assignments ([My Cook Book](tool:my-cookbook),
  // shared-tools.js) open that page right here: Body / Mind / Life in the
  // core pop-up on the right tab, the Start Line as the portal tab.
  document.addEventListener('click', function(e){
    var a = e.target.closest && e.target.closest('a.cc-tool-link--portal');
    if (!a || !portalData || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    var url = new URL(a.href, window.location.href);
    if (url.origin !== window.location.origin) return;
    var m = url.pathname.match(/\/client-portal\/(body|mind|life)\/?$/);
    if (m) {
      e.preventDefault();
      openCorePopup(m[1], a, url.hash.slice(1));
    } else if (/\/client-portal\/?$/.test(url.pathname)) {
      e.preventDefault();
      setPortalTab('portal');
      window.scrollTo(0, 0);
    }
  });
  window.addEventListener('message', function(e){
    if (e.origin !== window.location.origin || !e.data) return;
    if (e.data.type === 'cp-core-close') { closeCorePopup(); return; }
    if (e.data.type !== 'cp-core-nav' || typeof e.data.href !== 'string') return;
    closeCorePopup();
    var url = new URL(e.data.href, window.location.href);
    if (url.origin === window.location.origin && url.pathname === window.location.pathname) {
      // A link back into the portal, e.g. "Add a workout in Calendar".
      setPortalTab(url.hash === '#calendar' ? 'calendar' : 'portal');
      window.scrollTo(0, 0);
    } else {
      window.location.href = url.href;
    }
  });

  // Sidebar: the client's habits and the core each one builds. No tracking.
  function renderHabits(){
    var h='';
    portalData.habits.forEach(function(hb){
      h+='<div class="cp-task-row"><span class="cp-dot" style="background:'+(hb.coreKey?coreColor(hb.coreKey):'rgba(7,31,53,.2)')+'"></span><span class="cp-task-label">'+esc(hb.label)+'</span></div>';
    });
    $('cpHabitList').innerHTML = h;
  }

  // ─── Habits tab ────────────────────────────────────────────────────────
  // History lives in client_habit_logs (scripts/client_habit_logs.sql): one
  // row per habit label per day it was done. portalData.habitLogs mirrors it
  // as { label: { 'YYYY-MM-DD': true } }.
  var HABIT_LOG_DAYS = 120;

  function dayKey(d){
    return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
  }
  function addDays(d, n){ var c = new Date(d); c.setDate(c.getDate() + n); return c; }

  function mapHabitLogs(rows){
    var logs = {};
    rows.forEach(function(r){ (logs[r.habit_label] = logs[r.habit_label] || {})[r.day] = true; });
    return logs;
  }

  // Each habit belongs to one of the six cores (client_habits.core_key; ''
  // means no core yet). The tab groups habit cards by core, in core order.
  var habitsUi = { editing: null };   // id of the habit whose card is in edit mode

  function habitCoreDef(key){
    return CORE_DEFS.filter(function(c){ return c.key === key; })[0] || null;
  }

  // Pill-style core picker shared by the add form and the inline edit form.
  function habitCorePicker(name, selected){
    return CORE_DEFS.map(function(c){
      var id = name + '_' + c.key;
      return '<input type="radio" name="'+name+'" id="'+id+'" value="'+c.key+'" class="cp-goal-core-opt"'+(selected === c.key ? ' checked' : '')+'>'
        + '<label for="'+id+'" style="--core:'+c.color+'"><span class="cp-dot"></span>'+c.label+'</label>';
    }).join('');
  }

  function renderHabitsTab(){
    if (!portalData) return;
    var habits = portalData.habits;
    $('cpHabitsSummary').textContent = habits.length
      ? habits.length + (habits.length === 1 ? ' habit' : ' habits') + ' · tap one to edit'
      : '';

    function card(hb, idx){
      var def = habitCoreDef(hb.coreKey);
      var color = def ? def.color : 'rgba(7,31,53,.2)';
      if (habitsUi.editing === hb.id) {
        return '<form class="cp-habit-card cp-habit-card--edit" data-habit-edit-form="'+idx+'" style="--core:'+color+'">'
          + '<input type="text" class="cp-goal-form-input" name="label" value="'+esc(hb.label)+'" maxlength="120" aria-label="Habit" required />'
          + '<div class="cp-goal-core-grid">'+habitCorePicker('cpHabitEditCore', hb.coreKey)+'</div>'
          + '<div class="cp-habit-form-actions'+(isCoachUser ? ' cp-habit-form-actions--split' : '')+'">'
          + (isCoachUser ? '<button type="button" class="cp-habit-remove" data-habit-del="'+idx+'">Remove habit</button>' : '')
          + '<span style="display:flex;gap:10px;align-items:center;"><button type="button" class="cp-habit-add-cancel" data-habit-edit-cancel>Cancel</button>'
          + '<button type="submit" class="cp-goals-add-btn">Save</button></span></div></form>';
      }
      return '<button type="button" class="cp-habit-card" data-habit-edit="'+idx+'" style="--core:'+color+'" aria-label="Edit habit: '+esc(hb.label)+'">'
        + '<p class="cp-habit-card-title">'+esc(hb.label)+'</p>'
        + '<span class="cp-habit-core"><i></i>'+esc(def ? def.label : 'No core')+'</span>'
        + '</button>';
    }

    var groups = CORE_DEFS.concat([{ key:'', label:'No core', color:'rgba(7,31,53,.3)' }]);
    var h = '';
    groups.forEach(function(c){
      var cards = '', n = 0;
      habits.forEach(function(hb, idx){
        var key = habitCoreDef(hb.coreKey) ? hb.coreKey : '';
        if (key !== c.key) return;
        cards += card(hb, idx); n++;
      });
      if (!n) return;
      h += '<section class="cp-habit-group"><div class="cp-habit-group-head"><i style="background:'+c.color+'"></i><b>'+esc(c.label)+'</b><span>'+n+'</span></div>'
        + '<div class="cp-habit-grid">'+cards+'</div></section>';
    });
    $('cpHabitsGrid').innerHTML = h || '<div class="cp-goal-empty">No habits yet — add one and pick the core it builds.</div>';
    var editInput = $('cpHabitsGrid').querySelector('[data-habit-edit-form] input[name=label]');
    if (editInput && document.activeElement !== editInput) { editInput.focus(); editInput.setSelectionRange(editInput.value.length, editInput.value.length); }
  }

  // History is keyed by label, so renaming a habit moves its log rows along.
  async function renameHabitLogs(clientId, oldLabel, newLabel){
    if (!oldLabel || oldLabel === newLabel) return { error: null };
    return sb.from('client_habit_logs').update({ habit_label: newLabel }).eq('client_id', clientId).eq('habit_label', oldLabel);
  }

  function habitLabelTaken(label, exceptId){
    var l = label.toLowerCase();
    return portalData.habits.some(function(h){ return h.id !== exceptId && h.label.toLowerCase() === l; });
  }

  $('cpHabitsGrid').addEventListener('click', async function(e){
    if (!portalData) return;
    var edit = e.target.closest('[data-habit-edit]');
    if (edit) {
      var hb = portalData.habits[parseInt(edit.getAttribute('data-habit-edit'),10)];
      if (hb) { habitsUi.editing = hb.id; renderHabitsTab(); }
      return;
    }
    if (e.target.closest('[data-habit-edit-cancel]')) { habitsUi.editing = null; renderHabitsTab(); return; }
    // Opening the habit and tapping "Remove habit" is already deliberate,
    // so it removes straight away — no second "are you sure?" step.
    var del = e.target.closest('[data-habit-del]'); if (!del || !isCoachUser) return;
    var habit = portalData.habits[parseInt(del.getAttribute('data-habit-del'),10)]; if (!habit) return;
    del.disabled = true; del.textContent = 'Removing…';
    var res = await sb.from('client_habits').delete().eq('id', habit.id).select('id');
    if (!res.error && !(res.data || []).length) res.error = { message: 'the database did not allow it (check the "coach can delete" policy in scripts/client_habits.sql).' };
    if (res.error) { del.disabled = false; del.textContent = 'Remove habit'; alert('Could not remove habit: ' + res.error.message); return; }
    habitsUi.editing = null;
    portalData.habits = portalData.habits.filter(function(h){ return h.id !== habit.id; });
    renderCoreList(); renderHabitsTab();
  });

  $('cpHabitsGrid').addEventListener('keydown', function(e){
    if (e.key === 'Escape' && e.target.closest('[data-habit-edit-form]')) { habitsUi.editing = null; renderHabitsTab(); }
  });

  $('cpHabitsGrid').addEventListener('submit', async function(e){
    var form = e.target.closest('[data-habit-edit-form]'); if (!form || !portalData) return;
    e.preventDefault();
    var habit = portalData.habits[parseInt(form.getAttribute('data-habit-edit-form'),10)]; if (!habit) return;
    var label = form.elements.label.value.trim(); if (!label) return;
    var coreEl = form.querySelector('input[type=radio]:checked');
    var coreKey = coreEl ? coreEl.value : '';
    if (habitLabelTaken(label, habit.id)) { alert('You already have that habit.'); return; }
    var clientId = portalData.clientId, oldLabel = habit.label;
    var saveBtn = form.querySelector('[type=submit]'); saveBtn.disabled = true;
    var res = await sb.from('client_habits').update({ label: label, core_key: coreKey }).eq('id', habit.id);
    if (!res.error) res = await renameHabitLogs(clientId, oldLabel, label);
    if (res.error) { saveBtn.disabled = false; alert('Could not save habit: ' + res.error.message); return; }
    if (portalData.clientId !== clientId) return;
    if (oldLabel !== label) {
      portalData.habitLogs[label] = portalData.habitLogs[oldLabel] || {};
      delete portalData.habitLogs[oldLabel];
    }
    habit.label = label; habit.origLabel = label; habit.coreKey = coreKey;
    habitsUi.editing = null;
    renderCoreList(); renderHabitsTab();
  });

  function showHabitAddForm(show){
    $('cpHabitAddForm').hidden = !show;
    $('cpHabitAddBtn').hidden = show;
    $('cpHabitAddInput').value = '';
    $('cpHabitAddCores').innerHTML = habitCorePicker('cpHabitAddCore', '');
    if (show) $('cpHabitAddInput').focus();
  }
  $('cpHabitAddBtn').addEventListener('click', function(){ showHabitAddForm(true); });
  $('cpHabitAddCancel').addEventListener('click', function(){ showHabitAddForm(false); });
  $('cpHabitAddForm').addEventListener('submit', async function(e){
    e.preventDefault();
    if (!portalData) return;
    var label = $('cpHabitAddInput').value.trim(); if (!label) return;
    var coreEl = $('cpHabitAddCores').querySelector('input[type=radio]:checked');
    if (!coreEl) { alert('Pick the core this habit builds.'); return; }
    if (habitLabelTaken(label, null)) { alert('You already have that habit.'); return; }
    var clientId = portalData.clientId;
    var { data, error } = await sb.from('client_habits')
      .insert({ client_id: clientId, label: label, core_key: coreEl.value, done: false, position: portalData.habits.length })
      .select().single();
    if (error) { alert('Could not add habit: ' + error.message); return; }
    if (portalData.clientId !== clientId) return;
    portalData.habits.push({ id:data.id, label:data.label, origLabel:data.label, coreKey:data.core_key||'', done:data.done });
    showHabitAddForm(false);
    renderCoreList(); renderHabitsTab();
  });

  // Start Line "Assignments" card: the client's open and submitted
  // assignments (client_assignments, not to-dos), then any weekly plan
  // tasks (client_tasks) underneath if the coach still uses them.
  function renderTasks(){
    var list = (portalData.assignments || []).filter(function(a){ return !isTodo(a); });
    var active = list.filter(function(a){ return isHwOpen(a) || isHwAwaitingCoach(a); }).sort(sortByDue);
    var h = '';
    active.forEach(function(a){
      var waiting = isHwAwaitingCoach(a);
      var when = waiting ? (isCoachUser ? 'Needs review' : 'Submitted')
        : a.dueDate ? overdueFor(a) || dueText(a)
        : hwStatusDef(a.status).label;
      h += '<div class="cp-task-row cp-plan-hw" data-plan-hw="'+esc(a.id)+'" role="button" tabindex="0">'
        + '<span class="cp-dot" style="background:'+coreColor(a.coreKey)+'"></span>'
        + '<span class="cp-task-label">'+esc(a.title)+'</span>'
        + '<span class="cp-task-meta'+(!waiting && isHwPastDue(a) ? ' is-overdue' : '')+'">'+esc(when)+'</span></div>';
    });
    $('cpPlanAssignments').innerHTML = h;
    var open = active.filter(isHwOpen).length;
    $('cpPlanTitle').textContent = open ? open + ' due' : (active.length ? 'All submitted' : (list.length ? 'All caught up' : 'No assignments yet'));
    $('cpTaskCount').textContent = active.length ? active.length + (active.length === 1 ? ' assignment' : ' assignments') : '';

    var t = '';
    portalData.tasks.forEach(function(task,i){
      var color = task.color || coreColor(task.coreKey);
      t+='<div class="cp-task-row"><button type="button" class="cp-task-check'+(task.done?' is-done':'')+'" data-idx="'+i+'">'+(task.done?'✓':'')+'</button><span class="cp-dot" style="background:'+color+'"></span><span class="cp-task-label'+(task.done?' is-done':'')+'">'+esc(task.label)+'</span><span class="cp-task-meta">'+esc(task.coreKey||'')+'</span></div>';
    });
    $('cpTaskList').innerHTML = t;
    $('cpTaskListLabel').hidden = !t || !h;
  }

  function onPlanHwActivate(e){
    var row = e.target.closest('[data-plan-hw]'); if (!row) return;
    if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault(); e.stopPropagation();
    openHwSheet(row.getAttribute('data-plan-hw'));
  }
  $('cpPlanAssignments').addEventListener('click', onPlanHwActivate);
  $('cpPlanAssignments').addEventListener('keydown', onPlanHwActivate);

  // (Its Start Line card was removed; kept so it can come back.)
  function renderNotesCard(){
    if (!$('cpNoteList')) return;
    var recent = portalData.notes.slice(0,4);
    var h=''; recent.forEach(function(n){ h+='<div class="cp-note-row"><span class="cp-note-label">'+esc(n.label)+'</span><span class="cp-note-meta">'+esc(n.meta)+'</span></div>'; });
    $('cpNoteList').innerHTML = h || '<p class="cp-caption" style="margin:0;">No session notes yet.</p>';
  }

  // ─── Shared helpers: dates, links, uploads, modals ────────────────────
  function parseLocalDate(iso){ return iso ? new Date(iso + 'T00:00:00') : null; }
  function shortDate(d){ return d.toLocaleDateString(undefined, { month:'short', day:'numeric' }); }
  function shortTime(d){ return d.toLocaleTimeString(undefined, { hour:'numeric', minute:'2-digit' }); }
  // "12/1 3:42 PM"
  function slashDateTime(d){ return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + shortTime(d); }
  function longDate(d){ return d.toLocaleDateString(undefined, { weekday:'short', month:'short', day:'numeric', year:'numeric' }); }
  // Check-in dates: "Sunday, 11/29/26".
  function ciDate(d){
    return d.toLocaleDateString('en-US', { weekday:'long' }) + ', ' + (d.getMonth() + 1) + '/' + d.getDate() + '/' + String(d.getFullYear()).slice(-2);
  }
  function todayStart(){ var t = new Date(); t.setHours(0,0,0,0); return t; }

  // ─── Program timeline: onboarding/offboarding dates drive route + week ─
  // The program length picks the route; a week of grace keeps a date that
  // lands a few days past a threshold on the shorter route.
  function parseDay(s){
    if (!s) return null;
    var p = String(s).slice(0, 10).split('-');
    return p.length === 3 ? new Date(+p[0], p[1] - 1, +p[2]) : null;
  }
  function addMonths(d, n){ var c = new Date(d); c.setMonth(c.getMonth() + n); return c; }
  function daysBetween(a, b){ return Math.round((b - a) / 86400000); }

  // ─── Program length quick-picks (12 weeks / 6 months / 9 months) ──────
  // Buttons next to the onboarding date fill in the offboarding date. Each
  // .cp-len group names its start / end inputs by selector; the end input
  // gets the usual input + change events, so the existing save and timeline
  // code runs exactly as if the coach had picked the date by hand.
  var PROGRAM_LENGTHS = { '12w': { weeks: 12, label: '12 weeks' }, '6m': { months: 6, label: '6 months' }, '9m': { months: 9, label: '9 months' } };

  function programEndDate(on, key){
    var len = PROGRAM_LENGTHS[key]; if (!on || !len) return null;
    if (len.weeks) return addDays(on, len.weeks * 7);
    // Clamp to the month's last day (31 Aug + 6 months = 28/29 Feb, not 2 Mar).
    var end = new Date(on.getFullYear(), on.getMonth() + len.months, 1);
    var last = new Date(end.getFullYear(), end.getMonth() + 1, 0).getDate();
    end.setDate(Math.min(on.getDate(), last));
    return end;
  }

  function programLengthChips(){
    return '<div class="cp-len" data-len-start="[data-crm-date=onboard_date]" data-len-end="[data-crm-date=offboard_date]" role="group" aria-label="Program length">'
      + '<span>Program length:</span>'
      + Object.keys(PROGRAM_LENGTHS).map(function(k){
          return '<button type="button" data-len="' + k + '">' + PROGRAM_LENGTHS[k].label + '</button>';
        }).join('')
      + '</div>';
  }

  function lenInputs(group){
    var scope = group.parentNode || document;
    function pick(attr){ var sel = group.getAttribute(attr); return scope.querySelector(sel) || document.querySelector(sel); }
    return { start: pick('data-len-start'), end: pick('data-len-end') };
  }

  // Buttons stay off until there's an onboarding date; the one matching the
  // current offboarding date is highlighted.
  function syncLenGroup(group){
    var io = lenInputs(group); if (!io.start || !io.end) return;
    var on = parseDay(io.start.value);
    group.querySelectorAll('[data-len]').forEach(function(b){
      var end = programEndDate(on, b.getAttribute('data-len'));
      b.disabled = !on || io.start.disabled;
      b.title = end ? 'Offboarding ' + end.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : 'Set the onboarding date first';
      var match = !!end && dayKey(end) === io.end.value;
      b.classList.toggle('is-on', match);
      b.setAttribute('aria-pressed', String(match));
    });
  }
  function syncAllLenGroups(){ document.querySelectorAll('.cp-len').forEach(syncLenGroup); }

  document.addEventListener('click', function(e){
    var b = e.target.closest('.cp-len [data-len]'); if (!b || b.disabled) return;
    var io = lenInputs(b.closest('.cp-len'));
    var end = io.start && io.end && programEndDate(parseDay(io.start.value), b.getAttribute('data-len'));
    if (!end) return;
    var val = dayKey(end);
    if (io.end.value !== val) {
      io.end.value = val;
      io.end.dispatchEvent(new Event('input', { bubbles: true }));
      io.end.dispatchEvent(new Event('change', { bubbles: true }));
    }
    syncAllLenGroups();
  });
  ['input', 'change'].forEach(function(t){
    document.addEventListener(t, function(e){
      if (e.target.matches && e.target.matches('input[type=date]')) syncAllLenGroups();
    });
  });

  function routeForProgram(on, off){
    var end = addDays(off, -7);
    if (end <= addDays(on, 12 * 7)) return 'The 5K';
    if (end <= addMonths(on, 6)) return 'The 10K';
    return 'The Marathon';
  }

  // Pauses (scripts/client_pause.sql). st is the client_status row:
  // { status, paused_at, pauses: [{from, to}] } → days paused between two
  // dates. openToo also counts a pause that's still running.
  function pausedDaysIn(st, from, to, openToo){
    if (!st || !from || !to) return 0;
    var list = (Array.isArray(st.pauses) ? st.pauses : []).slice();
    if (openToo && st.paused_at) list.push({ from: st.paused_at, to: null });
    var n = 0;
    list.forEach(function(p){
      var a = parseDay(p.from), b = p.to ? parseDay(p.to) : to;
      if (!a || !b) return;
      if (a < from) a = from;
      if (b > to) b = to;
      if (b > a) n += daysBetween(a, b);
    });
    return n;
  }

  // Dashboard row (+ client_status row) -> { route, weekNow, weekTotal,
  // startsOn, paused }. Without both dates it falls back to whatever
  // route/week was stored on the row. Paused days don't count: the week
  // stands still while paused, and un-pausing moves the offboarding date
  // later by the pause (client_pause.sql), so the total stays the same.
  function programTimeline(d, st){
    var paused = !!(st && st.status === 'Paused');
    var on = parseDay(d.onboard_date), off = parseDay(d.offboard_date);
    if (!on || !off || off <= on) {
      return { route: d.route || '', weekNow: d.week_now || 0, weekTotal: d.week_total || 0, startsOn: null, paused: paused };
    }
    var donePaused = pausedDaysIn(st, on, off, false);
    var total = Math.max(1, Math.ceil((daysBetween(on, off) - donePaused) / 7));
    var today = todayStart();
    var elapsed = daysBetween(on, today) - pausedDaysIn(st, on, today, true);
    return {
      route: routeForProgram(on, addDays(off, -donePaused)),
      weekNow: elapsed < 0 ? 0 : Math.min(total, Math.floor(elapsed / 7) + 1),
      weekTotal: total,
      startsOn: elapsed < 0 ? on : null,
      paused: paused
    };
  }

  function weekLabel(p){
    if (p.startsOn) return 'Starts ' + shortDate(p.startsOn);
    return (p.paused ? 'Paused · ' : '') + 'Week ' + p.weekNow + ' of ' + p.weekTotal;
  }
  function routeLine(p){ return (p.route || 'No route set yet') + ' · ' + weekLabel(p); }
  function firstWord(s){ return String(s || '').trim().split(/\s+/)[0]; }

  // The dashboard header (client and coach both see it):
  // "The 10K · Week 3 of 12 · Start Dec 3, 2026 ──▸ Finish Jun 3, 2027"
  // The route name is bold and the dates are darker so the line stands out.
  function yearDate(d){ return d.toLocaleDateString(undefined, { month:'short', day:'numeric', year:'numeric' }); }
  function renderRouteHeader(p){
    var on = parseDay(p.onboardDate), off = parseDay(p.offboardDate);
    var html = '<strong class="cp-route-name">' + esc(p.route || 'No route set yet') + '</strong>'
      + ' · ' + esc(weekLabel(p));
    if (on && off) {
      html += ' · Start <span class="cp-route-date">' + esc(yearDate(on)) + '</span>'
        + '<span class="cp-race-arrow" aria-hidden="true"></span>'
        + 'Finish <span class="cp-route-date">' + esc(yearDate(off)) + '</span>';
    }
    $('cpRouteLine').innerHTML = html;
  }

  // client_dashboard columns for a pair of dates. route/week are stored as
  // a snapshot alongside them, but the portal always recomputes on load.
  function timelinePatch(onboard, offboard, st){
    var patch = { onboard_date: onboard || null, offboard_date: offboard || null };
    var p = programTimeline(patch, st);
    if (onboard && offboard && p.weekTotal) {
      patch.route = p.route;
      patch.week_now = p.weekNow;
      patch.week_total = p.weekTotal;
    }
    return patch;
  }

  // Weeks run Monday-Sunday; a check-in counts for the week it was sent in.
  function startOfWeek(d){
    var x = new Date(d); x.setHours(0,0,0,0);
    x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
    return x;
  }

  function fmtBytes(n){
    if (!n) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024*1024) return Math.round(n/1024) + ' KB';
    return (n/1024/1024).toFixed(1) + ' MB';
  }

  // Escapes, then turns bare http(s) URLs into links.
  function linkify(text){
    return esc(text).replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
  }

  // Core tag: the whole bubble takes the core's color (Body green, Mind blue…).
  function coreChip(key){
    if (!key) return '';
    return '<span class="cp-core-tag" style="--core:'+coreColor(key)+'">'+esc(key.charAt(0).toUpperCase()+key.slice(1))+'</span>';
  }

  // Assignments with no core belong to the General core (code letter G).
  function hwCoreChip(key){
    return key ? coreChip(key) : '<span class="cp-todo-general">General</span>';
  }

  function statusPill(label, color){
    return '<span class="cp-status-pill" style="--pill:'+color+'">'+esc(label)+'</span>';
  }

  function setNote(id, msg, isError){
    var el = $(id); if (!el) return;
    el.textContent = msg || '';
    el.classList.toggle('is-error', !!isError);
  }

  function safeFileName(name){
    return (String(name || 'file').replace(/[^\w.\-]+/g, '_').slice(-100)) || 'file';
  }

  async function uploadClientFile(clientId, folder, file, onProgress){
    if (file.size > MAX_UPLOAD_BYTES) throw new Error('"' + file.name + '" is over 50MB.');
    var path = clientId + '/' + folder + '/' + Date.now() + '-' + safeFileName(file.name);
    if (onProgress) {
      await uploadWithProgress(path, file, onProgress);
    } else {
      var { error } = await sb.storage.from(UPLOAD_BUCKET).upload(path, file, { contentType: file.type || undefined });
      if (error) throw new Error('Upload failed for "' + file.name + '": ' + error.message);
    }
    return { name: file.name, path: path, size: file.size, uploaded_at: new Date().toISOString() };
  }

  // supabase-js doesn't report upload progress, so this posts straight to
  // the Storage endpoint with XHR and calls onProgress(bytesSent).
  async function uploadWithProgress(path, file, onProgress){
    var session = null;
    try { session = (await sb.auth.getSession()).data.session; } catch (e) {}
    var url = SUPABASE_URL + '/storage/v1/object/' + UPLOAD_BUCKET + '/' + path.split('/').map(encodeURIComponent).join('/');
    await new Promise(function(resolve, reject){
      var xhr = new XMLHttpRequest();
      xhr.open('POST', url);
      xhr.setRequestHeader('apikey', SUPABASE_KEY);
      xhr.setRequestHeader('Authorization', 'Bearer ' + (session ? session.access_token : SUPABASE_KEY));
      xhr.setRequestHeader('x-upsert', 'false');
      xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
      xhr.upload.onprogress = function(e){ if (e.lengthComputable) onProgress(e.loaded); };
      xhr.onload = function(){
        if (xhr.status >= 200 && xhr.status < 300) { onProgress(file.size); resolve(); return; }
        var msg = xhr.statusText || ('HTTP ' + xhr.status);
        try { var j = JSON.parse(xhr.responseText); msg = j.message || j.error || msg; } catch (e) {}
        reject(new Error('Upload failed for "' + file.name + '": ' + msg));
      };
      xhr.onerror = function(){ reject(new Error('Upload failed for "' + file.name + '": network error')); };
      xhr.send(file);
    });
  }

  function removeStoredFiles(files){
    var paths = (files || []).map(function(f){ return f.path; }).filter(Boolean);
    if (paths.length) sb.storage.from(UPLOAD_BUCKET).remove(paths);
  }

  // Portal uploads live in a private bucket, so they open through a
  // short-lived signed URL. Notion-synced files already carry a url. The
  // tab is opened synchronously so popup blockers allow it.
  function openStoredFile(f){
    if (f.url) { window.open(f.url, '_blank', 'noopener'); return; }
    if (!f.path) return;
    var w = window.open('', '_blank');
    if (w) w.opener = null;
    sb.storage.from(UPLOAD_BUCKET).createSignedUrl(f.path, 3600).then(function(res){
      if (res.error || !res.data) {
        if (w) w.close();
        alert('Could not open file: ' + (res.error ? res.error.message : 'unknown error'));
        return;
      }
      if (w) w.location.href = res.data.signedUrl; else window.location.href = res.data.signedUrl;
    });
  }

  function fileRowsHtml(files, ctx, canRemove, visionBtn){
    return (files || []).map(function(f, i){
      return '<div class="cp-file-row"><span aria-hidden="true">📎</span>'
        + '<button type="button" class="cp-file-open" data-file-ctx="'+esc(ctx)+'" data-file-idx="'+i+'">'+esc(f.name || 'File')+'</button>'
        + (f.size ? '<span class="cp-file-size">'+fmtBytes(f.size)+'</span>' : '')
        + (visionBtn && (filePreviewKind(f) === 'img' || filePreviewKind(f) === 'pdf') ? '<button type="button" class="cp-btn-sm" data-hw-vision="'+i+'">Set as cover photo</button>' : '')
        + (canRemove ? '<button type="button" class="cp-file-remove" data-file-remove-ctx="'+esc(ctx)+'" data-file-idx="'+i+'" aria-label="Remove '+esc(f.name || 'file')+'">×</button>' : '')
        + '</div>'
        + (ctx === 'hw' && filePreviewKind(f) ? '<div class="cp-file-preview cp-file-preview--'+filePreviewKind(f)+'" data-preview-ctx="'+esc(ctx)+'" data-file-idx="'+i+'"></div>' : '');
    }).join('');
  }

  // Images, PDFs and videos render inline under their file row so they can
  // be read without opening a new tab. Private uploads need a signed URL,
  // fetched after render and cached so re-renders don't flicker.
  function filePreviewKind(f){
    var n = String((f && (f.name || f.path || f.url)) || '').toLowerCase().replace(/[?#].*$/, '');
    if (/\.(png|jpe?g|gif|webp|avif|svg)$/.test(n)) return 'img';
    if (/\.pdf$/.test(n)) return 'pdf';
    if (/\.(mp4|webm|mov|m4v)$/.test(n)) return 'video';
    return '';
  }
  var signedUrlCache = {};
  function storedFileUrl(f){
    if (f.url) return Promise.resolve(f.url);
    if (!f.path) return Promise.resolve('');
    var c = signedUrlCache[f.path];
    if (c && c.exp > Date.now()) return Promise.resolve(c.url);
    return sb.storage.from(UPLOAD_BUCKET).createSignedUrl(f.path, 3600).then(function(res){
      if (res.error || !res.data) return '';
      signedUrlCache[f.path] = { url: res.data.signedUrl, exp: Date.now() + 50 * 60 * 1000 };
      return res.data.signedUrl;
    });
  }
  function hydrateFilePreviews(root){
    Array.prototype.forEach.call(root.querySelectorAll('[data-preview-ctx]'), function(slot){
      var f = filesForCtx(slot.getAttribute('data-preview-ctx'))[parseInt(slot.getAttribute('data-file-idx'), 10)];
      if (!f) return;
      var kind = filePreviewKind(f), n = esc(f.name || 'File');
      storedFileUrl(f).then(function(url){
        if (!url || !slot.isConnected) { slot.remove(); return; }
        var u = esc(url);
        if (kind === 'img') slot.innerHTML = '<img src="'+u+'" alt="'+n+'" loading="lazy" />';
        else if (kind === 'pdf') slot.innerHTML = '<iframe src="'+u+'#view=FitH" title="'+n+'" loading="lazy"></iframe>';
        else if (kind === 'video') slot.innerHTML = '<video src="'+u+'" controls playsinline preload="metadata"></video>';
      });
    });
  }

  // ctx: "hw" (open assignment), "ci:<submissionId>:<field>" (check-in
  // history), "ciform:<field>" (files already on a check-in being edited).
  function filesForCtx(ctx){
    var parts = String(ctx).split(':');
    if (parts[0] === 'hw') { var a = currentHw(); return a ? a.files : []; }
    if (parts[0] === 'ci') { var sub = findPreCall(parts[1]); return sub ? (sub[parts[2]] || []) : []; }
    if (parts[0] === 'ciform') { return ciDraft ? (ciDraft.existing[parts[1]] || []) : []; }
    if (parts[0] === 'todo') { var td = (portalData && portalData.assignments || []).filter(function(x){ return x.id === parts[1]; })[0]; return td ? td.files : []; }
    if (parts[0] === 'up') { return uploadsUi.files; }
    return [];
  }

  // Images, PDFs and videos open in the pop-up viewer (shared-file-viewer.js);
  // anything else (docs, sheets…) still opens in a new tab.
  document.addEventListener('click', function(e){
    // Inline previews under a file row open the same file in the viewer.
    var prev = e.target.closest('.cp-file-preview--img[data-preview-ctx]');
    var btn = prev || e.target.closest('.cp-file-open'); if (!btn) return;
    var ctx = btn.getAttribute(prev ? 'data-preview-ctx' : 'data-file-ctx');
    var f = filesForCtx(ctx)[parseInt(btn.getAttribute('data-file-idx'), 10)];
    if (!f) return;
    var kind = filePreviewKind(f);
    if (kind && window.CCFileViewer) window.CCFileViewer.show(f.name, kind, storedFileUrl(f));
    else openStoredFile(f);
  });

  function openModal(id){ $(id).hidden = false; document.body.style.overflow = 'hidden'; }
  function closeModal(id){ $(id).hidden = true; document.body.style.overflow = ''; }

  document.addEventListener('click', function(e){
    var t = e.target.closest('[data-close-modal]'); if (!t) return;
    closeModal(t.getAttribute('data-close-modal'));
  });

  // ─── Homework tab ──────────────────────────────────────────────────────
  var hwOpenId = null;       // assignment shown in the detail sheet
  var hwEditingId = null;    // assignment being edited in the coach form

  function hwStatusDef(key){
    return HW_STATUSES.filter(function(s){ return s.key === key; })[0] || HW_STATUSES[0];
  }

  function isHwOpen(a){ return ['assigned','in_progress','needs_revision','overdue','on_hold'].indexOf(a.status) !== -1; }

  function sortByDue(a, b){
    if (!a.dueDate && !b.dueDate) return 0;
    if (!a.dueDate) return 1;
    if (!b.dueDate) return -1;
    return a.dueDate < b.dueDate ? -1 : (a.dueDate > b.dueDate ? 1 : 0);
  }

  // Open, not on hold, and the due date has passed.
  function isHwPastDue(a){
    return !!a.dueDate && isHwOpen(a) && a.status !== 'on_hold' && parseLocalDate(a.dueDate) < todayStart();
  }

  // "3 days overdue" (worded as on goals), or '' when it isn't past due.
  function overdueFor(a){
    if (!isHwPastDue(a)) return '';
    var days = Math.round((todayStart() - parseLocalDate(a.dueDate)) / 864e5);
    return days + (days === 1 ? ' day' : ' days') + ' overdue';
  }
  // "Due Nov 20", or "Due Nov 20 · 3 days overdue".
  function dueText(a){
    var late = overdueFor(a);
    return 'Due ' + shortDate(parseLocalDate(a.dueDate)) + (late ? ' · ' + late : '');
  }

  // The status pill, plus a red "Overdue" pill when it's past due — so an
  // overdue to-do reads "In progress · Overdue" without the coach having to
  // set the Overdue status by hand.
  function hwStatusPills(a){
    var def = hwStatusDef(a.status);
    var overdueDef = hwStatusDef('overdue');
    return statusPill(def.label, def.color)
      + (a.status !== 'overdue' && isHwPastDue(a) ? statusPill(overdueDef.label, overdueDef.color) : '');
  }

  function dueChip(a){
    if (!a.dueDate) return '';
    return '<span class="cp-due-chip'+(isHwPastDue(a)?' is-overdue':'')+'">'+esc(dueText(a))+'</span>';
  }

  // Assigned, due and submitted each get their own bubble:
  // [Assigned Nov 10, 3:42 PM] [Due Nov 20] [Submitted Nov 18, 9:05 AM].
  function hwDatesChip(a){
    var h = '';
    var at = a.createdAt ? new Date(a.createdAt) : null;
    if (at && !isNaN(at)) h += '<span class="cp-due-chip">'+esc('Assigned ' + shortDate(at) + ', ' + shortTime(at))+'</span>';
    h += dueChip(a);
    var st = a.submittedAt ? new Date(a.submittedAt) : null;
    if (st && !isNaN(st)) h += '<span class="cp-due-chip">'+esc('Submitted ' + shortDate(st) + ', ' + shortTime(st))+'</span>';
    return h;
  }

  // Cards show no preview of the content: just the title, the core (with its
  // component, e.g. "Body · Nutrition") and whether it's an assignment or an
  // article. Opening the card shows the rest.
  function hwCardHtml(a){
    var def = hwStatusDef(a.status);
    var core = a.coreKey ? a.coreKey.charAt(0).toUpperCase() + a.coreKey.slice(1) : '';
    var foot = core
      ? '<span class="cp-core-tag" style="--core:'+coreColor(a.coreKey)+'">'+esc(core + (a.component ? ' · ' + a.component : ''))+'</span>'
      : '<span class="cp-todo-general">'+esc('General' + (a.component ? ' · ' + a.component : ''))+'</span>';
    foot += '<span class="cp-todo-general">'+(hwIsArticle(a) ? 'Article' : 'Assignment')+'</span>';
    if (a.files.length) foot += '<span class="cp-due-chip">📎 '+a.files.length+'</span>';
    if (a.coachFeedback) foot += '<span class="cp-due-chip">💬 Feedback</span>';
    // Coach only: a check bubble that marks it complete (same as "Mark
    // complete" inside the assignment) without opening it.
    var rev = '';
    if (isCoachUser) {
      var on = a.status === 'complete';
      rev = '<button type="button" class="cp-hw-rev'+(on ? ' is-on' : '')+'" data-hw-rev="'+esc(a.id)+'" aria-pressed="'+on+'"'
        + ' title="'+(on ? 'Complete · click to undo' : 'Mark complete')+'"'
        + ' aria-label="Mark '+esc(a.title)+' complete">✓</button>';
    }
    return '<div class="cp-hw-card" role="button" tabindex="0" data-hw-id="'+esc(a.id)+'">'
      + '<div class="cp-hw-card-top"><span class="cp-hw-pills">'+hwStatusPills(a)+'</span><span class="cp-hw-card-right">'+dueChip(a)+rev+'</span></div>'
      + '<p class="cp-hw-card-title">'+esc(a.title)+'</p>'
      + (foot ? '<div class="cp-hw-card-foot">'+foot+'</div>' : '')
      + '</div>';
  }

  // ─── Coach only: their assignment track (B.1, B.2 … per core) ──────────
  // The same strip as the Coach Agenda (checkin-notes/assign.js):
  // each weekly Assignment Library item for a core as a pill coloured by
  // what this client has done with it. Only drawn when isCoachUser (so never
  // for the client, nor in client mode), and the library / waivers are only
  // fetched then too. Assign from the Coach Agenda or + New assignment.
  var TRACK_LETTERS = { body:'B', mind:'M', art:'A', soul:'S', career:'C', life:'L' };
  var TRACK_PICK_KEY = 'cn-assign-core-v1';  // shared with the Coach Agenda's core pick
  var TRACK_RANK = { complete:4, submitted:3, review:3, needs_revision:2, in_progress:2, overdue:2, assigned:1, on_hold:1 };
  var TRACK_LABELS = { assigned:'Assigned', in_progress:'In progress', submitted:'Submitted', review:'In review',
    needs_revision:'Needs revision', overdue:'Overdue', on_hold:'On hold', complete:'Complete' };
  var hwTrack = { loading: false, waivers: {}, picks: {}, sel: null };  // waivers: client_id -> { library_id: true }

  function trackIsOff(i){ return /^(articles?|extra[\s-]*credits?)$/i.test(String(i.category || '').trim()); }
  // Expected (★) = Required in the Assignment Library: the `required` column
  // when set, else every assignment except Articles / Extra Credit. Old
  // "Expected" / "Required" tags still count.
  function trackIsExpected(i){
    if (i.required === true || i.required === false) return i.required;
    return !trackIsOff(i) || (i.tags || []).some(function(t){ return /^(expected|required)$/i.test(String(t).trim()); });
  }
  // The six cores plus General (library items with no core, codes G.1, G.2 …).
  var TRACK_CORES = CORE_DEFS.concat([{ key:'general', label:'General' }]);
  function trackCoreOf(i){ return i.core_key || 'general'; }
  function trackItems(core){
    // Weekly items, plus anything explicitly Required (e.g. a required Article) or tagged so.
    var pinned = function(i){ return i.required === true || (i.required !== false && (i.tags || []).some(function(t){ return /^(expected|required)$/i.test(String(t).trim()); })); };
    return (hwLibrary || []).filter(function(i){ return trackCoreOf(i) === core && ((i.week != null && !trackIsOff(i)) || pinned(i)); })
      .sort(function(a, b){
        var wa = a.week == null ? 999 : a.week, wb = b.week == null ? 999 : b.week;
        return wa - wb || String(a.title).localeCompare(String(b.title));
      });
  }
  // "BN.2 · Title" / "B.2 · Title" / "B2 Title" → "BN.2" / "B.2" (older / Notion-imported homework without a library_id).
  function trackTitleCode(t){
    var m = String(t || '').trim().match(/^[\[(]?\s*([BMASCLGbmasclg][A-Z]?)\s*[.\-]?\s*(\d{1,2})(?![A-Za-z0-9])/);
    return m ? m[1].toUpperCase() + '.' + Number(m[2]) : '';
  }
  function trackRow(item){
    // Titles made before codes had a component letter still say "B.2".
    var code = libCode(item), oldCode = libCode(item, true), best = null;
    (portalData.assignments || []).forEach(function(a){
      var tc = code ? trackTitleCode(a.title) : '';
      var hit = a.libraryId ? a.libraryId === item.id : (tc && (tc === code || tc === oldCode));
      if (hit && (!best || (TRACK_RANK[a.status] || 0) > (TRACK_RANK[best.status] || 0))) best = a;
    });
    return best;
  }
  function trackCore(cid){
    var avail = TRACK_CORES.filter(function(c){ return trackItems(c.key).length; });
    if (!avail.length) return '';
    var picks = {}; try { picks = JSON.parse(localStorage.getItem(TRACK_PICK_KEY) || '{}') || {}; } catch (e) { /* storage off */ }
    if (hwTrack.picks[cid]) picks[cid] = hwTrack.picks[cid];
    if (picks[cid] &&avail.some(function(c){ return c.key === picks[cid]; })) return picks[cid];
    var best = '', most = 0;
    avail.forEach(function(c){
      var n = trackItems(c.key).filter(trackRow).length;
      if (n > most) { most = n; best = c.key; }
    });
    return best || (avail.some(function(c){ return c.key === 'body'; }) ? 'body' : avail[0].key);
  }

  async function loadHwTrack(cid){
    if (hwTrack.loading) return;
    hwTrack.loading = true;
    if (hwLibrary === null) {
      var r = await sb.from('assignment_library').select('*').is('archived_at', null).order('title');
      hwLibrary = r.error ? [] : (r.data || []);
    }
    if (!hwTrack.waivers[cid]) {
      // Optional table (scripts/client_assignment_waivers.sql); without it nothing is waived.
      var w = await sb.from('client_assignment_waivers').select('library_id').eq('client_id', cid);
      var map = {}; (w.data || []).forEach(function(x){ map[x.library_id] = true; });
      hwTrack.waivers[cid] = map;
    }
    hwTrack.loading = false;
    renderHwTrack();  // also picks up a different client opened while this loaded
  }

  function renderHwTrack(){
    var el = $('cpHwTrack');
    if (!isCoachUser || !portalData || !viewingClientId) { el.hidden = true; el.innerHTML = ''; return; }
    var cid = viewingClientId;
    if (hwTrack.selCid !== cid) { hwTrack.sel = null; hwTrack.selCid = cid; }
    el.hidden = false;
    if (hwLibrary === null || !hwTrack.waivers[cid]) {
      el.innerHTML = '<p class="cp-hw-track-note">Loading their assignment track…</p>';
      loadHwTrack(cid);
      return;
    }
    var core = trackCore(cid);
    if (!core) { el.hidden = true; el.innerHTML = ''; return; }
    var wk = portalData.startsOn ? 0 : (portalData.weekNow || 0);
    var waived = hwTrack.waivers[cid] || {};
    var items = trackItems(core);
    var states = items.map(function(i){
      var row = trackRow(i);
      var st = row ? (row.status === 'complete' ? 'done' : (row.status === 'submitted' || row.status === 'review') ? 'review' : 'open') : 'none';
      var off = !!waived[i.id] && st !== 'done';
      if (off) st = 'waived';
      return { item: i, row: row, st: st };
    });
    var exp = states.filter(function(s){ return trackIsExpected(s.item) && s.st !== 'waived'; });
    var expDone = exp.filter(function(s){ return s.st === 'done'; }).length;
    var avail = TRACK_CORES.filter(function(c){ return trackItems(c.key).length; });

    var h ='<div class="cp-hw-track-head"><p class="cp-hw-track-title">Assignment track <span class="cp-hw-track-only">only you see this</span></p>';
    if (avail.length > 1) {
      h += '<span class="cp-hw-track-cores" role="tablist">' + avail.map(function(c){
        return '<button type="button" role="tab" class="cp-hw-track-core' + (c.key === core ? ' is-active' : '') + '" aria-selected="' + (c.key === core) + '" data-track-core="' + c.key + '">' + esc(c.label) + '</button>';
      }).join('') + '</span>';
    }
    h += '<span class="cp-hw-track-sum">' + (exp.length ? '<b>' + expDone + '/' + exp.length + '</b> expected done' : '') + '</span></div>';
    h += '<div class="cp-hw-track-pills">' + states.map(function(s){
      var i = s.item, code = libCode(i);
      var label = code || (String(i.title).length > 16 ? String(i.title).slice(0, 15) + '…' : i.title);
      return '<button type="button" class="cp-hw-track-pill is-' + s.st + (wk && i.week === wk ? ' is-now' : '')
        + (hwTrack.sel === i.id ? ' is-sel' : '') + '" data-track-item="' + esc(i.id) + '" title="' + esc((code ? code + ' · ' : '') + i.title) + '">'
        + (s.st === 'done' ? '✓ ' : '') + esc(label) + (trackIsExpected(i) ? '<span aria-label="expected">★</span>' : '') + '</button>';
    }).join('') + '</div>';
    var sel = states.filter(function(s){ return s.item.id === hwTrack.sel; })[0];
    if (sel) {
      var scode = libCode(sel.item);
      h += '<p class="cp-hw-track-detail">' + (scode ? '<b>' + esc(scode) + '</b> · ' : '') + esc(sel.item.title) + ' — '
        + esc(sel.st === 'waived' ? 'not needed for them' : sel.row ? (TRACK_LABELS[sel.row.status] || sel.row.status) : 'not assigned yet')
        + '</p>'
        + (!sel.row && sel.st !== 'waived' ? '<p class="cp-hw-track-detail"><button type="button" class="cp-btn-sm" data-track-assign="' + esc(sel.item.id) + '">Assign ' + esc(scode || 'it') + ' to them…</button></p>' : '');
    } else {
      h += '<p class="cp-hw-track-note">✓ done · <i class="is-open"></i> assigned · <i class="is-review"></i> sent in · <i class="is-none"></i> not assigned · <s>struck</s> not needed · ★ expected · ring = their week now</p>';
    }
    el.innerHTML = h;
  }

  $('cpHwTrack').addEventListener('click', function(e){
    var c = e.target.closest('[data-track-core]');
    if (c) {
      hwTrack.picks[viewingClientId] = c.getAttribute('data-track-core');
      try {
        var picks = JSON.parse(localStorage.getItem(TRACK_PICK_KEY) || '{}') || {};
        picks[viewingClientId] = c.getAttribute('data-track-core');
        localStorage.setItem(TRACK_PICK_KEY, JSON.stringify(picks));
      } catch (err) { /* storage off: the pick just won't stick */ }
      hwTrack.sel = null; renderHwTrack(); return;
    }
    var asg = e.target.closest('[data-track-assign]');
    if (asg) { openHwFormFromLibrary(asg.getAttribute('data-track-assign')); return; }
    var p = e.target.closest('[data-track-item]');
    if (p) { var id = p.getAttribute('data-track-item'); hwTrack.sel = hwTrack.sel === id ? null : id; renderHwTrack(); }
  });

  // Master assignments (cards with instructions, submission, review) vs
  // general to-dos (kind 'todo': a one-line checklist item).
  function isTodo(a){ return a.kind === 'todo'; }
  function hwAssignments(){ return (portalData.assignments || []).filter(function(a){ return !isTodo(a); }); }
  function hwTodos(){ return (portalData.assignments || []).filter(isTodo); }

  // To-dos that belong to a goal stay out of the main list: they sit folded
  // under "Goal to-dos" on the To Do List tab, and inside their goal.
  function isGoalTodo(t){ return !!(t.goalId && goalById(t.goalId)); }
  function hwMainTodos(){ return hwTodos().filter(function(t){ return !isGoalTodo(t); }); }
  function hwGoalTodos(){ return hwTodos().filter(isGoalTodo); }
  function todoIsOpen(t){ return t.status !== 'complete'; }

  function renderHomeworkTab(){
    if (!portalData) return;
    var list = hwAssignments();
    var todos = hwTodos();
    $('cpHwAddBtn').hidden = !isCoachUser;
    $('cpTodoAddBtn').hidden = !isCoachUser || !$('cpTodoAddForm').hidden;

    var open = list.filter(isHwOpen).sort(sortByDue);
    var submitted = list.filter(isHwAwaitingCoach).sort(sortByDue);
    var complete = list.filter(function(a){ return a.status === 'complete'; });
    var mainTodos = hwMainTodos();
    var todosLeft = mainTodos.filter(todoIsOpen).length;
    var goalTodosLeft = hwGoalTodos().filter(todoIsOpen).length;

    var sum = [];
    if (mainTodos.length) sum.push(todosLeft + ' of ' + mainTodos.length + ' to-dos left');
    if (goalTodosLeft) sum.push(goalTodosLeft + ' goal to-do' + (goalTodosLeft === 1 ? '' : 's'));
    if (list.length) sum.push(open.length + ' open · ' + submitted.length + ' submitted · ' + complete.length + ' complete');
    var runsLeft = runsDueCount();
    if (runsLeft) sum.unshift(runsLeft + ' run' + (runsLeft === 1 ? '' : 's') + ' to log');
    $('cpHwSummary').textContent = sum.join(' · ');
    setBadge('cpTabBadgeHomework', isCoachUser ? submitted.length : open.length + todosLeft + runsLeft);
    renderHwTrack();
    renderRunsDue();
    loadRunsDue();
    renderTodoList();

    var groups = [
      { label: isCoachUser ? 'Assignments · client is working on' : 'Assignments to do', items: open },
      { label: isCoachUser ? 'Waiting on your review' : 'Submitted · waiting on your coach', items: submitted }
    ];
    var h = '';
    if (!list.length && !todos.length && !runsLeft) {
      h = '<div class="cp-goal-empty">' + (isCoachUser ? 'Nothing assigned yet — add a quick “To-do” or a full “New assignment”.' : 'Nothing to do yet. Your coach will add to-dos and assignments here.') + '</div>';
    }
    groups.forEach(function(g){
      if (!g.items.length) return;
      h += '<p class="cp-goals-section-label">'+esc(g.label)+'</p><div class="cp-hw-grid">' + g.items.map(hwCardHtml).join('') + '</div>';
    });
    // Completed assignments stay folded away behind one line until asked for.
    if (complete.length) {
      complete.sort(function(a, b){ return sortByDue(b, a); });
      var showDone = hwPref('assignments');
      h += '<button type="button" class="cp-hw-done-toggle" data-hw-done-toggle aria-expanded="'+showDone+'">'
        + '<span class="cp-hw-done-caret" aria-hidden="true">'+(showDone ? '▾' : '▸')+'</span>'
        + (showDone ? 'Hide' : 'Show') + ' ' + complete.length + ' completed assignment' + (complete.length === 1 ? '' : 's')
        + '</button>';
      if (showDone) h += '<div class="cp-hw-grid cp-hw-grid-done">' + complete.map(hwCardHtml).join('') + '</div>';
    }
    $('cpHwGroups').innerHTML = h;
    renderHomeworkCard();
  }

  // Start Line "To Do List" card: only the quick to-dos, as a checklist —
  // a tick box, the core's color dot and the to-do. Ticking one checks it
  // off in place (struck through) for the rest of the visit, so it reads
  // like crossing things off a list. (Assignments have their own card,
  // rendered by renderTasks.)
  var CARD_TODO_MAX = 5;
  var cardTodoTicked = {}; // to-do id → ticked on the card this visit
  var cardTodoFor = null;
  function renderHomeworkCard(){
    if (cardTodoFor !== viewingClientId) { cardTodoTicked = {}; cardTodoFor = viewingClientId; }
    var todos = hwMainTodos();
    var goalLeft = hwGoalTodos().filter(todoIsOpen).length;
    var open = todos.filter(todoIsOpen).sort(sortByDue);
    var ticked = todos.filter(function(t){ return t.status === 'complete' && cardTodoTicked[t.id]; });
    $('cpHwCardTitle').textContent = open.length
      ? open.length + ' to-do' + (open.length === 1 ? '' : 's') + ' left'
      : (todos.length ? 'All caught up' : (goalLeft ? 'Goal to-dos only' : 'Nothing to do yet'));
    $('cpHwCardMeta').textContent = ticked.length ? ticked.length + ' checked off' : '';
    var canCheck = isOwnPortal() || isCoachUser;
    var shown = open.slice(0, CARD_TODO_MAX), more = open.length - shown.length;
    var rows = shown.concat(ticked).map(function(t){
      var done = t.status === 'complete';
      var late = !done && isHwPastDue(t);
      var meta = !done && t.dueDate ? overdueFor(t) || dueText(t) : '';
      var core = CORE_DEFS.filter(function(c){ return c.key === t.coreKey; })[0];
      return '<li class="cp-cl-row' + (done ? ' is-done' : '') + '">'
        + '<button type="button" class="cp-cl-check" data-card-todo="'+esc(t.id)+'" role="checkbox" aria-checked="'+done+'" aria-label="'+(done ? 'Not done: ' : 'Done: ')+esc(t.title)+'"'+(canCheck ? '' : ' disabled')+'>'
        + '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>'
        + '<span class="cp-dot cp-cl-dot" style="background:' + (core ? core.color : 'rgba(7,31,53,.25)') + '" title="' + esc(core ? core.label : 'General') + '" aria-hidden="true"></span>'
        + '<span class="cp-cl-text"><span class="cp-cl-label">'+esc(t.title)+'</span>'
        + (meta ? '<span class="cp-cl-meta'+(late ? ' is-overdue' : '')+'">'+esc(meta)+'</span>' : '')
        + '</span></li>';
    }).join('');
    var h = rows ? '<ul class="cp-cl-list">' + rows + '</ul>' : '';
    if (more > 0) h += '<p class="cp-cl-more">+ ' + more + ' more</p>';
    if (goalLeft) h += '<p class="cp-cl-more">' + goalLeft + ' goal to-do' + (goalLeft === 1 ? '' : 's') + ' left</p>';
    $('cpHwCardList').innerHTML = h;
    renderTasks();
  }

  // Ticking a to-do on the Start Line card checks it off without leaving the
  // card; ticking one checked off this visit un-checks it.
  $('cpHwCardList').addEventListener('click', async function(e){
    var check = e.target.closest('[data-card-todo]'); if (!check) return;
    e.stopPropagation();
    if (check.disabled || !portalData) return;
    var t = findTodo(check.getAttribute('data-card-todo')); if (!t) return;
    var prev = t.status;
    var next = prev === 'complete' ? 'assigned' : 'complete';
    t.status = next;
    if (next === 'complete') cardTodoTicked[t.id] = true;
    renderHomeworkTab();
    var r = await sb.from('client_assignments').update({ status: next }).eq('id', t.id).select().single();
    if (r.error) { t.status = prev; renderHomeworkTab(); alert('Could not update the to-do: ' + r.error.message); return; }
    replaceAssignment(r.data); renderHomeworkTab();
    if (next === 'complete' && t.goalId) goalAutoStart(goalById(t.goalId));
  });

  // The check bubble on an assignment card: complete (and reviewed), or, when
  // it's already complete, back to the status it had before.
  var hwBeforeDone = {}; // assignment id → { status, reviewed_at } when ticked this visit
  async function toggleHwComplete(btn){
    var id = btn.getAttribute('data-hw-rev');
    var a = (portalData.assignments || []).filter(function(x){ return x.id === id; })[0];
    if (!a || !isCoachUser || btn.disabled) return;
    var done = a.status !== 'complete';
    var before = { status: a.status, reviewed_at: a.reviewedAt || null };
    var row = done
      ? { status: 'complete', reviewed_at: new Date().toISOString() }
      : hwBeforeDone[id] || { status: a.submittedAt ? 'submitted' : 'assigned', reviewed_at: null };
    function paint(on){ btn.classList.toggle('is-on', on); btn.setAttribute('aria-pressed', String(on)); }
    btn.disabled = true;
    paint(done);
    var r = await sb.from('client_assignments').update(row).eq('id', id).select().single();
    if (r.error) {
      btn.disabled = false;
      paint(!done);
      alert('Could not ' + (done ? 'mark it complete' : 'reopen it') + ': ' + r.error.message);
      return;
    }
    if (done) hwBeforeDone[id] = before; else delete hwBeforeDone[id];
    if (!portalData) return;
    replaceAssignment(r.data); renderHomeworkTab();
  }

  function onHwCardActivate(e){
    var revBtn = e.target.closest('[data-hw-rev]');
    if (revBtn) {
      if (e.type === 'click') { e.preventDefault(); toggleHwComplete(revBtn); }
      return;   // Enter / Space on the bubble clicks it; don't open the card
    }
    if (e.type === 'click' && e.target.closest('[data-hw-done-toggle]')) {
      setHwPref('assignments', !hwPref('assignments')); renderHomeworkTab(); return;
    }
    var card = e.target.closest('[data-hw-id]'); if (!card) return;
    if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    openHwSheet(card.getAttribute('data-hw-id'));
  }
  $('cpHwGroups').addEventListener('click', onHwCardActivate);
  $('cpHwGroups').addEventListener('keydown', onHwCardActivate);

  // ─── General to-dos ────────────────────────────────────────────────────
  // Quick one-liners ("Read 10 pages") with an optional core and due date,
  // stored in client_assignments with kind 'todo' (scripts/client_todos.sql).
  // The client ticks them off. The coach can turn one into a habit: the
  // to-do is marked complete and a client_habits row is added in its core.
  var todoUi = { busy: {}, editingId: null, turnInId: null, turnInDraft: null };

  // Whether completed to-dos / assignments are shown. Hidden by default and
  // remembered on this device (per viewer), so finished work doesn't crowd
  // the list.
  var HW_PREF_KEY = 'cp.hw.showDone';
  var hwPrefs = (function(){ try { return JSON.parse(localStorage.getItem(HW_PREF_KEY) || '{}') || {}; } catch (e) { return {}; } })();
  function hwPref(k){ return !!hwPrefs[k]; }
  function setHwPref(k, v){
    hwPrefs[k] = !!v;
    try { localStorage.setItem(HW_PREF_KEY, JSON.stringify(hwPrefs)); } catch (e) {}
  }

  function todoHabit(t){
    return t.habitId ? (portalData.habits || []).filter(function(h){ return String(h.id) === String(t.habitId); })[0] || null : null;
  }

  function todoRowHtml(t, inGoal){
    var done = t.status === 'complete';
    var canCheck = isOwnPortal() || isCoachUser;
    var habit = todoHabit(t);
    var busy = !!todoUi.busy[t.id];
    var tags = (t.coreKey ? coreChip(t.coreKey) : '<span class="cp-todo-general">General</span>')
      + (t.dueDate && !done ? dueChip(t) : '')
      + (habit ? '<span class="cp-todo-habit-tag" title="Now tracked on the Habits tab">↻ Now a habit</span>' : '');
    var tGoal = !inGoal && t.goalId ? goalById(t.goalId) : null;
    if (tGoal) tags += '<button type="button" class="cp-todo-goal-tag" data-todo-goal="'+esc(tGoal.id)+'" title="Part of this goal — open it on the Goals tab">🎯 '+esc(tGoal.title)+'</button>';
    var actions = '';
    if (isCoachUser) {
      if (!habit) actions += '<button type="button" class="cp-todo-habit-btn" data-todo-habit="'+esc(t.id)+'"'+(busy?' disabled':'')+' title="Marks this to-do complete and adds it to the client’s habits">'+(busy ? 'Saving…' : 'Make it a habit')+'</button>';
      actions += '<button type="button" class="cp-todo-edit" data-todo-edit="'+esc(t.id)+'" aria-label="Edit to-do: '+esc(t.title)+'" title="Edit">✎</button>';
      actions += '<button type="button" class="cp-todo-del" data-todo-del="'+esc(t.id)+'" aria-label="Delete to-do: '+esc(t.title)+'">×</button>';
    }
    var turnedIn = !!(t.clientNote || t.files.length);
    if (turnedIn) tags += '<span class="cp-todo-turned" title="Something was turned in">📎 Turned in</span>';
    var tiOpen = todoUi.turnInId === t.id;
    var tiBtn = canCheck ? '<button type="button" class="cp-todo-turnin-btn" data-todo-turnin="'+esc(t.id)+'" aria-expanded="'+tiOpen+'">'+(tiOpen ? 'Close' : (turnedIn ? 'Edit' : 'Turn in'))+'</button>' : '';
    // Once something's handed in, show it right under the to-do (links clickable).
    var answer = turnedIn && !tiOpen
      ? '<div class="cp-todo-answer">'
        + (t.clientNote ? '<div class="cp-todo-answer-text">'+linkify(t.clientNote)+'</div>' : '')
        + (t.files.length ? '<div class="cp-file-list">'+fileRowsHtml(t.files, 'todo:'+t.id, false)+'</div>' : '')
        + '</div>'
      : '';
    return '<div class="cp-todo-item'+(tiOpen ? ' is-open' : '')+'"><div class="cp-todo-row'+(done ? ' is-done' : '')+(todoUi.editingId === t.id ? ' is-editing' : '')+'">'
      + '<button type="button" class="cp-task-check'+(done ? ' is-done' : '')+'" data-todo-check="'+esc(t.id)+'" role="checkbox" aria-checked="'+done+'" aria-label="'+esc(t.title)+'"'+(canCheck && !busy ? '' : ' disabled')+'>'+(done ? '✓' : '')+'</button>'
      + '<span class="cp-todo-label">'+esc(t.title)+'</span>'
      + '<span class="cp-todo-tags">'+tags+'</span>'
      + '<span class="cp-todo-actions">'+tiBtn+actions+'</span>'
      + '</div>'
      + (tiOpen ? todoTurnInHtml(t) : answer)
      + '</div>';
  }

  // ─── To-do turn-in ─────────────────────────────────────────────────────
  // Any to-do can have something handed in with it: a written answer, a link
  // or files. It's saved on the to-do's own row (client_note + files, the
  // same columns assignments use) in the client-uploads bucket under
  // <client>/todos/<todo id>/. "Turn in" also ticks the to-do off.
  function todoTurnInHtml(t){
    var own = isOwnPortal();
    var canEdit = own || isCoachUser;
    var draft = todoUi.turnInDraft != null ? todoUi.turnInDraft : t.clientNote;
    var h = '<div class="cp-todo-turnin" data-turnin-for="'+esc(t.id)+'">';
    if (canEdit) {
      h += '<label class="cp-todo-turnin-label" for="cpTodoTiNote">'+(own ? 'Your answer, notes or a link' : 'Client’s answer, notes or a link')+'</label>'
        + '<textarea class="cp-textarea cp-todo-turnin-text" id="cpTodoTiNote" placeholder="Type here, or paste a link (Google Doc, Drive, video…)">'+esc(draft)+'</textarea>';
    } else if (t.clientNote) {
      h += '<div class="cp-hw-instructions" style="font-size:15px;">'+linkify(t.clientNote)+'</div>';
    }
    h += '<div class="cp-file-list">'+fileRowsHtml(t.files, 'todo:'+t.id, canEdit)+'</div>';
    if (canEdit) {
      h += '<div class="cp-btn-row" style="margin-top:10px;">'
        + '<button type="button" class="cp-btn-sm" data-todo-ti="upload">+ Add files</button>'
        + '<button type="button" class="cp-btn-sm" data-todo-ti="save">Save</button>'
        + (t.status !== 'complete' ? '<button type="button" class="cp-btn-sm cp-btn-sm--primary" data-todo-ti="turnin">Turn in &amp; check off</button>' : '')
        + '<span class="cp-save-note" id="cpTodoTiNoteMsg">'+(t.submittedAt ? 'Turned in '+esc(shortDate(new Date(t.submittedAt))) : 'Files up to 50MB each')+'</span></div>';
    }
    return h + '</div>';
  }

  // Keep what's typed across re-renders (ticking another to-do, uploads).
  $('cpTodoList').addEventListener('input', function(e){
    if (e.target.id === 'cpTodoTiNote') todoUi.turnInDraft = e.target.value;
  });

  var todoTiInput = document.createElement('input');
  todoTiInput.type = 'file'; todoTiInput.multiple = true; todoTiInput.hidden = true;
  document.body.appendChild(todoTiInput);

  async function saveTodoTurnIn(t, patch){
    var clientId = viewingClientId;
    setNote('cpTodoTiNoteMsg', 'Saving…');
    var r = await sb.from('client_assignments').update(patch).eq('id', t.id).select().single();
    if (r.error) { setNote('cpTodoTiNoteMsg', 'Could not save: ' + r.error.message, true); return false; }
    if (viewingClientId !== clientId) return false;
    replaceAssignment(r.data);
    return true;
  }

  todoTiInput.addEventListener('change', async function(){
    var files = Array.prototype.slice.call(this.files || []);
    this.value = '';
    var t = todoUi.turnInId && findTodo(todoUi.turnInId);
    if (!t || !files.length || !viewingClientId) return;
    var clientId = viewingClientId, uploaded = [], failure = null;
    if ($('cpTodoTiNote')) todoUi.turnInDraft = $('cpTodoTiNote').value;
    setNote('cpTodoTiNoteMsg', 'Uploading ' + files.length + ' file' + (files.length === 1 ? '' : 's') + '…');
    for (var i = 0; i < files.length; i++) {
      try { uploaded.push(await uploadClientFile(clientId, 'todos/' + t.id, files[i])); }
      catch (err) { failure = err; }
    }
    if (uploaded.length && !(await saveTodoTurnIn(t, { files: t.files.concat(uploaded) }))) removeStoredFiles(uploaded);
    renderHomeworkTab();
    if (failure) setNote('cpTodoTiNoteMsg', failure.message, true);
    else if (uploaded.length) setNote('cpTodoTiNoteMsg', 'Uploaded — press “Turn in” when you’re done.');
  });

  function renderTodoList(){
    // Editing a to-do that's no longer here (e.g. switched client): close the form.
    if (todoUi.editingId && !findTodo(todoUi.editingId)) { showTodoAddForm(false); return; }
    var h = '', main = hwMainTodos(), forGoals = hwGoalTodos();
    var row = function(t){ return todoRowHtml(t); };
    var goalRow = function(t){ return todoRowHtml(t, true); };
    var moreBtn = function(pref, n){
      return '<button type="button" class="cp-todo-more" data-todo-more="'+pref+'" aria-expanded="'+hwPref(pref)+'">'
        + (hwPref(pref) ? 'Hide completed' : 'Show ' + n + ' completed') + '</button>';
    };
    if (main.length) {
      var open = main.filter(todoIsOpen).sort(sortByDue);
      var done = main.filter(function(t){ return !todoIsOpen(t); });
      h += '<p class="cp-goals-section-label">To-dos</p><div class="cp-todo-list">' + open.map(row).join('');
      if (!open.length) h += '<div class="cp-todo-row"><span class="cp-todo-label" style="color:rgba(7,31,53,.45);font-weight:600;">All done.</span></div>';
      if (hwPref('todos')) h += done.map(row).join('');
      if (done.length) h += moreBtn('todos', done.length);
      h += '</div>';
    }
    // Goal to-dos: one folded line, opening to a short list per goal.
    if (forGoals.length) {
      var unfolded = hwPref('goalTodos'), showDone = hwPref('goalTodosDone');
      var left = forGoals.filter(todoIsOpen), late = left.filter(isHwPastDue).length;
      var doneN = forGoals.length - left.length;
      h += '<button type="button" class="cp-hw-done-toggle cp-todo-goals-toggle" data-todo-goals-toggle aria-expanded="'+unfolded+'">'
        + '<span class="cp-hw-done-caret" aria-hidden="true">'+(unfolded ? '▾' : '▸')+'</span>🎯 Goal to-dos · '
        + (left.length ? left.length + ' left' : 'all done')
        + (late ? '<span class="cp-todo-goals-late">' + late + ' overdue</span>' : '') + '</button>';
      if (unfolded) {
        h += '<div class="cp-todo-list">';
        (portalData.goals || []).slice().sort(goalByDate).forEach(function(g){
          var mine = goalTodos(g);
          var show = mine.filter(todoIsOpen).concat(showDone ? mine.filter(function(t){ return !todoIsOpen(t); }) : []);
          if (!show.length) return;
          h += '<div class="cp-todo-goal-group"><button type="button" class="cp-todo-goal-tag" data-todo-goal="'+esc(g.id)+'" title="Open this goal on the Goals tab">🎯 '+esc(g.title)+'</button>'
            + show.map(goalRow).join('') + '</div>';
        });
        if (doneN) h += moreBtn('goalTodosDone', doneN);
        h += '</div>';
      }
    }
    $('cpTodoList').innerHTML = h;
  }

  // ─── Runs to log (race plan) ──────────────────────────────────────────
  // A run from the client's race plan (client_race_plans) that's today, or
  // was missed in the last week, and isn't checked off or skipped sits at the
  // top of the To Do List until it's dealt with: Done, Move (to another day
  // this week) or Skip (it stays skipped; later runs adjust). It writes plan.log the
  // same way the Body page's Cardio tab does (shared-race-log.js), so both
  // pages always agree.
  var RUNS_LOOKBACK = 6; // days back a missed run still shows here
  var runsUi = { forId: null, row: null, loading: false, loadedAt: 0, moving: null, msg: '', saving: false };

  function runsDayOff(row){
    var s = new Date(row.start_date + 'T00:00:00'), t = new Date(); t.setHours(0, 0, 0, 0);
    return Math.round((t - s) / 86400000);
  }
  function runsDate(row, o){ var d = new Date(row.start_date + 'T00:00:00'); d.setDate(d.getDate() + o); return d; }
  function runsLongDate(row, o){ return runsDate(row, o).toLocaleDateString(undefined, { weekday:'short', month:'short', day:'numeric' }); }
  function runsLog(plan){ return (plan.log && typeof plan.log === 'object' && !Array.isArray(plan.log)) ? plan.log : {}; }
  function runsState(row){
    if (!row || !row.plan || !row.plan.weeks || !row.start_date || !window.CCRaceLog) return null;
    var RL = CCRaceLog.create(row.plan), log = JSON.parse(JSON.stringify(runsLog(row.plan)));
    return { RL: RL, log: log, d: RL.derive(log), todayOff: runsDayOff(row) };
  }
  function runsDueList(x){
    if (!x) return [];
    return x.d.items.filter(function(it){
      return it.run && !it.replaced && !it.status && it.pos <= x.todayOff && it.pos >= x.todayOff - RUNS_LOOKBACK;
    }).sort(function(a, b){ return a.pos - b.pos; });
  }
  function runsDueCount(){ return runsUi && runsUi.forId === viewingClientId ? runsDueList(runsState(runsUi.row)).length : 0; }
  // Days this week, from today on, a run can move to (the Body page's rule).
  function runsMoveDays(x, it){
    var out = [];
    for (var c = Math.max(it.wi * 7, x.todayOff); c <= it.wi * 7 + 6; c++) {
      if (c === it.pos || c >= x.d.raceOff) continue;
      var there = x.d.items.filter(function(y){ return y.run && y.pos === c && y !== it && !y.makeup && y.status !== 'skip'; })[0];
      out.push({ c: c, there: there });
    }
    return out;
  }

  async function loadRunsDue(force){
    var cid = viewingClientId;
    if (!cid || !runsUi) return;
    if (runsUi.forId === cid && (runsUi.loading || (!force && Date.now() - runsUi.loadedAt < 60000))) return;
    if (runsUi.forId !== cid) { runsUi.row = null; runsUi.moving = null; runsUi.msg = ''; }
    runsUi.forId = cid; runsUi.loading = true;
    var r = await sb.from('client_race_plans').select('client_id, start_date, plan').eq('client_id', cid).maybeSingle();
    if (runsUi.forId !== cid) return;
    runsUi.loading = false; runsUi.loadedAt = Date.now();
    runsUi.row = r.error ? null : r.data; // no table / no plan: nothing shows
    if (viewingClientId === cid) renderHomeworkTab();
  }

  function runRowHtml(it, x, canAct){
    var row = runsUi.row, late = it.pos < x.todayOff;
    var label = it.label + (it.makeup ? ' (make-up)' : '') + (it.distLabel ? ' · ' + it.distLabel : '');
    var tags = '<span class="cp-run-tag" style="--c:' + esc(it.color || '#2a9df0') + '">Race plan</span>'
      + '<span class="cp-run-when' + (late ? ' is-late' : '') + '">' + (late ? 'Missed · ' : 'Today · ') + esc(runsLongDate(row, it.pos)) + '</span>';
    var acts = '';
    if (canAct) {
      var dis = runsUi.saving ? ' disabled' : '';
      if (runsUi.moving === it.key) {
        var opts = '<option value="">Move to…</option>' + runsMoveDays(x, it).map(function(m){
          return '<option value="' + m.c + '">' + esc(runsLongDate(row, m.c)) + (m.c === it.o0 ? ' (planned day)' : m.there ? ' · swap with ' + esc(m.there.label.toLowerCase()) : '') + '</option>';
        }).join('');
        acts = '<select class="cp-run-move" data-run-move="' + esc(it.key) + '" aria-label="Move this run to"' + dis + '>' + opts + '</select>'
          + '<button type="button" class="cp-todo-habit-btn" data-run-act="cancel">Cancel</button>';
      } else {
        if (it.type !== 'race' && !it.makeup && runsMoveDays(x, it).length) acts += '<button type="button" class="cp-todo-habit-btn" data-run-act="move" data-run-key="' + esc(it.key) + '"' + dis + '>Move</button>';
        if (it.type !== 'race') acts += '<button type="button" class="cp-todo-habit-btn" data-run-act="skip" data-run-key="' + esc(it.key) + '"' + dis + '>Skip</button>';
      }
    }
    return '<div class="cp-todo-row cp-run-row">'
      + '<button type="button" class="cp-task-check" data-run-act="done" data-run-key="' + esc(it.key) + '" role="checkbox" aria-checked="false" aria-label="Done: ' + esc(label) + '"' + (canAct && !runsUi.saving ? '' : ' disabled') + '></button>'
      + '<span class="cp-todo-label">' + esc(label) + (it.note ? '<span class="cp-run-note">' + esc(it.note) + '</span>' : '') + '</span>'
      + '<span class="cp-todo-tags">' + tags + '</span>'
      + '<span class="cp-todo-actions">' + acts + '</span></div>';
  }

  function renderRunsDue(){
    var el = $('cpRunsDue');
    if (!runsUi) return;
    var x = runsUi.forId === viewingClientId ? runsState(runsUi.row) : null;
    var due = runsDueList(x);
    if (!x || (!due.length && !runsUi.msg)) { el.innerHTML = ''; return; }
    var canAct = isOwnPortal() || isCoachUser;
    var h = '<div class="cp-run-head"><p class="cp-goals-section-label">Runs to log</p>'
      + '<a class="cp-run-plan-link" href="' + esc(coreHref('body', viewingClientId)) + '#fitness/cardio">Race plan →</a></div>';
    if (runsUi.msg) h += '<p class="cp-run-msg" role="status">' + esc(runsUi.msg) + '</p>';
    if (due.length) h += '<div class="cp-todo-list cp-run-list">' + due.map(function(it){ return runRowHtml(it, x, canAct); }).join('') + '</div>';
    el.innerHTML = h;
  }

  // Done / Move / Skip, written against the latest saved plan so an edit made
  // on the Body page in the meantime isn't lost.
  async function runAct(kind, key, value){
    var cid = viewingClientId;
    if (!cid || runsUi.saving) return;
    runsUi.saving = true; runsUi.moving = null; renderRunsDue();
    var r = await sb.from('client_race_plans').select('client_id, start_date, plan').eq('client_id', cid).maybeSingle();
    var x = !r.error && runsState(r.data);
    var it = x && x.d.items.filter(function(y){ return y.key === key; })[0];
    if (!it) { runsUi.saving = false; runsUi.msg = 'Couldn’t find that run. Refresh and try again.'; renderRunsDue(); return; }
    var row = r.data, log = x.log, e = log[key] = log[key] || {}, msg = '', when = runsLongDate(row, it.pos);
    if (kind === 'done') {
      e.done = true;
      msg = it.label + ' on ' + when + ' checked off.';
    } else if (kind === 'move') {
      var t = +value;
      e.to = t === it.o0 ? null : t;
      var other = x.d.items.filter(function(y){ return y.run && y !== it && y.pos === t && !y.makeup && y.status !== 'skip'; })[0];
      msg = it.label + ' moved to ' + runsLongDate(row, t) + (other ? '; the ' + other.label.toLowerCase() + ' moved to ' + runsLongDate(row, it.pos) : '') + '.';
    } else if (kind === 'skip') {
      // A skip is a skip: the run doesn't move to another day. The runs after it adjust (derive).
      e.dist = null; e.done = null; e.makeup = null; e.skip = true;
      var after = x.RL.derive(log).byKey;
      var adjusted = x.d.items.some(function(y){ return y.pos >= x.todayOff && after[y.key] && after[y.key].distLabel !== y.distLabel; });
      msg = it.label + ' on ' + when + ' skipped.' + (adjusted ? ' The runs ahead were adjusted; see your race plan.' : '');
    }
    Object.keys(e).forEach(function(f){ if (e[f] == null || e[f] === false) delete e[f]; });
    if (!Object.keys(e).length) delete log[key];
    var next = Object.assign({}, row.plan, { log: log });
    var u = await sb.from('client_race_plans').update({ plan: next, updated_by: currentUser && currentUser.id }).eq('client_id', cid);
    if (runsUi.forId !== cid) return;
    runsUi.saving = false;
    if (u.error) { runsUi.msg = 'Couldn’t save that. Try again.'; renderRunsDue(); return; }
    runsUi.row = Object.assign({}, row, { plan: next });
    runsUi.msg = msg;
    renderHomeworkTab();
  }

  $('cpRunsDue').addEventListener('click', function(e){
    var b = e.target.closest('[data-run-act]');
    if (!b || b.disabled) return;
    var kind = b.getAttribute('data-run-act'), key = b.getAttribute('data-run-key');
    if (kind === 'move') { runsUi.moving = key; renderRunsDue(); var s = $('cpRunsDue').querySelector('.cp-run-move'); if (s) s.focus(); return; }
    if (kind === 'cancel') { runsUi.moving = null; renderRunsDue(); return; }
    runAct(kind, key);
  });
  $('cpRunsDue').addEventListener('change', function(e){
    var s = e.target.closest('.cp-run-move');
    if (s && s.value !== '') runAct('move', s.getAttribute('data-run-move'), s.value);
  });

  function findTodo(id){ return hwTodos().filter(function(t){ return t.id === id; })[0] || null; }

  function replaceAssignment(row){
    var m = mapAssignment(row);
    portalData.assignments = portalData.assignments.map(function(x){ return x.id === m.id ? m : x; });
    return m;
  }

  async function makeTodoHabit(t){
    var clientId = viewingClientId;
    var label = t.title.trim().slice(0, 120);
    var existing = (portalData.habits || []).filter(function(h){ return h.label.toLowerCase() === label.toLowerCase(); })[0];
    var habit = existing;
    if (!habit) {
      var ins = await sb.from('client_habits')
        .insert({ client_id: clientId, label: label, core_key: t.coreKey || '', done: false, position: portalData.habits.length })
        .select().single();
      if (ins.error) throw new Error('Could not add the habit: ' + ins.error.message);
      habit = { id:ins.data.id, label:ins.data.label, origLabel:ins.data.label, coreKey:ins.data.core_key||'', done:ins.data.done };
    }
    var patch = { habit_id: habit.id };
    if (t.status !== 'complete') patch.status = 'complete';
    var up = await sb.from('client_assignments').update(patch).eq('id', t.id).select().single();
    if (up.error) {
      if (!existing) await sb.from('client_habits').delete().eq('id', habit.id);
      throw new Error('Could not update the to-do: ' + up.error.message);
    }
    if (viewingClientId !== clientId) return;
    if (!existing) portalData.habits.push(habit);
    replaceAssignment(up.data);
    renderCoreList(); renderHabitsTab();
  }

  $('cpTodoList').addEventListener('click', async function(e){
    if (!portalData) return;
    var fold = e.target.closest('[data-todo-more], [data-todo-goals-toggle]');
    if (fold) {
      var pref = fold.getAttribute('data-todo-more') || 'goalTodos';
      setHwPref(pref, !hwPref(pref)); renderTodoList(); return;
    }

    var tib = e.target.closest('[data-todo-turnin]');
    if (tib) {
      var tid = tib.getAttribute('data-todo-turnin');
      todoUi.turnInId = todoUi.turnInId === tid ? null : tid;
      todoUi.turnInDraft = null;
      renderTodoList();
      if (todoUi.turnInId && $('cpTodoTiNote')) $('cpTodoTiNote').focus();
      return;
    }
    var tia = e.target.closest('[data-todo-ti]');
    var tirm = e.target.closest('[data-file-remove-ctx^="todo:"]');
    if ((tia || tirm) && todoUi.turnInId) {
      var tt = findTodo(todoUi.turnInId); if (!tt) return;
      if ($('cpTodoTiNote')) todoUi.turnInDraft = $('cpTodoTiNote').value;
      if (tirm) {
        var rf = tt.files[parseInt(tirm.getAttribute('data-file-idx'), 10)]; if (!rf) return;
        if (await saveTodoTurnIn(tt, { files: tt.files.filter(function(x){ return x !== rf; }) })) removeStoredFiles([rf]);
        renderHomeworkTab();
        return;
      }
      var act = tia.getAttribute('data-todo-ti');
      if (act === 'upload') { todoTiInput.click(); return; }
      var tpatch = { client_note: String(todoUi.turnInDraft != null ? todoUi.turnInDraft : tt.clientNote).trim() };
      if (act === 'turnin') {
        if (!tpatch.client_note && !tt.files.length) { setNote('cpTodoTiNoteMsg', 'Add an answer, a link or a file first.', true); return; }
        tpatch.status = 'complete';
        tpatch.submitted_at = new Date().toISOString();
      }
      tia.disabled = true;
      if (await saveTodoTurnIn(tt, tpatch)) {
        todoUi.turnInDraft = null;
        todoUi.turnInId = null;
        renderHomeworkTab();
      } else tia.disabled = false;
      return;
    }

    var gt = e.target.closest('[data-todo-goal]');
    if (gt) { openGoalFromTodo(gt.getAttribute('data-todo-goal')); return; }

    var ed = e.target.closest('[data-todo-edit]');
    if (ed && isCoachUser) {
      var et = findTodo(ed.getAttribute('data-todo-edit'));
      if (et) showTodoAddForm(true, et);
      return;
    }

    var check = e.target.closest('[data-todo-check]');
    if (check && !check.disabled) {
      var t = findTodo(check.getAttribute('data-todo-check')); if (!t) return;
      var prev = t.status;
      t.status = prev === 'complete' ? 'assigned' : 'complete';
      renderHomeworkTab();
      var r = await sb.from('client_assignments').update({ status: t.status }).eq('id', t.id).select().single();
      if (r.error) { t.status = prev; renderHomeworkTab(); alert('Could not update the to-do: ' + r.error.message); return; }
      replaceAssignment(r.data); renderHomeworkTab();
      if (t.status === 'complete' && t.goalId) goalAutoStart(goalById(t.goalId));
      return;
    }

    var hb = e.target.closest('[data-todo-habit]');
    if (hb && !hb.disabled && isCoachUser) {
      var todo = findTodo(hb.getAttribute('data-todo-habit')); if (!todo) return;
      todoUi.busy[todo.id] = true; renderTodoList();
      try { await makeTodoHabit(todo); }
      catch (err) { alert(err.message); }
      delete todoUi.busy[todo.id];
      renderHomeworkTab();
      return;
    }

    var del = e.target.closest('[data-todo-del]');
    if (del && isCoachUser && !del.disabled) {
      var d = findTodo(del.getAttribute('data-todo-del')); if (!d) return;
      if (!confirm('Delete the to-do “' + d.title + '”?' + (d.clientNote || d.files.length ? '\n\nWhat was turned in on it will be deleted too.' : '') + '\n\nThis can’t be undone.')) return;
      del.disabled = true;
      var res = await sb.from('client_assignments').delete().eq('id', d.id).select('id');
      if (!res.error && !(res.data || []).length) res.error = { message: 'the database did not allow it.' };
      if (res.error) { renderTodoList(); alert('Could not delete: ' + res.error.message); return; }
      portalData.assignments = portalData.assignments.filter(function(x){ return x.id !== d.id; });
      renderHomeworkTab();
    }
  });

  // Core picker for a new to-do: General (no core) or one of the six.
  function todoCorePicker(){
    return '<input type="radio" name="cpTodoCore" id="cpTodoCore_general" value="" class="cp-goal-core-opt" checked>'
      + '<label for="cpTodoCore_general" style="--core:rgba(7,31,53,.35)"><span class="cp-dot"></span>General</label>'
      + CORE_DEFS.map(function(c){
        return '<input type="radio" name="cpTodoCore" id="cpTodoCore_'+c.key+'" value="'+c.key+'" class="cp-goal-core-opt">'
          + '<label for="cpTodoCore_'+c.key+'" style="--core:'+c.color+'"><span class="cp-dot"></span>'+c.label+'</label>';
      }).join('');
  }

  // One form for both adding and editing. Pass a to-do to edit it.
  function showTodoAddForm(show, editing){
    var t = show && editing ? editing : null;
    todoUi.editingId = t ? t.id : null;
    $('cpTodoAddForm').hidden = !show;
    $('cpTodoAddBtn').hidden = show || !isCoachUser;
    $('cpTodoFormTitle').textContent = t ? 'Edit to-do' : 'New to-do';
    $('cpTodoAddSave').textContent = t ? 'Save' : 'Add to-do';
    $('cpTodoAddInput').value = t ? t.title : '';
    $('cpTodoAddDue').value = t && t.dueDate ? t.dueDate : '';
    $('cpTodoAddCores').innerHTML = todoCorePicker();
    var goals = (portalData && portalData.goals || []).filter(function(g){ return g.status !== 'achieved' || (t && t.goalId === g.id); });
    $('cpTodoAddGoal').innerHTML = '<option value="">No goal</option>' + goals.map(function(g){
      return '<option value="'+esc(g.id)+'">'+esc(g.title)+'</option>';
    }).join('');
    $('cpTodoAddGoal').value = t && t.goalId && goals.some(function(g){ return g.id === t.goalId; }) ? t.goalId : '';
    if (t) {
      var r = $('cpTodoAddCores').querySelector('input[value="'+(t.coreKey || '')+'"]');
      if (r) r.checked = true;
    }
    if (portalData) renderTodoList();
    if (show) {
      $('cpTodoAddInput').focus();
      if (t) $('cpTodoAddForm').scrollIntoView({ block: 'nearest', behavior: hwReducedMotion() ? 'auto' : 'smooth' });
    }
  }
  $('cpTodoAddBtn').addEventListener('click', function(){ showTodoAddForm(true); });
  // Picking a goal fills in its core.
  $('cpTodoAddGoal').addEventListener('change', function(){
    var g = goalById(this.value); if (!g) return;
    var r = $('cpTodoAddCores').querySelector('input[value="'+(g.coreKey || '')+'"]');
    if (r) r.checked = true;
  });
  $('cpTodoAddCancel').addEventListener('click', function(){ showTodoAddForm(false); });
  $('cpTodoAddClose').addEventListener('click', function(){ showTodoAddForm(false); });
  $('cpTodoAddForm').addEventListener('keydown', function(e){ if (e.key === 'Escape') showTodoAddForm(false); });
  $('cpTodoAddForm').addEventListener('submit', async function(e){
    e.preventDefault();
    if (!portalData || !isCoachUser || !viewingClientId) return;
    var title = $('cpTodoAddInput').value.trim();
    if (!title) { $('cpTodoAddInput').focus(); return; }
    var coreEl = $('cpTodoAddCores').querySelector('input[type=radio]:checked');
    var clientId = viewingClientId;

    if (todoUi.editingId) {
      var editId = todoUi.editingId;
      var patch = { title: title, core_key: coreEl ? coreEl.value : '', due_date: $('cpTodoAddDue').value || null, goal_id: $('cpTodoAddGoal').value || null };
      setLoading($('cpTodoAddSave'), true, 'Saving…');
      var up = await sb.from('client_assignments').update(patch).eq('id', editId).select().single();
      setLoading($('cpTodoAddSave'), false, 'Save');
      if (up.error) { alert('Could not save the to-do: ' + up.error.message); return; }
      if (viewingClientId !== clientId) return;
      replaceAssignment(up.data);
      showTodoAddForm(false);
      renderHomeworkTab();
      return;
    }

    var ids = [clientId];
    var fields = { kind: 'todo', title: title, core_key: coreEl ? coreEl.value : '', due_date: $('cpTodoAddDue').value || null, status: 'assigned' };
    if ($('cpTodoAddGoal').value) fields.goal_id = $('cpTodoAddGoal').value;
    setLoading($('cpTodoAddSave'), true, 'Adding…');
    var res = await sb.from('client_assignments').insert(ids.map(function(id){ return Object.assign({ client_id: id }, fields); })).select();
    setLoading($('cpTodoAddSave'), false, 'Add to-do');
    if (res.error) {
      alert('Could not add the to-do: ' + res.error.message
        + (/kind|habit_id/.test(res.error.message) ? '\n\nRun scripts/client_todos.sql in Supabase first.' : ''));
      return;
    }
    if (viewingClientId !== clientId) return;
    var mine = (res.data || []).filter(function(r){ return r.client_id === clientId; }).map(mapAssignment);
    portalData.assignments = mine.concat(portalData.assignments);
    // Keep the form open for adding several in a row.
    $('cpTodoAddInput').value = '';
    $('cpTodoAddInput').focus();
    renderHomeworkTab();
  });

  // Quick view: an assignment opened straight from the coach dashboard's To
  // Do List slides in over the dashboard (no trip to the client's portal).
  // While it's open the sheet reads and saves this instead of portalData.
  var hwDash = null; // { clientId, clientName, list: [assignment] }
  function hwClientId(){ return hwDash ? hwDash.clientId : viewingClientId; }

  // The Vision board assignment: each uploaded image gets a "Set as cover
  // photo" button (for the client and the coach) that copies it into that
  // client's dashboard banner (scripts/client_vision_board.sql), the same as
  // uploading it there. PDFs uploaded to it are converted to PNGs first.
  function hwIsVisionBoard(a){ return /vision\s*board/i.test((a && a.title) || ''); }
  function isPdfFile(f){ return !!f && (f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '')); }
  // PDF File/Blob → [PNG File], one per page (or just the first maxPages).
  async function pdfToPngFiles(file, name, maxPages, onProgress){
    if (!window.CCFileViewer || !window.CCFileViewer.pdfToPngs) throw new Error('the PDF converter did not load — refresh and try again');
    var blobs = await window.CCFileViewer.pdfToPngs(file, { maxPages: maxPages, onProgress: onProgress });
    if (!blobs.length) throw new Error('the PDF has no pages');
    var base = String(name || 'vision-board').replace(/\.pdf$/i, '');
    return blobs.map(function(b, i){
      return new File([b], base + (blobs.length > 1 ? '-page-' + (i + 1) : '') + '.png', { type: 'image/png' });
    });
  }

  async function setVisionFromHwFile(f){
    // Always the client this assignment belongs to, even in the coach's
    // quick view over the dashboard, where viewingClientId isn't them.
    var clientId = hwClientId();
    if (!clientId) return;
    setNote('cpHwSaveNote', 'Setting as cover photo…');
    try {
      var src = await storedFileUrl(f);
      if (!src) throw new Error('could not open the file');
      var resp = await fetch(src);
      if (!resp.ok) throw new Error('could not download the file (' + resp.status + ')');
      var blob = await resp.blob();
      // A PDF uploaded before conversion existed: use its first page.
      if (isPdfFile(f) || blob.type === 'application/pdf') {
        setNote('cpHwSaveNote', 'Converting PDF to PNG…');
        blob = (await pdfToPngFiles(blob, f.name, 1))[0];
      }
      var ext = String(f.name || '').split('.').pop().toLowerCase();
      var type = /^image\//.test(blob.type) ? blob.type
        : ({ png: 'image/png', webp: 'image/webp', gif: 'image/gif' }[ext] || 'image/jpeg');
      var dim = await imageFileSize(blob);
      if (dim && dim.w < VISION_MIN_WIDTH && !confirm('This image is only ' + dim.w + 'px wide, so it will look soft across the full width of the screen (' + VISION_MIN_WIDTH + 'px or wider is best). Use it anyway?')) {
        setNote('cpHwSaveNote', '');
        return;
      }
      var path = clientId + '/vision-board';
      var up = await sb.storage.from('vision-boards').upload(path, blob, { upsert: true, contentType: type });
      if (up.error) throw new Error(up.error.message);
      var url = sb.storage.from('vision-boards').getPublicUrl(path).data.publicUrl + '?t=' + Date.now();
      var res = await sb.from('client_dashboard').upsert({ client_id: clientId, vision_board_url: url }, { onConflict: 'client_id' });
      if (res.error) throw new Error('the image uploaded, but saving it to the dashboard failed: ' + res.error.message);
      if (portalData && viewingClientId === clientId) { portalData.visionBoardUrl = url; renderVisionBand(); }
      setNote('cpHwSaveNote', 'Cover photo updated' + (hwDash && hwDash.clientName ? ' for ' + hwDash.clientName : '') + ' ✓');
    } catch (err) {
      setNote('cpHwSaveNote', 'Could not set cover photo: ' + err.message, true);
    }
  }
  function hwPut(updated){
    if (hwDash) { hwDash.list = hwDash.list.map(function(x){ return x.id === updated.id ? updated : x; }); return; }
    if (portalData) portalData.assignments = portalData.assignments.map(function(x){ return x.id === updated.id ? updated : x; });
  }
  // Reviewed (or sent back) from the quick view: off the To Do List.
  function hwDashSync(a, removed){
    if (!removed && (a.status === 'submitted' || a.status === 'review')) return;
    hwReviewQueue = hwReviewQueue.filter(function(r){ return r.id !== a.id; });
    renderHwQueue(); renderRosterStats(); renderRoster();
  }
  async function openHwQuick(clientId, id){
    var c = findRosterClient(clientId);
    var r = await sb.from('client_assignments').select('*').eq('id', id).single();
    if (r.error || !r.data) { alert('Could not open it: ' + (r.error ? r.error.message : 'not found')); return; }
    if (state.view !== 'coach') return;
    hwDash = { clientId: clientId, clientName: c ? c.name : '', list: [mapAssignment(r.data)] };
    openHwSheet(id);
  }

  function currentHw(){
    if (!hwOpenId) return null;
    var list = hwDash ? hwDash.list : (portalData && portalData.assignments);
    return (list || []).filter(function(a){ return a.id === hwOpenId; })[0] || null;
  }

  // Open/close animate like the mobile nav: the overlay stays mounted while
  // .is-entering / .is-closing run, then the classes (or `hidden`) settle it.
  var hwSheetTimer = null;
  function hwReducedMotion(){
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function openHwSheet(id){
    var ov = $('cpHwSheetOverlay');
    var wasOpen = !ov.hidden && !ov.classList.contains('is-closing');
    hwOpenId = id;
    renderHwSheet();
    clearTimeout(hwSheetTimer);
    ov.classList.remove('is-closing');
    ov.hidden = false;
    document.body.style.overflow = 'hidden';
    $('cpHwSheet').scrollTop = 0;
    if (wasOpen || hwReducedMotion()) return;
    ov.classList.remove('is-entering');
    void ov.offsetWidth; // restart the keyframes
    ov.classList.add('is-entering');
    hwSheetTimer = setTimeout(function(){ ov.classList.remove('is-entering'); }, 700);
  }

  // Closed by the coach (✕, backdrop or Escape): if it was opened from the
  // dashboard's To Do List, go straight back there.
  function closeHwSheetByUser(){
    var back = hwSheetFromDash && state.view === 'client' && isCoachUser;
    closeHwSheet();
    if (back) exitClientPortalView();
  }

  function closeHwSheet(){
    var ov = $('cpHwSheetOverlay');
    hwSheetFromDash = false;
    hwDash = null;
    hwOpenId = null;
    document.body.style.overflow = '';
    clearTimeout(hwSheetTimer);
    ov.classList.remove('is-entering');
    if (ov.hidden || ov.classList.contains('is-closing')) return;
    if (hwReducedMotion()) { ov.hidden = true; return; }
    ov.classList.add('is-closing');
    hwSheetTimer = setTimeout(function(){
      ov.classList.remove('is-closing');
      ov.hidden = true;
    }, 440);
  }

  // Cover image across the top of the assignment, like a Notion page cover
  // (client_assignments.cover_url, copied from the library template).
  function hwCoverHtml(url){
    // A trailing #x=..&y=..&z=.. is the framing the coach chose in the
    // library: focus point (object-position %) and zoom %. Older links
    // carry only #y=<0-100>.
    var s = String(url || ''), m = s.match(/^(.*)#((?:[xyz]=\d{1,3}&?)+)$/);
    var c = { x: 50, y: 50, z: 100 }, src = m ? m[1] : s;
    if (m) m[2].split('&').forEach(function(p){ var kv = p.split('='); if (kv[0]) c[kv[0]] = +kv[1]; });
    var pos = Math.min(100, c.x) + '% ' + Math.min(100, c.y) + '%', z = Math.max(100, Math.min(300, c.z));
    var style = 'object-position:' + pos + (z > 100 ? ';transform:scale(' + z / 100 + ');transform-origin:' + pos : '');
    return /^https:\/\//i.test(src) ? '<div class="cp-hw-cover"><img src="' + esc(src) + '" alt="" style="' + style + '" /></div>' : '';
  }

  function renderHwSheet(){
    var a = currentHw();
    if (!a) { closeHwSheet(); return; }
    var own = isOwnPortal();
    var canUpload = own || isCoachUser;
    var def = hwStatusDef(a.status);

    // Keep anything typed but not yet saved across re-renders (uploads, status saves).
    var prevNote = $('cpHwNote') && $('cpHwSheet').getAttribute('data-for') === a.id ? $('cpHwNote').value : null;
    var prevFeedback = $('cpHwFeedback') && $('cpHwSheet').getAttribute('data-for') === a.id ? $('cpHwFeedback').value : null;

    var h = hwCoverHtml(a.coverUrl)
      + '<div class="cp-sheet-head"><div><p class="cp-kicker">'+(hwDash && hwDash.clientName ? esc(hwDash.clientName) + ' · To Do\'s' : 'To Do\'s')+'</p><h2 class="cp-sheet-title" id="cpHwSheetTitle">'+esc(a.title)+'</h2></div>'
      + '<button type="button" class="cp-sheet-close" data-close-hw-sheet aria-label="Close">×</button></div>';
    h += '<div class="cp-hw-meta">'+hwStatusPills(a)+hwCoreChip(a.coreKey)+hwDatesChip(a)+'</div>';

    h += '<div class="cp-hw-section"><h4>Instructions</h4>'
      + (a.instructions ? hwInstructionsHtml(a.instructions, own) : '')
      + '</div>';

    // An article is just reading: no work to hand in, no uploads, no coach
    // feedback. The client marks it complete themselves.
    var article = hwIsArticle(a);
    var statusOpts = HW_STATUSES.filter(function(s){
      if (article) return HW_ARTICLE_STATUSES.indexOf(s.key) !== -1 || s.key === a.status;
      return isCoachUser || HW_CLIENT_STATUSES.indexOf(s.key) !== -1 || s.key === a.status;
    });
    var lockStatus = !isCoachUser && !article && HW_COACH_LOCKED.indexOf(a.status) !== -1;
    // Quick view over the dashboard: editing the details lives in their
    // portal, so this jumps there (with the assignment still open).
    var hwEditBtn = hwDash
      ? '<button type="button" class="cp-btn-sm" data-hw-action="portal">Open in their portal</button>'
      : '<button type="button" class="cp-btn-sm" data-hw-action="edit">Edit details</button>';
    // Status sits in the action row: for the client it's last, right of
    // Withdraw submission; for the coach, right of Mark complete.
    var statusSelHtml = '<select class="cp-hw-status-sel" id="cpHwStatusSel" aria-label="Status"'+(lockStatus?' disabled':'')+'>'
      + statusOpts.map(function(s){ return '<option value="'+s.key+'"'+(s.key===a.status?' selected':'')+'>'+esc(s.label)+'</option>'; }).join('')
      + '</select>';

    if (article) {
      h += '<div class="cp-btn-row" style="margin-top:28px;">';
      if (a.status !== 'complete' && (own || isCoachUser)) h += '<button type="button" class="cp-btn-sm cp-btn-sm--primary" data-hw-action="complete">Mark complete</button>';
      if (own || isCoachUser) h += statusSelHtml;
      if (isCoachUser) h += hwEditBtn
        + '<button type="button" class="cp-btn-sm cp-btn-sm--danger" data-hw-action="delete">Delete</button>';
      h += '<span class="cp-save-note" id="cpHwSaveNote"></span></div>';
      $('cpHwSheet').innerHTML = h;
      $('cpHwSheet').setAttribute('data-for', a.id);
      return;
    }

    h += '<div class="cp-hw-section"><h4>'+(own ? 'Your work' : 'Client’s work')+'</h4>';
    if (own) {
      h += '<textarea class="cp-textarea" id="cpHwNote" aria-label="Your response" placeholder="Write your response, reflections, or notes for your coach — or paste a link (Google Doc, Drive, video…)">'+esc(prevNote !== null ? prevNote : a.clientNote)+'</textarea>';
    } else {
      h += a.clientNote ? '<div class="cp-hw-instructions" style="font-size:15px;">'+linkify(a.clientNote)+'</div>' : '<p class="cp-caption" style="margin:0;">Nothing written yet.</p>';
    }
    h += '<div class="cp-file-list">'+fileRowsHtml(a.files, 'hw', canUpload, canUpload && hwIsVisionBoard(a))+'</div>';
    var uploading = hwUpload && hwUpload.id === a.id;
    if (canUpload) h += '<div class="cp-btn-row" style="margin-top:10px;"><button type="button" class="cp-btn-sm" data-hw-action="upload"'+(uploading ? ' disabled' : '')+'>+ Upload files</button><span class="cp-caption" style="margin:0;">Up to 50MB each</span></div>';
    if (uploading) h += hwUploadBarHtml();
    h += '</div>';

    h += '<div class="cp-hw-section"><h4>Coach feedback</h4>';
    if (isCoachUser) {
      h += '<textarea class="cp-textarea" id="cpHwFeedback" aria-label="Coach feedback" placeholder="What worked, what to tighten up…">'+esc(prevFeedback !== null ? prevFeedback : a.coachFeedback)+'</textarea>';
    } else {
      h += a.coachFeedback ? '<div class="cp-hw-feedback">'+linkify(a.coachFeedback)+'</div>' : '<p class="cp-caption" style="margin:0;">No feedback yet.</p>';
    }
    h += '</div>';

    h += '<div class="cp-btn-row" style="margin-top:28px;">';
    if (own) {
      h += '<button type="button" class="cp-btn-sm" data-hw-action="save">Save</button>';
      if (isHwOpen(a)) h += '<button type="button" class="cp-btn-sm cp-btn-sm--primary" data-hw-action="submit">Submit for review</button>';
      if (a.status === 'submitted') h += '<button type="button" class="cp-btn-sm" data-hw-action="withdraw">Withdraw submission</button>';
      h += statusSelHtml;
    }
    if (isCoachUser) {
      h += '<button type="button" class="cp-btn-sm" data-hw-action="save">Save</button>'
        + '<button type="button" class="cp-btn-sm cp-btn-sm--primary" data-hw-action="complete">Mark complete</button>'
        + statusSelHtml
        + '<button type="button" class="cp-btn-sm" data-hw-action="revise">Request revision</button>'
        + hwEditBtn
        + '<button type="button" class="cp-btn-sm cp-btn-sm--danger" data-hw-action="delete">Delete</button>';
    }
    h += '<span class="cp-save-note" id="cpHwSaveNote"></span></div>';

    $('cpHwSheet').innerHTML = h;
    $('cpHwSheet').setAttribute('data-for', a.id);
    hydrateFilePreviews($('cpHwSheet'));
  }

  // Instructions come from the library as "RELEVANCE\n…\n\nTO DO\n[ ] step…".
  // Section headings render bold; steps under TO DO (or anywhere, when the
  // text has no sections) are checkboxes the client can tick. Ticks are saved
  // back into this client's own copy of the text as [x] / [ ].
  var HW_HEADINGS = { 'ARTICLE':1, 'RELEVANCE':1, 'OUTCOME':1, 'TO DO':1, 'TODO':1, 'TO-DO':1, 'IMPLEMENTATION':1, 'ALTERNATIVE':1, 'EXAMPLES':1 };
  // "- / * / •" lines are bullets, never checkboxes: only "[ ]" and "1." are steps.
  var HW_STEP_RE = /^(\s*)(?:\[( |x|X)?\]|\d{1,2}[.)])\s+(.*)$/;
  var HW_BULLET_RE = /^\s*[-*•]\s+/;
  function hwHeading(line){
    var t = String(line).trim().replace(/^#{1,3}\s*/, '').replace(/\s*[:|]\s*$/, '').toUpperCase();
    return HW_HEADINGS[t] ? (t === 'TODO' || t === 'TO-DO' ? 'TO DO' : t) : '';
  }
  // A line that is only  ![name](https://…)  is a file the coach embedded
  // from the Assignment Library: shown as the image itself, or a PDF viewer.
  // Mirrors hwEmbedHtml in assignment-library/library.js.
  var HW_EMBED_RE = /^\s*!\[([^\]]*)\]\((https:\/\/[^\s)]+)\)\s*$/;
  function hwEmbedHtml(name, url){
    var u = esc(url), n = esc(name || 'Attachment');
    if (/\.pdf(?:[?#]|$)/i.test(url)) {
      // The pages themselves are drawn in by shared-file-viewer.js.
      return '<div class="cp-hw-embed cp-hw-embed--pdf" data-pdf="' + u + '" data-pdf-name="' + n + '"></div>';
    }
    return '<a class="cp-hw-embed cp-hw-embed--img" href="' + u + '" target="_blank" rel="noopener"><img src="' + u + '" alt="' + n + '" loading="lazy" /></a>';
  }
  function hwParse(text){
    var lines = String(text || '').split('\n');
    var sections = [], cur = { heading: '', lines: [] };
    lines.forEach(function(line, i){
      var hd = hwHeading(line);
      if (hd) { sections.push(cur); cur = { heading: hd, lines: [] }; return; }
      cur.lines.push({ text: line, idx: i });
    });
    sections.push(cur);
    var hasHeadings = sections.some(function(x){ return x.heading; });
    return sections.filter(function(x){ return x.lines.some(function(l){ return l.text.trim(); }); }).map(function(x){
      var stepsOk = x.heading !== 'ARTICLE' && (x.heading === 'TO DO' || !hasHeadings);
      var marked = x.lines.filter(function(l){ return HW_STEP_RE.test(l.text); }).length;
      var nonEmpty = x.lines.filter(function(l){ return l.text.trim() && !HW_EMBED_RE.test(l.text); });
      // A To Do with no markers but several lines → one step per line.
      var everyLine = stepsOk && x.heading === 'TO DO' && !marked && nonEmpty.length > 1
        && !x.lines.some(function(l){ return HW_BULLET_RE.test(l.text); });
      x.items = x.lines.map(function(l){
        var em = l.text.match(HW_EMBED_RE);
        if (em) return { embed: true, name: em[1], url: em[2], idx: l.idx };
        var m = stepsOk ? l.text.match(HW_STEP_RE) : null;
        if (m) return { step: true, done: /x/i.test(m[2] || ''), text: m[3], idx: l.idx, level: hwLevel(m[1]) };
        if (everyLine && l.text.trim()) return { step: true, done: false, text: l.text.trim(), idx: l.idx, level: hwLevel(l.text.match(/^[ \t]*/)[0]) };
        return { step: false, text: l.text, idx: l.idx };
      });
      return x;
    });
  }
  // Plain (non-step) text: "# / ## / ###" lines become subheadings, "---" a
  // rule, and runs of "| a | b |" lines a table (first row = header).
  // Mirrors hwProse in assignment-library/library.js.
  var HW_ROW_RE = /^\s*\|.*\|\s*$/;
  // linkify + Markdown **bold** within a line (Notion bold comes over as **…**).
  // [Label](tool:id) links to a site tool (shared-tools.js).
  function hwInline(text){
    var h = linkify(text);
    if (window.CC_TOOLS) h = window.CC_TOOLS.linkify(h, { clientId: portalData && portalData.clientId });
    return h.replace(/\*\*(?=\S)([^*\n]*?\S)\*\*/g, '<strong>$1</strong>');
  }
  function hwCells(line){ return line.trim().replace(/^\||\|$/g, '').split('|').map(function(c){ return c.trim(); }); }
  // "- / * / •" lines become a bulleted list, "1." / "1)" lines a numbered one.
  // Two spaces (or a tab) in front = one level of indent; indented items
  // nest under the item above them. Mirrors hwListHtml in assignment-library/library.js.
  var HW_LIST_RE = /^([ \t]*)(?:([-*•])|(\d{1,2})[.)])\s+(.*)$/;
  function hwLevel(ws){ return Math.min(6, Math.floor(String(ws || '').replace(/\t/g, '  ').length / 2)); }
  function hwListHtml(items){
    var out = '', stack = [];
    items.forEach(function(it){
      var top;
      while ((top = stack[stack.length - 1]) && top.level > it.level) { out += '</li></' + top.tag + '>'; stack.pop(); }
      top = stack[stack.length - 1];
      if (top && top.level === it.level && top.tag !== it.tag) { out += '</li></' + top.tag + '>'; stack.pop(); top = stack[stack.length - 1]; }
      if (!top || top.level < it.level) {
        var pad = !top && it.level ? ' style="margin-left:' + (it.level * 24) + 'px"' : '';
        out += '<' + it.tag + ' class="cp-hw-list"' + pad + '>'; stack.push({ tag: it.tag, level: it.level });
      } else out += '</li>';
      out += '<li>' + hwInline(it.text);
    });
    while (stack.length) out += '</li></' + stack.pop().tag + '>';
    return out;
  }
  function hwProse(text){
    var out = '', buf = [], rows = [], list = null;
    function flushList(){
      if (!list) return;
      out += hwListHtml(list.items);
      list = null;
    }
    function flushText(){ flushList(); var t = buf.join('\n').replace(/^\n+|\n+$/g, ''); if (t) out += '<div class="cp-hw-instructions">' + hwInline(t) + '</div>'; buf = []; }
    function flushTable(){
      if (!rows.length) return;
      var body = rows.filter(function(r){ return !/^[\s|:\-]+$/.test(r); }).map(hwCells);
      out += '<div class="cp-hw-table-wrap"><table class="cp-hw-table">' + body.map(function(cells, i){
        var tag = i === 0 && body.length > 1 ? 'th' : 'td';
        return '<tr>' + cells.map(function(c){ return '<' + tag + '>' + hwInline(c) + '</' + tag + '>'; }).join('') + '</tr>';
      }).join('') + '</table></div>';
      rows = [];
    }
    String(text).split('\n').forEach(function(l){
      if (HW_ROW_RE.test(l)) { flushText(); rows.push(l); return; }
      flushTable();
      var hm = l.match(/^\s*#{1,3}\s+(.+)$/);
      if (hm) { flushText(); out += '<p class="cp-hw-sub">' + hwInline(hm[1].trim()) + '</p>'; return; }
      if (/^\s*-{3,}\s*$/.test(l)) { flushText(); out += '<hr class="cp-hw-hr" />'; return; }
      var lm = l.match(HW_LIST_RE);
      if (lm) {
        var tag = lm[2] ? 'ul' : 'ol';
        if (!list) { flushText(); list = { items: [] }; }
        list.items.push({ tag: tag, level: hwLevel(lm[1]), text: lm[4] }); return;
      }
      if (list && !l.trim()) return;  // a blank line between items keeps one list
      flushList();
      buf.push(l);
    });
    flushTable(); flushText();
    return out;
  }
  function hwInstructionsHtml(text, canTick){
    return hwParse(text).map(function(sec){
      var steps = sec.items.filter(function(it){ return it.step; });
      var done = steps.filter(function(it){ return it.done; }).length;
      var art = sec.heading === 'ARTICLE';
      var h = '<div class="cp-hw-block' + (art ? ' cp-hw-block--article' : '') + '">';
      // An article is the body itself — the title above already names it.
      if (sec.heading && !art) h += '<p class="cp-hw-block-head">' + esc(sec.heading === 'TO DO' ? 'To Do' : sec.heading.charAt(0) + sec.heading.slice(1).toLowerCase())
        + (steps.length ? ' <span class="cp-hw-progress" data-hw-progress>' + done + ' of ' + steps.length + ' done</span>' : '') + '</p>';
      var para = [];
      function flush(){
        var t = para.join('\n').replace(/^\n+|\n+$/g, '');
        if (t) h += hwProse(t);
        para = [];
      }
      sec.items.forEach(function(it){
        if (it.embed) { flush(); h += hwEmbedHtml(it.name, it.url); return; }
        if (!it.step) { para.push(it.text); return; }
        flush();
        h += '<label class="cp-hw-step' + (it.done ? ' is-done' : '') + '"' + (it.level ? ' style="margin-left:' + (it.level * 30 - 12) + 'px"' : '') + '>'
          + '<input type="checkbox" data-hw-step="' + it.idx + '"' + (it.done ? ' checked' : '') + (canTick ? '' : ' disabled') + ' />'
          + '<span>' + hwInline(it.text) + '</span></label>';
      });
      flush();
      // Two or more images in a row sit side by side, like Notion columns.
      return h.replace(/(?:<a class="cp-hw-embed cp-hw-embed--img"[^>]*><img[^>]*\/><\/a>){2,}/g, '<div class="cp-hw-gallery">$&</div>') + '</div>';
    }).join('');
  }
  function hwToggleStep(text, idx, done){
    var lines = String(text || '').split('\n');
    var line = lines[idx]; if (line == null) return text;
    var m = line.match(HW_STEP_RE);
    var indent = m ? m[1] : (line.match(/^\s*/) || [''])[0];
    var body = m ? m[3] : line.trim();
    lines[idx] = indent + (done ? '[x] ' : '[ ] ') + body;
    return lines.join('\n');
  }

  // ─── Linked articles ────────────────────────────────────────────────────
  // "+ Link article" in the Assignment Library writes [Title](article:<id>);
  // shared-tools.js turns it into a.cc-article-link. Clicking one opens the
  // article in its own sheet, laid out exactly like an article in To Do's.
  // Coach: read straight from the library. Client: the library_article()
  // function (scripts/article_links.sql) returns that one article, or else
  // the copy of it already in their own To Do's.
  var artCache = {};
  async function fetchArticle(id){
    if (artCache[id]) return artCache[id];
    var t = (hwLibrary || []).filter(function(x){ return x.id === id; })[0] || null;
    if (!t && isCoachUser) {
      var r = await sb.from('assignment_library').select('*').eq('id', id).maybeSingle();
      t = r.data || null;
    }
    if (!t) {
      var rp = await sb.rpc('library_article', { p_id: id });
      t = !rp.error && rp.data ? rp.data : null;
    }
    var out = null;
    if (t) out = { title: t.title, cover: t.cover_url || '', text: libClientText(t), archived: !!t.archived_at };
    else {
      var mine = ((portalData && portalData.assignments) || []).filter(function(a){ return a.libraryId === id; })[0];
      if (mine) out = { title: mine.title, cover: mine.coverUrl || '', text: String(mine.instructions || '') };
    }
    if (out) artCache[id] = out;
    return out;
  }
  async function openArticle(id){
    var ov = $('cpArtSheetOverlay'), sheet = $('cpArtSheet');
    var head = function(title){
      return '<div class="cp-sheet-head"><div><p class="cp-kicker">Article</p><h2 class="cp-sheet-title" id="cpArtSheetTitle">' + title + '</h2></div>'
        + '<button type="button" class="cp-sheet-close" data-close-art-sheet aria-label="Close">×</button></div>';
    };
    sheet.innerHTML = head('Loading…');
    sheet.setAttribute('data-for', id);
    ov.hidden = false;
    document.body.style.overflow = 'hidden';
    sheet.scrollTop = 0;
    var t = await fetchArticle(id);
    if (ov.hidden || sheet.getAttribute('data-for') !== id) return;
    if (!t) {
      sheet.innerHTML = head('Article not available') + '<p class="cp-caption">This article couldn’t be opened. It may have been removed. Ask your coach for the latest link.</p>';
      return;
    }
    sheet.innerHTML = hwCoverHtml(t.cover) + head(esc(t.title || 'Article'))
      + (t.archived && isCoachUser ? '<p class="cp-caption" style="color:#c01a38;font-weight:700;">Archived in the library, so clients can’t open this link.</p>' : '')
      + '<div class="cp-hw-section">' + (t.text ? hwInstructionsHtml(t.text, false) : '<p class="cp-caption">This article is empty.</p>') + '</div>';
  }
  function closeArticle(){
    $('cpArtSheetOverlay').hidden = true;
    $('cpArtSheet').removeAttribute('data-for');
    if ($('cpHwSheetOverlay').hidden && $('cpCorePopOverlay').hidden) document.body.style.overflow = '';
  }
  document.addEventListener('click', function(e){
    var a = e.target.closest && e.target.closest('a.cc-article-link');
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    openArticle(a.getAttribute('data-article-id'));
  });
  $('cpArtSheetOverlay').addEventListener('click', function(e){
    if (e.target.closest('[data-close-art-sheet]')) closeArticle();
  });

  $('cpHwSheetOverlay').addEventListener('change', async function(e){
    var box = e.target.closest('[data-hw-step]'); if (!box) return;
    var a = currentHw(); if (!a || !isOwnPortal()) return;
    var label = box.closest('.cp-hw-step');
    if (label) label.classList.toggle('is-done', box.checked);
    var block = box.closest('.cp-hw-block');
    var prog = block && block.querySelector('[data-hw-progress]');
    if (prog) {
      var all = block.querySelectorAll('[data-hw-step]');
      var n = Array.prototype.filter.call(all, function(b){ return b.checked; }).length;
      prog.textContent = n + ' of ' + all.length + ' done';
    }
    var row = { instructions: hwToggleStep(a.instructions, parseInt(box.getAttribute('data-hw-step'), 10), box.checked) };
    if (a.status === 'assigned' && box.checked) row.status = 'in_progress';
    var { data, error } = await sb.from('client_assignments').update(row).eq('id', a.id).select().single();
    if (error) {
      box.checked = !box.checked;
      if (label) label.classList.toggle('is-done', box.checked);
      setNote('cpHwSaveNote', 'Could not save: ' + error.message, true);
      return;
    }
    var updated = mapAssignment(data);
    portalData.assignments = portalData.assignments.map(function(x){ return x.id === updated.id ? updated : x; });
    if (row.status) {
      var sel = $('cpHwStatusSel');
      if (sel) sel.value = updated.status;
    }
    renderHomeworkTab();
  });

  function hwFormPatch(){
    var patch = {};
    var sel = $('cpHwStatusSel');
    if (sel && !sel.disabled) patch.status = sel.value;
    if ($('cpHwNote')) patch.client_note = $('cpHwNote').value.trim();
    if ($('cpHwFeedback')) patch.coach_feedback = $('cpHwFeedback').value.trim();
    return patch;
  }

  async function saveHw(a, patch){
    var clientId = hwClientId();
    var row = Object.assign({}, patch);
    if (row.status && row.status !== a.status) {
      if (row.status === 'submitted') row.submitted_at = new Date().toISOString();
      if (row.status === 'complete' || row.status === 'needs_revision') row.reviewed_at = new Date().toISOString();
    }
    setNote('cpHwSaveNote', 'Saving…');
    var { data, error } = await sb.from('client_assignments').update(row).eq('id', a.id).select().single();
    if (error) { setNote('cpHwSaveNote', 'Could not save: ' + error.message, true); return false; }
    if (hwClientId() !== clientId) return false;
    var updated = mapAssignment(data);
    hwPut(updated);
    if (hwDash) hwDashSync(updated);
    // Saved values are now the source of truth, so drop the draft carry-over.
    $('cpHwSheet').removeAttribute('data-for');
    renderHomeworkTab();
    if (hwOpenId === updated.id) renderHwSheet();
    setNote('cpHwSaveNote', 'Saved');
    return true;
  }

  $('cpHwSheetOverlay').addEventListener('click', async function(e){
    if (e.target.closest('[data-close-hw-sheet]')) { closeHwSheetByUser(); return; }
    var a = currentHw(); if (!a) return;

    var rm = e.target.closest('[data-file-remove-ctx="hw"]');
    if (rm) {
      var f = a.files[parseInt(rm.getAttribute('data-file-idx'), 10)]; if (!f) return;
      var ok = await saveHw(a, { files: a.files.filter(function(x){ return x !== f; }) });
      if (ok) removeStoredFiles([f]);
      return;
    }

    var vb = e.target.closest('[data-hw-vision]');
    if (vb) {
      var vf = a.files[parseInt(vb.getAttribute('data-hw-vision'), 10)];
      if (vf) { vb.disabled = true; await setVisionFromHwFile(vf); vb.disabled = false; }
      return;
    }

    var btn = e.target.closest('[data-hw-action]'); if (!btn) return;
    var action = btn.getAttribute('data-hw-action');
    if (action === 'upload') { $('cpHwFileInput').click(); return; }
    if (action === 'edit') { openHwForm(a); return; }
    if (action === 'portal') {
      var pc = hwDash.clientId, pcName = hwDash.clientName;
      closeHwSheet();
      hwOpenFromDash = { clientId: pc, id: a.id, stay: true };
      enterClientPortalView(pc, pcName, 'homework');
      return;
    }
    if (action === 'delete') {
      var { error } = await sb.from('client_assignments').delete().eq('id', a.id);
      if (error) { setNote('cpHwSaveNote', 'Could not delete: ' + error.message, true); return; }
      removeStoredFiles(a.files);
      if (hwDash) { closeHwSheet(); hwDashSync(a, true); return; }
      portalData.assignments = portalData.assignments.filter(function(x){ return x.id !== a.id; });
      closeHwSheet();
      renderHomeworkTab();
      return;
    }
    var patch = hwFormPatch();
    if (action === 'submit') patch.status = 'submitted';
    if (action === 'withdraw') patch.status = 'in_progress';
    if (action === 'complete') patch.status = 'complete';
    if (action === 'revise') patch.status = 'needs_revision';
    btn.disabled = true;
    var saved = await saveHw(a, patch);
    btn.disabled = false;
    // Quick view: reviewed or sent back → done with it, back to the dashboard.
    if (saved && hwDash && (action === 'complete' || action === 'revise')) setTimeout(function(){ if (hwDash) closeHwSheet(); }, 450);
  });

  // Upload bar under "+ Upload files": one bar for the whole batch,
  // filled by bytes sent. Kept in hwUpload so a re-render redraws it.
  // While a PDF is being turned into PNGs (Vision board) the same bar shows
  // that step instead, filled by pages rendered.
  var hwUpload = null;
  function hwUploadBarHtml(){
    var u = hwUpload, pct = u.total ? Math.min(100, Math.round(u.sent / u.total * 100)) : 0;
    var label = u.count > 1 ? 'Uploading ' + Math.min(u.index + 1, u.count) + ' of ' + u.count : 'Uploading ' + u.name;
    var aria = 'Upload progress';
    if (u.phase === 'convert') {
      pct = u.pages ? Math.min(100, Math.round(u.page / u.pages * 100)) : 0;
      label = 'Converting ' + (u.pdfCount > 1 ? 'PDF ' + (u.pdfIndex + 1) + ' of ' + u.pdfCount : u.name) + ' to PNG'
        + (u.pages ? ' · page ' + Math.min(u.page + 1, u.pages) + ' of ' + u.pages : '…');
      aria = 'PDF to PNG conversion progress';
    }
    return '<div class="cp-upload-bar" id="cpHwUploadBar" role="progressbar" aria-label="'+aria+'" aria-valuemin="0" aria-valuemax="100" aria-valuenow="'+pct+'">'
      + '<div class="cp-upload-bar-text"><span class="cp-upload-bar-label">'+esc(label)+'</span><span class="cp-upload-bar-pct">'+pct+'%</span></div>'
      + '<div class="cp-upload-bar-track"><div class="cp-upload-bar-fill" style="width:'+pct+'%"></div></div></div>';
  }
  function paintHwUploadBar(){
    var el = $('cpHwUploadBar');
    if (!el || !hwUpload) return;
    var tmp = document.createElement('div');
    tmp.innerHTML = hwUploadBarHtml();
    el.replaceWith(tmp.firstChild);
  }

  $('cpHwFileInput').addEventListener('change', async function(){
    var files = Array.prototype.slice.call(this.files || []);
    this.value = '';
    var a = currentHw();
    if (!a || !files.length || !hwClientId() || hwUpload) return;
    var clientId = hwClientId();
    // Vision board assignment: PDFs become PNGs (one per page) so they show
    // as images and can be set as the cover photo.
    if (hwIsVisionBoard(a) && files.some(isPdfFile)) {
      // Also blocks re-entry while converting.
      hwUpload = { id: a.id, phase: 'convert', pdfCount: files.filter(isPdfFile).length, pdfIndex: 0, name: '', page: 0, pages: 0, count: 0, index: 0, sent: 0, total: 0 };
      setNote('cpHwSaveNote', '');
      if ($('cpHwSheet').getAttribute('data-for') === a.id) renderHwSheet();
      var converted = [];
      try {
        for (var k = 0; k < files.length; k++) {
          if (!isPdfFile(files[k])) { converted.push(files[k]); continue; }
          hwUpload.name = files[k].name; hwUpload.page = 0; hwUpload.pages = 0;
          paintHwUploadBar();
          converted = converted.concat(await pdfToPngFiles(files[k], files[k].name, undefined, function(done, total){
            hwUpload.page = done; hwUpload.pages = total; paintHwUploadBar();
          }));
          hwUpload.pdfIndex++;
        }
      } catch (err) {
        hwUpload = null;
        if ($('cpHwSheet').getAttribute('data-for') === a.id) renderHwSheet();
        setNote('cpHwSaveNote', 'Could not convert the PDF to PNG: ' + err.message, true);
        return;
      }
      hwUpload = null;
      files = converted;
    }
    var uploaded = [], failure = null;
    setNote('cpHwSaveNote', '');
    var total = files.reduce(function(n, f){ return n + (f.size || 0); }, 0);
    hwUpload = { id: a.id, count: files.length, index: 0, name: files[0].name, sent: 0, total: total };
    if ($('cpHwSheet').getAttribute('data-for') === a.id) renderHwSheet();
    var done = 0;
    for (var i = 0; i < files.length; i++) {
      hwUpload.index = i; hwUpload.name = files[i].name;
      paintHwUploadBar();
      try {
        uploaded.push(await uploadClientFile(clientId, 'homework/' + a.id, files[i], function(sent){
          hwUpload.sent = done + sent; paintHwUploadBar();
        }));
      }
      catch (err) { failure = err; }
      done += files[i].size || 0;
      hwUpload.sent = done; paintHwUploadBar();
    }
    hwUpload = null;
    if (!uploaded.length && $('cpHwSheet').getAttribute('data-for') === a.id) renderHwSheet();
    if (uploaded.length) {
      // Save any typed-but-unsaved note/feedback along with the files.
      var patch = hwFormPatch();
      delete patch.status;
      patch.files = a.files.concat(uploaded);
      if (isOwnPortal() && a.status === 'assigned') patch.status = 'in_progress';
      if (!(await saveHw(a, patch))) removeStoredFiles(uploaded);
    }
    if (failure) setNote('cpHwSaveNote', failure.message, true);
  });

  // Coach: create / edit an assignment.
  (function(){
    var h = '<option value="">General</option>';
    CORE_DEFS.forEach(function(c){ h += '<option value="'+c.key+'">'+esc(c.label)+'</option>'; });
    $('cpHwCore').innerHTML = h;
  })();

  // Assignment library (scripts/assignment_library.sql): templates the coach
  // can drop into this form. Loaded lazily the first time the form opens.
  var hwLibrary = null;
  var hwLibraryId = null;
  var hwFormCover = '';

  // Library sections → the plain text the client reads (same as
  // assignment-library/library.js clientText).
  var LIB_SECTIONS = [['article','ARTICLE'],['relevance','RELEVANCE'],['outcome','OUTCOME'],['instructions','TO DO'],['implementation','IMPLEMENTATION'],['alternative','ALTERNATIVE'],['examples','EXAMPLES']];
  function libClientText(t){
    var filled = LIB_SECTIONS.filter(function(x){ return String(t[x[0]] || '').trim(); });
    if (!filled.length) return '';
    if (filled.length === 1 && filled[0][0] === 'instructions') return String(t.instructions).trim();
    return filled.map(function(x){ return x[1] + '\n' + String(t[x[0]]).trim(); }).join('\n\n');
  }
  function libCode(t, noComponent){
    // Core letter + component letter + week: BN.1 = Body · Nutrition, week 1.
    // Articles add "A" (BA, BNA.2), extra credit adds "EC" (BEC, BNEC.2).
    var cat = String(t.category || '').trim();
    var cm = noComponent ? null : String(t.component || '').match(/[A-Za-z]/);
    var suf = (cm ? cm[0].toUpperCase() : '') + (/^articles?$/i.test(cat) ? 'A' : /^extra[\s-]*credits?$/i.test(cat) ? 'EC' : '');
    if (t.week == null && !suf) return '';
    var c = CORE_DEFS.filter(function(d){ return d.key === t.core_key; })[0];
    return (c ? c.label[0] : 'G') + suf + (t.week == null ? '' : '.' + t.week);
  }

  async function loadHwLibrary(){
    var sel = $('cpHwLibPick');
    if (hwLibrary === null) {
      var r = await sb.from('assignment_library').select('*').is('archived_at', null).order('title');
      if (r.error) { $('cpHwLibWrap').hidden = true; $('cpHwSaveLibWrap').hidden = true; hwLibrary = []; return; }
      hwLibrary = r.data || [];
    }
    var h = '<option value="">' + (hwLibrary.length ? '— Start from scratch —' : 'Library is empty — write one below') + '</option>';
    [{ key:'', label:'General' }].concat(CORE_DEFS).forEach(function(c){
      var group = hwLibrary.filter(function(t){ return (t.core_key || '') === c.key; });
      if (!group.length) return;
      h += '<optgroup label="'+esc(c.label)+'">' + group.map(function(t){
        return '<option value="'+t.id+'">'+(libCode(t) ? esc(libCode(t)) + ' · ' : '')+esc(t.title)+(t.category ? ' · '+esc(t.category) : '')+'</option>';
      }).join('') + '</optgroup>';
    });
    sel.innerHTML = h;
    sel.value = '';
  }

  $('cpHwLibPick').addEventListener('change', function(){
    var t = (hwLibrary || []).filter(function(x){ return x.id === this.value; }, this)[0];
    hwLibraryId = t ? t.id : null;
    hwFormCover = t && t.cover_url ? t.cover_url : '';
    $('cpHwSaveLibWrap').hidden = !!t;
    if (!t) return;
    $('cpHwTitle').value = (libCode(t) ? libCode(t) + ' · ' : '') + t.title;
    $('cpHwInstructions').value = libClientText(t);
    $('cpHwCore').value = t.core_key || '';
    if (t.default_due_days != null) $('cpHwDue').value = dayKey(addDays(new Date(), t.default_due_days));
    if (!$('cpHwPreview').hidden) renderHwFormPreview();
  });

  function openHwForm(a){
    hwEditingId = a ? a.id : null;
    hwLibraryId = null;
    hwFormCover = a ? a.coverUrl || '' : '';
    $('cpHwLibWrap').hidden = !!a;
    $('cpHwSaveLibWrap').hidden = !!a;
    $('cpHwSaveLib').checked = false;
    $('cpHwLibLink').href = '../assignment-library/' + (viewingClientId ? '?client=' + encodeURIComponent(viewingClientId) : '');
    if (!a) loadHwLibrary();
    $('cpHwFormHeading').textContent = a ? 'Edit assignment' : 'New assignment';
    $('cpHwTitle').value = a ? a.title : '';
    $('cpHwInstructions').value = a ? a.instructions : '';
    $('cpHwCore').value = a ? a.coreKey : '';
    $('cpHwDue').value = a ? a.dueDate : '';
    setHwFormView('write');
    openModal('cpHwFormOverlay');
    $('cpHwTitle').focus();
  }

  $('cpHwAddBtn').addEventListener('click', function(){ openHwForm(null); });

  // Assignment track pill → the New assignment form, already filled in from
  // that library item with a due date (its default, else a week out), so the
  // coach can tweak the date or text and save, or just close it.
  async function openHwFormFromLibrary(libId){
    openHwForm(null);
    await loadHwLibrary();
    var t = (hwLibrary || []).filter(function(x){ return x.id === libId; })[0];
    if (!t || $('cpHwFormOverlay').hidden) return;
    $('cpHwLibPick').value = t.id;
    $('cpHwLibPick').dispatchEvent(new Event('change'));
    if (!$('cpHwDue').value) $('cpHwDue').value = dayKey(addDays(new Date(), t.default_due_days != null ? t.default_due_days : 7));
    $('cpHwDue').focus();
  }

  // Write / Preview toggle: the preview uses the same renderer the client sees.
  function setHwFormView(view){
    var preview = view === 'preview';
    $('cpHwTabWrite').setAttribute('aria-selected', String(!preview));
    $('cpHwTabPreview').setAttribute('aria-selected', String(preview));
    $('cpHwInstructions').hidden = preview;
    var bar = $('cpHwInstructions').previousElementSibling;
    if (bar && bar.classList.contains('ttb')) bar.hidden = preview;
    $('cpHwPreview').hidden = !preview;
    if (preview) renderHwFormPreview();
  }
  function renderHwFormPreview(){
    var title = $('cpHwTitle').value.trim();
    var text = $('cpHwInstructions').value.trim();
    $('cpHwPreview').innerHTML = hwCoverHtml(hwFormCover).replace('cp-hw-cover', 'cp-hw-cover cp-hw-cover--preview') + '<p class="cp-kicker">To Do\'s</p>'
      + '<h3 class="cp-hw-ed-preview-title">' + (title ? esc(title) : '<span style="color:rgba(7,31,53,.35)">Untitled assignment</span>') + '</h3>'
      + '<p class="cp-hw-ed-preview-note">This is how it will look to the client.</p>'
      + (text ? hwInstructionsHtml(text, false) : '<div class="cp-hw-instructions"><span style="color:rgba(7,31,53,.45)">No written instructions.</span></div>');
  }
  // To-do / bullet / indent buttons over the box (shared-text-toolbar.js).
  if (window.TextToolbar) TextToolbar.attach($('cpHwInstructions'));
  $('cpHwTabWrite').addEventListener('click', function(){ setHwFormView('write'); $('cpHwInstructions').focus(); });
  $('cpHwTabPreview').addEventListener('click', function(){ setHwFormView('preview'); });
  $('cpHwTitle').addEventListener('input', function(){ if (!$('cpHwPreview').hidden) renderHwFormPreview(); });

  $('cpHwFormSave').addEventListener('click', async function(){
    var title = $('cpHwTitle').value.trim();
    if (!title) { $('cpHwTitle').focus(); return; }
    if (!viewingClientId || !isCoachUser) return;
    var clientId = viewingClientId;
    var fields = {
      title: title,
      instructions: $('cpHwInstructions').value.trim(),
      core_key: $('cpHwCore').value,
      due_date: $('cpHwDue').value || null
    };

    setLoading($('cpHwFormSave'), true, 'Saving…');
    var res;
    if (hwEditingId) {
      res = await sb.from('client_assignments').update(fields).eq('id', hwEditingId).select();
    } else {
      var libId = hwLibraryId;
      if (!libId && $('cpHwSaveLib').checked) {
        var lib = await sb.from('assignment_library').insert({ title: fields.title, instructions: fields.instructions, core_key: fields.core_key, source: 'manual' }).select('id, title, instructions, core_key, category, default_due_days').single();
        if (lib.error) { setLoading($('cpHwFormSave'), false, 'Save assignment'); alert('Could not save to the library: ' + lib.error.message); return; }
        libId = lib.data.id;
        if (hwLibrary) hwLibrary.push(lib.data);
      }
      var ids = [clientId];
      res = await sb.from('client_assignments').insert(ids.map(function(id){
        var row = Object.assign({ client_id: id, status: 'assigned' }, fields);
        if (libId) row.library_id = libId;
        if (hwLibraryId && hwFormCover) row.cover_url = hwFormCover;
        return row;
      })).select();
    }
    setLoading($('cpHwFormSave'), false, 'Save assignment');
    if (res.error) { alert('Could not save assignment: ' + res.error.message); return; }
    closeModal('cpHwFormOverlay');
    if (viewingClientId !== clientId) return;

    (res.data || []).filter(function(r){ return r.client_id === clientId; }).forEach(function(r){
      var m = mapAssignment(r);
      var exists = portalData.assignments.some(function(x){ return x.id === m.id; });
      portalData.assignments = exists
        ? portalData.assignments.map(function(x){ return x.id === m.id ? m : x; })
        : [m].concat(portalData.assignments);
    });
    renderHomeworkTab();
    if (hwOpenId) renderHwSheet();
  });

  // ─── Check-ins tab: weekly pre-call form + history ────────────────────
  var ciEditing = false;   // client chose to edit this week's submission
  var ciNew = false;       // client chose to start a new check-in after this week's was reviewed
  var ciDraft = null;      // { id, existing:{field:[files]}, pending:{field:[File]}, removed:[files] }

  function findPreCall(id){
    return (portalData && portalData.preCallSubmissions || []).filter(function(s){ return String(s.id) === String(id); })[0] || null;
  }

  function thisWeeksPreCall(){
    var ws = startOfWeek(new Date());
    return (portalData.preCallSubmissions || []).filter(function(s){ return s.submittedAt && new Date(s.submittedAt) >= ws; })[0] || null;
  }

  // Once the coach marks a check-in reviewed it moves down to Past
  // check-ins. This week stays "open" up top only while it has a submission
  // that hasn't been reviewed yet.
  function thisWeeksOpenPreCall(){
    return subsForWeek(weekKeyOf(new Date())).filter(function(s){ return !isReviewedStatus(s.status); })[0] || null;
  }
  // This week has been reviewed and nothing new is waiting: the whole week
  // (answers + coach notes) lives in Past check-ins.
  function thisWeekClosed(){
    var subs = subsForWeek(weekKeyOf(new Date()));
    return subs.length > 0 && subs.every(function(s){ return isReviewedStatus(s.status); });
  }

  // ─── Coach's side of the check-in ─────────────────────────────────────
  // One row per client per week in client_checkin_coach_notes, keyed by that
  // week's Monday (scripts/client_checkin_coach_notes.sql and
  // client_checkin_scheduling.sql): Wins, Coach's Objectives, "Went over
  // routine" (calendar_reviewed) and "Next meeting scheduled" (next_scheduled;
  // null = follow the coach's Google Calendar). It fills the right-hand column
  // beside the client's answers, for this week and every past week. Also
  // edited in bulk from the master editor at checkin-notes/.
  //
  // "Next check-in" is client_dashboard.next_session_label, the same line the
  // client sees on their Portal tab, so it only lives in one place.
  var COACH_NOTE_FIELDS = [
    // Checklists for the coach (shared-todo-box.js): tick items off during the call.
    { key:'wins',             label:'Wins',                placeholder:'What went well for them this week?', todo:true },
    { key:'coach_objectives', label:'Coach Agenda', placeholder:'What do you want to cover or push on?', todo:true }
  ];
  var COACH_FLAGS = [
    { key:'calendar_reviewed', label:'Went over routine' },
    { key:'next_scheduled',    label:'Next meeting scheduled' }
  ];
  var CI_CAL_WEEKS = 6;
  var cnTimers = {};
  var cnNextTimer = null;
  var cnSchedCols = true;  // false until client_checkin_scheduling.sql has been run

  function blankCoachNote(){ return { wins:'', coach_objectives:'', calendar_reviewed:false, next_scheduled:null }; }
  function mapCoachNotes(rows){
    var out = {};
    rows.forEach(function(r){
      out[r.week_start] = {
        wins: r.wins || '', coach_objectives: r.coach_objectives || '',
        calendar_reviewed: !!r.calendar_reviewed, next_scheduled: r.next_scheduled == null ? null : !!r.next_scheduled,
        // Set by "Coach checked in" in checkin-notes/ (the week's archived_at).
        checked_in_at: r.archived_at || null
      };
    });
    return out;
  }
  function weekKeyOf(d){ return dayKey(startOfWeek(d)); }
  // "✓ Coach checked in Dec 15" on the client's read-only coach column.
  function coachCheckedInHtml(n){
    var d = n && n.checked_in_at ? new Date(n.checked_in_at) : null;
    if (!d || isNaN(d)) return '';
    return '<span class="cp-cn-checked" title="Your coach checked in with you">✓ Coach checked in '
      + esc(d.toLocaleDateString(undefined, { month:'short', day:'numeric' })) + '</span>';
  }
  function coachNoteFor(wk){ return (portalData && portalData.coachNotes && portalData.coachNotes[wk]) || null; }
  function ensureCoachNote(wk){ return portalData.coachNotes[wk] || (portalData.coachNotes[wk] = blankCoachNote()); }
  function hasCoachNote(n){ return !!(n && (n.wins.trim() || n.coach_objectives.trim())); }
  function hasCoachActivity(n){ return hasCoachNote(n) || !!(n && (n.calendar_reviewed || n.next_scheduled)); }

  // ─── Call prep (coach only) ───────────────────────────────────────────
  // Talking points for the call, from the weekly Fathom review of the last
  // meeting with this client (supabase/functions/checkin-prep →
  // public.client_checkin_prep, scripts/client_checkin_prep.sql). Shown at
  // the top of the coach's column. Never rendered unless isCoachUser, so
  // it's gone in client mode too; clients can't read the table at all.
  var prepTimers = {};
  function mapCallPrep(rows){
    var out = {};
    rows.forEach(function(r){
      out[r.week_start] = { text: r.talking_points || '', title: r.source_title || '', url: r.source_url || '', date: r.source_date || '' };
    });
    return out;
  }
  function prepFor(wk){ return (portalData && portalData.callPrep && portalData.callPrep[wk]) || null; }
  // The first week at or after minWk that has prep (prep can be written
  // ahead for next week's call).
  function upcomingPrepWeek(minWk){
    return Object.keys((portalData && portalData.callPrep) || {}).filter(function(wk){ return wk >= minWk && prepFor(wk).text.trim(); }).sort()[0] || null;
  }
  function prepHtml(wk, editable){
    if (!isCoachUser) return '';
    var p = prepFor(wk);
    if (!p && !editable) return '';
    p = p || { text:'', title:'', url:'', date:'' };
    var src = '';
    if (p.title || p.url || p.date) {
      var label = p.title || 'Last meeting';
      if (p.date) { var d = p.date.split('-').map(Number); label += ' · ' + new Date(d[0], d[1]-1, d[2]).toLocaleDateString(undefined, { month:'short', day:'numeric' }); }
      src = '<p class="cp-cn-hint">From ' + (/^https?:\/\//i.test(p.url) ? '<a href="' + esc(p.url) + '" target="_blank" rel="noopener">' + esc(label) + '</a>' : esc(label)) + '</p>';
    }
    var wkNote = wk > weekKeyOf(new Date()) ? ' · ' + esc(weekKeyLabel(wk)) : '';
    return '<div class="cp-prep" data-prep-week="' + esc(wk) + '">'
      + '<div class="cp-cn-head"><span class="cp-cn-kicker cp-prep-kicker">Call prep · only you see this' + wkNote + '</span><span class="cp-cn-status" data-prep-status></span></div>'
      + src
      + '<textarea class="cp-textarea cp-cn-input cp-prep-input" data-prep-text placeholder="Talking points from your last meeting land here automatically. You can also type or paste them." maxlength="20000">' + esc(p.text) + '</textarea>'
      + '</div>';
  }
  function setPrepStatus(box, text, isError){
    var st = box && box.querySelector('[data-prep-status]');
    if (!st || !st.isConnected) return;
    st.textContent = text;
    st.classList.toggle('is-error', !!isError);
  }
  async function saveCallPrep(clientId, wk, text, box){
    if (!isCoachSession) return;
    setPrepStatus(box, 'Saving…');
    var res = await sb.from('client_checkin_prep').upsert({ client_id: clientId, week_start: wk, talking_points: text, updated_at: new Date().toISOString() }, { onConflict: 'client_id,week_start' });
    if (res.error) { setPrepStatus(box, 'Not saved — ' + (/client_checkin_prep/.test(res.error.message || '') ? 'run scripts/client_checkin_prep.sql' : res.error.message), true); return; }
    setPrepStatus(box, 'Saved');
  }
  function weekKeyLabel(wk){
    var p = wk.split('-').map(Number);
    return 'Week of ' + ciDate(new Date(p[0], p[1]-1, p[2]));
  }
  function fmtMeeting(d){
    return d.toLocaleDateString(undefined, { weekday:'short', month:'short', day:'numeric' })
      + ' · ' + d.toLocaleTimeString(undefined, { hour:'numeric', minute:'2-digit' });
  }
  // True when a "Thu, Nov 27 · 3:00 PM"-style label names a day before today.
  var MEETING_MONTHS = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
  // The day a "Thu, Nov 27 · 3:00 PM" / "Wednesday, December 16th at 6"
  // label names, or null when it names no month and day.
  function meetingLabelDate(label){
    var m = String(label || '').toLowerCase().match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/);
    if (!m) return null;
    var today = new Date(); today.setHours(0, 0, 0, 0);
    var d = new Date(today.getFullYear(), MEETING_MONTHS.indexOf(m[1]), Number(m[2]));
    if (d - today > 183 * 864e5) d.setFullYear(d.getFullYear() - 1);  // "Dec 30" read in January
    else if (today - d > 183 * 864e5) d.setFullYear(d.getFullYear() + 1);  // "Jan 3" read in December
    return d;
  }
  function meetingLabelIsPast(label){
    var d = meetingLabelDate(label);
    if (!d) return false;
    var today = new Date(); today.setHours(0, 0, 0, 0);
    return d < today;
  }

  // ─── Coach's Google Calendar: their next meeting with this client ─────
  // Uses the coach's own Google connection (made on Check-in Notes; same
  // google-calendar-token function and token cache). Coach only — the client
  // sees whatever ends up in "Next check-in".
  var ciCal = { clientId:null, status:'idle', next:null };  // idle | loading | on | off

  async function ciCoachGoogleToken(){
    var key = 'cc_gcal_token_' + ((coachUser && coachUser.id) || '');
    try {
      var c = JSON.parse(localStorage.getItem(key) || 'null');
      if (c && c.t && c.e - Date.now() > 2 * 60 * 1000) return c.t;
    } catch (e) { /* storage off */ }
    var d = await calGoogleServerCall({ action:'token' });
    if (!d || !d.access_token) return null;
    try { localStorage.setItem(key, JSON.stringify({ t:d.access_token, e:Date.now() + (Number(d.expires_in) || 3600) * 1000, m:d.email || '' })); } catch (e) { /* storage off */ }
    return d.access_token;
  }

  // A guest's email (or their email in the booking notes, as Calendly writes
  // it), a "Name x Tyler" title (as on Check-in Notes), their full name in the
  // title, or their first name in a call title such as "Aaron onboarding call".
  function ciEventIsClient(ev, c){
    if (ev.status === 'cancelled' || !ev.start || !ev.start.dateTime) return false;
    var email = String(c.email || '').toLowerCase();
    if (email && (ev.attendees || []).some(function(a){ return String(a.email || '').toLowerCase() === email; })) return true;
    if (email && String(ev.description || '').toLowerCase().indexOf(email) !== -1) return true;
    var title = String(ev.summary || '').toLowerCase().replace(/\s+/g, ' ').trim();
    var name = String(c.name || '').toLowerCase().replace(/\s+/g, ' ').trim();
    var first = name.split(' ')[0];
    if (!first) return false;
    var m = title.match(/^(.+?)\s+(?:x|<>|\/|&)\s+tyler\b/) || title.match(/^tyler(?:\s+wade)?\s+(?:x|<>|\/|&)\s+(.+)$/);
    if (m) return m[1].replace(/[^a-z' -]/g, '').trim().split(' ')[0] === first;
    if (name.indexOf(' ') !== -1 && title.indexOf(name) !== -1) return true;
    var words = title.replace(/[^a-z' -]/g, ' ').split(/\s+/);
    return words.indexOf(first) !== -1 && /onboard|kick-?off|check-?in|coaching|session|call|meeting/.test(title);
  }
  // "Onboarding call · Thu, Dec 4 · 3:00 PM" for an onboarding event, else just the time.
  function ciMeetingLabel(hit){
    var when = fmtMeeting(new Date(hit.start.dateTime));
    return /onboard|kick-?off/i.test(hit.summary || '') ? 'Onboarding call · ' + when : when;
  }

  async function ciLoadCalendar(clientId){
    if (!isCoachUser || !clientId) return;
    if (ciCal.clientId === clientId && ciCal.status !== 'idle') return;
    ciCal = { clientId: clientId, status:'loading', next:null };
    var c = findRosterClient(clientId) || {};
    var found = null, foundEv = null;
    try {
      var token = await ciCoachGoogleToken();
      if (!token) throw new Error('not connected');
      var from = new Date(), to = addDays(from, CI_CAL_WEEKS * 7);
      var terms = [c.email, String(c.name || '').trim().split(' ')[0]].filter(Boolean);
      for (var i = 0; i < terms.length; i++) {
        var r = await fetch('https://www.googleapis.com/calendar/v3/calendars/primary/events?singleEvents=true&orderBy=startTime&maxResults=50'
          + '&timeMin=' + encodeURIComponent(from.toISOString()) + '&timeMax=' + encodeURIComponent(to.toISOString())
          + '&q=' + encodeURIComponent(terms[i]), { headers: { Authorization: 'Bearer ' + token } });
        if (!r.ok) throw new Error('Google Calendar said ' + r.status);
        var hit = ((await r.json()).items || []).filter(function(ev){ return ciEventIsClient(ev, c); })[0];
        if (hit) { var s = new Date(hit.start.dateTime); if (!found || s < found) { found = s; foundEv = hit; } }
      }
      if (ciCal.clientId !== clientId) return;
      ciCal.status = 'on'; ciCal.next = found; ciCal.label = foundEv ? ciMeetingLabel(foundEv) : '';
    } catch (e) {
      if (ciCal.clientId !== clientId) return;
      ciCal.status = 'off';
    }
    // Nothing typed yet, or it's a meeting that's already happened: fill it in
    // from the calendar so the client sees it on their Start Line.
    if (found && viewingClientId === clientId && portalData
        && (!String(portalData.nextSessionLabel || '').trim() || meetingLabelIsPast(portalData.nextSessionLabel))) {
      setNextCheckin(clientId, ciCal.label || fmtMeeting(found));
    }
    refreshCoachParts();
  }

  // Ticked when the calendar shows a next meeting, unless the coach ticked /
  // unticked it by hand.
  function nextScheduledOn(wk, n){
    if (n.next_scheduled != null) return !!n.next_scheduled;
    return wk === weekKeyOf(new Date()) && ciCal.clientId === viewingClientId && ciCal.status === 'on' && !!ciCal.next;
  }

  function calLineHtml(){
    if (ciCal.clientId !== viewingClientId || ciCal.status === 'idle') return '';
    if (ciCal.status === 'loading') return '<p class="cp-cn-hint">Checking your calendar…</p>';
    if (ciCal.status === 'off') return '<p class="cp-cn-hint"><a href="../checkin-notes/">Connect Google Calendar</a> to fill this in from your calendar.</p>';
    if (!ciCal.next) return '<p class="cp-cn-hint">Nothing with them on your calendar in the next ' + CI_CAL_WEEKS + ' weeks.</p>';
    var label = ciCal.label || fmtMeeting(ciCal.next);
    var same = String(portalData.nextSessionLabel || '').trim() === label;
    return '<p class="cp-cn-hint">On your calendar: <b>' + esc(label) + '</b>'
      + (same ? '' : ' <button type="button" class="cp-cn-link" data-cn-usecal>Use this</button>') + '</p>';
  }

  function checksHtml(wk, n){
    var h = '';
    COACH_FLAGS.forEach(function(f){
      var on = f.key === 'next_scheduled' ? nextScheduledOn(wk, n) : !!n[f.key];
      h += '<label class="cp-cn-check"><input type="checkbox" data-cn-flag="' + f.key + '"' + (on ? ' checked' : '') + ' /><span>' + esc(f.label) + '</span></label>';
    });
    if (n.next_scheduled != null && wk === weekKeyOf(new Date()) && ciCal.clientId === viewingClientId && ciCal.status === 'on'
        && n.next_scheduled !== !!ciCal.next) {
      h += '<p class="cp-cn-hint">Next meeting marked by you · <button type="button" class="cp-cn-link" data-cn-reset>use calendar</button></p>';
    }
    return h;
  }

  // The right-hand column for one week. Editable for the coach; read-only
  // for the client (no checkboxes — those are the coach's own checklist).
  function coachColumnHtml(wk, isCurrent, nextOnly){
    var n = coachNoteFor(wk) || blankCoachNote();
    if (isCoachUser && nextOnly) {
      return '<div class="cp-cn" data-cn-week="' + esc(wk) + '"><div class="cp-cn-head"><span class="cp-cn-kicker">Coach</span><span class="cp-cn-status" data-cn-status></span></div>'
        + '<label class="cp-cn-field"><span class="cp-ci-key">Next check-in</span>'
        + '<input type="text" class="cp-ci-input cp-cn-next" data-cn-next maxlength="120" placeholder="e.g. Thu, Nov 27 · 3:00 PM" value="' + esc(portalData.nextSessionLabel || '') + '" /></label>'
        + '<div data-cn-cal>' + calLineHtml() + '</div>'
        + '<p class="cp-cn-hint" style="margin-top:10px;">This week’s notes moved to Past check-ins with the reviewed check-in.</p>'
        + (function(){ var pw = upcomingPrepWeek(dayKey(addDays(startOfWeek(new Date()), 7))); return pw ? prepHtml(pw, true) : ''; })()
        + '</div>';
    }
    if (!isCoachUser && nextOnly) {
      return '<div class="cp-cn is-readonly"><div class="cp-cn-head"><span class="cp-cn-kicker">From your coach</span>' + coachCheckedInHtml(n) + '</div>'
        + '<div class="cp-ci-row"><span class="cp-ci-key">Next check-in</span><div class="cp-ci-value">'
        + esc(portalData.nextSessionLabel || 'Not scheduled yet') + '</div></div></div>';
    }
    if (isCoachUser) {
      var h = '<div class="cp-cn" data-cn-week="' + esc(wk) + '"><div class="cp-cn-head"><span class="cp-cn-kicker">Coach</span><span class="cp-cn-status" data-cn-status></span></div>';
      h += prepHtml(isCurrent ? (upcomingPrepWeek(wk) || wk) : wk, isCurrent);
      if (isCurrent) {
        h += '<label class="cp-cn-field"><span class="cp-ci-key">Next check-in</span>'
          + '<input type="text" class="cp-ci-input cp-cn-next" data-cn-next maxlength="120" placeholder="e.g. Thu, Nov 27 · 3:00 PM" value="' + esc(portalData.nextSessionLabel || '') + '" /></label>'
          + '<div data-cn-cal>' + calLineHtml() + '</div>';
      }
      h += '<div class="cp-cn-checks" data-cn-checks>' + checksHtml(wk, n) + '</div>';
      COACH_NOTE_FIELDS.forEach(function(f){
        h += '<label class="cp-cn-field"><span class="cp-ci-key">' + esc(f.label) + '</span>'
          + '<textarea class="cp-textarea cp-cn-input" ' + (f.todo ? 'data-todo-box' : 'data-note-box') + ' data-cn-field="' + f.key + '" placeholder="' + esc(f.placeholder) + '" maxlength="4000">' + esc(n[f.key]) + '</textarea></label>';
      });
      return h + '</div>';
    }
    var r = '<div class="cp-cn is-readonly"><div class="cp-cn-head"><span class="cp-cn-kicker">From your coach</span>' + coachCheckedInHtml(n) + '</div>';
    if (isCurrent) {
      r += '<div class="cp-ci-row"><span class="cp-ci-key">Next check-in</span><div class="cp-ci-value">'
        + esc(portalData.nextSessionLabel || 'Not scheduled yet') + '</div></div>';
    }
    COACH_NOTE_FIELDS.forEach(function(f){
      if (!n[f.key].trim()) return;
      var shown = f.todo ? n[f.key].replace(/^☐ /gm, '• ').replace(/^☑ /gm, '✓ ') : n[f.key];
      r += '<div class="cp-ci-row"><span class="cp-ci-key">' + esc(f.label) + '</span><div class="cp-ci-value">' + linkify(shown) + '</div></div>';
    });
    if (!hasCoachNote(n)) r += '<p class="cp-cn-hint" style="margin-top:10px;">' + (isCurrent ? 'Your coach’s notes for this week will show here.' : 'No notes from your coach this week.') + '</p>';
    return r + '</div>';
  }

  function renderCiCoachCard(){
    var card = $('cpCiCoachCard');
    // Don't rebuild under the coach's cursor.
    if (card.contains(document.activeElement) && document.activeElement.matches('[data-cn-field],[data-cn-next],[data-prep-text],.cc-todo input,.cc-todo textarea')) { refreshCoachParts(); return; }
    card.innerHTML = coachColumnHtml(weekKeyOf(new Date()), true, thisWeekClosed());
  }

  // Calendar line + checkboxes only, so typing isn't interrupted.
  function refreshCoachParts(){
    if (!portalData) return;
    document.querySelectorAll('#cpCheckinsView [data-cn-week]').forEach(function(box){
      var wk = box.getAttribute('data-cn-week');
      var cal = box.querySelector('[data-cn-cal]'); if (cal) cal.innerHTML = calLineHtml();
      var checks = box.querySelector('[data-cn-checks]'); if (checks) checks.innerHTML = checksHtml(wk, coachNoteFor(wk) || blankCoachNote());
      var next = box.querySelector('[data-cn-next]');
      if (next && next !== document.activeElement) next.value = portalData.nextSessionLabel || '';
    });
  }

  function setCnStatus(box, text, isError){
    var st = box && box.querySelector('[data-cn-status]');
    if (!st || !st.isConnected) return;
    st.textContent = text;
    st.classList.toggle('is-error', !!isError);
  }

  // `n` is the note object captured when editing started, so a save that
  // fires after the coach has moved on still goes to the right client.
  async function saveCoachNote(clientId, wk, n, box){
    if (!isCoachSession) return;
    setCnStatus(box, 'Saving…');
    var row = { client_id: clientId, week_start: wk, wins: n.wins, coach_objectives: n.coach_objectives, updated_at: new Date().toISOString() };
    if (cnSchedCols) { row.calendar_reviewed = !!n.calendar_reviewed; row.next_scheduled = n.next_scheduled; }
    var res = await sb.from('client_checkin_coach_notes').upsert(row, { onConflict: 'client_id,week_start' });
    if (res.error && cnSchedCols && /calendar_reviewed|next_scheduled/.test(res.error.message || '')) {
      cnSchedCols = false;
      delete row.calendar_reviewed; delete row.next_scheduled;
      res = await sb.from('client_checkin_coach_notes').upsert(row, { onConflict: 'client_id,week_start' });
      if (!res.error) { setCnStatus(box, 'Notes saved — checkboxes need scripts/client_checkin_scheduling.sql', true); return; }
    }
    if (res.error) { setCnStatus(box, 'Not saved — ' + res.error.message, true); return; }
    setCnStatus(box, 'Saved');
  }

  async function saveNextCheckin(clientId, label, box){
    setCnStatus(box, 'Saving…');
    var { error } = await sb.from('client_dashboard').upsert({ client_id: clientId, next_session_label: label }, { onConflict: 'client_id' });
    if (error) { setCnStatus(box, 'Not saved — ' + error.message, true); return; }
    setCnStatus(box, 'Saved');
  }

  function setNextCheckin(clientId, label){
    portalData.nextSessionLabel = label;
    renderSessionCard();
    var box = document.querySelector('#cpCiCoachCard [data-cn-week]');
    var input = box && box.querySelector('[data-cn-next]');
    if (input) input.value = label;
    clearTimeout(cnNextTimer);
    saveNextCheckin(clientId, label, box);
    refreshCoachParts();
  }

  function onCoachNoteInput(e){
    if (!isCoachUser || !portalData) return;
    var prepBox = e.target.matches('[data-prep-text]') && e.target.closest('[data-prep-week]');
    if (prepBox) {
      var pClient = viewingClientId, pWk = prepBox.getAttribute('data-prep-week'), pText = e.target.value;
      portalData.callPrep[pWk] = Object.assign(prepFor(pWk) || { title:'', url:'', date:'' }, { text: pText });
      setPrepStatus(prepBox, 'Editing…');
      var pKey = pClient + '|' + pWk;
      clearTimeout(prepTimers[pKey]);
      prepTimers[pKey] = setTimeout(function(){ delete prepTimers[pKey]; saveCallPrep(pClient, pWk, pText, prepBox); }, 700);
      return;
    }
    var box = e.target.closest('[data-cn-week]'); if (!box) return;
    var clientId = viewingClientId;
    if (e.target.matches('[data-cn-next]')) {
      var val = e.target.value;
      portalData.nextSessionLabel = val;
      renderSessionCard();
      setCnStatus(box, 'Editing…');
      clearTimeout(cnNextTimer);
      cnNextTimer = setTimeout(function(){ saveNextCheckin(clientId, val.trim(), box); var cal = box.querySelector('[data-cn-cal]'); if (cal && viewingClientId === clientId) cal.innerHTML = calLineHtml(); }, 700);
      return;
    }
    var ta = e.target.closest('[data-cn-field]'); if (!ta) return;
    var wk = box.getAttribute('data-cn-week');
    var field = ta.getAttribute('data-cn-field');
    var n = ensureCoachNote(wk);
    n[field] = ta.value;
    if (field === 'coach_objectives') renderSessionCard();
    setCnStatus(box, 'Editing…');
    var key = clientId + '|' + wk;
    clearTimeout(cnTimers[key]);
    cnTimers[key] = setTimeout(function(){ delete cnTimers[key]; saveCoachNote(clientId, wk, n, box); }, 700);
  }

  function onCoachFlagChange(e){
    var cb = e.target.closest('[data-cn-flag]'); if (!cb || !isCoachUser || !portalData) return;
    var box = cb.closest('[data-cn-week]');
    var wk = box.getAttribute('data-cn-week');
    var n = ensureCoachNote(wk);
    n[cb.getAttribute('data-cn-flag')] = cb.checked;
    var key = viewingClientId + '|' + wk;
    clearTimeout(cnTimers[key]); delete cnTimers[key];
    saveCoachNote(viewingClientId, wk, n, box);
    box.querySelector('[data-cn-checks]').innerHTML = checksHtml(wk, n);
  }

  function onCoachColumnClick(e){
    if (!isCoachUser || !portalData) return;
    if (e.target.closest('[data-cn-usecal]') && ciCal.next) { setNextCheckin(viewingClientId, ciCal.label || fmtMeeting(ciCal.next)); return; }
    if (e.target.closest('[data-cn-reset]')) {
      var box = e.target.closest('[data-cn-week]');
      var wk = box.getAttribute('data-cn-week');
      var n = ensureCoachNote(wk);
      n.next_scheduled = null;
      saveCoachNote(viewingClientId, wk, n, box);
      box.querySelector('[data-cn-checks]').innerHTML = checksHtml(wk, n);
    }
  }

  ['cpCiCoachCard','cpCiHistory'].forEach(function(id){
    $(id).addEventListener('input', onCoachNoteInput);
    $(id).addEventListener('change', onCoachFlagChange);
    $(id).addEventListener('click', onCoachColumnClick);
  });

  function isReviewedStatus(status){ return /^(reviewed|done)$/i.test(status || ''); }

  function renderCheckinsTab(){
    if (!portalData) return;
    renderCheckinsHeader();
    renderPfSection();
    renderCiFormCard();
    renderCiCoachCard();
    renderCiHistory();
    renderCheckinCard();
    if (isCoachUser) ciLoadCalendar(viewingClientId);
  }

  // "Week 6 of 12 · Week of Monday, 11/23/26" (+ a chip for each milestone
  // form that's open and not sent yet), the tab badge, and the weekly panel's
  // accent while one is open. A milestone form stays open past its week until
  // it's sent, so one missed in week 7 carries into week 8 and says so.
  function renderCheckinsHeader(){
    var own = isOwnPortal();
    var ws = startOfWeek(new Date());
    var t = portalData;
    var prog = t.startsOn ? weekLabel(t) + ' · ' : (t.weekTotal ? 'Week ' + t.weekNow + ' of ' + t.weekTotal + ' · ' : '');
    var open = t.startsOn ? [] : pfCurrentStates().filter(function(m){ return m.state === 'due'; });
    $('cpCiWeekLabel').innerHTML = esc(prog + 'Week of ' + ciDate(ws)
      + (own ? ' — fill this out before your call.' : ''))
      + (open.length ? ' ' + open.map(function(m){
          return pfChip(m.p, m.thisWeek ? m.p.label + ' this week' : m.p.label + ' · from week ' + m.dueWeek, true);
        }).join(' ') : '');
    var panel = $('cpCiWeekPanel');
    panel.classList.toggle('cp-ci-week--mile', !!open.length);
    panel.style.setProperty('--pf', open.length ? open[0].p.color : '');
    var pfDue = own ? open.length : 0;
    setBadge('cpTabBadgeCheckins', (own && !thisWeeksPreCall() ? 1 : 0) + pfDue);
  }

  // One submission's answers, as label / value rows.
  function subAnswersHtml(sub){
    var h = '', any = false;
    PRECALL_FIELDS.forEach(function(f){
      var v = sub[f.key], html;
      if (f.type === 'files') {
        if (!v || !v.length) return;
        html = '<div class="cp-file-list">' + fileRowsHtml(v, 'ci:' + sub.id + ':' + f.key, false) + '</div>';
      } else if (f.type === 'multi') {
        if (!v || !v.length) return;
        html = esc(v.join(', '));
      } else {
        if (!v) return;
        html = linkify(v);
      }
      any = true;
      h += '<div class="cp-ci-row"><span class="cp-ci-key">' + esc(f.label) + '</span><div class="cp-ci-value">' + html + '</div></div>';
    });
    if (sub.url_upload) { any = true; h += '<div class="cp-ci-row"><span class="cp-ci-key">Link</span><div class="cp-ci-value">' + linkify(sub.url_upload) + '</div></div>'; }
    return any ? h : '<p class="cp-cn-hint" style="margin-top:10px;">No answers recorded.</p>';
  }

  // The left-hand column: the client's submission(s) for one week.
  function clientColumnHtml(subs, kicker, emptyText){
    var h = '<div class="cp-cn-head" style="margin-bottom:4px;"><span class="cp-cn-kicker cp-cn-kicker--client">' + esc(kicker) + '</span></div>';
    if (!subs.length) return h + '<p class="cp-body-text" style="margin:8px 0 0;">' + esc(emptyText) + '</p>';
    subs.forEach(function(sub){
      var reviewed = isReviewedStatus(sub.status);
      h += '<div class="cp-ci-sub" id="cpCiSub-' + esc(sub.id) + '"><div class="cp-ci-subhead">'
        + '<span class="cp-ci-date">' + esc(sub.submittedAt ? ciDate(new Date(sub.submittedAt)) : 'Undated') + '</span>'
        + statusPill(sub.status || 'Submitted', reviewed ? '#3d9b37' : '#aa70d7')
        + (isCoachUser ? '<button type="button" class="cp-btn-sm cp-ci-review" data-ci-review="' + esc(sub.id) + '">' + (reviewed ? 'Mark not reviewed' : 'Mark reviewed') + '</button>' : '')
        + '</div>' + subAnswersHtml(sub) + '</div>';
    });
    return h;
  }

  function subsForWeek(wk){
    return (portalData.preCallSubmissions || []).filter(function(s){ return s.submittedAt && weekKeyOf(new Date(s.submittedAt)) === wk; });
  }

  function renderCiFormCard(){
    var cur = thisWeeksOpenPreCall();
    var own = isOwnPortal();
    var closed = thisWeekClosed();
    var card = $('cpCiFormCard');

    if (own && (ciEditing || (!cur && !closed) || ciNew)) {
      var base = ciEditing ? cur : null;
      if (!ciDraft || ciDraft.id !== (base ? base.id : null)) {
        ciDraft = { id: base ? base.id : null, existing: {}, pending: {}, removed: [] };
        PRECALL_FIELDS.forEach(function(f){
          if (f.type !== 'files') return;
          ciDraft.existing[f.key] = base ? base[f.key].slice() : [];
          ciDraft.pending[f.key] = [];
        });
      }
      card.innerHTML = '<div class="cp-cn-head" style="margin-bottom:14px;"><span class="cp-cn-kicker cp-cn-kicker--client">Your check-in</span></div>' + ciFormHtml(base);
      PRECALL_FIELDS.forEach(function(f){ if (f.type === 'files') renderCiFiles(f.key); });
      return;
    }

    var subs = subsForWeek(weekKeyOf(new Date())).filter(function(s){ return !isReviewedStatus(s.status); });
    if (closed) {
      card.innerHTML = '<div class="cp-ci-done"><span class="cp-ci-done-icon" aria-hidden="true">✓</span><div>'
        + '<p class="cp-card-title" style="margin:0;">' + (own ? 'Your coach reviewed this week’s check-in' : 'This week’s check-in is reviewed') + '</p>'
        + '<p class="cp-body-text" style="margin-top:6px;">It’s in Past check-ins below' + (own ? ' with your coach’s notes.' : '.') + '</p>'
        + (own ? '<div class="cp-btn-row"><button type="button" class="cp-btn-sm" data-ci-action="new">Start another check-in</button></div>' : '')
        + '</div></div>';
      return;
    }
    if (own && cur) {
      card.innerHTML = '<div class="cp-ci-done"><span class="cp-ci-done-icon" aria-hidden="true">✓</span><div>'
        + '<p class="cp-card-title" style="margin:0;">This week’s check-in is in</p>'
        + '<p class="cp-body-text" style="margin-top:6px;">Submitted ' + esc(longDate(new Date(cur.submittedAt))) + '. Your coach will review it before your call.</p>'
        + (cur.source === 'portal' ? '<div class="cp-btn-row"><button type="button" class="cp-btn-sm" data-ci-action="edit">Edit this week’s check-in</button></div>' : '')
        + '</div></div>'
        + '<div style="margin-top:18px;">' + clientColumnHtml(subs, 'Your answers', '') + '</div>';
      return;
    }

    card.innerHTML = clientColumnHtml(subs, own ? 'Your check-in' : 'Their check-in', 'No check-in submitted yet this week.');
  }

  function ciFormHtml(sub){
    var h = '<form id="cpCiForm" novalidate>';
    PRECALL_FIELDS.forEach(function(f){
      if (f.legacy) return;
      var v = sub ? sub[f.key] : ((f.type === 'multi' || f.type === 'files') ? [] : '');
      var lid = 'cpCiL_' + f.key;
      h += '<div class="cp-ci-field" data-ci-wrap="'+f.key+'"'+(ciFieldVisible(f, ciValuesFrom(sub)) ? '' : ' hidden')+'><span class="cp-ci-label" id="'+lid+'">'+esc(f.label)+(f.required ? ' *' : '')+'</span>'
        + (f.hint ? '<p class="cp-ci-hint">'+esc(f.hint)+'</p>' : '');
      if (f.type === 'textarea') {
        h += '<textarea class="cp-textarea" data-ci-field="'+f.key+'" aria-labelledby="'+lid+'"'+(f.required?' required':'')+'>'+esc(v)+'</textarea>';
      } else if (f.type === 'text') {
        h += '<input type="text" class="cp-ci-input" data-ci-field="'+f.key+'" aria-labelledby="'+lid+'" value="'+esc(v)+'" placeholder="'+esc(f.placeholder || '')+'" />';
      } else if (f.type === 'choice' || f.type === 'multi') {
        var type = f.type === 'choice' ? 'radio' : 'checkbox';
        h += '<div class="cp-opt-row" role="'+(type === 'radio' ? 'radiogroup' : 'group')+'" aria-labelledby="'+lid+'">';
        f.options.forEach(function(o){
          var checked = f.type === 'choice' ? v === o : v.indexOf(o) !== -1;
          h += '<label class="cp-opt"><input type="'+type+'" name="ci_'+f.key+'" value="'+esc(o)+'"'+(checked?' checked':'')+' /><span>'+esc(o)+'</span></label>';
        });
        h += '</div>';
      } else if (f.type === 'files') {
        h += '<div class="cp-file-list" id="cpCiFiles_'+f.key+'"></div>'
          + '<div class="cp-btn-row" style="margin-top:8px;"><label class="cp-btn-sm">+ Add files<input type="file" multiple hidden data-ci-file-input="'+f.key+'" /></label></div>';
      }
      h += '</div>';
    });
    h += '<div class="cp-btn-row" style="margin-top:28px;"><button type="submit" class="cp-btn-sm cp-btn-sm--primary" id="cpCiSubmit">'+(sub ? 'Save changes' : 'Submit check-in')+'</button>'
      + ((sub || ciNew) ? '<button type="button" class="cp-btn-sm" data-ci-action="cancel">Cancel</button>' : '')
      + '<span class="cp-save-note" id="cpCiNote"></span></div></form>';
    return h;
  }

  // Current answers for the choice/multi fields that drive `showIf`.
  function ciValuesFrom(sub){
    var vals = {};
    PRECALL_FIELDS.forEach(function(f){
      if (f.type !== 'choice' && f.type !== 'multi') return;
      var v = sub ? sub[f.key] : '';
      vals[f.key] = Array.isArray(v) ? v : (v ? [v] : []);
    });
    return vals;
  }

  function ciValuesFromForm(form){
    var vals = {};
    PRECALL_FIELDS.forEach(function(f){
      if (f.type !== 'choice' && f.type !== 'multi') return;
      vals[f.key] = Array.prototype.map.call(form.querySelectorAll('input[name="ci_'+f.key+'"]:checked'), function(c){ return c.value; });
    });
    return vals;
  }

  // A field is visible when its parent is visible and has a matching answer.
  function fieldVisible(fields, f, vals, depth){
    if (f.legacy) return false;
    if (!f.showIf) return true;
    if ((depth || 0) > fields.length) return false; // circular show-if
    var parent = fields.filter(function(p){ return p.key === f.showIf.key; })[0];
    if (!parent || !fieldVisible(fields, parent, vals, (depth || 0) + 1)) return false;
    return (vals[f.showIf.key] || []).some(function(v){ return f.showIf.values.indexOf(v) !== -1; });
  }
  function ciFieldVisible(f, vals, depth){ return fieldVisible(PRECALL_FIELDS, f, vals, depth); }

  function applyCiVisibility(form){
    form = form || $('cpCiForm'); if (!form) return;
    var vals = ciValuesFromForm(form);
    PRECALL_FIELDS.forEach(function(f){
      var wrap = form.querySelector('[data-ci-wrap="'+f.key+'"]');
      if (wrap) wrap.hidden = !ciFieldVisible(f, vals);
    });
  }

  function renderCiFiles(key){
    var el = $('cpCiFiles_' + key); if (!el || !ciDraft) return;
    var h = fileRowsHtml(ciDraft.existing[key], 'ciform:' + key, true);
    ciDraft.pending[key].forEach(function(f, i){
      h += '<div class="cp-file-row"><span aria-hidden="true">📎</span><span class="cp-file-open" style="cursor:default;">'+esc(f.name)+'</span>'
        + '<span class="cp-file-size">'+fmtBytes(f.size)+'</span>'
        + '<button type="button" class="cp-file-remove" data-ci-pending-remove="'+key+'" data-file-idx="'+i+'" aria-label="Remove '+esc(f.name)+'">×</button></div>';
    });
    el.innerHTML = h;
  }

  $('cpCiFormCard').addEventListener('change', function(e){
    if (e.target.matches('input[name^="ci_"]')) { applyCiVisibility(); return; }
    var input = e.target.closest('[data-ci-file-input]'); if (!input || !ciDraft) return;
    var key = input.getAttribute('data-ci-file-input');
    var files = Array.prototype.slice.call(input.files || []);
    input.value = '';
    var tooBig = files.filter(function(f){ return f.size > MAX_UPLOAD_BYTES; });
    ciDraft.pending[key] = ciDraft.pending[key].concat(files.filter(function(f){ return f.size <= MAX_UPLOAD_BYTES; }));
    renderCiFiles(key);
    setNote('cpCiNote', tooBig.length ? ('Skipped (over 50MB): ' + tooBig.map(function(f){ return f.name; }).join(', ')) : '', !!tooBig.length);
  });

  $('cpCiFormCard').addEventListener('click', function(e){
    var act = e.target.closest('[data-ci-action]');
    if (act) {
      var action = act.getAttribute('data-ci-action');
      ciEditing = action === 'edit';
      ciNew = action === 'new';
      ciDraft = null;
      renderCiFormCard();
      return;
    }
    var pend = e.target.closest('[data-ci-pending-remove]');
    if (pend && ciDraft) {
      var pk = pend.getAttribute('data-ci-pending-remove');
      ciDraft.pending[pk].splice(parseInt(pend.getAttribute('data-file-idx'), 10), 1);
      renderCiFiles(pk);
      return;
    }
    var rm = e.target.closest('[data-file-remove-ctx^="ciform:"]');
    if (rm && ciDraft) {
      var key = rm.getAttribute('data-file-remove-ctx').split(':')[1];
      var removed = ciDraft.existing[key].splice(parseInt(rm.getAttribute('data-file-idx'), 10), 1);
      ciDraft.removed = ciDraft.removed.concat(removed);
      renderCiFiles(key);
    }
  });

  $('cpFormBody').addEventListener('submit', function(e){
    e.preventDefault();
    setNote('cpFmPreviewNote', 'Preview only — nothing was sent.');
  });

  $('cpCiFormCard').addEventListener('submit', async function(e){
    e.preventDefault();
    var form = $('cpCiForm');
    if (!form || !ciDraft || !isOwnPortal()) return;
    var clientId = viewingClientId;
    var draft = ciDraft;

    var row = {};
    var vals = ciValuesFromForm(form);
    var shown = {};
    PRECALL_FIELDS.forEach(function(f){
      if (f.legacy) return;
      shown[f.key] = ciFieldVisible(f, vals);
      // Answers to questions that no longer apply are cleared, not kept.
      if (!shown[f.key]) {
        if (f.type !== 'files') row[f.key] = (f.type === 'multi') ? [] : '';
        return;
      }
      if (f.type === 'text' || f.type === 'textarea') {
        row[f.key] = form.querySelector('[data-ci-field="'+f.key+'"]').value.trim();
      } else if (f.type === 'choice') {
        var r = form.querySelector('input[name="ci_'+f.key+'"]:checked');
        row[f.key] = r ? r.value : '';
      } else if (f.type === 'multi') {
        row[f.key] = Array.prototype.map.call(form.querySelectorAll('input[name="ci_'+f.key+'"]:checked'), function(c){ return c.value; });
      }
    });
    var missing = PRECALL_FIELDS.filter(function(f){
      if (!f.required || !shown[f.key]) return false;
      if (f.type === 'files') return !draft.existing[f.key].length && !draft.pending[f.key].length;
      var v = row[f.key];
      return Array.isArray(v) ? !v.length : !v;
    })[0];
    if (missing) {
      setNote('cpCiNote', 'Please answer: ' + missing.label, true);
      var focusEl = form.querySelector('[data-ci-wrap="'+missing.key+'"] textarea, [data-ci-wrap="'+missing.key+'"] input');
      if (focusEl && focusEl.type !== 'radio' && focusEl.type !== 'checkbox' && focusEl.type !== 'file') focusEl.focus();
      return;
    }

    var btn = $('cpCiSubmit');
    btn.disabled = true;
    var stamp = Date.now();
    var uploaded = [];
    var dropped = [];
    try {
      for (var k = 0; k < PRECALL_FIELDS.length; k++) {
        var f = PRECALL_FIELDS[k];
        if (f.type !== 'files' || f.legacy) continue;
        if (!shown[f.key]) {
          // Section hidden: drop its files (removed from storage after save).
          dropped = dropped.concat(draft.existing[f.key]);
          row[f.key] = [];
          continue;
        }
        var added = [];
        for (var i = 0; i < draft.pending[f.key].length; i++) {
          setNote('cpCiNote', 'Uploading ' + draft.pending[f.key][i].name + '…');
          var up = await uploadClientFile(clientId, 'check-ins/' + stamp, draft.pending[f.key][i]);
          added.push(up); uploaded.push(up);
        }
        row[f.key] = draft.existing[f.key].concat(added);
      }
    } catch (err) {
      removeStoredFiles(uploaded);
      btn.disabled = false;
      setNote('cpCiNote', err.message, true);
      return;
    }

    // Custom questions live in the answers jsonb, not their own columns.
    var base = draft.id ? findPreCall(draft.id) : null;
    var answers = Object.assign({}, base ? base.answers : {});
    PRECALL_FIELDS.forEach(function(f){
      if (!f.custom || !(f.key in row)) return;
      answers[f.key] = row[f.key];
      delete row[f.key];
    });
    row.answers = answers;

    setNote('cpCiNote', 'Saving…');
    var res;
    if (draft.id) {
      res = await sb.from('client_pre_call_submissions').update(row).eq('id', draft.id).select().single();
    } else {
      row.client_id = clientId;
      row.source = 'portal';
      row.status = 'Submitted';
      row.submitted_at = new Date().toISOString();
      res = await sb.from('client_pre_call_submissions').insert(row).select().single();
    }
    btn.disabled = false;
    if (res.error) {
      removeStoredFiles(uploaded);
      setNote('cpCiNote', 'Could not save your check-in: ' + res.error.message, true);
      return;
    }
    removeStoredFiles(draft.removed.concat(dropped));
    if (viewingClientId !== clientId) return;

    var saved = mapPreCall(res.data);
    var exists = portalData.preCallSubmissions.some(function(s){ return s.id === saved.id; });
    portalData.preCallSubmissions = exists
      ? portalData.preCallSubmissions.map(function(s){ return s.id === saved.id ? saved : s; })
      : [saved].concat(portalData.preCallSubmissions);
    ciEditing = false; ciNew = false;
    ciDraft = null;
    // Came from /join to fill this out: the call link is unlocked now.
    if (joinFlag() === 'form' && !isCoachSession) { clearJoinFlag(); window.location.href = JOIN_PAGE_URL; return; }
    loadCallGate();
    renderCheckinsTab();
  });

  // Past weeks: one card per week (date + status), collapsed. Opening one
  // shows the same two columns as this week. The ones opened stay open when
  // the list re-renders; cleared per client.
  var ciOpenIds = {};
  var ciOpenFor = null;

  function renderCiHistory(){
    if (ciOpenFor !== viewingClientId) { ciOpenIds = {}; ciOpenFor = viewingClientId; }
    var hist = $('cpCiHistory');
    // Don't rebuild under the coach's cursor.
    if (hist.contains(document.activeElement) && document.activeElement.matches('[data-cn-field],[data-prep-text],.cc-todo input,.cc-todo textarea')) { refreshCoachParts(); return; }
    var thisWk = weekKeyOf(new Date());
    var weeks = {};
    (portalData.preCallSubmissions || []).forEach(function(sub){
      if (!sub.submittedAt) return;
      var wk = weekKeyOf(new Date(sub.submittedAt));
      // This week's check-in joins the list once it's been reviewed.
      if (wk < thisWk || (wk === thisWk && isReviewedStatus(sub.status))) weeks[wk] = true;
    });
    var closed = thisWeekClosed();
    Object.keys(portalData.coachNotes || {}).forEach(function(wk){
      if (wk < thisWk && hasCoachActivity(portalData.coachNotes[wk])) weeks[wk] = true;
    });
    var keys = Object.keys(weeks).sort().reverse();
    if (!keys.length) {
      hist.innerHTML = '<div class="cp-goal-empty">No past check-ins yet.</div>';
      return;
    }
    var own = isOwnPortal();
    hist.innerHTML = keys.map(function(wk){
      var isThis = wk === thisWk;
      var subs = subsForWeek(wk);
      if (isThis) subs = subs.filter(function(s){ return isReviewedStatus(s.status); });
      var first = subs[0];
      var oid = 'wk:' + wk;
      var date = first ? ciDate(new Date(first.submittedAt)) : weekKeyLabel(wk);
      var pill = first
        ? statusPill(first.status || 'Submitted', isReviewedStatus(first.status) ? '#3d9b37' : '#aa70d7')
        : statusPill('No check-in', '#9aa3ad');
      var wkNum = programWeekOf(first ? new Date(first.submittedAt) : parseDay(wk));
      var mile = wkNum ? pfFormsForWeek(wkNum, portalData.weekTotal)[0] : null;
      return '<details class="cp-ci-item' + (mile ? ' cp-ci-item--mile' : '') + '" data-ci-item="' + esc(oid) + '"' + (ciOpenIds[oid] ? ' open' : '')
        + (mile ? ' style="--pf:' + mile.color + '"' : '') + '><summary>'
        + '<span class="cp-ci-date">' + esc(date) + '</span>' + programWeekChips(wkNum) + pill
        + '</summary><div class="cp-ci-body"><div class="cp-ci-cols">'
        + '<div class="cp-ci-col cp-ci-col--client">' + clientColumnHtml(subs, own ? 'Your check-in' : 'Their check-in', 'No check-in submitted that week.') + '</div>'
        + '<div class="cp-ci-col cp-ci-col--coach">' + (isThis && !closed
          ? '<p class="cp-cn-hint">' + (isCoachUser ? 'Your notes for this week are above, with the check-in still to review.' : 'Your coach’s notes for this week are above.') + '</p>'
          : coachColumnHtml(wk, false)) + '</div>'
        + '</div></div></details>';
    }).join('');
  }

  // 'toggle' doesn't bubble, so listen in the capture phase.
  $('cpCiHistory').addEventListener('toggle', function(e){
    var d = e.target; if (!d.matches || !d.matches('[data-ci-item]')) return;
    var id = d.getAttribute('data-ci-item');
    if (d.open) ciOpenIds[id] = true; else delete ciOpenIds[id];
  }, true);

  async function onReviewClick(e){
    var btn = e.target.closest('[data-ci-review]'); if (!btn || !isCoachUser) return;
    var sub = findPreCall(btn.getAttribute('data-ci-review')); if (!sub) return;
    var clientId = viewingClientId;
    var status = isReviewedStatus(sub.status) ? 'Submitted' : 'Reviewed';
    btn.disabled = true;
    var { error } = await sb.from('client_pre_call_submissions').update({ status: status }).eq('id', sub.id);
    btn.disabled = false;
    if (error) { alert('Could not update: ' + error.message); return; }
    if (viewingClientId !== clientId) return;
    sub.status = status;
    renderCiFormCard();
    renderCiCoachCard();
    renderCiHistory();
  }
  $('cpCiHistory').addEventListener('click', onReviewClick);
  $('cpCiFormCard').addEventListener('click', onReviewClick);

  function renderCheckinCard(){
    var cur = thisWeeksPreCall();
    var own = isOwnPortal();
    var total = (portalData.preCallSubmissions || []).length;
    var due = pfCurrentStates().filter(function(m){ return m.state === 'due'; })[0];
    if (due) {
      $('cpCiCardTitle').textContent = own ? 'Your ' + due.p.label.toLowerCase() + ' is ready' : due.p.label + ' due';
      $('cpCiCardBody').textContent = own ? 'A few extra questions this week, on the Check-ins tab.' : 'Week ' + due.dueWeek + ' of ' + portalData.weekTotal + ' — not sent yet.';
      $('cpCiCardCta').textContent = own ? 'Fill it out' : 'View check-ins';
      return;
    }
    $('cpCiCardTitle').textContent = cur ? 'Submitted for this week ✓' : 'Not submitted yet';
    $('cpCiCardBody').textContent = (cur
      ? 'Sent ' + longDate(new Date(cur.submittedAt)) + '.'
      : (own ? 'Fill out your pre-call form before your next session.' : 'No pre-call form this week yet.'))
      + (total ? ' ' + total + ' check-in' + (total === 1 ? '' : 's') + ' on record.' : '');
    $('cpCiCardCta').textContent = (!cur && own) ? 'Fill out check-in' : 'View check-ins';
  }

  // ─── Check-ins tab: milestone forms (midpoint / renewal / offboarding) ─
  // A strip of the program's weeks with the milestone weeks marked in their
  // color, then:
  //   client — each milestone form once its week arrives, highlighted above
  //            the weekly check-in; once sent it folds up with the answers
  //            (editable until the coach marks it reviewed).
  //   coach  — every milestone for this program with its week and status,
  //            the answers, Mark reviewed and Edit questions.
  var pfEditing = {};   // form key → client is editing answers already sent
  var pfOpenKeys = {};  // form key → folded card is open
  var pfOpenFor = null;
  var pfUnsaved = {};   // form key → answers typed but not saved yet (kept across re-renders)

  // Clients never see forms the coach fills in on the call (coachFills).
  function pfCurrentStates(){
    var ms = pfStates(portalData, portalData.programForms || []);
    return isOwnPortal() ? ms.filter(function(m){ return !m.p.coachFills; }) : ms;
  }

  // Program week (1…total) a date falls in, or 0 outside the program.
  function programWeekOf(d){
    var on = parseDay(portalData.onboardDate), total = portalData.weekTotal;
    if (!on || !total || !d) return 0;
    var day = new Date(d); day.setHours(0,0,0,0);
    var w = Math.floor((daysBetween(on, day) - pausedDaysIn(portalData.statusRow, on, day, true)) / 7) + 1;
    return w >= 1 && w <= total ? w : 0;
  }
  // "Week 6 of 12" + the milestone chip(s) for that week.
  function programWeekChips(w){
    if (!w) return '';
    return '<span class="cp-pf-weekchip">Week ' + w + ' of ' + portalData.weekTotal + '</span>'
      + pfFormsForWeek(w, portalData.weekTotal).map(function(p){ return pfChip(p); }).join('');
  }

  function fieldAnswered(f, v){
    if (v == null) return false;
    return Array.isArray(v) ? v.length > 0 : String(v).trim() !== '';
  }
  function pfHasAnswers(row){
    if (!row) return false;
    return Object.keys(row.answers || {}).some(function(k){ return fieldAnswered(null, row.answers[k]); });
  }

  function renderPfSection(){
    var el = $('cpPfSection'); if (!el) return;
    if (pfOpenFor !== viewingClientId) { pfOpenKeys = {}; pfEditing = {}; pfUnsaved = {}; pfOpenFor = viewingClientId; }
    // Don't wipe a form the client is typing into.
    if (el.contains(document.activeElement) && document.activeElement.matches('textarea, input[type="text"]')) return;
    // Something else re-drew the tab (e.g. the weekly check-in was sent):
    // keep whatever's typed into a milestone form so it isn't lost.
    Array.prototype.forEach.call(el.querySelectorAll('[data-pf-form]'), function(form){
      var k = form.getAttribute('data-pf-form'), m = PF_FIELDS[k] && pfStateFor(k);
      if (m) pfUnsaved[k] = pfCollect(form, PF_FIELDS[k], m.row ? m.row.answers : {}).answers;
    });
    var own = isOwnPortal();
    var ms = pfCurrentStates();
    if (!ms.length) {
      el.innerHTML = isCoachUser
        ? '<p class="cp-cn-hint cp-pf-empty">Set this client’s onboarding and offboarding dates to schedule their midpoint, renewal and offboarding check-ins.</p>'
        : '';
      return;
    }
    var h = pfTrackHtml(ms);
    if (own) {
      h += ms.filter(function(m){
        if (m.state === 'upcoming') return false;
        return m.state === 'due' || pfHasAnswers(m.row);
      }).map(pfClientCardHtml).join('');
    } else {
      h += '<div class="cp-pf-list">' + ms.map(pfCoachRowHtml).join('') + '</div>';
    }
    el.innerHTML = '<div class="cp-pf-section">' + h + '</div>';
  }

  function pfTrackHtml(ms){
    var total = portalData.weekTotal, now = portalData.startsOn ? 0 : portalData.weekNow;
    var byWeek = {};
    ms.forEach(function(m){ (byWeek[m.dueWeek] = byWeek[m.dueWeek] || []).push(m); });
    var cells = '';
    for (var w = 1; w <= total; w++) {
      var mm = byWeek[w];
      var title = 'Week ' + w + (mm ? ' · ' + mm.map(function(x){ return x.p.label; }).join(' + ') : '') + (w === now ? ' (this week)' : '');
      cells += '<span class="cp-pf-wk' + (w < now ? ' is-past' : '') + (w === now ? ' is-now' : '') + (mm ? ' is-mile' : '') + '"'
        + (mm ? ' style="--pf:' + mm[0].p.color + '"' : '') + ' title="' + esc(title) + '"></span>';
    }
    var legend = ms.map(function(m){
      return '<span class="cp-pf-legend-item"><span class="cp-pf-dot" style="--pf:' + m.p.color + '"></span>' + esc(m.p.short) + ' · wk ' + m.dueWeek + '</span>';
    }).join('');
    return '<div class="cp-pf-track-wrap">'
      + '<div class="cp-pf-track-head"><span class="cp-goals-section-label" style="margin:0;">Program check-ins</span><span class="cp-pf-legend">' + legend + '</span></div>'
      + '<div class="cp-pf-track" aria-hidden="true">' + cells + '</div></div>';
  }

  function pfPillColor(m){
    return m.state === 'reviewed' ? '#3d9b37' : m.state === 'submitted' ? '#2a9df0' : m.state === 'due' ? m.p.color : '#9aa3ad';
  }

  function pfCoachRowHtml(m){
    var p = m.p, row = m.row;
    var open = m.p.key in pfOpenKeys ? pfOpenKeys[p.key] : (m.state === 'submitted' || (p.coachFills && m.state === 'due'));
    if (p.coachFills) return pfCoachFillRowHtml(m, open);
    var body = pfHasAnswers(row)
      ? pfAnswersHtml(PF_FIELDS[p.key], row.answers)
      : '<p class="cp-body-text" style="margin:0;">' + (row && row.status === 'draft' ? 'They’ve started it but haven’t sent it yet.' : (m.state === 'upcoming' ? 'Opens for them in week ' + m.dueWeek + '.' : 'Not filled in yet.')) + '</p>';
    var btns = '';
    if (m.state === 'submitted') btns += '<button type="button" class="cp-btn-sm cp-btn-sm--primary" data-pf-act="review" data-pf-key="' + p.key + '">Mark reviewed</button>';
    else if (m.state === 'reviewed') btns += '<button type="button" class="cp-btn-sm" data-pf-act="unreview" data-pf-key="' + p.key + '">Mark not reviewed</button>';
    else if (m.state === 'due') btns += '<button type="button" class="cp-btn-sm" data-pf-act="review" data-pf-key="' + p.key + '">Mark done</button>';
    btns += '<button type="button" class="cp-btn-sm" data-pf-act="editq" data-pf-key="' + p.key + '">Edit questions</button>';
    return '<details class="cp-ci-item cp-pf-item" style="--pf:' + p.color + '" data-pf-item="' + p.key + '"' + (open ? ' open' : '') + '><summary>'
      + pfChip(p, p.label, m.state === 'due')
      + '<span class="cp-pf-weekchip">Week ' + m.dueWeek + ' of ' + portalData.weekTotal + '</span>'
      + statusPill(pfStateText(m), pfPillColor(m))
      + (row && row.submittedAt ? '<span class="cp-ci-date cp-pf-sent">' + esc(ciDate(new Date(row.submittedAt))) + '</span>' : '')
      + '</summary><div class="cp-ci-body cp-pf-body">' + body
      + '<div class="cp-btn-row" style="margin-top:16px;">' + btns + '<span class="cp-save-note" id="cpPfNote_' + p.key + '"></span></div>'
      + '</div></details>';
  }

  // A form the coach fills in on the call (the final-call reflection): the
  // questions are fillable right here, and saving marks it done.
  function pfCoachFillRowHtml(m, open){
    var p = m.p, row = m.row;
    var sent = !!(row && (row.status === 'submitted' || row.status === 'reviewed'));
    var body;
    if (!sent || pfEditing[p.key]) {
      body = '<p class="cp-body-text" style="margin:0 0 18px;">' + esc(p.lede) + '</p>'
        + pfFormHtml(p.key, PF_FIELDS[p.key], pfUnsaved[p.key] || (row ? row.answers : {}), { sent: sent, editing: !!pfEditing[p.key], submitLabel: 'Save reflection' })
        + '<div class="cp-btn-row" style="margin-top:12px;"><button type="button" class="cp-btn-sm" data-pf-act="editq" data-pf-key="' + p.key + '">Edit questions</button></div>';
    } else {
      body = pfAnswersHtml(PF_FIELDS[p.key], row.answers)
        + '<div class="cp-btn-row" style="margin-top:16px;">'
        + '<button type="button" class="cp-btn-sm" data-pf-act="edit" data-pf-key="' + p.key + '">Edit answers</button>'
        + '<button type="button" class="cp-btn-sm" data-pf-act="editq" data-pf-key="' + p.key + '">Edit questions</button>'
        + '<span class="cp-save-note" id="cpPfNote_' + p.key + '"></span></div>';
    }
    var stateText = sent ? 'Filled in' : (m.state === 'upcoming' ? 'Final call · week ' + m.dueWeek : 'Fill in on the call');
    return '<details class="cp-ci-item cp-pf-item" style="--pf:' + p.color + '" data-pf-item="' + p.key + '"' + (open ? ' open' : '') + '><summary>'
      + pfChip(p, p.label, m.state === 'due')
      + '<span class="cp-pf-weekchip">Week ' + m.dueWeek + ' of ' + portalData.weekTotal + '</span>'
      + statusPill(stateText, sent ? '#3d9b37' : pfPillColor(m))
      + (row && row.submittedAt ? '<span class="cp-ci-date cp-pf-sent">' + esc(ciDate(new Date(row.submittedAt))) + '</span>' : '')
      + '</summary><div class="cp-ci-body cp-pf-body">' + body + '</div></details>';
  }

  function pfClientCardHtml(m){
    var p = m.p, row = m.row;
    var sent = !!(row && (row.status === 'submitted' || row.status === 'reviewed'));
    if (!sent || pfEditing[p.key]) {
      return '<div class="cp-panel cp-pf-card" style="--pf:' + p.color + '">'
        + '<div class="cp-pf-card-head">' + pfChip(p, m.thisWeek ? 'This week' : (sent ? 'Week ' + m.dueWeek + ' of ' + portalData.weekTotal : 'Carried over from week ' + m.dueWeek), true)
        + '<h3 class="cp-card-title" style="margin:0;">' + esc(p.label) + '</h3></div>'
        + '<p class="cp-body-text" style="margin:8px 0 22px;">' + esc(p.lede) + '</p>'
        + pfFormHtml(p.key, PF_FIELDS[p.key], pfUnsaved[p.key] || (row ? row.answers : {}), { sent: sent, editing: !!pfEditing[p.key] })
        + '</div>';
    }
    var open = !!pfOpenKeys[p.key];
    return '<details class="cp-ci-item cp-pf-item" style="--pf:' + p.color + '" data-pf-item="' + p.key + '"' + (open ? ' open' : '') + '><summary>'
      + pfChip(p, p.label)
      + statusPill(row.status === 'reviewed' ? 'Reviewed by your coach' : 'Sent', row.status === 'reviewed' ? '#3d9b37' : '#2a9df0')
      + (row.submittedAt ? '<span class="cp-ci-date cp-pf-sent">' + esc(ciDate(new Date(row.submittedAt))) + '</span>' : '')
      + '</summary><div class="cp-ci-body cp-pf-body">' + pfAnswersHtml(PF_FIELDS[p.key], row.answers)
      + (row.status === 'submitted' ? '<div class="cp-btn-row" style="margin-top:16px;"><button type="button" class="cp-btn-sm" data-pf-act="edit" data-pf-key="' + p.key + '">Edit answers</button></div>' : '')
      + '</div></details>';
  }

  // Answers as label / value rows (hidden questions too, if answered).
  function pfAnswersHtml(fields, answers){
    var h = '';
    fields.forEach(function(f){
      var v = answers ? answers[f.key] : null;
      if (!fieldAnswered(f, v)) return;
      var html = f.type === 'multi' && Array.isArray(v) ? esc(v.join(', '))
        : f.type === 'scale' ? '<span class="cp-pf-scale-val">' + esc(String(v)) + '</span> / 5'
        : f.type === 'date' ? esc(pfDateText(v))
        : linkify(String(v));
      h += '<div class="cp-ci-row"><span class="cp-ci-key">' + esc(f.label) + '</span><div class="cp-ci-value">' + html + '</div></div>';
    });
    return h || '<p class="cp-cn-hint" style="margin-top:0;">No answers recorded.</p>';
  }

  function todayKeyPf(){ var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function pfDateText(v){
    var m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' }) : String(v);
  }

  // The fill-in form. opts: { sent, editing, preview, idPrefix, noteId }.
  function pfFormHtml(formKey, fields, answers, opts){
    opts = opts || {};
    answers = answers || {};
    var idp = (opts.idPrefix || 'cpPf') + '_' + formKey + '_';
    var vals = pfValuesFrom(fields, answers);
    var h = '<form class="cp-pf-form" data-pf-form="' + formKey + '"' + (opts.preview ? ' id="cpFmPreviewForm"' : '') + ' novalidate>';
    fields.forEach(function(f){
      if (f.legacy) return;
      var v = answers[f.key];
      var lid = idp + f.key;
      h += '<div class="cp-ci-field" data-pf-wrap="' + f.key + '"' + (fieldVisible(fields, f, vals) ? '' : ' hidden') + '>'
        + '<span class="cp-ci-label" id="' + lid + '">' + esc(f.label) + (f.required ? ' *' : '') + '</span>'
        + (f.hint ? '<p class="cp-ci-hint">' + esc(f.hint) + '</p>' : '');
      if (f.type === 'textarea') {
        h += '<textarea class="cp-textarea" data-pf-field="' + f.key + '" aria-labelledby="' + lid + '">' + esc(v || '') + '</textarea>';
      } else if (f.type === 'text') {
        h += '<input type="text" class="cp-ci-input" data-pf-field="' + f.key + '" aria-labelledby="' + lid + '" value="' + esc(v || '') + '" />';
      } else if (f.type === 'date') {
        h += '<input type="date" class="cp-ci-input" style="max-width:240px;" data-pf-field="' + f.key + '" aria-labelledby="' + lid + '" value="' + esc(/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : '') + '" max="' + todayKeyPf() + '" />';
      } else {
        var multi = f.type === 'multi';
        var options = f.type === 'scale' ? ['1','2','3','4','5'] : (f.options || []);
        var cur = Array.isArray(v) ? v : (v != null && v !== '' ? [String(v)] : []);
        h += '<div class="cp-opt-row' + (f.type === 'scale' ? ' cp-pf-scale' : '') + '" role="' + (multi ? 'group' : 'radiogroup') + '" aria-labelledby="' + lid + '">';
        options.forEach(function(o){
          h += '<label class="cp-opt"><input type="' + (multi ? 'checkbox' : 'radio') + '" name="pf_' + f.key + '" value="' + esc(o) + '"' + (cur.indexOf(o) !== -1 ? ' checked' : '') + ' /><span>' + esc(o) + '</span></label>';
        });
        h += '</div>';
        if (f.type === 'scale') h += '<p class="cp-ci-hint" style="margin-top:6px;">1 = not great · 5 = excellent</p>';
      }
      h += '</div>';
    });
    var noteId = opts.noteId || ('cpPfNote_' + formKey);
    h += '<div class="cp-btn-row" style="margin-top:28px;">'
      + '<button type="submit" class="cp-btn-sm cp-btn-sm--primary">' + (opts.sent ? 'Save changes' : esc(opts.submitLabel || 'Send to your coach')) + '</button>'
      + (!opts.sent ? '<button type="button" class="cp-btn-sm" data-pf-act="draft" data-pf-key="' + formKey + '">Save draft</button>' : '')
      + (opts.editing ? '<button type="button" class="cp-btn-sm" data-pf-act="cancel" data-pf-key="' + formKey + '">Cancel</button>' : '')
      + '<span class="cp-save-note" id="' + noteId + '"></span></div></form>';
    return h;
  }

  // Current answers for the choice-type questions that drive `showIf`.
  function pfValuesFrom(fields, answers){
    var vals = {};
    fields.forEach(function(f){
      if (f.type !== 'choice' && f.type !== 'multi' && f.type !== 'scale') return;
      var v = answers[f.key];
      vals[f.key] = Array.isArray(v) ? v : (v != null && v !== '' ? [String(v)] : []);
    });
    return vals;
  }
  function pfValuesFromForm(form, fields){
    var vals = {};
    fields.forEach(function(f){
      if (f.type !== 'choice' && f.type !== 'multi' && f.type !== 'scale') return;
      vals[f.key] = Array.prototype.map.call(form.querySelectorAll('input[name="pf_' + f.key + '"]:checked'), function(c){ return c.value; });
    });
    return vals;
  }
  function pfApplyVisibility(form, fields){
    var vals = pfValuesFromForm(form, fields);
    fields.forEach(function(f){
      var wrap = form.querySelector('[data-pf-wrap="' + f.key + '"]');
      if (wrap) wrap.hidden = !fieldVisible(fields, f, vals);
    });
  }

  // Reads the form into an answers object. Questions that are hidden by
  // show-if are dropped; answers to questions the coach has since hidden
  // from the form are kept.
  function pfCollect(form, fields, prev){
    var vals = pfValuesFromForm(form, fields);
    var answers = Object.assign({}, prev || {});
    var missing = null;
    fields.forEach(function(f){
      if (f.legacy) return;
      delete answers[f.key];
      if (!fieldVisible(fields, f, vals)) return;
      var v;
      if (f.type === 'text' || f.type === 'textarea' || f.type === 'date') v = form.querySelector('[data-pf-field="' + f.key + '"]').value.trim();
      else if (f.type === 'multi') v = vals[f.key];
      else v = vals[f.key][0] || '';
      if (fieldAnswered(f, v)) answers[f.key] = v;
      else if (f.required && !missing) missing = f;
    });
    return { answers: answers, missing: missing };
  }

  function pfStateFor(key){ return pfCurrentStates().filter(function(m){ return m.p.key === key; })[0] || null; }

  // Only a missing table means the setup script wasn't run; anything else
  // (a policy, a duplicate…) shows Supabase's own message.
  function pfErrorText(err){
    var msg = err.message || '';
    var missing = err.code === '42P01' || err.code === 'PGRST205'
      || (/client_program_forms/.test(msg) && /does not exist|schema cache/i.test(msg) && !/column/i.test(msg));
    return missing ? 'run scripts/client_program_forms.sql in Supabase first' : msg;
  }

  // Writes this program's row for a form: updates it if there is one.
  // If this page didn't know about a row that's already there (saved in
  // another tab, or by the client while the coach had it open), the insert
  // hits the unique key: update that row instead, keeping it sent if it was.
  async function pfWrite(clientId, m, patch){
    patch.updated_at = new Date().toISOString();
    if (m.row) return sb.from('client_program_forms').update(patch).eq('id', m.row.id).select().single();
    var start = portalData.onboardDate || null;
    var res = await sb.from('client_program_forms').insert(Object.assign({
      client_id: clientId, form_key: m.p.key, program_start: start
    }, patch)).select().single();
    if (!res.error || res.error.code !== '23505') return res;
    var q = sb.from('client_program_forms').select('id, status, submitted_at').eq('client_id', clientId).eq('form_key', m.p.key);
    var found = await (start ? q.eq('program_start', start) : q.is('program_start', null)).maybeSingle();
    if (found.error || !found.data) return res;
    var sent = found.data.status === 'submitted' || found.data.status === 'reviewed';
    if (sent && patch.status === 'draft') patch.status = found.data.status;
    if (found.data.submitted_at) delete patch.submitted_at;
    return sb.from('client_program_forms').update(patch).eq('id', found.data.id).select().single();
  }

  function pfStore(clientId, data){
    if (viewingClientId !== clientId || !portalData) return;
    var saved = mapProgramForm(data);
    var list = (portalData.programForms || []).filter(function(r){ return r.id !== saved.id; });
    portalData.programForms = [saved].concat(list);
    renderIntakeCard();
  }

  async function pfSaveAnswers(key, status){
    var form = document.querySelector('#cpPfSection [data-pf-form="' + key + '"]');
    var m = pfStateFor(key);
    var coachFill = !!(m && m.p.coachFills && isCoachUser && !isOwnPortal());
    if (!form || !m || !(isOwnPortal() || coachFill)) return;
    var clientId = viewingClientId;
    var noteId = 'cpPfNote_' + key;
    var got = pfCollect(form, PF_FIELDS[key], m.row ? m.row.answers : {});
    var sent = m.row && (m.row.status === 'submitted' || m.row.status === 'reviewed');
    if (sent) status = m.row.status;
    // The coach filled it in on the call: nothing left to review.
    if (coachFill && status === 'submitted') status = 'reviewed';
    if (status !== 'draft' && got.missing) {
      setNote(noteId, 'Please answer: ' + got.missing.label, true);
      return;
    }
    var patch = { answers: got.answers, status: status };
    if (status !== 'draft' && !(m.row && m.row.submittedAt)) patch.submitted_at = new Date().toISOString();
    Array.prototype.forEach.call(form.querySelectorAll('button'), function(b){ b.disabled = true; });
    setNote(noteId, 'Saving…');
    var res = await pfWrite(clientId, m, patch);
    if (res.error) {
      Array.prototype.forEach.call(form.querySelectorAll('button'), function(b){ b.disabled = false; });
      setNote(noteId, 'Could not save: ' + pfErrorText(res.error), true);
      return;
    }
    pfStore(clientId, res.data);
    if (viewingClientId !== clientId) return;
    if (status === 'draft') { delete pfUnsaved[key]; setNote(noteId, 'Draft saved.'); Array.prototype.forEach.call(form.querySelectorAll('button'), function(b){ b.disabled = false; }); return; }
    pfEditing[key] = false;
    pfOpenKeys[key] = false;
    if (document.activeElement) document.activeElement.blur();
    renderCheckinsTab();
    delete pfUnsaved[key];
  }

  async function pfSetStatus(key, status){
    var m = pfStateFor(key); if (!m || !isCoachUser) return;
    var clientId = viewingClientId;
    var patch = { status: status };
    if (!m.row) patch.answers = {};
    var res = await pfWrite(clientId, m, patch);
    if (res.error) { setNote('cpPfNote_' + key, 'Could not update: ' + pfErrorText(res.error), true); return; }
    pfStore(clientId, res.data);
    if (viewingClientId !== clientId) return;
    renderPfSection();
    renderCheckinsHeader();
  }

  $('cpPfSection').addEventListener('change', function(e){
    var form = e.target.closest('[data-pf-form]');
    if (form && e.target.matches('input[name^="pf_"]')) pfApplyVisibility(form, PF_FIELDS[form.getAttribute('data-pf-form')]);
  });

  $('cpPfSection').addEventListener('submit', function(e){
    var form = e.target.closest('[data-pf-form]'); if (!form) return;
    e.preventDefault();
    pfSaveAnswers(form.getAttribute('data-pf-form'), 'submitted');
  });

  $('cpPfSection').addEventListener('click', function(e){
    var btn = e.target.closest('[data-pf-act]'); if (!btn) return;
    var key = btn.getAttribute('data-pf-key'), act = btn.getAttribute('data-pf-act');
    if (act === 'draft') { pfSaveAnswers(key, 'draft'); return; }
    if (act === 'edit') { pfEditing[key] = true; renderPfSection(); return; }
    if (act === 'cancel') { pfEditing[key] = false; if (document.activeElement) document.activeElement.blur(); renderPfSection(); delete pfUnsaved[key]; return; }
    if (act === 'review') { btn.disabled = true; pfSetStatus(key, 'reviewed'); return; }
    if (act === 'unreview') { btn.disabled = true; pfSetStatus(key, 'submitted'); return; }
    if (act === 'editq') openFormEditor(key);
  });

  // 'toggle' doesn't bubble, so listen in the capture phase.
  $('cpPfSection').addEventListener('toggle', function(e){
    var d = e.target; if (!d.matches || !d.matches('[data-pf-item]')) return;
    pfOpenKeys[d.getAttribute('data-pf-item')] = d.open;
  }, true);

  // ─── Coach: check-in form editor ──────────────────────────────────────
  // Edits a draft copy of one form's questions: the weekly check-in
  // (PRECALL_FIELDS, saved to public.form_settings key 'pre_call') or a
  // milestone form (PF_FIELDS[key] + when it's due, saved as 'pf_<key>').
  // Every client gets the saved version on their next load.
  var fmForm = 'pre_call';
  var fmDraft = [];
  var fmDue = null;
  var fmOpenKey = null;
  var fmMode = 'edit';
  var fmDirty = false;

  function fmIsPre(){ return fmForm === 'pre_call'; }
  function fmTypes(){ return fmIsPre() ? PRECALL_FIELD_TYPES : PF_FIELD_TYPES; }
  function fmNormalize(list){ return fmIsPre() ? normalizePreCallFields(list) : normalizePfFields(list); }
  function fmLiveFields(){ return fmIsPre() ? PRECALL_FIELDS : PF_FIELDS[fmForm]; }
  function fmFormLabel(key){ return key === 'pre_call' ? 'Weekly check-in' : pfDef(key).label; }

  function fmTypeLabel(t){ var x = fmTypes().filter(function(y){ return y.key === t; })[0]; return x ? x.label : t; }
  var FQ = window.CC_PRECALL;  // delete / put back helpers, shared with the Coach Agenda's Form tab
  function fmFind(key){ return fmDraft.filter(function(f){ return f.key === key; })[0] || null; }
  function fmCopy(list){ return JSON.parse(JSON.stringify(list)); }

  function fmSetDirty(d){
    fmDirty = d;
    setNote('cpFormNote', d ? 'Unsaved changes' : '');
  }

  var FM_LEDES = {
    pre_call: 'Every client fills this out before their call. Reword, reorder, add or delete questions, and use “Only show when” to ask a question based on an earlier answer. Nothing changes for clients until you save.',
    midpoint: 'Shows up on a client’s Check-ins tab at the halfway point of their program, on top of that week’s check-in. Nothing changes for clients until you save.',
    renewal: 'Shows up near the end of a client’s program (clients see it as “Next phase planning”) so you can plan what’s next: continuing, their split, cut or bulk. Nothing changes for clients until you save.',
    offboarding: 'The end-of-program reflection. You fill it in with the client on their final call; clients don’t see it.',
    onboarding: 'New clients fill this in right after they first sign in and set their password, before they see the rest of their portal (it was the Notion “Chasing Change Audit”). Use “Only show when” on the cores question to ask core-specific questions. Nothing changes for clients until you save.'
  };

  async function openFormEditor(formKey){
    if (!isCoachSession) return;
    formKey = formKey === 'pre_call' || pfDef(formKey) ? formKey : 'pre_call';
    $('cpFormOverlay').hidden = false;
    document.body.style.overflow = 'hidden';
    fmForm = formKey;
    fmRenderHead();
    $('cpFormBody').innerHTML = '<p class="cp-caption">Loading…</p>';
    if (fmIsPre()) await loadPreCallForm(); else await loadProgramForms();
    if (fmForm !== formKey) return; // switched while loading
    fmDraft = FQ.arrange(fmCopy(fmLiveFields()));
    fmDue = fmIsPre() || !PF_DUE[fmForm] ? null : Object.assign({}, PF_DUE[fmForm]);
    fmOpenKey = null;
    fmMode = 'edit';
    fmSetDirty(false);
    fmRender();
  }

  // Title, intro and the form picker (weekly / midpoint / renewal / offboarding).
  function fmRenderHead(){
    $('cpFormTitle').textContent = fmFormLabel(fmForm);
    $('cpFormLede').textContent = FM_LEDES[fmForm] || '';
    $('cpFmSwitch').hidden = !fmIsPre();
    $('cpFmForms').innerHTML = ['pre_call', 'onboarding'].concat(PROGRAM_FORMS.map(function(p){ return p.key; })).map(function(k){
      var p = pfDef(k);
      return '<button type="button" class="cp-fm-form' + (k === fmForm ? ' is-active' : '') + '" data-fm-form="' + k + '">'
        + (p ? '<span class="cp-pf-dot" style="--pf:' + p.color + '"></span>' : '') + esc(k === 'pre_call' ? 'Weekly' : p.short) + '</button>';
    }).join('');
  }


  $('cpFmForms').addEventListener('click', function(e){
    var b = e.target.closest('[data-fm-form]'); if (!b) return;
    var k = b.getAttribute('data-fm-form');
    if (k === fmForm) return;
    if (fmDirty && !confirm('Discard your unsaved changes to the ' + fmFormLabel(fmForm).toLowerCase() + '?')) return;
    openFormEditor(k);
  });

  function closeFormEditor(){
    if (fmDirty && !confirm('Discard your unsaved changes to the ' + fmFormLabel(fmForm).toLowerCase() + '?')) return;
    $('cpFormOverlay').hidden = true;
    document.body.style.overflow = '';
  }

  // Swap the live field list for the draft while running fn (used by preview).
  function fmWithDraft(fn){
    var live = PRECALL_FIELDS;
    PRECALL_FIELDS = normalizePreCallFields(fmCleaned());
    try { return fn(); } finally { PRECALL_FIELDS = live; }
  }

  function fmRender(){
    Array.prototype.forEach.call(document.querySelectorAll('[data-fm-mode]'), function(b){
      b.classList.toggle('is-active', b.getAttribute('data-fm-mode') === fmMode);
    });
    $('cpFormAdd').hidden = fmMode !== 'edit';
    if (fmMode === 'preview' && !fmIsPre()) {
      $('cpFormBody').innerHTML = '<p class="cp-ci-hint">This is what clients see. Try different answers to check which questions show up. Nothing here is saved.</p>'
        + '<div class="cp-fm-preview">' + pfFormHtml(fmForm, normalizePfFields(fmCleaned()), {}, { preview: true, idPrefix: 'cpFmPv', noteId: 'cpFmPreviewNote' }) + '</div>';
      return;
    }
    if (fmMode === 'preview') {
      var html = fmWithDraft(function(){ return ciFormHtml(null); })
        .replace('id="cpCiForm"', 'id="cpFmPreviewForm"')
        .replace('id="cpCiSubmit"', 'id="cpFmPreviewSubmit"')
        .replace('id="cpCiNote"', 'id="cpFmPreviewNote"');
      $('cpFormBody').innerHTML = '<p class="cp-ci-hint">This is what clients see. Try different answers to check which questions show up. Nothing here is saved.</p>'
        + '<div class="cp-fm-preview">' + html + '</div>';
      return;
    }
    var h = fmDue ? fmDueHtml() : '';
    h += '<div class="cp-fm-list">';
    FQ.asked(fmDraft).forEach(function(f, i){ h += fmQuestionHtml(f, i); });
    $('cpFormBody').innerHTML = h + '</div>' + FQ.removedHtml(fmDraft, esc);
  }

  // Milestone forms: when the form shows up for clients.
  function fmDueHtml(){
    var ex = [8, 12, 24].map(function(n){
      var w = fmDue.mode === 'half' ? Math.ceil(n / 2) : Math.max(1, n - fmDue.weeks);
      return 'week ' + w + ' of ' + n;
    }).join(', ');
    return '<div class="cp-fm-due">'
      + '<label class="cp-ci-hint" for="cpFmDueMode">Shows up for clients</label>'
      + '<div class="cp-fm-row">'
      + '<select class="cp-select" id="cpFmDueMode" data-fm-due="mode">'
      + '<option value="half"' + (fmDue.mode === 'half' ? ' selected' : '') + '>Halfway through the program</option>'
      + '<option value="before_end"' + (fmDue.mode === 'before_end' ? ' selected' : '') + '>A set number of weeks before the end</option>'
      + '</select>'
      + (fmDue.mode === 'before_end'
        ? '<label class="cp-fm-check"><input type="number" class="cp-ci-input cp-fm-due-n" min="0" max="52" data-fm-due="weeks" value="' + fmDue.weeks + '" aria-label="Weeks before the end" /> weeks before the end' + (fmDue.weeks === 0 ? ' (final week)' : '') + '</label>'
        : '')
      + '</div>'
      + '<p class="cp-ci-hint" style="margin:8px 0 0;">For example: ' + esc(ex) + '. It stays open until they send it.</p>'
      + '</div>';
  }

  function fmQuestionHtml(f, i){
    var open = fmOpenKey === f.key;
    var parent = f.showIf ? fmFind(f.showIf.key) : null;
    var chips = '<span class="cp-fm-chip">'+esc(fmTypeLabel(f.type))+'</span>'
      + (f.required ? '<span class="cp-fm-chip">Required</span>' : '')
      + (parent ? '<span class="cp-fm-chip cp-fm-chip--if">Only if “'+esc(parent.label)+'” is '+esc(f.showIf.values.join(' or '))+'</span>' : '')
      + (f.legacy ? '<span class="cp-fm-chip cp-fm-chip--off">Hidden from clients</span>' : '');
    var h = '<div class="cp-fm-q'+(f.legacy ? ' is-hidden' : '')+(f.custom && f._new ? ' is-new' : '')+'" data-fm-key="'+esc(f.key)+'">'
      + '<div class="cp-fm-q-head" data-fm-toggle>'
      + '<span class="cp-fm-q-num">'+(i + 1)+'</span>'
      + '<div class="cp-fm-q-main"><div class="cp-fm-q-label">'+esc(f.label)+'</div><div class="cp-fm-q-meta">'+chips+'</div></div>'
      + '<button type="button" class="cp-fm-move" data-fm-move="-1" aria-label="Move up"'+(i === 0 ? ' disabled' : '')+'>↑</button>'
      + '<button type="button" class="cp-fm-move" data-fm-move="1" aria-label="Move down"'+(i === FQ.asked(fmDraft).length - 1 ? ' disabled' : '')+'>↓</button>'
      + '<button type="button" class="cp-fm-move cp-fm-del" data-fm-act="delete" aria-label="Delete question" title="Delete question">×</button>'
      + '</div>';
    h += '<div class="cp-fm-q-body"'+(open ? '' : ' hidden')+'>';
    h += '<div><label class="cp-ci-hint">Question</label><input type="text" class="cp-ci-input" data-fm="label" value="'+esc(f.label)+'" maxlength="200" /></div>';
    h += '<div><label class="cp-ci-hint">Help text (optional)</label><input type="text" class="cp-ci-input" data-fm="hint" value="'+esc(f.hint || '')+'" maxlength="300" /></div>';
    if (f.custom) {
      h += '<div><label class="cp-ci-hint">Answer type</label><select class="cp-select" data-fm="type">'
        + fmTypes().map(function(t){ return '<option value="'+t.key+'"'+(t.key === f.type ? ' selected' : '')+'>'+esc(t.label)+'</option>'; }).join('')
        + '</select></div>';
    } else {
      h += '<p class="cp-ci-hint" style="margin:0;">Answer type: '+esc(fmTypeLabel(f.type))+' — this is one of the original Notion questions, so its type is fixed.</p>';
    }
    if (f.type === 'choice' || f.type === 'multi') {
      h += '<div><label class="cp-ci-hint">Answer choices — one per line</label><textarea class="cp-textarea" data-fm="options">'+esc((f.options || []).join('\n'))+'</textarea></div>';
    }
    h += '<div class="cp-fm-row"><label class="cp-fm-check"><input type="checkbox" data-fm="required"'+(f.required ? ' checked' : '')+' /> Required</label></div>';

    // Conditional logic: any other pick-one / pick-any question can drive this one.
    var parents = fmDraft.filter(function(p){ return !p.removed && p.key !== f.key && (p.type === 'choice' || p.type === 'multi'); });
    h += '<div class="cp-fm-if"><label class="cp-ci-hint">Only show when…</label>'
      + '<select class="cp-select" data-fm="ifKey"><option value="">Always show this question</option>'
      + parents.map(function(p){ return '<option value="'+esc(p.key)+'"'+(parent && parent.key === p.key ? ' selected' : '')+'>'+esc(p.label)+'</option>'; }).join('')
      + '</select>';
    if (parent) {
      h += '<p class="cp-ci-hint" style="margin:10px 0 6px;">…the answer is any of:</p><div class="cp-fm-row">'
        + (parent.options || []).map(function(o){
            return '<label class="cp-fm-check"><input type="checkbox" data-fm-ifval value="'+esc(o)+'"'+(f.showIf.values.indexOf(o) !== -1 ? ' checked' : '')+' /> '+esc(o)+'</label>';
          }).join('')
        + '</div>';
    }
    h += '</div>';
    h += '<div class="cp-fm-row">'
      + '<button type="button" class="cp-btn-sm" data-fm-act="hide">'+(f.legacy ? 'Show to clients' : 'Hide from clients')+'</button>'
      + '<button type="button" class="cp-btn-sm cp-btn-sm--danger" data-fm-act="delete">Delete question</button>'
      + '</div>';
    return h + '</div></div>';
  }

  // The draft as it will be stored: options trimmed, stale show-if answers dropped.
  function fmCleaned(){
    return fmDraft.map(function(f){
      var o = { key:f.key, type:f.type, label:String(f.label || '').trim() || 'Untitled question' };
      if (f.hint) o.hint = String(f.hint).trim();
      if (f.placeholder) o.placeholder = f.placeholder;
      if (f.required) o.required = true;
      if (f.legacy) o.legacy = true;
      if (f.removed) o.removed = true;
      if (f.type === 'choice' || f.type === 'multi') o.options = (f.options || []).map(function(x){ return String(x).trim(); }).filter(Boolean);
      if (f.showIf) {
        var p = fmFind(f.showIf.key);
        var vals = p ? f.showIf.values.filter(function(v){ return (p.options || []).indexOf(v) !== -1; }) : [];
        if (vals.length) o.showIf = { key:f.showIf.key, values:vals };
      }
      return o;
    });
  }

  function fmUpdateHead(card, f){
    var label = card.querySelector('.cp-fm-q-label');
    if (label) label.textContent = f.label || 'Untitled question';
  }

  // ?open=checkin-form (the "Form" switch on the check-in notes page)
  // opens this editor once the coach dashboard is up.
  function openDeepLinkedTool(){
    var q = new URLSearchParams(window.location.search);
    // ?open=curriculum / ?open=database come from the coach nav on other pages.
    var open = q.get('open');
    // ?open=form-onboarding etc.: the form picker on the Coach Agenda page.
    var oneForm = open === 'checkin-form' ? 'pre_call' : /^form-/.test(open || '') && pfDef(open.slice(5)) ? open.slice(5) : '';
    if (!oneForm && open !== 'curriculum' && open !== 'database' && open !== 'forms') return;
    // Coach tabs stay in the URL (setCoachSection keeps ?open= current), so
    // a refresh or Back lands on the same tab; the form editor is one-off.
    if (oneForm || !(isCoachUser && state.view === 'coach')) {
      q.delete('open');
      var search = q.toString() ? '?' + q.toString() : '';
      writeUrl(window.location.pathname + search + window.location.hash);
    }
    if (!(isCoachUser && state.view === 'coach')) return;
    if (oneForm) openFormEditor(oneForm);
    else setCoachSection(open);
  }
  $('cpFormOverlay').addEventListener('click', function(e){ if (e.target.closest('[data-close-form]')) closeFormEditor(); });

  Array.prototype.forEach.call(document.querySelectorAll('[data-fm-mode]'), function(b){
    b.addEventListener('click', function(){ fmMode = b.getAttribute('data-fm-mode'); fmRender(); });
  });

  // Typing: update the draft in place (no re-render, so focus stays put).
  $('cpFormBody').addEventListener('input', function(e){
    var el = e.target.closest('[data-fm]'); if (!el) return;
    var card = el.closest('[data-fm-key]'); var f = card && fmFind(card.getAttribute('data-fm-key')); if (!f) return;
    var prop = el.getAttribute('data-fm');
    if (prop === 'label' || prop === 'hint') { f[prop] = el.value; if (prop === 'label') fmUpdateHead(card, f); fmSetDirty(true); }
    if (prop === 'options') { f.options = el.value.split('\n'); fmSetDirty(true); }
  });

  $('cpFormBody').addEventListener('change', function(e){
    // Preview: re-run the show/hide rules against the draft.
    var pv = $('cpFmPreviewForm');
    if (pv && pv.contains(e.target)) {
      if (fmIsPre()) fmWithDraft(function(){ applyCiVisibility(pv); });
      else pfApplyVisibility(pv, normalizePfFields(fmCleaned()));
      return;
    }
    var due = e.target.closest('[data-fm-due]');
    if (due && fmDue) {
      if (due.getAttribute('data-fm-due') === 'mode') { fmDue.mode = due.value; if (fmDue.mode === 'before_end' && !fmDue.weeks) fmDue.weeks = 2; }
      else fmDue.weeks = Math.max(0, Math.min(52, parseInt(due.value, 10) || 0));
      fmSetDirty(true);
      fmRender();
      return;
    }

    var el = e.target.closest('[data-fm], [data-fm-ifval]'); if (!el) return;
    var card = el.closest('[data-fm-key]'); var f = card && fmFind(card.getAttribute('data-fm-key')); if (!f) return;
    var prop = el.getAttribute('data-fm');
    if (prop === 'options') {
      f.options = el.value.split('\n').map(function(x){ return x.trim(); }).filter(Boolean);
    } else if (prop === 'required') {
      f.required = el.checked;
    } else if (prop === 'type') {
      f.type = el.value;
      if ((f.type === 'choice' || f.type === 'multi') && !(f.options || []).filter(Boolean).length) f.options = ['Yes','No'];
      // Questions that depended on this one no longer can if it isn't a choice.
      if (f.type !== 'choice' && f.type !== 'multi') fmDraft.forEach(function(c){ if (c.showIf && c.showIf.key === f.key) delete c.showIf; });
    } else if (prop === 'ifKey') {
      if (el.value) { var p = fmFind(el.value); f.showIf = { key: el.value, values: p && p.options && p.options.length ? [p.options[0]] : [] }; }
      else delete f.showIf;
    } else if (el.hasAttribute('data-fm-ifval')) {
      f.showIf.values = Array.prototype.map.call(card.querySelectorAll('[data-fm-ifval]:checked'), function(c){ return c.value; });
    } else {
      return;
    }
    fmSetDirty(true);
    fmRender();
  });

  $('cpFormBody').addEventListener('click', function(e){
    var back = e.target.closest('[data-fm-restore]');
    if (back) {
      var g = fmFind(back.getAttribute('data-fm-restore')); if (!g) return;
      fmDraft = FQ.restore(fmDraft, g);
      fmSetDirty(true); fmRender();
      return;
    }
    var card = e.target.closest('[data-fm-key]'); if (!card) return;
    var key = card.getAttribute('data-fm-key');
    var f = fmFind(key); if (!f) return;
    var mv = e.target.closest('[data-fm-move]');
    if (mv) {
      var i = fmDraft.indexOf(f), j = i + parseInt(mv.getAttribute('data-fm-move'), 10);
      if (j < 0 || j >= FQ.asked(fmDraft).length) return;
      fmDraft.splice(i, 1); fmDraft.splice(j, 0, f);
      fmSetDirty(true); fmRender();
      return;
    }
    var act = e.target.closest('[data-fm-act]');
    if (act) {
      var a = act.getAttribute('data-fm-act');
      if (a === 'hide') f.legacy = !f.legacy;
      if (a === 'delete') {
        var prof = fmForm === 'onboarding' && ONB_PROFILE_KEYS.indexOf(key) !== -1
          ? 'New clients’ profiles are filled in from this answer, so without it you’d add it to their profile by hand.' : '';
        if (!FQ.confirmRemove(fmDraft, f, prof)) return;
        fmDraft = FQ.remove(fmDraft, f);
        fmOpenKey = null;
      }
      fmSetDirty(true); fmRender();
      return;
    }
    if (e.target.closest('[data-fm-toggle]')) {
      fmOpenKey = fmOpenKey === key ? null : key;
      fmRender();
    }
  });

  $('cpFormAdd').addEventListener('click', function(){
    var key = 'q_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    fmDraft = FQ.arrange(fmDraft.concat([{ key:key, type:'text', label:'New question', hint:'', custom:true, _new:true }]));
    fmOpenKey = key;
    fmSetDirty(true);
    fmRender();
    var card = document.querySelector('[data-fm-key="'+key+'"]');
    if (card) { card.scrollIntoView({ block:'center', behavior:'smooth' }); var inp = card.querySelector('[data-fm="label"]'); if (inp) { inp.focus(); inp.select(); } }
  });

  $('cpFormReset').addEventListener('click', function(){
    if (!confirm('Reset to the original questions? Questions you added will be removed when you save, and past answers to them will no longer show.')) return;
    if (fmIsPre()) fmDraft = fmCopy(normalizePreCallFields(DEFAULT_PRECALL_FIELDS));
    else { fmDraft = fmCopy(normalizePfFields(pfDef(fmForm).defaults)); fmDue = pfDef(fmForm).due ? normalizePfDue(null, pfDef(fmForm).due) : null; }
    fmOpenKey = null;
    fmSetDirty(true);
    fmRender();
  });

  $('cpFormSave').addEventListener('click', async function(){
    var fields = fmCleaned();
    var empty = fields.filter(function(f){ return (f.type === 'choice' || f.type === 'multi') && !f.options.length; })[0];
    if (empty) { setNote('cpFormNote', '“' + empty.label + '” needs at least one answer choice.', true); return; }
    if (!fields.filter(function(f){ return !f.legacy; }).length) { setNote('cpFormNote', 'Keep at least one question showing.', true); return; }
    var btn = $('cpFormSave');
    var formKey = fmForm;
    btn.disabled = true;
    setNote('cpFormNote', 'Saving…');
    var row = formKey === 'pre_call'
      ? { key:'pre_call', fields:fields }
      : { key:'pf_' + formKey, fields: pfDef(formKey).due ? { questions:fields, due:normalizePfDue(fmDue, pfDef(formKey).due) } : { questions:fields } };
    row.updated_at = new Date().toISOString();
    var { error } = await sb.from('form_settings').upsert(row);
    btn.disabled = false;
    if (error) { setNote('cpFormNote', 'Could not save: ' + error.message, true); return; }
    if (formKey === 'pre_call') {
      PRECALL_FIELDS = normalizePreCallFields(fields);
    } else {
      PF_FIELDS[formKey] = normalizePfFields(fields);
      if (row.fields.due) PF_DUE[formKey] = row.fields.due;
    }
    if (fmForm !== formKey) return;
    fmDraft = FQ.arrange(fmCopy(fmLiveFields()));
    fmSetDirty(false);
    setNote('cpFormNote', 'Saved — clients see the new form next time they open it.');
    if (coachSection === 'forms') renderFormsList(false);
    fmRender();
    // Re-read open check-ins against the new questions.
    if (portalData && portalData.preCallSubmissions) {
      if (formKey === 'pre_call') portalData.preCallSubmissions = portalData.preCallSubmissions.map(function(sub){ return mapPreCall(sub._row); });
      renderCheckinsTab();
    }
    // A new due week moves the milestone chips on the roster.
    if (formKey !== 'pre_call' && state.view === 'coach') loadRoster();
  });

  // ─── Education tab: competencies + review questions ──────────────────
  // One shared list for every client (scripts/education_competencies.sql):
  // core -> competency, each built by master assignments from the Assignment
  // Library — like TEKS for students. A competency's timeline is the span of
  // its assignments' weeks (B.9 … B.11 -> "Weeks 9–11"); the coach sets their
  // order with ↑ ↓ (stored in `position`). The coach edits them in Competencies
  // and every client's portal shows the change on its next load.
  // Review questions (education_questions) show under the competency whose
  // title matches their `competency` text. Clients answer them out loud on
  // calls and the coach ticks each one per client
  // (client_competency_question_checks). A competency is Achieved (light green)
  // once every linked assignment is complete and every question is ticked.
  var eduCore = null;   // core shown on the Education tab

  function coreLabel(key){
    var d = CORE_DEFS.filter(function(c){ return c.key === key; })[0];
    return d ? d.label : key;
  }

  function compMap(r){
    return { id:r.id, coreKey:r.core_key || 'body', title:r.title || '', description:r.description || '',
      libraryIds:(r.library_ids || []).filter(Boolean), position:r.position || 0 };
  }
  function compLibMap(rows){
    var m = {};
    (rows || []).forEach(function(r){ m[r.id] = r; });
    return m;
  }
  function compByWeek(a, b){
    var wa = a.week == null ? 999 : a.week, wb = b.week == null ? 999 : b.week;
    return wa - wb || String(a.title).localeCompare(String(b.title));
  }
  // The competency's linked assignments that still exist, earliest week first.
  function compItems(c, lib){
    return c.libraryIds.map(function(id){ return lib[id]; }).filter(Boolean).sort(compByWeek);
  }
  // { start, end, first, last } from the linked assignments' weeks, or null.
  function compSpan(c, lib){
    var dated = compItems(c, lib).filter(function(i){ return i.week != null; });
    if (!dated.length) return null;
    return { start: dated[0].week, end: dated[dated.length - 1].week, first: dated[0], last: dated[dated.length - 1] };
  }
  function compSpanText(span){
    if (!span) return 'No weeks yet';
    var weeks = span.start === span.end ? 'Week ' + span.start : 'Weeks ' + span.start + '–' + span.end;
    var a = libCode(span.first), b = libCode(span.last);
    return weeks + (a ? ' · ' + (a === b ? a : a + ' → ' + b) : '');
  }
  // The coach's own order (↑ ↓ in Competencies), stored in `position`.
  function compSort(list){
    return list.slice().sort(function(x, y){
      return x.position - y.position || x.title.localeCompare(y.title);
    });
  }
  function compQuestions(c, qs){
    var t = c.title.trim().toLowerCase();
    return qs.filter(function(q){ return q.coreKey === c.coreKey && q.competency.trim().toLowerCase() === t; });
  }

  // Questions grouped by competency, in curriculum order.
  function groupByCompetency(qs){
    var order = [], groups = {};
    qs.slice().sort(function(a, b){ return a.position - b.position; }).forEach(function(q){
      var k = q.competency.trim() || 'General';
      if (!groups[k]) { groups[k] = []; order.push(k); }
      groups[k].push(q);
    });
    return order.map(function(k){ return { name:k, items:groups[k] }; });
  }

  // counts: core -> { c: competencies, q: questions }
  function coreChipsHtml(counts, active, attr, disableEmpty){
    return CORE_DEFS.map(function(c){
      var n = counts[c.key] || { c:0, q:0 };
      var sub = n.c ? n.c + (n.c === 1 ? ' competency' : ' competencies')
        : n.q ? n.q + ' question' + (n.q === 1 ? '' : 's') : 'Coming soon';
      var empty = !n.c && !n.q;
      return '<button type="button" role="tab" class="cp-core-chip'+(c.key === active ? ' is-active' : '')+'" aria-selected="'+(c.key === active)+'" '+attr+'="'+c.key+'"'+(disableEmpty && empty ? ' disabled' : '')+'>'
        + '<span class="cp-dot" style="background:'+c.color+'"></span>'+esc(c.label)+'<small>'+esc(sub)+'</small></button>';
    }).join('');
  }
  function eduCounts(comps, qs){
    var counts = {};
    function bump(k, f){ if (!counts[k]) counts[k] = { c:0, q:0 }; counts[k][f]++; }
    comps.forEach(function(c){ bump(c.coreKey, 'c'); });
    qs.forEach(function(q){ bump(q.coreKey, 'q'); });
    return counts;
  }

  function eduCheckMap(rows){
    var m = {};
    (rows || []).forEach(function(r){ if (r.question_id) m[r.question_id] = true; });
    return m;
  }

  // Where this client is with a competency, from their own homework and the
  // review questions the coach has ticked. Achieved = every linked assignment
  // complete and every question ticked.
  var COMP_STATE_LABELS = { achieved:'Achieved', progress:'In progress', now:'Up now', upcoming:'Upcoming' };
  function compState(c, lib, wk){
    var items = compItems(c, lib);
    var rows = items.map(function(i){ return trackRow(i); });
    var done = rows.filter(function(r){ return r && r.status === 'complete'; }).length;
    var checks = portalData.eduChecks || {};
    var qs = compQuestions(c, portalData.eduQuestions || []).sort(function(a, b){ return a.position - b.position; });
    var ticked = qs.filter(function(q){ return checks[q.id]; }).length;
    var span = compSpan(c, lib);
    var total = items.length + qs.length;
    var st = total && done === items.length && ticked === qs.length ? 'achieved'
      : rows.some(Boolean) || ticked ? 'progress'
      : span && wk && wk >= span.start && wk <= span.end ? 'now' : 'upcoming';
    return { items: items, rows: rows, done: done, qs: qs, ticked: ticked, span: span, st: st, total: total };
  }

  function compCardHtml(c, lib, qs, wk, maxWeek){
    var s = compState(c, lib, wk);
    var h = '<div class="cp-comp-card is-' + s.st + '">'
      + '<div class="cp-comp-top"><div><p class="cp-comp-span">' + esc(compSpanText(s.span)) + '</p>'
      + '<h3 class="cp-comp-title">' + esc(c.title) + '</h3></div>'
      + '<span class="cp-comp-state is-' + s.st + '">' + (s.st === 'achieved' ? '✓ ' : '') + esc(COMP_STATE_LABELS[s.st])
      + (s.total && s.st !== 'achieved' ? ' · ' + (s.done + s.ticked) + '/' + s.total : '') + '</span></div>';
    if (s.span && maxWeek) {
      var left = (s.span.start - 1) / maxWeek * 100, width = (s.span.end - s.span.start + 1) / maxWeek * 100;
      h += '<div class="cp-comp-bar" aria-hidden="true"><span class="cp-comp-bar-fill" style="left:' + left.toFixed(2) + '%;width:' + width.toFixed(2) + '%"></span>'
        + (wk && wk <= maxWeek ? '<span class="cp-comp-bar-now" style="left:' + ((wk - 0.5) / maxWeek * 100).toFixed(2) + '%" title="Week ' + wk + '"></span>' : '')
        + '</div>';
    }
    if (c.description) h += '<p class="cp-comp-desc">' + esc(c.description) + '</p>';
    if (s.items.length) {
      h += '<div class="cp-comp-chips">' + s.items.map(function(i, n){
        var r = s.rows[n], code = libCode(i);
        var cls = !r ? 'is-none' : r.status === 'complete' ? 'is-done' : 'is-open';
        return '<span class="cp-comp-chip ' + cls + '" title="' + esc(!r ? 'Not assigned yet' : (TRACK_LABELS[r.status] || r.status)) + '">'
          + (cls === 'is-done' ? '✓ ' : '') + (code ? '<b>' + esc(code) + '</b> ' : '') + esc(i.title) + '</span>';
      }).join('') + '</div>';
    }
    if (s.qs.length) {
      var checks = portalData.eduChecks || {};
      h += '<p class="cp-comp-qlabel">Be ready to answer · ' + s.ticked + '/' + s.qs.length + '</p><ul class="cp-comp-qs">'
        + s.qs.map(function(q){
          var on = !!checks[q.id];
          return '<li class="cp-comp-q' + (on ? ' is-checked' : '') + '"><label>'
            + '<input type="checkbox" data-edu-check="' + esc(q.id) + '"' + (on ? ' checked' : '') + (isCoachUser ? '' : ' disabled')
            + ' aria-label="' + esc((on ? 'Answered: ' : 'Mark answered: ') + q.question) + '" />'
            + '<span>' + esc(q.question) + '</span></label></li>';
        }).join('') + '</ul>';
    }
    return h + '</div>';
  }

  function renderEducationTab(){
    if (!portalData) return;
    var qs = portalData.eduQuestions || [];
    var comps = portalData.competencies || [];
    var lib = portalData.compLib || {};
    $('cpEduAddBtn').hidden = !isCoachUser;
    $('cpEduSummary').textContent = comps.length
      ? 'The skills you\'ll own by the end of your program, in the order you\'ll build them.'
      : qs.length ? 'Be ready to answer these out loud on our calls.' : '';

    var counts = eduCounts(comps, qs);
    if (!eduCore || !counts[eduCore]) {
      eduCore = (CORE_DEFS.filter(function(c){ return counts[c.key]; })[0] || CORE_DEFS[0]).key;
    }
    var any = comps.length || qs.length;
    $('cpEduCoreChips').hidden = !any;
    $('cpEduCoreChips').innerHTML = coreChipsHtml(counts, eduCore, 'data-edu-core', true);

    var h = '';
    if (!any) {
      h = '<div class="cp-goal-empty">' + (isCoachUser ? 'No competencies yet — use “Edit competencies” to add them.' : 'Your coach is building these — check back soon.') + '</div>';
    }
    var wk = portalData.startsOn ? 0 : (portalData.weekNow || 0);
    var coreComps = compSort(comps.filter(function(c){ return c.coreKey === eduCore; }), lib);
    var maxWeek = Math.max(portalData.weekTotal || 0, coreComps.reduce(function(m, c){ var s = compSpan(c, lib); return s ? Math.max(m, s.end) : m; }, 0));
    if (coreComps.length) {
      h += '<div class="cp-comp-list">' + coreComps.map(function(c){ return compCardHtml(c, lib, qs, wk, maxWeek); }).join('') + '</div>';
    }
    // Questions not under a competency keep their own groups.
    var titles = {};
    coreComps.forEach(function(c){ titles[c.title.trim().toLowerCase()] = true; });
    var loose = qs.filter(function(q){ return q.coreKey === eduCore && !titles[q.competency.trim().toLowerCase()]; });
    groupByCompetency(loose).forEach(function(g){
      h += '<div class="cp-edu-group"><p class="cp-goals-section-label">'+esc(g.name)+'</p><div class="cp-edu-list">'
        + g.items.map(function(q){ return '<div class="cp-edu-card"><p class="cp-edu-q">'+esc(q.question)+'</p></div>'; }).join('')
        + '</div></div>';
    });
    $('cpEduList').innerHTML = h;
    renderEduCard();
  }

  $('cpEduCoreChips').addEventListener('click', function(e){
    var b = e.target.closest('[data-edu-core]'); if (!b || b.disabled) return;
    eduCore = b.getAttribute('data-edu-core');
    renderEducationTab();
  });

  // The coach ticks a review question once the client has answered it on a call.
  $('cpEduList').addEventListener('change', async function(e){
    var box = e.target.closest('[data-edu-check]'); if (!box) return;
    if (!isCoachUser || !portalData || !viewingClientId) { box.checked = !box.checked; return; }
    var qid = box.getAttribute('data-edu-check'), on = box.checked, cid = viewingClientId;
    box.disabled = true;
    var r = on
      ? await sb.from('client_competency_question_checks').upsert({ client_id: cid, question_id: qid }, { onConflict: 'client_id,question_id' })
      : await sb.from('client_competency_question_checks').delete().eq('client_id', cid).eq('question_id', qid);
    if (viewingClientId !== cid || !portalData) return;
    if (r.error) {
      box.disabled = false; box.checked = !on;
      alert('Could not save the tick: ' + r.error.message + (/relation|does not exist|schema cache/i.test(r.error.message) ? '\n\nRun scripts/client_competency_question_checks.sql in Supabase.' : ''));
      return;
    }
    if (!portalData.eduChecks) portalData.eduChecks = {};
    if (on) portalData.eduChecks[qid] = true; else delete portalData.eduChecks[qid];
    renderEducationTab();
  });

  function renderEduCard(){
    var qs = portalData.eduQuestions || [];
    var comps = portalData.competencies || [];
    var lib = portalData.compLib || {};
    $('cpEduCard').hidden = !comps.length && !qs.length;
    if (!comps.length && !qs.length) return;
    var counts = eduCounts(comps, qs);
    var cores = CORE_DEFS.filter(function(c){ return counts[c.key]; });
    $('cpEduCardMeta').textContent = cores.map(function(c){ return c.label; }).join(' · ');
    if (!comps.length) {
      $('cpEduCardTitle').textContent = qs.length + ' competency question' + (qs.length === 1 ? '' : 's');
      $('cpEduCardBody').textContent = 'Review these before your calls — you\'ll answer them out loud.';
      return;
    }
    var wk = portalData.startsOn ? 0 : (portalData.weekNow || 0);
    var states = compSort(comps, lib).map(function(c){ return { c: c, s: compState(c, lib, wk) }; });
    var won = states.filter(function(x){ return x.s.st === 'achieved'; }).length;
    $('cpEduCardTitle').textContent = won + ' of ' + comps.length + (comps.length === 1 ? ' competency' : ' competencies') + ' achieved';
    var next = states.filter(function(x){ return x.s.st !== 'achieved'; })[0];
    $('cpEduCardBody').textContent = next ? 'Next up: ' + next.c.title + ' (' + compSpanText(next.s.span) + ')' : 'Every competency achieved — nice work.';
  }

  async function reloadEducation(clientId){
    var res = await Promise.all([
      sb.from('education_questions').select('*').order('position'),
      sb.from('education_competencies').select('*').order('position'),
      sb.rpc('competency_assignments'),
      sb.from('client_competency_question_checks').select('question_id').eq('client_id', clientId)
    ]);
    if (viewingClientId !== clientId || !portalData) return;
    portalData.eduChecks = eduCheckMap(res[3].data || []);
    portalData.eduQuestions = (res[0].data || []).map(curMap);
    portalData.competencies = (res[1].data || []).map(compMap);
    portalData.compLib = compLibMap(res[2].data || []);
    renderEducationTab();
  }

  // ─── Coach: competencies + question editor ───────────────────────────
  var curBank = [];       // [{ id, coreKey, competency, question, position }]
  var compBank = [];      // [{ id, coreKey, title, description, libraryIds, position }]
  var compReady = true;   // false until scripts/education_competencies.sql is run
  var curCore = 'body';

  function curMap(r){ return { id:r.id, coreKey:r.core_key, competency:r.competency || '', question:r.question, position:r.position || 0 }; }
  function curFind(id){ return curBank.filter(function(q){ return q.id === id; })[0] || null; }
  function compFind(id){ return compBank.filter(function(c){ return c.id === id; })[0] || null; }
  function curLib(){ return compLibMap(hwLibrary || []); }

  // The coach nav's Competencies tab. From a client's Education tab
  // ("Edit competencies") it leaves the client and opens that tab.
  function openCurriculum(){
    if (!isCoachUser) return;
    if (eduCore) curCore = eduCore;
    if (state.view !== 'coach') exitClientPortalView();
    setCoachSection('curriculum');
  }

  async function loadCurriculum(){
    $('cpCurBody').innerHTML = '<p class="cp-caption">Loading…</p>';
    $('cpCompBody').innerHTML = '';
    setNote('cpCompNote', '');
    setNote('cpCompNote', '');
    var res = await Promise.all([
      sb.from('education_questions').select('*').order('position'),
      sb.from('education_competencies').select('*').order('position'),
      hwLibrary === null ? sb.from('assignment_library').select('*').is('archived_at', null).order('title') : Promise.resolve(null)
    ]);
    if (res[0].error) { $('cpCurBody').innerHTML = '<p class="cp-save-note is-error">Could not load the curriculum: '+esc(res[0].error.message)+'</p>'; return; }
    curBank = (res[0].data || []).map(curMap);
    compReady = !res[1].error;
    compBank = (res[1].data || []).map(compMap);
    if (res[2]) hwLibrary = res[2].error ? [] : (res[2].data || []);
    curRender();
  }

  // One competency in the coach editor: the title reads like a heading and
  // edits in place; timeline, core and delete sit on a quiet line above it.
  // ↑ ↓ set its place in the list (the order clients see). Its review
  // questions are listed and added right under it.
  function curRowHtml(q, i, len){
    return '<div class="cp-cur-row" data-cur-id="'+esc(q.id)+'"><span class="cp-cur-row-n">'+(i + 1)+'.</span><textarea class="cp-cur-q" data-cur-q rows="1" aria-label="Question">'+esc(q.question)+'</textarea>'
      + '<div class="cp-cur-row-actions"><button type="button" data-cur-move="-1" aria-label="Move up" title="Move up"'+(i === 0 ? ' disabled' : '')+'>↑</button><button type="button" data-cur-move="1" aria-label="Move down" title="Move down"'+(i === len - 1 ? ' disabled' : '')+'>↓</button><button type="button" data-cur-del aria-label="Delete question" title="Delete question">✕</button></div></div>';
  }
  function compEditHtml(c, lib, n, total){
    var items = compItems(c, lib);
    var linked = {};
    c.libraryIds.forEach(function(id){ linked[id] = true; });
    var h = '<div class="cp-comp-edit" data-comp-id="' + esc(c.id) + '">'
      + '<div class="cp-comp-edit-meta">'
      + '<span class="cp-comp-edit-n">' + n + '</span>'
      + '<button type="button" class="cp-comp-move" data-comp-move="-1" aria-label="Move competency up" title="Move up"' + (n === 1 ? ' disabled' : '') + '>↑</button>'
      + '<button type="button" class="cp-comp-move" data-comp-move="1" aria-label="Move competency down" title="Move down"' + (n === total ? ' disabled' : '') + '>↓</button>'
      + '<span class="cp-comp-edit-span">' + esc(compSpanText(compSpan(c, lib))) + '</span>'
      + '<select class="cp-comp-core" data-comp-core aria-label="Core" title="Move to another core">' + CORE_DEFS.map(function(d){
          return '<option value="' + d.key + '"' + (d.key === c.coreKey ? ' selected' : '') + '>' + esc(d.label) + '</option>';
        }).join('') + '</select>'
      + '<button type="button" class="cp-comp-del" data-comp-del aria-label="Delete competency" title="Delete competency">Delete</button></div>'
      + '<input type="text" class="cp-comp-title-input" data-comp-title value="' + esc(c.title) + '" maxlength="120" placeholder="Competency name" aria-label="Competency name" />'
      + '<textarea class="cp-comp-desc-input" data-comp-desc rows="2" placeholder="Add a description — what can a client do once they have this?" aria-label="Description">' + esc(c.description) + '</textarea>'
      + '<p class="cp-comp-edit-sub">Built by</p>'
      + '<div class="cp-comp-chips">';
    h += items.map(function(i){
      var code = libCode(i);
      return '<span class="cp-comp-chip is-link">' + (code ? '<b>' + esc(code) + '</b> ' : '') + esc(i.title)
        + '<button type="button" data-comp-unlink="' + esc(i.id) + '" aria-label="Unlink ' + esc(i.title) + '" title="Unlink">✕</button></span>';
    }).join('');
    var gone = c.libraryIds.length - items.length;
    if (gone > 0) h += '<span class="cp-comp-chip is-none">' + gone + ' archived / deleted assignment' + (gone === 1 ? '' : 's') + '</span>';
    h += '<select class="cp-comp-link" data-comp-link aria-label="Link a master assignment"><option value="">+ Link assignment</option>';
    CORE_DEFS.concat([{ key:'', label:'No core' }]).forEach(function(d){
      var opts = (hwLibrary || []).filter(function(i){ return (i.core_key || '') === d.key && !linked[i.id]; }).sort(compByWeek);
      if (!opts.length) return;
      h += '<optgroup label="' + esc(d.label) + '">' + opts.map(function(i){
        var code = libCode(i);
        return '<option value="' + esc(i.id) + '">' + esc((code ? code + ' · ' : '') + i.title) + '</option>';
      }).join('') + '</optgroup>';
    });
    h += '</select></div>';
    var qs = compQuestions(c, curBank).sort(function(a, b){ return a.position - b.position; });
    h += '<p class="cp-comp-edit-sub">Review questions' + (qs.length ? ' · ' + qs.length : '') + '</p>'
      + qs.map(function(q, i){ return curRowHtml(q, i, qs.length); }).join('')
      + '<div class="cp-comp-qadd"><textarea class="cp-comp-qadd-input" data-comp-qadd rows="1" maxlength="5000" placeholder="+ Add questions — one per line, or paste a list" aria-label="Add review questions to ' + esc(c.title) + '"></textarea>'
      + '<button type="button" class="cp-btn-sm" data-comp-qadd-btn>Add</button></div>';
    return h + '</div>';
  }

  function curRender(){
    $('cpCurCoreChips').innerHTML = coreChipsHtml(eduCounts(compBank, curBank), curCore, 'data-cur-core', false);
    $('cpCompCoreName').textContent = coreLabel(curCore);

    // Competencies for this core, in the coach's order, each with its questions.
    var lib = curLib();
    var comps = compSort(compBank.filter(function(c){ return c.coreKey === curCore; }));
    $('cpCompAdd').hidden = !compReady;
    if (!compReady) {
      $('cpCompBody').innerHTML = '<p class="cp-save-note is-error">Competencies aren’t switched on yet — run scripts/education_competencies.sql in Supabase.</p>';
    } else {
      $('cpCompBody').innerHTML = comps.length
        ? comps.map(function(c, n){ return compEditHtml(c, lib, n + 1, comps.length); }).join('')
        : '<div class="cp-goal-empty" style="margin:0;">No ' + esc(coreLabel(curCore)) + ' competencies yet — add one below.</div>';
    }

    // Questions whose competency text matches no competency here: shown on
    // their own so they can be renamed into one (or deleted).
    var titles = {};
    if (compReady) comps.forEach(function(c){ titles[c.title.trim().toLowerCase()] = true; });
    var groups = groupByCompetency(curBank.filter(function(q){ return q.coreKey === curCore && !titles[q.competency.trim().toLowerCase()]; }));
    var h = '';
    groups.forEach(function(g){
      h += '<div class="cp-cur-group"><div class="cp-cur-group-head"><input type="text" class="cp-cur-group-title" data-cur-comp="'+esc(g.name)+'" value="'+esc(g.name)+'" aria-label="Competency name" /></div>';
      g.items.forEach(function(q, i){ h += curRowHtml(q, i, g.items.length); });
      h += '</div>';
    });
    $('cpCurBody').innerHTML = h;
    $('cpCurLoose').hidden = !groups.length;
    curFitAll();
  }

  // Descriptions and questions grow with their text instead of scrolling.
  function curFit(el){ el.style.height = 'auto'; el.style.height = el.scrollHeight + 'px'; }
  function curFitAll(){
    Array.prototype.forEach.call(document.querySelectorAll('#cpCurCard .cp-comp-desc-input, #cpCurCard .cp-cur-q'), curFit);
  }
  $('cpCurCard').addEventListener('input', function(e){
    if (e.target.matches('.cp-comp-desc-input, .cp-cur-q')) curFit(e.target);
  });

  $('cpEduAddBtn').addEventListener('click', openCurriculum);

  $('cpCurCoreChips').addEventListener('click', function(e){
    var b = e.target.closest('[data-cur-core]'); if (!b) return;
    curCore = b.getAttribute('data-cur-core');
    curRender();
  });

  async function compSave(c, patch, okMsg){
    setNote('cpCompNote', 'Saving…');
    var r = await sb.from('education_competencies').update(patch).eq('id', c.id);
    if (r.error) { setNote('cpCompNote', 'Could not save: ' + r.error.message, true); curRender(); return false; }
    setNote('cpCompNote', okMsg || 'Saved — every client sees this now');
    return true;
  }

  // Questions filed under a competency follow it when it's renamed or moved.
  async function compMoveQuestions(oldCore, oldTitle, patch){
    var key = oldTitle.trim().toLowerCase();
    var qs = curBank.filter(function(q){ return q.coreKey === oldCore && q.competency.trim().toLowerCase() === key; });
    if (!qs.length) return;
    var r = await sb.from('education_questions').update(patch).in('id', qs.map(function(q){ return q.id; }));
    if (r.error) { setNote('cpCompNote', 'Saved, but its questions didn’t follow: ' + r.error.message, true); return; }
    qs.forEach(function(q){
      if (patch.competency != null) q.competency = patch.competency;
      if (patch.core_key != null) q.coreKey = patch.core_key;
    });
  }

  $('cpCompBody').addEventListener('change', async function(e){
    var box = e.target.closest('[data-comp-id]'); if (!box) return;
    var c = compFind(box.getAttribute('data-comp-id')); if (!c) return;

    if (e.target.matches('[data-comp-title]')) {
      var title = e.target.value.trim();
      if (!title || title === c.title) { e.target.value = c.title; return; }
      var oldTitle = c.title;
      if (!(await compSave(c, { title: title }))) return;
      c.title = title;
      await compMoveQuestions(c.coreKey, oldTitle, { competency: title });
      curRender();
      return;
    }
    if (e.target.matches('[data-comp-desc]')) {
      var desc = e.target.value.trim();
      if (desc === c.description) return;
      if (await compSave(c, { description: desc })) c.description = desc;
      return;
    }
    if (e.target.matches('[data-comp-core]')) {
      var core = e.target.value, oldCore = c.coreKey;
      if (core === oldCore) return;
      if (!(await compSave(c, { core_key: core }, 'Moved to ' + coreLabel(core)))) return;
      c.coreKey = core;
      await compMoveQuestions(oldCore, c.title, { core_key: core });
      curRender();
      return;
    }
    if (e.target.matches('[data-comp-link]')) {
      var id = e.target.value;
      if (!id || c.libraryIds.indexOf(id) !== -1) { e.target.value = ''; return; }
      var ids = c.libraryIds.concat([id]);
      if (await compSave(c, { library_ids: ids })) c.libraryIds = ids;
      curRender();
    }
  });

  $('cpCompBody').addEventListener('click', async function(e){
    var box = e.target.closest('[data-comp-id]'); if (!box) return;
    var c = compFind(box.getAttribute('data-comp-id')); if (!c) return;

    var un = e.target.closest('[data-comp-unlink]');
    if (un) {
      var lib = curLib();
      // Unlinking also drops links to assignments that were archived / deleted.
      var ids = c.libraryIds.filter(function(x){ return x !== un.getAttribute('data-comp-unlink') && lib[x]; });
      if (await compSave(c, { library_ids: ids })) c.libraryIds = ids;
      curRender();
      return;
    }
    var cm = e.target.closest('[data-comp-move]');
    if (cm) {
      // Renumber this core's competencies 1..n in the new order and save the ones that changed.
      var list = compSort(compBank.filter(function(x){ return x.coreKey === c.coreKey; }));
      var at = list.indexOf(c), to = at + parseInt(cm.getAttribute('data-comp-move'), 10);
      if (to < 0 || to >= list.length) return;
      list.splice(at, 1); list.splice(to, 0, c);
      var changed = list.map(function(x, n){ return { x: x, pos: n + 1 }; }).filter(function(o){ return o.x.position !== o.pos; });
      setNote('cpCompNote', 'Saving…');
      var mres = await Promise.all(changed.map(function(o){ return sb.from('education_competencies').update({ position: o.pos }).eq('id', o.x.id); }));
      var merr = mres.map(function(r){ return r.error; }).filter(Boolean)[0];
      if (merr) { setNote('cpCompNote', 'Could not reorder: ' + merr.message, true); return; }
      changed.forEach(function(o){ o.x.position = o.pos; });
      setNote('cpCompNote', 'Order saved — every client sees this now');
      curRender();
      return;
    }
    if (e.target.closest('[data-comp-del]')) {
      if (!confirm('Delete the competency “' + c.title + '” for every client? Its assignments and review questions stay.\n\nThis can’t be undone.')) return;
      var del = await sb.from('education_competencies').delete().eq('id', c.id);
      if (del.error) { setNote('cpCompNote', 'Could not delete: ' + del.error.message, true); return; }
      compBank = compBank.filter(function(x){ return x.id !== c.id; });
      setNote('cpCompNote', 'Deleted');
      curRender();
    }
  });

  async function compAdd(){
    var title = $('cpCompTitle').value.trim();
    if (!title) { $('cpCompTitle').focus(); return; }
    var pos = compBank.reduce(function(m, c){ return Math.max(m, c.position); }, 0) + 1;
    setLoading($('cpCompAddBtn'), true, 'Adding…');
    var r = await sb.from('education_competencies').insert({ core_key: curCore, title: title, position: pos }).select().single();
    setLoading($('cpCompAddBtn'), false, 'Add competency');
    if (r.error) { setNote('cpCompNote', 'Could not add: ' + r.error.message, true); return; }
    compBank.push(compMap(r.data));
    $('cpCompTitle').value = '';
    setNote('cpCompNote', 'Added — now link the master assignments that build it');
    curRender();
  }
  $('cpCompAddBtn').addEventListener('click', compAdd);
  $('cpCompTitle').addEventListener('keydown', function(e){ if (e.key === 'Enter') { e.preventDefault(); compAdd(); } });

  $('cpCurCard').addEventListener('change', async function(e){
    var qEl = e.target.closest('[data-cur-q]');
    if (qEl) {
      var q = curFind(qEl.closest('[data-cur-id]').getAttribute('data-cur-id')); if (!q) return;
      var text = qEl.value.trim();
      if (!text) { qEl.value = q.question; return; }
      setNote('cpCompNote', 'Saving…');
      var r1 = await sb.from('education_questions').update({ question: text }).eq('id', q.id);
      if (r1.error) { setNote('cpCompNote', 'Could not save: ' + r1.error.message, true); return; }
      q.question = text;
      setNote('cpCompNote', 'Saved');
      return;
    }
    var cEl = e.target.closest('[data-cur-comp]');
    if (cEl) {
      var oldName = cEl.getAttribute('data-cur-comp');
      var newName = cEl.value.trim() || 'General';
      var items = curBank.filter(function(x){ return x.coreKey === curCore && (x.competency.trim() || 'General') === oldName; });
      var ids = items.map(function(x){ return x.id; });
      if (!ids.length || newName === oldName) return;
      setNote('cpCompNote', 'Saving…');
      var r2 = await sb.from('education_questions').update({ competency: newName === 'General' ? '' : newName }).in('id', ids);
      if (r2.error) { setNote('cpCompNote', 'Could not rename: ' + r2.error.message, true); cEl.value = oldName; return; }
      items.forEach(function(x){ x.competency = newName === 'General' ? '' : newName; });
      setNote('cpCompNote', 'Saved');
      curRender();
    }
  });

  // Question rows live under each competency and in the "not under a
  // competency" groups, so these listen on the whole card.
  $('cpCurCard').addEventListener('click', async function(e){
    var row = e.target.closest('[data-cur-id]'); if (!row) return;
    var q = curFind(row.getAttribute('data-cur-id')); if (!q) return;

    if (e.target.closest('[data-cur-del]')) {
      var del = await sb.from('education_questions').delete().eq('id', q.id);
      if (del.error) { setNote('cpCompNote', 'Could not delete: ' + del.error.message, true); return; }
      curBank = curBank.filter(function(x){ return x.id !== q.id; });
      curRender();
      return;
    }

    var mv = e.target.closest('[data-cur-move]'); if (!mv) return;
    var dir = parseInt(mv.getAttribute('data-cur-move'), 10);
    var key = q.competency.trim().toLowerCase();
    var siblings = curBank.filter(function(x){ return x.coreKey === q.coreKey && x.competency.trim().toLowerCase() === key; })
      .sort(function(a, b){ return a.position - b.position; });
    var i = siblings.indexOf(q), other = siblings[i + dir];
    if (!other) return;
    // Positions can tie (bulk adds), so give the pair distinct values on swap.
    var a = Math.min(q.position, other.position), b = Math.max(q.position, other.position);
    if (a === b) b = a + 1;
    var qPos = dir < 0 ? a : b, oPos = dir < 0 ? b : a;
    var res = await Promise.all([
      sb.from('education_questions').update({ position: qPos }).eq('id', q.id),
      sb.from('education_questions').update({ position: oPos }).eq('id', other.id)
    ]);
    var err = res.map(function(r){ return r.error; }).filter(Boolean)[0];
    if (err) { setNote('cpCompNote', 'Could not reorder: ' + err.message, true); return; }
    q.position = qPos; other.position = oPos;
    curRender();
  });

  // "+ Add questions" under a competency: one question per line, so a pasted
  // list adds them all at once. Leading bullets / numbers ("- ", "•", "1.")
  // are dropped: the questions are plain text, numbered by the editor.
  // Enter (or Add) files them; Shift+Enter starts a new line.
  function compQuestionLines(text){
    return String(text || '').split(/\r?\n/).map(function(l){
      return l.replace(/^\s*(?:[-–—*•·▪◦‣]+|\(?\d{1,3}[.)]|\(?[a-z][.)](?=\s))\s*/i, '').trim();
    }).filter(Boolean).map(function(l){ return l.slice(0, 500); });
  }
  async function compAddQuestions(input){
    var c = compFind(input.closest('[data-comp-id]').getAttribute('data-comp-id')); if (!c) return;
    var lines = compQuestionLines(input.value); if (!lines.length || input.disabled) return;
    var pos = curBank.reduce(function(m, q){ return Math.max(m, q.position); }, -1) + 1;
    input.disabled = true;
    setNote('cpCompNote', 'Adding…');
    var r = await sb.from('education_questions').insert(lines.map(function(text, i){
      return { core_key: c.coreKey, competency: c.title, question: text, position: pos + i };
    })).select();
    input.disabled = false;
    if (r.error) { setNote('cpCompNote', 'Could not add: ' + r.error.message, true); return; }
    (r.data || []).forEach(function(row){ curBank.push(curMap(row)); });
    setNote('cpCompNote', lines.length === 1 ? 'Question added' : lines.length + ' questions added');
    curRender();
    var again = document.querySelector('#cpCompBody [data-comp-id="' + c.id + '"] [data-comp-qadd]');
    if (again) again.focus();
  }
  $('cpCompBody').addEventListener('keydown', function(e){
    var input = e.target.closest('[data-comp-qadd]');
    if (!input || e.key !== 'Enter' || e.shiftKey) return;
    e.preventDefault();
    compAddQuestions(input);
  });
  $('cpCompBody').addEventListener('input', function(e){
    if (e.target.matches('[data-comp-qadd]')) curFit(e.target);
  });
  $('cpCompBody').addEventListener('click', function(e){
    var b = e.target.closest('[data-comp-qadd-btn]'); if (!b) return;
    var input = b.parentNode.querySelector('[data-comp-qadd]');
    if (input) compAddQuestions(input);
  });


  function renderSessionCard(){
    $('cpSessionLabel').textContent = portalData.nextSessionLabel || 'Not scheduled yet';
    var agenda = portalData.nextSessionAgenda || '';
    var items = sessionObjectives();
    var h = agenda ? '<p style="margin:0;">' + esc(agenda) + '</p>' : '';
    if (items.length) {
      h += '<ul class="cp-session-objectives">' + items.map(function(it){
        return '<li' + (it.done ? ' class="is-done"' : '') + '>' + esc(it.text) + '</li>';
      }).join('') + '</ul>';
    }
    $('cpSessionAgenda').innerHTML = h || esc('Your coach hasn\'t set an agenda yet.');
    renderSessionCTA();
  }
  // The coach's Objectives for the next check-in. When the "Next session"
  // label names a date, only that week's list counts: for a client seen
  // every other week, this week's list belongs to the check-in that already
  // happened. Without a date, use this week's list or the nearest upcoming
  // week's.
  function sessionObjectives(){
    var notes = (portalData && portalData.coachNotes) || {};
    var next = meetingLabelDate(portalData && portalData.nextSessionLabel);
    var weeks;
    if (next) weeks = notes[weekKeyOf(next)] ? [weekKeyOf(next)] : [];
    else {
      var thisWk = weekKeyOf(new Date());
      weeks = Object.keys(notes).filter(function(wk){ return wk >= thisWk; }).sort();
    }
    for (var i = 0; i < weeks.length; i++) {
      var text = notes[weeks[i]].coach_objectives || '';
      var items = window.ccTodoBox ? window.ccTodoBox.parse(text)
        : text.split('\n').map(function(l){ return l.trim(); }).filter(Boolean).map(function(t){ return { text: t, done: false }; });
      if (items.length) return items;
    }
    return [];
  }

  // ─── Calendar connect (Google / Outlook) ───────────────────────────────
  // Only the client can connect — the OAuth flows below run as whoever is
  // signed into this browser tab. Each time the client's browser loads
  // events it saves a copy (calSaveSnapshot), and a coach browsing the
  // client's portal (see isCoachSession) sees that copy.
  //
  // Writes: with a live token the client's browser adds / moves / removes
  // events straight on Google or Outlook. For Google, the coach's browser
  // can borrow a short-lived token for the client from the
  // google-calendar-token function (calCoachGoLive), so coach edits land
  // straight away too. Otherwise (Outlook, or the client never linked
  // Google through the function) the coach's edits queue in
  // client_calendar_pending_ops and the client's portal applies them the
  // next time it has a token (calApplyPendingOps). Core tags live only in client_calendar_event_meta.
  // See scripts/client_calendar_write.sql.
  var CAL_GOOGLE_WRITE_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
  var CAL_PROVIDER_COLORS = { google:'#f02348', outlook:'#2a9df0' };

  function calConfigured(provider){
    if (provider === 'google') return CALENDAR_CONFIG.googleClientId.indexOf('YOUR_') !== 0;
    return CALENDAR_CONFIG.microsoftClientId.indexOf('YOUR_') !== 0;
  }

  function calBlankState(provider){
    var s = { connected:false, needsReconnect:false, canWrite:false, email:'', events:[], busy:false, syncedAt:null };
    if (provider === 'google') { s.token = null; s.tokenExp = 0; } else s.account = null;
    return s;
  }

  function calProviderName(provider){ return provider === 'google' ? 'Google' : 'Outlook'; }

  function calCanWrite(provider){
    var s = calState[provider];
    return !!(s.connected && !s.needsReconnect && s.canWrite);
  }

  // Fetched (and saved) from this week's Monday — so the Body page's
  // training week (./body/) still has the days already gone — through the
  // next CAL_WINDOW_DAYS days.
  function calWindow(){
    var today = new Date(); today.setHours(0,0,0,0);
    var start = new Date(today); start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    var end = new Date(today.getTime() + CAL_WINDOW_DAYS*24*60*60*1000);
    return { start:start, end:end };
  }

  async function calPersistConnection(clientId, provider, connected, email){
    await sb.from('client_calendar_connections').upsert(
      { client_id: clientId, provider: provider, connected: connected, account_email: email || '', connected_at: new Date().toISOString() },
      { onConflict: 'client_id,provider' }
    );
  }

  async function calSaveSnapshot(clientId, provider){
    var rows = calState[provider].events.map(function(ev){
      return { id:ev.id, provider:ev.provider, title:ev.title, start:ev.start.toISOString(), end:ev.end.toISOString(), allDay:ev.allDay, joinUrl:ev.joinUrl, seriesId:ev.seriesId || '',
        location:ev.location || '', notes:String(ev.notes || '').slice(0, 2000), joinSource:ev.joinSource || '' };
    });
    await sb.from('client_calendar_connections')
      .update({ events: rows, synced_at: new Date().toISOString() })
      .eq('client_id', clientId).eq('provider', provider);
  }

  function calEventsFromSnapshot(rows){
    var now = new Date();
    return (rows || []).map(function(ev){
      return { id:ev.id, provider:ev.provider, title:ev.title, start:new Date(ev.start), end:new Date(ev.end), allDay:!!ev.allDay, joinUrl:ev.joinUrl || '', seriesId:ev.seriesId || '',
        location:ev.location || '', notes:ev.notes || '', joinSource:ev.joinSource || '' };
    }).filter(function(ev){ return ev.end > now; });   // the copy can be days old
  }

  // ─── Google Calendar (Google Identity Services token client) ──────────
  function calGoogleTokenClient(){
    if (googleTokenClient || !window.google || !google.accounts || !google.accounts.oauth2) return googleTokenClient;
    googleTokenClient = google.accounts.oauth2.initTokenClient({
      client_id: CALENDAR_CONFIG.googleClientId,
      scope: CALENDAR_CONFIG.googleScope,
      callback: function(){}   // overridden per-request below
    });
    return googleTokenClient;
  }

  // Resolves with the whole token response so the caller can check which
  // scopes the client actually granted (they can untick calendar access).
  // Only used when the token server isn't deployed (see calGoogleServerCall).
  function calRequestGoogleToken(prompt){
    return new Promise(function(resolve, reject){
      var client = calGoogleTokenClient();
      if (!client) { reject(new Error('Google Identity Services not loaded yet.')); return; }
      client.callback = function(resp){
        if (resp && resp.access_token) resolve(resp);
        else reject(new Error((resp && resp.error) || 'No access token returned.'));
      };
      client.error_callback = function(err){ reject(err || new Error('Google sign-in failed.')); };
      var opts = { prompt: prompt };
      if (calState.google.email) opts.login_hint = calState.google.email;
      client.requestAccessToken(opts);
    });
  }

  // ─── Staying connected ────────────────────────────────────────────────
  // Google's browser sign-in only ever hands out a one-hour access token.
  // To keep the calendar connected across visits, the portal asks Google
  // for a one-time code instead and the google-calendar-token Edge Function
  // trades it for a refresh token it keeps server-side. After that, a fresh
  // access token is one quiet request away — no popup, no "Reconnect".
  //
  // The current access token is also kept in this browser (until it
  // expires) so a reload doesn't even need that request. If the function
  // isn't deployed yet, this cache is what keeps reloads within the hour
  // from asking to reconnect.
  var calGoogleServer = null;   // null = unknown, true = deployed, false = not

  function calGoogleCacheKey(){ return 'cc_gcal_token_' + (currentUser && currentUser.id || ''); }
  function calRememberGoogleToken(token, expiresIn){
    calState.google.token = token;
    calState.google.tokenExp = Date.now() + (Number(expiresIn) || 3600) * 1000;
    try { localStorage.setItem(calGoogleCacheKey(), JSON.stringify({ t:token, e:calState.google.tokenExp, m:calState.google.email || '' })); } catch (e) { /* storage off */ }
  }
  function calForgetGoogleToken(){
    try {
      Object.keys(localStorage).forEach(function(k){ if (k.indexOf('cc_gcal_token_') === 0) localStorage.removeItem(k); });
    } catch (e) { /* storage off */ }
  }
  function calCachedGoogleToken(){
    try {
      var c = JSON.parse(localStorage.getItem(calGoogleCacheKey()) || 'null');
      if (c && c.t && c.e - Date.now() > 2 * 60 * 1000) return c;
    } catch (e) { /* storage off */ }
    return null;
  }

  // Resolves with the function's JSON, or null when the function isn't
  // reachable (not deployed / offline) — the caller falls back.
  async function calGoogleServerCall(body){
    if (calGoogleServer === false || !CALENDAR_CONFIG.googleTokenFunction) return null;
    try {
      var r = await sb.functions.invoke(CALENDAR_CONFIG.googleTokenFunction, { body: body });
      if (r.error || !r.data) {
        // 404 = never deployed; stop asking this visit. Anything else may be
        // a blip, so leave it unknown and try again later.
        var st = r.error && r.error.context && r.error.context.status;
        if (st === 404 || (r.error && r.error.name === 'FunctionsFetchError' && calGoogleServer === null)) calGoogleServer = false;
        return null;
      }
      calGoogleServer = true;
      return r.data;
    } catch (e) { return null; }
  }

  // A usable Google access token, refreshed quietly when it's about to
  // expire. Throws (status 401) when only a click on Connect can fix it.
  var calGoogleRefreshing = null;
  async function calGoogleAccessToken(force){
    var s = calState.google;
    if (!force && s.token && s.tokenExp - Date.now() > 60 * 1000) return s.token;
    if (!calGoogleRefreshing) {
      calGoogleRefreshing = (async function(){
        // Coach: the client's token, held in memory only (never in this
        // browser's cache, which is keyed to the coach's own account).
        if (isCoachSession) {
          var forId = viewingClientId;
          var c = await calGoogleServerCall({ action:'token', client_id:forId });
          if (!c || !c.access_token || viewingClientId !== forId) return null;
          s.token = c.access_token;
          s.tokenExp = Date.now() + (Number(c.expires_in) || 3600) * 1000;
          return c.access_token;
        }
        var d = await calGoogleServerCall({ action:'token' });
        if (d && d.access_token) {
          if (d.email) calState.google.email = d.email;
          calRememberGoogleToken(d.access_token, d.expires_in);
          return d.access_token;
        }
        return null;
      })().finally(function(){ calGoogleRefreshing = null; });
    }
    var token = await calGoogleRefreshing;
    if (!token) throw calReconnectError('google');
    return token;
  }

  // Google's popup code flow: one approval, then the server keeps it alive.
  function calRequestGoogleCode(){
    return new Promise(function(resolve, reject){
      if (!window.google || !google.accounts || !google.accounts.oauth2) { reject(new Error('Google Identity Services not loaded yet.')); return; }
      var cfg = {
        client_id: CALENDAR_CONFIG.googleClientId,
        scope: CALENDAR_CONFIG.googleScope,
        ux_mode: 'popup',
        callback: function(resp){
          if (resp && resp.code) resolve(resp);
          else reject(new Error((resp && (resp.error_description || resp.error)) || 'No code returned.'));
        },
        error_callback: function(err){ reject(new Error((err && err.message) || 'Google sign-in was closed.')); }
      };
      if (calState.google.email) cfg.login_hint = calState.google.email;
      google.accounts.oauth2.initCodeClient(cfg).requestCode();
    });
  }

  // Coming back to the portal: pick Google back up without a click.
  async function calResumeGoogle(clientId){
    var cached = calCachedGoogleToken();
    if (cached) {
      calState.google.token = cached.t;
      calState.google.tokenExp = cached.e;
      if (cached.m && !calState.google.email) calState.google.email = cached.m;
    }
    try {
      var token = await calGoogleAccessToken();
      if (viewingClientId !== clientId) return;
      calState.google.events = await calFetchGoogleEvents(token);
      calState.google.needsReconnect = false;
      calState.google.canWrite = true;
      await calApplyPendingOps(clientId, 'google');
      if (viewingClientId === clientId) { calRenderCard(); calSaveSnapshot(clientId, 'google'); }
    } catch (e) {
      // A stale cached token (revoked, say): drop it and try the server once.
      if (cached && e && e.status === 401 && calState.google.token === cached.t) {
        calState.google.token = null; calForgetGoogleToken();
        return calResumeGoogle(clientId);
      }
      /* leave needsReconnect true — the button reads "Reconnect Google" */
    }
  }

  function calMapGoogleEvent(ev){
    var allDay = !!(ev.start && ev.start.date && !ev.start.dateTime);
    return Object.assign({
      id: 'google:' + ev.id,
      provider: 'google',
      title: ev.summary || '(No title)',
      // All-day dates are calendar dates, not UTC instants.
      start: allDay ? parseLocalDate(ev.start.date) : new Date(ev.start.dateTime),
      end: allDay ? parseLocalDate(ev.end.date) : new Date(ev.end.dateTime),
      allDay: allDay,
      // Occurrences of a repeating event share their series' core tag.
      seriesId: ev.recurringEventId ? 'google:' + ev.recurringEventId : ''
    }, calLinkFields(calGoogleJoinUrl(ev), ev.location, ev.description));
  }

  async function calFetchGoogleEvents(token){
    var win = calWindow();
    var base = 'https://www.googleapis.com/calendar/v3/calendars/primary/events'
      + '?timeMin=' + encodeURIComponent(win.start.toISOString())
      + '&timeMax=' + encodeURIComponent(win.end.toISOString())
      + '&singleEvents=true&orderBy=startTime&maxResults=2500';
    // A year of events can run past one page: follow Google's page tokens.
    var items = [], page = '', guard = 0;
    do {
      var res = await fetch(base + (page ? '&pageToken=' + encodeURIComponent(page) : ''), { headers: { Authorization: 'Bearer ' + token } });
      if (res.status === 401) throw calReconnectError('google');
      if (!res.ok) throw new Error(await calGoogleErrorText(res));
      var data = await res.json();
      items = items.concat(data.items || []);
      page = data.nextPageToken || '';
    } while (page && ++guard < 10);
    return items.filter(function(ev){ return ev.status !== 'cancelled'; }).map(calMapGoogleEvent);
  }

  // Google's own reason (e.g. "Calendar API has not been used in project…")
  // beats a bare status code when the client reports a problem.
  async function calGoogleErrorText(res){
    var detail = '';
    try { var body = await res.json(); detail = body && body.error && body.error.message || ''; } catch (e) { /* not JSON */ }
    return 'Google Calendar API error (' + res.status + ')' + (detail ? ': ' + detail : '');
  }

  // A meeting link, in priority order: the Meet link Google surfaces
  // directly, then any "video" entry point from richer conference data
  // (Zoom/Meet/etc. added via a conferencing add-on), then a location field
  // that's itself a plain URL (how many clients paste a Zoom link).
  function calGoogleJoinUrl(ev){
    if (ev.hangoutLink) return ev.hangoutLink;
    var entryPoints = ev.conferenceData && ev.conferenceData.entryPoints;
    if (entryPoints) {
      var video = entryPoints.filter(function(e){ return e.entryPointType === 'video'; })[0];
      if (video && video.uri) return video.uri;
    }
    return '';   // a link in the location or notes is picked up by calLinkFields
  }

  async function calConnectGoogle(){
    if (!calConfigured('google')) { calSetStatus('Google Calendar isn\'t set up yet — ask your coach to finish the connection setup.', true); return; }
    var clientId = viewingClientId;
    calSetStatus('');
    calState.google.busy = true; calRenderCard();
    try {
      var token, expiresIn, email = '';
      // With the token server deployed (calGoogleServer is checked on page
      // load), ask Google for a code it can turn into a lasting connection.
      if (calGoogleServer !== false) {
        var resp = await calRequestGoogleCode();
        var d = await calGoogleServerCall({ action:'exchange', code: resp.code });
        if (d && d.access_token) {
          token = d.access_token; expiresIn = d.expires_in; email = d.email || '';
        } else if (d && d.error) {
          if (d.error === 'calendar_scope_missing') throw new Error('calendar access wasn\'t allowed. Click Connect Google again and tick the box that lets this site see and edit your calendar events.');
          if (d.error === 'no_refresh_token') throw new Error('Google needs you to approve once more so it stays connected. Click Connect Google again.');
          throw new Error(d.error);
        }
        // d === null: the function isn't deployed — fall through to the
        // browser-only sign-in on the next click.
        if (!token) throw new Error('click Connect Google once more to finish.');
      } else {
        // Browser-only fallback. A first connect shows the full approval
        // screen; a reconnect only needs Google to confirm the account.
        var tr = await calRequestGoogleToken(calState.google.connected ? '' : 'consent');
        // Google's consent screen has a checkbox per scope, and the calendar
        // one is easy to leave unticked. Without it there are no events to
        // read, so stop here rather than show a connected, empty calendar.
        if (!google.accounts.oauth2.hasGrantedAllScopes(tr, CAL_GOOGLE_WRITE_SCOPE)) {
          google.accounts.oauth2.revoke(tr.access_token, function(){});
          throw new Error('calendar access wasn\'t allowed. Click Connect Google again and tick the box that lets this site see and edit your calendar events.');
        }
        token = tr.access_token; expiresIn = tr.expires_in;
        var infoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers:{ Authorization:'Bearer '+token } });
        var info = infoRes.ok ? await infoRes.json() : {};
        email = info.email || '';
      }
      calState.google.email = email || calState.google.email;
      calRememberGoogleToken(token, expiresIn);
      calState.google.events = await calFetchGoogleEvents(token);
      calState.google.connected = true;
      calState.google.needsReconnect = false;
      calState.google.canWrite = true;
      if (viewingClientId === clientId) {
        await calPersistConnection(clientId, 'google', true, calState.google.email);
        await calApplyPendingOps(clientId, 'google');
        await calSaveSnapshot(clientId, 'google');
      }
    } catch (e) {
      calSetStatus('Couldn\'t connect Google Calendar: ' + (e && e.message ? e.message : 'try again.'), true);
    }
    calState.google.busy = false;
    if (viewingClientId === clientId) calRenderCard();
  }

  async function calDisconnectGoogle(){
    var clientId = viewingClientId;
    if (calState.google.token && window.google && google.accounts && google.accounts.oauth2) {
      google.accounts.oauth2.revoke(calState.google.token, function(){});
    }
    calForgetGoogleToken();
    calGoogleServerCall({ action:'disconnect' });
    calState.google = calBlankState('google');
    if (clientId) { await calPersistConnection(clientId, 'google', false, ''); await calSaveSnapshot(clientId, 'google'); }
    if (viewingClientId === clientId) calRenderCard();
  }

  // ─── Outlook (MSAL.js — Microsoft SPA / PKCE, no client secret) ───────
  function calGetMsal(){
    if (!window.msal) return null;
    if (!msalInstance) {
      msalInstance = new msal.PublicClientApplication({
        auth: { clientId: CALENDAR_CONFIG.microsoftClientId, authority: 'https://login.microsoftonline.com/common', redirectUri: window.location.origin + window.location.pathname },
        cache: { cacheLocation: 'localStorage' }
      });
      msalReady = msalInstance.initialize();
    }
    return msalInstance;
  }

  // Graph returns times in UTC (see the Prefer header). All-day events are
  // calendar dates, so only their date part is used.
  function calMapOutlookEvent(ev){
    var allDay = !!ev.isAllDay;
    function when(dt){
      if (allDay) return parseLocalDate(dt.dateTime.slice(0, 10));
      return new Date(dt.dateTime + (dt.dateTime.slice(-1) === 'Z' ? '' : 'Z'));
    }
    return Object.assign({
      id: 'outlook:' + ev.id,
      provider: 'outlook',
      title: ev.subject || '(No title)',
      start: when(ev.start),
      end: when(ev.end),
      allDay: allDay,
      seriesId: ev.seriesMasterId ? 'outlook:' + ev.seriesMasterId : ''
    }, calLinkFields(calOutlookJoinUrl(ev), ev.location && ev.location.displayName, ev.body && ev.body.content));
  }

  async function calFetchOutlookEvents(token){
    var win = calWindow();
    var url = 'https://graph.microsoft.com/v1.0/me/calendarview'
      + '?startDateTime=' + encodeURIComponent(win.start.toISOString())
      + '&endDateTime=' + encodeURIComponent(win.end.toISOString())
      + '&$orderby=start/dateTime&$top=500';
    var items = [], guard = 0;
    while (url && guard++ < 10) {
      var res = await fetch(url, { headers: { Authorization: 'Bearer ' + token, Prefer: 'outlook.timezone="UTC"' } });
      if (!res.ok) throw new Error('Outlook Calendar API error (' + res.status + ')');
      var data = await res.json();
      items = items.concat(data.value || []);
      url = data['@odata.nextLink'] || '';
    }
    return items.map(calMapOutlookEvent);
  }

  function calOutlookJoinUrl(ev){
    if (ev.onlineMeeting && ev.onlineMeeting.joinUrl) return ev.onlineMeeting.joinUrl;
    if (ev.onlineMeetingUrl) return ev.onlineMeetingUrl;
    return '';   // a link in the location or notes is picked up by calLinkFields
  }

  async function calOutlookToken(){
    var client = calGetMsal();
    if (!client || !calState.outlook.account) throw new Error('No Outlook account.');
    await msalReady;
    var resp = await client.acquireTokenSilent({ scopes: CALENDAR_CONFIG.microsoftScopes, account: calState.outlook.account });
    return resp.accessToken;
  }

  async function calConnectOutlook(){
    if (!calConfigured('outlook')) { calSetStatus('Outlook Calendar isn\'t set up yet — ask your coach to finish the connection setup.', true); return; }
    var clientId = viewingClientId;
    var client = calGetMsal();
    if (!client) { calSetStatus('Microsoft sign-in is still loading — try again in a moment.', true); return; }
    calSetStatus('');
    calState.outlook.busy = true; calRenderCard();
    try {
      await msalReady;
      var loginResp = await client.loginPopup({ scopes: CALENDAR_CONFIG.microsoftScopes });
      var tokenResp = await client.acquireTokenSilent({ scopes: CALENDAR_CONFIG.microsoftScopes, account: loginResp.account })
        .catch(function(){ return client.acquireTokenPopup({ scopes: CALENDAR_CONFIG.microsoftScopes, account: loginResp.account }); });
      calState.outlook.account = loginResp.account;
      calState.outlook.email = loginResp.account.username || '';
      calState.outlook.connected = true;
      calState.outlook.needsReconnect = false;
      calState.outlook.canWrite = true;
      calState.outlook.events = await calFetchOutlookEvents(tokenResp.accessToken);
      if (viewingClientId === clientId) {
        await calPersistConnection(clientId, 'outlook', true, calState.outlook.email);
        await calApplyPendingOps(clientId, 'outlook');
        await calSaveSnapshot(clientId, 'outlook');
      }
    } catch (e) {
      calSetStatus('Couldn\'t connect Outlook Calendar: ' + (e && e.message ? e.message : 'try again.'), true);
    }
    calState.outlook.busy = false;
    if (viewingClientId === clientId) calRenderCard();
  }

  async function calDisconnectOutlook(){
    var clientId = viewingClientId;
    var client = calGetMsal();
    if (client && calState.outlook.account) {
      try { await msalReady; await client.getTokenCache().removeAccount(calState.outlook.account); } catch (e) { /* best effort */ }
    }
    calState.outlook = calBlankState('outlook');
    if (clientId) { await calPersistConnection(clientId, 'outlook', false, ''); await calSaveSnapshot(clientId, 'outlook'); }
    if (viewingClientId === clientId) calRenderCard();
  }

  // ─── Writing to the client's calendar (client's browser only) ─────────
  function calRawId(eventId){ return eventId.slice(eventId.indexOf(':') + 1); }

  function calTz(){
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) { return 'UTC'; }
  }

  // An expired / missing token reads as "reconnect", same as the buttons.
  function calReconnectError(provider){
    // Coach: the client's token is gone, so go back to queueing edits.
    if (isCoachSession) calState[provider].coachLive = false;
    else calState[provider].needsReconnect = true;
    var e = new Error('reconnect ' + calProviderName(provider) + ' to make changes to your calendar.');
    e.status = 401;
    return e;
  }

  async function calApi(provider, method, rawId, body, retried, query){
    var url, headers = { 'Content-Type':'application/json' };
    if (provider === 'google') {
      url = 'https://www.googleapis.com/calendar/v3/calendars/primary/events' + (rawId ? '/' + encodeURIComponent(rawId) : '') + (query || '');
      headers.Authorization = 'Bearer ' + await calGoogleAccessToken(retried);
    } else {
      var token;
      try { token = await calOutlookToken(); } catch (e) { throw calReconnectError('outlook'); }
      url = 'https://graph.microsoft.com/v1.0/me/events' + (rawId ? '/' + encodeURIComponent(rawId) : '');
      headers.Authorization = 'Bearer ' + token;
      headers.Prefer = 'outlook.timezone="UTC"';
    }
    var res = await fetch(url, { method:method, headers:headers, body: body ? JSON.stringify(body) : undefined });
    // Google: the token may have been cut short — get a fresh one, once.
    if (res.status === 401 && provider === 'google' && !retried) return calApi(provider, method, rawId, body, true, query);
    if (res.status === 401) throw calReconnectError(provider);
    if (!res.ok) {
      var err = new Error(calProviderName(provider) + ' Calendar API error (' + res.status + ')');
      err.status = res.status;
      throw err;
    }
    return res.status === 204 ? null : res.json();
  }

  // Start/end in each provider's shape. Outlook all-day events must sit on
  // midnight, so they're written as UTC dates (read back the same way).
  function calTimesBody(provider, start, end, allDay){
    if (provider === 'google') {
      return allDay
        ? { start:{ date:calDateKey(start) }, end:{ date:calDateKey(end) } }
        : { start:{ dateTime:start.toISOString(), timeZone:calTz() }, end:{ dateTime:end.toISOString(), timeZone:calTz() } };
    }
    return allDay
      ? { isAllDay:true, start:{ dateTime:calDateKey(start) + 'T00:00:00', timeZone:'UTC' }, end:{ dateTime:calDateKey(end) + 'T00:00:00', timeZone:'UTC' } }
      : { start:{ dateTime:start.toISOString().slice(0, 19), timeZone:'UTC' }, end:{ dateTime:end.toISOString().slice(0, 19), timeZone:'UTC' } };
  }

  // Repeat options from the add-event form. Google takes an RRULE; Outlook
  // takes a pattern + range. "until" is an inclusive local date (or '').
  var CAL_RRULE = { daily:'FREQ=DAILY', weekdays:'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', weekly:'FREQ=WEEKLY', biweekly:'FREQ=WEEKLY;INTERVAL=2', monthly:'FREQ=MONTHLY' };
  var CAL_GRAPH_DAYS = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
  var CAL_DAY_CODES = ['SU','MO','TU','WE','TH','FR','SA'];

  // The weekdays (0 = Sunday) a repeat is pinned to; [] when it isn't.
  // Hand-picked days are saved as 'days:MO,TU'.
  function calRepeatDays(repeat){
    if (repeat === 'weekdays') return [1,2,3,4,5];
    var m = /^days:(.+)$/.exec(repeat || ''), picked = m ? m[1].split(',') : [];
    return [0,1,2,3,4,5,6].filter(function(d){ return picked.indexOf(CAL_DAY_CODES[d]) >= 0; });
  }
  function calRepeatRule(repeat){
    if (CAL_RRULE[repeat]) return CAL_RRULE[repeat];
    var days = calRepeatDays(repeat);
    return days.length ? 'FREQ=WEEKLY;BYDAY=' + days.map(function(d){ return CAL_DAY_CODES[d]; }).join(',') : '';
  }
  // The first date on or after `date` (YYYY-MM-DD) the repeat lands on. A
  // series has to start on one of its own days, or the calendar adds a stray
  // event on the start date.
  function calRepeatFirstDate(repeat, date){
    var days = calRepeatDays(repeat), d = parseLocalDate(date);
    if (!days.length) return date;
    while (days.indexOf(d.getDay()) < 0) d = calAddDays(d, 1);
    return calDateKey(d);
  }

  function calGoogleRecurrence(repeat, until){
    var rule = 'RRULE:' + calRepeatRule(repeat);
    if (until) rule += calGoogleUntil(until);
    return [rule];
  }
  // UNTIL is UTC: the end of the chosen day in the client's own time zone.
  function calGoogleUntil(until){
    return ';UNTIL=' + new Date(until + 'T23:59:59').toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  }

  function calOutlookRecurrence(repeat, until, start){
    var days = calRepeatDays(repeat);
    if (!days.length) days = [start.getDay()];
    var pattern = repeat === 'daily' ? { type:'daily', interval:1 }
      : repeat === 'monthly' ? { type:'absoluteMonthly', interval:1, dayOfMonth:start.getDate() }
      : { type:'weekly', interval:repeat === 'biweekly' ? 2 : 1, daysOfWeek:days.map(function(d){ return CAL_GRAPH_DAYS[d]; }), firstDayOfWeek:'sunday' };
    var range = until ? { type:'endDate', startDate:calDateKey(start), endDate:until } : { type:'noEnd', startDate:calDateKey(start) };
    return { pattern:pattern, range:range };
  }

  // A series' own rule as the form's { repeat, until }, or null when it's
  // something the form can't show (every 3 weeks, 10 times, last Friday…).
  function calReadRepeat(provider, master){
    var freq, interval, days = [], until = '';
    if (provider === 'google') {
      var lines = (master.recurrence || []).filter(function(l){ return /^RRULE:/.test(l); }), parts = {};
      if (lines.length !== 1) return null;
      lines[0].slice(6).split(';').forEach(function(kv){ var i = kv.indexOf('='); parts[kv.slice(0, i)] = kv.slice(i + 1); });
      for (var k in parts) if (['FREQ','INTERVAL','BYDAY','UNTIL','WKST'].indexOf(k) < 0) return null;
      freq = parts.FREQ; interval = +(parts.INTERVAL || 1);
      if (parts.BYDAY) days = parts.BYDAY.split(',').map(function(c){ return CAL_DAY_CODES.indexOf(c); });
      var u = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)Z)?$/.exec(parts.UNTIL || '');
      if (parts.UNTIL && !u) return null;
      if (u) until = u[4] ? calDateKey(new Date(Date.UTC(+u[1], u[2] - 1, +u[3], +u[4], +u[5], +u[6]))) : u[1] + '-' + u[2] + '-' + u[3];
    } else {
      var rec = master.recurrence;
      if (!rec || !rec.pattern || !rec.range || rec.range.type === 'numbered') return null;
      freq = { daily:'DAILY', weekly:'WEEKLY', absoluteMonthly:'MONTHLY' }[rec.pattern.type]; interval = rec.pattern.interval || 1;
      if (freq === 'WEEKLY') days = (rec.pattern.daysOfWeek || []).map(function(d){ return CAL_GRAPH_DAYS.indexOf(String(d).toLowerCase()); });
      if (rec.range.type === 'endDate') until = rec.range.endDate;
    }
    if (days.indexOf(-1) >= 0) return null;
    var repeat = '', own = calMapProviderEvent(provider, master).start.getDay();
    days.sort();
    if (freq === 'WEEKLY') {
      var plain = !days.length || (days.length === 1 && days[0] === own);
      if (interval === 2) repeat = plain ? 'biweekly' : '';
      else if (interval === 1) repeat = plain ? 'weekly' : days.join() === '1,2,3,4,5' ? 'weekdays'
        : 'days:' + days.map(function(d){ return CAL_DAY_CODES[d]; }).join(',');
    } else if (interval === 1 && !days.length) repeat = freq === 'DAILY' ? 'daily' : freq === 'MONTHLY' ? 'monthly' : '';
    return repeat ? { repeat:repeat, until:until } : null;
  }

  // The series' rule with a new last day ('' = never ends), nothing else changed.
  function calRecurrenceUntil(provider, master, until){
    if (provider === 'google') return master.recurrence.map(function(l){
      if (!/^RRULE:/.test(l)) return l;
      return 'RRULE:' + l.slice(6).split(';').filter(function(kv){ return !/^(UNTIL|COUNT)=/.test(kv); }).join(';') + (until ? calGoogleUntil(until) : '');
    });
    var range = { type: until ? 'endDate' : 'noEnd', startDate:master.recurrence.range.startDate };
    if (until) range.endDate = until;
    if (master.recurrence.range.recurrenceTimeZone) range.recurrenceTimeZone = master.recurrence.range.recurrenceTimeZone;
    return { pattern:master.recurrence.pattern, range:range };
  }

  // What a series carries over when it's split in two.
  var CAL_COPY_FIELDS = {
    google: ['summary','description','location','attendees','conferenceData','reminders','colorId','visibility','transparency','guestsCanModify','guestsCanInviteOthers','guestsCanSeeOtherGuests','attachments','extendedProperties'],
    outlook: ['subject','body','location','attendees','isReminderOn','reminderMinutesBeforeStart','showAs','sensitivity','categories','isOnlineMeeting','onlineMeetingProvider']
  };

  // Changes how a series repeats, from one of its occurrences on. Earlier
  // ones stay as they were: the old series ends the day before and a new one
  // takes over. repeat '' stops it after this occurrence. Returns the ids of
  // the old series and the one that now holds this occurrence.
  async function calProviderSetSeries(provider, eventId, f, repeat, until){
    var google = provider === 'google';
    var occ = await calApi(provider, 'GET', calRawId(eventId));
    var masterId = google ? occ.recurringEventId : occ.seriesMasterId;
    if (!masterId) {
      await calProviderUpdate(provider, eventId, Object.assign({}, f, { repeat:repeat, until:until }));
      return { oldId:eventId, newId:eventId };
    }
    var master = await calApi(provider, 'GET', masterId);
    var cur = calReadRepeat(provider, master), mapped = calMapProviderEvent(provider, occ), oldId = provider + ':' + masterId;
    var origAt = google ? occ.originalStartTime && occ.originalStartTime.dateTime : occ.originalStart;
    var orig = origAt ? new Date(origAt) : mapped.start;

    // Same pattern, new last day (or stopping here): the series stays whole,
    // and any other edits go on this occurrence only.
    if (!repeat || (cur && cur.repeat === repeat)) {
      var last = repeat ? until : calDateKey(orig);
      if (!repeat || until !== cur.until) await calApi(provider, 'PATCH', masterId, { recurrence:calRecurrenceUntil(provider, master, last) });
      if (+f.start !== +mapped.start || +f.end !== +mapped.end || f.title != null || f.location != null || f.description != null) {
        await calProviderUpdate(provider, eventId, f);
      }
      return { oldId:oldId, newId:oldId };
    }

    var body = calEditBody(provider, f);
    calAddRecurrence(provider, body, repeat, until, f.start, f.end);
    if (orig <= calMapProviderEvent(provider, master).start) {   // the first one: nothing earlier to keep
      await calApi(provider, 'PATCH', masterId, body);
      return { oldId:oldId, newId:oldId };
    }
    var copy = {};
    CAL_COPY_FIELDS[provider].forEach(function(k){ if (occ[k] != null) copy[k] = occ[k]; });
    var made = await calApi(provider, 'POST', '', Object.assign(copy, body), false, google ? '?conferenceDataVersion=1&supportsAttachments=true' : '');
    try {
      await calApi(provider, 'PATCH', masterId, { recurrence:calRecurrenceUntil(provider, master, calDateKey(calAddDays(orig, -1))) });
    } catch (e) {
      try { await calApi(provider, 'DELETE', made.id); } catch (e2) { /* best effort */ }   // don't leave both running
      throw e;
    }
    return { oldId:oldId, newId:provider + ':' + made.id };
  }

  // A split-off series keeps the core and creator of the one it came from.
  function calCopySeriesMeta(clientId, ids){
    var m = calState.meta[ids.oldId];
    if (ids.newId !== ids.oldId && m) return calSaveMeta(clientId, ids.newId, { core:m.core, createdBy:m.createdBy });
  }

  function calMapProviderEvent(provider, data){
    return provider === 'google' ? calMapGoogleEvent(data) : calMapOutlookEvent(data);
  }

  async function calProviderCreate(provider, f){
    var body = calTimesBody(provider, f.start, f.end, false);
    var repeat = calRepeatRule(f.repeat) ? f.repeat : '';
    var desc = calJoinDesc(f.notes, calSafeUrl(f.joinUrl)), loc = String(f.location || '').trim();
    if (provider === 'google') {
      body.summary = f.title;
      if (loc) body.location = loc;
      if (desc) body.description = desc;
    } else {
      body.subject = f.title;
      if (loc) body.location = { displayName: loc };
      if (desc) body.body = { contentType:'text', content:desc };
    }
    if (repeat) calAddRecurrence(provider, body, repeat, f.until, f.start, f.end);
    var created = calMapProviderEvent(provider, await calApi(provider, 'POST', '', body));
    created.repeats = !!repeat;
    return created;
  }

  function calAddRecurrence(provider, body, repeat, until, start, end){
    if (provider === 'google') { body.recurrence = calGoogleRecurrence(repeat, until); return; }
    // A UTC series would drift an hour across daylight-saving changes,
    // so repeating Outlook events are written in local time.
    body.start = { dateTime:calDateKey(start) + 'T' + calHHMM(start.getHours() + start.getMinutes() / 60) + ':00', timeZone:calTz() };
    body.end = { dateTime:calDateKey(end) + 'T' + calHHMM(end.getHours() + end.getMinutes() / 60) + ':00', timeZone:calTz() };
    body.recurrence = calOutlookRecurrence(repeat, until, start);
  }

  // A new series comes back as one master event; the calendar shows each
  // occurrence, so re-read the window to pick them all up.
  async function calRefetch(provider){
    calState[provider].events = provider === 'google'
      ? await calFetchGoogleEvents(await calGoogleAccessToken())
      : await calFetchOutlookEvents(await calOutlookToken());
  }

  async function calProviderMove(provider, eventId, start, end, allDay){
    return calMapProviderEvent(provider, await calApi(provider, 'PATCH', calRawId(eventId), calTimesBody(provider, start, end, allDay)));
  }

  // An edit from the event panel: new times, plus a title / location /
  // description when given (undefined = leave it as it is on the calendar).
  // `repeat` turns a one-off event into a series. `joinUrl` is only sent by
  // coach edits queued before notes existed; those wrote the link to location.
  async function calProviderUpdate(provider, eventId, f){
    var body = calEditBody(provider, f);
    if (calRepeatRule(f.repeat) && !f.allDay) calAddRecurrence(provider, body, f.repeat, f.until || '', f.start, f.end);
    return calMapProviderEvent(provider, await calApi(provider, 'PATCH', calRawId(eventId), body));
  }

  function calEditBody(provider, f){
    var body = calTimesBody(provider, f.start, f.end, !!f.allDay);
    var loc = f.location != null ? f.location : f.joinUrl;
    if (provider === 'google') {
      if (f.title != null) body.summary = f.title;
      if (loc != null) body.location = loc;
      if (f.description != null) body.description = f.description;
    } else {
      if (f.allDay === false) body.isAllDay = false;
      if (f.title != null) body.subject = f.title;
      if (loc != null) body.location = { displayName: loc };
      if (f.description != null) body.body = { contentType:'text', content:f.description };
    }
    return body;
  }

  async function calProviderDelete(provider, eventId){
    try { await calApi(provider, 'DELETE', calRawId(eventId)); }
    catch (e) { if (e.status !== 404 && e.status !== 410) throw e; }   // already gone
  }

  // ─── Portal-only event metadata (core tag, who added it) ──────────────
  // Updates local state first so the caller can re-render straight away.
  function calSaveMeta(clientId, eventId, fields){
    var cur = calState.meta[eventId] || { core:null, createdBy:null };
    var next = {
      core: 'core' in fields ? fields.core : cur.core,
      createdBy: 'createdBy' in fields ? fields.createdBy : cur.createdBy
    };
    calState.meta[eventId] = next;
    return sb.from('client_calendar_event_meta').upsert(
      { client_id:clientId, provider:eventId.split(':')[0], event_id:eventId, core:next.core, created_by:next.createdBy, updated_at:new Date().toISOString() },
      { onConflict:'client_id,event_id' }
    );
  }

  function calDeleteMeta(clientId, eventId){
    delete calState.meta[eventId];
    return sb.from('client_calendar_event_meta').delete().eq('client_id', clientId).eq('event_id', eventId);
  }

  // ─── Coach edits, queued until the client's portal has a token ────────
  var calOpSeq = 0;

  function calMapOp(row){
    return { id:row.id, key:'pending:' + row.id, provider:row.provider, op:row.op, eventId:row.event_id, payload:row.payload || {} };
  }

  // The op is added locally before the insert so a dragged event stays put.
  async function calQueueOp(clientId, provider, kind, eventId, payload){
    var op = { id:null, key:'pending:new' + (++calOpSeq), provider:provider, op:kind, eventId:eventId, payload:payload };
    calState.ops.push(op);
    var { data, error } = await sb.from('client_calendar_pending_ops')
      .insert({ client_id:clientId, provider:provider, op:kind, event_id:eventId, payload:payload })
      .select().single();
    if (error) { calState.ops = calState.ops.filter(function(o){ return o !== op; }); throw error; }
    op.id = data.id;
    return op;
  }

  async function calUpdateOp(op, payload){
    op.payload = payload;
    if (op.id == null) return;
    var { error } = await sb.from('client_calendar_pending_ops').update({ payload:payload }).eq('id', op.id);
    if (error) throw error;
  }

  async function calDropOp(op){
    calState.ops = calState.ops.filter(function(o){ return o !== op; });
    if (op.id == null) return;
    var { error } = await sb.from('client_calendar_pending_ops').delete().eq('id', op.id);
    if (error) throw error;
  }

  // Client side: replay the coach's queued edits on the client's calendar.
  async function calApplyPendingOps(clientId, provider){
    var ops = calState.ops.filter(function(o){ return o.provider === provider; });
    if (!ops.length || !calCanWrite(provider)) return;
    var applied = 0;
    for (var i = 0; i < ops.length; i++) {
      var op = ops[i], p = op.payload;
      try {
        if (op.op === 'create') {
          var ev = await calProviderCreate(provider, { title:p.title || 'New event', start:new Date(p.start), end:new Date(p.end), joinUrl:calSafeUrl(p.joinUrl),
            location:p.location || '', notes:p.notes || '', repeat:p.repeat || '', until:p.until || '' });
          await calSaveMeta(clientId, ev.id, { core:p.core || null, createdBy:'coach' });
        } else if (op.op === 'move') {
          var edit = { start:new Date(p.start), end:new Date(p.end), allDay:!!p.allDay,
            title:p.title, joinUrl:p.joinUrl == null ? undefined : calSafeUrl(p.joinUrl),
            location:p.location == null ? undefined : p.location, description:p.description == null ? undefined : p.description,
            repeat:p.repeat || '', until:p.until || '' };
          if (p.series) await calCopySeriesMeta(clientId, await calProviderSetSeries(provider, op.eventId, edit, p.series.repeat, p.series.until));
          else await calProviderUpdate(provider, op.eventId, edit);
        } else if (op.op === 'delete') {
          await calProviderDelete(provider, op.eventId);
          await calDeleteMeta(clientId, op.eventId);
        }
      } catch (e) {
        // No token, rate-limited or provider down: try again next time.
        if (!e.status || e.status === 401 || e.status === 429 || e.status >= 500) break;
        // Anything else (event deleted, not the organizer…) can never apply.
      }
      await sb.from('client_calendar_pending_ops').delete().eq('id', op.id);
      calState.ops = calState.ops.filter(function(o){ return o !== op; });
      applied++;
    }
    if (!applied || viewingClientId !== clientId) return;
    try { await calRefetch(provider); } catch (e) { /* keep what we have; the snapshot catches up next load */ }
  }

  // ─── Load + render ──────────────────────────────────────────────────────
  async function calLoadForClient(clientId){
    calState.google  = calBlankState('google');
    calState.outlook = calBlankState('outlook');
    calState.meta = {};
    calState.ops = [];
    calUi.selId = null;
    calUi.cursor = calMidnight(new Date());
    calUi.weekLeft = null;
    calUi.statusMsg = '';

    var results = await Promise.all([
      sb.from('client_calendar_connections').select('*').eq('client_id', clientId),
      sb.from('client_calendar_event_meta').select('event_id, core, created_by').eq('client_id', clientId),
      sb.from('client_calendar_pending_ops').select('*').eq('client_id', clientId).order('created_at')
    ]);
    if (viewingClientId !== clientId) return;
    (results[1].data || []).forEach(function(m){ calState.meta[m.event_id] = { core:m.core || null, createdBy:m.created_by || null }; });
    calState.ops = (results[2].data || []).map(calMapOp);
    (results[0].data || []).forEach(function(row){
      if (!row.connected || !calState[row.provider]) return;
      calState[row.provider].connected = true;
      calState[row.provider].email = row.account_email || '';
      if (isCoachSession) {
        // Coach: show the client's last saved copy, with queued edits on top.
        calState[row.provider].events = calEventsFromSnapshot(row.events);
        calState[row.provider].syncedAt = row.synced_at ? new Date(row.synced_at) : null;
      } else {
        calState[row.provider].needsReconnect = true;   // flips false once a silent/real token comes back
      }
    });
    calRenderCard();
    if (isCoachSession) { if (calState.google.connected) calCoachGoLive(clientId); return; }

    // Google: no popup here, ever (GIS's "silent" popup could open a real
    // sign-in window by itself). Instead use the token this browser still
    // has, or ask the google-calendar-token function for a fresh one. Only
    // if both come up empty does the button read "Reconnect Google".
    if (calState.google.connected) calResumeGoogle(clientId);
    else if (calGoogleServer === null) calGoogleServerCall({ action:'token' });   // is the token server deployed?
    if (calState.outlook.connected) {
      var client = calGetMsal();
      if (client) {
        msalReady.then(function(){ return client.getAllAccounts(); }).then(function(accounts){
          if (viewingClientId !== clientId || !accounts.length) return;
          var account = accounts[0];
          return client.acquireTokenSilent({ scopes: CALENDAR_CONFIG.microsoftScopes, account: account }).then(async function(tokenResp){
            if (viewingClientId !== clientId) return;
            calState.outlook.account = account;
            calState.outlook.needsReconnect = false;
            calState.outlook.canWrite = true;
            calState.outlook.events = await calFetchOutlookEvents(tokenResp.accessToken);
            await calApplyPendingOps(clientId, 'outlook');
            if (viewingClientId === clientId) { calRenderCard(); calSaveSnapshot(clientId, 'outlook'); }
          });
        }).catch(function(){ /* leave needsReconnect true */ });
      }
    }
  }

  // Coach: when the client's Google Calendar is reachable through the
  // google-calendar-token function, show it live and write to it directly
  // instead of queueing. Any edits still queued from before go on now.
  async function calCoachGoLive(clientId){
    try { await calGoogleAccessToken(true); } catch (e) { return; }   // not linked / function not deployed: keep queueing
    if (viewingClientId !== clientId) return;
    var s = calState.google;
    s.coachLive = true; s.canWrite = true; s.needsReconnect = false;
    try {
      s.events = await calFetchGoogleEvents(await calGoogleAccessToken());
      s.syncedAt = new Date();
      await calApplyPendingOps(clientId, 'google');
      if (viewingClientId !== clientId) return;
      calSaveSnapshot(clientId, 'google');
    } catch (e) { /* keep the saved copy on screen */ }
    if (viewingClientId === clientId) calRenderCard();
  }

  // True when a coach's change has to wait for the client's portal.
  function calQueued(provider){ return isCoachSession && !calState[provider].coachLive; }

  function calCoachSyncNote(){
    if (!calState.google.connected && !calState.outlook.connected) return '';
    var name = viewingClientName || 'the client';
    if (calState.google.coachLive) {
      return 'Live with ' + name + '’s Google Calendar: your changes save straight to it.'
        + (calState.outlook.connected ? ' Outlook changes sync the next time ' + name + ' opens their portal.' : '');
    }
    var times = [calState.google.syncedAt, calState.outlook.syncedAt].filter(Boolean).sort(function(a,b){ return b - a; });
    var synced = times.length
      ? 'Events last synced ' + times[0].toLocaleString(undefined, { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' }) + '.'
      : 'Events show here after ' + name + ' next opens their portal.';
    return synced + ' Anything you add syncs the next time ' + name + ' opens their portal.';
  }

  function calClientNote(){
    var connected = ['google','outlook'].filter(function(p){ return calState[p].connected; });
    if (!connected.length) return 'Connect Google or Outlook above to see your calendar here and add events to it.';
    var blocked = connected.filter(function(p){ return !calCanWrite(p); });
    if (!blocked.length) return '';
    var names = blocked.map(calProviderName).join(' and ');
    var waiting = calState.ops.some(function(o){ return blocked.indexOf(o.provider) !== -1; });
    return waiting
      ? 'Your coach added changes to your calendar. Reconnect ' + names + ' to sync them.'
      : 'Reconnect ' + names + ' to see your latest events and make changes.';
  }

  // An error sticks until the next action; otherwise the bar shows the
  // default note for whoever is looking.
  function calSetStatus(msg, isError){
    calUi.statusMsg = msg || '';
    calUi.statusErr = !!isError;
    calPaintStatus();
  }

  function calPaintStatus(){
    var el = $('cpCalStatus');
    var msg = calUi.statusMsg, isError = calUi.statusErr;
    if (!msg) { msg = isCoachSession ? calCoachSyncNote() : calClientNote(); isError = false; }
    el.textContent = msg;
    el.hidden = !msg;
    el.classList.toggle('is-error', !!isError);
  }

  function calProviderBtnLabel(provider, name){
    var s = calState[provider];
    if (isCoachSession) return name + ' · ' + (s.connected ? (s.email || 'Connected') : 'Not connected');
    if (s.busy) return 'Connecting…';
    if (s.connected && (s.needsReconnect || !s.canWrite)) return 'Reconnect ' + name;
    if (s.connected) return name + ' · ' + (s.email || 'Connected');
    return 'Connect ' + name;
  }

  function calRenderButtons(){
    [['google','cpCalConnectGoogle','Google'], ['outlook','cpCalConnectOutlook','Outlook']].forEach(function(p){
      var s = calState[p[0]], btn = $(p[1]);
      var on = s.connected && !s.needsReconnect && (isCoachSession || s.canWrite);
      btn.innerHTML = (on ? '<span class="cp-cal-provider-dot" style="background:' + CAL_PROVIDER_COLORS[p[0]] + '"></span>' : '')
        + esc(calProviderBtnLabel(p[0], p[2]));
      btn.classList.toggle('is-connected', on);
      btn.classList.toggle('is-loading', s.busy);
      btn.disabled = isCoachSession;
    });
  }

  function calFormatEventWhen(ev){
    if (ev.allDay) return ev.start.toLocaleDateString(undefined, { weekday:'short', month:'short', day:'numeric' }) + ' · All day';
    return ev.start.toLocaleDateString(undefined, { weekday:'short', month:'short', day:'numeric' }) + ' · '
      + ev.start.toLocaleTimeString(undefined, { hour:'numeric', minute:'2-digit' });
  }

  // ─── Calendar view (Week / Month / Agenda) ─────────────────────────────
  var CAL_HOUR_START = 0, CAL_HOUR_END = 24, CAL_ROW = 48;   // 48px per hour
  var CAL_DOW = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
  var CAL_NO_CORE = '#9aa3ad';

  function calPad(n){ return String(n).padStart(2, '0'); }
  function calDateKey(d){ return d.getFullYear() + '-' + calPad(d.getMonth() + 1) + '-' + calPad(d.getDate()); }
  function calHHMM(h){ return calPad(Math.floor(h)) + ':' + calPad(Math.round((h % 1) * 60)); }
  function calMidnight(d){ var x = new Date(d); x.setHours(0,0,0,0); return x; }
  function calAddDays(d, n){ var x = new Date(d); x.setDate(x.getDate() + n); return x; }
  function calShifted(d, days, mins){ var x = new Date(d); x.setDate(x.getDate() + days); x.setMinutes(x.getMinutes() + mins); return x; }
  function calSameDay(a, b){ return a.toDateString() === b.toDateString(); }
  function calFmtTime(d){ return d.toLocaleTimeString(undefined, { hour:'numeric', minute:'2-digit' }).replace(':00', ''); }
  function calTimeLabel(e){ return e.allDay ? 'All day' : calFmtTime(e.start) + ' – ' + calFmtTime(e.end); }
  // Compact range for week blocks: "10–11 AM", "1:30–2:30 PM", "11 AM–12 PM".
  function calRangeShort(s, e){
    var a = calFmtTime(s), b = calFmtTime(e), re = /\s?([AaPp]\.?\s?[Mm]\.?)$/;
    var ma = a.match(re), mb = b.match(re);
    if (ma && mb && ma[1].toUpperCase() === mb[1].toUpperCase()) a = a.slice(0, -ma[0].length);
    return a + '–' + b;
  }
  function calSafeUrl(u){ u = String(u || '').trim(); return /^https?:\/\//i.test(u) ? u : ''; }

  // ─── Location, notes and links ─────────────────────────────────────────
  // Location lives in the calendar's location field. Notes are the event
  // description, and a link the portal adds sits on its last line (so it
  // shows in Google / Outlook too). Older events kept the link in the
  // location field; those still read as the link.
  function calPlainText(s){
    s = String(s || '');
    if (!/[<&]/.test(s)) return s.trim();
    // DOMParser never runs scripts or handlers in what it parses.
    var html = s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d)>/gi, '\n');
    var text = new DOMParser().parseFromString(html, 'text/html').body.textContent || '';
    return text.replace(/ /g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  }
  function calSplitDesc(desc){
    var full = calPlainText(desc);
    var m = full.match(/(?:^|\n)[ \t]*(https?:\/\/\S+)\s*$/);
    return m ? { full:full, notes:full.slice(0, m.index).trim(), link:m[1] } : { full:full, notes:full, link:'' };
  }
  function calJoinDesc(notes, link){
    notes = String(notes || '').trim();
    return link ? (notes ? notes + '\n\n' : '') + link : notes;
  }
  function calLinkFields(confUrl, loc, desc){
    loc = String(loc || '').trim();
    var locUrl = calSafeUrl(loc), d = calSplitDesc(desc);
    var src = confUrl ? 'conference' : locUrl ? 'location' : d.link ? 'notes' : '';
    return { joinUrl: confUrl || locUrl || d.link, joinSource: src, location: locUrl ? '' : loc, notes: src === 'notes' ? d.notes : d.full };
  }

  // All-day events cover every day up to their (exclusive) end date.
  function calOnDay(e, day){
    if (!e.allDay) return calSameDay(e.start, day);
    var d0 = calMidnight(day);
    return (e.start <= d0 && e.end > d0) || calSameDay(e.start, day);
  }

  // Suggested core from an event's title, used until someone picks one.
  // First match wins, so the more specific phrases sit above the broad ones
  // ("Run errands" is Life, not Body; "Coaching call" is Career).
  var CAL_CORE_RULES = [
    [/\b(errands?|groceries|grocery|laundry|clean(ing)?|chores?|dentist|doctor|haircut|appointment|bills?|banking|taxes|moving)\b/i, 'life'],
    // Training words used in a non-training sense, caught before the Body rule.
    [/\b(school (run|pickup|drop[\s-]?off)|(car|train|bus|uber|lyft|taxi) ride|ride (to|from|home|share)|rideshare)\b/i, 'life'],
    [/\b(dry run|test run|run[\s-]?through|walk[\s-]?through|pull request|push to (prod|production|main|staging)|stretch goal)\b/i, 'career'],
    // Body before the social rule, so "Bike ride with the kids" is still a workout.
    [/\b(work ?outs?|exercise|gym|lift(s|ing)?|weights?|strength|powerlifting|weightlifting|squats?|deadlifts?|bench press|kettlebells?|dumbbells?|barbell|circuit|crossfit|metcon|wod|bootcamp|f45|orangetheory|training|push|pull|legs?|upper( body)?|lower( body)?|full[\s-]?body|arms|chest|glutes|back day|leg day|abs|run(s|ning)?|jog(ging)?|sprints?|intervals?|zone ?2|5k|10k|marathon|triathlon|treadmill|elliptical|stair ?master|cardio|hiit|yoga|pilates|barre|spin(ning)?|peloton|swim(s|ming)?|bike|bikes|biking|bike ride|cycle|cycling|ride|riding|row(ing)?|erg|hike|hiking|walk(ing)?|ruck(ing)?|jump ?rope|stretch(ing)?|mobility|physio|sauna|boxing|kickboxing|muay thai|mma|bjj|jiu[\s-]?jitsu|martial arts|climb(ing)?|bouldering|ski(ing)?|surf(ing)?|tennis|pickleball|padel|golf|soccer|basketball|volleyball|hockey|meal prep)\b/i, 'body'],
    [/\b(family|kids?|school (run|pickup|drop[\s-]?off)|pick ?up|date night|birthday|anniversary|wedding|party|friends?|mom|dad|parents|holiday|vacation|trip|flight|travel|dinner with|brunch)\b/i, 'life'],
    [/\b(church|mass|worship|pray(er|ing)?|bible|devotion(al)?|sabbath|volunteer(ing)?|gratitude|retreat|service at)\b/i, 'soul'],
    [/\b(paint(ing)?|draw(ing)?|sketch(ing)?|music|guitar|piano|drums|sing(ing)?|songwriting|photo(graphy|shoot)?|film(ing)?|video edit(ing)?|design|studio|creative|dance|danc(e|ing) class|pottery|craft|write|writing|poetry|novel)\b/i, 'art'],
    [/\b(meditat(e|ion)|journal(ing)?|read(ing)?|study|studying|learn(ing)?|course|class|lecture|therapy|therapist|counsel(l)?ing|reflect(ion)?|podcast|book club|language|mindful(ness)?|breathwork)\b/i, 'mind'],
    [/\b(meeting|call|client|work|office|standup|stand-up|1:1|one[\s-]on[\s-]one|sync|interview|review|presentation|pitch|sales|deadline|project|email|admin|focus time|deep work|shift|conference|networking|coaching|team|board|demo|launch)\b/i, 'career']
  ];
  function calSuggestCore(title){
    title = String(title || '');
    for (var i = 0; i < CAL_CORE_RULES.length; i++) if (CAL_CORE_RULES[i][0].test(title)) return CAL_CORE_RULES[i][1];
    return null;
  }

  // The event's core, or the one suggested from its title when nobody has
  // picked one ('none' means someone chose None on purpose).
  function calCoreKey(e){ return e.core || e.suggestedCore || null; }
  function calCoreDef(e){ var k = calCoreKey(e); return k ? CORE_DEFS.filter(function(c){ return c.key === k; })[0] || null : null; }
  function calCoreColor(e){ var c = calCoreDef(e); return c ? c.color : CAL_NO_CORE; }
  function calTint(e, a){
    var c = calCoreDef(e);
    if (!c) return 'rgba(7,31,53,' + (a * 0.4).toFixed(3) + ')';
    var n = parseInt(c.color.slice(1), 16);
    return 'rgba(' + (n >> 16) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  }
  function calColorVars(e){
    return '--core:' + calCoreColor(e) + ';--tint:' + calTint(e, .26) + ';--tint-soft:' + calTint(e, .1) + ';--tint-chip:' + calTint(e, .24) + ';';
  }

  var calUi = { view:'week', cursor:null, weekLeft:null, weekFrac:0, weekTop:null, stripStart:null, selId:null, drag:null, dragId:null, justDragged:0, lastTap:null, form:null, statusMsg:'', statusErr:false };

  // Every event to show: the provider events plus their core / creator, and
  // for the coach, their queued edits layered on top.
  function calEvents(){
    var evs = calState.google.events.concat(calState.outlook.events).map(function(e){
      // A repeating event's core is saved on its series, so every
      // occurrence keeps the color; an occurrence's own core (older saves)
      // only counts when the series has none.
      var om = calState.meta[e.id] || {}, sm = (e.seriesId && calState.meta[e.seriesId]) || {};
      var core = sm.core || om.core || null;
      return Object.assign({}, e, { core:core === 'none' ? null : core, suggestedCore:core ? null : calSuggestCore(e.title), createdBy:om.createdBy || sm.createdBy || null });
    });
    if (isCoachSession) {
      calState.ops.forEach(function(op){
        var p = op.payload;
        if (op.op === 'create') {
          evs.push({ id:op.key, provider:op.provider, title:p.title || 'New event', start:new Date(p.start), end:new Date(p.end),
            allDay:false, joinUrl:calSafeUrl(p.joinUrl), joinSource:calSafeUrl(p.joinUrl) ? 'notes' : '',
            location:p.location || '', notes:p.notes || '', repeat:p.repeat || '', until:p.until || '',
            core:p.core === 'none' ? null : (p.core || null),
            suggestedCore:p.core ? null : calSuggestCore(p.title), createdBy:'coach', pendingOp:op });
        } else if (op.op === 'delete') {
          evs = evs.filter(function(e){ return e.id !== op.eventId; });
        } else if (op.op === 'move') {
          evs.forEach(function(e){
            if (e.id !== op.eventId) return;
            e.start = new Date(p.start); e.end = new Date(p.end); e.moveOp = op;
            if (p.title != null) { e.title = p.title; if (!e.core) e.suggestedCore = calSuggestCore(p.title); }
            if (p.joinUrl != null) e.joinUrl = calSafeUrl(p.joinUrl);
            if (p.location != null) e.location = p.location;
            if (p.description != null) {
              var d = calSplitDesc(p.description);
              if (e.joinSource === 'conference') e.notes = d.full;
              else { e.notes = d.notes; e.joinUrl = d.link; e.joinSource = d.link ? 'notes' : ''; }
            }
            if (p.repeat) { e.repeat = p.repeat; e.until = p.until || ''; }
            if (p.series) e.seriesEdit = p.series;
          });
        }
      });
    }
    return evs.sort(function(a,b){ return a.start - b.start; });
  }

  function calFindEvent(id){ return calEvents().filter(function(e){ return e.id === id; })[0] || null; }
  function calIsPending(e){ return !!(e.pendingOp || e.moveOp); }

  function calRangeTitle(){
    var c = calUi.cursor;
    if (calUi.view === 'agenda') return 'Next 12 months';
    if (calUi.view === 'month') return c.toLocaleDateString(undefined, { month:'long', year:'numeric' });
    if (calUi.view === 'day') {
      var d = calUi.weekLeft ? calAddDays(calUi.weekLeft, calUi.weekFrac > 0.5 ? 1 : 0) : c;
      return d.toLocaleDateString(undefined, { weekday:'long', month:'long', day:'numeric', year:'numeric' });
    }
    var ws = calUi.weekLeft ? calAddDays(calUi.weekLeft, calUi.weekFrac > 0.5 ? 1 : 0) : startOfWeek(c);
    var we = calAddDays(ws, (calUi.weekLeft ? calVisibleDays() : 7) - 1);
    var m1 = ws.toLocaleDateString(undefined, { month:'short' }), m2 = we.toLocaleDateString(undefined, { month:'short' });
    return m1 + ' ' + ws.getDate() + ' – ' + (m1 === m2 ? '' : m2 + ' ') + we.getDate() + ', ' + we.getFullYear();
  }

  function calChipHtml(e, label, draggable){
    // Draggable chips are divs: browsers won't start a drag from a <button>.
    var cls = 'cp-cal-chip' + (calIsPending(e) ? ' is-pending' : '') + (e.id === calUi.selId ? ' is-selected' : '');
    var tag = draggable ? 'div' : 'button';
    return '<' + tag + (draggable ? ' role="button" tabindex="0" draggable="true"' : ' type="button"') + ' class="' + cls + '" data-cal-event="' + esc(e.id) + '"'
      + ' style="' + calColorVars(e) + '">' + esc(label) + '</' + tag + '>';
  }

  // Overlapping events share their column side by side: each takes the
  // first free lane within its cluster of overlaps.
  function calLanes(items){
    var out = [], cluster = [], laneEnds = [], clusterEnd = 0;
    function flush(){
      cluster.forEach(function(c){ c.lanes = laneEnds.length; });
      out = out.concat(cluster); cluster = []; laneEnds = [];
    }
    items.forEach(function(e){
      if (cluster.length && e.start.getTime() >= clusterEnd) flush();
      var lane = laneEnds.findIndex(function(end){ return end <= e.start.getTime(); });
      if (lane === -1) { lane = laneEnds.length; laneEnds.push(e.end.getTime()); } else laneEnds[lane] = e.end.getTime();
      clusterEnd = cluster.length ? Math.max(clusterEnd, e.end.getTime()) : e.end.getTime();
      cluster.push({ ev:e, lane:lane });
    });
    flush();
    return out;
  }

  function calBlockHtml(item, now){
    var e = item.ev;
    var sH = e.start.getHours() + e.start.getMinutes() / 60;
    var eH = calSameDay(e.start, e.end) ? e.end.getHours() + e.end.getMinutes() / 60 : 24;
    var span = CAL_HOUR_END - CAL_HOUR_START;
    var top = Math.min(Math.max(0, (sH - CAL_HOUR_START) * CAL_ROW), span * CAL_ROW - 22);
    var height = Math.max(22, (Math.min(eH, CAL_HOUR_END) - Math.max(sH, CAL_HOUR_START)) * CAL_ROW - 3);
    var w = 100 / item.lanes;
    var short = height < 40, sel = e.id === calUi.selId, pending = calIsPending(e);
    var cls = 'cp-cal-block' + (short ? ' is-short' : '') + (pending ? ' is-pending' : '') + (sel ? ' is-selected' : '') + (e.end < now && !sel ? ' is-past' : '');
    var style = calColorVars(e) + 'top:' + (top + 1) + 'px;height:' + height + 'px;left:calc(' + (item.lane * w) + '% + 4px);width:calc(' + w + '% - 8px);';
    return '<button type="button" class="' + cls + '" data-cal-event="' + esc(e.id) + '" style="' + style + '">'
      + '<span class="cp-cal-block-title">' + esc(e.title) + '</span>'
      + '<span class="cp-cal-block-time">' + esc(short ? calFmtTime(e.start) : calRangeShort(e.start, e.end)) + '</span>'
      + (pending && height >= 56 ? '<span class="cp-cal-block-pending">Pending sync</span>' : '')
      + (calEditable(e) && calSameDay(e.start, e.end) ? '<span class="cp-cal-block-grip" data-cal-resize aria-hidden="true"></span>' : '')
      + '</button>';
  }

  // ─── Week view: one long strip of days you scroll through freely ──────
  // The strip runs CAL_STRIP_WEEKS either side of where you are, a week's
  // worth of days fills the screen, and the grid scrolls natively (so
  // trackpad / touch momentum feels like any other scroll). When you get
  // near either end the strip is re-centred under you without moving.
  var CAL_STRIP_WEEKS = 12, CAL_GUTTER = 64, CAL_DAY_MIN = 96;
  // The week grid opens scrolled to the evening (4:30 PM at the top), where
  // most clients' sessions sit, rather than at midnight.
  var CAL_FOCUS_HOUR = 16.5;
  function calDayDiff(a, b){ return Math.round((calMidnight(a) - calMidnight(b)) / 86400000); }
  // Week and Day share the scrolling strip; Day just makes one day fill it.
  function calStrip(){ return calUi.view === 'week' || calUi.view === 'day'; }
  function calDayWidth(){
    var w = ($('cpCalBody').clientWidth || 760) - CAL_GUTTER;
    if (calUi.view === 'day') return Math.max(CAL_DAY_MIN, w);
    return Math.max(CAL_DAY_MIN, w / 7);
  }
  function calVisibleDays(){ return Math.max(1, Math.round((($('cpCalBody').clientWidth || 760) - CAL_GUTTER) / calDayWidth())); }
  // Leftmost day to show for a given date: its whole week when a week
  // fits on screen, otherwise the day itself.
  function calWeekLeftFor(d){ return calVisibleDays() >= 7 ? startOfWeek(d) : calMidnight(d); }
  function calStripStart(){ return calAddDays(startOfWeek(calUi.weekLeft), -CAL_STRIP_WEEKS * 7); }

  function calRenderWeek(evs){
    // Something moved the cursor off screen (Today, a month-view day, a new
    // event far away): jump the strip there.
    if (calUi.weekLeft) {
      var off = calDayDiff(calUi.cursor, calUi.weekLeft);
      if (off < 0 || off >= calVisibleDays() + (calUi.weekFrac ? 1 : 0)) calUi.weekLeft = null;
    }
    if (!calUi.weekLeft) { calUi.weekLeft = calWeekLeftFor(calUi.cursor); calUi.weekFrac = 0; }
    var now = new Date(), today = calMidnight(now), ws = calStripStart();
    calUi.stripStart = ws;
    var n = (CAL_STRIP_WEEKS * 2 + 1) * 7, dayW = calDayWidth();
    var days = []; for (var i = 0; i < n; i++) days.push(calAddDays(ws, i));

    var head = '<div class="cp-cal-week-row cp-cal-week-row--head"><div class="cp-cal-stick"></div>';
    var allDay = '', anyAllDay = false, cols = '';
    days.forEach(function(day, i){
      var key = calDateKey(day), isToday = calSameDay(day, today), past = day < today;
      head += '<div class="cp-cal-dayhead' + (past ? ' is-past' : '') + '"><span class="cp-cal-dow">' + CAL_DOW[i % 7] + '</span>'
        + '<span class="cp-cal-daynum' + (isToday ? ' is-today' : '') + '">' + day.getDate() + '</span></div>';

      var dayAll = evs.filter(function(e){ return e.allDay && calOnDay(e, day); });
      if (dayAll.length) anyAllDay = true;
      allDay += '<div class="cp-cal-allday-cell">' + dayAll.map(function(e){ return calChipHtml(e, e.title, false); }).join('') + '</div>';

      var timed = evs.filter(function(e){ return !e.allDay && calSameDay(e.start, day); });
      cols += '<div class="cp-cal-daycol' + (past ? ' is-past' : '') + '" data-cal-day="' + key + '" data-cal-col="' + i + '" title="Click to add an event">'
        + calLanes(timed).map(function(item){ return calBlockHtml(item, now); }).join('');
      if (isToday) {
        var nowH = now.getHours() + now.getMinutes() / 60;
        if (nowH >= CAL_HOUR_START && nowH <= CAL_HOUR_END) cols += '<div class="cp-cal-now" style="top:' + ((nowH - CAL_HOUR_START) * CAL_ROW) + 'px"></div>';
      }
      cols += '</div>';
    });
    head += '</div>';

    var gutter = '<div class="cp-cal-gutter cp-cal-stick">';
    for (var h = CAL_HOUR_START; h < CAL_HOUR_END; h++) {
      gutter += '<div class="cp-cal-hour"><span>' + (h === CAL_HOUR_START ? '' : (h % 12 || 12) + (h < 12 ? ' AM' : ' PM')) + '</span></div>';
    }
    gutter += '</div>';

    return '<div class="cp-cal-scroll cp-cal-scroll--strip' + (calUi.view === 'day' ? ' cp-cal-scroll--day' : '') + '"><div class="cp-cal-week cp-cal-week--strip" style="--cal-n:' + n + ';--cal-day:' + dayW + 'px;width:' + (CAL_GUTTER + n * dayW) + 'px" data-cal-n="' + n + '">' + head
      + (anyAllDay ? '<div class="cp-cal-week-row cp-cal-week-row--allday"><div class="cp-cal-allday-label cp-cal-stick">All day</div>' + allDay + '</div>' : '')
      + '<div class="cp-cal-week-body"><div class="cp-cal-week-row">' + gutter + cols + '</div></div></div></div>';
  }

  function calRenderMonth(evs){
    var today = calMidnight(new Date()), c = calUi.cursor;
    var gridStart = startOfWeek(new Date(c.getFullYear(), c.getMonth(), 1));
    var mEnd = new Date(c.getFullYear(), c.getMonth() + 1, 0);
    var weeks = Math.ceil((Math.round((mEnd - gridStart) / 86400000) + 1) / 7);
    var h = '<div class="cp-cal-scroll"><div class="cp-cal-month"><div class="cp-cal-month-head">'
      + CAL_DOW.map(function(d){ return '<div>' + d + '</div>'; }).join('') + '</div><div class="cp-cal-month-grid">';
    for (var i = 0; i < weeks * 7; i++) {
      var day = calAddDays(gridStart, i), key = calDateKey(day);
      var items = evs.filter(function(e){ return calOnDay(e, day); });
      var cls = 'cp-cal-cell' + (day.getMonth() !== c.getMonth() ? ' is-outside' : day < today ? ' is-past' : '');
      h += '<div class="' + cls + '" data-cal-day="' + key + '">'
        + '<span class="cp-cal-cellnum' + (calSameDay(day, today) ? ' is-today' : '') + '">' + day.getDate() + '</span>'
        + items.slice(0, 3).map(function(e){ return calChipHtml(e, e.allDay ? e.title : calFmtTime(e.start) + '  ' + e.title, true); }).join('')
        + (items.length > 3 ? '<button type="button" class="cp-cal-more" data-cal-openday="' + key + '">+' + (items.length - 3) + ' more</button>' : '')
        + '</div>';
    }
    return h + '</div></div></div>';
  }

  function calRenderAgenda(evs){
    var today = calMidnight(new Date()), h = '';
    for (var i = 0; i < CAL_WINDOW_DAYS; i++) {
      var day = calAddDays(today, i);
      var items = evs.filter(function(e){ return calOnDay(e, day); });
      if (!items.length) continue;
      h += '<div class="cp-cal-agenda-day"><div class="cp-cal-agenda-date">'
        + '<span class="cp-cal-dow">' + esc(i === 0 ? 'Today' : day.toLocaleDateString(undefined, { weekday:'short' })) + '</span>'
        + '<span class="cp-cal-agenda-num' + (i === 0 ? ' is-today' : '') + '">' + day.getDate() + '</span>'
        + '<span class="cp-cal-agenda-mon">' + esc(day.toLocaleDateString(undefined, { month:'short' })) + '</span>'
        + '</div><div class="cp-cal-agenda-items">';
      items.forEach(function(e){
        var join = calSafeUrl(e.joinUrl);
        h += '<div class="cp-cal-agenda-item' + (e.id === calUi.selId ? ' is-selected' : '') + '" role="button" tabindex="0" data-cal-event="' + esc(e.id) + '">'
          + '<span class="cp-cal-agenda-time">' + esc(calTimeLabel(e)) + '</span>'
          + '<span class="cp-cal-agenda-title"><span class="cp-cal-dot" style="background:' + calCoreColor(e) + '"></span><span>' + esc(e.title) + '</span></span>'
          + (join ? '<a class="cp-cal-join" href="' + esc(join) + '" target="_blank" rel="noopener">Join</a>' : '<span></span>')
          + '</div>';
      });
      h += '</div></div>';
    }
    return '<div class="cp-cal-agenda">' + (h || '<p class="cp-cal-empty" style="padding:22px 0 10px;">Nothing in the next 12 months.</p>') + '</div>';
  }

  function calCoreChipsHtml(cur, attr, suggested){
    return [{ key:'', label:'None', color:CAL_NO_CORE }].concat(CORE_DEFS).map(function(c){
      var on = (cur || '') === c.key;
      return '<button type="button" class="cp-core-chip' + (on ? (suggested ? ' is-suggested' : ' is-active') : '') + '" ' + attr + '="' + c.key + '">'
        + '<span class="cp-cal-dot" style="background:' + c.color + '"></span>' + esc(c.label) + '</button>';
    }).join('');
  }

  function calStatusLine(e){
    var cal = e.provider === 'google' ? 'Google Calendar' : 'Outlook';
    var name = viewingClientName || 'the client';
    if (isCoachSession) {
      if (e.pendingOp) return 'Pending — this lands on ' + name + '’s ' + cal + ' the next time they open their portal.';
      if (e.moveOp) return 'Edited — updates on ' + name + '’s ' + cal + ' the next time they open their portal.';
      if (e.createdBy === 'coach') return 'You added this. It’s on ' + name + '’s ' + cal + '.';
      if (e.createdBy === 'client') return name + ' added this from their portal.';
      return '';
    }
    if (e.createdBy === 'coach') return 'Added by your coach.';
    if (e.createdBy === 'client') return 'Added to your ' + cal + '.';
    return '';
  }

  // Any event can be edited or removed: the client's straight away, the
  // coach's queued until the client's portal next has a token.
  function calEditable(e){ return isCoachSession || calState[e.provider].connected; }

  function calRenderPop(evs){
    var pop = $('cpCalPop');
    var e = calUi.selId ? evs.filter(function(x){ return x.id === calUi.selId; })[0] : null;
    if (!e) { pop.hidden = true; pop.innerHTML = ''; return; }
    var core = calCoreDef(e), note = calStatusLine(e), join = calSafeUrl(e.joinUrl);
    var when = e.start.toLocaleDateString(undefined, { weekday:'long', month:'long', day:'numeric' }) + ' · ' + calTimeLabel(e);
    pop.innerHTML = '<div class="cp-cal-pop-head"><p class="cp-cal-pop-kicker"><span class="cp-cal-dot" style="background:' + calCoreColor(e) + '"></span>'
      + esc((e.provider === 'google' ? 'Google Calendar' : 'Outlook') + (core ? ' · ' + core.label : '')) + '</p>'
      + '<button type="button" class="cp-cal-pop-close" data-cal-action="close" aria-label="Close">✕</button></div>'
      + '<h4 class="cp-cal-pop-title">' + esc(e.title) + '</h4>'
      + '<p class="cp-cal-pop-when">' + esc(when) + '</p>'
      + (e.location ? '<p class="cp-cal-pop-meta">📍 ' + esc(e.location) + '</p>' : '')
      + (e.notes ? '<p class="cp-cal-pop-meta cp-cal-pop-notes">' + linkify(e.notes.length > 280 ? e.notes.slice(0, 280) + '…' : e.notes) + '</p>' : '')
      + '<p class="cp-cal-pop-label">Core' + (!e.core && e.suggestedCore ? ' <span class="cp-cal-suggested">Suggested</span>' : '') + '</p>'
      + '<div class="cp-cal-chip-row">' + calCoreChipsHtml(calCoreKey(e), 'data-cal-setcore', !e.core && !!e.suggestedCore) + '</div>'
      + (note ? '<p class="cp-cal-pop-note">' + esc(note) + '</p>' : '')
      + (calEditable(e) ? '<div class="cp-cal-pop-actions"><button type="button" class="cp-cal-pop-edit" data-cal-action="edit">Edit event</button>'
        + '<button type="button" class="cp-cal-pop-remove" data-cal-action="remove">Remove event</button></div>' : '')
      + (join ? '<div><a class="cp-cta-primary" href="' + esc(join) + '" target="_blank" rel="noopener">Join call</a></div>' : '');
    pop.hidden = false;
    calPlacePop(pop, e.id);
  }

  // Anchor the details pop-up beside the event that was clicked (rather
  // than the top of the card), then make sure it's on screen.
  function calPlacePop(pop, id){
    pop.style.top = ''; pop.style.left = ''; pop.style.right = '';
    var host = pop.offsetParent, anchor = null;
    $('cpCalBody').querySelectorAll('[data-cal-event]').forEach(function(el){
      if (!anchor && el.getAttribute('data-cal-event') === id && el.getClientRects().length) anchor = el;
    });
    if (host && anchor) {
      var h = host.getBoundingClientRect(), a = anchor.getBoundingClientRect();
      var pw = pop.offsetWidth, ph = pop.offsetHeight, gap = 10, pad = 12;
      var top, left;
      if (a.right - h.left + gap + pw <= h.width - pad) left = a.right - h.left + gap;      // right of the event
      else if (a.left - h.left - gap - pw >= pad) left = a.left - h.left - gap - pw;       // left of it
      else left = null;                                                                    // narrow: below it
      if (left === null) {
        left = Math.max(pad, Math.min(a.left - h.left, h.width - pw - pad));
        top = a.bottom - h.top + gap;
      } else {
        top = a.top - h.top;
      }
      top = Math.max(pad, Math.min(top, h.height - ph - pad));
      pop.style.top = top + 'px'; pop.style.left = left + 'px'; pop.style.right = 'auto';
    }
    var r = pop.getBoundingClientRect();
    if (r.top < 0 || r.bottom > window.innerHeight) {
      pop.scrollIntoView({ block:'nearest', behavior: calReducedMotion() ? 'auto' : 'smooth' });
    }
  }

  // Two quick clicks on the same event open it for editing. (Each click
  // re-renders the calendar, so the browser's own dblclick never fires.)
  function calTapOpensEdit(id){
    var now = Date.now(), last = calUi.lastTap;
    calUi.lastTap = { id:id, t:now };
    if (!last || last.id !== id || now - last.t > 450) return false;
    calUi.lastTap = null;
    var ev = calFindEvent(id);
    if (!ev || !calEditable(ev)) return false;
    calUi.selId = id; calRenderCalendar();
    $('cpCalPop').hidden = true;   // the edit form takes over from the details pop-up
    calOpenEdit(id);
    return true;
  }

  function calRenderCalendar(){
    if (!calUi.cursor) calUi.cursor = calMidnight(new Date());
    var view = calUi.view, today = calMidnight(new Date());
    document.querySelectorAll('[data-cal-view]').forEach(function(b){ b.classList.toggle('is-active', b.getAttribute('data-cal-view') === view); });
    $('cpCalRange').textContent = calRangeTitle();
    $('cpCalArrows').hidden = view === 'agenda';
    $('cpCalLegend').innerHTML = CORE_DEFS.map(function(c){ return '<span><span class="cp-cal-dot" style="background:' + c.color + '"></span>' + esc(c.label) + '</span>'; }).join('');
    $('cpCalWindowNote').textContent = 'Synced through ' + calAddDays(today, CAL_WINDOW_DAYS - 1).toLocaleDateString(undefined, { month:'short', day:'numeric', year:'numeric' });

    var evs = calEvents();
    if (calUi.selId && !evs.some(function(e){ return e.id === calUi.selId; })) calUi.selId = null;
    var body = view === 'month' ? calRenderMonth(evs) : view === 'agenda' ? calRenderAgenda(evs) : calRenderWeek(evs);
    if (isCoachSession && !calState.google.connected && !calState.outlook.connected) {
      body = '<p class="cp-cal-empty">This client hasn\'t connected a calendar yet.</p>';
    }
    $('cpCalBody').innerHTML = body;   // also drops any paging ghost
    if (calPager) calPager.ghostDir = 0;
    if (calStrip()) calWeekRestoreScroll();
    calRenderPop(evs);
  }

  function calRenderCard(){
    $('cpCalendarCard').hidden = false;
    $('cpTabCalendar').hidden = false;
    $('cpCalSub').textContent = isCoachSession
      ? 'Upcoming events from this client\'s connected calendars.'
      : 'Upcoming events from your connected calendars. Your coach can see these too.';
    renderSessionCTA();
    calRenderButtons();
    $('cpCalRoutineLink').href = './body/' + ((isCoachSession || ownPortal) && viewingClientId ? '?client=' + encodeURIComponent(viewingClientId) : '');
    calPaintStatus();
    calRenderCalendar();
  }

  // ─── Calendar edits: move, core, remove, add ───────────────────────────
  // endMins set = a resize: the start stays put and the end moves.
  async function calMoveEvent(id, days, mins, endMins){
    var ev = calFindEvent(id); if (!ev) return;
    var start = calShifted(ev.start, days, mins);
    var end = ev.allDay ? calShifted(ev.end, days, 0) : new Date(start.getTime() + (ev.end - ev.start));
    if (endMins && !ev.allDay) { start = new Date(ev.start); end = new Date(ev.end.getTime() + endMins * 60000); }
    var clientId = viewingClientId;
    calUi.selId = id;
    calSetStatus('');

    if (calQueued(ev.provider) || calIsPending(ev)) {
      var times = { start:start.toISOString(), end:end.toISOString() };
      var saving = ev.pendingOp ? calUpdateOp(ev.pendingOp, Object.assign({}, ev.pendingOp.payload, times))
        : ev.moveOp ? calUpdateOp(ev.moveOp, Object.assign({}, ev.moveOp.payload, { allDay:ev.allDay }, times))
        : calQueueOp(clientId, ev.provider, 'move', ev.id, Object.assign({ allDay:ev.allDay }, times));
      calRenderCalendar();
      try { await saving; } catch (e) { calSetStatus('Couldn\'t save that move: ' + (e.message || 'try again.'), true); }
      if (viewingClientId === clientId) calRenderCalendar();
      return;
    }

    if (!calCanWrite(ev.provider)) {
      calSetStatus('Reconnect ' + calProviderName(ev.provider) + ' to move events on your calendar.', true);
      calRenderCalendar();
      return;
    }
    var raw = calState[ev.provider].events.filter(function(x){ return x.id === id; })[0];
    var prev = { start:raw.start, end:raw.end };
    raw.start = start; raw.end = end;
    calRenderCalendar();
    try {
      Object.assign(raw, await calProviderMove(ev.provider, id, start, end, ev.allDay));
      calSaveSnapshot(clientId, ev.provider);
    } catch (e) {
      raw.start = prev.start; raw.end = prev.end;
      calSetStatus('Couldn\'t move “' + ev.title + '”: ' + (e.message || 'try again.'), true);
    }
    if (viewingClientId === clientId) calRenderCard();
  }

  // On a repeating event the core goes on the whole series, so the color
  // stays on every occurrence (and on ones synced later).
  function calSaveCore(clientId, ev, core){
    if (!ev.seriesId) return calSaveMeta(clientId, ev.id, { core:core });
    var own = calState.meta[ev.id];
    if (own && own.core) calSaveMeta(clientId, ev.id, { core:null });   // drop an older one-off core
    return calSaveMeta(clientId, ev.seriesId, { core:core });
  }
  function calSetCore(id, core){
    var ev = calFindEvent(id); if (!ev) return;
    var saving = ev.pendingOp
      ? calUpdateOp(ev.pendingOp, Object.assign({}, ev.pendingOp.payload, { core:core }))
      : calSaveCore(viewingClientId, ev, core);
    Promise.resolve(saving).then(function(res){ if (res && res.error) throw res.error; })
      .catch(function(e){ calSetStatus('Couldn\'t save that core: ' + (e.message || 'try again.'), true); });
    calRenderCalendar();
  }

  async function calRemoveEvent(id){
    var ev = calFindEvent(id); if (!ev) return;
    if (!ev.pendingOp) {
      var where = isCoachSession ? (viewingClientName || 'the client') + '’s ' : 'your ';
      var msg = 'Remove “' + ev.title + '” from ' + where + calProviderName(ev.provider) + ' calendar?'
        + (ev.seriesId ? '\n\nOnly this one is removed. The rest of the repeating series stays.' : '');
      if (!confirm(msg)) return;
    }
    var clientId = viewingClientId;
    calSetStatus('');
    try {
      if (calQueued(ev.provider) || calIsPending(ev)) {
        if (ev.pendingOp) await calDropOp(ev.pendingOp);
        else {
          if (ev.moveOp) await calDropOp(ev.moveOp);
          await calQueueOp(clientId, ev.provider, 'delete', ev.id, {});
        }
      } else {
        if (!calCanWrite(ev.provider)) throw new Error('reconnect ' + calProviderName(ev.provider) + ' first.');
        await calProviderDelete(ev.provider, id);
        calState[ev.provider].events = calState[ev.provider].events.filter(function(x){ return x.id !== id; });
        calDeleteMeta(clientId, id);
        calSaveSnapshot(clientId, ev.provider);
      }
      calUi.selId = null;
    } catch (e) {
      calSetStatus('Couldn\'t remove that event: ' + (e.message || 'try again.'), true);
    }
    if (viewingClientId === clientId) calRenderCard();
  }

  function calFormProviders(){
    return ['google','outlook'].filter(function(p){ return calState[p].connected; });
  }

  function calFormError(msg){
    var el = $('cpCalFormError');
    el.textContent = msg || '';
    el.classList.toggle('show', !!msg);
  }

  function calRenderFormChips(){
    var f = calUi.form;
    $('cpCalFormProviders').innerHTML = calFormProviders().map(function(p){
      return '<button type="button" class="cp-core-chip' + (f.provider === p ? ' is-active' : '') + '" data-cal-formprovider="' + p + '">'
        + '<span class="cp-cal-dot" style="background:' + CAL_PROVIDER_COLORS[p] + '"></span>'
        + esc(calProviderName(p) + (calState[p].email ? ' · ' + calState[p].email : '')) + '</button>';
    }).join('');
    if (!f.editId) {
      var name = viewingClientName || 'the client';
      $('cpCalFormSub').textContent = !isCoachSession
        ? 'Goes straight onto your connected calendar. Your coach will see it too.'
        : calQueued(f.provider)
          ? 'Goes onto ' + name + '’s ' + calProviderName(f.provider) + ' calendar the next time they open their portal. It shows as pending here until then.'
          : 'Goes straight onto ' + name + '’s ' + calProviderName(f.provider) + ' calendar.';
    }
    var suggested = !f.coreTouched && !!f.core;
    $('cpCalFormCores').innerHTML = calCoreChipsHtml(f.core, 'data-cal-formcore', suggested);
    $('cpCalFormCoreHint').hidden = !suggested;
  }

  // ─── Event panel (add + edit) ─────────────────────────────────────────
  function calFormDur(){
    var st = $('cpCalFormStart').value, en = $('cpCalFormEnd').value, out = '';
    if (st && en && !$('cpCalFormStartField').hidden) {
      var m = (parseInt(en.slice(0, 2), 10) * 60 + parseInt(en.slice(3, 5), 10)) - (parseInt(st.slice(0, 2), 10) * 60 + parseInt(st.slice(3, 5), 10));
      if (m > 0) out = (m >= 60 ? Math.floor(m / 60) + 'h' : '') + (m % 60 ? (m >= 60 ? ' ' : '') + (m % 60) + 'min' : '');
    }
    $('cpCalFormDur').textContent = out;
    var date = $('cpCalFormDate').value;
    $('cpCalFormDow').textContent = date ? parseLocalDate(date).toLocaleDateString(undefined, { weekday:'short', month:'short', day:'numeric' }) : '';
  }
  function calFormNotesFit(){
    var t = $('cpCalFormNotes');
    t.style.height = 'auto';
    t.style.height = Math.min(t.scrollHeight + 2, 320) + 'px';
    t.style.overflowY = t.scrollHeight > 320 ? 'auto' : 'hidden';
  }
  function calFormRepeatUi(){
    var sel = $('cpCalFormRepeat');
    sel.classList.toggle('is-empty', !sel.value);
    $('cpCalFormUntilField').hidden = !sel.value || sel.value === 'keep';
    calFormDaysUi();
  }
  // Whether the pattern itself (not just its last day) was changed.
  function calFormSeriesChanged(){
    var f = calUi.form;
    return !!(f && f.series) && calFormRepeatValue() !== f.series.repeat;
  }
  // The repeat picker's extra choice on a series: leave its rule alone.
  // Drops out once the rule is known to be one of the listed ones.
  function calFormKeepOption(label){
    var sel = $('cpCalFormRepeat'), opt = sel.querySelector('option[value="keep"]');
    if (!label) { if (opt) opt.remove(); return; }
    if (!opt) { opt = document.createElement('option'); opt.value = 'keep'; sel.insertBefore(opt, sel.firstChild); }
    opt.textContent = label;
  }
  function calFormSetRepeat(repeat, until){
    var f = calUi.form, picked = /^days:/.test(repeat || '');
    f.days = picked ? calRepeatDays(repeat) : [];
    f.daysTouched = picked;
    $('cpCalFormRepeat').value = picked ? 'days' : repeat || '';
    $('cpCalFormUntil').value = until || '';
  }
  // Reads the series' current rule off the calendar into the open form.
  async function calFormLoadSeries(f, ev){
    var sel = $('cpCalFormRepeat'), cur = null;
    sel.disabled = true; calFormKeepOption('Loading repeat…');
    try { cur = calReadRepeat(ev.provider, await calApi(ev.provider, 'GET', calRawId(ev.seriesId))); } catch (e) { /* can still pick a new one */ }
    if (calUi.form !== f || f.saving) return;
    sel.disabled = false;
    if (cur) { f.series = cur; calFormSetRepeat(cur.repeat, cur.until); calFormKeepOption(''); }
    else calFormKeepOption('Repeats (keep as is)');
    calFormRepeatUi();
  }
  // The day buttons under "On certain days". Until one is tapped, the pick
  // follows the event's own date.
  function calFormDaysUi(){
    var f = calUi.form, sel = $('cpCalFormRepeat'), date = $('cpCalFormDate').value;
    if (!f) return;
    var on = sel.value === 'days';
    $('cpCalFormDays').hidden = !on;
    if (on && !f.daysTouched && date) f.days = [parseLocalDate(date).getDay()];
    $('cpCalFormDays').querySelectorAll('[data-cal-formday]').forEach(function(b){
      b.setAttribute('aria-pressed', f.days.indexOf(+b.getAttribute('data-cal-formday')) >= 0 ? 'true' : 'false');
    });
    if (f.series) {
      $('cpCalFormEditNote').textContent = !calFormSeriesChanged() ? 'Changes apply to this one only, unless you change the repeat.'
        : sel.value ? 'Changes apply from this one on. Earlier ones stay as they are.' : 'This will be the last one. Earlier ones stay as they are.';
    }
    var first = date && (!f.series || calFormSeriesChanged()) ? calRepeatFirstDate(calFormRepeatValue(), date) : date;
    var hint = $('cpCalFormDaysHint');
    hint.hidden = first === date;
    hint.textContent = first === date ? '' : 'Starts ' + parseLocalDate(first).toLocaleDateString(undefined, { weekday:'short', month:'short', day:'numeric' });
  }
  // The form's repeat as it's saved: '', 'weekly', 'days:MO,TU'…
  function calFormRepeatValue(){
    var v = $('cpCalFormRepeat').value;
    if (v !== 'days') return v;
    return 'days:' + calUi.form.days.slice().sort().map(function(d){ return CAL_DAY_CODES[d]; }).join(',');
  }
  // Fills the panel's shared fields and opens it.
  function calFormFill(v){
    $('cpCalFormTitle').value = v.title || '';
    $('cpCalFormDate').value = v.date;
    $('cpCalFormStart').value = v.start;
    $('cpCalFormEnd').value = v.end;
    $('cpCalFormLocation').value = v.location || '';
    $('cpCalFormJoin').value = v.link || '';
    $('cpCalFormNotes').value = v.notes || '';
    calFormSetRepeat(v.repeat, v.until);
    $('cpCalFormSave').disabled = false;
    calFormError('');
    calRenderFormChips();
    openModal('cpCalFormOverlay');
    calFormDur(); calFormRepeatUi(); calFormNotesFit();
    setTimeout(function(){ var t = $('cpCalFormTitle'); t.focus(); if (v.title) t.setSelectionRange(t.value.length, t.value.length); }, 60);
  }

  function calOpenForm(day, hour){
    var providers = calFormProviders();
    var name = viewingClientName || 'the client';
    if (!providers.length) {
      calSetStatus(isCoachSession ? name + ' hasn\'t connected a calendar yet.' : 'Connect Google or Outlook above first, then add events here.', true);
      return;
    }
    var preferred = providers.filter(function(p){ return isCoachSession || calCanWrite(p); })[0] || providers[0];
    var h = Math.min(Math.max(hour == null ? 9 : hour, 0), 23);
    calUi.form = { provider:preferred, core:null, coreTouched:false, saving:false, editId:null };
    calFormMode({ editing:false, allDay:false, series:false, conference:false });
    $('cpCalFormHeading').textContent = isCoachSession ? 'New event for ' + name : 'New event';
    $('cpCalFormSave').textContent = isCoachSession ? 'Add to ' + name + '’s calendar' : 'Add event';
    calFormFill({ date:calDateKey(day), start:calHHMM(h), end:calHHMM(Math.min(h + 1, 23.75)) });
  }

  // Add mode offers the calendar choice. On a repeating series, a new repeat
  // applies from that occurrence on; other edits are that one's only. An
  // all-day event has no times, and a Meet / Teams link is the calendar's.
  function calFormMode(m){
    $('cpCalFormProvidersField').hidden = m.editing;
    $('cpCalFormStartField').hidden = m.allDay;
    $('cpCalFormEndField').hidden = m.allDay;
    $('cpCalFormRepeatRow').hidden = m.allDay;
    var sel = $('cpCalFormRepeat');
    sel.disabled = false;
    sel.querySelector('option[value=""]').textContent = m.series ? 'Stop after this one' : 'Repeat';
    calFormKeepOption(m.series ? 'Repeats (keep as is)' : '');
    $('cpCalFormEditNote').hidden = !m.series;
    var join = $('cpCalFormJoin');
    join.readOnly = m.conference;
    join.title = m.conference ? 'This video link comes from the calendar app itself.' : '';
  }

  function calOpenEdit(id){
    var ev = calFindEvent(id); if (!ev) return;
    var name = viewingClientName || 'the client';
    if (!calQueued(ev.provider) && !calIsPending(ev) && !calCanWrite(ev.provider)) {
      calSetStatus('Reconnect ' + calProviderName(ev.provider) + ' to edit events on your calendar.', true);
      return;
    }
    var link = calSafeUrl(ev.joinUrl);
    var series = !!ev.seriesId && !ev.allDay;
    var rep = series ? ev.seriesEdit || { repeat:'keep', until:'' } : { repeat:ev.repeat, until:ev.until };
    calUi.form = { provider:ev.provider, core:ev.core || null, coreTouched:true, saving:false, editId:id,
      series: series ? { repeat:'keep', until:'' } : null,
      orig:{ title:ev.title, joinUrl:link, joinSource:ev.joinSource || (link ? 'location' : ''), location:ev.location || '', notes:ev.notes || '',
        allDay:ev.allDay, days:Math.max(1, calDayDiff(ev.end, ev.start)) } };
    calFormMode({ editing:true, allDay:ev.allDay, series:!!ev.seriesId, conference:ev.joinSource === 'conference' });
    $('cpCalFormHeading').textContent = 'Event';
    $('cpCalFormSub').textContent = !isCoachSession
      ? 'Changes go straight onto your ' + calProviderName(ev.provider) + ' calendar.'
      : calQueued(ev.provider) || calIsPending(ev)
        ? 'Changes go onto ' + name + '’s ' + calProviderName(ev.provider) + ' calendar the next time they open their portal.'
        : 'Changes go straight onto ' + name + '’s ' + calProviderName(ev.provider) + ' calendar.';
    $('cpCalFormSave').textContent = 'Save changes';
    calFormFill({
      title: ev.title === '(No title)' ? '' : ev.title,
      date: calDateKey(ev.start),
      start: calHHMM(ev.start.getHours() + ev.start.getMinutes() / 60),
      end: calHHMM(ev.end.getHours() + ev.end.getMinutes() / 60),
      location: ev.location, link: link, notes: ev.notes, repeat: rep.repeat, until: rep.until
    });
    // Queued edits have no live calendar to read the current repeat from.
    if (series && !calQueued(ev.provider) && !calIsPending(ev)) calFormLoadSeries(calUi.form, ev);
  }

  async function calSaveEdit(){
    var f = calUi.form, o = f.orig;
    var ev = calFindEvent(f.editId);
    if (!ev) { closeModal('cpCalFormOverlay'); calUi.form = null; return; }
    var date = $('cpCalFormDate').value, st = $('cpCalFormStart').value, en = $('cpCalFormEnd').value;
    var start, end;
    if (o.allDay) {
      if (!date) return calFormError('Pick a date.');
      start = parseLocalDate(date); end = calAddDays(start, o.days);
    } else {
      if (!date || !st || !en) return calFormError('Pick a date, start and end time.');
      start = new Date(date + 'T' + st); end = new Date(date + 'T' + en);
      if (end <= start) return calFormError('End time needs to be after the start time.');
    }
    var conf = o.joinSource === 'conference';
    var joinRaw = conf ? o.joinUrl : $('cpCalFormJoin').value.trim();
    if (joinRaw && !calSafeUrl(joinRaw)) return calFormError('Links need to start with https://');
    var title = $('cpCalFormTitle').value.trim() || (o.title === '(No title)' ? '' : o.title) || 'New event';
    var locVal = $('cpCalFormLocation').value.trim(), notesVal = $('cpCalFormNotes').value.trim();
    var repeat = !ev.seriesId && !o.allDay ? calFormRepeatValue() : '';
    var until = repeat ? $('cpCalFormUntil').value : '';
    // A series' new repeat; null leaves it alone.
    var series = null;
    if (f.series) {
      var sv = calFormRepeatValue(), su = sv && sv !== 'keep' ? $('cpCalFormUntil').value : '';
      if (sv !== f.series.repeat || su !== f.series.until) series = { repeat:sv, until:su };
      if (series && su && su < calDateKey(ev.start)) return calFormError('The repeat end date needs to be on or after this event.');
    }
    var pattern = repeat || (calFormSeriesChanged() ? series.repeat : '');
    if (pattern === 'days:') return calFormError('Pick at least one day to repeat on.');
    if (pattern) {
      date = calRepeatFirstDate(pattern, date);
      start = new Date(date + 'T' + st); end = new Date(date + 'T' + en);
    }
    var lastDay = until || (series && series.until);
    if (lastDay && lastDay < date) return calFormError('The repeat end date needs to be on or after the first event.');
    var queue = calQueued(ev.provider) || calIsPending(ev);
    if (!queue && !calCanWrite(ev.provider)) {
      return calFormError('Reconnect ' + calProviderName(ev.provider) + ' first — the portal needs permission to change your calendar.');
    }
    // Notes and the link share the description. An older event kept its link
    // in the location field; once the link or notes change, it moves.
    var descChanged = notesVal !== o.notes || joinRaw !== o.joinUrl;
    var description = descChanged ? calJoinDesc(notesVal, conf ? '' : joinRaw) : undefined;
    var location = locVal !== o.location || (descChanged && o.joinSource === 'location') ? locVal : undefined;
    var changes = { start:start, end:end, allDay:o.allDay,
      title: title !== o.title ? title : undefined,
      location: location, description: description,
      repeat: repeat, until: until };
    var core = f.core === 'none' ? null : f.core;
    var coreChanged = (core || null) !== (ev.core || null);
    var clientId = viewingClientId, id = f.editId, selId = id;

    f.saving = true; $('cpCalFormSave').disabled = true; calFormError('');
    try {
      if (queue) {
        var times = { start:start.toISOString(), end:end.toISOString() };
        if (ev.pendingOp) {
          await calUpdateOp(ev.pendingOp, Object.assign({}, ev.pendingOp.payload, times,
            { title:title, joinUrl:joinRaw, location:locVal, notes:notesVal, repeat:repeat, until:until, core:core || 'none' }));
        } else {
          var payload = Object.assign({}, ev.moveOp ? ev.moveOp.payload : {}, { allDay:o.allDay }, times);
          if (changes.title !== undefined) payload.title = title;
          if (location !== undefined) payload.location = location;
          if (description !== undefined) { payload.description = description; delete payload.joinUrl; }
          if (repeat) { payload.repeat = repeat; payload.until = until; }
          if (series) payload.series = series; else delete payload.series;
          if (ev.moveOp) await calUpdateOp(ev.moveOp, payload);
          else await calQueueOp(clientId, ev.provider, 'move', ev.id, payload);
          if (coreChanged) calSetCore(id, core || 'none');
        }
      } else if (series) {
        var ids = await calProviderSetSeries(ev.provider, id, changes, series.repeat, series.until);
        calCopySeriesMeta(clientId, ids);
        if (coreChanged) {
          if (ids.newId === ids.oldId) calSetCore(id, core || 'none');
          else calSaveMeta(clientId, ids.newId, { core:core || 'none' });
        }
        try { await calRefetch(ev.provider); }
        catch (e) { calSetStatus('Saved. Reload the page to see the new repeat.'); }
        if (viewingClientId !== clientId) return;
        var next = calState[ev.provider].events.filter(function(x){ return x.id === id || (x.seriesId === ids.newId && x.start >= start); })[0];
        if (next) selId = next.id;
        calSaveSnapshot(clientId, ev.provider);
      } else {
        var raw = calState[ev.provider].events.filter(function(x){ return x.id === id; })[0];
        var updated = await calProviderUpdate(ev.provider, id, changes);
        if (coreChanged) calSetCore(id, core || 'none');
        if (repeat) {
          // It's a series now: re-read to pick up every occurrence.
          try { await calRefetch(ev.provider); } catch (e) { if (raw) Object.assign(raw, updated); }
          var first = calState[ev.provider].events.filter(function(x){ return x.seriesId === id; })[0];
          if (first) selId = first.id;
        } else if (raw) {
          Object.assign(raw, updated);
        }
        calSaveSnapshot(clientId, ev.provider);
      }
      closeModal('cpCalFormOverlay');
      calUi.form = null;
      calUi.selId = selId;
      calUi.cursor = calMidnight(start);
      if (viewingClientId === clientId) calRenderCard();
    } catch (e) {
      calFormError('Couldn\'t save those changes: ' + (e.message || 'try again.'));
      if (e.status === 401) calRenderButtons();
      f.saving = false; $('cpCalFormSave').disabled = false;
    }
  }

  async function calSaveForm(){
    var f = calUi.form; if (!f || f.saving) return;
    if (f.editId) return calSaveEdit();
    var date = $('cpCalFormDate').value, st = $('cpCalFormStart').value, en = $('cpCalFormEnd').value;
    if (!date || !st || !en) return calFormError('Pick a date, start and end time.');
    var start = new Date(date + 'T' + st), end = new Date(date + 'T' + en);
    if (end <= start) return calFormError('End time needs to be after the start time.');
    if (!calQueued(f.provider) && !calCanWrite(f.provider)) {
      return calFormError('Reconnect ' + calProviderName(f.provider) + ' first — the portal needs permission to add events to your calendar.');
    }
    var joinRaw = $('cpCalFormJoin').value.trim();
    if (joinRaw && !calSafeUrl(joinRaw)) return calFormError('Links need to start with https://');
    var title = $('cpCalFormTitle').value.trim() || 'New event';
    var locVal = $('cpCalFormLocation').value.trim(), notesVal = $('cpCalFormNotes').value.trim();
    var repeat = calFormRepeatValue(), until = repeat ? $('cpCalFormUntil').value : '';
    if (repeat === 'days:') return calFormError('Pick at least one day to repeat on.');
    if (repeat) {
      date = calRepeatFirstDate(repeat, date);
      start = new Date(date + 'T' + st); end = new Date(date + 'T' + en);
    }
    if (until && until < date) return calFormError('The repeat end date needs to be on or after the first event.');
    var clientId = viewingClientId;

    f.saving = true; $('cpCalFormSave').disabled = true; calFormError('');
    try {
      var newId;
      if (calQueued(f.provider)) {
        var op = await calQueueOp(clientId, f.provider, 'create', null,
          { title:title, start:start.toISOString(), end:end.toISOString(), joinUrl:joinRaw, location:locVal, notes:notesVal, core:f.core, repeat:repeat, until:until });
        newId = op.key;
      } else {
        var ev = await calProviderCreate(f.provider, { title:title, start:start, end:end, joinUrl:joinRaw, location:locVal, notes:notesVal, repeat:repeat, until:until });
        // The core is saved on the series, so every occurrence picks it up.
        calSaveMeta(clientId, ev.id, { core:f.core, createdBy:isCoachSession ? 'coach' : 'client' });
        newId = ev.id;
        if (ev.repeats) {
          try { await calRefetch(f.provider); } catch (e) { calState[f.provider].events.push(ev); }
          var first = calState[f.provider].events.filter(function(x){ return x.seriesId === ev.id; })[0];
          if (first) newId = first.id;
        } else {
          calState[f.provider].events.push(ev);
        }
        calSaveSnapshot(clientId, f.provider);
      }
      closeModal('cpCalFormOverlay');
      calUi.form = null;
      calUi.selId = newId;
      calUi.cursor = calMidnight(start);
      if (viewingClientId === clientId) calRenderCard();
    } catch (e) {
      calFormError('Couldn\'t add that event: ' + (e.message || 'try again.'));
      if (e.status === 401) calRenderButtons();
      f.saving = false; $('cpCalFormSave').disabled = false;
    }
  }

  // ─── Paging: the grid follows your finger / trackpad, then snaps ──────
  // While a sideways gesture is under way, the next (or previous) week /
  // month is drawn right beside the current one, so it slides in with the
  // gesture instead of popping in after it. Letting go past the threshold
  // (or flicking) finishes the slide; short of it, the grid springs back.
  var CAL_PAGE_MS = 280;
  var calPager = { offset:0, ghostDir:0, busy:false };

  function calReducedMotion(){
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; }
  }
  function calStepCursor(dir){
    var c = new Date(calUi.cursor);
    if (calUi.view === 'month') c.setMonth(c.getMonth() + dir, 1); else c.setDate(c.getDate() + dir * 7);
    return c;
  }
  // The grid for another week / month, without touching what's on screen.
  function calRangeHtml(cursor){
    var keepCursor = calUi.cursor, keepSel = calUi.selId;
    calUi.cursor = cursor; calUi.selId = null;
    try { return calUi.view === 'month' ? calRenderMonth(calEvents()) : calRenderWeek(calEvents()); }
    finally { calUi.cursor = keepCursor; calUi.selId = keepSel; }
  }
  function calPagerWidth(){ return $('cpCalBody').clientWidth || 600; }
  function calSetOffset(px, ms){
    var b = $('cpCalBody');
    b.style.transition = ms ? 'transform ' + ms + 'ms cubic-bezier(.22,.8,.3,1)' : 'none';
    b.style.transform = px ? 'translate3d(' + px + 'px,0,0)' : '';
    calPager.offset = px;
  }
  // The neighbouring range, parked just off the edge it slides in from.
  function calEnsureGhost(dir){
    if (calPager.ghostDir === dir && $('cpCalBody').querySelector('.cp-cal-ghost')) return;
    calRemoveGhost();
    var g = document.createElement('div');
    g.className = 'cp-cal-ghost';
    g.setAttribute('aria-hidden', 'true');
    g.style.left = dir > 0 ? '100%' : '-100%';
    g.innerHTML = calRangeHtml(calStepCursor(dir));
    $('cpCalBody').appendChild(g);
    // Going back on a phone, the earlier week comes in showing its end.
    if (dir < 0) { var sc = g.querySelector('.cp-cal-scroll'); if (sc) sc.scrollLeft = sc.scrollWidth; }
    calPager.ghostDir = dir;
  }
  function calRemoveGhost(){
    $('cpCalBody').querySelectorAll('.cp-cal-ghost').forEach(function(g){ g.remove(); });
    calPager.ghostDir = 0;
  }
  // Follow the gesture. px > 0 drags the grid right (towards the past).
  function calDragTo(px){
    if (calPager.busy) return;
    var w = calPagerWidth();
    px = Math.max(-w, Math.min(w, px));
    if (px) calEnsureGhost(px < 0 ? 1 : -1);
    calSetOffset(px, 0);
  }
  // Finish the gesture: dir 1 / -1 pages forward / back, 0 springs back.
  function calSettle(dir){
    if (calPager.busy) return;
    if (!dir) {
      if (!calPager.offset) { calRemoveGhost(); return; }
      calPager.busy = true;
      calSetOffset(0, 220);
      setTimeout(function(){ calRemoveGhost(); calSetOffset(0, 0); calPager.busy = false; }, 230);
      return;
    }
    if (calReducedMotion()) { calSetOffset(0, 0); calRemoveGhost(); calGoPage(dir); return; }
    calEnsureGhost(dir);
    var w = calPagerWidth();
    var ms = Math.max(160, Math.round(CAL_PAGE_MS * (1 - Math.min(1, Math.abs(calPager.offset) / w))));
    calPager.busy = true;
    calSetOffset(-dir * w, ms);
    setTimeout(function(){
      // The ghost is now exactly where the real grid will be: swap them.
      calSetOffset(0, 0);
      calGoPage(dir);
      calPager.busy = false;
    }, ms + 20);
  }
  function calGoPage(dir){
    calUi.cursor = calStepCursor(dir); calUi.selId = null;
    calRenderCalendar();
    if (dir < 0) { var sc = calScroller(); if (sc) sc.scrollLeft = sc.scrollWidth; }
  }

  function calAction(a){
    var today = calMidnight(new Date());
    if (a === 'today') {
      calUi.cursor = today; calUi.selId = null;
      if (calStrip() && calWeekScrollTo(calWeekLeftFor(today), true)) { calRenderPop(calEvents()); return; }
    }
    else if (a === 'prev' || a === 'next') {
      if (calUi.view === 'agenda') return;
      if (calStrip()) { calWeekStep(a === 'next' ? 1 : -1); return; }
      calSettle(a === 'next' ? 1 : -1); return;
    }
    else if (a === 'add') { calOpenForm(calUi.cursor < today ? today : calUi.cursor, 9); return; }
    else if (a === 'close') calUi.selId = null;
    else if (a === 'remove') { calRemoveEvent(calUi.selId); return; }
    else if (a === 'edit') { calOpenEdit(calUi.selId); return; }
    calRenderCalendar();
  }

  $('cpCalendarCard').addEventListener('click', function(e){
    var t;
    if ((t = e.target.closest('[data-cal-view]'))) {
      var nextView = t.getAttribute('data-cal-view'), today0 = calMidnight(new Date());
      // Week → Day lands on today when today is on screen, else the week's first day.
      if (nextView === 'day' && calUi.view === 'week' && calUi.cursor) {
        var off0 = calDayDiff(today0, calUi.cursor);
        if (off0 >= 0 && off0 < 7) calUi.cursor = today0;
      }
      if (nextView !== calUi.view) calUi.weekLeft = null;
      calUi.view = nextView; calUi.selId = null; calRenderCalendar(); return;
    }
    if ((t = e.target.closest('[data-cal-action]'))) { calAction(t.getAttribute('data-cal-action')); return; }
    if ((t = e.target.closest('[data-cal-setcore]'))) { calSetCore(calUi.selId, t.getAttribute('data-cal-setcore') || 'none'); return; }
    if ((t = e.target.closest('[data-cal-openday]'))) {
      calUi.view = 'day'; calUi.weekLeft = null; calUi.cursor = parseLocalDate(t.getAttribute('data-cal-openday')); calUi.selId = null;
      calRenderCalendar(); return;
    }
    if (e.target.closest('a') || e.target.closest('.cp-cal-pop')) return;
    if ((t = e.target.closest('[data-cal-event]'))) {
      // Week blocks select on pointerup (see the drag handler); a keyboard
      // "click" (detail 0) still toggles here.
      if (t.classList.contains('cp-cal-block') && e.detail !== 0) return;
      var id = t.getAttribute('data-cal-event');
      if (e.detail !== 0 && calTapOpensEdit(id)) return;
      calUi.selId = calUi.selId === id ? null : id;
      calRenderCalendar(); return;
    }
    if ((t = e.target.closest('.cp-cal-daycol'))) {
      if (Date.now() - calUi.justDragged < 400) return;
      var r = t.getBoundingClientRect();
      calOpenForm(parseLocalDate(t.getAttribute('data-cal-day')), CAL_HOUR_START + Math.floor(((e.clientY - r.top) / CAL_ROW) * 2) / 2);
    }
  });

  $('cpCalendarCard').addEventListener('keydown', function(e){
    var t = e.target.closest('div[role="button"][data-cal-event]');
    if (t && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); t.click(); }
  });

  function calEl(e){ return e.target.nodeType === 1 ? e.target : e.target.parentElement; }

  // ─── Week strip: keep track of where you've scrolled ──────────────────
  function calWeekScroller(){ return $('cpCalBody').querySelector('.cp-cal-scroll--strip'); }
  function calWeekRestoreScroll(){
    var sc = calWeekScroller(); if (!sc || !calUi.stripStart) return;
    sc.scrollLeft = (calDayDiff(calUi.weekLeft, calUi.stripStart) + (calUi.weekFrac || 0)) * calDayWidth();
    sc.scrollTop = calUi.weekTop != null ? calUi.weekTop : (CAL_FOCUS_HOUR - CAL_HOUR_START) * CAL_ROW;
    $('cpCalRange').textContent = calRangeTitle();
  }
  // Scroll the strip so `day` is the leftmost column. False if it's
  // outside the strip (the caller re-renders instead).
  function calWeekScrollTo(day, smooth){
    var sc = calWeekScroller(); if (!sc || !calUi.stripStart) return false;
    var idx = calDayDiff(day, calUi.stripStart);
    var n = (CAL_STRIP_WEEKS * 2 + 1) * 7;
    if (idx < 0 || idx > n - calVisibleDays()) return false;
    sc.scrollTo({ left: idx * calDayWidth(), behavior: smooth && !calReducedMotion() ? 'smooth' : 'auto' });
    return true;
  }
  // Arrow keys / prev-next: glide a screenful (a week on desktop).
  function calWeekStep(dir){
    var target = calAddDays(calUi.weekLeft, (calUi.weekFrac > 0.5 ? 1 : 0) + dir * calVisibleDays());
    if (calVisibleDays() >= 7) target = startOfWeek(calAddDays(target, 3));
    calUi.selId = null; calRenderPop(calEvents());
    if (!calWeekScrollTo(target, true)) { calUi.cursor = target; calUi.weekLeft = null; calRenderCalendar(); }
  }
  var calRecenterTimer = null;
  $('cpCalBody').addEventListener('scroll', function(e){
    var sc = e.target;
    if (!calStrip() || !sc.classList || !sc.classList.contains('cp-cal-scroll--strip') || !calUi.stripStart) return;
    if (sc.clientHeight) calUi.weekTop = sc.scrollTop;
    if (!sc.clientWidth || $('cpCalBody').clientWidth !== calLastW) return;
    var dayW = calDayWidth(), idx = sc.scrollLeft / dayW, base = Math.floor(idx + 0.001);
    calUi.weekLeft = calAddDays(calUi.stripStart, base);
    calUi.weekFrac = Math.max(0, idx - base);
    calUi.cursor = calAddDays(calUi.weekLeft, calUi.weekFrac > 0.5 ? 1 : 0);
    $('cpCalRange').textContent = calRangeTitle();
    // Near either end: re-centre the strip once the scrolling settles (or
    // right away if you're about to run out of days).
    var n = (CAL_STRIP_WEEKS * 2 + 1) * 7, room = Math.min(base, n - calVisibleDays() - base);
    if (room >= 14) return;
    clearTimeout(calRecenterTimer);
    if (room <= 2) { calRenderCalendar(); return; }
    calRecenterTimer = setTimeout(function(){ if (calStrip() && !calUi.drag) calRenderCalendar(); }, 160);
  }, true);
  // The day width follows the calendar's width — and the strip is only
  // positioned once it's actually on screen (a hidden tab has no width).
  var calLastW = 0;
  function calOnBodyResize(){
    var w = $('cpCalBody').clientWidth;
    if (!w || w === calLastW) return;
    calLastW = w;
    if (calStrip() && calWeekScroller()) calRenderCalendar();
  }
  if (window.ResizeObserver) new ResizeObserver(function(){ requestAnimationFrame(calOnBodyResize); }).observe($('cpCalBody'));
  else window.addEventListener('resize', calOnBodyResize);

  // ─── Swipe / scroll sideways to change week or month ──────────────────
  // Month view only — the week view is a free-scrolling strip (above).
  // Trackpads and Shift+wheel scroll sideways; on touch screens, swipe.
  // When the grid is wider than the screen (phones), it scrolls first and
  // only flips the month once it is already at that edge.
  var CAL_SWIPE_MIN = 60, CAL_WHEEL_MIN = 90;
  function calScroller(){ return $('cpCalBody').querySelector('.cp-cal-scroll'); }
  function calAtEdge(dir){
    var sc = calScroller(); if (!sc) return true;
    return dir > 0 ? sc.scrollLeft + sc.clientWidth >= sc.scrollWidth - 2 : sc.scrollLeft <= 1;
  }
  function calCanFlip(){ return calUi.view === 'month' && !calUi.drag && !calUi.dragId && !(isCoachSession && !calState.google.connected && !calState.outlook.connected); }

  // Trackpad: the grid moves with every sideways scroll event. A flick that
  // goes far enough pages right away and ignores the rest of its coast;
  // otherwise it settles once the scrolling stops.
  var calWheel = { acc:0, lockUntil:0, timer:null };
  $('cpCalBody').addEventListener('wheel', function(e){
    if (!calCanFlip() || e.ctrlKey) return;
    var dx = e.deltaX || (e.shiftKey ? e.deltaY : 0);
    if (!dx || Math.abs(dx) < Math.abs(e.shiftKey ? 0 : e.deltaY)) return;
    if (e.deltaMode === 1) dx *= 16;          // Firefox scrolls by lines
    var dir = dx > 0 ? 1 : -1;
    if (!calWheel.acc && !calPager.busy && Date.now() >= calWheel.lockUntil && !calAtEdge(dir)) return;   // let the grid scroll first
    e.preventDefault();   // also stops the browser's swipe-to-go-back
    clearTimeout(calWheel.timer);
    calWheel.timer = setTimeout(function(){
      var acc = calWheel.acc;
      calWheel.acc = 0; calWheel.lockUntil = 0;
      if (acc) calSettle(Math.abs(acc) >= CAL_WHEEL_MIN ? (acc > 0 ? 1 : -1) : 0);
    }, 150);
    if (Date.now() < calWheel.lockUntil || calPager.busy) return;
    calWheel.acc += dx;
    if (Math.abs(calWheel.acc) >= calPagerWidth() * 0.4) {
      var d = calWheel.acc > 0 ? 1 : -1;
      calWheel.acc = 0;
      calWheel.lockUntil = Infinity;          // until this flick's coast stops
      calSettle(d);
      return;
    }
    calDragTo(-calWheel.acc);
  }, { passive:false });

  // Touch: once a swipe reads as sideways, the grid tracks the finger.
  var calTouch = null;
  $('cpCalBody').addEventListener('touchstart', function(e){
    if (!calCanFlip() || calPager.busy || e.touches.length !== 1 || calEl(e).closest('.cp-cal-block,.cp-cal-chip')) { calTouch = null; return; }
    var t = e.touches[0], now = Date.now();
    calTouch = { x:t.clientX, y:t.clientY, lastX:t.clientX, lastT:now, vx:0, mode:null, leftEdge:calAtEdge(-1), rightEdge:calAtEdge(1) };
  }, { passive:true });
  $('cpCalBody').addEventListener('touchmove', function(e){
    var s = calTouch; if (!s) return;
    if (e.touches.length !== 1) { calTouch = null; if (s.mode === 'page') calSettle(0); return; }
    var t = e.touches[0], dx = t.clientX - s.x, dy = t.clientY - s.y;
    if (!s.mode) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      var dir = dx < 0 ? 1 : -1;   // swipe left = forward in time
      s.mode = Math.abs(dx) > Math.abs(dy) && (dir > 0 ? s.rightEdge : s.leftEdge) ? 'page' : 'none';
    }
    if (s.mode !== 'page') return;
    e.preventDefault();
    var now = Date.now();
    if (now > s.lastT) { s.vx = (t.clientX - s.lastX) / (now - s.lastT); s.lastX = t.clientX; s.lastT = now; }
    // Only page towards a side the grid can't scroll to itself.
    if (!s.leftEdge) dx = Math.min(dx, 0);
    if (!s.rightEdge) dx = Math.max(dx, 0);
    calDragTo(dx);
  }, { passive:false });
  function calTouchEnd(cancelled){
    var s = calTouch; calTouch = null;
    if (!s || s.mode !== 'page') return;
    calUi.justDragged = Date.now();   // don't open "Add event" from the swipe
    var off = calPager.offset, dir = 0;
    if (!cancelled && off) {
      var want = off < 0 ? 1 : -1;
      var flick = Date.now() - s.lastT < 120 && Math.abs(s.vx) > 0.35;
      if (flick) dir = (s.vx < 0 ? 1 : -1) === want ? want : 0;   // a flick back cancels
      else if (Math.abs(off) >= Math.max(CAL_SWIPE_MIN, calPagerWidth() * 0.22)) dir = want;
    }
    calSettle(dir);
  }
  $('cpCalBody').addEventListener('touchend', function(){ calTouchEnd(false); }, { passive:true });
  $('cpCalBody').addEventListener('touchcancel', function(){ calTouchEnd(true); }, { passive:true });

  // Left / right arrow keys while the calendar has focus.
  $('cpCalendarCard').addEventListener('keydown', function(e){
    if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || (!calStrip() && !calCanFlip())) return;
    if (e.target.closest('input,textarea,select,[contenteditable]')) return;
    e.preventDefault();
    calAction(e.key === 'ArrowRight' ? 'next' : 'prev');
  });

  // Week view: drag a block to move it. Vertical snaps to 15 minutes,
  // horizontal to whole days.
  $('cpCalBody').addEventListener('pointerdown', function(e){
    var block = calEl(e).closest('.cp-cal-block');
    if (!block || e.button !== 0) return;
    e.stopPropagation();
    var col = block.parentElement;
    var drag = { id:block.getAttribute('data-cal-event'), x0:e.clientX, y0:e.clientY, w:col.getBoundingClientRect().width,
      col:parseInt(col.getAttribute('data-cal-col'), 10), moved:false, dMin:0, dDay:0 };
    var strip = block.closest('[data-cal-n]');
    drag.maxCol = strip ? parseInt(strip.getAttribute('data-cal-n'), 10) - 1 : 6;
    var ev0 = calFindEvent(drag.id);
    var timeEl = block.querySelector('.cp-cal-block-time');
    var short = block.classList.contains('is-short');
    // Grabbing the bottom edge resizes instead of moving.
    drag.resize = !!(ev0 && calEl(e).closest('[data-cal-resize]'));
    if (drag.resize) {
      drag.h0 = block.offsetHeight;
      var startMin = ev0.start.getHours() * 60 + ev0.start.getMinutes();
      var durMin = Math.round((ev0.end - ev0.start) / 60000);
      drag.minD = 15 - durMin;                      // never shorter than 15 min
      drag.maxD = 24 * 60 - (startMin + durMin);    // never past midnight
    }
    calUi.drag = drag;

    function move(m){
      var dx = m.clientX - drag.x0, dy = m.clientY - drag.y0;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 5) return;
      if (!drag.moved) { drag.moved = true; block.classList.add(drag.resize ? 'is-resizing' : 'is-dragging'); document.body.style.userSelect = 'none'; }
      if (drag.resize) {
        drag.dMin = Math.max(drag.minD, Math.min(drag.maxD, Math.round((dy / CAL_ROW) * 4) * 15));
        block.style.height = Math.max(18, drag.h0 + drag.dMin / 60 * CAL_ROW) + 'px';
        if (timeEl) timeEl.textContent = calRangeShort(ev0.start, new Date(ev0.end.getTime() + drag.dMin * 60000));
        return;
      }
      drag.dMin = Math.round((dy / CAL_ROW) * 4) * 15;
      drag.dDay = Math.max(-drag.col, Math.min(drag.maxCol - drag.col, Math.round(dx / drag.w)));
      block.style.transform = 'translate(' + (drag.dDay * drag.w) + 'px,' + (drag.dMin / 60 * CAL_ROW) + 'px)';
      if (ev0 && timeEl) {
        var s = calShifted(ev0.start, drag.dDay, drag.dMin);
        timeEl.textContent = short ? calFmtTime(s) : calRangeShort(s, new Date(s.getTime() + (ev0.end - ev0.start)));
      }
    }
    function up(){
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      document.body.style.userSelect = '';
      calUi.drag = null;
      calUi.justDragged = Date.now();
      if (!drag.moved) {
        if (calTapOpensEdit(drag.id)) return;
        calUi.selId = calUi.selId === drag.id ? null : drag.id; calRenderCalendar(); return;
      }
      if (drag.resize) {
        if (drag.dMin) calMoveEvent(drag.id, 0, 0, drag.dMin);
        else { calUi.selId = drag.id; calRenderCalendar(); }
        return;
      }
      if (drag.dMin || drag.dDay) calMoveEvent(drag.id, drag.dDay, drag.dMin);
      else { calUi.selId = drag.id; calRenderCalendar(); }
    }
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  });

  // Month view: drag a chip onto another day (keeps its time of day).
  $('cpCalBody').addEventListener('dragstart', function(e){
    var chip = calEl(e).closest('.cp-cal-chip[draggable]'); if (!chip) return;
    calUi.dragId = chip.getAttribute('data-cal-event');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', calUi.dragId);
  });
  $('cpCalBody').addEventListener('dragover', function(e){
    var cell = calEl(e).closest('.cp-cal-cell'); if (!cell || !calUi.dragId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    $('cpCalBody').querySelectorAll('.cp-cal-cell.is-over').forEach(function(c){ if (c !== cell) c.classList.remove('is-over'); });
    cell.classList.add('is-over');
  });
  $('cpCalBody').addEventListener('dragend', function(){
    calUi.dragId = null;
    $('cpCalBody').querySelectorAll('.cp-cal-cell.is-over').forEach(function(c){ c.classList.remove('is-over'); });
  });
  $('cpCalBody').addEventListener('drop', function(e){
    var cell = calEl(e).closest('.cp-cal-cell'); if (!cell || !calUi.dragId) return;
    e.preventDefault();
    var id = calUi.dragId; calUi.dragId = null;
    var ev = calFindEvent(id); if (!ev) return;
    var days = Math.round((parseLocalDate(cell.getAttribute('data-cal-day')) - calMidnight(ev.start)) / 86400000);
    if (days) calMoveEvent(id, days, 0);
    else { calUi.selId = id; calRenderCalendar(); }
  });

  $('cpCalFormOverlay').addEventListener('click', function(e){
    var t = e.target.closest('[data-cal-formprovider]');
    if (t) { calUi.form.provider = t.getAttribute('data-cal-formprovider'); calRenderFormChips(); return; }
    t = e.target.closest('[data-cal-formcore]');
    if (t) { calUi.form.core = t.getAttribute('data-cal-formcore') || 'none'; calUi.form.coreTouched = true; calRenderFormChips(); }
  });
  $('cpCalFormTitle').addEventListener('input', function(){
    var f = calUi.form; if (!f || f.coreTouched) return;
    var next = calSuggestCore(this.value);
    if (next !== f.core) { f.core = next; calRenderFormChips(); }
  });
  $('cpCalFormSave').addEventListener('click', calSaveForm);
  $('cpCalFormRepeat').addEventListener('change', calFormRepeatUi);
  $('cpCalFormDays').addEventListener('click', function(e){
    var b = e.target.closest('[data-cal-formday]'), f = calUi.form; if (!b || !f) return;
    var d = +b.getAttribute('data-cal-formday'), i = f.days.indexOf(d);
    if (i >= 0) f.days.splice(i, 1); else f.days.push(d);
    f.daysTouched = true;
    calFormDaysUi();
  });
  $('cpCalFormStart').addEventListener('input', calFormDur);
  $('cpCalFormEnd').addEventListener('input', calFormDur);
  $('cpCalFormDate').addEventListener('input', function(){ calFormDur(); calFormDaysUi(); });
  $('cpCalFormNotes').addEventListener('input', calFormNotesFit);
  // Enter in a one-line field saves; Escape closes the panel.
  $('cpCalFormOverlay').addEventListener('keydown', function(e){
    if (e.key === 'Escape') { e.preventDefault(); closeModal('cpCalFormOverlay'); calUi.form = null; return; }
    if (e.key === 'Enter' && !e.shiftKey && e.target.tagName === 'INPUT') { e.preventDefault(); calSaveForm(); }
  });

  // Keeps the now line moving.
  setInterval(function(){
    if (viewingClientId && !$('cpCalendarView').hidden && !calUi.drag && !calUi.dragId) calRenderCalendar();
  }, 60000);

  // ─── Next Session card: "Join call" wired to the connected calendar(s) ──
  // A meeting is "appropriate" to join if it has a call link and is either
  // already underway or starting within the next 15 minutes. Otherwise the
  // client hasn't got anything to join yet, so the CTA suggests booking one.
  var JOIN_WINDOW_MS = 15 * 60 * 1000;

  function calAllEvents(){
    return calState.google.events.concat(calState.outlook.events)
      .sort(function(a,b){ return a.start - b.start; });
  }

  function calJoinableMeeting(){
    var now = new Date();
    var soon = new Date(now.getTime() + JOIN_WINDOW_MS);
    var upcoming = calAllEvents().filter(function(ev){
      return !ev.allDay && ev.joinUrl && ev.end > now && ev.start <= soon;
    });
    return upcoming[0] || null;
  }

  function calScheduleCallUrl(){
    return 'https://calendar.google.com/calendar/render?action=TEMPLATE'
      + '&text=' + encodeURIComponent('Coaching Call')
      + '&details=' + encodeURIComponent('Scheduled from your client portal.');
  }

  // Coaching calls go through /join, which only hands out the Meet link once
  // a recent pre-call form is in. callGate is public.my_call_gate() for the
  // signed-in client (scripts/client_call_gate.sql); null until loaded, for
  // the coach, or if that script hasn't been run.
  var callGate = null;
  async function loadCallGate(){
    if (isCoachSession) { callGate = null; return; }
    var r = await sb.rpc('my_call_gate');
    if (r.error) return;
    callGate = r.data || null;
    renderSessionCTA();
  }

  function renderSessionCTA(){
    var btn = $('cpJoinCallBtn');
    if (!btn) return;
    $('cpSessionCard').querySelector('.cp-cta-row').hidden = false;
    if (callGate && callGate.has_link && !isCoachSession) {
      btn.textContent = callGate.form_done ? 'Join coaching call' : 'Pre-call form → Join call';
      btn.href = JOIN_PAGE_URL;
      btn.removeAttribute('target');
      btn.classList.remove('cp-cta-schedule');
      return;
    }
    btn.setAttribute('target', '_blank');
    var meeting = calJoinableMeeting();
    if (meeting) {
      btn.textContent = 'Join call';
      btn.href = meeting.joinUrl;
      btn.classList.remove('cp-cta-schedule');
    } else {
      // "Schedule a call" is switched off for now: no button without a call to join.
      $('cpSessionCard').querySelector('.cp-cta-row').hidden = true;
    }
  }

  $('cpCalConnectGoogle').addEventListener('click', function(){
    if (isCoachSession) return;
    if (calState.google.connected && !calState.google.needsReconnect) calDisconnectGoogle();
    else calConnectGoogle();
  });
  $('cpCalConnectOutlook').addEventListener('click', function(){
    if (isCoachSession) return;
    if (calState.outlook.connected && !calState.outlook.needsReconnect) calDisconnectOutlook();
    else calConnectOutlook();
  });

  function renderReminder(){
    var day = portalData.reminderDay, ch = portalData.reminderChannel;
    $('cpRemDay').textContent = day; $('cpRemChannel').textContent = ch;
    $('cpRemToggle').classList.toggle('is-on', portalData.reminderOn);
    var open = portalData.tasks.filter(function(t){ return !t.done; }).length;
    $('cpRemLine').textContent = portalData.reminderOn
      ? open+' of '+portalData.tasks.length+' still open — reminder goes out '+day+' 7:00 AM by '+ch+'.'
      : 'Reminders are off. You will not be nudged before your next call.';
  }

  function persistDashPatch(patch){
    if (!viewingClientId) return Promise.resolve();
    var row = Object.assign({ client_id: viewingClientId }, patch);
    return sb.from('client_dashboard').upsert(row, { onConflict: 'client_id' }).then(function(res){
      if (res.error) console.error('Failed to save dashboard change:', res.error);
      return res;
    });
  }

  $('cpRemDay').addEventListener('click', function(){
    if (!portalData) return;
    var idx = remDays.indexOf(portalData.reminderDay);
    portalData.reminderDay = remDays[(idx+1+remDays.length) % remDays.length];
    renderReminder();
    persistDashPatch({ reminder_day: portalData.reminderDay });
  });

  $('cpRemChannel').addEventListener('click', function(){
    if (!portalData) return;
    var idx = remChans.indexOf(portalData.reminderChannel);
    portalData.reminderChannel = remChans[(idx+1+remChans.length) % remChans.length];
    renderReminder();
    persistDashPatch({ reminder_channel: portalData.reminderChannel });
  });

  $('cpRemToggle').addEventListener('click', function(){
    if (!portalData) return;
    portalData.reminderOn = !portalData.reminderOn;
    renderReminder();
    persistDashPatch({ reminder_on: portalData.reminderOn });
  });

  $('cpTaskList').addEventListener('click', function(e){
    var btn = e.target.closest('.cp-task-check'); if (!btn || !portalData) return;
    e.stopPropagation();
    var idx = parseInt(btn.getAttribute('data-idx'),10);
    var task = portalData.tasks[idx]; if (!task) return;
    task.done = !task.done;
    renderTasks(); renderReminder();
    sb.from('client_tasks').update({ done: task.done }).eq('id', task.id);
  });

  // ─── Vision board header (client- or coach-uploaded image, faded into the page) ──
  // The client's chosen focal point is stored as a "#pos=x,y" fragment (percentages,
  // fed straight into object-position) on vision_board_url itself, so recentering
  // needs no extra column. The fragment never reaches the storage server.
  // An optional third number is the zoom in % (100 = fill the band, the
  // default; older links have none). Zoom scales around the focal point,
  // like assignment covers in the library.
  var visionEdit = null; // { x, y, z } draft framing while repositioning, else null
  var VISION_MAX_ZOOM = 300; // %

  function parseVisionUrl(url){
    var m = /#pos=(-?[\d.]+),(-?[\d.]+)(?:,([\d.]+))?$/.exec(url || '');
    return {
      src: (url || '').replace(/#.*$/, ''),
      x: m ? clampPct(parseFloat(m[1])) : 50,
      y: m ? clampPct(parseFloat(m[2])) : 50,
      z: m && m[3] ? clampZoom(parseFloat(m[3])) : 100
    };
  }
  function clampPct(n){ return isFinite(n) ? Math.min(100, Math.max(0, n)) : 50; }
  function clampZoom(n){ return isFinite(n) ? Math.min(VISION_MAX_ZOOM, Math.max(100, n)) : 100; }
  function buildVisionUrl(src, x, y, z){
    z = Math.round(clampZoom(z || 100));
    return src + '#pos=' + Math.round(x * 10) / 10 + ',' + Math.round(y * 10) / 10 + (z > 100 ? ',' + z : '');
  }

  // The banner is never enlarged past the photo's own pixels: one image pixel
  // per screen (CSS) pixel at most. Filling the width sets the floor; zoom can
  // only go as far as the photo stays crisp, so a saved zoom is capped on wide
  // screens rather than blowing the photo up.
  var VISION_MIN_WIDTH = 1920; // px; narrower uploads would soften on a full-HD screen
  function visionFitScale(){
    var img = $('cpVisionImg');
    if (!img.naturalWidth || !img.clientWidth) return 0;
    return Math.max(img.clientWidth / img.naturalWidth, img.clientHeight / img.naturalHeight);
  }
  function visionCrispZoom(){
    var fit = visionFitScale();
    return fit ? Math.max(100, Math.min(VISION_MAX_ZOOM, 100 / fit)) : VISION_MAX_ZOOM;
  }

  function applyVisionPos(x, y, z){
    z = Math.min(z || 100, visionCrispZoom());
    var pos = x + '% ' + y + '%', img = $('cpVisionImg');
    img.style.objectPosition = pos;
    img.style.transformOrigin = pos;
    img.style.transform = z > 100 ? 'scale(' + z / 100 + ')' : '';
  }

  function renderVisionBand(){
    var band = $('cpVisionBand');
    if (state.view !== 'client' || !portalData) { visionEdit = null; band.hidden = true; return; }

    // The client manages their own board; the coach can also upload, change,
    // reposition or remove it for them (but not while previewing in client mode).
    var isOwner = !!(currentUser && viewingClientId && currentUser.id === viewingClientId) || isCoachUser;
    var url = portalData.visionBoardUrl;
    if (!url && !isOwner) { visionEdit = null; band.hidden = true; return; }
    if (!url || !isOwner) visionEdit = null;

    band.hidden = false;
    band.classList.remove('is-busy');

    var img = $('cpVisionImg');
    var backdrop = $('cpVisionBackdrop');
    if (url) {
      var parsed = parseVisionUrl(url);
      if (img.getAttribute('src') !== parsed.src) { img.src = parsed.src; backdrop.src = parsed.src; }
      img.hidden = false;
      fitVisionImage();
      if (visionEdit) applyVisionPos(visionEdit.x, visionEdit.y, visionEdit.z);
      else applyVisionPos(parsed.x, parsed.y, parsed.z);
    } else {
      img.hidden = true; img.removeAttribute('src');
      backdrop.hidden = true; backdrop.removeAttribute('src');
      $('cpVisionFill').hidden = true;
      band.classList.remove('is-contained');
      $('cpVisionFrame').style.width = '';
    }

    var editing = !!visionEdit;
    band.classList.toggle('is-repositioning', editing);
    if (editing || !url) band.classList.remove('show-controls');
    band.classList.toggle('has-image', !!url);
    // The photo is a button that opens the whole board full screen, except
    // while it's being dragged into place.
    if (url && !editing) {
      img.tabIndex = 0;
      img.setAttribute('role', 'button');
      img.setAttribute('aria-label', 'Vision board, open full screen');
    } else {
      img.removeAttribute('tabindex');
      img.removeAttribute('role');
      img.removeAttribute('aria-label');
    }
    $('cpVisionHint').hidden = !editing;
    $('cpVisionEmptyBtn').hidden = !(isOwner && !url);
    $('cpVisionEmptyBtn').querySelector('.cp-vision-empty-text').textContent = isCoachUser
      ? '+ Upload a vision board for ' + (viewingClientName || 'this client')
      : '+ Upload your vision board';
    $('cpVisionControls').hidden = !(isOwner && url && !editing);
    $('cpVisionEditControls').hidden = !(isOwner && url && editing);
  }

  // The photo always spans the band edge to edge (object-fit: cover): it is
  // scaled in proportion until it fills the full width and height, and the
  // overflow is cropped, never stretched. Reposition/zoom picks what shows.
  function fitVisionImage(){
    $('cpVisionBand').classList.remove('is-contained');
    $('cpVisionFrame').style.width = '';
    $('cpVisionFill').hidden = true;
    $('cpVisionBackdrop').hidden = true;
    // Re-apply the framing now that the photo's size is known, so the zoom cap
    // for this screen width takes effect.
    var img = $('cpVisionImg'), low = $('cpVisionLowRes');
    if (img.hidden || !portalData || !portalData.visionBoardUrl) { low.hidden = true; return; }
    var p = visionEdit || parseVisionUrl(portalData.visionBoardUrl);
    applyVisionPos(p.x, p.y, p.z);
    // A photo with fewer pixels than the band is wide has to be enlarged to
    // span it, and looks soft. Tell whoever manages the board (only they see
    // the controls) to swap it for a bigger one.
    var fit = visionFitScale();
    low.hidden = !(fit > 1.05);
    if (!low.hidden) low.textContent = 'This photo is only ' + img.naturalWidth + 'px wide, so it looks soft across the screen. Change it to one at least ' + VISION_MIN_WIDTH + 'px wide.';
  }

  $('cpVisionImg').addEventListener('load', fitVisionImage);
  (function(){
    var raf = 0;
    window.addEventListener('resize', function(){
      if (raf) return;
      raf = requestAnimationFrame(function(){ raf = 0; fitVisionImage(); });
    });
  })();

  // Reads an image file's pixel size before it's uploaded.
  function imageFileSize(file){
    return new Promise(function(resolve){
      var u = URL.createObjectURL(file), im = new Image();
      im.onload = function(){ URL.revokeObjectURL(u); resolve({ w: im.naturalWidth, h: im.naturalHeight }); };
      im.onerror = function(){ URL.revokeObjectURL(u); resolve(null); };
      im.src = u;
    });
  }

  function startVisionReposition(){
    if (!portalData || !portalData.visionBoardUrl) return;
    var parsed = parseVisionUrl(portalData.visionBoardUrl);
    visionEdit = { x: parsed.x, y: parsed.y, z: parsed.z };
    renderVisionBand();
  }

  // Clicking the banner shows the whole, uncropped board over the page.
  function openVisionFull(){
    if (visionEdit || !portalData || !portalData.visionBoardUrl || !window.CCFileViewer) return;
    window.CCFileViewer.show('Vision board', 'img', parseVisionUrl(portalData.visionBoardUrl).src);
  }
  $('cpVisionImg').addEventListener('click', openVisionFull);
  $('cpVisionImg').addEventListener('keydown', function(e){
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    openVisionFull();
  });

  $('cpVisionRepositionBtn').addEventListener('click', startVisionReposition);
  $('cpVisionCancelPosBtn').addEventListener('click', function(){
    visionEdit = null;
    renderVisionBand();
  });
  $('cpVisionSavePosBtn').addEventListener('click', async function(){
    if (!visionEdit || !portalData || !portalData.visionBoardUrl) return;
    var prevUrl = portalData.visionBoardUrl;
    var url = buildVisionUrl(parseVisionUrl(prevUrl).src, visionEdit.x, visionEdit.y, Math.min(visionEdit.z, visionCrispZoom()));
    portalData.visionBoardUrl = url;
    visionEdit = null;
    setVisionBusy(true);
    var res = await persistDashPatch({ vision_board_url: url });
    setVisionBusy(false);
    if (res && res.error) {
      portalData.visionBoardUrl = prevUrl;
      alert('Saving the new position failed: ' + res.error.message);
    }
    renderVisionBand();
  });

  // Drag the image to move its focal point; scroll (or pinch on a trackpad)
  // over it to zoom. With object-fit:cover only the axis that overflows the
  // band can move until you zoom in; dragging by the full overflow distance
  // sweeps object-position from 0% to 100% on that axis.
  (function(){
    var img = $('cpVisionImg');
    var drag = null;
    // How far the (zoomed) photo overhangs its frame on each axis, in px.
    function overhang(z){
      var w = img.clientWidth, h = img.clientHeight;
      var fit = Math.max(w / img.naturalWidth, h / img.naturalHeight);
      return { x: img.naturalWidth * fit * z / 100 - w, y: img.naturalHeight * fit * z / 100 - h };
    }
    img.addEventListener('pointerdown', function(e){
      if (!visionEdit || !img.naturalWidth) return;
      e.preventDefault();
      var o = overhang(Math.min(visionEdit.z || 100, visionCrispZoom()));
      drag = {
        id: e.pointerId, startX: e.clientX, startY: e.clientY,
        x0: visionEdit.x, y0: visionEdit.y, overX: o.x, overY: o.y
      };
      img.setPointerCapture(e.pointerId);
      $('cpVisionBand').classList.add('is-dragging');
    });
    img.addEventListener('pointermove', function(e){
      if (!drag || e.pointerId !== drag.id || !visionEdit) return;
      if (drag.overX > 1) visionEdit.x = clampPct(drag.x0 - (e.clientX - drag.startX) / drag.overX * 100);
      if (drag.overY > 1) visionEdit.y = clampPct(drag.y0 - (e.clientY - drag.startY) / drag.overY * 100);
      applyVisionPos(visionEdit.x, visionEdit.y, visionEdit.z);
    });
    function endDrag(e){
      if (!drag || e.pointerId !== drag.id) return;
      drag = null;
      $('cpVisionBand').classList.remove('is-dragging');
    }
    img.addEventListener('pointerup', endDrag);
    img.addEventListener('pointercancel', endDrag);

    img.addEventListener('wheel', function(e){
      if (!visionEdit || drag || !img.naturalWidth) return;
      var dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      // Zoom stops where the photo would start to lose sharpness.
      var zMax = visionCrispZoom();
      var z0 = Math.min(visionEdit.z || 100, zMax);
      var z = Math.min(zMax, clampZoom(z0 * Math.exp(-dy * 0.002)));
      // At either end of the range, let the page scroll as normal.
      if (Math.abs(z - z0) < 0.01) return;
      e.preventDefault();
      visionEdit.z = z;
      applyVisionPos(visionEdit.x, visionEdit.y, visionEdit.z);
    }, { passive: false });
  })();

  function setVisionBusy(busy){
    $('cpVisionBand').classList.toggle('is-busy', busy);
  }

  $('cpVisionEmptyBtn').addEventListener('click', function(){ $('cpVisionFileInput').click(); });
  $('cpVisionChangeBtn').addEventListener('click', function(){ $('cpVisionFileInput').click(); });

  $('cpVisionRemoveBtn').addEventListener('click', async function(){
    if (!viewingClientId || !portalData) return;
    visionEdit = null;
    setVisionBusy(true);
    await sb.storage.from('vision-boards').remove([viewingClientId + '/vision-board']);
    var prevUrl = portalData.visionBoardUrl;
    portalData.visionBoardUrl = '';
    var res = await persistDashPatch({ vision_board_url: '' });
    if (res && res.error) {
      portalData.visionBoardUrl = prevUrl;
      alert('Removing the vision board failed to save: ' + res.error.message);
    }
    setVisionBusy(false);
    renderVisionBand();
  });

  $('cpVisionFileInput').addEventListener('change', async function(){
    var file = this.files && this.files[0];
    this.value = '';
    if (!file || !viewingClientId) return;
    if (isPdfFile(file)) {
      setVisionBusy(true);
      try { file = (await pdfToPngFiles(file, file.name, 1))[0]; }
      catch (err) { setVisionBusy(false); alert('Could not convert that PDF to an image: ' + err.message); return; }
      setVisionBusy(false);
    }
    if (!/^image\//.test(file.type)) { alert('Please choose an image or PDF file.'); return; }
    if (file.size > 50 * 1024 * 1024) { alert('That image is too large — please choose one under 50MB.'); return; }
    // The banner spans the whole screen, so a small photo would have to be
    // blown up to fill it and turn soft or pixelated.
    var dim = await imageFileSize(file);
    if (dim && dim.w < VISION_MIN_WIDTH) {
      alert('That image is only ' + dim.w + 'px wide. The vision board spans the full width of the screen, so it needs to be at least ' + VISION_MIN_WIDTH + 'px wide to stay sharp. Please choose a larger version.');
      return;
    }

    setVisionBusy(true);
    var path = viewingClientId + '/vision-board';
    var { error } = await sb.storage.from('vision-boards').upload(path, file, { upsert: true, contentType: file.type });
    if (error) {
      setVisionBusy(false);
      alert('Upload failed: ' + error.message);
      return;
    }

    var { data: pub } = sb.storage.from('vision-boards').getPublicUrl(path);
    var url = pub.publicUrl + '?t=' + Date.now();
    var prevUrl = portalData.visionBoardUrl;
    portalData.visionBoardUrl = url;
    var res = await persistDashPatch({ vision_board_url: url });
    setVisionBusy(false);
    if (res && res.error) {
      portalData.visionBoardUrl = prevUrl;
      alert('The image uploaded, but saving it to the dashboard failed: ' + res.error.message);
      renderVisionBand();
      return;
    }
    // Fresh upload starts centered; drop straight into reposition mode so the
    // client can frame it before moving on.
    visionEdit = { x: 50, y: 50, z: 100 };
    renderVisionBand();
  });

  // ─── Render: coach roster / flags / reminder queue ─────────────────────
  // Same list as the CRM in the Chasing Change Dashboard — the dashboard
  // keeps the two in sync (see scripts/client_status.sql).
  var CLIENT_STATUSES = ['Onboarding', 'Core Client', 'College Client', 'Paused', 'Graduated', 'Terminated'];
  function isInactiveStatus(s){ return s === 'Graduated' || s === 'Terminated' ? 1 : 0; }
  // Current = not Paused, Graduated or Terminated. Paused clients aren't
  // current: on the roster they only show under the Paused chip.
  function isCurrentClient(c){ return !isInactiveStatus(c.status) && c.status !== 'Paused'; }
  function statusSelect(c){
    var opts = '<option value="">No status</option>';
    CLIENT_STATUSES.forEach(function(s){ opts += '<option'+(s===c.status?' selected':'')+'>'+s+'</option>'; });
    return '<select class="cp-roster-status" data-status-client="'+c.id+'" aria-label="Status for '+esc(c.name)+'">'+opts+'</select>';
  }

  // Onboarding form still owed (or sent and waiting on review).
  function onbRosterLine(c){
    if (isInactiveStatus(c.status)) return '';
    var r = c.onboarding;
    if (r && r.status === 'reviewed') return '';
    var text = !r ? 'Onboarding form not done' : r.status === 'draft' ? 'Onboarding form started' : 'Onboarding form in · review it';
    return '<div class="cp-roster-onb' + (r && r.status === 'submitted' ? ' is-in' : '') + '">' + esc(text) + '</div>';
  }

  // Portal column: not invited, invited, opened the invite, active
  // (last active). Dates come from coach_client_logins().
  function agoText(iso){
    // Calendar days in the viewer's own time zone, so 8 PM last night reads
    // "yesterday" rather than "today" (it's under 24 hours ago).
    var d = new Date(iso), day = new Date(d); day.setHours(0,0,0,0);
    var days = Math.round((todayStart() - day) / 86400000);
    if (days <= 0) return 'today';
    if (days === 1) return 'yesterday';
    if (days < 14) return days + ' days ago';
    return shortDate(d) + (d.getFullYear() !== new Date().getFullYear() ? ', ' + d.getFullYear() : '');
  }
  // "today, 5:39 PM" / "yesterday, 9:02 AM" / "3 days ago" / "Nov 19".
  function activeText(iso){
    var t = agoText(iso);
    if (t !== 'today' && t !== 'yesterday') return t;
    return t + ', ' + new Date(iso).toLocaleTimeString(undefined, { hour:'numeric', minute:'2-digit' });
  }
  function portalState(c){
    if (!c.invitePending) {
      var sub = c.lastActiveAt ? 'Last active ' + activeText(c.lastActiveAt) : 'Has signed in';
      return { key: 'active', label: 'Active', sub: sub };
    }
    if (!c.email) return { key: 'none', label: 'No email', sub: 'Add one to invite them' };
    if (c.lastSignInAt) return { key: 'opened', label: 'Opened invite', sub: 'No password yet \u00b7 ' + agoText(c.lastSignInAt), btn: 'Resend' };
    if (c.invitedAt) return { key: 'invited', label: 'Invited', sub: 'Sent ' + agoText(c.invitedAt) + ', not opened yet', btn: 'Resend' };
    return { key: 'new', label: 'Not invited', sub: 'Hasn\u2019t been sent an invite', btn: 'Send invite' };
  }
  function portalCell(c){
    var st = portalState(c);
    return '<div class="cp-rw-portal is-' + st.key + '">'
      + '<span class="cp-rw-portal-tag">' + esc(st.label) + '</span>'
      + '<span class="cp-rw-portal-sub">' + esc(st.sub) + '</span>'
      + (st.btn ? '<button type="button" class="cp-rw-invite" data-resend-invite="' + esc(c.id) + '">' + esc(st.btn) + '</button>' : '')
      + '</div>';
  }

  // ─── Coach: invite a client to the portal ─────────────────────────────
  // Goes through the invite-client Edge Function (it needs the service-role
  // key to create the account + send Supabase's "Invite user" email). The
  // CRM in the Chasing Change Dashboard calls the same function.
  var INVITE_FN = 'invite-client';

  async function sendPortalInvite(payload){
    payload.redirect_to = window.location.origin + window.location.pathname;
    try {
      var r = await sb.functions.invoke(INVITE_FN, { body: payload });
      if (r.error) {
        var msg = r.error.message || '';
        if (r.error.context && r.error.context.json) {
          try { var j = await r.error.context.json(); if (j && j.error) msg = j.error; } catch (e) {}
        }
        if (/Failed to send a request|not found|404/i.test(msg)) msg = 'The invite-client function isn\u2019t deployed yet — see scripts/client_invites.sql.';
        return { ok: false, error: msg || 'Could not send the invite.' };
      }
      return r.data || { ok: false, error: 'No response from the invite function.' };
    } catch (e) {
      return { ok: false, error: e.message || 'Could not send the invite.' };
    }
  }

  $('cpInviteOpenBtn').addEventListener('click', function(){
    $('cpInviteName').value = '';
    $('cpInviteEmail').value = '';
    $('cpInviteStatus').value = 'Onboarding';
    $('cpInviteNote').hidden = true;
    hideErr('cpInviteError');
    openModal('cpInviteOverlay');
    $('cpInviteName').focus();
  });

  $('cpInviteSend').addEventListener('click', async function(){
    var name = $('cpInviteName').value.trim();
    var email = $('cpInviteEmail').value.trim();
    hideErr('cpInviteError');
    $('cpInviteNote').hidden = true;
    if (!name) { showErr('cpInviteError', 'Add the client\u2019s name.'); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { showErr('cpInviteError', 'Enter a valid email address.'); return; }

    setLoading($('cpInviteSend'), true, 'Sending…');
    var res = await sendPortalInvite({ email: email, full_name: name, status: $('cpInviteStatus').value });
    setLoading($('cpInviteSend'), false, 'Send invite');

    if (!res.ok) { showErr('cpInviteError', res.error || 'Could not send the invite.'); return; }
    $('cpInviteNote').textContent = res.message || ('Invitation sent to ' + email + '.');
    $('cpInviteNote').hidden = false;
    $('cpInviteName').value = '';
    $('cpInviteEmail').value = '';
    loadRoster();
  });

  $('cpInviteEmail').addEventListener('keydown', function(e){ if (e.key === 'Enter') $('cpInviteSend').click(); });

  // ─── Coach: permanently delete a client ───────────────────────────────
  // Goes through the delete-client Edge Function (removing the login needs
  // the service-role key). The CRM can call the same function.
  var DELETE_FN = 'delete-client';
  var deleteTarget = null;

  function openDeleteClient(id, name){
    deleteTarget = { id: id, name: (name || '').trim() || 'this client' };
    $('cpDeleteName').textContent = deleteTarget.name;
    $('cpDeleteNameHint').textContent = deleteTarget.name;
    $('cpDeleteConfirm').value = '';
    $('cpDeleteGo').disabled = true;
    hideErr('cpDeleteError');
    openModal('cpDeleteOverlay');
    $('cpDeleteConfirm').focus();
  }

  function deleteConfirmed(){
    return !!deleteTarget && $('cpDeleteConfirm').value.trim().toLowerCase() === deleteTarget.name.toLowerCase();
  }

  $('cpDeleteConfirm').addEventListener('input', function(){ $('cpDeleteGo').disabled = !deleteConfirmed(); });
  $('cpDeleteConfirm').addEventListener('keydown', function(e){ if (e.key === 'Enter' && deleteConfirmed()) $('cpDeleteGo').click(); });

  $('cpDeleteGo').addEventListener('click', async function(){
    if (!deleteConfirmed()) return;
    var target = deleteTarget;
    hideErr('cpDeleteError');
    setLoading($('cpDeleteGo'), true, 'Deleting…');
    var res;
    try {
      var r = await sb.functions.invoke(DELETE_FN, { body: { client_id: target.id } });
      if (r.error) {
        var msg = r.error.message || '';
        if (r.error.context && r.error.context.json) {
          try { var j = await r.error.context.json(); if (j && j.error) msg = j.error; } catch (e) {}
        }
        if (/Failed to send a request|not found|404/i.test(msg)) msg = 'The delete-client function isn\u2019t deployed yet — run: supabase functions deploy delete-client';
        res = { ok: false, error: msg };
      } else {
        res = r.data || { ok: false, error: 'No response from the delete function.' };
      }
    } catch (e) {
      res = { ok: false, error: e.message || 'Could not delete the client.' };
    }
    setLoading($('cpDeleteGo'), false, 'Delete client');
    if (!res.ok) { showErr('cpDeleteError', res.error || 'Could not delete the client.'); $('cpDeleteGo').disabled = !deleteConfirmed(); return; }
    closeModal('cpDeleteOverlay');
    deleteTarget = null;
    if (editState && $('cpEditOverlay') && !$('cpEditOverlay').hidden) closeEditPortal();
    roster = roster.filter(function(c){ return c.id !== target.id; });
    renderRoster();
    loadRoster();
  });

  // Avatar / progress colour for each status.
  var STATUS_COLORS = { 'Onboarding':'#2a9df0', 'Core Client':'#3d9b37', 'College Client':'#aa70d7', 'Paused':'#f58b1c', 'Graduated':'#5b6b7a', 'Terminated':'#5b6b7a' };
  function initialsOf(name){
    var w = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!w.length) return '?';
    return ((w[0][0] || '') + (w.length > 1 ? w[w.length - 1][0] : '')).toUpperCase();
  }
  // Roster filter chips: everyone current, or one status. Paused clients
  // only show under their own chip. Past clients (Graduated / Terminated)
  // always sit folded at the bottom.
  var ROSTER_FILTERS = [
    { key:'all', label:'All current' },
    { key:'Onboarding', label:'Onboarding' },
    { key:'Core Client', label:'Core' },
    { key:'College Client', label:'College' },
    { key:'Paused', label:'Paused' }
  ];
  var rosterFilter = 'all';
  var rosterQuery = '';
  // Roster sort. Default: whoever's program ends soonest first; clients
  // with no end date sit at the bottom.
  var rosterSort = 'end-asc';
  try { rosterSort = localStorage.getItem('cpRosterSort') || rosterSort; } catch (e) {}
  var ROSTER_STATUS_ORDER = ['Onboarding','Core Client','College Client','Paused','Graduated','Terminated'];
  function sortRoster(list){
    function byName(a, b){ return String(a.name).localeCompare(String(b.name), undefined, { sensitivity:'base' }); }
    function endDay(c){ var d = parseDay(c.offboardDate); return d ? d.getTime() : null; }
    return list.slice().sort(function(a, b){
      if (rosterSort === 'name-asc') return byName(a, b);
      if (rosterSort === 'name-desc') return byName(b, a);
      if (rosterSort === 'status') {
        var sa = ROSTER_STATUS_ORDER.indexOf(a.status), sb = ROSTER_STATUS_ORDER.indexOf(b.status);
        if (sa < 0) sa = 99;
        if (sb < 0) sb = 99;
        return sa - sb || byName(a, b);
      }
      var ea = endDay(a), eb = endDay(b);
      if (ea === null || eb === null) return (ea === null) - (eb === null) || byName(a, b);
      return (rosterSort === 'end-desc' ? eb - ea : ea - eb) || byName(a, b);
    });
  }
  function rosterRow(c){
    var inactive = isInactiveStatus(c.status);
    var col = STATUS_COLORS[c.status] || '#071f35';
    var hw = hwReviewQueue.filter(function(r){ return r.clientId === c.id; }).length;
    var formAt = ciWeekByClient[c.id];
    var pct = c.startsOn ? 0 : c.weekTotal ? Math.min(100, Math.round(c.weekNow / c.weekTotal * 100)) : 0;
    var weekText = c.startsOn ? weekLabel(c) : c.weekTotal ? 'Week ' + c.weekNow + ' of ' + c.weekTotal : 'No program dates';
    var alerts = onbRosterLine(c)
      + (hw && !inactive ? '<span class="cp-rw-review">' + hw + ' to review</span>' : '');
    return '<div class="cp-roster-row' + (inactive ? ' is-inactive' : '') + '" data-view-client="' + c.id + '" role="button" tabindex="0" aria-label="Open ' + esc(c.name) + '’s portal" style="--av:' + col + '">'
      + '<div class="cp-rw-who"><span class="cp-rw-avatar" aria-hidden="true">' + esc(initialsOf(c.name)) + '</span>'
      + '<div class="cp-rw-id"><span class="cp-roster-name">' + esc(c.name) + '</span>'
      + '<span class="cp-rw-sub">' + esc(c.route) + '</span>'
      + '<div class="cp-rw-alerts">' + alerts + '</div></div></div>'
      + '<div class="cp-rw-prog"><span class="cp-roster-week">' + esc(weekText) + (inactive ? '' : pfRosterChips(c)) + '</span>'
      + (c.weekTotal ? '<div class="cp-rw-bar" aria-hidden="true"><span style="width:' + pct + '%"></span></div>' : '') + '</div>'
      + '<div class="cp-rw-week">' + (inactive ? '' : formAt ? statusPill('Form in · ' + shortDate(new Date(formAt)), '#3d9b37') : statusPill('No form yet', '#5b6b7a')) + '</div>'
      + portalCell(c)
      + statusSelect(c)
      + '<div class="cp-rw-actions"><button type="button" class="cp-roster-edit" data-edit-client="' + c.id + '">Edit</button></div>'
      + '</div>';
  }
  function renderRoster(){
    var current = roster.filter(isCurrentClient);
    var paused = roster.filter(function(c){ return c.status === 'Paused'; });
    var past = roster.filter(function(c){ return isInactiveStatus(c.status); });
    $('cpRosterCount').textContent = current.length ? String(current.length) : '';
    $('cpRosterFilters').innerHTML = ROSTER_FILTERS.map(function(f){
      var n = f.key === 'all' ? current.length : f.key === 'Paused' ? paused.length : current.filter(function(c){ return c.status === f.key; }).length;
      if (f.key !== 'all' && !n && rosterFilter !== f.key) return '';
      var on = rosterFilter === f.key;
      return '<button type="button" class="cp-rf-chip' + (on ? ' is-on' : '') + '" data-roster-filter="' + esc(f.key) + '" aria-pressed="' + on + '">' + esc(f.label) + ' <span>' + n + '</span></button>';
    }).join('');
    var q = rosterQuery.trim().toLowerCase();
    function matches(c){ return !q || (c.name + ' ' + c.route + ' ' + c.email + ' ' + portalState(c).label).toLowerCase().indexOf(q) >= 0; }
    var pool = rosterFilter === 'Paused' ? paused : current;
    var shown = sortRoster(pool.filter(function(c){ return (rosterFilter === 'all' || c.status === rosterFilter) && matches(c); }));
    var pastShown = sortRoster(past.filter(matches));
    var wasOpen = !!document.querySelector('#cpRosterList .cp-roster-past[open]');
    var h = shown.map(rosterRow).join('');
    if (!shown.length) {
      h = '<p class="cp-roster-empty">' + (!roster.length ? 'No clients yet. Invite your first one to get started.'
        : q ? 'No clients match “' + esc(rosterQuery.trim()) + '”.' : 'No clients with this status.') + '</p>';
    }
    if (pastShown.length && rosterFilter === 'all') {
      h += '<details class="cp-roster-past"' + (wasOpen || q ? ' open' : '') + '><summary>Past clients · ' + pastShown.length + '</summary>' + pastShown.map(rosterRow).join('') + '</details>';
    }
    $('cpRosterList').innerHTML = h;
    renderRosterStats();
  }
  // At-a-glance tiles. Check-ins done comes from renderCiQueue (it needs the calendar).
  var rosterCiDone = null;
  function renderRosterStats(){
    var el = $('cpRosterStats'); if (!el) return;
    var current = roster.filter(isCurrentClient);
    if (!roster.length) { el.innerHTML = ''; return; }
    var invites = current.filter(function(c){ return c.invitePending; }).length;
    var milestones = current.filter(function(c){ return pfAttention(c.milestones).length; }).length;
    var onb = current.filter(function(c){ return c.onboarding && c.onboarding.status === 'submitted'; }).length;
    var review = hwReviewQueue.length + onb;
    function tile(num, label, alertColor, extra){
      return '<div class="cp-rs-tile' + (alertColor ? ' is-alert' : '') + '"' + (alertColor ? ' style="--rs:' + alertColor + '"' : '') + '>'
        + '<p class="cp-rs-num">' + num + '</p><p class="cp-rs-label">' + esc(label) + '</p>' + (extra || '') + '</div>';
    }
    var ci = rosterCiDone;
    var ciPct = ci && ci.total ? Math.round(ci.done / ci.total * 100) : 0;
    el.innerHTML = tile(current.length, current.length === 1 ? 'Current client' : 'Current clients')
      + tile(ci ? ci.done + '<small> / ' + ci.total + '</small>' : '–', 'Check-ins done this week', '', '<div class="cp-rs-bar" aria-hidden="true"><span style="width:' + ciPct + '%"></span></div>')
      + tile(review, review === 1 ? 'Thing to review' : 'Things to review', review ? '#c0571a' : '')
      + tile(milestones, 'Milestone check-ins due', milestones ? '#f58b1c' : '')
      + tile(invites, invites === 1 ? 'Invite not accepted' : 'Invites not accepted', invites ? '#b26a00' : '');
  }
  $('cpRosterFilters').addEventListener('click', function(e){
    var b = e.target.closest('[data-roster-filter]'); if (!b) return;
    rosterFilter = b.getAttribute('data-roster-filter');
    renderRoster();
  });
  if ($('cpRosterSort').querySelector('option[value="' + rosterSort + '"]')) $('cpRosterSort').value = rosterSort; else rosterSort = 'end-asc';
  $('cpRosterSort').addEventListener('change', function(e){
    rosterSort = e.target.value;
    try { localStorage.setItem('cpRosterSort', rosterSort); } catch (err) {}
    renderRoster();
  });
  $('cpRosterSearch').addEventListener('input', function(e){
    rosterQuery = e.target.value || '';
    renderRoster();
  });

  // ─── Coach: Client database (every client's CRM row, one table) ────────
  // Current hides Graduated / Terminated / Paused. Testimonial and Case study
  // are editable in place; the name opens the client's portal.
  var dbFilter = 'active';
  function renderDatabase(){
    var rows = roster.filter(function(c){ return dbFilter === 'all' || !(isInactiveStatus(c.status) || c.status === 'Paused'); });
    rows = rows.slice().sort(function(a, b){
      return isInactiveStatus(a.status) - isInactiveStatus(b.status) || String(a.name).localeCompare(String(b.name));
    });
    var dash = '<span class="cp-db-muted">—</span>';
    var h = '<thead><tr><th>Client</th><th>Status</th><th>Program</th><th>Week</th><th>Days left</th><th>Testimonial</th><th>Case study</th><th>Renewal</th><th>Email</th><th>Time zone</th><th>Cores</th><th>Weight → goal</th></tr></thead><tbody>';
    rows.forEach(function(c){
      var m = crmByClient[c.id];
      var on = parseDay(c.onboardDate), off = parseDay(c.offboardDate);
      var prog = on || off ? (on ? shortDate(on) : '?') + ' → ' + (off ? shortDate(off) : '?') : '';
      var left = off ? daysBetween(todayStart(), off) : null;
      var email = (m && m.email) || c.email;
      h += '<tr' + (isInactiveStatus(c.status) ? ' class="is-inactive"' : '') + '>'
        + '<td class="cp-db-nowrap"><button type="button" class="cp-db-name" data-db-open="' + c.id + '">' + esc(c.name) + '</button></td>'
        + '<td class="cp-db-nowrap">' + (c.status ? esc(c.status) : dash) + '</td>'
        + '<td class="cp-db-nowrap">' + (prog ? esc(prog) : dash) + '</td>'
        + '<td class="cp-db-nowrap">' + (c.weekTotal || c.startsOn ? esc(weekLabel(c)) : dash) + '</td>'
        + '<td class="cp-db-nowrap">' + (left == null ? dash : esc(left >= 0 ? String(left) : 'Ended')) + '</td>'
        + '<td>' + (m ? crmSelect(c.id, 'testimonial', m.testimonial, 'Testimonial for ' + c.name) : dash) + '</td>'
        + '<td>' + (m ? crmSelect(c.id, 'case_study', m.case_study, 'Case study for ' + c.name) : dash) + '</td>'
        + '<td class="cp-db-nowrap">' + (m && m.renewal ? esc(m.renewal) : dash) + '</td>'
        + '<td>' + (email ? '<a href="mailto:' + esc(email) + '">' + esc(email) + '</a>' : dash) + '</td>'
        + '<td class="cp-db-nowrap">' + (m && m.time_zone ? esc(m.time_zone) : dash) + '</td>'
        + '<td>' + (m && m.cores ? esc(m.cores) : dash) + '</td>'
        + '<td class="cp-db-nowrap">' + (m && weightGoal(m) ? esc(weightGoal(m)) : dash) + '</td>'
        + '</tr>';
    });
    if (!rows.length) h += '<tr><td colspan="12" class="cp-db-muted">' + (roster.length ? 'No current clients. Tap All to see everyone.' : 'No clients yet.') + '</td></tr>';
    $('cpDbTable').innerHTML = h + '</tbody>';
  }
  $('cpDbTable').addEventListener('click', function(e){
    var b = e.target.closest('[data-db-open]'); if (!b) return;
    var c = findRosterClient(b.getAttribute('data-db-open'));
    if (c) enterClientPortalView(c.id, c.name);
  });
  document.querySelectorAll('[data-db-filter]').forEach(function(btn){
    btn.addEventListener('click', function(){
      dbFilter = btn.getAttribute('data-db-filter');
      document.querySelectorAll('[data-db-filter]').forEach(function(b){
        var on = b === btn; b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      renderDatabase();
    });
  });


  function renderQueue(){
    var h=''; remQueue.forEach(function(q){ h+='<div class="cp-queue-row"><span class="cp-dot" style="background:'+q.color+'"></span><div><p class="cp-queue-name">'+esc(q.name)+'</p><p class="cp-queue-why">'+esc(q.why)+'</p></div></div>'; });
    $('cpQueueList').innerHTML=h;
    $('cpQueueSummary').textContent = remQueue.length + ' queued';
  }

  // Coach nav (shared-coach-nav.js): Dashboard, Forms, Education Curriculum
  // and Client Database are sections of the coach view.
  var coachSection = 'dashboard';
  function setCoachSection(key){
    coachSection = key === 'database' || key === 'forms' || key === 'curriculum' ? key : 'dashboard';
    $('cpCoachView').classList.toggle('is-database', coachSection === 'database');
    $('cpCoachView').classList.toggle('is-forms', coachSection === 'forms');
    $('cpCoachView').classList.toggle('is-curriculum', coachSection === 'curriculum');
    $('cpDbCard').hidden = coachSection !== 'database';
    $('cpFormsCard').hidden = coachSection !== 'forms';
    $('cpCurCard').hidden = coachSection !== 'curriculum';
    if (coachSection === 'forms') renderFormsList(true);
    if (coachSection === 'curriculum') loadCurriculum();
    if (window.ccCoachNav) window.ccCoachNav.setActive(coachSection);
    if (state.view === 'coach') writeClientParam(null); // ?open=<tab>, so Back returns here
  }

  // Back / Forward: put the page back the way that URL describes it.
  window.addEventListener('popstate', function(){
    if (!currentUser) return;
    var q = new URLSearchParams(window.location.search);
    var tab = tabFromHash() || 'portal';
    if (ownPortal && !q.get('me')) exitOwnPortal();
    else if (!ownPortal && isCoachSession && q.get('me')) { enterOwnPortal(); return; }
    if (!isCoachSession) {
      if (state.view === 'client') setPortalTab(tab);
      return;
    }
    var cid = q.get('client');
    if (cid) {
      var asClient = q.get('as') === 'client';
      if (state.view === 'client' && viewingClientId === cid) {
        if (asClient !== clientMode) toggleClientMode();
        setPortalTab(tab);
        return;
      }
      var c = findRosterClient(cid);
      if (!c) return;
      if (state.view === 'client') exitClientPortalView();
      enterClientPortalView(cid, c.name, tab, asClient);
      return;
    }
    if (hwOpenId) closeHwSheet();
    if (state.view === 'client') exitClientPortalView();
    setCoachSection(q.get('open') || 'dashboard');
  });

  // Forms tab: every form clients fill in (weekly check-in, onboarding and
  // the program milestone forms), each opening the form editor.
  var FORMS_TAB_DESC = {
    pre_call: 'Every client fills this out before their weekly call.',
    onboarding: 'New clients fill this in right after they first sign in, before they see the rest of their portal.',
    midpoint: 'Shows up on a client’s Check-ins tab halfway through their program.',
    renewal: 'Near the end of a program, to plan what’s next (clients see it as “Next phase planning”).',
    offboarding: 'The end-of-program reflection, filled in by you on the final call (clients don’t see it).'
  };
  function formsTabKeys(){ return ['pre_call', 'onboarding'].concat(PROGRAM_FORMS.map(function(p){ return p.key; })); }
  function renderFormsList(reload){
    var el = $('cpFormsList'); if (!el) return;
    el.innerHTML = formsTabKeys().map(function(k){
      var p = pfDef(k);
      var qs = (k === 'pre_call' ? PRECALL_FIELDS : PF_FIELDS[k]).filter(function(f){ return !f.legacy && !f.hidden; }).length;
      var when = k === 'pre_call' ? 'Every week' : k === 'onboarding' ? 'Once, at sign-up' : pfDueLabel(k);
      return '<div class="cp-forms-row"><span class="cp-pf-dot" style="--pf:' + (p ? p.color : '#071f35') + '"></span>'
        + '<div class="cp-forms-main"><p class="cp-forms-name">' + esc(fmFormLabel(k)) + '</p>'
        + '<p class="cp-forms-desc">' + esc(FORMS_TAB_DESC[k] || '') + '</p>'
        + '<p class="cp-forms-meta">' + qs + ' question' + (qs === 1 ? '' : 's') + ' · ' + esc(when) + '</p></div>'
        + '<button type="button" class="cp-btn-sm cp-btn-sm--primary" data-forms-edit="' + k + '">Edit</button></div>';
    }).join('') + formsTabChecklistRow() + formsTabCompetenciesRow();
    // Pick up the coach's saved versions (question counts, due weeks).
    if (reload) Promise.all([loadPreCallForm(), loadProgramForms(), loadOclTemplate()]).then(function(){ if (coachSection === 'forms') renderFormsList(false); }).catch(function(){});
  }
  $('cpFormsList').addEventListener('click', function(e){
    var b = e.target.closest('[data-forms-edit]'); if (!b) return;
    var k = b.getAttribute('data-forms-edit');
    if (k === 'onboarding_checklist') openOclEditor();
    else if (k === 'competencies') setCoachSection('curriculum');
    else openFormEditor(k);
  });
  // Competencies live on their own coach tab; this row is a shortcut to it.
  function formsTabCompetenciesRow(){
    return '<div class="cp-forms-row"><span class="cp-pf-dot" style="--pf:#3d9b37"></span>'
      + '<div class="cp-forms-main"><p class="cp-forms-name">Competencies</p>'
      + '<p class="cp-forms-desc">The skills clients build, each linked to master assignments and ranked by their weeks. Clients see them on their Education tab; edits show on every portal.</p>'
      + '<p class="cp-forms-meta">Shared by every client</p></div>'
      + '<button type="button" class="cp-btn-sm cp-btn-sm--primary" data-forms-edit="competencies">Edit</button></div>';
  }
  // The coach's onboarding checklist (a to-do list, not a client form).
  function formsTabChecklistRow(){
    var n = oclCount(oclTemplate).total;
    return '<div class="cp-forms-row"><span class="cp-pf-dot" style="--pf:#071f35"></span>'
      + '<div class="cp-forms-main"><p class="cp-forms-name">Onboarding checklist</p>'
      + '<p class="cp-forms-desc">Your onboarding to-dos (Pre/Post Onboarding, Body Onboarding), on every client’s Onboarding &amp; Offboarding tab. Edits show for every client at once. Only you see it.</p>'
      + '<p class="cp-forms-meta">' + n + ' task' + (n === 1 ? '' : 's') + ' · Shared by every client</p></div>'
      + '<button type="button" class="cp-btn-sm cp-btn-sm--primary" data-forms-edit="onboarding_checklist">Edit</button></div>';
  }
  $('cpCoachNav').addEventListener('coachnav', function(e){
    var key = e.detail && e.detail.key;
    if (key === 'me') { enterOwnPortal(); return; }
    setCoachSection(key);
  });

  function renderViewToggle(){
    $('cpCoachView').hidden = state.view !== 'coach';
    $('cpPortalTabs').hidden = state.view !== 'client';
    if (state.view === 'client') {
      setPortalTab(state.portalTab || 'portal');
    } else {
      hideAllPortalTabs();
    }
    renderQeFab();
    renderClientModeUi();
  }

  // ?client=<id>&tab=<tab> (e.g. from the assignment library's "Assigned"
  // pop-up) opens that client straight onto that tab. The same ?client=<id>
  // plus a #tab hash is what a coach's refresh reopens.
  var deepLinkUsed = false;
  function openDeepLinkedClient(){
    if (deepLinkUsed) return;
    deepLinkUsed = true;
    var q = new URLSearchParams(window.location.search);
    var cid = q.get('client');
    if (!cid) return;
    var tab = q.get('tab') || initialHashTab || 'portal';
    if (!document.querySelector('[data-portal-tab="' + tab.replace(/[^a-z-]/gi, '') + '"]')) tab = 'portal';
    var c = findRosterClient(cid);
    if (!c) { writeClientParam(null); return; }
    enterClientPortalView(cid, c.name, tab, q.get('as') === 'client');
  }

  function findRosterClient(id){
    return roster.filter(function(r){ return r.id === id; })[0];
  }

  $('cpRosterList').addEventListener('change', async function(e){
    var sel = e.target.closest('[data-status-client]'); if (!sel) return;
    var cid = sel.getAttribute('data-status-client');
    var c = findRosterClient(cid);
    var prev = c ? c.status : '';
    sel.disabled = true;
    var { error } = await sb.from('client_status').upsert(
      { client_id: cid, status: sel.value, updated_at: new Date().toISOString() },
      { onConflict: 'client_id' }
    );
    sel.disabled = false;
    if (error) {
      sel.value = prev;
      alert("Couldn't save the status. If this is the first time, run scripts/client_status.sql in Supabase.");
      return;
    }
    if (c) c.status = sel.value;
    await refreshClientTimeline(cid);
    roster.sort(function(a, b){ return isInactiveStatus(a.status) - isInactiveStatus(b.status); });
    renderRoster(); renderDatabase();
  });

  $('cpRosterList').addEventListener('keydown', function(e){
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var row = e.target.closest('[data-view-client]');
    if (!row || e.target !== row) return;
    e.preventDefault();
    var c = findRosterClient(row.getAttribute('data-view-client'));
    enterClientPortalView(row.getAttribute('data-view-client'), c ? c.name : '');
  });
  $('cpRosterList').addEventListener('click', function(e){
    if (e.target.closest('[data-status-client]')) { e.stopPropagation(); return; }
    var resend = e.target.closest('[data-resend-invite]');
    if (resend) {
      e.stopPropagation();
      var rc = findRosterClient(resend.getAttribute('data-resend-invite'));
      if (!rc || resend.disabled) return;
      resend.disabled = true; resend.textContent = 'Sending…';
      sendPortalInvite({ email: rc.email }).then(function(res){
        if (!res.ok) { resend.disabled = false; resend.textContent = 'Retry'; window.alert('Could not send the invite: ' + res.error); return; }
        resend.textContent = res.result === 'already_active' ? 'Already joined' : 'Sent ✓';
        if (res.result !== 'already_active') rc.invitedAt = new Date().toISOString();
        setTimeout(loadRoster, 1200);
      });
      return;
    }
    var delBtn = e.target.closest('[data-delete-client]');
    if (delBtn) {
      e.stopPropagation();
      var dc = findRosterClient(delBtn.getAttribute('data-delete-client'));
      if (dc) openDeleteClient(dc.id, dc.name);
      return;
    }
    var editBtn = e.target.closest('[data-edit-client]');
    if (editBtn) {
      e.stopPropagation();
      var eid = editBtn.getAttribute('data-edit-client');
      var ec = findRosterClient(eid);
      openEditPortal(eid, ec ? ec.name : '');
      return;
    }
    var row = e.target.closest('[data-view-client]'); if (!row) return;
    var cid = row.getAttribute('data-view-client');
    var c = findRosterClient(cid);
    enterClientPortalView(cid, c ? c.name : '');
  });

  // ─── Side sheet: notes (dynamic) + reminders (static help copy) ───────
  var REMINDER_HELP = {
    kicker:"Weekly Reminder", title:"How the nudge works",
    lede:"One reminder a week, listing only what is still open.",
    rows:[
      {label:"Send day & time",meta:"Editable",body:"Set from the reminder controls on your dashboard."},
      {label:"What it contains",meta:"Open items only",body:"Just the assignments you haven't checked off."},
      {label:"Channel",meta:"Text · email · push",body:"Pick whichever you'll actually see."}
    ]
  };

  function openSheet(key){
    if (key === 'reminders') {
      renderSheet(REMINDER_HELP.kicker, REMINDER_HELP.title, REMINDER_HELP.lede, REMINDER_HELP.rows, 'reminders');
      return;
    }
    if (key === 'notes') {
      if (!portalData) return;
      var rows = portalData.notes.map(function(n){ return { label:n.label, meta:n.meta, body:n.body }; });
      renderSheet('Session Notes', 'Recaps & decisions', 'Every call ends with a written recap.', rows, 'notes');
      return;
    }
  }

  function renderSheet(kicker, title, lede, rows, stateKey){
    state.openCard = stateKey;
    $('cpSheetKicker').textContent = kicker; $('cpSheetTitle').textContent = title; $('cpSheetLede').textContent = lede;
    var h='';
    rows.forEach(function(r,i){
      var rk = stateKey+':'+i, isOpen = !!state.openRows[rk];
      h+='<div class="cp-sheet-row'+(isOpen?' is-open':'')+'" data-row="'+rk+'"><div class="cp-sheet-row-head"><div><span class="cp-sheet-row-label">'+esc(r.label)+'</span><span class="cp-sheet-row-meta">'+esc(r.meta)+'</span></div><span class="cp-sheet-row-plus">+</span></div><p class="cp-sheet-row-body">'+esc(r.body)+'</p></div>';
    });
    $('cpSheetRows').innerHTML = h || '<p class="cp-caption">Nothing here yet.</p>';
    $('cpSheetOverlay').hidden=false;
  }

  function closeSheet(){ state.openCard=null; $('cpSheetOverlay').hidden=true; }

  document.addEventListener('click',function(e){
    var t=e.target.closest('[data-open]');
    if(t && !e.target.closest('.cp-task-check')) openSheet(t.getAttribute('data-open'));
  });

  $('cpSheetClose').addEventListener('click',closeSheet);
  $('cpSheetBackdrop').addEventListener('click',closeSheet);

  $('cpSheetRows').addEventListener('click',function(e){
    var row=e.target.closest('.cp-sheet-row'); if(!row) return;
    var rk=row.getAttribute('data-row'); state.openRows[rk]=!state.openRows[rk];
    row.classList.toggle('is-open',!!state.openRows[rk]);
  });

  document.addEventListener('keydown',function(e){
    if(e.key!=='Escape') return;
    if(!$('cpArtSheetOverlay').hidden) { closeArticle(); return; }
    if(!$('cpCorePopOverlay').hidden) { closeCorePopup(); return; }
    if(!$('cpSheetOverlay').hidden) closeSheet();
    if(!$('cpEditOverlay').hidden) closeEditPortal();
    if(!$('cpInviteOverlay').hidden) { closeModal('cpInviteOverlay'); return; }
    if(!$('cpQeOverlay').hidden) { closeQuickEdit(); return; }
    if(!$('cpHwFormOverlay').hidden) { closeModal('cpHwFormOverlay'); return; }
    if(!$('cpGoalFormOverlay').hidden) { closeGoalForm(); return; }
    if(!$('cpHwSheetOverlay').hidden) closeHwSheetByUser();
  });

  // ─── Coach: Client details (the roster's Edit button) ──────────────────
  // Program dates, the Testimonial / Case Study / Renewal statuses (saved to
  // the portal and to Notion), the rest of their CRM row read-only, and
  // Delete client.
  // Coach sees what the dates work out to; the client only sees route + week.
  function timelineHint(onboard, offboard, st){
    if (!onboard || !offboard) return 'Set both dates to start the route and week counter.';
    var p = programTimeline({ onboard_date: onboard, offboard_date: offboard }, st);
    if (!p.weekTotal || parseDay(offboard) <= parseDay(onboard)) return 'Offboarding needs to be after onboarding.';
    return routeLine(p) + ' (' + p.weekTotal + ' weeks)';
  }

  function renderEditTimeline(){
    $('cpEditTimeline').textContent = timelineHint($('cpEditOnboard').value, $('cpEditOffboard').value, editState && (findRosterClient(editState.clientId) || {}).statusRow);
  }
  ['cpEditOnboard','cpEditOffboard'].forEach(function(id){ $(id).addEventListener('input', renderEditTimeline); });

  var EDIT_CRM_SELECTS = { testimonial: 'cpEditTestimonial', case_study: 'cpEditCaseStudy', renewal: 'cpEditRenewal' };

  async function openEditPortal(clientId, name){
    editState = null;
    $('cpEditTitle').textContent = name;
    $('cpEditSave').disabled = true;
    $('cpEditHint').textContent = 'Loading…';
    $('cpEditOverlay').hidden = false;
    $('cpEditorScroll').scrollTop = 0;

    var res = await Promise.all([
      sb.from('client_dashboard').select('onboard_date, offboard_date').eq('client_id', clientId).maybeSingle(),
      sb.from('client_crm').select('*').eq('client_id', clientId).maybeSingle()
    ]);
    if (res[0].error) {
      alert('Couldn\'t load this client: ' + res[0].error.message);
      closeEditPortal();
      return;
    }
    var dash = res[0].data || {}, crm = res[1].data || null;
    editState = { clientId: clientId, crm: crm, onboard: dash.onboard_date || '', offboard: dash.offboard_date || '' };
    crmByClient[clientId] = crm || crmByClient[clientId];

    $('cpEditOnboard').value = editState.onboard;
    $('cpEditOffboard').value = editState.offboard;
    renderEditTimeline();
    syncAllLenGroups();
    Object.keys(EDIT_CRM_SELECTS).forEach(function(f){
      var sel = $(EDIT_CRM_SELECTS[f]);
      sel.innerHTML = crmOptions(f, crm ? crm[f] : '');
      sel.disabled = !crm;
    });

    var items = [];
    function add(label, html){ if (html) items.push('<div><dt>' + esc(label) + '</dt><dd>' + html + '</dd></div>'); }
    if (crm) {
      add('Email', crm.email ? '<a href="mailto:' + esc(crm.email) + '">' + esc(crm.email) + '</a>' : '');
      var rcs = findRosterClient(clientId);
      add('Client status', esc((rcs && rcs.status) || ''));
      add('Time zone', esc(crm.time_zone));
      add('Cores', esc(crm.cores));
      add('Weight → goal', esc(weightGoal(crm)));
      add('Address', esc(crm.address));
      add('Last synced', crm.synced_at ? esc(shortDate(new Date(crm.synced_at))) : '');
    }
    $('cpEditCrmInfo').innerHTML = items.join('') || '<p class="cp-caption" style="margin:0;">Nothing from Notion yet. Use Import client details on the roster to copy their CRM row.</p>';
    $('cpEditHint').textContent = crm ? 'Changes save when you hit Save.' : 'Import client details from Notion to set statuses here.';
    $('cpEditSave').disabled = false;
  }

  function closeEditPortal(){ editState = null; $('cpEditOverlay').hidden = true; }

  $('cpEditSave').addEventListener('click', async function(){
    if (!editState) return;
    var st = editState, clientId = st.clientId;
    var on = $('cpEditOnboard').value, off = $('cpEditOffboard').value;
    if (on && off && parseDay(off) <= parseDay(on)) { alert('Offboarding needs to be after onboarding.'); return; }
    setLoading($('cpEditSave'), true, 'Saving…');

    var errors = [];
    if (on !== st.onboard || off !== st.offboard) {
      var r = await sb.from('client_dashboard').upsert(Object.assign({ client_id: clientId }, timelinePatch(on, off, (findRosterClient(clientId) || {}).statusRow)), { onConflict: 'client_id' });
      if (r.error) errors.push('Program dates: ' + r.error.message);
    }
    if (st.crm) {
      var fields = Object.keys(EDIT_CRM_SELECTS).filter(function(f){ return $(EDIT_CRM_SELECTS[f]).value !== (st.crm[f] || ''); });
      for (var i = 0; i < fields.length; i++) {
        var out = await saveCrmField(clientId, fields[i], $(EDIT_CRM_SELECTS[fields[i]]).value);
        if (out.error) errors.push(CRM_FIELDS[fields[i]].label + ': ' + out.error);
      }
    }
    setLoading($('cpEditSave'), false, 'Save');
    if (errors.length) { alert('Some changes didn\'t save:\n' + errors.join('\n')); return; }
    closeEditPortal();
    await loadRoster();
    if (viewingClientId === clientId) {
      var c = findRosterClient(clientId);
      loadClientPortal(clientId, c ? c.name : '');
    }
  });

  $('cpEditCancel').addEventListener('click',closeEditPortal);
  $('cpEditClose').addEventListener('click',closeEditPortal);
  $('cpEditDelete').addEventListener('click', function(){
    var id = editState && editState.clientId;
    if (!id) return;
    openDeleteClient(id, $('cpEditTitle').textContent);
  });
  $('cpEditBack').addEventListener('click',closeEditPortal);

  // ─── Coach: quick edit popup (persists across every portal tab) ───────
  // Edits write straight to Supabase as the coach types and re-render the
  // portal behind the popup, so there's no Save step.
  var qeTab = 'cores';
  var qeTimers = {};
  var qePending = 0;

  function qeVisible(){ return !$('cpQeOverlay').hidden; }

  function renderQeFab(){
    $('cpQeFab').hidden = !(isCoachUser && state.view === 'client' && viewingClientId && portalData);
  }

  function qeSetStatus(kind, text){
    var el = $('cpQeStatus');
    el.classList.toggle('is-saving', kind === 'saving');
    el.classList.toggle('is-error', kind === 'error');
    el.textContent = text;
  }

  // Wraps a Supabase write so the header shows Saving… / Saved / error.
  function qeWrite(promise){
    qePending++;
    qeSetStatus('saving', 'Saving…');
    return Promise.resolve(promise).then(function(res){
      qePending--;
      if (res && res.error) {
        console.error('Quick edit save failed:', res.error);
        qeSetStatus('error', 'Couldn’t save: ' + res.error.message);
      } else if (!qePending) {
        qeSetStatus('ok', 'All changes saved');
      }
      return res;
    }, function(err){
      qePending--;
      console.error('Quick edit save failed:', err);
      qeSetStatus('error', 'Couldn’t save — check your connection');
    });
  }

  function qeDebounce(key, fn, ms){
    clearTimeout(qeTimers[key]);
    qeSetStatus('saving', 'Saving…');
    qeTimers[key] = setTimeout(function(){ delete qeTimers[key]; fn(); }, ms || 500);
  }

  function qeFlush(){
    Object.keys(qeTimers).forEach(function(k){ clearTimeout(qeTimers[k]); });
    qeTimers = {};
  }

  function coreOptionsHtml(selected){
    return CORE_DEFS.map(function(c){
      return '<option value="'+c.key+'"'+(c.key===selected?' selected':'')+'>'+esc(c.label)+'</option>';
    }).join('');
  }

  function renderQeCores(){
    $('cpQeCores').innerHTML = portalData.cores.map(function(c, i){
      return '<div class="cp-qe-core">'
        + '<span class="cp-qe-core-name"><span class="cp-dot" style="background:'+c.color+'"></span>'+esc(c.label)+'</span>'
        + '<input type="text" class="cp-qe-input cp-qe-core-note" value="'+esc(c.note||'')+'" placeholder="Note for '+esc(c.label)+'" data-core-idx="'+i+'" data-core-field="note" />'
        + '</div>';
    }).join('');
  }

  function renderQeTasks(){
    var tasks = portalData.tasks;
    $('cpQeTasks').innerHTML = tasks.length ? tasks.map(function(t, i){
      return '<div class="cp-qe-task'+(t.done?' is-done':'')+'" data-task-idx="'+i+'">'
        + '<button type="button" class="cp-qe-check'+(t.done?' is-done':'')+'" data-task-act="done" aria-label="Mark done">'+(t.done?'✓':'')+'</button>'
        + '<span class="cp-dot" style="background:'+coreColor(t.coreKey)+'"></span>'
        + '<input type="text" class="cp-qe-input" value="'+esc(t.label||'')+'" data-task-field="label" aria-label="Task" />'
        + '<select class="cp-qe-input" data-task-field="coreKey" aria-label="Core">'+coreOptionsHtml(t.coreKey)+'</select>'
        + '<button type="button" class="cp-qe-icon" data-task-act="up" aria-label="Move up"'+(i===0?' disabled':'')+'>↑</button>'
        + '<button type="button" class="cp-qe-icon" data-task-act="down" aria-label="Move down"'+(i===tasks.length-1?' disabled':'')+'>↓</button>'
        + '<button type="button" class="cp-qe-icon" data-task-act="del" aria-label="Delete task">✕</button>'
        + '</div>';
    }).join('') : '<p class="cp-caption" style="margin:0;">No tasks yet — add the first one below.</p>';
  }

  function fillQeOverview(){
    $('cpQeOnboard').value = portalData.onboardDate || '';
    $('cpQeOffboard').value = portalData.offboardDate || '';
    $('cpQeTimeline').textContent = timelineHint(portalData.onboardDate, portalData.offboardDate, portalData.statusRow);
    syncAllLenGroups();
    $('cpQeFlag').value = portalData.flagStatus || 'On track';
    $('cpQeSession').value = portalData.nextSessionLabel || '';
    $('cpQeAgenda').value = portalData.nextSessionAgenda || '';
  }

  function setQeTab(tab){
    qeTab = tab;
    $('cpQeTabs').querySelectorAll('[data-qe-tab]').forEach(function(b){
      b.classList.toggle('is-active', b.getAttribute('data-qe-tab') === tab);
    });
    $('cpQeOverlay').querySelectorAll('[data-qe-pane]').forEach(function(p){
      p.hidden = p.getAttribute('data-qe-pane') !== tab;
    });
  }

  function openQuickEdit(){
    if (!portalData) return;
    var c = findRosterClient(viewingClientId);
    $('cpQeTitle').textContent = 'Edit ' + ((c && c.name) || 'portal');
    qeSetStatus('ok', 'Changes save live');
    $('cpQeNewTaskCore').innerHTML = coreOptionsHtml(CORE_DEFS[0].key);
    renderQeCores(); renderQeTasks(); fillQeOverview();
    setQeTab(qeTab);
    $('cpQeOverlay').hidden = false;
    document.body.style.overflow = 'hidden';
  }

  function closeQuickEdit(){
    $('cpQeOverlay').hidden = true;
    document.body.style.overflow = '';
  }

  $('cpQeFab').addEventListener('click', openQuickEdit);
  $('cpQeOverlay').addEventListener('click', function(e){
    if (e.target.closest('[data-qe-close]')) { closeQuickEdit(); return; }
    var tab = e.target.closest('[data-qe-tab]');
    if (tab) setQeTab(tab.getAttribute('data-qe-tab'));
  });
  $('cpQeFull').addEventListener('click', function(){
    var id = viewingClientId, c = findRosterClient(id);
    closeQuickEdit();
    openEditPortal(id, c ? c.name : '');
  });

  // Cores: slider and number stay in sync; the row upserts on (client_id, core_key).
  function saveCore(idx){
    var c = portalData.cores[idx], clientId = viewingClientId;
    qeDebounce('core:'+c.key, function(){
      qeWrite(sb.from('client_cores').upsert({
        client_id: clientId, core_key: c.key, label: c.label, color: c.color,
        pct: parseInt(c.pct,10)||0, note: c.note||'', position: idx
      }, { onConflict: 'client_id,core_key' }));
    });
  }

  $('cpQeCores').addEventListener('input', function(e){
    var t = e.target.closest('[data-core-field="note"]'); if (!t || !portalData) return;
    var idx = parseInt(t.getAttribute('data-core-idx'),10);
    portalData.cores[idx].note = t.value;
    renderCoreList();
    saveCore(idx);
  });

  // Tasks: each row writes on its own — no full-table replace.
  function rerenderTasksBehind(){ renderTasks(); renderReminder(); }

  function saveTaskPositions(){
    var clientId = viewingClientId;
    return qeWrite(Promise.all(portalData.tasks.map(function(t, i){
      return t.id ? sb.from('client_tasks').update({ position: i }).eq('id', t.id).eq('client_id', clientId) : null;
    })).then(function(rs){ return rs.filter(function(r){ return r && r.error; })[0] || {}; }));
  }

  $('cpQeTasks').addEventListener('input', function(e){
    var f = e.target.closest('[data-task-field]'); if (!f || !portalData) return;
    var row = f.closest('[data-task-idx]');
    var task = portalData.tasks[parseInt(row.getAttribute('data-task-idx'),10)]; if (!task) return;
    var field = f.getAttribute('data-task-field');
    if (field === 'coreKey') {
      task.coreKey = f.value;
      task.color = coreColor(f.value);
      row.querySelector('.cp-dot').style.background = task.color;
      rerenderTasksBehind();
      qeWrite(sb.from('client_tasks').update({ core_key: task.coreKey, color: task.color }).eq('id', task.id));
      return;
    }
    task.label = f.value;
    rerenderTasksBehind();
    if (!task.label.trim()) return; // don't persist a blank label; delete is explicit
    qeDebounce('task:'+task.id, function(){
      qeWrite(sb.from('client_tasks').update({ label: task.label.trim() }).eq('id', task.id));
    });
  });

  $('cpQeTasks').addEventListener('click', function(e){
    var btn = e.target.closest('[data-task-act]'); if (!btn || !portalData) return;
    var idx = parseInt(btn.closest('[data-task-idx]').getAttribute('data-task-idx'),10);
    var tasks = portalData.tasks, task = tasks[idx]; if (!task) return;
    var act = btn.getAttribute('data-task-act');

    if (act === 'done') {
      task.done = !task.done;
      qeWrite(sb.from('client_tasks').update({ done: task.done }).eq('id', task.id));
    } else if (act === 'del') {
      tasks.splice(idx, 1);
      qeWrite(sb.from('client_tasks').delete().eq('id', task.id));
    } else {
      var to = act === 'up' ? idx - 1 : idx + 1;
      if (to < 0 || to >= tasks.length) return;
      tasks.splice(to, 0, tasks.splice(idx, 1)[0]);
      saveTaskPositions();
    }
    renderQeTasks();
    rerenderTasksBehind();
  });

  async function qeAddTask(){
    var input = $('cpQeNewTask');
    var label = input.value.trim(); if (!label || !portalData) return;
    var coreKey = $('cpQeNewTaskCore').value;
    var clientId = viewingClientId;
    input.value = '';
    var res = await qeWrite(sb.from('client_tasks').insert({
      client_id: clientId, label: label, core_key: coreKey, color: coreColor(coreKey),
      done: false, position: portalData.tasks.length
    }).select().single());
    if (!res || res.error || viewingClientId !== clientId) { if (res && res.error) input.value = label; return; }
    var r = res.data;
    portalData.tasks.push({ id:r.id, label:r.label, coreKey:r.core_key, color:r.color, done:r.done });
    renderQeTasks();
    rerenderTasksBehind();
    input.focus();
  }

  $('cpQeAddTask').addEventListener('click', qeAddTask);
  $('cpQeNewTask').addEventListener('keydown', function(e){ if (e.key === 'Enter') { e.preventDefault(); qeAddTask(); } });

  // Overview fields map 1:1 onto client_dashboard columns.
  var QE_DASH_MAP = {
    onboard_date: 'onboardDate', offboard_date: 'offboardDate', flag_status: 'flagStatus',
    next_session_label: 'nextSessionLabel', next_session_agenda: 'nextSessionAgenda'
  };

  function onQeDashInput(e){
    var f = e.target.closest('[data-dash]'); if (!f || !portalData) return;
    var col = f.getAttribute('data-dash');
    var val = f.value;
    portalData[QE_DASH_MAP[col]] = val;
    var patch = {}; patch[col] = String(val).trim();
    if (col === 'onboard_date' || col === 'offboard_date') {
      patch = timelinePatch(portalData.onboardDate, portalData.offboardDate, portalData.statusRow);
      // Until both dates are in, keep showing the route/week already stored.
      Object.assign(portalData, programTimeline(Object.assign({
        route: portalData.route, week_now: portalData.weekNow, week_total: portalData.weekTotal
      }, patch), portalData.statusRow));
      $('cpQeTimeline').textContent = timelineHint(portalData.onboardDate, portalData.offboardDate, portalData.statusRow);
      if (crmLoaded) renderCrmCard();
      col = 'dates';
    }
    if (col === 'flag_status') { portalData.flagColor = FLAG_COLORS[val] || '#77d770'; patch.flag_color = portalData.flagColor; }
    renderDashBehind();
    qeDebounce('dash:'+col, function(){ qeWrite(persistDashPatch(patch)); });
  }
  $('cpQeOverlay').querySelector('[data-qe-pane="overview"]').addEventListener('input', onQeDashInput);
  $('cpQeFlag').addEventListener('change', onQeDashInput);

  function renderDashBehind(){
    renderRouteHeader(portalData);
    $('cpWeekLine2').textContent = weekLabel(portalData);
    renderSessionCard();
  }

  // ─── Realtime: refresh the open portal when its data changes elsewhere ─
  // (e.g. the client sees the coach's edits land without reloading).
  // Requires scripts/client_portal_realtime.sql to have been run.
  var rtChannel = null, rtTimer = null;

  function unsubscribePortalRealtime(){
    clearTimeout(rtTimer);
    if (rtChannel) { sb.removeChannel(rtChannel); rtChannel = null; }
  }

  function subscribePortalRealtime(clientId){
    unsubscribePortalRealtime();
    var filter = 'client_id=eq.' + clientId;
    var onChange = function(){
      clearTimeout(rtTimer);
      rtTimer = setTimeout(function(){ refreshFromRealtime(clientId); }, 400);
    };
    rtChannel = sb.channel('portal-' + clientId);
    ['client_tasks','client_cores','client_dashboard'].forEach(function(table){
      rtChannel.on('postgres_changes', { event:'*', schema:'public', table:table, filter:filter }, onChange);
    });
    // Filtered subscriptions don't receive deletes, so watch task deletes
    // unfiltered and only react to ones for a task this portal shows.
    rtChannel.on('postgres_changes', { event:'DELETE', schema:'public', table:'client_tasks' }, function(p){
      var id = p.old && p.old.id;
      if (portalData && portalData.tasks.some(function(t){ return t.id === id; })) onChange();
    });
    // Assignments: the coach edits a library template and every client's
    // open copy updates (assignment-library/library.js → pushToClients).
    rtChannel.on('postgres_changes', { event:'*', schema:'public', table:'client_assignments', filter:filter }, function(p){
      if (viewingClientId !== clientId || !portalData || !p.new || !p.new.id) return;
      onAssignmentRealtime(mapAssignment(p.new));
    });
    rtChannel.subscribe();
  }

  function onAssignmentRealtime(m){
    var exists = portalData.assignments.some(function(x){ return x.id === m.id; });
    portalData.assignments = exists
      ? portalData.assignments.map(function(x){ return x.id === m.id ? m : x; })
      : [m].concat(portalData.assignments);
    renderHomeworkTab();
    // Don't redraw the open sheet under someone who's typing in it.
    var sheet = $('cpHwSheet'), el = document.activeElement;
    if (hwOpenId === m.id && !(sheet && el && sheet.contains(el) && el.matches('input, textarea, select'))) renderHwSheet();
  }

  async function refreshFromRealtime(clientId){
    // The coach's popup is the source of truth while it's open.
    if (viewingClientId !== clientId || !portalData || qeVisible()) return;
    var data = await fetchPortalData(clientId);
    if (viewingClientId !== clientId || !portalData || qeVisible()) return;
    if (data.failed.length) return; // keep what's on screen rather than blank it
    ['cores','tasks','onboardDate','offboardDate','route','weekNow','weekTotal','startsOn','flagStatus','flagColor','nextSessionLabel','nextSessionAgenda','reminderDay','reminderChannel','reminderOn'].forEach(function(k){
      portalData[k] = data[k];
    });
    renderCoreList();
    rerenderTasksBehind();
    renderDashBehind();
  }


})();
