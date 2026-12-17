import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { __internals } from '../dsh-market/ghost-home-repo/index.mjs';

const home = realpathSync(mkdtempSync(join(tmpdir(), 'home hooks ')));
const main = join(home, 'app'), scripts = join(home, 'scripts');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const save = (path, data) => writeFileSync(path, JSON.stringify(data));
const load = path => readFileSync(path, 'utf8').trim();
const config = hooks => save(join(scripts, 'worktree-hooks.json'), { app: hooks });
const script = (name, body) => writeFileSync(join(scripts, name), '#!/bin/sh\nset -eu\n' + body, { mode: 0o755 });
const sessionId = 'test', log = join(home, 'calls');
let launches = 0;
const tool = __internals.workAssignTool({ get: () => ({ async startActivation() {
  launches++; if (launches === 3) assert.equal(load(join(home, 'ready')), 'ok');
    return { name: 'agent' };
} }) }, {});
const dispatch = (args, cwd = home) => tool.execute({ repo: 'app', root: home, task: 'build', ...args },
  { agent: { session: { header: { id: sessionId, cwd } } } });
function init(dir) {
  git(home, 'init', '-b', 'main', dir);
  git(dir, 'config', 'user.name', 'test'); git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'commit', '--allow-empty', '-m', 'init');
}
try {
  init(home); init(main); mkdirSync(scripts); save(join(home, '.dsh-home-repo'), {});
  config({ 'post-create': 'prepare' });
  script('prepare', 'test -f worktrees/_ctx/app-first.md\necho "$HOME_REPO_CONTEXT" >> calls\necho failed >&2; exit 9');
  const failed = await dispatch({ slug: 'first' });
  assert.match(failed.error, /post-create.*failed/s);
  assert.equal(launches, 0);
  const ctx = JSON.parse(load(log));
  assert.deepEqual(ctx, { root: home, repo: 'app', main, worktree: join(home, 'worktrees/app-first'),
    branch: 'task/first', baseSha: git(main, 'rev-parse', 'HEAD'), task: 'build' });
  assert.equal(failed.worktree, ctx.worktree);
  const resumed = await dispatch({ worktree: ctx.worktree });
  assert.ok(resumed.ok);
  assert.deepEqual(resumed, JSON.parse(JSON.stringify(resumed)));
  assert.ok((await dispatch({ shareWorktree: true }, ctx.worktree)).ok);
  assert.equal(load(log).split('\n').length, 1);
  script('prepare', 'echo ok > ready');
  const fresh = await dispatch({ task: 'second', slug: 'second' });
  assert.equal(fresh.postCreate, 'ok', fresh.error);
  assert.equal(load(join(home, 'ready')), 'ok');
  assert.equal(launches, 3);

  const upstream = join(home, 'upstream'), mirror = join(home, 'mirror');
  init(upstream);
  const first = git(upstream, 'rev-parse', 'HEAD');
  writeFileSync(join(upstream, 'file'), 'v2'); git(upstream, 'add', 'file'); git(upstream, 'commit', '-m', 'v2');
  const second = git(upstream, 'rev-parse', 'HEAD');
  git(home, 'clone', '--mirror', upstream, mirror);
  mkdirSync(join(main, 'dep'));
  git(main, 'config', 'submodule.dep.ignore', 'all');
  git(main, 'config', 'submodule.recurse', 'true');
  writeFileSync(join(main, '.gitmodules'), '[submodule "dep"]\n path = dep\n url = offline\n');
  git(main, 'add', '.gitmodules');
  const hooks = { 'post-create': 'checkout', 'pre-remove': 'release' };
  config(hooks);
  const path = `tree=$(node -p 'JSON.parse(process.env.HOME_REPO_CONTEXT).worktree')`;
  script('checkout', [path, 'git clone --shared mirror "$tree/dep"',
    'git -C "$tree/dep" checkout --detach "$(git -C "$tree" rev-parse HEAD:dep)"'].join('\n'));
  const release = [path, 'echo called >> attempts', 'echo "$HOME_REPO_CONTEXT" > context', 'test -d "$tree/dep/.git" || exit 0',
    'mv "$tree/dep" "$tree-dep"', 'mkdir "$tree/dep"'].join('\n');
  script('release', release);
  const cli = resolve('dsh-market/ghost-home-repo/skills/home-repo-coordinate/scripts/new-worktree.mjs');
  function create(issue, sha) {
    git(main, 'update-index', '--add', '--cacheinfo', `160000,${sha},dep`);
    git(main, 'commit', '-m', String(issue));
    git(main, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    execFileSync(process.execPath, [cli, 'app', String(issue), `v${issue}`, '--local-only'], { cwd: home });
    const tree = join(home, `worktrees/app-v${issue}`);
    assert.equal(git(join(tree, 'dep'), 'rev-parse', 'HEAD'), sha);
    assert.equal(load(join(tree, 'dep/.git/objects/info/alternates')), join(mirror, 'objects'));
    return { repo: 'app', issue, path: tree, branch: `issue/${issue}-v${issue}`, head: git(tree, 'rev-parse', 'HEAD'), base: 'main' };
  }
  const a = create(1, first), b = create(2, second);
  const verify = __internals.workVerifyTool();
  const session = { agent: { session: { header: { id: sessionId, cwd: home } } } };
  const snapshot = await verify.execute({ root: home, mode: 'snapshot', repos: ['app'] }, session);
  assert.ok(snapshot.ok, snapshot.report);
  async function verifyTree(tree) {
    const result = await verify.execute({ root: home, mode: 'check', baseline: snapshot.baseline, worktree: tree.path }, session);
    assert.ok(result.ok, result.report);
    assert.match(result.report, /当前 0 项/);
  }
  await verifyTree(a); await verifyTree(b);
  const gates = resolve('dsh-market/ghost-home-repo/skills/home-repo-cleanup-worktrees/scripts/check-gates.mjs');
  function remove(task, id = sessionId) {
    const plan = { sessionId, tasks: [task] };
    save(join(home, 'plan'), plan);
    save(join(home, 'report'), { ...plan, root: home, checkedAt: Date.now(),
      gates: Object.fromEntries([1,2,3,4,5].map(n => [n, [{ sev: 'OK' }]])) });
    return spawnSync(process.execPath, [gates, 'report', home, 'plan', '--remove', task.path],
      { cwd: home, env: { ...process.env, DSH_SESSION_ID: id }, encoding: 'utf8' });
  }
  assert.notEqual(remove(a, 'other').status, 0);
  const dirty = join(a.path, 'dep/local'); writeFileSync(dirty, 'keep');
  assert.notEqual(remove(a).status, 0); assert.equal(load(dirty), 'keep');
  assert.ok(!existsSync(join(home, 'attempts')));
  rmSync(dirty);
  git(join(a.path, 'dep'), 'checkout', '--detach', second);
  assert.match(remove(a).stderr, /未交付/);
  git(join(a.path, 'dep'), 'checkout', '--detach', first);
  save(join(scripts, 'worktree-hooks.json'), []);
  assert.match(remove(a).stderr, /配置无效/);
  config(hooks);
  git(main, 'worktree', 'lock', a.path);
  assert.match(remove(a).stderr, /锁定/);
  git(main, 'worktree', 'unlock', a.path);
  assert.ok(!existsSync(join(home, 'attempts')));
  config({ ...hooks, timeoutMs: 100 });
  script('release', 'sleep 5');
  assert.match(remove(a).stderr, /timeout/);
  config(hooks); chmodSync(join(scripts, 'release'), 0o644);
  assert.match(remove(a).stderr, /EACCES/);
  rmSync(join(scripts, 'release'));
  symlinkSync(join(a.path, '.gitmodules'), join(scripts, 'release'));
  assert.match(remove(a).stderr, /链接/);
  rmSync(join(scripts, 'release'));
  script('release', path + '\ntouch "$tree/changed"');
  assert.match(remove(a).stderr, /未交付/);
  rmSync(join(a.path, 'changed'));
  assert.ok(existsSync(join(a.path, 'dep/.git')));
  script('release', release + '\necho partial >&2; exit 7');
  assert.match(remove(a).stderr, /pre-remove.*partial/s);
  assert.ok(existsSync(a.path));
  script('release', release);
  const result = remove(a); assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(load(join(home, 'context'))), { root: home, repo: 'app', main, worktree: a.path,
    branch: a.branch, baseSha: a.head, issue: '1' });
  assert.ok(!existsSync(a.path));
  assert.equal(load(join(b.path, 'dep/file')), 'v2');
  assert.equal(git(b.path, 'status', '--porcelain'), '');
  await verifyTree(b);
  config({ ...hooks, 'post-remove': 'finish' });
  const finish = [path, 'test "$1" = post-remove', 'test ! -e "$tree"',
    'echo "$HOME_REPO_CONTEXT" >> finished', 'test -d "$tree-dep/.git"'].join('\n');
  script('finish', finish + '\nexit 9');
  script('release', 'exit 0');
  const refused = remove(b);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /git [1-9]/);
  assert.ok(existsSync(b.path) && !existsSync(join(home, 'finished')));
  script('release', release);
  const last = remove(b);
  assert.notEqual(last.status, 0);
  assert.match(last.stderr, /post-remove.*待清理/);
  const before = JSON.parse(load(join(home, 'context')));
  assert.match(before.operationId, /^[a-f0-9-]{36}$/);
  assert.deepEqual(JSON.parse(load(join(home, 'finished'))), before);
  assert.ok(!git(main, 'worktree', 'list', '--porcelain').includes(b.path));
  const retry = (id = sessionId) => spawnSync(process.execPath, [gates, '--retry-post-remove', home, before.operationId],
    { cwd: home, env: { ...process.env, DSH_SESSION_ID: id }, encoding: 'utf8' });
  const attempts = load(join(home, 'attempts'));
  assert.notEqual(retry('other').status, 0);
  const pending = join(home, 'worktrees', '_ctx', `post-remove-${before.operationId}.json`);
  assert.equal(JSON.parse(load(pending)).record.worktree, b.path);
  git(main, 'worktree', 'add', '--detach', b.path);
  assert.notEqual(retry().status, 0);
  renameSync(b.path, b.path + '-aside');
  assert.match(retry().stderr, /登记/);
  renameSync(b.path + '-aside', b.path);
  git(main, 'worktree', 'remove', b.path);
  config({}); assert.notEqual(retry().status, 0); assert.ok(existsSync(pending));
  config({ 'post-remove': 'finish', timeoutMs: 100 });
  script('finish', 'sleep 5');
  assert.match(retry().stderr, /待清理.*timeout/s);
  assert.ok(existsSync(pending));
  config({ 'post-remove': 'finish' });
  script('finish', finish + '\nmv "$tree-dep" done');
  const recovered = retry(); assert.equal(recovered.status, 0, recovered.stderr);
  assert.notEqual(retry().status, 0);
  assert.equal(load(join(home, 'attempts')), attempts);
  assert.deepEqual(load(join(home, 'finished')).split('\n').map(line => JSON.parse(line)), [before, before]);
  assert.ok(existsSync(a.path + '-dep/.git'));
  assert.ok(!existsSync(b.path)); assert.equal(git(mirror, 'rev-parse', 'HEAD'), second);
  config({});
  const old = join(home, 'app.worktrees', 'old');
  git(main, 'worktree', 'add', '-b', 'legacy', old);
  const legacy = remove({ ...b, branch: 'legacy', path: old });
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.equal(JSON.parse(legacy.stdout).preRemove, 'skipped');
  assert.ok(!existsSync(old));
  assert.ok(!existsSync(pending));
  config({ 'post-remove': 'finish' });
  script('finish', path + '\ntest ! -e "$tree"\necho "$HOME_REPO_CONTEXT" > success');
  git(main, 'worktree', 'add', '-b', 'single', old);
  const single = remove({ ...b, branch: 'single', path: old });
  assert.equal(single.status, 0, single.stderr);
  const receipt = JSON.parse(single.stdout);
  assert.equal(receipt.postRemove, 'ok');
  assert.equal(receipt.preRemove, 'skipped');
  assert.equal(JSON.parse(load(join(home, 'success'))).operationId, receipt.operationId);
  assert.notEqual(receipt.operationId, before.operationId);
  console.log('PASS hooks, shared mirror, independent verification, recovery and legacy removal');
} finally { rmSync(home, { recursive: true, force: true }); }
