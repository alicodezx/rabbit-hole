// Run every test: the fast unit tests first, then the end-to-end suites that
// load the extension into a real Chromium.
//
//   node tests/run-all.mjs            everything
//   node tests/run-all.mjs --unit     unit tests only (no browser needed)
//   node tests/run-all.mjs map        only suites whose file name contains "map"

import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const unitOnly = args.includes('--unit');
const filter = args.find((a) => !a.startsWith('--'));

const unit = readdirSync(join(here, 'unit')).filter((f) => f.endsWith('.test.mjs')).map((f) => join(here, 'unit', f));
const e2e = unitOnly ? [] : readdirSync(join(here, 'e2e')).filter((f) => f.endsWith('.e2e.cjs')).map((f) => join(here, 'e2e', f));
const files = [...unit, ...e2e].filter((f) => !filter || f.includes(filter));

const summary = [];
for (const file of files) {
  const name = file.slice(here.length + 1).replace(/\\/g, '/');
  console.log(`\n=== ${name}`);
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [file], { stdio: 'inherit', timeout: 10 * 60 * 1000 });
  summary.push({ name, ok: r.status === 0, secs: ((Date.now() - t0) / 1000).toFixed(1) });
}

console.log('\n=== summary');
for (const s of summary) console.log(`${s.ok ? 'PASS' : 'FAIL'}  ${s.name}  (${s.secs}s)`);
const failed = summary.filter((s) => !s.ok).length;
console.log(failed ? `\n${failed} of ${summary.length} failed` : `\nall ${summary.length} passed`);
process.exit(failed ? 1 : 0);
