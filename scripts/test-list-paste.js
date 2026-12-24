// Checks for client-portal/list-paste.js. Run from the repo root:  node scripts/test-list-paste.js
globalThis.window = globalThis;
require('../shared-sheet-import.js');
require('../client-portal/list-paste.js');
const { parse } = globalThis.CCListPaste;
let bad = 0;
function eq(name, got, want) {
  got = got.records.map((r) => Object.values(Object.fromEntries(Object.entries(r).filter(([, v]) => v))).join('|'));
  const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`}`);
}
const f = (key, label, type, options, aliases) => ({ key, label, type, options, aliases });
const grocery = { title: 'name', group: 'category', anyGroup: true, items: true, done: 'have', fields: [
  f('name', 'Item', 'text', null, ['Food']), f('link', 'Link', 'url'), f('have', 'Have', 'check'),
  f('category', 'Category', 'select', ['Meal Prep', 'Snack', 'Liquid', 'Condiment/Topping']), f('cadence', 'Cadence', 'select', ['Weekly', 'Monthly'])] };
eq('plain lines', parse('Eggs\nMilk\n\nGreek yogurt, plain', grocery), ['Eggs', 'Milk', 'Greek yogurt, plain']);
eq('one line with commas', parse('eggs, milk, and bread', grocery), ['eggs', 'milk', 'bread']);
eq('two on one line', parse('eggs, milk', grocery), ['eggs', 'milk']);
eq('headings', parse('Meal Prep\n- Chicken breast - weekly\n- Rice (monthly)\n\nSnacks: bananas, almonds\n## Produce\n1. Kale\nFrozen:\nPeas', grocery),
  ['Chicken breast|Meal Prep|Weekly', 'Rice|Meal Prep|Monthly', 'bananas|Snack', 'almonds|Snack', 'Kale|Produce', 'Peas|Frozen']);
eq('check boxes', parse('[x] Eggs\n- [ ] Milk\n☑ Rice', grocery), ['Eggs|yes', 'Milk', 'Rice|yes']);
eq('links', parse('Creatine https://ex.com/c\n[Oats](https://ex.com/o)\nhttps://ex.com/kale-chips', grocery), ['Creatine|https://ex.com/c', 'Oats|https://ex.com/o', 'https://ex.com/kale-chips']);
eq('table from a sheet', parse('Item\tCategory\tHave\nEggs\tMeal Prep\tyes\nMilk\tLiquid\tno', grocery), ['Eggs|yes|Meal Prep', 'Milk|no|Liquid']);
eq('table, no header', parse('Eggs\tMeal Prep\tWeekly', grocery), ['Eggs|Meal Prep|Weekly']);
eq('CSV text', parse('Item,Category\nEggs,Snack', grocery), ['Eggs|Snack']);
eq('markdown table', parse('| Item | Category |\n|---|---|\n| Eggs | Snack |', grocery), ['Eggs|Snack']);
eq('empty', parse(' \n ', grocery), []);

const circle = { title: 'name', group: 'types', values: true, rest: 'tags', fields: [f('name', 'Name', 'text'), f('types', 'Relationship', 'tags', ['Friend', 'Family', 'Mentor']), f('tags', 'Attributes & activities', 'tags'), f('place', 'Where', 'text'), f('last_hang', 'Last hang', 'date')] };
eq('people', parse('Jordan, Friend, Mentor, lifting\nSam - Family\nWhere: Austin\nLast hang: 1/5/26', circle), ['Jordan|Friend, Mentor|lifting', 'Sam|Family|Austin|1/5/26']);
eq('people under headings', parse('Friends:\nJo\nAlex\nFamily\nMom', circle), ['Jo|Friend', 'Alex|Friend', 'Mom|Family']);

const chart = { title: 'name', numbers: ['c1', 'c2', 'c3'], fields: [f('name', 'Name', 'text'), f('c1', 'Faith', 'number'), f('c2', 'Humor', 'number'), f('c3', 'Drive', 'number')] };
eq('scores', parse('Jordan 8 7 9\nSam: 6, 9, 7\nLee 8/10 7/10\nKit\nHumor: 4', chart), ['Jordan|8|7|9', 'Sam|6|9|7', 'Lee|8|7', 'Kit|4']);

const homes = { title: 'name', values: true, rest: 'notes', fields: [f('name', 'Neighborhood', 'text'), f('status', 'Status', 'select', ['Considering', 'Toured']), f('city', 'City', 'text'), f('cost', 'Monthly cost ($)', 'money', null, ['Monthly cost']), f('link', 'Listing link', 'url'), f('notes', 'Notes', 'long')] };
eq('homes', parse('East Side:\nCity: Austin\nMonthly cost: 1850\n\nDowntown, $2,100, Toured, near work', homes), ['East Side|Austin|1850', 'Downtown|Toured|$2,100|near work']);

const fears = { title: 'name', rest: 'worst', fields: [f('name', 'Fear', 'text'), f('worst', 'Worst that could happen', 'long'), f('step', 'Next step to face it', 'long'), f('status', 'Status', 'select', ['Not yet', 'Faced it'])] };
eq('fears', parse('Speaking up, at work - I freeze\nNext step to face it: Ask one question\n\nAsking for a raise', fears), ['Speaking up, at work|I freeze|Ask one question', 'Asking for a raise']);
process.exit(bad ? 1 : 0);
