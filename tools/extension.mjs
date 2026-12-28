// Packs the link program as a Claude desktop extension: node tools/extension.mjs <folder with tonearm-link> <where to put it>
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const [from, to] = process.argv.slice(2);
if (!from || !to) throw Error('Usage: node tools/extension.mjs <folder with tonearm-link> <folder to write to>');
const root = path.join(import.meta.dirname, '..');
const read = file => fs.readFileSync(path.join(root, file));
const version = /^version = "(.+)"/m.exec(read('Cargo.toml'))[1];
const exe = process.platform === 'win32' ? 'tonearm-link.exe' : 'tonearm-link';
const manifest = {
  manifest_version: '0.3',
  name: 'tonearm',
  display_name: 'Tonearm',
  version,
  description: 'Search your own music library, fill the queue of the Tonearm player and make new playlists.',
  author: { name: 'Dima Belitsky' },
  license: 'MIT',
  icon: 'icon.png',
  server: { type: 'binary', entry_point: `server/${exe}`, mcp_config: { command: '${__dirname}/server/' + exe, args: [], env: {} } },
  tools: JSON.parse(read('crates/link/src/tools.json')).map(t => ({ name: t.name, description: t.title })),
  compatibility: { platforms: [process.platform] },
};
const files = [
  ['manifest.json', Buffer.from(JSON.stringify(manifest, null, 2))],
  ['icon.png', read('app/icons/icon.png')],
  ['LICENSE', read('LICENSE')],
  [`server/${exe}`, fs.readFileSync(path.join(from, exe)), 0o755],
];

// A plain zip file: each file with its header, then the list of all of them.
const parts = [], list = [];
let at = 0;
for (const [name, data, mode = 0o644] of files) {
  const packed = zlib.deflateRawSync(data, { level: 9 }), head = Buffer.alloc(26);
  head.writeUInt16LE(20, 0); // version needed
  head.writeUInt16LE(8, 4); // deflate
  head.writeUInt16LE(0x21, 8); // 1 January 1980, so that the same input gives the same file
  head.writeUInt32LE(zlib.crc32(data), 10);
  head.writeUInt32LE(packed.length, 14);
  head.writeUInt32LE(data.length, 18);
  head.writeUInt16LE(name.length, 22);
  const local = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), head, Buffer.from(name), packed]);
  const tail = Buffer.alloc(14);
  tail.writeUInt32LE((0o100000 | mode) * 0x10000, 6);
  tail.writeUInt32LE(at, 10);
  list.push(Buffer.from('PK\x01\x02\x14\x03', 'latin1'), head, tail, Buffer.from(name));
  parts.push(local);
  at += local.length;
}
const listed = Buffer.concat(list), end = Buffer.alloc(22);
end.write('PK\x05\x06', 'latin1');
end.writeUInt16LE(files.length, 8);
end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(listed.length, 12);
end.writeUInt32LE(at, 16);
const out = path.join(to, 'Tonearm for Claude.mcpb');
fs.writeFileSync(out, Buffer.concat([...parts, listed, end]));
console.log(out);
