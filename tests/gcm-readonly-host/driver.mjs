import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

export const inject = ['agents', 'goals', 'commands', 'agentDefaultModel', 'tools']
const ref = ({ id, revision }) => ({ id, revision })

export function apply(ctx, config) {
  const { directory, disabled, web, wrapUp, homeRepoWrapUp } = config
  const trace = join(directory, 'mcp.jsonl')
  const evidence = join(directory, 'events.jsonl')
  const log = event => appendFileSync(evidence, JSON.stringify(event) + '\n')
  const calls = () => readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
  const handles = []
  ctx.on('goal/changed', ({ change }) => log({ operation: change.operation, phase: change.goal?.phase ?? null }))
  ctx.on('session/started', ({ source }) => log({ event: 'session/started', source }))
  async function create(cwd) {
    const handle = await ctx.agents.create({
      sessionId: `session-${randomUUID()}`, meta: cwd ? { cwd } : {},
      agentOptions: ctx.agentDefaultModel.currentSelection(),
    })
    handles.push(handle)
    return handle.agent
  }
  const goal = agent => ctx.goals.create(agent, { objective: 'Isolated fixture goal' })
  let browser
  async function report(agent, suffix = '') {
    if (browser) {
      const [action = 'show', fingerprint] = suffix.split(' ').filter(Boolean)
      const endpoint = new URL(`/gcm-finish-review/${action}`, browser.origin)
      const response = await fetch(endpoint, {
        method: 'POST', headers: { cookie: browser.cookie, origin: browser.origin, 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: action, payload: { sessionId: agent.id, fingerprint } }),
        signal: AbortSignal.timeout(20_000),
      })
      assert.equal(response.status, 200)
      const { result } = await response.json()
      assert.equal(result.ok, true)
      return result.value
    }
    const execution = await ctx.commands.execute(agent, `/gcm-finish-review ${suffix}`, [], AbortSignal.timeout(20_000))
    return execution === undefined ? undefined : JSON.parse(execution.result.text)
  }
  async function scenario(name, body) {
    const before = calls().length
    await body(before)
    log({ scenario: name, calls: calls().length - before })
  }
  async function tool(agent, name, args) {
    const { results } = await ctx.tools.execute({ agent, signal: AbortSignal.timeout(20_000), calls: [
      { id: randomUUID(), type: "tool_call", name, arguments: JSON.stringify(args) },
    ] })
    const result = results[0].result
    assert.equal(result.isError, false, JSON.stringify(result))
    return result.value
  }
  async function testLifecycle(agent, project) {
    const gcm = async (name, args) => (await tool(agent, `mcp__ghost-container-manager__${name}`, args)).structuredContent
    const help = toolName => gcm("gcm_help", { tool: toolName })
    const call = (toolName, args) => gcm("gcm_call", { tool: toolName, arguments: args })
    const schema = async name => (await help(name)).tool.inputSchema.properties
    const planTool = "project_cleanup_plan"
    const executeTool = "project_cleanup_execute"
    const recordsTool = "project_cleanup_records"
    const legacy = join(directory, "legacy")
    writeFileSync(legacy, "")
    await scenario("legacy-no-execute", async before => {
      assert.equal((await schema(planTool)).mode, undefined)
      assert.equal(calls().length, before + 1)
    })
    unlinkSync(legacy)
    const path = project
    await scenario("preview-keep-zero-gcm-writes", async before => {
      assert.ok((await schema(planTool)).mode.enum.includes("workspace"))
      const preview = await call(planTool, { path, mode: "workspace" })
      assert.equal(preview.path, path)
      assert.equal(preview.executable, false)
      assert.equal(preview.planId, undefined)
      assert.deepEqual(calls().slice(before).map(item => item.arguments.arguments), [undefined, { path, mode: "workspace" }])
    })
    for (const preauthorized of [true, false]) {
      await scenario(preauthorized ? "preauthorized-release" : "fixture-user-confirmed-subset", async () => {
        for (const name of [planTool, executeTool]) assert.ok((await schema(name)).preauthorized)
        assert.ok((await schema(recordsTool)).planId)
        const path = preauthorized ? project : join(directory, "manual")
        const mode = { path, mode: "workspace" }
        const flags = preauthorized ? { preauthorized: true } : {}
        const plan = await call(planTool, { ...mode, prepareApproval: true, ...flags })
        assert.equal(plan.path, path)
        assert.equal(plan.workspaceReleasePreauthorized, preauthorized)
        assert.equal(plan.executable, true)
        assert.equal(plan.requiresApproval, !preauthorized)
        assert.deepEqual(plan.candidates.map(item => item.id), ["fixture-1", "fixture-2"])
        assert.equal(plan.retained[0].reason, "shared")
        const planID = { path: plan.path, planId: plan.planId }
        const result = await call(executeTool, { ...planID, approved: ["fixture-1"], ...flags })
        assert.deepEqual(result.pending, ["fixture-1"])
        const first = await call(recordsTool, planID)
        assert.equal(first.records[0].status, "submitted")
        assert.equal(first.hasMore, true)
        const last = await call(recordsTool, { ...planID, offset: first.nextOffset })
        assert.equal(last.records[0].source, preauthorized ? "preauthorized" : "mcp")
        assert.equal(last.records[0].status, "deleted")
        assert.equal(last.records[0].observation, "absent")
        assert.equal(last.hasMore, false)
      })
    }
    await scenario("pause-restore-native-readback", async before => {
      const path = join(directory, "manual")
      const { workspaceAction } = await schema(planTool)
      for (const [action, state] of [["pause", "stopped"], ["resume", "running"]]) {
        assert.ok(workspaceAction.enum.includes(action))
        const plan = await call(planTool, { path, mode: "workspace", workspaceAction: action, prepareApproval: true })
        assert.equal(plan.workspaceAction, action)
        assert.equal(plan.executable, true)
        assert.equal(plan.requiresApproval, true)
        const result = await call(executeTool, { path: plan.path, planId: plan.planId, approved: [plan.candidates[0].id] })
        assert.equal(result.workspaceAction, action)
        assert.deepEqual(result.deleted, [])
        assert.equal(result.changed[0].state, state)
        const id = result.changed[0].identity
        assert.ok((await schema("container_inspect")).id)
        const { container } = await call("container_inspect", { id })
        assert.equal(container.configuration.docker.Id, id)
        assert.equal(container.status, state)
      }
      assert.ok(calls().slice(before).every(item => item.arguments.tool !== recordsTool))
    })
  }
  async function testWrapUp(project) {
    const agent = await create(project)
    const paper = await tool(agent, "skill", { name: "gcm-wrap-up" })
    assert.equal(paper.provider, "ghost-home-repo")
    assert.equal(paper.resourceBase.path, join(directory, "ghost-home-repo", "skills", "gcm-wrap-up") + "/")
    const source = readFileSync(join(paper.resourceBase.path, "SKILL.md"), "utf8")
    assert.equal(paper.content, source.split("---\n", 3)[2])
    log({ event: "skill/tool-result", skill: paper.name, provider: paper.provider, sourceVerified: true })
    assert.equal(calls().length, 0, "loading the skill must not check or mutate GCM")
    await testLifecycle(agent, project)
    if (disabled) {
      await assert.rejects(tool(agent, "gcm_wrap_up_receipt", { path: project }), /UNKNOWN_TOOL/)
      return
    }
    const path = project
    const receipt = args => tool(agent, "gcm_wrap_up_receipt", { path, ...args })
    assert.equal((await receipt({ path: directory })).status, "unknown-workspace")
    assert.equal((await receipt({ fingerprint: "0".repeat(64) })).status, "review-changed")
    const marker = join(directory, "partial")
    const receipts = join(directory, "home", "storages", "gcm-finish-review")
    writeFileSync(marker, "")
    const partial = await receipt({})
    assert.equal(partial.status, "partial")
    assert.equal(partial.fingerprint, undefined)
    unlinkSync(marker)
    const shown = await receipt({})
    assert.equal(shown.status, "checked")
    assert.match(shown.fingerprint, /^[a-f0-9]{64}$/)
    assert.equal(existsSync(receipts), false)
    writeFileSync(marker, "")
    assert.equal((await receipt({ fingerprint: shown.fingerprint })).status, "partial")
    assert.equal(existsSync(receipts), false)
    unlinkSync(marker)
    assert.equal((await receipt({ fingerprint: shown.fingerprint })).status, "review-changed")
    const current = await receipt({})
    const existing = await create(project)
    ctx.goals.complete(existing, ref(goal(existing)))
    assert.equal((await report(existing)).status, "checked")
    assert.equal((await receipt({ fingerprint: current.fingerprint })).status, "acknowledged")
    assert.equal(existsSync(receipts), true)
    assert.equal((await report(existing)).status, "acknowledged")
    const next = await create(project)
    ctx.goals.complete(next, ref(goal(next)))
    assert.equal((await report(next)).status, "acknowledged")
    writeFileSync(join(directory, "changed"), "")
    const changed = await create(project)
    ctx.goals.complete(changed, ref(goal(changed)))
    assert.equal((await report(changed)).status, "checked")
    log({ event: "explicit-review", noGoal: true, previewWrites: 0, partialWrites: 0, sameState: "acknowledged", changedState: "checked" })
  }
  async function testHomeRepoWrapUp(project) {
    const agent = await create(project)
    async function load(name) {
      const paper = await tool(agent, "skill", { name })
      assert.equal(paper.provider, "ghost-home-repo")
      assert.equal(paper.resourceBase.path, join(directory, "ghost-home-repo", "skills", name) + "/")
      assert.equal(paper.content, readFileSync(join(paper.resourceBase.path, "SKILL.md"), "utf8").split("---\n", 3)[2])
      log({ event: "skill/tool-result", skill: name, provider: paper.provider, sourceVerified: true })
      return paper
    }
    const { content: runSkill } = await load("home-repo-run")
    assert.match(runSkill.split("## 第 5 步：收尾")[1], /skill\(\{ name: "home-repo-wrap-up" \}\)/)
    const wrap = await load("home-repo-wrap-up")
    assert.ok(wrap.content.includes('skill({ name: "gcm-wrap-up" })'))
    const { content: cleanupSkill, resourceBase } = await load("home-repo-cleanup-worktrees")
    const removal = cleanupSkill.indexOf("`git worktree remove")
    assert.ok(removal > 0)
    assert.match(cleanupSkill.slice(0, removal), /skill\(\{ name: "gcm-wrap-up" \}\)/)
    await load("gcm-wrap-up")
    assert.equal(calls().length, 0)

    const gcm = async (name, args) => (await tool(agent, `mcp__ghost-container-manager__${name}`, args)).structuredContent
    const help = async name => (await gcm("gcm_help", { tool: name })).tool.inputSchema.properties
    const call = (name, args) => gcm("gcm_call", { tool: name, arguments: args })
    const preview = path => call("project_cleanup_plan", { path, mode: "workspace" })
    const repo = join(directory, "fixture")
    const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=Ghost233", "-c",
      "user.email=only.yesc@gmail.com", ...args], { encoding: "utf8" }).trim()
    execFileSync("git", ["init", "--quiet", "--initial-branch=main", repo])
    const tree = git("write-tree")
    const base = git("commit-tree", tree, "-m", "Fixture baseline")
    git("update-ref", "refs/heads/main", base)
    git("update-ref", "refs/remotes/origin/main", base)
    const topic = git("commit-tree", tree, "-p", base, "-m", "Fixture task")
    git("worktree", "add", "--quiet", "-b", "issue/1-in-batch", project, topic)
    const sibling = join(directory, "adjacent-worktree")
    git("worktree", "add", "--quiet", "-b", "issue/2-adjacent", sibling, base)
    writeFileSync(join(sibling, "outside-batch.txt"), "keep")
    const scope = join(directory, "scope.json")
    const tasksInSession = [{ repo: "fixture", issue: 1, path: project, branch: "issue/1-in-batch", head: topic, base: "main" }]
    process.env.DSH_SESSION_ID ||= "fixture-session"
    writeFileSync(scope, JSON.stringify({ sessionId: process.env.DSH_SESSION_ID, tasks: tasksInSession }))
    const gitCheck = spawnSync(process.execPath, [join(wrap.resourceBase.path, "scripts", "wrap-up.mjs"),
      "--root", directory, "--plan", scope, "--json"], { encoding: "utf8" })
    assert.equal(gitCheck.status, 1, gitCheck.stderr)
    const { tasks, gates } = JSON.parse(gitCheck.stdout)
    assert.deepEqual(tasks, tasksInSession)
    assert.ok(gates[2].some(row => row.sev === "FAIL" && row.text.includes("issue/1-in-batch")))
    assert.ok(!gitCheck.stdout.includes("issue/2-adjacent"))
    const gitReport = join(directory, "git-report.json")
    writeFileSync(gitReport, gitCheck.stdout)
    const gitGate = spawnSync(process.execPath, [join(resourceBase.path, "scripts", "check-gates.mjs"), gitReport, directory, scope], { encoding: "utf8" })
    assert.equal(gitGate.status, 1)
    const { ready, blockedGates } = JSON.parse(gitGate.stdout)
    assert.equal(ready, false)
    assert.ok(blockedGates.includes("2"))
    log({ event: "git-gates/result", wrapExitCode: gitCheck.status, checkExitCode: gitGate.status, blockedGates, adjacentWorktreeExcluded: true })

    await scenario("pre-merge-readonly-keep", async before => {
      assert.ok((await help("project_cleanup_plan")).mode.enum.includes("workspace"))
      const plan = await preview(project)
      assert.equal(plan.path, project)
      assert.equal(plan.executable, false)
      assert.deepEqual(calls().slice(before).map(item => item.arguments.arguments), [undefined, { path: project, mode: "workspace" }])
    })
    await scenario("legacy-no-workspace-capability", async before => {
      const marker = join(directory, "legacy")
      writeFileSync(marker, "")
      assert.equal((await help("project_cleanup_plan")).mode, undefined)
      unlinkSync(marker)
      assert.equal(calls().length, before + 1)
    })
    await scenario("long-term-retention", async before => {
      const { candidates, retained } = await preview(join(directory, "retained"))
      assert.deepEqual(candidates, [])
      assert.deepEqual(retained, [{ id: "protected", reason: "long-term retention" }])
      assert.equal(calls().length, before + 1)
      log({ event: "resources/result", directory: "retained", retained })
    })

    const business = []
    const archive = join(directory, "business-test-results.json")
    for (const preauthorized of [true, false]) {
      const path = preauthorized ? project : join(directory, "manual")
      await scenario(preauthorized ? "partial-release" : "manual-approved-subset", async before => {
        const observed = await preview(path)
        const exitCode = preauthorized ? 0 : 7
        const test = spawnSync(process.execPath, ["-e", `process.exit(${exitCode})`], { cwd: path })
        assert.equal(test.status, exitCode)
        business.push({ path, exitCode: test.status })
        writeFileSync(archive, JSON.stringify(business))
        assert.deepEqual(JSON.parse(readFileSync(archive, "utf8")), business)
        log({ event: "business-tests/archived", directory: path.split("/").at(-1), exitCode: test.status })
        for (const name of ["project_cleanup_plan", "project_cleanup_execute"]) assert.ok((await help(name)).preauthorized)
        assert.ok((await help("project_cleanup_records")).planId)
        const flags = preauthorized ? { preauthorized: true } : {}
        const plan = await call("project_cleanup_plan", { path, mode: "workspace", prepareApproval: true, ...flags })
        assert.equal(plan.path, observed.path)
        assert.equal(plan.executable, true)
        assert.equal(plan.requiresApproval, !preauthorized)
        assert.deepEqual(plan.candidates, observed.candidates)
        assert.deepEqual(plan.retained, observed.retained)
        const approved = preauthorized ? plan.candidates.map(item => item.id) : [plan.candidates[0].id]
        const ref = { path, planId: plan.planId }
        assert.deepEqual((await call("project_cleanup_execute", { ...ref, approved, ...flags })).pending, approved)
        const first = await call("project_cleanup_records", ref)
        assert.equal(first.records[0].status, "submitted")
        assert.ok(first.hasMore)
        const last = await call("project_cleanup_records", { ...ref, offset: first.nextOffset })
        assert.equal(last.hasMore, false)
        assert.deepEqual(last.records.map(({ status, observation }) => [status, observation]),
          preauthorized ? [["deleted", "absent"], ["failed", "present"]] : [["deleted", "absent"]])
        assert.ok(existsSync(path))
        const writes = calls().slice(before).filter(item => item.name === "gcm_call" &&
          (item.arguments.arguments?.prepareApproval || item.arguments.tool === "project_cleanup_execute"))
        assert.deepEqual(writes.map(item => item.arguments.tool), ["project_cleanup_plan", "project_cleanup_execute"])
        log({ event: "resources/result", planId: plan.planId, approved, records: last.records, retained: plan.retained, workspacePresent: true })
      })
    }
    await scenario("disconnected-test-evidence-preserved", async () => {
      writeFileSync(join(directory, "offline"), "")
      await assert.rejects(help("project_cleanup_plan"))
      assert.deepEqual(JSON.parse(readFileSync(archive, "utf8")), business)
      log({ event: "resources/result", directory: "project", status: "unchecked", reason: "MCP disconnected" })
    })
    const batch = new Set([project, join(directory, "retained"), join(directory, "manual")])
    for (const entry of calls()) {
      const args = entry.arguments.arguments
      if (args) assert.ok(batch.has(args.path), `out-of-batch request: ${args.path}`)
    }
    assert.ok(existsSync(join(directory, "adjacent-worktree")))
    log({ event: "home-repo/scope-verified", adjacentWorkspaceCalls: 0, archivedBusinessResults: business.length })
  }
  async function run() {
    const project = join(directory, 'project')
    if (homeRepoWrapUp) return testHomeRepoWrapUp(project)
    if (wrapUp) return testWrapUp(project)
    if (web) {
      const server = ctx.get('webServer')
      const origin = server.getOrigin()
      const entries = []
      ctx.emit(server, 'webserver/entry-url', origin, entries)
      const login = await fetch(entries.find(entry => entry.open).url, { redirect: 'manual' })
      assert.equal(login.status, 303)
      browser = { origin, cookie: login.headers.get('set-cookie').split(';', 1)[0] }
      const shell = await fetch(origin, { headers: { cookie: browser.cookie } })
      assert.equal(shell.status, 200)
      const boot = await shell.text()
      assert.ok(boot.includes('"id":"dsh-gcm-readonly-reminder"'), 'candidate must be present in the Web bootstrap graph')
      const withoutCredential = await fetch(new URL('/gcm-finish-review/show', origin), { method: 'POST' })
      assert.ok([401, 403].includes(withoutCredential.status))
      log({ scenario: 'authenticated-web-route', port: new URL(origin).port })
    }
    if (disabled) {
      await scenario('disabled', async before => {
        const agent = await create(project)
        assert.equal(ctx.goals.complete(agent, ref(goal(agent))).phase, 'complete')
        assert.equal(await report(agent), undefined)
        assert.equal(calls().length, before)
      })
      return
    }
    const agent = await create(project)
    await scenario('no-goal', async before => {
      assert.equal(await report(agent), null)
      assert.equal(calls().length, before)
    })
    const initial = goal(agent)
    await scenario('paused', async before => {
      ctx.goals.pause(agent, ref(initial))
      assert.equal(await report(agent), null)
      assert.equal(calls().length, before)
    })
    await scenario('blocked', async before => {
      const active = ctx.goals.resume(agent, ref(ctx.goals.get(agent)))
      ctx.goals.block(agent, ref(active), { code: 'reported', message: 'Fixture block' })
      assert.equal(await report(agent), null)
      assert.equal(calls().length, before)
    })
    await scenario('complete', async before => {
      const active = ref(ctx.goals.get(agent))
      const completed = ctx.goals.complete(agent, active)
      const output = await report(agent)
      assert.equal(output.status, 'checked', JSON.stringify(output))
      assert.equal(output.resources[0].observations[0].item.identity, 'fixture-full-id')
      assert.equal(calls().length, before + 4)
      assert.equal((await report(agent, 'acknowledge ' + output.fingerprint)).status, 'acknowledged')
      assert.throws(() => ctx.goals.complete(agent, ref(completed)), { code: 'GOAL_INVALID_TRANSITION' })
      assert.equal((await report(agent)).status, 'acknowledged')
      assert.equal(calls().length, before + 4)
    })
    await scenario('same-state', async before => {
      const another = await create(project)
      ctx.goals.complete(another, ref(goal(another)))
      assert.equal((await report(another)).status, 'acknowledged')
      assert.equal(calls().length, before + 4)
    })
    await scenario('fork', async before => {
      const sessionId = `session-${randomUUID()}`
      const seed = await agent.session.data.fork(sessionId, { at: agent.session.seq - 1 })
      const handle = await ctx.agents.createFromData(seed, { mode: 'create', agentOptions: ctx.agentDefaultModel.currentSelection() })
      handles.push(handle)
      assert.equal(await report(handle.agent), null)
      assert.equal(calls().length, before)
    })
    await scenario('cleared', async before => {
      ctx.goals.clear(agent, ref(ctx.goals.get(agent)))
      assert.equal(await report(agent), null)
      assert.equal(calls().length, before)
    })
    await scenario('unknown-workspace', async before => {
      const blank = await create()
      ctx.goals.complete(blank, ref(goal(blank)))
      assert.equal((await report(blank)).status, 'unknown-workspace')
      assert.equal(calls().length, before)
    })
    await scenario('home-repo-root', async before => {
      writeFileSync(join(directory, '.dsh-home-repo'), '{}')
      const home = await create(directory)
      ctx.goals.complete(home, ref(goal(home)))
      assert.equal((await report(home)).status, 'unknown-workspace')
      assert.equal(calls().length, before)
    })
    await scenario('retained', async before => {
      const retained = await create(join(directory, 'retained'))
      ctx.goals.complete(retained, ref(goal(retained)))
      assert.equal((await report(retained)).status, 'retained')
      assert.equal(calls().length, before + 3)
    })
    await scenario('partial-plan-retry', async before => {
      const marker = join(directory, 'partial')
      writeFileSync(marker, '')
      const retry = await create(project)
      ctx.goals.complete(retry, ref(goal(retry)))
      const initial = await report(retry)
      assert.equal(initial.status, 'partial')
      assert.equal(initial.fingerprint, undefined)
      assert.equal(initial.plan.unavailable.length, 1)
      assert.equal(calls().length, before + 4)
      unlinkSync(marker)
      assert.equal((await report(retry, 'retry')).status, 'acknowledged')
      assert.deepEqual(calls().slice(before + 4).map(call => call.arguments.tool), [
        'project_cleanup_policy', 'project_cleanup_plan',
      ])
    })
    await scenario('disconnected', async before => {
      writeFileSync(join(directory, 'offline'), '')
      const disconnected = await create(project)
      ctx.goals.complete(disconnected, ref(goal(disconnected)))
      assert.equal((await report(disconnected)).status, 'unchecked')
      assert.ok(calls().length <= before + 1)
    })
  }
  void (async () => {
    await ctx.get('loader').await()
    try {
      await run()
      await Promise.all(handles.map(handle => handle.dispose()))
      ctx.get('appExit')(0)
    } catch (error) {
      console.error(error)
      await Promise.allSettled(handles.map(handle => handle.dispose()))
      ctx.get('appExit')(1)
    }
  })()
}
