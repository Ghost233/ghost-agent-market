import assert from 'node:assert/strict'
import { appendFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

export const inject = ['agents', 'goals', 'commands', 'agentDefaultModel']
const ref = ({ id, revision }) => ({ id, revision })

export function apply(ctx, config) {
  const { directory, disabled, web } = config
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
  async function run() {
    const project = join(directory, 'project')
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
