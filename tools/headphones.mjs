// Makes crates/core/src/headphones.tsv from AutoEq's recommended results.
//   git clone https://github.com/jaakkopasanen/AutoEq, then: node tools/headphones.mjs <its folder>
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const results = join(process.argv[2], 'results'), lines = [];
let without = 0;
for (const [, name, path] of readFileSync(join(results, 'README.md'), 'utf8').matchAll(/^- \[(.+?)\]\(\.\/(.+)\)\s*$/gm)) {
  const parts = decodeURIComponent(path).split('/'), bands = [];
  let text;
  try { text = readFileSync(join(results, ...parts, `${parts.at(-1)} ParametricEQ.txt`), 'utf8'); } catch { without++; continue; }
  for (const [, kind, f, gain, q] of text.matchAll(/^Filter \d+: ON (PK|LSC|HSC) Fc ([\d.]+) Hz Gain ([-\d.]+) dB Q ([\d.]+)/gm)) {
    if (+gain) bands.push(`${kind[0]}${+f},${+gain},${+q}`);
  }
  if (bands.length) lines.push([name, parts[0], bands.join(' ')].join('\t')); else without++;
}
writeFileSync(new URL('../crates/core/src/headphones.tsv', import.meta.url), lines.join('\n') + '\n');
console.log(`${lines.length} headphones, ${without} left out`);
