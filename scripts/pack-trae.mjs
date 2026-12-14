/**
 * 生成 TRAE「我的站点」全栈部署包。
 *
 * 产物：dist-ssr/trae/（package.json、server.js、app.js、dist/index.html、dist/assets/*）
 *       以及根目录 NetLab-AI-V5.1.2-TRAE.zip（同一份内容，方便上传）。
 * 不包含 .netlab-data、node_modules、环境变量或任何真实学生数据。
 * 用法：npm run pack:trae
 */
import { deflateRawSync } from 'node:zlib';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';

const out = 'dist-ssr/trae';
await rm(out, { recursive: true, force: true });
await mkdir(join(out, 'dist/assets'), { recursive: true });

const html = await readFile('dist/index.html', 'utf8');
const assets = [...html.matchAll(/\/assets\/([\w.-]+\.(?:css|js))/g)].map((match) => match[1]);
for (const name of new Set(assets)) {
  await writeFile(join(out, 'dist/assets', name), await readFile(join('dist/assets', name)));
}
await writeFile(join(out, 'dist/index.html'), html);
await writeFile(join(out, 'app.js'), await readFile('dist-ssr/live/index.js'));
await writeFile(
  join(out, 'server.js'),
  "process.env.HOST ||= '0.0.0.0';\nawait import('./app.js');\n",
);
await writeFile(
  join(out, 'package.json'),
  JSON.stringify(
    {
      name: 'netlab-ai-teacher',
      private: true,
      type: 'module',
      version: '5.1.2',
      engines: { node: '>=18' },
      scripts: { start: 'node server.js' },
    },
    null,
    2,
  ) + '\n',
);
await writeFile(
  join(out, 'README.txt'),
  [
    'NetLab AI V5.1.2 · TRAE 全栈部署包',
    '',
    '启动：npm start（无需 npm install，依赖已打包进 app.js）',
    '端口：平台提供的 PORT 环境变量，默认 5181；监听 0.0.0.0',
    '数据：默认写入 ./.netlab-data/store.json，可用 NETLAB_DATA_DIR 指定目录',
    '注意：体验班级默认 24 小时后自动清理；重新部署不会保留数据，需要持久化时请接入外部数据库。',
    '',
  ].join('\n'),
);

// ---------- 最小 ZIP 写入器（无第三方依赖） ----------
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let value = i;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[i] = value;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (const byte of buffer) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff];
  return (crc ^ -1) >>> 0;
}

async function collect(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await collect(full)));
    else files.push(full);
  }
  return files.sort();
}

const files = await collect(out);
const chunks = [];
const central = [];
let offset = 0;
for (const file of files) {
  const name = relative(out, file).split('\\').join('/');
  const raw = await readFile(file);
  const compressed = deflateRawSync(raw, { level: 9 });
  const nameBuffer = Buffer.from(name, 'utf8');
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(0x0800, 6);
  header.writeUInt16LE(8, 8);
  header.writeUInt16LE(0, 10);
  header.writeUInt16LE(0, 12);
  header.writeUInt32LE(crc32(raw), 14);
  header.writeUInt32LE(compressed.length, 18);
  header.writeUInt32LE(raw.length, 22);
  header.writeUInt16LE(nameBuffer.length, 26);
  header.writeUInt16LE(0, 28);
  chunks.push(header, nameBuffer, compressed);
  const record = Buffer.alloc(46);
  record.writeUInt32LE(0x02014b50, 0);
  record.writeUInt16LE(20, 4);
  record.writeUInt16LE(20, 6);
  record.writeUInt16LE(0x0800, 8);
  record.writeUInt16LE(8, 10);
  record.writeUInt16LE(0, 12);
  record.writeUInt16LE(0, 14);
  record.writeUInt32LE(crc32(raw), 16);
  record.writeUInt32LE(compressed.length, 20);
  record.writeUInt32LE(raw.length, 24);
  record.writeUInt16LE(nameBuffer.length, 28);
  record.writeUInt16LE(0, 30);
  record.writeUInt16LE(0, 32);
  record.writeUInt16LE(0, 34);
  record.writeUInt16LE(0, 36);
  record.writeUInt32LE(0, 38);
  record.writeUInt32LE(offset, 42);
  central.push(record, nameBuffer);
  offset += header.length + nameBuffer.length + compressed.length;
}
const centralBuffer = Buffer.concat(central);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(0, 4);
end.writeUInt16LE(0, 6);
end.writeUInt16LE(files.length, 8);
end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(centralBuffer.length, 12);
end.writeUInt32LE(offset, 16);
end.writeUInt16LE(0, 20);
const zipPath = resolve('NetLab-AI-V5.1.2-TRAE.zip');
await writeFile(zipPath, Buffer.concat([...chunks, centralBuffer, end]));

console.log('部署包目录：' + resolve(out));
console.log('部署包压缩包：' + zipPath);
console.log('包含文件：' + files.map((file) => relative(out, file).split('\\').join('/')).join(', '));
