import { run, cliSignal } from './managed-process.mjs';
const signal = cliSignal();
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';

import { fileURLToPath } from 'node:url';

async function archifyEntry(directory) {
  const entry = join(directory, 'bin', 'archify.mjs');
  try {
    const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
    return manifest.name === 'archify' && (await stat(entry)).isFile() ? entry : undefined;
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined;
    throw error;
  }
}

async function resolveBundledEntry() {
  const archive = fileURLToPath(new URL('../vendor/archify.zip', import.meta.url));
  const bytes = await readFile(archive);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const cache = resolve(process.env.ARCHIFY_CACHE_DIR || join(tmpdir(), `pr-review-diagrams-${userInfo().uid}`));
  const cachedSkill = join(cache, `archify-${digest}`);
  const cachedEntry = await archifyEntry(cachedSkill);
  if (cachedEntry) return cachedEntry;

  await mkdir(cache, { recursive: true, mode: 0o700 });
  const stage = await mkdtemp(join(cache, '.unpack-'));
  try {
    const snapshot = join(stage, 'archify.zip');
    await writeFile(snapshot, bytes);
    await run('unzip', ['-q', snapshot, '-d', stage], { signal });
    const unpacked = join(stage, 'archify');
    if (!(await archifyEntry(unpacked))) throw new Error('技能内置的 Archify 包缺少 CLI 入口。');
    try {
      await rename(unpacked, cachedSkill);
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code) || !(await archifyEntry(cachedSkill))) throw error;
    }
    return join(cachedSkill, 'bin', 'archify.mjs');
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

const entry = await resolveBundledEntry();
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--path') {
  console.log(entry);
} else {
  await run(process.execPath, [entry, ...args], {
    inherit: true,
    signal,
    timeout: 175000,
    env: {
      ...process.env,
      ARCHIFY_CHROME:
        process.env.ARCHIFY_CHROME ||
        (process.platform === 'darwin' ? join(homedir(), '.local/bin/archify-test-chrome') : undefined),
      ARCHIFY_UPDATE_CHECK_DISABLED: '1',
      ARCHIFY_UPDATE_NOTICE_DISABLED: '1',
    },
  });
}
