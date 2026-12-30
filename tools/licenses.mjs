// Writes the licenses of everything that ships with Tonearm next to the built app:
//   node tools/licenses.mjs dist/Tonearm
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const to = process.argv[2] && path.resolve(process.argv[2], 'licenses');
if (!to) throw Error('Say where the app is, such as dist/Tonearm');
const target = process.argv[3] ?? /^host: (.*)$/m.exec(execFileSync('rustc', ['-vV'], { encoding: 'utf8' }))[1];

const meta = JSON.parse(execFileSync('cargo', ['metadata', '--format-version', '1', '--locked', '--filter-platform', target], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 }));
const nodes = new Map(meta.resolve.nodes.map(n => [n.id, n])), packages = new Map(meta.packages.map(p => [p.id, p]));

// Everything that ends up inside the program: no build tools, tests or macros.
const used = new Set(), todo = [...meta.workspace_members];
while (todo.length) {
  const id = todo.pop();
  if (used.has(id)) continue;
  used.add(id);
  for (const d of nodes.get(id).deps) {
    if (d.dep_kinds.some(k => k.kind === null) && !packages.get(d.pkg).targets.some(t => t.kind.includes('proc-macro'))) todo.push(d.pkg);
  }
}

const texts = new Map(), missing = [], list = [];
for (const id of used) {
  if (meta.workspace_members.includes(id)) continue;
  const p = packages.get(id), dir = path.dirname(p.manifest_path);
  const name = `${p.name} ${p.version}`;
  list.push({ name, license: p.license ?? 'see below', url: p.repository ?? `https://crates.io/crates/${p.name}` });
  let files = fs.readdirSync(dir).filter(f => /^(un)?licen[sc]e|^copying|^notice|^copyright/i.test(f) && fs.statSync(path.join(dir, f)).isFile());
  // Where there is a choice, MIT is the one taken. Notices always stay.
  const mit = files.filter(f => /mit/i.test(f));
  if (mit.length && /\bOR\b|\//.test(p.license) && !/\bAND\b/.test(p.license)) files = files.filter(f => mit.includes(f) || /^(notice|copyright)/i.test(f));
  if (!files.length) missing.push({ name, license: p.license, authors: p.authors });
  for (const f of files) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8').replaceAll('\r\n', '\n').trim();
    const key = text.replace(/\s+/g, ' ');
    if (!texts.has(key)) texts.set(key, { text, names: new Set() });
    texts.get(key).names.add(name);
  }
}
const byName = (a, b) => a.name.localeCompare(b.name);
const line = '='.repeat(78);
const out = [
  `Tonearm contains these ${list.length} open source libraries. Their source code is at the\naddresses given here and, unmodified, on https://crates.io.`,
  list.sort(byName).map(l => `${l.name}\n    ${l.license}\n    ${l.url}`).join('\n'),
  ...(missing.length ? [`${line}\nThese came without a license text of their own. The license named above applies;
its wording is among the texts below.\n${line}\n\n${missing.sort(byName).map(m => `${m.name} (${m.license})${m.authors.length ? `, by ${m.authors.join(', ')}` : ''}`).join('\n')}`] : []),
  ...[...texts.values()].map(t => `${line}\n${[...t.names].sort().join('\n')}\n${line}\n\n${t.text}`),
].join('\n\n') + '\n';

fs.mkdirSync(to, { recursive: true });
fs.writeFileSync(path.join(to, 'rust-libraries.txt'), out);
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(to, 'Tonearm.txt'));
fs.copyFileSync(path.join(root, 'ui/fonts/LICENSE'), path.join(to, 'Instrument-Sans-font.txt'));
for (const f of ['AutoEq.txt', 'Beat-This.txt']) fs.copyFileSync(path.join(root, 'licenses', f), path.join(to, f));
const engine = path.join(root, 'vendor/mpv', target.includes('windows') ? 'windows-x64' : target.includes('apple') ? 'macos-arm64' : 'linux-x64', 'licenses');
for (const f of fs.readdirSync(engine)) fs.copyFileSync(path.join(engine, f), path.join(to, f));
console.log(`${list.length} libraries, ${texts.size} license texts, ${missing.length} without a text of their own`);
for (const m of missing) console.log(`  ${m.name}: ${m.license}`);
