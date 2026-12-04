// "Last active" stamp for the coach roster. Load on every client-portal page,
// after shared-supabase-config.js.
//
// Whenever someone signed in opens a portal page, comes back to the tab, or
// clicks / types on it, this calls touch_last_active() (scripts/
// client_last_active.sql), which stamps profiles.last_active_at for their own
// account. At most once every 5 minutes per browser, so it's cheap.
//
// It reads the session the page's own Supabase client already saved, so it
// needs no client of its own. A missing or expired session (or the SQL not
// run yet) just means nothing is stamped.
(function(){
  var URL = window.CC_SUPABASE_URL, KEY = window.CC_SUPABASE_KEY;
  if (!URL || !KEY || !window.fetch) return;
  var REF = (URL.match(/^https:\/\/([^.]+)\./) || [])[1];
  if (!REF) return;
  var TOKEN_KEY = 'sb-' + REF + '-auth-token';
  var LAST_KEY = 'ccLastActivePing';
  var EVERY = 5 * 60 * 1000;
  var busy = false;

  function get(k){ try { return localStorage.getItem(k); } catch (e) { return null; } }
  function set(k, v){ try { localStorage.setItem(k, v); } catch (e) {} }

  function session(){
    try {
      var s = JSON.parse(get(TOKEN_KEY) || 'null');
      if (s && s.currentSession) s = s.currentSession;
      if (!s || !s.access_token) return null;
      if (s.expires_at && s.expires_at * 1000 < Date.now()) return null;
      return s;
    } catch (e) { return null; }
  }

  function ping(){
    if (busy || document.visibilityState === 'hidden') return;
    var last = +get(LAST_KEY) || 0;
    if (Date.now() - last < EVERY) return;
    var s = session();
    if (!s) return;
    busy = true;
    fetch(URL + '/rest/v1/rpc/touch_last_active', {
      method: 'POST',
      headers: { apikey: KEY, Authorization: 'Bearer ' + s.access_token, 'Content-Type': 'application/json' },
      body: '{}'
    }).then(function(r){ if (r.ok) set(LAST_KEY, String(Date.now())); })
      .catch(function(){})
      .then(function(){ busy = false; });
  }

  // The page's Supabase client may still be restoring or refreshing the
  // session on load, so try again shortly after.
  ping();
  setTimeout(ping, 4000);
  document.addEventListener('visibilitychange', ping);
  ['click', 'keydown', 'touchstart'].forEach(function(ev){
    document.addEventListener(ev, ping, { passive: true, capture: true });
  });
})();
