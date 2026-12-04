import { readFile, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { gzipSync } from "node:zlib";

const [templateFile, diagramDirectory, outputFile] = process.argv.slice(2);
if (!templateFile || !diagramDirectory || !outputFile) {
  throw new Error("用法：node pack-review.mjs <总览模板.html> <原生图目录> <审查图.html>");
}

const template = await readFile(templateFile, "utf8");
const marker = "<!-- ARCHIFY_PAYLOAD -->";
if (template.split(marker).length !== 2) {
  throw new Error("总览模板需要包含一个图表数据占位符。");
}

const names = new Set(Array.from(template.matchAll(/data-archify="([^"]+)"/g), match => match[1]));
if (names.size === 0) throw new Error("总览模板需要至少一张 Archify 图。");

const diagrams = {};
for (const name of names) {
  if (name !== basename(name) || !name.endsWith(".html")) {
    throw new Error(`图表应使用 HTML 文件名：${name}`);
  }
  const path = resolve(diagramDirectory, name);
  if (path === resolve(outputFile)) throw new Error("输出路径应与原生图不同。");
  diagrams[name] = gzipSync(await readFile(path)).toString("base64");
}

if (resolve(templateFile) === resolve(outputFile)) throw new Error("输出路径应与总览模板不同。");
const payload = `<script type="application/json" id="archify-payload">${JSON.stringify(diagrams).replaceAll("<", "\u003c")}</script>`;
await writeFile(outputFile, template.replace(marker, () => payload), "utf8");
