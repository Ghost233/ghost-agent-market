import assert from 'node:assert/strict'
import { appendFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

export const inject = ['agents', 'goals', 'commands', 'agentDefaultModel', 'tools']
const ref = ({ id, revision }) => ({ id, revision })

export function apply(ctx, config) {
  const { directory, disabled, web, wrapUp } = config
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
  async function run() {
    const project = join(directory, 'project')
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
