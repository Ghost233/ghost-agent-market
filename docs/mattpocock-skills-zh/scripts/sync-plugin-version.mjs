#!/usr/bin/env node
// 将 package.json 的版本复制到 .claude-plugin/plugin.json，以及它在 .claude-plugin/marketplace.json 中的条目。
// 作为 `npm run version` 的一部分，在 `changeset version` 后立即运行。
// 使用 --check 时不修改文件；任一版本不同时，以退出码 1 结束。

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const check = process.argv.includes("--check");
const { version } = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));

const targets = [
  { file: "plugin.json", read: (json) => json.version },
  { file: "marketplace.json", read: (json) => json.plugins[0].version },
];

let failed = false;

for (const { file, read } of targets) {
  const path = join(repo, ".claude-plugin", file);
  const source = readFileSync(path, "utf8");
  const current = read(JSON.parse(source));

  if (current === version) {
    console.log(`${file} 版本为 ${version}（已经同步）`);
    continue;
  }

  if (check) {
    console.error(
      `${file} 版本为 ${current}，package.json 版本为 ${version}。请运行 \`node scripts/sync-plugin-version.mjs\`。`,
    );
    failed = true;
    continue;
  }

  // 只重写版本所在行，保持键顺序和格式。
  const updated = source.replace(/("version"\s*:\s*")[^"]*(")/, `$1${version}$2`);

  if (read(JSON.parse(updated)) !== version) {
    console.error(`在 ${path} 中找不到可替换的 version 字段。`);
    process.exit(1);
  }

  writeFileSync(path, updated);
  console.log(`${file} 版本 ${current} -> ${version}`);
}

if (failed) process.exit(1);
