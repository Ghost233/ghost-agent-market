// dsh-ghost-home-repo 子仓库 skill 发现 Provider 冒烟测试。
// 由 .github/workflows/release-dsh-home-repo.yml 在 validate 阶段执行。
import assert from 'node:assert/strict';
import { realpathSync, mkdtempSync, mkdirSync, rmSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { gunzipSync } from 'node:zlib';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'homerepo-test-')));
process.once('exit', () => rmSync(root, {recursive:true,force:true}));

// Keep the global fixture distinct from every repository-local identity.
const globalGit = join(root, "gitconfig");
writeFileSync(globalGit, "[user]\n  name = Global Fixture\n  email = global@example.test\n");
process.env.GIT_CONFIG_GLOBAL = globalGit;
process.env.GIT_CONFIG_NOSYSTEM = "1";

// 仓库 A：.agents/skills/deploy-release
mkdirSync(join(root, 'GhostNexus', '.agents', 'skills', 'deploy-release'), { recursive: true });
writeFileSync(join(root, 'GhostNexus', '.agents', 'skills', 'deploy-release', 'SKILL.md'),
  '---\nname: deploy-release\ndescription: 发布 Nexus 到生产环境\n---\n\n步骤一\n');
// 仓库 B：.dsh/skills/deploy-release（同名 skill，靠前缀区分）
mkdirSync(join(root, 'GhostModelDeck', '.dsh', 'skills', 'deploy-release'), { recursive: true });
writeFileSync(join(root, 'GhostModelDeck', '.dsh', 'skills', 'deploy-release', 'SKILL.md'),
  '---\nname: deploy-release\ndescription: 打包并发布 ModelDeck\n---\n\n步骤 X\n');
// 仓库 C：特殊字符目录名（归一化：Ghost你好123-Codex!@#Sentinel → ghost-codexsentinel）
mkdirSync(join(root, 'Ghost你好123-Codex!@#Sentinel', '.agents', 'skills', 'lint'), { recursive: true });
writeFileSync(join(root, 'Ghost你好123-Codex!@#Sentinel', '.agents', 'skills', 'lint', 'SKILL.md'),
  '---\nname: lint\ndescription: 跑 lint\n---\n\nlint 正文\n');
// 应被跳过：worktrees、node_modules、隐藏目录
for (const bad of ['GhostNexus.worktrees/fix-1', 'node_modules/pkg', '.hidden']) {
  mkdirSync(join(root, bad, '.agents', 'skills', 'x'), { recursive: true });
  writeFileSync(join(root, bad, '.agents', 'skills', 'x', 'SKILL.md'), '---\nname: x\ndescription: y\n---\n');
}

const plugin = await import(new URL('../dsh-market/ghost-home-repo/index.mjs', import.meta.url));
let provider;
const ac = new AbortController();
const fakeCtx = {
  skills: { registerProvider(create) { provider = create({ signal: ac.signal, invalidate() {} }); } },
  logger: console,
};
plugin.apply(fakeCtx);

const list = await provider.list({ cwd: root });
const names = list.map((c) => c.name);

// 发现与命名
assert.ok(names.includes('ghostnexus-deploy-release'), '发现 GhostNexus 的 deploy-release');
assert.ok(names.includes('ghostmodeldeck-deploy-release'), '发现 GhostModelDeck 的同名 deploy-release');
assert.ok(names.includes('ghost-codexsentinel-lint'), '特殊字符目录名归一化');
// 排除规则
assert.ok(!list.some((c) => c.source !== 'bundled' && (c.name.includes('worktrees') || c.name.endsWith('-x'))), '排除 worktrees/node_modules/隐藏目录');
// 内置 skill 保留
assert.ok(names.includes('home-repo-init') && names.includes('home-repo-coordinate'), '内置 skill 保留');
assert.ok(names.includes('home-repo-run'), '日常入口 skill 注册');
assert.ok(names.includes('home-repo-issue-audit'), 'issue 体检 skill 注册');
assert.ok(names.includes('home-repo-spec-delivery'), '第二层交付模式 skill 注册');
assert.ok(names.includes('home-repo-wrap-up'), '收尾检查 skill 注册');
assert.ok(names.includes('home-repo-cleanup-worktrees'), '任务清理 skill 注册');
assert.equal(list.filter((c) => c.provider === 'ghost-home-repo' && c.source === 'bundled').length, 12, 'catalog 提供 12 个内置 skill');
for (const [name, modelInvocable] of [['gcm-wrap-up', true], ['pr-review-diagrams', true], ['check-pr-review-cf', false], ['development-timeline', false], ['review-development-timeline', true]]) {
  const candidate = list.find(c => c.name === name);
  assert.ok(candidate, `发现 ${name}`);
  const skill = await provider.get(candidate, { cwd: root });
  assert.deepEqual(skill.invocation, { modelInvocable, userInvocable: true });
}
const timelineSkill = await provider.get(list.find(c => c.name === 'development-timeline'), { cwd: root });
assert.match(timelineSkill.content, /review-development-timeline/, '生成时间线后接入复查');
const reviewCandidate = list.find(c => c.name === 'pr-review-diagrams');
const reviewSkill = await provider.get(reviewCandidate, { cwd: root });
const reviewFrontmatter = readFileSync(join(reviewSkill.resourceBase.path, 'SKILL.md'), 'utf8').split('---', 2)[1];
assert.equal(reviewFrontmatter.match(/^description: (.+)$/m)?.[1], reviewCandidate.description, '插件目录和技能文件披露同一个触发条件');
assert.match(reviewCandidate.description, /PR 正文.*创建 PR.*推送新候选前，须先加载本技能/);
assert.match(reviewCandidate.description, /「证据」附可下载的 HTML 归档/);
const cleanupSkill = await provider.get(list.find(c => c.name === 'home-repo-cleanup-worktrees'), { cwd: root });
assert.deepEqual(cleanupSkill.invocation, { modelInvocable: true, userInvocable: true });
const gateChecker = join(cleanupSkill.resourceBase.path, 'scripts/check-gates.mjs');
const gateReport = join(root, 'cleanup-gates.json');
process.env.DSH_SESSION_ID = 'fixture-session';
const planFile = join(root, 'wrap-plan.json');
function scopedPlan(home, repo, issue, path, branch, base = 'main', pr) {
  const head = execFileSync('git', ['-C', path, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  writeFileSync(planFile, JSON.stringify({ sessionId: process.env.DSH_SESSION_ID, tasks: [{ repo, issue, path, branch, head, base, pr }] }));
  return ['--plan', planFile];
}
const cleanReport = { checkedAt: Date.now(), root: realpathSync(root), sessionId: process.env.DSH_SESSION_ID, tasks: [{ repo: 'GhostNexus', issue: 1, branch: 'task', path: join(root,'task'), head: 'a'.repeat(40), base: 'main' }], gates: { 1: [{ sev: 'OK' }], 2: [{ sev: 'OK' }], 3: [{ sev: 'OK' }], 4: [{ sev: 'OK' }], 5: [{ sev: 'OK' }] } };
writeFileSync(planFile, JSON.stringify(cleanReport));
function checkCleanupGates(report) {
  writeFileSync(gateReport, JSON.stringify(report));
  return spawnSync(process.execPath, [gateChecker, gateReport, report.root ?? root, planFile], { encoding: 'utf8' });
}
assert.equal(checkCleanupGates({...cleanReport, sessionId:'other'}).status, 2);
assert.equal(checkCleanupGates({...cleanReport, tasks:[{...cleanReport.tasks[0], branch:'other'}]}).status, 2);
assert.equal(checkCleanupGates(cleanReport).status, 0, '五道闸门全通过才允许进入清理');
for (const sev of ['WARN', 'FAIL']) {
  const report = structuredClone(cleanReport);
  report.gates[3].push({ sev });
  assert.equal(checkCleanupGates(report).status, 1, `${sev} 必须阻止自动清理`);
}
for (const report of [{ ...cleanReport, checkedAt: 1 }, { ...cleanReport, tasks: [] }, { ...cleanReport, gates: { 1: [] } }, { ...cleanReport, gates: { ...cleanReport.gates, 4: [{ sev: 'UNKNOWN' }] } }]) {
  assert.equal(checkCleanupGates(report).status, 2, '缺少任务、闸门或状态未知时不可清理');
}
const wrapSkill = await provider.get(list.find(c => c.name === 'home-repo-wrap-up'), { cwd: root });
assert.match(wrapSkill.content, /home-repo-cleanup-worktrees/);
// 实际 wrap-up 在 issue 未关时可能退出 0 并返回 WARN；清理门禁必须阻止。
for (const format of ['sha1', 'sha256']) {
  const wrapHome = join(root, `wrap-cleanup-${format}`);
  const wrapRepo = join(wrapHome, "FixtureRepo");
  const wrapBin = join(root, `wrap-gh-bin-${format}`);
  mkdirSync(wrapRepo, { recursive: true });
  mkdirSync(wrapBin);
  const fixtureGit = (...args) => execFileSync("git", ["-C", wrapRepo, ...args], { stdio: "ignore" });
  fixtureGit("init", "-q", "-b", "main", `--object-format=${format}`);
  fixtureGit("config", "user.name", "Fixture");
  fixtureGit("config", "user.email", "fixture@example.invalid");
  writeFileSync(join(wrapRepo, "README.md"), "fixture");
  fixtureGit("add", "README.md");
  fixtureGit("commit", "-q", "-m", "fixture");
  fixtureGit("remote", "add", "origin", "https://github.com/example/fixture.git");
  writeFileSync(join(wrapRepo, ".ghswitch"), "TargetAccount\n");
  fixtureGit("config", "core.excludesFile", join(wrapHome, "fixture-ignore"));
  writeFileSync(join(wrapHome, "fixture-ignore"), ".ghswitch\n");
  fixtureGit("update-ref", "refs/remotes/origin/main", "HEAD");
  fixtureGit("update-ref", "refs/remotes/origin/issue/101-example", "HEAD");
  const wrapWorktree = join(wrapHome, "fixture-worktree");
  fixtureGit("worktree", "add", "-q", "-b", "issue/101-example", wrapWorktree);
  const sibling101 = join(wrapHome, 'sibling');
  fixtureGit('worktree', 'add', '-q', '-b', 'issue/101-other', sibling101);
  writeFileSync(join(sibling101,'dirty'), 'outside');
  writeFileSync(join(wrapRepo,'dirty'), 'outside');
  const wrapGhCalls = join(wrapHome, "gh-calls.jsonl");
  const wrapProfile = join(wrapHome, "SessionAccount");
  writeFileSync(join(wrapBin, "gh"), ["#!/usr/bin/env node",
    "require('node:fs').appendFileSync(process.env.WRAP_TEST_GH_CALLS, JSON.stringify({ args: process.argv.slice(2), profile: process.env.GH_CONFIG_DIR }) + '\\n');",
    "if (process.argv[2] === 'pr') {",
    "  const number = Number(process.argv[4]);",
    "  console.log(JSON.stringify({number, state: 'MERGED', headRefName: number === 285 ? 'issue/101-example' : 'integration', baseRefName: number === 285 ? 'release' : 'test', headRefOid: process.env.FIXTURE_HEAD}));",
    "} else console.log(JSON.stringify({number: 101, state: process.env.WRAP_TEST_ISSUE, title: 'fixture'}));", ""].join("\n"), { mode: 0o700 });
  const cleanupWrapScript = join(wrapSkill.resourceBase.path, "scripts/wrap-up.mjs");
  for (const [issueState, expectedGate] of [["OPEN", 1], ["CLOSED", 0]]) {
    const result = spawnSync(process.execPath, [cleanupWrapScript, "--root", wrapHome, ...scopedPlan(wrapHome, 'FixtureRepo', 101, wrapWorktree, 'issue/101-example'), "--json"], {
      encoding: "utf8", env: {
        ...process.env, PATH: `${wrapBin}:${process.env.PATH}`, GH_CONFIG_DIR: wrapProfile,
        WRAP_TEST_ISSUE: issueState, WRAP_TEST_GH_CALLS: wrapGhCalls,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(checkCleanupGates(JSON.parse(result.stdout)).status, expectedGate, `真实收尾报告 ${issueState} 的清理门禁`);
  }
  const wrapCalls = readFileSync(wrapGhCalls, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(wrapCalls.length, 2, "每次收尾只查询工单，不额外请求凭据");
  for (const call of wrapCalls) {
    assert.deepEqual(call.args.slice(0, 2), ["issue", "view"]);
    assert.equal(call.profile, wrapProfile, "收尾查询沿用 Bash 注入的账号");
  }
  // 同一工单的两个交付目标，未列出的同号工作树和主检出都带有改动。
  const fixtureHead = execFileSync('git', ['-C', wrapWorktree, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  fixtureGit('update-ref', 'refs/remotes/origin/release', fixtureHead);
  fixtureGit('update-ref', 'refs/remotes/origin/test', fixtureHead);
  const deliveries = [
    { repo: 'FixtureRepo', issue: 101, path: wrapWorktree, branch: 'issue/101-example', head: fixtureHead, base: 'release', pr: 285 },
    { repo: 'FixtureRepo', issue: 101, branch: 'integration', head: fixtureHead, base: 'test', pr: 268 },
  ];
  const savePlan = (tasks, sessionId = process.env.DSH_SESSION_ID) => writeFileSync(planFile, JSON.stringify({sessionId, tasks}));
  const verifyScope = (...args) => spawnSync(process.execPath, [cleanupWrapScript, '--root', wrapHome, '--json', ...args], {
    encoding: 'utf8', env: {...process.env, FIXTURE_HEAD: fixtureHead, PATH: `${wrapBin}:${process.env.PATH}`, WRAP_TEST_GH_CALLS: wrapGhCalls, WRAP_TEST_ISSUE: 'CLOSED'},
  });
  savePlan(deliveries, 'foreign');
  assert.equal(verifyScope('--plan', planFile).status, 2);
  const legacy = verifyScope('--issues', 'FixtureRepo#101', '--fetch');
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.equal(JSON.parse(legacy.stdout).gates[5][0].sev, 'WARN');
  assert.doesNotMatch(legacy.stdout, /101-other|101-example/);
  savePlan(deliveries);
  const mixed = verifyScope('--plan', planFile);
  assert.equal(mixed.status, 0, mixed.stderr);
  assert.equal(checkCleanupGates(JSON.parse(mixed.stdout)).status, 0);
  assert.deepEqual(readFileSync(wrapGhCalls, 'utf8').trim().split('\n').slice(2).map(line => JSON.parse(line).args.slice(0,3)), [
    ['issue','view','101'], ['issue','view','101'], ['pr','view','285'], ['pr','view','268'],
  ]);
  writeFileSync(wrapGhCalls, '');
  savePlan([{...deliveries[0], issue: undefined}, {...deliveries[1], issue: null}]);
  const noIssue = verifyScope('--plan', planFile);
  assert.equal(noIssue.status, 0, noIssue.stderr);
  const report = JSON.parse(noIssue.stdout);
  assert.deepEqual(report.gates[4].map(row => row.text), deliveries.map(task => `FixtureRepo ${task.branch} Issue：没有`));
  assert.equal(report.gates[5][0].sev, 'OK');
  assert.equal(checkCleanupGates(report).status, 2, '无工单的报告不扩大自动清理权限');
  assert.deepEqual(readFileSync(wrapGhCalls, 'utf8').trim().split('\n').map(line => JSON.parse(line).args.slice(0,3)), [
    ['pr','view','285'], ['pr','view','268'],
  ]);
  savePlan([{...deliveries[0], issue: 0}]);
  assert.equal(verifyScope('--plan', planFile).status, 2);
  savePlan([{...deliveries[0], base:'test'}]);
  assert.equal(verifyScope('--plan', planFile).status, 2);
  savePlan([{...deliveries[0], head:'0'.repeat(fixtureHead.length)}]);
  assert.equal(verifyScope('--plan', planFile).status, 2);
  for (const head of [fixtureHead.slice(1), 'a'.repeat(48), [fixtureHead]]) {
    const tasks = [{...deliveries[0], head}];
    savePlan(tasks);
    assert.equal(verifyScope('--plan', planFile).status, 2);
    assert.equal(checkCleanupGates({...cleanReport, tasks}).status, 2);
  }
}

const reviewTemplates = join(reviewSkill.resourceBase.path, 'templates');
assert.deepEqual(readFileSync(join(reviewTemplates, 'managed-process.mjs')),readFileSync(new URL('../dsh-market/ghost-home-repo/skills/home-repo-coordinate/scripts/managed-process.mjs', import.meta.url)), '独立审查图技能的进程执行器应与协调插件同源');
const reviewIndex = readFileSync(join(reviewTemplates, 'index.html'), 'utf8');
const embeds = [...reviewIndex.matchAll(/data-archify="([^"]+)"/g)].map(m => m[1]);
assert.deepEqual(embeds, ['registration-diff.html'], '示例只嵌入一张变化图');
const example = JSON.parse(readFileSync(join(reviewTemplates, 'review.workflow.json'), 'utf8'));
for (const label of ['改前', '目标', '实际']) {
  assert.ok(example.edges.some(edge => edge.label === label), `变化图展示${label}`);
}
const reviewFixture = join(root, 'review-archive');
mkdirSync(reviewFixture);
writeFileSync(join(reviewFixture, embeds[0]), '<!doctype html><title>变化图</title>');
const packedReview = join(reviewFixture, 'review.html');
execFileSync(process.execPath, [join(reviewTemplates, 'pack-review.mjs'), join(reviewTemplates, 'index.html'), reviewFixture, packedReview]);
const packed = readFileSync(packedReview, 'utf8');
const payload = packed.split('<script type="application/json" id="archify-payload">')[1]?.split('</script>')[0];
assert.ok(payload, '单文件包含图表数据');
const bundledHtml = JSON.parse(payload)[embeds[0]];
assert.equal(gunzipSync(Buffer.from(bundledHtml, 'base64')).toString(), '<!doctype html><title>变化图</title>');
// 描述带仓库标签，rank 区分 .dsh/.agents
const nexus = list.find((c) => c.name === 'ghostnexus-deploy-release');
assert.equal(nexus.description, '[GhostNexus] 发布 Nexus 到生产环境');
assert.equal(nexus.rank, 250);
const deck = list.find((c) => c.name === 'ghostmodeldeck-deploy-release');
assert.equal(deck.rank, 150);
// get() 懒加载正文（去掉 frontmatter）
const def = await provider.get(nexus, { cwd: root });
assert.ok(def.content.includes('步骤一'));
assert.ok(!def.content.includes('---'));

const deliveryCandidate = list.find(c => c.name === 'home-repo-spec-delivery');
const delivery = await provider.get(deliveryCandidate, { cwd: root });
assert.ok(delivery.content.includes('skill({ name: "spec-delivery" })'));
const bundledDelivery = readFileSync(join(delivery.resourceBase.path, 'references/spec-delivery.md'));
const sharedDelivery = readFileSync(new URL('../dsh-market/skills/spec-delivery/SKILL.md', import.meta.url));
assert.deepEqual(bundledDelivery, sharedDelivery, 'Home Repo 随包流程必须与 spec-delivery 源一致');
assert.match(delivery.content, /references\/simplify-design\.md/);
const bundledSimplify = readFileSync(join(delivery.resourceBase.path, 'references/simplify-design.md'));
const sharedSimplify = readFileSync(new URL('../dsh-market/skills/simplify-design/SKILL.md', import.meta.url));
assert.deepEqual(bundledSimplify, sharedSimplify, 'Home Repo 随包简化正文必须与 simplify-design 源一致');

// ---------- Home Repo 模式提示（system prompt runtime context） ----------
const { homeModeText, workVerifyTool, workIssueTool, workAssignTool, buildBrief, buildTaskBrief } = plugin.__internals;
writeFileSync(join(root, '.dsh-home-repo'), '{"kind":"home-repo","version":1}\n');

const coordAgent = { session: { header: { cwd: root, delegationDepth: 0 } } };
const ON = { announceMode: true };
// 默认关闭：必须被明确开启才注入
assert.equal(homeModeText(coordAgent, {}), '', '默认不注入模式提示');
assert.equal(homeModeText(coordAgent, { announceMode: false }), '', '显式关闭也不注入');
assert.equal(homeModeText(coordAgent, { announceMode: 'true' }), '', '非布尔真值不算开启');
const coordText = homeModeText(coordAgent, ON);
assert.ok(coordText.includes('Home Repo 模式：协调者'), '协调者能看到模式块');
assert.ok(coordText.includes('work_issue'), '模式块讲清 issue 归属');
assert.ok(coordText.includes('.dsh-home-repo'), '模式块点名标记文件');

const execAgent = { session: { header: { cwd: join(root, 'worktrees', 'repoX', '1-a'), delegationDepth: 2 } } };
const execText = homeModeText(execAgent, ON);
assert.ok(execText.includes('第 3 层执行者'), '层号按持久化的 delegationDepth 推导');
assert.ok(execText.includes('只在自己的 worktree 内写入'), '执行者能看到写入边界');

// 框架外不注入：普通会话不能被污染
assert.equal(homeModeText({ session: { header: { cwd: tmpdir(), delegationDepth: 0 } } }, ON), '', '框架外不注入');
assert.equal(homeModeText(undefined, ON), '', '没有 agent 时返回空串');

// 分层模型写进提示，留空的层显示「继承父会话」
const tierText = homeModeText(coordAgent, { ...ON, tier2Provider: 'magpie', tier2Model: 'codex/gpt-6.2-sol' });
assert.ok(tierText.includes('magpie/codex/gpt-6.2-sol'), '模式块带上第二层模型');
assert.ok(tierText.includes('第三层（实际执行）: 继承父会话'), '留空层显示继承');

// ---------- work_assign 的执行纪律注入 ----------
const brief = buildBrief({
  repo: 'GhostNexus', issue: 12, title: '标题', body: '正文内容',
  worktree: '/wt', branch: 'issue/12-x', mainCheckout: '/main',
  instructions: '按 TDD 先写失败测试。',
});
assert.ok(brief.includes('执行纪律（调用方指定'), 'instructions 注入派单 prompt');
assert.ok(brief.includes('按 TDD 先写失败测试。'), '纪律原文保留');
assert.ok(brief.indexOf('正文内容') < brief.indexOf('执行纪律'), '纪律排在 issue 正文之后');
assert.ok(brief.indexOf('执行纪律') < brief.indexOf('边界：'), '纪律排在边界说明之前');
const bare = buildBrief({ repo: 'r', issue: 1, title: 't', body: 'b', worktree: 'w', branch: 'br', mainCheckout: 'm' });
assert.ok(!bare.includes('执行纪律'), '没给 instructions 时不插空小节');

// ---------- work_issue：issue 归属机械化 ----------
const issueTool = workIssueTool({});
const shellExec = { agent: { session: { header: { cwd: root } } } };

let created = await issueTool.execute({ repo: '.', title: 'x' }, shellExec);
assert.equal(created.ok, false, '拒绝把子仓库 issue 建在 Home Repo');
assert.ok(created.error.includes('不能建在 Home Repo'), '错误信息说明归属');

execFileSync('git', ['init', '-q', join(root, 'GhostNexus')]);
execFileSync('git', ['-C', join(root, 'GhostNexus'), 'remote', 'add', 'origin', 'https://github.com/Ghost233/GhostNexus.git']);
created = await issueTool.execute({ repo: 'GhostNexus', title: '演示', body: '正文', dryRun: true }, shellExec);
assert.equal(created.ok, true, 'dryRun 不联网也不建 issue');
assert.equal(created.repo, 'Ghost233/GhostNexus', '解析出子仓库的 owner/repo');
assert.ok(created.body.includes('正文'), '正文原样保留');

// ---------- work_verify：一波并行时按多个 worktree 核验 ----------
const repoDir = join(root, 'GhostNexus');
writeFileSync(join(repoDir, 'README.md'), '# demo\n');
const gitIdent = ['-c', 'user.name=CI', '-c', 'user.email=ci@example.com'];
execFileSync('git', ['-C', repoDir, 'add', 'README.md']);
execFileSync('git', ['-C', repoDir, ...gitIdent, 'commit', '-qm', 'init']);
const wtA = join(root, 'worktrees', 'GhostNexus', '1-a');
const wtB = join(root, 'worktrees', 'GhostNexus', '2-b');
execFileSync('git', ['-C', repoDir, 'worktree', 'add', '-q', wtA, '-b', 'issue/1-a']);
execFileSync('git', ['-C', repoDir, 'worktree', 'add', '-q', wtB, '-b', 'issue/2-b']);

// ---------- apply()：通过实际注册的 systemPrompt 文本核对角色和 PR 交付提示 ----------
function registerPrompt(config) {
  let registered;
  plugin.apply({
    skills: { registerProvider() {} },
    tools: { register() {} },
    inject(services, install) {
      if (!services.includes('systemPrompt')) return;
      install({
        effect: (fn) => fn(),
        systemPrompt: { context: (contribution) => { registered = contribution; return () => {}; } },
      });
    },
  }, config);
  return registered;
}
const registered = registerPrompt({ announceMode: false });
assert.ok(registered, 'apply() 注册了 systemPrompt runtime context');
assert.equal(registered.name, 'ghost-home-repo:mode', 'context 名字稳定（重复注册会冲突）');
assert.equal(typeof registered.text, 'function', '文本按 agent 动态生成');
const prSkillCall = 'skill({ name: "pr-review-diagrams" })';
const prText = registered.text({ agent: coordAgent });
assert.ok(prText.includes(prSkillCall), '根会话关闭模式说明时仍会收到 PR 交付提示');
assert.doesNotMatch(prText, /模式：协调者/);
assert.match(prText, /编写 PR 正文、创建 PR 或推送新候选前/);
for (const cwd of [repoDir, wtA]) {
  const agent = { session: { header: { cwd, delegationDepth: 0 } } };
  assert.ok(registered.text({ agent }).includes(prSkillCall), '子仓库和 worktree 的独立根会话也能收到提示');
}
const outsideAgent = { session: { header: { cwd: tmpdir(), delegationDepth: 0 } } };
assert.equal(registered.text({ agent: execAgent }), '', '派单执行者不负责 PR');
assert.equal(registered.text({ agent: outsideAgent }), '', '框架外会话无 PR 提示');
assert.equal(registerPrompt({ activation: 'always' }).text({ agent: outsideAgent }), '', '全局协调模式不扩大 PR 提示范围');
assert.equal(registerPrompt({ activation: 'never' }).text({ agent: coordAgent }), '', '停用 Home Repo 时关闭 PR 提示');

const announced = registerPrompt(ON);
assert.ok(announced, '开启后仍注册同一个 context');
assert.ok(announced.text({ agent: coordAgent }).includes('协调者'), '开启后协调者拿到模式块');
assert.ok(announced.text({ agent: coordAgent }).includes(prSkillCall));
assert.match(announced.text({ agent: coordAgent }), /同仓库独立任务默认并行/);
for (const skill of ['home-repo-run', 'home-repo-coordinate', 'development-timeline', 'review-development-timeline']) {
  const guide = readFileSync(new URL(`../dsh-market/ghost-home-repo/skills/${skill}/SKILL.md`, import.meta.url), 'utf8');
  assert.match(guide, /同仓库.*(?:并行|同波)/, skill);
  assert.doesNotMatch(guide, /同一仓库(?:的任务)?(?:\*\*)?串行|review 也串/, skill);
}
const announcedExecText = announced.text({ agent: execAgent });
assert.ok(announcedExecText.includes('第 3 层执行者'), '开启后子代理拿到执行者块');
assert.ok(!announcedExecText.includes(prSkillCall));
assert.equal(announced.text({ agent: outsideAgent }), '', '框架外仍为空串');

const verify = workVerifyTool();
let report = await verify.execute({ mode: 'snapshot', root }, shellExec);
const baseline = report.baseline;
assert.equal(report.ok, true, '基线记录成功: ' + report.report);

// 两个同仓库 worktree 各自产生改动，模拟并行会话的独立任务
writeFileSync(join(wtA, 'a.txt'), 'A\n');
writeFileSync(join(wtB, 'b.txt'), 'B\n');

// 只核验本批预期 worktree：其他会话的 worktree 不进范围，也不算 CROSS
report = await verify.execute({ mode: 'check', root, baseline, worktree: wtA }, shellExec);
assert.equal(report.ok, true, '其他会话的 worktree 有改动也不影响本批: ' + report.report);
assert.ok(report.report.includes('[EXPECT]') && report.report.includes(wtA), '本批预期 worktree 仍被核验');
assert.ok(!report.report.includes('CROSS'), '其他会话的 worktree 不算越界');
assert.ok(!report.report.includes(wtB), '核验报告不包含其他会话的 worktree');

// 传数组：本批两个预期 worktree 都纳入核验
report = await verify.execute({ mode: 'check', root, baseline, worktrees: [wtA, wtB] }, shellExec);
assert.equal(report.ok, true, '多 worktree 核验通过: ' + report.report);
assert.ok(!report.report.includes('CROSS'), '没有越界项');
assert.equal((report.report.match(/\[EXPECT\]/g) ?? []).length, 2, '两个 worktree 都是 EXPECT');
assert.ok(report.report.includes(wtA) && report.report.includes(wtB));

// 相关仓库的主检出仍属于本批边界：改动它必须报 CROSS
writeFileSync(join(repoDir, 'main-checkout-leak.txt'), 'leak\n');
report = await verify.execute({ mode: 'check', root, baseline, worktree: wtA }, shellExec);
assert.equal(report.ok, false, '相关仓库主检出变动仍判越界');
assert.match(report.report, /\[CROSS\].*GhostNexus/, '越界项指向相关主检出');
rmSync(join(repoDir, 'main-checkout-leak.txt'));

// 不给预期 worktree 时拒绝退化成全仓扫描
report = await verify.execute({ mode: 'check', root, baseline }, shellExec);
assert.equal(report.ok, false, '没有预期 worktree 的 check 必须失败');
assert.match(report.report, /至少需要一个预期 worktree/, '错误说明为什么不能全仓扫描');

// ---------- issue 体检脚本（离线 inventory 模式） ----------
const auditScript = fileURLToPath(new URL('../dsh-market/ghost-home-repo/skills/home-repo-issue-audit/scripts/audit-issues.mjs', import.meta.url));
writeFileSync(join(root, 'inventory.json'), JSON.stringify({
  homeSlug: 'Ghost233/Ghost233HomeRepo',
  repos: { GhostNexus: 'Ghost233/GhostNexus' },
  issues: {
    GhostNexus: {
      '12': { title: 'VPN 抖动', body: '关联 Home Repo 总 issue #9\n\n## 验收\n- 重连 < 2s' },
      '14': { title: '缺规范', body: '随便写点' },
    },
  },
  homeIssues: { '9': { title: '总 issue' }, '13': { title: '建错地方的总 issue' } },
}));

const runAudit = (spec) => {
  try {
    const stdout = execFileSync(process.execPath, [auditScript, '--issues', spec, '--inventory', join(root, 'inventory.json')], { encoding: 'utf8' });
    return { code: 0, stdout };
  } catch (error) {
    return { code: error.status, stdout: String(error.stdout ?? '') };
  }
};

const clean = runAudit('GhostNexus#12');
assert.equal(clean.code, 0, '规范 issue 体检通过: ' + clean.stdout);
assert.ok(clean.stdout.includes('OK'), '规范 issue 判 OK');

const dirty = runAudit('GhostNexus#13,GhostNexus#99,GhostNexus#14');
assert.equal(dirty.code, 1, '有错误时退出码为 1');
assert.ok(dirty.stdout.includes('MISPLACED'), '建在 Home Repo 的号判 MISPLACED');
assert.ok(dirty.stdout.includes('MISSING'), '两边都没有的号判 MISSING');
assert.ok(dirty.stdout.includes('NO-ACCEPT'), '缺验收标准判 NO-ACCEPT');

// ---------- work_assign：task 模式（第二层派第三层）----------
const taskBrief = buildTaskBrief({ repo: 'GhostNexus', task: '写测试', worktree: '/wt', branch: 'task/x', mainCheckout: '/main', shared: true, instructions: '先写失败测试。' });
assert.ok(taskBrief.includes('写测试'), '任务文本进入 prompt');
assert.ok(taskBrief.includes('共享 worktree'), '共享模式写明边界');
assert.ok(!taskBrief.includes('git rev-parse --abbrev-ref HEAD'), '共享模式不检查分支');
assert.ok(taskBrief.includes('先写失败测试。'), '纪律同样注入 task 模式');

const activations = [];
const assignTool = workAssignTool(
  { get: (name) => (name === 'subagents' ? { startActivation: async (opts) => { activations.push(opts); return { name: opts.name ?? 'child' }; } } : undefined) },
  { activation: 'always', tier2Provider: 'p2', tier2Model: 'm2', tier3Provider: 'p3', tier3Model: 'm3' },
);
const l2dir = join(root, 'worktrees', 'GhostNexus', '12-a');
execFileSync('git', ['-C', repoDir, 'worktree', 'add', '-q', l2dir, '-b', 'issue/12-real']);
const l2exec = { agent: { session: { header: { cwd: l2dir, delegationDepth: 1 } } } };

let assigned = await assignTool.execute({ repo: 'GhostNexus', task: '写测试', shareWorktree: true, name: 'task-a', root }, l2exec);
assert.equal(assigned.ok, true, '第二层能派内联任务: ' + JSON.stringify(assigned));
assert.equal(activations[0].cwd, l2dir, '共享 worktree：cwd 等于调用方目录');
assert.equal(assigned.branch, 'issue/12-real', '回执使用实际分支，而不是推导的 task/subtask');
assert.ok(assignTool.output.render({}, assigned)[0].text.includes('branch: issue/12-real'));
assert.ok(assignTool.output.render({}, assigned)[0].text.includes('未新建分支'));
assert.ok(activations[0].prompt[0].text.includes('issue/12-real'), '派单正文也显示实际分支');
assert.deepEqual(activations[0].agentOptions, { provider: 'p3', model: 'm3' }, '第二层的子代理走第三层模型');

assigned = await assignTool.execute({ repo: 'GhostNexus', shareWorktree: true, root }, l2exec);
assert.equal(assigned.ok, false, '既无 issue 也无 task 必须报错');
assert.ok(assigned.error.includes('issue'), '错误信息指明要 issue 或 task');

assigned = await assignTool.execute({ repo: 'GhostNexus', task: 'x', root }, l2exec);
assert.equal(assigned.ok, false, '内联任务不共享 worktree 时必须给 slug');
assert.ok(assigned.error.includes('slug'));

const rootExec = { agent: { session: { header: { cwd: join(root, 'GhostNexus'), delegationDepth: 0 } } } };
assigned = await assignTool.execute({ repo: 'GhostNexus', task: 'x', shareWorktree: true, root }, rootExec);
assert.equal(assigned.ok, false, '主 checkout 不能共享 worktree');

// 回归：真实宿主里子代理的 header.cwd 是父会话 workspace（Home Repo 根），
// worktree 只存在于 workingDirectory 服务。只读 header 会把合法共享误判成"在 Home Repo 根"。
const wdActivations = [];
const wdTool = workAssignTool(
  {
    get: (name) => (name === 'subagents'
      ? { startActivation: async (opts) => { wdActivations.push(opts); return { name: opts.name ?? 'child' }; } }
      : name === 'workingDirectory'
        ? { ensure: async (owner) => (owner === realL2 ? l2dir : root) }
        : undefined),
  },
  { activation: 'always', tier2Provider: 'p2', tier2Model: 'm2', tier3Provider: 'p3', tier3Model: 'm3' },
);
const realL2 = { session: { header: { cwd: root, delegationDepth: 1 } } };
assigned = await wdTool.execute({ repo: 'GhostNexus', task: '写测试', shareWorktree: true, name: 'task-wd', root }, { agent: realL2 });
assert.equal(assigned.ok, true, 'header.cwd 是根时仍认 workingDirectory 里的 worktree: ' + JSON.stringify(assigned));
assert.equal(wdActivations[0].cwd, l2dir, '共享目录取 workingDirectory 的真实 worktree');
assert.equal(assigned.branch, 'issue/12-real');
const detachedDir = join(root, 'worktrees', 'GhostNexus', 'detached');
execFileSync('git', ['-C', repoDir, 'worktree', 'add', '-q', '--detach', detachedDir]);
const detached = await assignTool.execute({ repo: 'GhostNexus', task: '只读审查', shareWorktree: true, root },
  { agent: { session: { header: { cwd: detachedDir, delegationDepth: 1 } } } });
assert.equal(detached.ok, true);
assert.equal(detached.branch, 'HEAD (detached)', '无分支时要明确标识 detached HEAD');
const invalidDir = join(root, 'worktrees', 'GhostNexus', 'not-a-checkout');
mkdirSync(invalidDir, { recursive: true });
const beforeInvalid = activations.length;
const invalid = await assignTool.execute({ repo: 'GhostNexus', task: '不应启动', shareWorktree: true, root },
  { agent: { session: { header: { cwd: invalidDir, delegationDepth: 1 } } } });
assert.equal(invalid.ok, false);
assert.equal(activations.length, beforeInvalid, '无法读取 Git 工作区状态时不派单');
assert.deepEqual(wdActivations[0].agentOptions, { provider: 'p3', model: 'm3' }, '深度仍按 header 的 delegationDepth 走第三层');

const wdRootExec = { agent: { session: { header: { cwd: root, delegationDepth: 0 } } } };
assigned = await wdTool.execute({ repo: 'GhostNexus', task: 'x', shareWorktree: true, root }, wdRootExec);
assert.equal(assigned.ok, false, '根会话即使 header.cwd 与 workingDirectory 同值也不能共享');

// ---------- work_assign：分层推理强度（reasoningEffort） ----------
function recordingAssign(config) {
  const calls = [];
  const tool = workAssignTool(
    {
      get: (name) => (name === 'subagents'
        ? { startActivation: async (opts) => { calls.push(opts); return { name: opts.name ?? 'child' }; } }
        : name === 'workingDirectory'
          ? { ensure: async (owner) => (owner === realL2 ? l2dir : root) }
          : undefined),
    },
    { activation: 'always', ...config },
  );
  const lastOptions = () => calls[calls.length - 1]?.agentOptions;
  const dispatchL2 = (slug, extra = {}) => tool.execute({ repo: 'GhostNexus', task: `L2 ${slug}`, slug, root, ...extra }, rootExec);
  const dispatchL3 = (extra = {}) => tool.execute({ repo: 'GhostNexus', task: 'L3 任务', shareWorktree: true, root, ...extra }, { agent: realL2 });
  return { lastOptions, dispatchL2, dispatchL3 };
}

const tierEffort = recordingAssign({
  tier2Provider: 'p2', tier2Model: 'm2', tier2ReasoningEffort: 'deep',
  tier3Provider: 'p3', tier3Model: 'm3', tier3ReasoningEffort: 'max',
});
let effortAssign = await tierEffort.dispatchL2('bound-l2');
assert.equal(effortAssign.ok, true, '根会话能派第二层任务: ' + JSON.stringify(effortAssign));
assert.deepEqual(tierEffort.lastOptions(), { provider: 'p2', model: 'm2', reasoningEffort: 'deep' }, '第二层读取 tier2ReasoningEffort 并传给 agentOptions');
effortAssign = await tierEffort.dispatchL3();
assert.equal(effortAssign.ok, true, '第二层能派第三层任务: ' + JSON.stringify(effortAssign));
assert.deepEqual(tierEffort.lastOptions(), { provider: 'p3', model: 'm3', reasoningEffort: 'max' }, '第三层读取 tier3ReasoningEffort 并传给 agentOptions');

// 旧配置没有推理强度字段时保持 { provider, model }，不补 undefined 或空串。
const legacyEffort = recordingAssign({ tier2Provider: 'p2', tier2Model: 'm2', tier3Provider: 'p3', tier3Model: 'm3' });
assert.equal((await legacyEffort.dispatchL2('legacy-l2')).ok, true);
assert.deepEqual(legacyEffort.lastOptions(), { provider: 'p2', model: 'm2' }, '旧配置第二层省略 reasoningEffort');
assert.equal((await legacyEffort.dispatchL3()).ok, true);
assert.deepEqual(legacyEffort.lastOptions(), { provider: 'p3', model: 'm3' }, '旧配置第三层省略 reasoningEffort');

// 设置页保存的是 volatile 配置：清空强度交给宿主自动选择；解除模型绑定则整层继承父会话。
const liveTier = {
  tier2Provider: 'p2', tier2Model: 'm2', tier2ReasoningEffort: 'deep',
  tier3Provider: 'p3', tier3Model: 'm3', tier3ReasoningEffort: 'max',
};
const liveEffort = recordingAssign(Object.fromEntries(
  Object.keys(liveTier).map((key) => [key, { get: () => liveTier[key] }]),
));
liveTier.tier2ReasoningEffort = '';
liveTier.tier3ReasoningEffort = '';
assert.equal((await liveEffort.dispatchL2('cleared-l2')).ok, true);
assert.deepEqual(liveEffort.lastOptions(), { provider: 'p2', model: 'm2' }, '清空第二层推理强度后省略 reasoningEffort');
assert.equal((await liveEffort.dispatchL3()).ok, true);
assert.deepEqual(liveEffort.lastOptions(), { provider: 'p3', model: 'm3' }, '清空第三层推理强度后省略 reasoningEffort');

liveTier.tier2Provider = '';
liveTier.tier2Model = '';
liveTier.tier3Provider = '';
liveTier.tier3Model = '';
liveTier.tier3ReasoningEffort = 'max'; // 解除模型绑定后即使残留强度也不下发
assert.equal((await liveEffort.dispatchL2('unbound-l2')).ok, true);
assert.equal(liveEffort.lastOptions(), undefined, '第二层解除模型绑定后继承父会话，不带 agentOptions');
assert.equal((await liveEffort.dispatchL3()).ok, true);
assert.equal(liveEffort.lastOptions(), undefined, '第三层解除模型绑定后继承父会话，不带 agentOptions');

// 解锁分层时调用方自选模型，不套用该层的推理强度。
const adhocEffort = recordingAssign({
  lockModels: false,
  tier2Provider: 'p2', tier2Model: 'm2', tier2ReasoningEffort: 'deep',
  tier3Provider: 'p3', tier3Model: 'm3', tier3ReasoningEffort: 'max',
});
assert.equal((await adhocEffort.dispatchL3({ provider: 'custom', model: 'custom-model' })).ok, true);
assert.deepEqual(adhocEffort.lastOptions(), { provider: 'custom', model: 'custom-model' }, '调用方自选模型时不附带分层 reasoningEffort');


// ---------- wrap-up：五道闸门 ----------
const wrapScript = fileURLToPath(new URL('../dsh-market/ghost-home-repo/skills/home-repo-wrap-up/scripts/wrap-up.mjs', import.meta.url));

/** 造一个只有 git 的小仓库，返回它的目录。 */
const makeRepo = (name, branch = 'main') => {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', branch);
  git('config', 'user.name', 'Ghost233');
  git('config', 'user.email', 'only.yesc@gmail.com');
  writeFileSync(join(dir, 'README.md'), 'x\n');
  git('add', '-A');
  git('commit', '-qm', 'init');
  // 用本地 ref 冒充 origin：脚本只看 refs/remotes/origin/<base>
  git('update-ref', 'refs/remotes/origin/' + branch, 'HEAD');
  return dir;
};

const runWrap = (rootDir, extra = []) => {
  try {
    const stdout = execFileSync(process.execPath, [wrapScript, '--root', rootDir, ...extra], { encoding: 'utf8' });
    return { code: 0, stdout };
  } catch (error) {
    return { code: error.status, stdout: String(error.stdout ?? '') + String(error.stderr ?? '') };
  }
};

// 只查本批任务：不在清单里的仓库即使又脏又没推，也不能进结论
const scopedHome = join(root, 'scoped-home');
mkdirSync(scopedHome, { recursive: true });
const scopedRepo = makeRepo('scoped-home/RepoInScope');
const gitScoped = (...a) => execFileSync('git', ['-C', scopedRepo, ...a], { encoding: 'utf8' }).trim();
const scopedWt = join(root, 'scoped-wt');
gitScoped('worktree', 'add', '-q', scopedWt, '-b', 'issue/11-in-scope');
writeFileSync(join(scopedWt, 'a.txt'), 'a\n');
execFileSync('git', ['-C', scopedWt, 'add', '-A']);
execFileSync('git', ['-C', scopedWt, 'commit', '-qm', 'a']);
const scopedSha = execFileSync('git', ['-C', scopedWt, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
gitScoped('update-ref', 'refs/remotes/origin/issue/11-in-scope', scopedSha);
gitScoped('merge', '-q', '--ff-only', 'issue/11-in-scope');
gitScoped('update-ref', 'refs/remotes/origin/main', 'HEAD');
// 另一个仓库：脏、有未推送分支，但不在清单里
const otherRepo = makeRepo('scoped-home/RepoOutOfScope');
const gitOther = (...a) => execFileSync('git', ['-C', otherRepo, ...a], { encoding: 'utf8' }).trim();
gitOther('worktree', 'add', '-q', join(root, 'other-wt'), '-b', 'issue/99-other');
writeFileSync(join(root, 'other-wt', 'junk.txt'), 'junk\n');
const scopedWrap = runWrap(scopedHome, scopedPlan(scopedHome, 'RepoInScope', 11, scopedWt, 'issue/11-in-scope'));
assert.equal(scopedWrap.code, 0, '本批任务全绿时退出码为 0: ' + scopedWrap.stdout);
assert.ok(scopedWrap.stdout.includes('暂不可归档'), '缺少远端工单状态时不能宣称全绿');
assert.ok(!scopedWrap.stdout.includes('RepoOutOfScope'), '清单外的仓库不进结论（不做全库体检）');
assert.ok(scopedWrap.stdout.includes('本批 1 个任务'), '报告标明只查本批');

// 任务分支未推送、未合并、还有未提交 -> 2/3/5 闸门必须 FAIL
const dirtyHome = join(root, 'dirty-home');
mkdirSync(dirtyHome, { recursive: true });
const dirtyRepo = makeRepo('dirty-home/RepoDirty');
const gitDirty = (...a) => execFileSync('git', ['-C', dirtyRepo, ...a], { encoding: 'utf8' }).trim();
const dirtyWt = join(root, 'dirty-wt');
gitDirty('worktree', 'add', '-q', dirtyWt, '-b', 'issue/7-thing');
writeFileSync(join(dirtyWt, 'work.txt'), 'y\n');
execFileSync('git', ['-C', dirtyWt, 'add', '-A']);
execFileSync('git', ['-C', dirtyWt, 'commit', '-qm', 'work']);
writeFileSync(join(dirtyWt, 'uncommitted.txt'), 'z\n');
const dirtyWrap = runWrap(dirtyHome, scopedPlan(dirtyHome, 'RepoDirty', 7, dirtyWt, 'issue/7-thing'));
assert.equal(dirtyWrap.code, 1, '有未提交/未合并时退出码为 1');
assert.ok(dirtyWrap.stdout.includes('本地未提交改动  [FAIL]'), '未提交闸门 FAIL');
assert.ok(dirtyWrap.stdout.includes('PR 合并状态  [FAIL]'), '未合并闸门 FAIL');
assert.ok(dirtyWrap.stdout.includes('会话归档  [FAIL]'), '有阻塞项时不能归档');

// 已推送并合并的分支 -> 2/5 闸门放行
const mergedHome = join(root, 'merged-home');
mkdirSync(mergedHome, { recursive: true });
const mergedRepo = makeRepo('merged-home/RepoMerged');
const gitMerged = (...a) => execFileSync('git', ['-C', mergedRepo, ...a], { encoding: 'utf8' }).trim();
const mergedWt = join(root, 'merged-wt');
gitMerged('worktree', 'add', '-q', mergedWt, '-b', 'issue/8-done');
writeFileSync(join(mergedWt, 'done.txt'), 'v\n');
execFileSync('git', ['-C', mergedWt, 'add', '-A']);
execFileSync('git', ['-C', mergedWt, 'commit', '-qm', 'done']);
const doneSha = execFileSync('git', ['-C', mergedWt, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
gitMerged('update-ref', 'refs/remotes/origin/issue/8-done', doneSha);
gitMerged('merge', '-q', '--ff-only', 'issue/8-done');
gitMerged('update-ref', 'refs/remotes/origin/main', 'HEAD');
const mergedWrap = runWrap(mergedHome, scopedPlan(mergedHome, 'RepoMerged', 8, mergedWt, 'issue/8-done'));
assert.ok(!mergedWrap.stdout.includes('分支未并入 origin/main'), '已合并分支不再报未合并: ' + mergedWrap.stdout);
assert.ok(mergedWrap.stdout.includes('已并入 origin/main'), '已合并分支判 OK: ' + mergedWrap.stdout);
assert.ok(mergedWrap.stdout.includes('会话归档  [WARN]'), '已合并但工单状态未知时暂不可归档: ' + mergedWrap.stdout);

// 不给清单 -> 直接报错，不允许退化成全库扫描
const noPlan = runWrap(mergedHome);
assert.equal(noPlan.code, 2, '不给清单时退出码为 2');
assert.ok(noPlan.stdout.includes('只查本批任务'), '报错说明为什么不给清单就不跑: ' + noPlan.stdout);

// 工单工具在宿主进程运行，必须把 Station 的会话账号交给实际 gh 子进程。
const accountHome = makeRepo('account-home');
const accountRepo = makeRepo('account-home/FixtureRepo');
execFileSync('git', ['-C', accountHome, 'remote', 'add', 'origin', 'https://github.com/example/home.git']);
execFileSync('git', ['-C', accountRepo, 'remote', 'add', 'origin', 'https://github.com/example/child.git']);
writeFileSync(join(accountHome, '.ghswitch'), 'SessionAccount\n');
writeFileSync(join(accountRepo, '.ghswitch'), 'TargetAccount\n');
const cwdOtherAccount = makeRepo('other-account');
const cwdMissingAccount = makeRepo('missing-account');
const accountBin = join(root, 'account-bin');
const accountLog = join(root, 'account-calls.jsonl');
mkdirSync(accountBin);
writeFileSync(join(accountBin, 'gh'), [
  '#!/usr/bin/env node',
  'const args = process.argv.slice(2);',
  'const profile = process.env.GH_CONFIG_DIR;',
  'const slug = args[args.indexOf("--repo") + 1];',
  'require("node:fs").appendFileSync(process.env.DSH_TEST_GH_CALLS, JSON.stringify({ args, profile }) + "\\n");',
  'if (profile === "Missing") { console.error("gh auth login required"); process.exit(1); }',
  'if (args[0] !== "issue") process.exit(3);',
  'if (args[1] === "create") { console.log("https://github.com/" + slug + "/issues/9"); process.exit(0); }',
  'if (args[2] === "404" && slug === "example/child") { console.error("issue unavailable"); process.exit(1); }',
  'console.log(JSON.stringify({ number: Number(args[2]), title: "Fixture", body: "Fixture body" }));',
  '',
].join('\n'), { mode: 0o700 });
const profilesByCwd = new Map([[accountHome, 'SessionAccount'], [cwdOtherAccount, 'OtherAccount'], [cwdMissingAccount, 'Missing']]);
const accountActivations = [];
const accountCtx = {
  get(name) {
    if (name === 'stationGitHubAccount') return {
      environment(cwd, env) {
        assert.ok(profilesByCwd.has(cwd), `账号必须按发起会话查找，收到 ${cwd}`);
        return { ...env, PATH: `${accountBin}:${env.PATH}`, GH_CONFIG_DIR: profilesByCwd.get(cwd), DSH_TEST_GH_CALLS: accountLog };
      },
    };
    if (name === 'subagents') return {
      async startActivation(opts) { accountActivations.push(opts); return { name: opts.name }; },
    };
  },
};
const accountExec = (cwd) => ({ agent: { session: { header: { cwd } } } });
const accountIssues = workIssueTool(accountCtx);
const accountAssign = workAssignTool(accountCtx, {});
const issueArgs = { root: accountHome, repo: 'FixtureRepo', title: '模拟工单', homeIssue: '6' };
const results = await Promise.all([
  accountIssues.execute(issueArgs, accountExec(accountHome)),
  accountIssues.execute({ ...issueArgs, homeIssue: '7', dryRun: true }, accountExec(cwdOtherAccount)),
]);
assert.deepEqual(results.map((result) => result.ok), [true, true]);
assert.equal(results[0].number, 9);
const missingAccountResult = await accountIssues.execute({ ...issueArgs, homeIssue: '8', dryRun: true }, accountExec(cwdMissingAccount));
assert.equal(missingAccountResult.ok, false);
assert.match(missingAccountResult.error, /gh auth login required/);
const task = { root: accountHome, repo: 'FixtureRepo', issue: '9', slug: 'account', name: 'account-assignment' };
const assignedAccount = await accountAssign.execute(task, accountExec(accountHome));
assert.equal(assignedAccount.ok, true, assignedAccount.error);
assert.equal(assignedAccount.worktree, join(accountHome, 'worktrees', 'FixtureRepo-account'));
assert.equal(accountActivations[0].cwd, assignedAccount.worktree);
assert.match(accountActivations[0].prompt[0].text, /Fixture body/);
const wrongIssue = await accountAssign.execute({ ...task, issue: '404' }, accountExec(accountHome));
assert.equal(wrongIssue.ok, false);
assert.match(wrongIssue.error, /属于 Home Repo/);
const accountCalls = readFileSync(accountLog, 'utf8').trim().split('\n').map(JSON.parse);
const profileForIssue = { 6: 'SessionAccount', 7: 'OtherAccount', 8: 'Missing', 9: 'SessionAccount', 404: 'SessionAccount' };
for (const { args, profile } of accountCalls) {
  assert.equal(args[0], 'issue', '插件直接运行工单命令，无需查询凭据');
  assert.equal(profile, args[1] === 'create' ? 'SessionAccount' : profileForIssue[args[2]]);
}
assert.equal(accountCalls.filter(({ args }) => args[2] === '8').length, 1, '认证失败后不回退宿主账户');
assert.equal(accountCalls.filter(({ args }) => args[2] === '9').length, 1, '派单仅查询一次工单');
assert.equal(accountCalls.filter(({ args }) => args[2] === '404' && args.includes('example/home')).length, 1, '归属提示查询使用同一账号');

// Snapshot uses the initiating Station account before recording the baseline.
{
  const identityHome = makeRepo("identity home");
  const identityRepo = makeRepo("identity home/IdentityRepo");
  const identityGit = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  writeFileSync(join(identityHome, ".dsh-home-repo"), "");
  writeFileSync(join(identityHome, ".ghswitch"), "FixtureAccount\n");
  identityGit(identityHome, "config", "user.name", "Fixture Name");
  identityGit(identityHome, "config", "user.email", "fixture@example.test");
  writeFileSync(join(identityHome, ".git/info/exclude"), "/.ghswitch\n/worktrees/\n");
  identityGit(identityRepo, "config", "--unset", "user.name");
  identityGit(identityRepo, "config", "--unset", "user.email");
  identityGit(identityRepo, "remote", "add", "origin", "https://github.com/example/identity.git");
  assert.match(identityGit(identityRepo, "var", "GIT_AUTHOR_IDENT"), /^Global Fixture <global@example.test> /);
  const identityProfile = join(root, "profile with spaces", "FixtureAccount");
  const identityBin = join(root, "identity-bin");
  mkdirSync(identityProfile, { recursive: true });
  mkdirSync(identityBin);
  writeFileSync(join(identityBin, "gh"), [
    "#!/bin/sh",
    'if test "$1 $2 $3" = "auth git-credential get"; then',
    '  test -z "$GH_TOKEN$GITHUB_TOKEN$GH_DEBUG" || exit 4',
    '  test "${GH_CONFIG_DIR##*/}" = FixtureAccount || exit 5',
    '  printf "username=FixtureAccount\\npassword=fixture-password\\n\\n"',
    '  exit 0',
    "fi",
    'test "$1 $2 $3 $4 $5 $6" = "api --hostname github.com user --jq .login" || exit 3',
    'test -z "$GH_TOKEN$GITHUB_TOKEN$GH_DEBUG" || exit 4',
    'test "${GH_CONFIG_DIR##*/}" = FixtureAccount || exit 5',
    "echo fixtureaccount",
    "",
  ].join("\n"), { mode: 0o700 });
  const identityVerify = workVerifyTool({ get(name) {
    if (name === "stationGitHubAccount") return { environment(cwd, env) {
      assert.equal(cwd, identityHome);
      return { ...env, PATH: `${identityBin}:${env.PATH}`, GH_CONFIG_DIR: identityProfile, GH_TOKEN: "masked" };
    } };
  } });
  const identityExec = { agent: { session: { header: { cwd: identityHome } } } };
  const identitySnapshot = await identityVerify.execute({ mode: "snapshot", repos: ["IdentityRepo"] }, identityExec);
  assert.equal(identitySnapshot.ok, true, identitySnapshot.report);
  assert.equal(identityGit(identityRepo, "config", "--local", "--get", "user.name"), "Fixture Name");
  assert.equal(identityGit(identityRepo, "config", "--local", "--get", "user.email"), "fixture@example.test");
  assert.equal(identityGit(identityRepo, "config", "--local", "--get-urlmatch", "credential.username", "https://github.com/example/identity.git"), "FixtureAccount");
  assert.equal(readFileSync(join(identityRepo, ".ghswitch"), "utf8"), "FixtureAccount\n");
  identityGit(identityRepo, "check-ignore", "--quiet", "--", ".ghswitch");
  const credentials = execFileSync("git", ["-C", identityRepo, "credential", "fill"], {
    input: "protocol=https\nhost=github.com\npath=example/identity.git\n\n",
    encoding: "utf8",
    env: { ...process.env, GH_TOKEN: "unrelated", GH_CONFIG_DIR: "/invalid", GIT_TERMINAL_PROMPT: "0" },
  });
  assert.ok(credentials.split("\n").includes("username=FixtureAccount"), "Git resolved the expected fixture account");
  const noExpected = await identityVerify.execute({ mode: "check", baseline: identitySnapshot.baseline }, identityExec);
  assert.equal(noExpected.ok, false, "没有预期工作树时不能退化成全仓核验");
  assert.match(noExpected.report, /至少需要一个预期 worktree/);

  const identityCheck = (args, cwd = identityHome) => identityVerify.execute(args, { agent: { session: { header: { cwd } } } });
  const existingWorktree = join(identityHome, "worktrees", "identity-check");
  identityGit(identityRepo, "worktree", "add", "-b", "fixture/worktree", existingWorktree);
  const scopedCheck = await identityVerify.execute({ mode: "check", baseline: identitySnapshot.baseline, worktree: existingWorktree }, identityExec);
  assert.equal(scopedCheck.ok, true, scopedCheck.report);
  for (const role of ["AUTHOR", "COMMITTER"]) {
    assert.match(identityGit(existingWorktree, "var", `GIT_${role}_IDENT`), /^Fixture Name <fixture@example.test> /);
  }
  const identityConfig = join(identityRepo, ".git/config");
  for (const scope of ["https://github.com", "https://github.com/example/identity.git"]) {
    const key = `credential.${scope}.helper`;
    const helper = identityGit(identityRepo, "config", "--local", "--get", key);
    identityGit(identityRepo, "config", "--local", "--unset-all", key);
    identityGit(identityRepo, "config", "--local", "--add", key, "");
    identityGit(identityRepo, "config", "--local", "--add", key, helper.replace("!env ", "!/usr/bin/env  "));
  }
  const configured = readFileSync(identityConfig);
  const snapshot = await identityCheck({ mode: "snapshot", repos: ["IdentityRepo", "IdentityRepo"] });
  assert.equal(snapshot.ok, true, snapshot.report);
  assert.deepEqual(readFileSync(identityConfig), configured, "equivalent config is left intact");

  const unlisted = makeRepo("identity home/Unlisted");
  const conflictRepo = makeRepo("identity home/ZConflicting");
  identityGit(unlisted, "config", "--unset", "user.name");
  identityGit(unlisted, "config", "--unset", "user.email");
  const inspectConfig = (repo) => readFileSync(join(repo, ".git/config"));
  const unlistedConfig = inspectConfig(unlisted);
  const conflictConfig = inspectConfig(conflictRepo);
  for (const args of [
    { mode: "snapshot" },
    { mode: "snapshot", repos: [] },
    { mode: "snapshot", repos: ["Unlisted"] },
  ]) {
    const cwd = args.repos?.length ? unlisted : identityHome;
    const result = await identityCheck(args, cwd);
    assert.equal(result.ok, true, result.report);
    assert.deepEqual(inspectConfig(unlisted), unlistedConfig);
  }
  const readonlyBaseline = await identityCheck({ mode: "snapshot" });
  assert.equal(readonlyBaseline.ok, true, readonlyBaseline.report);
  const readonly = await identityCheck({ mode: "check", worktree: unlisted, baseline: readonlyBaseline.baseline });
  assert.equal(readonly.ok, true, readonly.report);
  assert.deepEqual(inspectConfig(unlisted), unlistedConfig);

  const detached = makeRepo("external checkout");
  symlinkSync(detached, join(identityHome, "LinkedCheckout"));
  identityGit(unlisted, "worktree", "add", "-b", "fixture/direct-worktree", join(identityHome, "LinkedWorktree"));
  const conflict = await identityCheck({ mode: "snapshot", repos: ["Unlisted", "ZConflicting"] });
  assert.match(conflict.report, /已有 Git 本地提交身份不同或不完整/);
  assert.deepEqual(inspectConfig(conflictRepo), conflictConfig);
  identityGit(conflictRepo, "config", "user.name", "Fixture Name");
  identityGit(conflictRepo, "config", "--unset", "user.email");
  assert.match((await identityCheck({ mode: "snapshot", repos: ["ZConflicting"] })).report, /已有 Git 本地提交身份不同或不完整/);
  for (const repo of ["../external checkout", detached, "LinkedCheckout", "LinkedWorktree", "worktrees/identity-check", "missing"]) {
    const result = await identityCheck({ mode: "snapshot", repos: ["Unlisted", repo] });
    assert.equal(result.ok, false, result.report);
    assert.equal(result.baseline, undefined);
  }
  const forged = await identityCheck({ mode: "snapshot", root: detached, repos: ["Unlisted"] });
  assert.equal(forged.ok, false, forged.report);
  assert.deepEqual(inspectConfig(unlisted), unlistedConfig);
  assert.throws(() => readFileSync(join(unlisted, ".ghswitch")), { code: "ENOENT" });

  writeFileSync(join(unlisted, ".gitignore"), "!/.ghswitch\n");
  const impossibleIgnore = await identityCheck({ mode: "snapshot", repos: ["Unlisted"] });
  assert.equal(impossibleIgnore.ok, false, impossibleIgnore.report);
  assert.deepEqual(inspectConfig(unlisted), unlistedConfig);
  assert.throws(() => readFileSync(join(unlisted, ".ghswitch")), { code: "ENOENT" });
  writeFileSync(join(unlisted, ".ghswitch"), "OtherAccount\n");
  assert.match((await identityCheck({ mode: "snapshot", repos: ["Unlisted"] })).report, /已有 \.ghswitch 与 Home Repo 账号不同/);
  identityGit(unlisted, "add", ".ghswitch");
  assert.match((await identityCheck({ mode: "snapshot", repos: ["Unlisted"] })).report, /\.ghswitch 已被 Git 跟踪/);
  assert.deepEqual(inspectConfig(unlisted), unlistedConfig);

  identityGit(identityRepo, "remote", "set-url", "origin", "https://FixtureAccount:fixture-secret@github.com/example/identity.git");
  const rejectedRemote = await identityCheck({ mode: "snapshot", repos: ["IdentityRepo"] });
  assert.equal(rejectedRemote.ok, false, rejectedRemote.report);
  assert.ok(!rejectedRemote.report.includes("fixture-secret"));
  const withoutStation = await workVerifyTool().execute({ mode: "snapshot", repos: ["IdentityRepo"] }, identityExec);
  assert.match(withoutStation.report, /Station 未为 Home Repo 根提供匹配的 gh 账号目录/);
  const legacy = makeRepo("legacy identity home");
  writeFileSync(join(legacy, ".dsh-home-repo"), "");
  makeRepo("legacy identity home/Repo");
  const legacyVerify = workVerifyTool({ get() { throw new Error("Station lookup should be skipped"); } });
  const legacyResult = await legacyVerify.execute({ mode: "snapshot", repos: ["Repo"] }, { agent: { session: { header: { cwd: legacy } } } });
  assert.equal(legacyResult.ok, true, legacyResult.report);

  const helperSource = "plugins/ghost-agent-skills/skills/configure-gh-account/scripts/configure_local_git.py";
  const bundledHelper = new URL("../dsh-market/ghost-home-repo/skills/home-repo-coordinate/scripts/configure_local_git.py", import.meta.url);
  for (const market of ["codex-market", "claude-code-market"]) {
    assert.deepEqual(readFileSync(bundledHelper), readFileSync(new URL(`../${market}/${helperSource}`, import.meta.url)));
  }

}

// ---------- work_verify：按 repos 限定快照，只核验本批相关主检出 ----------
{
  const scopeHome = join(root, "verify-scope-home");
  mkdirSync(scopeHome, { recursive: true });
  const aRepo = makeRepo("verify-scope-home/RepoA");
  const bRepo = makeRepo("verify-scope-home/RepoB");
  const wtA2 = join(scopeHome, "worktrees", "RepoA", "1-a");
  const wtB2 = join(scopeHome, "worktrees", "RepoB", "2-b");
  mkdirSync(join(scopeHome, "worktrees", "RepoA"), { recursive: true });
  mkdirSync(join(scopeHome, "worktrees", "RepoB"), { recursive: true });
  execFileSync("git", ["-C", aRepo, "worktree", "add", "-q", wtA2, "-b", "issue/1-a"]);
  execFileSync("git", ["-C", bRepo, "worktree", "add", "-q", wtB2, "-b", "issue/2-b"]);
  writeFileSync(join(wtB2, "parallel-before.txt"), "other session work\n");
  const verifyScoped = workVerifyTool();
  const scopedExec = { agent: { session: { header: { cwd: scopeHome } } } };
  const snap = await verifyScoped.execute({ mode: "snapshot", root: scopeHome, repos: ["RepoA"] }, scopedExec);
  assert.equal(snap.ok, true, snap.report);
  assert.match(snap.report, /主检出数: 1/, "快照只记录 repos 指定的仓库主检出");

  writeFileSync(join(wtA2, "a.txt"), "A\n");
  writeFileSync(join(bRepo, "main-b.txt"), "unrelated\n");
  writeFileSync(join(wtB2, "b.txt"), "B\n");
  let scopedCheck = await verifyScoped.execute({ mode: "check", root: scopeHome, baseline: snap.baseline, worktree: wtA2 }, scopedExec);
  assert.equal(scopedCheck.ok, true, "其他仓库主检出和其他会话工作树不影响本批: " + scopedCheck.report);
  assert.match(scopedCheck.report, /\[EXPECT\].*1-a/);
  assert.ok(!scopedCheck.report.includes("RepoB"), "不在快照范围的仓库和工作树不被核验");
  assert.ok(!scopedCheck.report.includes("CROSS"));

  writeFileSync(join(aRepo, "leak.txt"), "leak\n");
  scopedCheck = await verifyScoped.execute({ mode: "check", root: scopeHome, baseline: snap.baseline, worktree: wtA2 }, scopedExec);
  assert.equal(scopedCheck.ok, false, "本批预期工作树所属仓库的主检出变动仍判越界");
  assert.match(scopedCheck.report, /\[CROSS\].*RepoA/);

  scopedCheck = await verifyScoped.execute({ mode: "check", root: scopeHome, baseline: snap.baseline, worktree: wtB2 }, scopedExec);
  assert.equal(scopedCheck.ok, false, "快照未覆盖的仓库主检出不能静默跳过");
  assert.match(scopedCheck.report, /基线未包含相关仓库主检出/);
}

// ---------- 0.5.6: homeModeText 工作目录修复、L2 guard、行为契约、停滞提醒与 work_status ----------
{
  const { createRuntimeTracker, workStatusTool } = plugin.__internals;
  const l2RootHeader = { id: 'child-1', session: { header: { id: 'child-1', cwd: root, delegationDepth: 1 } } };
  const withoutMap = homeModeText(l2RootHeader, ON);
  assert.ok(withoutMap.includes('见派单任务书中的 worktree 路径'), '未命中映射时不把 Home Repo 根当工作目录');
  assert.ok(!withoutMap.includes('工作目录:     ' + root), '不误报根目录为执行者工作目录');
  const withMap = homeModeText(l2RootHeader, ON, () => wtA);
  assert.ok(withMap.includes('工作目录:     ' + wtA), '命中映射时输出真实 worktree');
  assert.ok(bare.includes('行为约定（不限步数，要求动作明确）'));
  assert.ok(bare.includes('开工先定范围'));
  assert.ok(bare.includes('异常驱动上报'));
  assert.ok(bare.includes('blocked/need-decision'));
  assert.ok(bare.includes('现场卫生'));
  assert.ok(taskBrief.includes('行为约定（不限步数，要求动作明确）'));
  assert.ok(taskBrief.includes('联系 派单者'));

  const registeredTools = new Map();
  const listeners = new Map();
  let guardFn;
  let clock = 1_000_000;
  const rootAgent = { id: 'root-1', status: 'running', session: { id: 'root-1', header: { id: 'root-1', cwd: root, delegationDepth: 0 } } };
  const childAgent = { id: 'child-1', status: 'running', step: 5, session: { id: 'child-1', header: { id: 'child-1', cwd: root, delegationDepth: 1 } } };
  const liveMap = new Map([['root-1', rootAgent], ['child-1', childAgent]]);
  const subSvc = {
    rootOf: () => rootAgent,
    capacityOf: () => ({ running: 1, limit: 8 }),
    resolveName: async (_c, name) => {
      if (name === 'impl-1') return 'child-1';
      throw new Error('not found: ' + name);
    },
    listDescendants: async () => [
      { kind: 'entry', id: 'child-1', mode: 'continuable', path: 'impl-1', label: 'GhostNexus#1' },
      { kind: 'entry', id: 'child-old', mode: 'continuable', path: 'impl-old', label: 'GhostNexus#0' },
    ],
    startActivation: async (opts) => ({ name: opts.name ?? 'impl-1', childId: 'child-1' }),
  };
  let appliedPrompt;
  plugin.apply({
    get: (k) => (k === 'subagents' ? subSvc : k === 'agents' ? liveMap : undefined),
    skills: { registerProvider() {} },
    tools: {
      register: (def) => registeredTools.set(def.name, def),
      guard: (fn) => { guardFn = fn; },
    },
    on: (event, fn) => { listeners.set(event, fn); },
    inject(services, install) {
      if (services.includes('systemPrompt')) install({
        effect: (fn) => fn(),
        systemPrompt: { context: (c) => { appliedPrompt = c; } },
      });
    },
  }, { announceMode: true, activation: 'auto' });

  assert.ok(registeredTools.has('work_status'), '注册只读 work_status 工具');
  assert.equal(registeredTools.get('work_status').isConcurrencySafe(), true);
  assert.ok(guardFn({ name: 'subagent', agent: rootAgent })?.reason.includes('work_assign'), '拦截 L1 直调 subagent');
  assert.ok(guardFn({ name: 'subagent_fork', agent: childAgent })?.reason.includes('shareWorktree'), '拦截 L2 直调 subagent_fork');
  assert.ok(guardFn({ name: 'subagent', agent: { session: { header: { cwd: wtA, delegationDepth: 2 } } } })?.reason.includes('执行层'), '拦截 L3 直调 subagent');
  assert.equal(guardFn({ name: 'subagent', agent: { session: { header: { cwd: tmpdir(), delegationDepth: 1 } } } }), undefined, '框架外 L2 放行');
  assert.equal(guardFn({ name: 'read', agent: childAgent }), undefined, '非委派工具不拦');

  const preStep = listeners.get('agent/pre-step');
  const nextSentinel = { kind: 'enter', messages: [] };
  assert.equal(await preStep({ agent: childAgent, step: 250, messages: [] }, async () => nextSentinel), nextSentinel, '不限制步数');

  const postExec = listeners.get('tools/post-execute');
  const failBash = () => postExec({ name: 'bash', agent: childAgent }, { isError: false, value: { kind: 'foreground', exitCode: 1, timedOut: false } }, async () => ({ kind: 'accept' }));
  assert.equal((await failBash()).additionalContexts, undefined, '第 1 次失败不提醒');
  await postExec({ name: 'read', agent: childAgent }, { isError: false, value: {} }, async () => ({ kind: 'accept' }));
  assert.equal((await failBash()).additionalContexts, undefined, '第 2 次失败不提醒（read 透传）');
  await postExec({ name: 'edit', agent: childAgent }, { isError: false, value: {} }, async () => ({ kind: 'accept' }));
  const third = await failBash();
  assert.equal(third.kind, 'accept', '停滞提醒仅提醒不阻断');
  assert.equal(third.additionalContexts?.length, 1, '第 3 次相同失败注入提醒');
  assert.equal(third.additionalContexts[0].source.kind, 'ghost-home-repo');
  assert.equal(third.additionalContexts[0].source.form, 'notice');
  assert.ok(third.additionalContexts[0].source.summary.length <= 120);
  assert.ok(Object.isFrozen(third.additionalContexts[0]));
  assert.equal((await failBash()).additionalContexts, undefined, '第 4 次不重复提醒');
  for (let i = 0; i < 4; i++) {
    assert.equal((await postExec({ name: 'bash', agent: rootAgent }, { isError: true, error: { code: 'E' } }, async () => ({ kind: 'accept' }))).additionalContexts, undefined);
  }

  const tracker = createRuntimeTracker(() => clock);
  tracker.register({ id: 'child-1', name: 'impl-1', rootId: 'root-1', repo: 'GhostNexus', issue: '1', worktree: wtA, branch: 'issue/1-a' });
  clock += 65_000;
  tracker.observeStep({ agent: childAgent, step: 7, messages: [] });
  for (let i = 0; i < 3; i++) {
    tracker.observeTool({ name: 'bash', agent: childAgent }, { isError: false, value: { kind: 'foreground', exitCode: 2 } });
  }
  const statusTool = workStatusTool({ get: (k) => (k === 'subagents' ? subSvc : k === 'agents' ? liveMap : undefined) }, tracker, () => clock + 10_000);
  const allStatus = await statusTool.execute({}, { agent: rootAgent });
  assert.equal(allStatus.ok, true);
  assert.equal(allStatus.running, 1);
  assert.equal(allStatus.limit, 8);
  const c1 = allStatus.agents.find((a) => a.name === 'impl-1');
  const cold = allStatus.agents.find((a) => a.name === 'impl-old');
  assert.equal(c1.status, 'running');
  assert.equal(c1.stalled, true);
  assert.match(c1.stallReason, /bash:exit:2/);
  assert.equal(c1.steps, 7);
  assert.equal(c1.toolCalls, 3);
  assert.equal(c1.dirtyFiles, 1);
  assert.deepEqual(c1.changedSample, ['a.txt']);
  assert.equal(cold.observed, false);
  const rendered = statusTool.output.render({}, allStatus)[0].text;
  assert.match(rendered, /\[STALLED:/);
  assert.match(rendered, /尚无运行期记录/);
  const oneStatus = await statusTool.execute({ agent: 'impl-1', includeGit: false }, { agent: rootAgent });
  assert.equal(oneStatus.ok, true);
  assert.equal(oneStatus.agents.length, 1);
  assert.equal(oneStatus.agents[0].dirtyFiles, undefined);
  const missingStatus = await statusTool.execute({ agent: 'nope' }, { agent: rootAgent });
  assert.equal(missingStatus.ok, false);
  tracker.observeTool({ name: 'send_message', agent: childAgent }, { isError: false, value: {} });
  assert.equal(tracker.get('child-1').stalled, false);
  for (let i = 0; i < 3; i++) tracker.observeTool({ name: 'bash', agent: childAgent }, { isError: true, error: { code: 'BOOM' } });
  assert.equal(tracker.get('child-1').stalled, true);
  tracker.observeStep({ agent: childAgent, step: 8, messages: [{ source: { kind: 'subagent' } }] });
  assert.equal(tracker.get('child-1').stalled, false);
  for (let i = 0; i < 3; i++) tracker.observeTool({ name: 'bash', agent: childAgent }, { isError: true, error: { code: 'BOOM' } });
  tracker.observeTool({ name: 'bash', agent: childAgent }, { isError: false, value: { kind: 'foreground', exitCode: 0 } });
  assert.equal(tracker.get('child-1').stalled, false);
  tracker.onEnd({ id: 'child-1', stopReason: 'completed' });
  assert.equal(tracker.get('child-1').stopReason, 'completed');

  // 端到端：通过 apply() 的 work_assign 派单后，appliedPrompt 为 header.cwd===root 的子代理输出真实 worktree，不锁死 childId
  const assignViaApply = registeredTools.get('work_assign');
  const dispatched = await assignViaApply.execute({ repo: 'GhostNexus', task: '端到端映射', slug: 'e2e-map', root }, { agent: rootAgent });
  assert.equal(dispatched.ok, true, dispatched.error);
  assert.ok(appliedPrompt.text({ agent: childAgent }).includes('工作目录:     ' + dispatched.worktree), '派单后子代理 system prompt 显示真实 worktree');
  const coordPrompt = appliedPrompt.text({ agent: rootAgent });
  assert.doesNotMatch(coordPrompt, /全部回报后统一核验/);
  assert.match(coordPrompt, /work_status/);
  for (const rel of ['skills/home-repo-run/SKILL.md', 'skills/home-repo-coordinate/SKILL.md']) {
    const doc = readFileSync(new URL('../dsh-market/ghost-home-repo/' + rel, import.meta.url), 'utf8');
    assert.equal(doc.includes('`dispose`'), false, rel + ' 不再引用不存在的 dispose');
    assert.match(doc, /work_status/, rel + ' 说明只读 work_status');
  }
}

console.log('PASS: skill 发现 + 模式提示 + work_issue + work_verify 多 worktree + issue 体检全部断言通过（' + names.length + ' 个 catalog 条目）');

// 显式关闭 watcher 并退出：Linux 上 fs.watch 递归监听可用且可能拖住事件循环，
// 冒烟测试断言完成后直接退出，不依赖 unref 语义。
ac.abort();
process.exit(0);
