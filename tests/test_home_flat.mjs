import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, mkdirSync, readFileSync, writeFileSync, existsSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { __internals } from '../dsh-market/ghost-home-repo/index.mjs';
import { locateIssue } from '../dsh-market/ghost-home-repo/skills/home-repo-coordinate/scripts/worktree.mjs';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'home-flat-')));
const script = fileURLToPath(new URL('../dsh-market/ghost-home-repo/skills/home-repo-coordinate/scripts/new-worktree.sh', import.meta.url));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const repo = 'Demo-iOS', main = join(root, repo), base = join(root, 'worktrees');
const ctx = join(base, '_ctx');
const checkout = slug => join(base, `${repo}-${slug}`);
const session = id => ({ agent: { session: { header: { id, cwd: root } } } });
let active, fail = false;
const tool = __internals.workAssignTool({ get: key => key === 'subagents' && ({
  async startActivation({ cwd }) {
    if (fail) throw new Error('activation failed');
    assert.equal(cwd, realpathSync(cwd));
    return { name: 'child', result: active?.promise };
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
  console.log('PASS flat layout, dispatch, contention, recovery, manual, legacy and Git ownership');
} finally { rmSync(root, { recursive: true, force: true }); }
