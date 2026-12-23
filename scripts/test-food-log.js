// Checks for food-log/food-log.js: Excel tabs and PDFs in different layouts.
// Made-up numbers. Run from the repo root:  node scripts/test-food-log.js
require('../food-log/food-log.js');
const F = globalThis.CCFoodLog;
let bad = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`}`);
}
// Lines of a page; "|" starts a new column 90pt along.
const page = (...lines) => lines.flatMap((l, i) => l.split('|').map((s, j) => ({ s: s.trim(), x: 40 + j * 150, y: 40 + i * 20, w: s.trim().length * 4.5, h: 10 })));
const pdf = (...lines) => F.parsePdf([page(...lines)], '2026-12-22');
const rows = (r) => r.error ? r.error : Object.fromEntries(Object.entries(r.days).map(([d, l]) => [d, l.map((e) => [e.m, e.f, e.k, e.p, e.c, e.t])]));

// Excel (46357 = 2026-12-01)
eq('excel: title, one date per day, totals', rows(F.parseSheets([[['My log'], ['Date', 'Meal', 'Food', 'Calories', 'Protein (g)', 'Carbs', 'Fat'],
  [46357, 'Breakfast', 'Eggs', 140, 12, 1, 10], ['', '', 'Total 0% yogurt', 90, 18, 5, 0], ['', 'Total', '', 230, 30, 6, 10], [46358.5, 'Lunch', 'Rice', 200, 4, 45, 0]]])),
  { '2026-12-01': [['Breakfast', 'Eggs', 140, 12, 1, 10], ['Breakfast', 'Total 0% yogurt', 90, 18, 5, 0]], '2026-12-02': [['Lunch', 'Rice', 200, 4, 45, 0]] });
const two = F.parseSheets([[['Date', 'Calories'], [46357, 230]], [['Date', 'Food', 'Calories'], [46357, 'Eggs', 140], [46357, 'Yogurt', 90]], [['Notes'], ['hi']]]);
eq('excel: summary tab not double counted', [two.entries, two.overlap], [2, ['2026-12-01']]);
eq('excel: no date column', F.parseSheets([[['Food', 'Calories'], ['Egg', 70]]]).error, 'columns');
eq('csv still reads', rows(F.parse('Date,Meal,Calories,Fat (g),Carbohydrates (g),Protein (g)\n2026-12-01,Lunch,"1,200",40,100,90')), { '2026-12-01': [['Lunch', '', 1200, 90, 100, 40]] });

eq('excel: Lose It! export, exercise left out', rows(F.parseSheets([[['Activity Date', 'Name', 'Icon', 'Type', 'Quantity', 'Units', 'Calories', 'Deleted', 'Fat (g)', 'Protein (g)', 'Carbohydrates (g)'],
  [46357, 'Eggs', 'Egg', 'Breakfast', 2, 'Each', 140, '0', 10, 12, 'n/a'], [46357, 'Walking', 'Walking', 'Exercise', 80, 'minutes', -300, '0', '', '', '']]])), { '2026-12-01': [['Breakfast', 'Eggs', 140, 12, null, 10]] });
eq('excel: Lose It! recap and detail tabs', rows(F.parseSheets([
  [['Lose It | December'], ['Activity date', 'Food kcal', 'Exercise kcal', 'Net kcal', 'Breakfast'], [46357, 240, 300, -60, 240], [46358, 500, 0, 500, 500], ['Week total', 740, 300, 440, '']],
  [['Itemized'], ['Activity date', 'Meal / exercise', 'Item as logged', 'Amount / duration', 'Calories'], [46357, 'Breakfast', 'Eggs', '2 Each', 140], [46357, 'Breakfast', 'Toast', '1 Slice', 100], [46357, 'Exercises', 'Walking', '1 Hour', 300]]])),
  { '2026-12-01': [['Breakfast', 'Eggs', 140, null, null, null], ['Breakfast', 'Toast', 100, null, null, null]], '2026-12-02': [['', '', 500, null, null, null]] });
eq('excel: "Dec 1–7 total" rows are not foods or errors', F.parseSheets([[['Date', 'Calories'], [46357, 240], ['Dec 1–7 total', 240]]]).skipped, 0);
eq('columns error names what it saw', F.importMessage(F.parseSheets([[['When', 'Food', 'Calories'], ['x', 'Egg', 70]]])).includes('When, Food, Calories'), true);

// PDFs
const lose = (toast) => pdf('Tuesday, December 01, 2026', 'Food kcal|Exercise kcal|Net kcal', '240|300|-60', 'Meal / item|Amount or duration|Calories', 'Breakfast|240', 'Eggs|2 Each|140', 'Toast|1 Slice|' + toast, 'Nutrient data missing for: Fiber', 'Exercises|300', 'Walking|1 Hour|300');
eq('pdf: Lose It! daily log, exercise left out', rows(lose(100)), { '2026-12-01': [['Breakfast', 'Eggs', 140, null, null, null], ['Breakfast', 'Toast', 100, null, null, null]] });
eq('pdf: meal list that does not add up is not trusted', !!lose(400).loose, true);
eq('pdf: standard table', rows(pdf('December 1, 2026', 'Foods|Calories|Carbs|Fat|Protein', 'Breakfast', 'Eggs|140|1|10|12', 'TOTAL:|140|1|10|12')), { '2026-12-01': [['Breakfast', 'Eggs', 140, 12, 1, 10]] });
eq('pdf: table, no date', [rows(pdf('Foods|Calories|Carbs|Fat|Protein', 'Eggs|140|1|10|12')), pdf('Foods|Calories|Carbs', 'Eggs|140|1').guessed], [{ '2026-12-22': [['', 'Eggs', 140, 12, 1, 10]] }, 'none']);
eq('pdf: sentences', rows(pdf('Food Diary for Tuesday, Dec 1st, 2026', 'Breakfast: 2 eggs and toast - 320 cal, 18g protein, 25g carbs, 14g fat', 'Lunch', 'Chicken 4 oz 187 cal protein 35g carbs 0g fat 4g sat fat 1g', 'Total: 507 calories')),
  { '2026-12-01': [['Breakfast', '2 eggs and toast', 320, 18, 25, 14], ['Lunch', 'Chicken 4 oz', 187, 35, 0, 4]] });
eq('pdf: one nutrient per line', rows(pdf('12/1/2026', 'Protein bar', 'Calories: 200', 'Protein: 20 g', 'Total Carbs: 22 g', 'Total Fat: 7 g', 'Saturated Fat: 3 g', 'Greek yogurt', 'Calories: 90', 'Protein: 18 g')),
  { '2026-12-01': [['', 'Protein bar', 200, 20, 22, 7], ['', 'Greek yogurt', 90, 18, null, null]] });
eq('pdf: short letters', rows(pdf('12/1/2026', 'Salmon bowl 520 kcal P 38 C 45 F 18', 'Shake 30P 5C 2F')), { '2026-12-01': [['', 'Salmon bowl', 520, 38, 45, 18], ['', 'Shake', 158, 30, 5, 2]] });
eq('pdf: daily cards, value over label', rows(pdf('Dec 1, 2026', '1,850|120 g|200 g|60 g', 'Calories|Protein|Carbs|Fat', 'Dec 2, 2026', '1,900|130 g|190 g|65 g', 'Calories|Protein|Carbs|Fat')),
  { '2026-12-01': [['', '', 1850, 120, 200, 60]], '2026-12-02': [['', '', 1900, 130, 190, 65]] });
eq('pdf: eaten / goal, goal ignored', rows(pdf('Dec 1, 2026', '1,850 / 2,000 cal', 'Protein 120 g / 150 g', 'Goal 2,000 cal')), { '2026-12-01': [['', '', 1850, 120, null, null]] });
const cols = pdf('Dec 1, 2026', 'Eggs|140|1|10|12', 'Oats|300|54|5|10', 'Chicken|187|0|4|35', 'Total|627|55|19|57');
eq('pdf: columns with no headings', [rows(cols), cols.columns], [{ '2026-12-01': [['', 'Eggs', 140, 12, 1, 10], ['', 'Oats', 300, 10, 54, 5], ['', 'Chicken', 187, 35, 0, 4]] }, true]);
eq('pdf: calories only', rows(pdf('Calorie log Dec 1, 2026', 'Oatmeal - 300', 'Turkey wrap - 450', 'Total - 750')), { '2026-12-01': [['', 'Oatmeal', 300, null, null, null], ['', 'Turkey wrap', 450, null, null, null]] });
eq('pdf: weekdays', Object.keys(pdf('Monday', 'Eggs 140 cal', 'Tuesday', 'Oats 300 cal').days), ['2026-12-21', '2026-12-22']);
eq('pdf: day numbers', Object.keys(pdf('Day 1', 'Eggs 140 cal', 'Day 2', 'Oats 300 cal').days), ['2026-12-21', '2026-12-22']);
eq('pdf: no year', Object.keys(pdf('Mon, Nov 30', 'Eggs 140 cal', 'Dec 31', 'Oats 300 cal').days).sort(), ['2025-12-31', '2026-11-30']);
eq('pdf: meal subtotal not double counted', rows(pdf('Dec 1, 2026', 'Breakfast 440 cal', 'Eggs 140 cal', 'Oats 300 cal', 'Lunch 500 cal')), { '2026-12-01': [['Breakfast', 'Eggs', 140, null, null, null], ['Breakfast', 'Oats', 300, null, null, null], ['Lunch', '', 500, null, null, null]] });
eq('pdf: total that disagrees is flagged', pdf('Dec 1, 2026', 'Eggs 140 cal', 'Oats 300 cal', 'Total 900 cal').off, ['2026-12-01']);
const none = pdf('Dec 1, 2026', 'Breakfast', '2 eggs and toast', 'Lunch', 'Chicken salad');
eq('pdf: no numbers says what it saw', [none.error, none.dates], ['nonumbers', 1]);
eq('pdf: blank', F.parsePdf([[]]).error, 'scan');
const E1 = (f, k) => ({ m: 'Lunch', f, k, p: 10, c: null, t: null, b: null });
const m1 = F.mergeDays({ days: { '2026-12-01': [E1('Rice', 200)], '2026-12-02': [E1('Eggs', 150)], '2026-12-03': [E1('Oats', 300)] } },
  { days: { '2026-12-02': [{ b: null, k: 150, f: 'Eggs', m: 'Lunch', p: 10, c: null, t: null }], '2026-12-03': [E1('Oats', 350)], '2026-12-04': [E1('Fish', 400)] } });
eq('merge: old days kept, new win, same counted', [Object.keys(m1.data.days).length, m1.added, m1.updated, m1.same, m1.data.days['2026-12-03'][0].k], [4, 1, 1, 1, 350]);
const tot = (k) => F.mergeDays({ days: { '2026-12-01': [E1('Rice', 200), E1('Beans', 100)] } }, { days: { '2026-12-01': [{ m: '', f: '', k, p: 20, c: null, t: null, b: null }] } });
eq('merge: a matching bare total keeps the foods', [tot(301).same, tot(301).data.days['2026-12-01'].length], [1, 2]);
eq('merge: a different total is new', [tot(900).updated, tot(900).data.days['2026-12-01'].length], [1, 1]);

// Top foods and overeating patterns: 4 weeks from Mon 2026-11-02, pizza on Saturdays.
const E = (m, f, k, p, c, t) => ({ m, f, k, p, c, t, b: null });
const wks = (sat, skip) => { const days = {}; for (let i = 0; i < 28; i++) { const d = new Date(Date.UTC(2026, 10, 2 + i)); if (skip && skip(d)) continue;
  days[d.toISOString().slice(0, 10)] = [E('Lunch', 'Rice bowl', 1000, 60, 130, 25), E('Dinner', 'Salmon', 1000, 80, 40, 58)].concat(d.getUTCDay() === 6 ? sat : []); } return { days }; };
const pat = (data, target, range) => F.patterns(data, F.analyze(data, range || 0), target);
const ids = (p) => p.notes.map((n) => n.id);
const pz = wks([E('Snacks', 'Pizza', 800, 20, 110, 30)]), pp = pat(pz);
eq('patterns: Saturdays, meal, food and macro found', [pp.basis, pp.high.length, pp.rest.length, ids(pp), pp.notes[0].title], ['usual', 4, 24, ['week', 'meal', 'food', 'macro', 'dense'], 'Saturdays run high']);
eq('patterns: culprit', pp.culprits, [{ name: 'Pizza', h: 4, r: 0, each: 800, more: 800 }]);
eq('patterns: target used when it splits the days', [pat(pz, 2100).basis, pat(pz, 2100).notes[0].title], ['target', '4 of 28 days went well over your target']);
eq('patterns: every day over target falls back to usual', [pat(pz, 1500).basis, pat(pz, 1500).high.length], ['usual', 4]);
eq('patterns: steady eating finds nothing', [ids(pat(wks([]))), pat(wks([])).high.length], [[], 0]);
eq('patterns: too few days', [pat(pz, 0, 5).days, ids(pat(pz, 0, 5))], [5, []]);
eq('patterns: missing weekends', ids(pat(wks([], (d) => d.getUTCDay() % 6 === 0))), ['gaps']);
const half = wks([]); half.days['2026-11-04'] = [E('Lunch', 'Apple', 90, 0, 24, 0)];
eq('patterns: half-logged day left out', [pat(half).partial, pat(half).days], [1, 27]);
const bare = wks([]); Object.keys(bare.days).forEach((d, i) => { bare.days[d] = [E('', '', i % 7 === 5 ? 3000 : 2000, null, null, null)]; });
eq('patterns: totals only', [ids(pat(bare)), pat(bare).meals, pat(bare).culprits, pat(bare).top[0].foods], [['week'], [], [], []]);
const reb = wks([]); Object.keys(reb.days).forEach((d, i) => { if (i % 5 < 2) reb.days[d] = [E('', '', i % 5 ? 2800 : 1400, null, null, null)]; });
eq('patterns: light day then big day', ids(pat(reb)).includes('rebound'), true);
const top = (key) => F.topFoods(F.analyze(pz, 0), key, 2).map((f) => [f.name, f.n, f.v, f.each.k, f.each.p, f.each.c, f.each.t]);
eq('top foods: most per time logged first', [top('c'), top('t')], [[['Rice bowl', 28, 3640, 1000, 60, 130, 25], ['Pizza', 4, 440, 800, 20, 110, 30]], [['Salmon', 28, 1624, 1000, 80, 40, 58], ['Pizza', 4, 120, 800, 20, 110, 30]]]);
eq('top foods: most logged', F.topFoods(F.analyze(pz, 0), 'n', 9).map((f) => f.n), F.analyze(pz, 0).foods.map((f) => f.n).sort((x, y) => y - x).slice(0, 9));
const part = F.topFoods(F.analyze({ days: { '2026-12-01': [E('', 'Egg', 70, 6, null, null)], '2026-12-02': [E('', 'egg', 90, null, null, null)] } }, 0), 'k', 5)[0];
eq('top foods: average skips entries with no number', [part.n, part.each.k, part.each.p, part.each.c], [2, 80, 6, null]);

// Meal times and amounts
const ta = (r) => r.error ? r.error : Object.values(r.days).flat().map((e) => [e.f, e.h || null, e.a || null]);
eq('times: Cronometer servings csv', ta(F.parse('Day,Time,Group,Food Name,Amount,Energy (kcal)\n2026-12-01,8:05 AM,Breakfast,Eggs,"2.00 large",140\n2026-12-01,,Lunch,Rice,150.50 g,200')), [['Eggs', '08:05', '2 large'], ['Rice', null, '150.5 g']]);
eq('times: excel time cells, one time over several foods', ta(F.parseSheets([[['Date', 'Time', 'Meal', 'Food', 'Quantity', 'Units', 'Calories'], [46357, 0.3125, 'Breakfast', 'Eggs', 2, 'Each', 140], ['', '', '', 'Toast', 1, 'Slice', 100], ['', '', 'Lunch', 'Rice', '', '', 200], ['', '6:30', 'Dinner', 'Fish', '', '', 300]]])),
  [['Eggs', '07:30', '2 Each'], ['Toast', '07:30', '1 Slice'], ['Rice', null, null], ['Fish', '18:30', null]]);
eq('times: inside the date', ta(F.parse('Date,Food,Calories\n2026-12-01 08:15,Eggs,140\n2026-12-01 12:40:00,Rice,200')), [['Eggs', '08:15', null], ['Rice', '12:40', null]]);
eq('times: one stamp on every row, midnight and time zones ignored', ['2026-12-01 09:00', '2026-12-01T05:00:00Z', '2026-12-01 00:00'].map((d) => ta(F.parse(`Date,Food,Calories\n${d},Eggs,140\n${d.replace('-01', '-02')},Rice,200`)).map((x) => x[1])), [[null, null], [null, null], [null, null]]);
eq('times: pdf table', ta(pdf('December 1, 2026', 'Foods|Calories|Carbs|Fat|Protein', 'Breakfast 8:30 AM', 'Eggs|140|1|10|12', 'Dinner', 'Fish|300|0|10|50')), [['Eggs', '08:30', null], ['Fish', null, null]]);
eq('times: pdf lines', ta(pdf('Dec 1, 2026', 'Breakfast (8:30 AM)', 'Eggs 140 cal', 'Lunch', '12:45 PM Rice 200 cal', '3 PM', 'Shake 180 cal')), [['Eggs', '08:30', null], ['Rice', '12:45', null], ['Shake', '15:00', null]]);
const T = (m, f, k, h) => Object.assign({ m, f, k, p: null, c: null, t: null, b: null }, h ? { h } : {});
const tm1 = F.mergeDays({ days: { '2026-12-01': [T('Lunch', 'Rice', 200)] } }, { days: { '2026-12-01': [T('Lunch', 'Rice', 200, '12:30')] } });
eq('merge: times fill in a saved day, and are not lost after', [tm1.updated, tm1.data.days['2026-12-01'][0].h, F.mergeDays(tm1.data, { days: { '2026-12-01': [T('Lunch', 'Rice', 200)] } }).data.days['2026-12-01'][0].h], [1, '12:30', '12:30']);
eq('day: meals in time order, late snack last', F.dayMeals([T('Snacks', 'Chips', 150, '00:30'), T('Dinner', 'Fish', 300, '18:30'), T('Breakfast', 'Toast', 100, '08:10'), T('Breakfast', 'Eggs', 140, '08:00')]).map((g) => [g.label, g.k, g.foods.map((e) => e.f)]), [['Breakfast', 240, ['Eggs', 'Toast']], ['Dinner', 300, ['Fish']], ['Snacks', 150, ['Chips']]]);
eq('day: usual meal order without times', F.dayMeals([T('Snacks', 'a', 1), T('Dinner', 'b', 1), T('Lunch', 'c', 1), T('Breakfast', 'd', 1)]).map((g) => g.label), ['Breakfast', 'Lunch', 'Dinner', 'Snacks']);
const td = { days: { '2026-12-01': [T('Lunch', 'a', 1, '12:00'), T('Dinner', 'b', 1, '18:00')], '2026-12-02': [T('Lunch', 'a', 1, '13:00')] } };
eq('meal times: usual and range', F.mealTimes(td, F.analyze(td, 0)), { days: 2, first: 750, last: 930, meals: [{ label: 'Lunch', usual: 750, from: 720, to: 780, n: 2 }, { label: 'Dinner', usual: 1080, from: 1080, to: 1080, n: 1 }] });
eq('meal times: none', F.mealTimes(pz, F.analyze(pz, 0)), null);
console.log(bad ? `\n${bad} failed` : '\nAll good.');
process.exit(bad ? 1 : 0);
