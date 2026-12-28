// Tests the page in the running app, on Windows, where the web view can be steered from outside.
//   node tests/run.mjs "<name of an unused output>" [queue sound ...]
// Without names it runs all of them. The music is silence, or at volume 0 for the visualizers,
// but Pure mode takes the output for itself: name one that nobody is listening to.
// The windows stay behind all others, so they do not disturb whoever works or watches something meanwhile.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { run } from 'node:test';
import { spec } from 'node:test/reporters';

const here = import.meta.dirname, root = path.join(here, '..'), [output, ...only] = process.argv.slice(2);
const names = fs.readdirSync(here).filter(f => f.endsWith('.test.mjs')).map(f => f.slice(0, -9));
const unknown = only.filter(n => !names.includes(n));
if (process.platform !== 'win32' || !output || unknown.length) {
  console.error(process.platform !== 'win32' ? 'These tests need Windows.' : unknown.length ? `No such test: ${unknown.join(', ')}` : 'Which output may be used? Name one that nobody is listening to.');
  console.error(`Usage: node tests/run.mjs "<part of its name>" [${names.join(' ')}]`);
  process.exit(2);
}

// The page is part of the program, but cargo does not notice when only the page has changed.
const now = new Date(); fs.utimesSync(path.join(root, 'app/src/main.rs'), now, now);
const built = spawnSync('cargo', ['build', '-p', 'tonearm', '-p', 'tonearm-link'], { cwd: root, stdio: 'inherit' });
if (built.status !== 0) { console.error(built.error ? 'cargo was not found.' : 'The app could not be built.'); process.exit(1); }

process.env.TONEARM_TEST_OUTPUT = output;
run({ files: (only.length ? only : names).map(n => path.join(here, n + '.test.mjs')), concurrency: false })
  .on('test:fail', () => { process.exitCode = 1; })
  .compose(spec).pipe(process.stdout);
