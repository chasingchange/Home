// Checks that every tool in shared-tools.js points at a page that exists.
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
