import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { __internals } from '../dsh-market/ghost-home-repo/index.mjs';
const root = mkdtempSync(join(tmpdir(), 'verify-stress-'));
const repo = join(root, 'fixture');
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { timeout: 5000, stdio: 'pipe' });
const verify = __internals.workVerifyTool();
async function run(args) {
  const result = await verify.execute({ root, ...args }, {});
  assert.ok(result.ok, result.report);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(!process.getActiveResourcesInfo().includes('ProcessWrap'), 'child handle survived close');
  return result;
}
try {
  mkdirSync(repo);
  git('init', '-q');
  git('-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'init', '--allow-empty');
  const { baseline } = await run({ mode: 'snapshot' });
  for (let n = 1; n <= 50; n++) {
    await run({ mode: 'check', baseline, worktree: repo });
    if (n % 10 === 0) {
      global.gc?.();
      console.log(n, process.memoryUsage().heapUsed, process.getActiveResourcesInfo());
    }
  }
  const trees = [];
  for (let i = 0; i < 300; i++) {
    const path = join(root, 'worktrees', 'fixture', String(i));
    git('worktree', 'add', '-q', '--detach', path);
    trees.push(path);
  }
  const large = await run({ mode: 'snapshot' });
  assert.match(large.report, /主检出数: 1/);
  assert.doesNotMatch(large.report, /工作区数/);
  writeFileSync(join(trees[299], 'changed'), '1');
  const result = await run({ mode: 'check', baseline: large.baseline, worktree: trees[299] });
  assert.match(result.report, /EXPECT/);
  console.log('PASS 50 checks + scoped snapshot ignores 300 unrelated worktrees', result.report);
} finally {
  rmSync(root, { recursive: true, force: true });
}
