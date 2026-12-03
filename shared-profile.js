// Client profile helpers shared by the client portal (Profile tab, onboarding),
// the Body page and the macro calculator. Exposes window.CCProfile.
//
//   tzFromAddress(address) → IANA time zone ('America/Chicago') or ''
//   tzLabel(zone)          → 'Central (America/Chicago)'
//   parseHeight(text)      → inches (number) or null: 5'10", 5 ft 10, 70 in, 178 cm
//   heightText(inches)     → 5′ 10″
//   ageFrom(birthday)      → whole years from 'YYYY-MM-DD', or null
//   num(text)              → first number in a string ('182 lbs' → 182), or null
//   load(sb, clientId)     → the get_client_profile row, or { missing: true }
//
// The time zone is worked out from the address alone (no lookup service, so
// the address never leaves the portal): the US state or ZIP code, a Canadian
// province, or the country. States split across two zones get the zone most
// of the state is in; the coach can still correct it on the Profile tab.
(function(){
  var ET = 'America/New_York', CT = 'America/Chicago', MT = 'America/Denver', PT = 'America/Los_Angeles';
  var STATES = {
    AL:['alabama',CT], AK:['alaska','America/Anchorage'], AZ:['arizona','America/Phoenix'], AR:['arkansas',CT],
    CA:['california',PT], CO:['colorado',MT], CT:['connecticut',ET], DE:['delaware',ET], DC:['district of columbia',ET],
    FL:['florida',ET], GA:['georgia',ET], HI:['hawaii','Pacific/Honolulu'], ID:['idaho','America/Boise'],
    IL:['illinois',CT], IN:['indiana','America/Indiana/Indianapolis'], IA:['iowa',CT], KS:['kansas',CT],
    KY:['kentucky',ET], LA:['louisiana',CT], ME:['maine',ET], MD:['maryland',ET], MA:['massachusetts',ET],
    MI:['michigan','America/Detroit'], MN:['minnesota',CT], MS:['mississippi',CT], MO:['missouri',CT],
    MT:['montana',MT], NE:['nebraska',CT], NV:['nevada',PT], NH:['new hampshire',ET], NJ:['new jersey',ET],
    NM:['new mexico',MT], NY:['new york',ET], NC:['north carolina',ET], ND:['north dakota',CT], OH:['ohio',ET],
    OK:['oklahoma',CT], OR:['oregon',PT], PA:['pennsylvania',ET], RI:['rhode island',ET], SC:['south carolina',ET],
    SD:['south dakota',CT], TN:['tennessee',CT], TX:['texas',CT], UT:['utah',MT], VT:['vermont',ET],
    VA:['virginia',ET], WA:['washington',PT], WV:['west virginia',ET], WI:['wisconsin',CT], WY:['wyoming',MT],
    PR:['puerto rico','America/Puerto_Rico'], GU:['guam','Pacific/Guam'], VI:['virgin islands','America/St_Thomas']
  };
  var PROVINCES = {
    AB:['alberta','America/Edmonton'], BC:['british columbia','America/Vancouver'], MB:['manitoba','America/Winnipeg'],
    NB:['new brunswick','America/Moncton'], NL:['newfoundland','America/St_Johns'], NS:['nova scotia','America/Halifax'],
    ON:['ontario','America/Toronto'], PE:['prince edward island','America/Halifax'], QC:['quebec','America/Toronto'],
    SK:['saskatchewan','America/Regina'], YT:['yukon','America/Whitehorse'], NT:['northwest territories','America/Yellowknife'],
    NU:['nunavut','America/Iqaluit']
  };
  // Cities that sit in a different zone from the rest of their state.
  var CITY_EXCEPTIONS = [
    [/\bel paso\b/i, MT], [/\b(pensacola|panama city|destin|fort walton)\b/i, CT],
    [/\b(knoxville|chattanooga|johnson city|kingsport)\b/i, ET], [/\b(louisville|lexington)\b/i, ET],
    [/\b(bowling green|paducah|owensboro)\b/i, CT], [/\b(gary|evansville|hammond)\b/i, CT]
  ];
  // First three digits of a US ZIP code → state.
  var ZIPS = [
    [5,5,'NY'],[6,9,'PR'],[10,27,'MA'],[28,29,'RI'],[30,38,'NH'],[39,49,'ME'],[50,59,'VT'],[60,69,'CT'],
    [70,89,'NJ'],[100,149,'NY'],[150,196,'PA'],[197,199,'DE'],[200,205,'DC'],[206,219,'MD'],[220,246,'VA'],
    [247,268,'WV'],[270,289,'NC'],[290,299,'SC'],[300,319,'GA'],[320,349,'FL'],[350,369,'AL'],[370,385,'TN'],
    [386,397,'MS'],[398,399,'GA'],[400,427,'KY'],[430,459,'OH'],[460,479,'IN'],[480,499,'MI'],[500,528,'IA'],
    [530,549,'WI'],[550,567,'MN'],[569,569,'DC'],[570,577,'SD'],[580,588,'ND'],[590,599,'MT'],[600,629,'IL'],
    [630,658,'MO'],[660,679,'KS'],[680,693,'NE'],[700,714,'LA'],[716,729,'AR'],[730,749,'OK'],[750,799,'TX'],
    [800,816,'CO'],[820,831,'WY'],[832,838,'ID'],[840,847,'UT'],[850,865,'AZ'],[870,884,'NM'],[889,898,'NV'],
    [900,961,'CA'],[967,968,'HI'],[970,979,'OR'],[980,994,'WA'],[995,999,'AK']
  ];
  var COUNTRIES = [
    [/\b(united kingdom|england|scotland|wales|great britain|\buk\b)/i, 'Europe/London'], [/\bireland\b/i, 'Europe/Dublin'],
    [/\bfrance\b/i, 'Europe/Paris'], [/\b(germany|deutschland)\b/i, 'Europe/Berlin'], [/\b(spain|españa)\b/i, 'Europe/Madrid'],
    [/\b(italy|italia)\b/i, 'Europe/Rome'], [/\b(netherlands|holland)\b/i, 'Europe/Amsterdam'], [/\bportugal\b/i, 'Europe/Lisbon'],
    [/\bswitzerland\b/i, 'Europe/Zurich'], [/\bsweden\b/i, 'Europe/Stockholm'], [/\bmexico\b/i, 'America/Mexico_City'],
    [/\bjapan\b/i, 'Asia/Tokyo'], [/\bsingapore\b/i, 'Asia/Singapore'], [/\b(philippines)\b/i, 'Asia/Manila'],
    [/\bindia\b/i, 'Asia/Kolkata'], [/\bnew zealand\b/i, 'Pacific/Auckland'], [/\bbrazil\b/i, 'America/Sao_Paulo'],
    [/\b(united arab emirates|dubai|\buae\b)/i, 'Asia/Dubai'], [/\bsouth africa\b/i, 'Africa/Johannesburg']
  ];
  var AU = [[/\b(nsw|new south wales|sydney)\b/i,'Australia/Sydney'],[/\b(vic|victoria|melbourne)\b/i,'Australia/Melbourne'],
    [/\b(qld|queensland|brisbane)\b/i,'Australia/Brisbane'],[/\b(wa|western australia|perth)\b/i,'Australia/Perth'],
    [/\b(sa|south australia|adelaide)\b/i,'Australia/Adelaide']];

  function stateZone(code, addr){
    var s = STATES[code]; if (!s) return '';
    for (var i = 0; i < CITY_EXCEPTIONS.length; i++) if (CITY_EXCEPTIONS[i][0].test(addr)) return CITY_EXCEPTIONS[i][1];
    return s[1];
  }

  function tzFromAddress(address){
    var a = String(address || '').replace(/\s+/g, ' ').trim();
    if (!a) return '';
    if (/\baustralia\b/i.test(a)) {
      for (var k = 0; k < AU.length; k++) if (AU[k][0].test(a)) return AU[k][1];
      return 'Australia/Sydney';
    }
    var isCanada = /\bcanada\b/i.test(a) || /\b[A-Z]\d[A-Z] ?\d[A-Z]\d\b/i.test(a);
    // "City, ST 12345", "City ST", or the state's name.
    var m = a.match(/(?:,|\s)\s*([A-Za-z]{2})\.?(?:\s+\d{5}(?:-\d{4})?|\s+[A-Z]\d[A-Z] ?\d[A-Z]\d)?\s*(?:,?\s*(?:usa|us|united states|canada)\.?)?\s*$/i);
    if (m) {
      var code = m[1].toUpperCase();
      if (isCanada && PROVINCES[code]) return PROVINCES[code][1];
      if (STATES[code]) return stateZone(code, a);
      if (PROVINCES[code]) return PROVINCES[code][1];
    }
    var lower = a.toLowerCase(), name;
    if (isCanada) for (name in PROVINCES) if (lower.indexOf(PROVINCES[name][0]) !== -1) return PROVINCES[name][1];
    // Longest names first so "west virginia" beats "virginia", "arkansas" beats "kansas".
    var byLen = Object.keys(STATES).sort(function(x, y){ return STATES[y][0].length - STATES[x][0].length; });
    for (var i = 0; i < byLen.length; i++) {
      if (new RegExp('\\b' + STATES[byLen[i]][0] + '\\b').test(lower)) {
        if (byLen[i] === 'NY' && /new york,?\s*new york|new york city|\bnyc\b/.test(lower)) return ET;
        return stateZone(byLen[i], a);
      }
    }
    var zip = a.match(/\b(\d{5})(?:-\d{4})?\b(?!.*\b\d{5}\b)/);
    if (zip && !isCanada) {
      var p = parseInt(zip[1].slice(0, 3), 10);
      for (var z = 0; z < ZIPS.length; z++) if (p >= ZIPS[z][0] && p <= ZIPS[z][1]) return stateZone(ZIPS[z][2], a);
    }
    for (var c = 0; c < COUNTRIES.length; c++) if (COUNTRIES[c][0].test(a)) return COUNTRIES[c][1];
    if (isCanada) return 'America/Toronto';
    return '';
  }

  var ZONE_NAMES = {
    'America/New_York':'Eastern', 'America/Detroit':'Eastern', 'America/Indiana/Indianapolis':'Eastern', 'America/Toronto':'Eastern',
    'America/Chicago':'Central', 'America/Winnipeg':'Central', 'America/Regina':'Central (no DST)',
    'America/Denver':'Mountain', 'America/Boise':'Mountain', 'America/Edmonton':'Mountain', 'America/Phoenix':'Mountain (no DST)',
    'America/Los_Angeles':'Pacific', 'America/Vancouver':'Pacific', 'America/Anchorage':'Alaska', 'Pacific/Honolulu':'Hawaii',
    'America/Halifax':'Atlantic', 'America/Moncton':'Atlantic', 'America/Puerto_Rico':'Atlantic', 'America/St_Johns':'Newfoundland'
  };
  function tzLabel(zone){
    if (!zone) return '';
    var n = ZONE_NAMES[zone];
    return n ? n + ' (' + zone + ')' : zone;
  }

  function num(v){
    var m = String(v == null ? '' : v).replace(/,/g, '').match(/\d+(\.\d+)?/);
    return m ? +m[0] : null;
  }

  function parseHeight(v){
    if (v == null) return null;
    if (typeof v === 'number') return v > 0 ? v : null;
    var s = String(v).toLowerCase().replace(/[’′‘`]/g, "'").replace(/[”″“]/g, '"').trim();
    if (!s) return null;
    var cm = s.match(/(\d+(?:\.\d+)?)\s*cm/);
    if (cm) return Math.round(+cm[1] / 2.54 * 10) / 10;
    var mt = s.match(/^(\d(?:\.\d+)?)\s*m$/);
    if (mt) return Math.round(+mt[1] * 100 / 2.54 * 10) / 10;
    var ftIn = s.match(/(\d+(?:\.\d+)?)\s*(?:'|ft|feet|foot)\s*(?:(\d+(?:\.\d+)?)\s*(?:"|''|in|inch|inches)?)?/);
    if (ftIn) return +ftIn[1] * 12 + (ftIn[2] ? +ftIn[2] : 0);
    var inOnly = s.match(/(\d+(?:\.\d+)?)\s*(?:"|in|inch|inches)/);
    if (inOnly) return +inOnly[1];
    var two = s.match(/^(\d)\s+(\d{1,2})$/);          // "5 10"
    if (two) return +two[1] * 12 + +two[2];
    var n = num(s);
    if (n == null) return null;
    if (n >= 3 && n < 8) return n * 12;               // "5.5" feet? treat as feet
    if (n >= 48 && n <= 96) return n;                 // inches
    if (n >= 120 && n <= 230) return Math.round(n / 2.54 * 10) / 10; // cm
    return null;
  }

  function heightText(inches){
    if (!inches) return '';
    var ft = Math.floor(inches / 12), inch = Math.round(inches - ft * 12);
    if (inch === 12) { ft++; inch = 0; }
    return ft + '′ ' + inch + '″';
  }

  function ageFrom(birthday){
    var m = String(birthday || '').match(/^(\d{4})-(\d{2})-(\d{2})/); if (!m) return null;
    var now = new Date(), age = now.getFullYear() - +m[1];
    if (now.getMonth() + 1 < +m[2] || (now.getMonth() + 1 === +m[2] && now.getDate() < +m[3])) age--;
    return age >= 0 && age < 130 ? age : null;
  }

  async function load(sb, clientId){
    var r = await sb.rpc('get_client_profile', { target: clientId || null });
    if (r.error) return { missing: /get_client_profile|function|schema cache/i.test(r.error.message || ''), error: r.error.message };
    return r.data || {};
  }

  window.CCProfile = { tzFromAddress: tzFromAddress, tzLabel: tzLabel, parseHeight: parseHeight, heightText: heightText, ageFrom: ageFrom, num: num, load: load };
})();
