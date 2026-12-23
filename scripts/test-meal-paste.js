// Checks for client-portal/body/meal-paste.js. Run from the repo root:  node scripts/test-meal-paste.js
require('../food-log/food-log.js');
require('../client-portal/body/meal-paste.js');
const { parse } = globalThis.CCMealPaste;
let bad = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`}`);
}
// meal → options → foods as [name, kcal, p, c, f]
const meals = (p) => p.meals.map((m) => [m.name, ...m.options.map((o) => o.items.map((i) => [i.name, i.kcal, i.p, i.c, i.f]))]);
const one = (t) => { const r = parse(t); return r.plans.length === 1 ? meals(r.plans[0]) : r.plans.length + ' plans'; };
const N = [null, null, null, null];

const full = parse(`Tyler's Cut Plan
Calories: 1,800
Protein: 160g | Carbs: 170g | Fat: 50g

**Breakfast** (8:00 AM)
- Protein Shake – 160 kcal, 30P / 5C / 3F
- 1 banana (105 cal, 1g protein, 27g carbs, 0g fat)
OR
- Greek yogurt bowl: 380 kcal / 24g P / 42g C / 10g F

Lunch:
• 6 oz chicken breast, 280 calories, 52g protein
• 1/2 cup rice ~100 cal
Total: 380 calories

Dinner - Salmon & potatoes 550 cal 40g protein 45g carbs 20g fat
Daily total: 1,195 calories

Notes:
Drink water.
Swap rice for potatoes any time.`);
eq('full plan: meals, OR, bullets, times', meals(full.plans[0]), [
  ['Breakfast', [['Protein Shake', 160, 30, 5, 3], ['1 banana', 105, 1, 27, 0]], [['Greek yogurt bowl', 380, 24, 42, 10]]],
  ['Lunch', [['6 oz chicken breast', 280, 52, null, null], ['1/2 cup rice', 100, null, null, null]]],
  ['Dinner', [['Salmon & potatoes', 550, 40, 45, 20]]]]);
eq('full plan: title, goal, targets, notes', [full.plans[0].title, full.plans[0].goal, full.plans[0].targets, full.plans[0].notes], ["Tyler's Cut Plan", 'cut', { kcal: 1800, p: 160, c: 170, f: 50 }, 'Drink water.\nSwap rice for potatoes any time.']);
eq('foods with no numbers', one('Breakfast: 2 eggs, toast, coffee with milk\nSnack\nApple'), [['Breakfast', [['2 eggs', ...N], ['Toast', ...N], ['Coffee with milk', ...N]]], ['Snack', [['Apple', ...N]]]]);
eq('numbers for the whole meal', one('Lunch (500 cal, 40g protein)\nChicken\nRice\nDinner 600 calories\nMeal 3: 200 cal'), [['Lunch', [['Chicken + Rice', 500, 40, null, null]]], ['Dinner', [['Dinner', 600, null, null, null]]], ['Meal 3', [['Meal 3', 200, null, null, null]]]]);
eq('numbers under the food', one('Meal 1\nTaco bowl\n580 kcal · 41P · 83C · 10F\nMeal 2\nOats\nCalories: 300'), [['Meal 1', [['Taco bowl', 580, 41, 83, 10]]], ['Meal 2', [['Oats', 300, null, null, null]]]]);
eq('nutrient words in food names', one('Snacks\n1 scoop protein powder 120 cal\nLow fat milk 1 cup 100 cal\nFat free yogurt\n50g protein powder'), [['Snacks', [['1 scoop protein powder', 120, null, null, null], ['Low fat milk 1 cup', 100, null, null, null], ['Fat free yogurt', ...N], ['50g protein powder', ...N]]]]);
eq('meal words in food names', one('Breakfast\nBreakfast burrito 450 cal\nLunch\nLunch meat 90 cal'), [['Breakfast', [['Breakfast burrito', 450, null, null, null]]], ['Lunch', [['Lunch meat', 90, null, null, null]]]]);
eq('ranges and options', one('Breakfast option 1: Oats 400-450 cal\nBreakfast option 2: Eggs 300 cal\nPre workout: banana OR rice cakes'), [['Breakfast', [['Oats', 425, null, null, null]], [['Eggs', 300, null, null, null]]], ['Pre-workout', [['Banana', ...N]], [['Rice cakes', ...N]]]]);
eq('no meal names', one('Chicken 200 cal\nRice 150 cal'), [['Meal', [['Chicken', 200, null, null, null], ['Rice', 150, null, null, null]]]]);
eq('spreadsheet rows', one('Meal\tFood\tAmount\tCalories\tProtein (g)\tCarbs\tFat\nBreakfast\tEggs\t2 large\t140\t12\t1\t10\n\tToast\t1\t100\t4\t18\t1\nLunch\tRice\t\t1,200\t4\t45\t0\nTotal\t\t\t1440'),
  [['Breakfast', [['Eggs (2 large)', 140, 12, 1, 10], ['1 × Toast', 100, 4, 18, 1]]], ['Lunch', [['Rice', 1200, 4, 45, 0]]]]);
eq('markdown table under a meal', one('## Dinner\n| Food | kcal | P |\n|---|---|---|\n| Fish | 300 | 50 |\n| **Total** | 300 | 50 |'), [['Dinner', [['Fish', 300, 50, null, null]]]]);
const week = parse('Meal prep plan\nMonday\nLunch: Chili 400 cal\nTuesday - Friday:\nLunch: Tacos 500 cal\nRest day\nLunch: Soup 300 cal');
eq('days become plans', week.plans.map((p) => [p.title, p.meals.length]), [['Meal prep plan · Monday', 1], ['Meal prep plan · Tuesday - Friday', 1], ['Meal prep plan · Rest day', 1]]);
eq('counts', [week.foods, week.blank, parse('Lunch\nApple').blank], [3, 0, 1]);
eq('nothing to read', [parse('').plans.length, parse('   \n').plans.length, parse('Lunch').plans.length], [0, 0, 0]);
console.log(bad ? `\n${bad} failed` : '\nAll good.');
process.exit(bad ? 1 : 0);
