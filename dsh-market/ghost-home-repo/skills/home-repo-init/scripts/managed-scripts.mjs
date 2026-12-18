import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../../home-repo-coordinate/scripts/', import.meta.url));
const { version } = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url)));
// 只信任插件托管路径及已发布的 0.4.8–0.5.5 原版摘要。
const originals = {
  "new-worktree.sh": [],
  "new-worktree.mjs": [
    "e768d8d75408540d94a25001b8404e0d577b24ba06a93edb544eabd0fbafd5a9",
    "08a7ecdf226637cf5f91ba7bc31ed4e52654eabb9efadba504c94d1d2cfcf6db",
    "d8a63aa645ea4a4f8e51a4aa83b845132b34f7ad377105321d781af4a5b86333"
  ],
  "worktree.mjs": [
    "7afe5241aec9d7d69f1ac3c7e87a2530d7c9a117082534fdc22a5089b6b59a56",
    "e25c02d6ecd3ea7db53c381b0031de449b5403915e373d5ad6f48b5a77a79cda",
    "cf8f0f1ed0a607dcd27c7db587c73954222a0aeb3ae35cbd29a2d4dc3dce93ca"
  ],
  "verify-boundaries.sh": [],
  "verify-boundaries.mjs": [
    "79947ec1b8daedc396ba2fcc0adcb8f7fc39c4455d5710ed7e16231adb541419",
    "1980d6bca322d7d61195eaf1108d8837c8c011163bd792eee5730a2f9ba8d4fc",
    "4382ad27f0715eba65b95540629946036861f890549330596c2808c342d5987b",
    "bcbbbe3d44c071826409177dfb7954fa9788a6e011a63e4a15af3d8b37b9772c"
  ],
  "managed-process.mjs": [],
  "initialize-local-git.py": [],
  "configure_local_git.py": []
};
const stat = path => lstatSync(path, { throwIfNoEntry: false });

function changes(root, upgrade) {
  const dir = join(root, 'scripts');
  const folder = stat(dir);
  if (folder && !folder.isDirectory()) throw new Error('保留链接或非目录 scripts');
  const updates = [];
  for (const [name, hashes] of Object.entries(originals)) {
    const path = join(dir, name);
    const info = stat(path);
    if (info?.isSymbolicLink()) throw new Error(`保留链接: ${path}`);
    const bytes = readFileSync(join(source, name));
    if (info) {
      if (!info.isFile() || info.nlink !== 1 || info.size > 1024 * 1024) throw new Error(`保留非普通或异常文件: ${path}`);
      const local = readFileSync(path);
      if (local.equals(bytes)) continue;
      if (!upgrade || !hashes.includes(createHash('sha256').update(local).digest('hex')))
        throw new Error(`保留本地脚本，请手动合并: ${path}`);
    }
    updates.push({ path, bytes });
  }
  return updates;
}

export function scriptNotice(root) {
  try {
    if (!changes(root, true).length) return '';
    return `Home Repo 通用脚本与插件 ${version} 不一致或缺失。请提示用户在 Home Repo 根目录运行 bash <插件目录>/skills/home-repo-init/scripts/init.sh --upgrade。`;
  } catch (error) {
    return `Home Repo 通用脚本与插件 ${version} 无法安全同步。${error.message}`;
  }
}

export function installScripts(root, upgrade) {
  const updates = changes(root, upgrade);
  mkdirSync(join(root, 'scripts'), { recursive: true });
  for (const { path, bytes } of updates) {
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, bytes, { flag: 'wx', mode: path.endsWith('.sh') ? 0o755 : 0o644 });
    renameSync(tmp, path);
  }
  console.log(`Home Repo ${version} 已同步 ${updates.length} 个通用脚本`);
}
