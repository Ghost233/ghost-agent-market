import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, mkdirSync, readFileSync, writeFileSync, existsSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { __internals } from '../dsh-market/ghost-home-repo/index.mjs';
import { isOccupancyActive, locateIssue, occupancyFile } from '../dsh-market/ghost-home-repo/skills/home-repo-coordinate/scripts/worktree.mjs';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'home-flat-')));
const script = fileURLToPath(new URL('../dsh-market/ghost-home-repo/skills/home-repo-coordinate/scripts/new-worktree.sh', import.meta.url));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const repo = 'Demo-iOS', main = join(root, repo), base = join(root, 'worktrees');
const ctx = join(base, '_ctx');
const checkout = slug => join(base, `${repo}-${slug}`);
const session = id => ({ agent: { session: { header: { id, cwd: root } } } });
let active, fail = false;
const activations = [], gates = new Map();
const tool = __internals.workAssignTool({ get: key => key === 'subagents' && ({
  async startActivation({ cwd, name, label, prompt }) {
    if (fail) throw new Error('activation failed');
    assert.equal(cwd, realpathSync(cwd));
    activations.push({ cwd, name, label, prompt });
    return { name: 'child', result: gates.get(cwd)?.promise ?? active?.promise };
  },
}) }, {});
const dispatch = (args, id = 'one') => tool.execute({ repo, root, task: '钱包', ...args }, session(id));
try {
  const init = fileURLToPath(new URL('../dsh-market/ghost-home-repo/skills/home-repo-init/scripts/init.sh', import.meta.url));
  const setup = (...args) => execFileSync('bash', [init, ...args], { cwd: root, stdio: 'pipe' });
  setup();
  const instructions = join(root, 'AGENTS.md');
  writeFileSync(instructions, 'custom');
  setup('--upgrade');
  assert.equal(readFileSync(instructions, 'utf8'), 'custom');
  assert.match(readFileSync(join(root, '.gitignore'), 'utf8'), /^\/worktrees\/$/m);
  assert.ok(existsSync(join(root, 'scripts/worktree.mjs')));
  const custom = join(root, 'scripts/new-worktree.sh');
  writeFileSync(custom, 'local script');
  assert.throws(() => setup('--upgrade'));
  assert.equal(readFileSync(custom, 'utf8'), 'local script');
  for (const name of [repo, 'Demo', 'Android']) {
    const dir = join(root, name);
    mkdirSync(dir);
    git(dir, 'init', '-q');
    git(dir, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '--allow-empty', '-qm', 'base');
  }
  for (const slug of ['../bad', 'Upper', 'a--b', 'a_', '-x']) assert.equal((await dispatch({ slug })).ok, false);
  assert.equal((await dispatch({ repo: '../Demo', slug: 'test' })).ok, false);
  const results = await Promise.all([dispatch({ slug: 'wallet' }), dispatch({ slug: 'wallet' })]);
  assert.equal(results.filter(r => r.ok).length, 1, JSON.stringify(results));
  const worktree = checkout('wallet');
  assert.equal(results.find(r => r.ok).worktree, worktree);
  const row = JSON.parse(readFileSync(join(ctx, `${repo}-wallet.md`), 'utf8').split('\n')[1]);
  assert.equal(row.baseSha, git(main, 'rev-parse', 'HEAD'));
  assert.equal((await dispatch({ slug: 'other' })).worktree, worktree);
  assert.equal(existsSync(checkout('other')), false);
  assert.equal((await dispatch({ slug: 'wallet', task: '别的任务' })).ok, false);
  assert.equal((await dispatch({ slug: 'wallet', repo: 'Android' })).ok, true);
  assert.equal((await dispatch({ worktree: checkout('missing') })).ok, false);
  assert.equal((await dispatch({ worktree, task: '别的任务' })).ok, false);
  assert.equal((await dispatch({ worktree, shareWorktree: true })).ok, false);
  assert.equal((await dispatch({ worktree, repo: 'Android' })).ok, false);
  active = Promise.withResolvers();
  assert.equal((await dispatch({ worktree }, 'two')).ok, true);
  assert.match((await dispatch({ worktree })).error, /占用/);
  const gate = fileURLToPath(new URL('../dsh-market/ghost-home-repo/skills/home-repo-cleanup-worktrees/scripts/check-gates.mjs', import.meta.url));
  const report = join(root, 'report.json');
  writeFileSync(report, JSON.stringify({ root, sessionId: 'two', checkedAt: Date.now(),
    tasks: [{ repo, path: worktree, issue: 1, branch: row.branch, base: 'main', head: row.baseSha }],
    gates: Object.fromEntries([1,2,3,4,5].map(id => [id, [{ sev: 'OK' }]])) }));
  const check = () => execFileSync(process.execPath, [gate, report, root, report], {
    encoding: 'utf8', stdio: 'pipe', env: { ...process.env, DSH_SESSION_ID: 'two' } });
  assert.throws(check, /占用/);
  active.resolve(); active = undefined;
  fail = true;
  const stopped = await dispatch({ task: '布局', slug: 'market' });
  assert.equal(stopped.ok, false);
  assert.equal(stopped.worktree, checkout('market'));
  assert.equal(JSON.parse(check()).ready, true);
  fail = false;
  // 死 PID 锁自动回收；畸形/缺键/错键/符号链接/存活 PID 锁均 fail-closed。
  {
    const dead = spawnSync(process.execPath, ['-e', ''], { stdio: 'ignore' });
    const deadPid = dead.pid;
    assert.ok(Number.isInteger(deadPid) && deadPid > 0 && deadPid !== process.pid);
    const lockPath = occupancyFile(root, worktree);
    const key = worktree.normalize('NFC').toLowerCase();
    // 1) 兼容旧格式死 PID 锁（无 token）
    writeFileSync(lockPath, JSON.stringify({ key, session: 'crashed-session', pid: deadPid }), { mode: 0o600 });
    assert.equal(await isOccupancyActive(root, worktree), false);
    assert.equal(JSON.parse(check()).ready, true, 'check-gates 放行死 PID 残留锁');
    const reclaimed = await dispatch({ worktree }, 'two');
    assert.equal(reclaimed.ok, true, reclaimed.error);
    assert.equal(await isOccupancyActive(root, worktree), false, '派单结束后新锁已释放');
    // 2) 畸形 JSON / 缺 key / 错 key / 存活 PID 全部拒绝
    for (const [label, body] of [
      ['malformed', '{bad json'],
      ['missing-key', JSON.stringify({ pid: deadPid })],
      ['wrong-key', JSON.stringify({ key: key + '-other', pid: deadPid })],
      ['live-pid', JSON.stringify({ key, session: 'live', pid: process.pid })],
    ]) {
      writeFileSync(lockPath, body, { mode: 0o600 });
      assert.equal(await isOccupancyActive(root, worktree), true, label + ' must be treated as active');
      assert.throws(check, /占用/, label + ' must block check-gates');
      assert.match((await dispatch({ worktree }, 'two')).error, /占用/, label + ' must block dispatch');
      rmSync(lockPath);
    }
    // 3) 符号链接锁拒绝且不删目标文件
    const targetFile = join(root, 'do-not-delete.txt');
    writeFileSync(targetFile, JSON.stringify({ key, pid: deadPid }));
    symlinkSync(targetFile, lockPath);
    assert.equal(await isOccupancyActive(root, worktree), true, 'symlink lock fail-closed');
    assert.match((await dispatch({ worktree }, 'two')).error, /占用/);
    assert.equal(existsSync(targetFile), true, 'symlink target preserved');
    rmSync(lockPath);
    rmSync(targetFile);
    // 4) token 校验：旧 release 不会误删被替换的新锁
    active = Promise.withResolvers();
    assert.equal((await dispatch({ worktree }, 'two')).ok, true);
    const replacement = JSON.stringify({ key, session: 'other', pid: process.pid, token: 'new-owner-token' });
    writeFileSync(lockPath, replacement, { mode: 0o600 });
    active.resolve(); active = undefined;
    await delay(30);
    assert.equal(readFileSync(lockPath, 'utf8'), replacement, '旧 release 不得误删不同 token 的锁');
    rmSync(lockPath);
  }
  // 同会话同仓不同任务：两次派单同时启动并保持执行，工作树、登记、分支与改动互相隔离。
  {
    const alphaWt = checkout('alpha'), betaWt = checkout('beta');
    const gateA = Promise.withResolvers(), gateB = Promise.withResolvers();
    gates.set(alphaWt, gateA); gates.set(betaWt, gateB);
    const verify = __internals.workVerifyTool();
    const snap = await verify.execute({ root, mode: 'snapshot', repos: [repo] }, session('parallel'));
    assert.ok(snap.ok && snap.baseline, snap.report);
    const before = activations.length;
    const [alpha, beta] = await Promise.all([
      dispatch({ slug: 'alpha', task: '任务甲', name: 'worker-alpha' }, 'parallel'),
      dispatch({ slug: 'beta', task: '任务乙', name: 'worker-beta' }, 'parallel'),
    ]);
    assert.equal(alpha.ok, true, alpha.error);
    assert.equal(beta.ok, true, beta.error);
    assert.equal(alpha.worktree, alphaWt);
    assert.equal(beta.worktree, betaWt);
    assert.equal(alpha.branch, 'task/alpha');
    assert.equal(beta.branch, 'task/beta');
    const launched = activations.slice(before);
    assert.equal(launched.length, 2);
    const launchA = launched.find(a => a.cwd === alphaWt);
    const launchB = launched.find(a => a.cwd === betaWt);
    assert.deepEqual([launchA?.name, launchA?.label], ['worker-alpha', 'Demo-iOS[alpha]']);
    assert.deepEqual([launchB?.name, launchB?.label], ['worker-beta', 'Demo-iOS[beta]']);
    assert.match(launchA.prompt[0].text, /任务甲/);
    assert.doesNotMatch(launchA.prompt[0].text, /任务乙/);
    assert.match(launchB.prompt[0].text, /任务乙/);
    assert.doesNotMatch(launchB.prompt[0].text, /任务甲/);
    assert.ok(existsSync(occupancyFile(root, alphaWt)) && existsSync(occupancyFile(root, betaWt)));
    assert.match((await dispatch({ slug: 'alpha', task: '任务甲' }, 'parallel')).error, /占用/);
    assert.match((await dispatch({ worktree: betaWt, task: '任务乙' }, 'parallel')).error, /占用/);

    const baseSha = git(main, 'rev-parse', 'HEAD');
    writeFileSync(join(alphaWt, 'alpha.txt'), 'alpha\n');
    git(alphaWt, 'add', 'alpha.txt');
    git(alphaWt, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '-qm', 'alpha work');
    writeFileSync(join(betaWt, 'beta.txt'), 'beta\n');
    assert.equal(existsSync(join(betaWt, 'alpha.txt')), false);
    assert.equal(existsSync(join(alphaWt, 'beta.txt')), false);
    assert.equal(existsSync(join(main, 'alpha.txt')), false);
    assert.equal(existsSync(join(main, 'beta.txt')), false);
    assert.equal(git(main, 'rev-parse', 'HEAD'), baseSha);
    assert.equal(git(main, 'status', '--porcelain'), '');
    assert.equal(git(alphaWt, 'branch', '--show-current'), 'task/alpha');
    assert.equal(git(betaWt, 'branch', '--show-current'), 'task/beta');
    assert.equal(git(betaWt, 'rev-parse', 'HEAD'), baseSha);
    assert.equal(git(betaWt, 'status', '--porcelain'), '?? beta.txt');
    const recordA = JSON.parse(readFileSync(join(ctx, 'Demo-iOS-alpha.md'), 'utf8').split('\n')[1]);
    const recordB = JSON.parse(readFileSync(join(ctx, 'Demo-iOS-beta.md'), 'utf8').split('\n')[1]);
    assert.deepEqual([recordA.task, recordA.worktree, recordA.branch, recordA.session, recordA.baseSha],
      ['任务甲', alphaWt, 'task/alpha', 'parallel', baseSha]);
    assert.deepEqual([recordB.task, recordB.worktree, recordB.branch, recordB.session, recordB.baseSha],
      ['任务乙', betaWt, 'task/beta', 'parallel', baseSha]);
    // 先完成的子代理只释放自己的工作树，另一个仍在执行且保持占用。
    gateA.resolve();
    for (let i = 0; i < 100 && existsSync(occupancyFile(root, alphaWt)); i++) await delay(10);
    assert.equal(existsSync(occupancyFile(root, alphaWt)), false);
    assert.ok(existsSync(occupancyFile(root, betaWt)));
    assert.equal((await dispatch({ worktree: alphaWt, task: '任务甲' }, 'parallel')).ok, true);
    assert.match((await dispatch({ worktree: betaWt, task: '任务乙' }, 'parallel')).error, /占用/);
    gateB.resolve();
    for (let i = 0; i < 100 && existsSync(occupancyFile(root, betaWt)); i++) await delay(10);
    assert.equal((await dispatch({ worktree: betaWt, task: '任务乙' }, 'parallel')).ok, true);
    gates.clear();
    const checked = await verify.execute({ root, mode: 'check', baseline: snap.baseline, worktrees: [alphaWt, betaWt] }, session('parallel'));
    assert.equal(checked.ok, true, checked.report);
    assert.equal((checked.report.match(/\[EXPECT\]/g) ?? []).length, 2, checked.report);
    assert.doesNotMatch(checked.report, /\[CROSS\]/);
  }
  assert.equal((await dispatch({ task: '布局', slug: 'changed' })).worktree, checkout('market'));
  const manual = (...args) => execFileSync('bash', [script, '--root', root, '--local-only', ...args], { encoding: 'utf8', stdio: 'pipe' });
  manual(repo, '117', 'ton');
  assert.equal(await locateIssue(root, repo, 117), checkout('ton'));
  manual(repo, '117', 'ton-tests', 'issue/117-tests');
  await assert.rejects(locateIssue(root, repo, 117), /多个候选/);
  manual('Demo', '-', 'ios-test', '--task', 'fixture');
  assert.throws(() => manual('Demo', '-', 'again', 'task/ios-test', '--task', 'another'));
  const old = join(root, `${repo}.worktrees`, 'old');
  git(main, 'worktree', 'add', '-q', '-b', 'legacy', old);
  writeFileSync(join(ctx, 'unrelated-name.md'), `# ${repo} #88\nworktree: ${old}\nbranch: legacy\nmain checkout（只读）: ${main}\n`);
  assert.equal(await locateIssue(root, repo, 88), old);
  manual(repo, '88', '--worktree', old);
  git(old, 'switch', '-qc', 'drift');
  await assert.rejects(locateIssue(root, repo, 88), /分支/);
  const raw = join(base, `${repo}.old`);
  git(main, 'worktree', 'add', '-q', '-b', 'old-dot', raw);
  const plan = join(root, 'plan.json');
  const recover = () => manual(repo, '99', '--worktree', raw, '--plan', plan);
  const evidence = { repo, issue: 99, path: raw, branch: 'old-dot', head: git(raw, 'rev-parse', 'HEAD') };
  writeFileSync(plan, JSON.stringify({ sessionId: 'legacy', tasks: [{ ...evidence, branch: 'wrong' }] }));
  assert.throws(recover);
  writeFileSync(plan, JSON.stringify({ sessionId: 'legacy', tasks: [evidence] }));
  recover();
  assert.equal(await locateIssue(root, repo, 99), raw);
  const verify = __internals.workVerifyTool();
  const snapshot = await verify.execute({ root, mode: 'snapshot' }, session('test'));
  const batch = await verify.execute({ root, mode: 'check', baseline: snapshot.baseline, worktrees: [raw, worktree, join(base, 'Android-wallet')] }, session('test'));
  assert.equal(batch.ok, true, batch.report);
  const fallback = await verify.execute({ root, mode: 'check', baseline: snapshot.baseline, repo, issue: '99' }, session('test'));
  assert.equal(fallback.ok, true, fallback.report);
  symlinkSync(main, checkout('linked'));
  assert.throws(() => manual(repo, '119', 'linked'));
  assert.equal(git(main, 'status', '--porcelain'), '');
  // Submodule boundary: a normal gitlink whose checkout is an independent shared clone.
  const subSrc = join(root, 'sub-source');
  mkdirSync(subSrc);
  git(subSrc, 'init', '-q');
  const fixture = ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com'];
  writeFileSync(join(subSrc, 'a.txt'), 'one\n');
  git(subSrc, 'add', '.');
  git(subSrc, ...fixture, 'commit', '-qm', 'one');
  const subBase = git(subSrc, 'symbolic-ref', '--short', 'HEAD');
  git(subSrc, 'switch', '-qc', 'next');
  writeFileSync(join(subSrc, 'a.txt'), 'one\ntwo\n');
  git(subSrc, ...fixture, 'commit', '-qam', 'two');
  git(subSrc, 'switch', '-q', subBase);
  const shared = target => execFileSync('git', ['clone', '-q', '--shared', subSrc, target], { cwd: root });
  writeFileSync(join(main, '.gitmodules'), '[submodule "vendor/sub"]\n path = vendor/sub\n url = offline\n');
  git(main, 'add', '.gitmodules');
  git(main, 'update-index', '--add', '--cacheinfo', `160000,${git(subSrc, 'rev-parse', 'HEAD')},vendor/sub`);
  shared(join(main, 'vendor/sub'));
  git(main, ...fixture, 'commit', '-qm', 'shared submodule');
  const subWt = join(base, `${repo}-sub`), subSub = join(subWt, 'vendor/sub');
  git(main, 'worktree', 'add', '-q', '-b', 'sub-task', subWt);
  shared(subSub);
  const subSnapshot = await verify.execute({ root, mode: 'snapshot', repos: [repo] }, session('sub'));
  const subCheck = () => verify.execute({ root, mode: 'check', baseline: subSnapshot.baseline, worktrees: [subWt] }, session('sub'));
  const clean = await subCheck();
  assert.equal(clean.ok, true, clean.report);
  assert.doesNotMatch(clean.report, /\[CROSS\]/);
  const expectOnly = async label => {
    const result = await subCheck();
    assert.equal(result.ok, true, `${label}: ${result.report}`);
    assert.doesNotMatch(result.report, /\[CROSS\]/, label);
    assert.match(result.report, /\[EXPECT\]/, label);
    assert.match(result.report, /"vendor\/sub"/, label);
  };
  git(subSub, 'checkout', '-q', 'origin/next');
  await expectOnly('pointer change');
  git(subSub, 'checkout', '-q', subBase);
  writeFileSync(join(subSub, 'untracked.txt'), 'new\n');
  await expectOnly('untracked only');
  rmSync(join(subSub, 'untracked.txt'));
  writeFileSync(join(subSub, 'a.txt'), 'dirty\n');
  await expectOnly('dirty only');
  git(main, 'config', 'submodule.vendor/sub.ignore', 'all');
  await expectOnly('ignore=all');
  writeFileSync(join(main, 'vendor/sub/a.txt'), 'main dirty\n');
  const crossed = await subCheck();
  assert.equal(crossed.ok, false, crossed.report);
  assert.match(crossed.report, /\[CROSS\].*Demo-iOS/);
  git(join(main, 'vendor/sub'), 'checkout', '--', 'a.txt');
  const restored = await subCheck();
  assert.equal(restored.ok, true, restored.report);
  assert.doesNotMatch(restored.report, /\[CROSS\]/);
  console.log('PASS flat layout, dispatch, parallel isolation, contention, recovery, manual, legacy and Git ownership');
} finally { rmSync(root, { recursive: true, force: true }); }
