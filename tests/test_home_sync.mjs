import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { apply } from '../dsh-market/ghost-home-repo/index.mjs';

let prompt;
apply({
  skills: { registerProvider() {} }, tools: { register() {} },
  inject(services, install) {
    if (services.includes('systemPrompt')) install({
      effect: fn => fn(), systemPrompt: { context(contribution) { prompt = contribution; } },
    });
  },
}, { announceMode: false });
const notice = cwd => prompt.text({ agent: { session: { header: { cwd, delegationDepth: 0 } } } });

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const pluginRoot = join(repoRoot, 'dsh-market/ghost-home-repo');
const coordScripts = join(pluginRoot, 'skills/home-repo-coordinate/scripts');
const initScript = join(pluginRoot, 'skills/home-repo-init/scripts/init.sh');
const managedFiles = [
  'new-worktree.sh', 'new-worktree.mjs', 'worktree.mjs', 'verify-boundaries.sh', 'verify-boundaries.mjs',
  'managed-process.mjs', 'initialize-local-git.py', 'configure_local_git.py',
];
const pluginPrefix = 'dsh-market/ghost-home-repo/skills/home-repo-coordinate/scripts';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const sha256 = data => createHash('sha256').update(data).digest('hex');
const fixtureGit = ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com'];

const fixture = realpathSync(mkdtempSync(join(tmpdir(), 'home-sync-')));
function extract(rev, dir) {
  git(repoRoot, 'rev-parse', '--verify', rev + '^{commit}');
  mkdirSync(dir, { recursive: true });
  for (const file of managedFiles) {
    const spec = rev + ':' + pluginPrefix + '/' + file;
    const probe = spawnSync('git', ['cat-file', '-e', spec], { cwd: repoRoot, stdio: 'pipe' });
    if (probe.status !== 0) continue;
    writeFileSync(join(dir, file), execFileSync('git', ['show', spec], { cwd: repoRoot }));
  }
  return dir;
}
function copyScripts(home, dir) {
  mkdirSync(join(home, 'scripts'), { recursive: true });
  for (const file of managedFiles) {
    const src = join(dir, file);
    if (existsSync(src)) writeFileSync(join(home, 'scripts', file), readFileSync(src));
  }
}
function makeHome(name, rev) {
  const home = join(fixture, name);
  mkdirSync(home, { recursive: true });
  git(home, 'init', '-q');
  writeFileSync(join(home, '.dsh-home-repo'), '{"kind":"home-repo","version":1}\n');
  const oldDir = rev ? extract(rev, join(fixture, name + '-old')) : null;
  if (rev) copyScripts(home, oldDir);
  return { home, oldDir };
}
function runInit(home, ...args) {
  return spawnSync('bash', [initScript, ...args], { cwd: home, encoding: 'utf8' });
}
function assertSynced(home) {
  for (const file of managedFiles) {
    assert.deepEqual(readFileSync(join(home, 'scripts', file)), readFileSync(join(coordScripts, file)), file);
  }
}
function assertUnchanged(home, snapshot) {
  for (const [file, bytes] of Object.entries(snapshot)) {
    assert.deepEqual(readFileSync(join(home, 'scripts', file)), bytes, 'preserved ' + file);
  }
}
function snapshotScripts(home) {
  return Object.fromEntries(managedFiles
    .filter(file => existsSync(join(home, 'scripts', file)))
    .map(file => [file, readFileSync(join(home, 'scripts', file))]));
}

try {
  // 1. Fresh init installs the complete managed set; scripts run standalone from scripts/.
  const fresh = makeHome('fresh', null);
  const initResult = runInit(fresh.home);
  assert.equal(initResult.status, 0, initResult.stderr);
  assertSynced(fresh.home);
  const manual = join(fresh.home, 'sub');
  mkdirSync(manual);
  git(manual, 'init', '-q');
  git(manual, ...fixtureGit, 'commit', '--allow-empty', '-qm', 'base');
  const created = spawnSync('bash', [join(fresh.home, 'scripts/new-worktree.sh'), 'sub', '-', 'inline', '--task', '独立运行', '--local-only'], {
    cwd: fresh.home, encoding: 'utf8', stdio: 'pipe',
  });
  assert.equal(created.status, 0, created.stderr);
  assert.match(created.stdout, /worktree: .*worktrees\/sub-inline/);
  const snapshot = spawnSync('bash', [join(fresh.home, 'scripts/verify-boundaries.sh'), 'snapshot', '--root', fresh.home], {
    cwd: fresh.home, encoding: 'utf8', stdio: 'pipe',
  });
  assert.equal(snapshot.status, 0, snapshot.stderr);
  assert.match(snapshot.stdout, /基线已记录:/);
  for (const py of ['initialize-local-git.py', 'configure_local_git.py']) {
    const help = spawnSync('python3', [join(fresh.home, 'scripts', py), '--help'], { encoding: 'utf8' });
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /usage:/);
  }

  // 2. Legacy unmodified 0.4.8-0.5.5 scripts upgrade safely via release digests.
  for (const [name, rev] of [['legacy048', 'dsh-ghost-home-repo-v0.4.8'], ['legacy049', 'dsh-ghost-home-repo-v0.4.9'],
    ['legacy050', 'dsh-ghost-home-repo-v0.5.0'], ['legacy051', 'dsh-ghost-home-repo-v0.5.1'],
    ['legacy054', 'dsh-ghost-home-repo-v0.5.4'], ['legacy055', 'dsh-ghost-home-repo-v0.5.5']]) {
    const { home, oldDir } = makeHome(name, rev);
    const before = snapshotScripts(home);
    writeFileSync(join(home, 'scripts/worktree-hooks.json'), '{"app":{"pre-remove":"release.sh","post-remove":"finish.sh"}}\n');
    writeFileSync(join(home, 'scripts/release.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    writeFileSync(join(home, 'scripts/finish.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    writeFileSync(join(home, 'AGENTS.md'), '# 自定义仓库地图\n自定义规则\n');
    mkdirSync(join(home, 'templates'), { recursive: true });
    writeFileSync(join(home, 'templates/subagent-prompt.md'), '自定义派单模板\n');
    assert.match(notice(home), /通用脚本.*--upgrade/);
    assertUnchanged(home, before);
    const result = runInit(home, '--upgrade');
    assert.equal(result.status, 0, result.stderr);
    assertSynced(home);
    assert.doesNotMatch(notice(home), /通用脚本/);
    assert.equal(readFileSync(join(home, 'AGENTS.md'), 'utf8'), '# 自定义仓库地图\n自定义规则\n');
    assert.equal(readFileSync(join(home, 'templates/subagent-prompt.md'), 'utf8'), '自定义派单模板\n');
    assert.match(readFileSync(join(home, 'scripts/worktree-hooks.json'), 'utf8'), /post-remove/);
    const changed = managedFiles.filter(file => existsSync(join(oldDir, file)) &&
      !readFileSync(join(oldDir, file)).equals(readFileSync(join(home, 'scripts', file))));
    assert.ok(changed.length > 0, name + ' upgrades at least one original managed script');
    if (name === 'legacy054') {
      assert.ok(changed.includes('verify-boundaries.mjs'), '0.5.4 upgrades verify-boundaries.mjs');
      assert.ok(changed.includes('worktree.mjs'), '0.5.4 upgrades worktree.mjs');
      assert.equal(before['verify-boundaries.mjs'].equals(readFileSync(join(home, 'scripts/verify-boundaries.mjs'))), false);
      assert.equal(before['worktree.mjs'].equals(readFileSync(join(home, 'scripts/worktree.mjs'))), false);
    } else if (name === 'legacy055') {
      assert.ok(changed.includes('worktree.mjs'), '0.5.5 upgrades worktree.mjs');
      assert.equal(before['worktree.mjs'].equals(readFileSync(join(home, 'scripts/worktree.mjs'))), false);
    } else if (existsSync(join(oldDir, 'worktree.mjs'))) {
      assert.notEqual(sha256(readFileSync(join(oldDir, 'worktree.mjs'))), sha256(readFileSync(join(home, 'scripts/worktree.mjs'))));
      assert.equal(before['worktree.mjs'].equals(readFileSync(join(home, 'scripts/worktree.mjs'))), false);
    } else {
      assert.equal(existsSync(join(home, 'scripts/worktree.mjs')), true);
    }
  }

  // 3. Modified managed script blocks upgrade and preserves the entire script set.
  {
    const { home } = makeHome('modified', 'dsh-ghost-home-repo-v0.5.1');
    const target = join(home, 'scripts/worktree.mjs');
    writeFileSync(target, readFileSync(target, 'utf8') + '\n// local modification\n');
    const before = snapshotScripts(home);
    const result = runInit(home, '--upgrade');
    assert.equal(result.status, 2);
    assert.match(notice(home), /保留本地脚本.*worktree/);
    assert.match(result.stderr, /保留本地脚本.*worktree\.mjs/);
    assertUnchanged(home, before);
  }

  // 4. Modified committed HEAD baseline is not treated as an unmodified upstream original.
  {
    const { home } = makeHome('modified-baseline', 'dsh-ghost-home-repo-v0.5.1');
    const target = join(home, 'scripts/worktree.mjs');
    mkdirSync(join(home, pluginPrefix), { recursive: true });
    writeFileSync(target, '// local committed tweak');
    writeFileSync(join(home, pluginPrefix, 'worktree.mjs'), readFileSync(target));
    git(home, 'add', pluginPrefix);
    git(home, ...fixtureGit, 'commit', '-qm', 'local tweak');
    const before = snapshotScripts(home);
    const result = runInit(home, '--upgrade');
    assert.equal(result.status, 2);
    assert.match(result.stderr, /保留本地脚本.*worktree\.mjs/);
    assertUnchanged(home, before);
  }

  // 5. Without git HEAD (non-git directory), verified sha256 fallback still upgrades 0.5.1 originals.
  {
    const home = join(fixture, 'no-git');
    mkdirSync(home);
    writeFileSync(join(home, '.dsh-home-repo'), '{}\n');
    copyScripts(home, extract('dsh-ghost-home-repo-v0.5.1', join(fixture, 'no-git-old')));
    const result = runInit(home, '--upgrade');
    assert.equal(result.status, 0, result.stderr);
    assertSynced(home);
  }

  // 6. Symlinked script is refused and left untouched.
  {
    const { home } = makeHome('symlink', 'dsh-ghost-home-repo-v0.5.1');
    const target = join(home, 'scripts/worktree.mjs');
    const aside = join(home, 'outside.mjs');
    writeFileSync(aside, readFileSync(target));
    rmSync(target);
    symlinkSync(aside, target);
    const result = runInit(home, '--upgrade');
    assert.equal(result.status, 2);
    assert.match(result.stderr, /保留链接.*worktree\.mjs/);
    assert.equal(readFileSync(aside, 'utf8').includes('operationId'), false);
  }

  // 7. Existing differing script refuses without --upgrade too.
  {
    const { home } = makeHome('no-flag', 'dsh-ghost-home-repo-v0.5.1');
    const result = runInit(home);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /保留本地脚本/);
  }

  // 8. init skill and agents template document digest checks and shared operationId post-remove.
  const skillDoc = readFileSync(join(pluginRoot, 'skills/home-repo-init/SKILL.md'), 'utf8');
  const templateDoc = readFileSync(join(pluginRoot, 'skills/home-repo-coordinate/templates/agents-md.md'), 'utf8');
  for (const doc of [skillDoc, templateDoc]) {
    assert.match(doc, /post-remove/);
    assert.match(doc, /pre-remove/);
    assert.match(doc, /operationId/);
    assert.match(doc, /解除登记/);
    assert.match(doc, /单独重试/);
  }
  assert.match(skillDoc, /SHA-256/);
  assert.match(skillDoc, /未改的托管脚本/);

  console.log('PASS home sync: standalone scripts, safe upgrade, legacy digests, modification & symlink protection, docs');
} finally {
  rmSync(fixture, { recursive: true, force: true });
}
