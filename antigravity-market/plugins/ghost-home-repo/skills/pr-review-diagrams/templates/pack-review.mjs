import { readFile, open, rename, rm } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, resolve } from 'node:path';
import { createGzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { cliSignal } from './managed-process.mjs';
const signal = cliSignal();

const [templateFile, diagramDirectory, outputFile] = process.argv.slice(2);
if (!templateFile || !diagramDirectory || !outputFile) {
  throw new Error('用法：node pack-review.mjs <总览模板.html> <原生图目录> <审查图.html>');
}

const template = await readFile(templateFile, 'utf8');
const marker = '<!-- ARCHIFY_PAYLOAD -->';
if (template.split(marker).length !== 2) {
  throw new Error('总览模板需要包含一个图表数据占位符。');
}

const names = new Set(Array.from(template.matchAll(/data-archify="([^"]+)"/g), (match) => match[1]));
if (names.size === 0) throw new Error('总览模板需要至少一张 Archify 图。');

if (resolve(templateFile) === resolve(outputFile)) throw new Error('输出路径应与总览模板不同。');
const [prefix, suffix] = template.split(marker);
const temp = `${outputFile}.${randomUUID()}.tmp`;
const out = await open(temp, 'wx', 0o600);
try {
  try {
    await out.writeFile(prefix + '<script type="application/json" id="archify-payload">{');
    let separator = '';
    for (const name of names) {
      const path = resolve(diagramDirectory, name);
      if (name !== basename(name) || !name.endsWith('.html') || path === resolve(outputFile))
        throw new Error(`图表路径无效: ${name}`);
      await out.writeFile(separator + JSON.stringify(name).replaceAll('<', '\\u003c') + ':"');
      await pipeline(
        createReadStream(path),
        createGzip(),
        async (stream) => {
          stream.setEncoding('base64');
          for await (const chunk of stream) await out.writeFile(chunk);
        },
        { signal },
      );
      await out.writeFile('"');
      separator = ',';
    }
    await out.writeFile('}</script>' + suffix);
  } finally {
    await out.close();
  }
  signal.throwIfAborted();
  await rename(temp, outputFile);
} finally {
  await rm(temp, { force: true });
}
