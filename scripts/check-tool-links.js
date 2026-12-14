// Checks that every tool in shared-tools.js points at a page that exists,
// and that every tool has a "Take a tour" tour in shared-tool-tour.js.
// Run from the repo root:  node scripts/check-tool-links.js
// Exits 1 (and lists them) if any tool's page is missing.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'shared-tools.js'), 'utf8');
const win = {};
vm.runInNewContext(src, {
  window: win,
  document: { currentScript: null, head: null, addEventListener() {}, getElementById() { return null; } },
  location: { href: 'https://example.test/' },
  URL,
});

let bad = 0;
for (const t of win.CC_TOOLS.list()) {
  let file = path.join(root, t.path);
  if (t.path.endsWith('/')) file = path.join(file, 'index.html');
  const ok = fs.existsSync(file);
  if (!ok) bad++;
  console.log(`${ok ? 'ok     ' : 'MISSING'}  ${t.id.padEnd(24)} ${t.path}`);
}
if (bad) { console.error(`\n${bad} tool page(s) missing. Fix the path in shared-tools.js.`); process.exit(1); }
console.log('\nAll tool pages exist.');

// Tool tours: one per tool, with the same path (see CLAUDE.md → "Tool tours").
const tourSrc = fs.readFileSync(path.join(root, 'shared-tool-tour.js'), 'utf8');
const tours = {};
const re = /'([a-z0-9-]+)':\s*\{\s*path:\s*'([^']+)'/g;
let m;
while ((m = re.exec(tourSrc))) tours[m[1]] = m[2];
let tourBad = 0;
console.log('');
for (const t of win.CC_TOOLS.list()) {
  const p = tours[t.id];
  const ok = p === t.path;
  if (!ok) tourBad++;
  console.log(`${ok ? 'ok     ' : p ? 'PATH?  ' : 'NO TOUR'}  ${t.id.padEnd(24)} ${p || ''}`);
}
for (const id of Object.keys(tours)) {
  if (!win.CC_TOOLS.get(id)) { tourBad++; console.log(`STALE    ${id.padEnd(24)} (not in shared-tools.js; remove its tour)`); }
}
if (tourBad) { console.error(`\n${tourBad} tool tour problem(s). Fix TOURS in shared-tool-tour.js.`); process.exit(1); }
console.log('\nEvery tool has a tour.');
