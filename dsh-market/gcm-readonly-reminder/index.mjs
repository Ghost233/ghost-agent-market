import { randomUUID } from 'node:crypto'
import { lstat, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, parse } from 'node:path'
import { checkWorkspace } from './check.mjs'
import { createReceiptStore } from './receipts.mjs'

export const inject = ['goals', 'workingDirectory', 'tools']
const command = 'gcm-finish-review'

function readMcpValue(result) {
  if (!result || result.isError) throw new Error('MCP read unavailable')
  const value = result.value?.structuredContent
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Missing W4 structuredContent')
  return value
}

function sameRef(a, b) {
  return a?.id === b?.id && a?.revision === b?.revision
}

async function resolveWorkspace(ctx, session) {
  if (ctx.workingDirectory.host(session)) return undefined
  // The directory service get() falls back to deployment cwd on a blank session.
  const workspace = session.data.getState('workingDirectory')
  const path = workspace?.value
  if (workspace?.meta.error || typeof path !== 'string' || !isAbsolute(path)) return undefined
  try {
    const canonical = await realpath(path)
    if (canonical === parse(canonical).root || !(await stat(canonical)).isDirectory()) return undefined
    try {
      await lstat(join(canonical, '.dsh-home-repo'))
      return undefined
    } catch (error) {
      return error.code === 'ENOENT' ? canonical : undefined
    }
  } catch {
    return undefined
  }
}

export function apply(ctx, config = {}) {
  const server = config.serverName ?? 'ghost-container-manager'
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(server)) throw new Error('Invalid GCM MCP server name')
  const reports = new WeakMap()
  const lifetime = new AbortController()
  const receipts = createReceiptStore(config.receiptsDirectory)
  const active = new Set()
  const snapshots = new WeakMap()

  async function readWorkspace(path, signal, previous) {
    return checkWorkspace(path, async (name, args) => {
      signal.throwIfAborted()
      const { results } = await ctx.tools.execute({ signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
        calls: [{ type: 'tool_call', id: randomUUID(), name: `mcp__${server}__${name}`, arguments: JSON.stringify(args) }] })
      return readMcpValue(results[0]?.result)
    }, signal, previous)
  }

  ctx.effect(() => ctx.tools.register({
    name: 'gcm_wrap_up_receipt',
    description: '显式检查当前会话管理目录，或在处置完成后登记本地回执。复查资源状态，不改动 GCM 资源。',
    parameters: { type: 'object', required: ['path'], additionalProperties: false, properties: {
      path: { type: 'string', description: '当前会话管理目录的规范绝对路径' },
      fingerprint: { type: 'string', pattern: '^[0-9a-f]{64}$', description: '仅在已确认暂时保留或已可靠处置后，传入同一会话刚显示的完整状态指纹。省略时只预览。' },
    } },
    output: {
      schema: { type: 'object' },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute({ path, fingerprint }, { agent, signal }) {
      if (!agent || await resolveWorkspace(ctx, agent.session) !== path) {
        if (agent) snapshots.delete(agent.session)
        return { status: 'unknown-workspace' }
      }
      const session = agent.session
      const previous = snapshots.get(session)
      if (fingerprint !== undefined && (previous?.path !== path || previous.fingerprint !== fingerprint)) {
        return { status: 'review-changed' }
      }
      const review = {}
      // Supersede or consume the displayed snapshot before starting another read.
      snapshots.set(session, review)
      const checking = AbortSignal.any([signal, lifetime.signal])
      const report = await readWorkspace(path, checking)
      checking.throwIfAborted()
      if (await resolveWorkspace(ctx, session) !== path || snapshots.get(session) !== review) {
        return { status: 'review-changed' }
      }
      if (report.status !== 'checked' || !report.fingerprint) return report
      if (fingerprint === undefined) {
        snapshots.set(session, report)
        return report
      }
      if (report.fingerprint !== fingerprint) return { ...report, status: 'review-changed' }
      await receipts.put(path, fingerprint)
      return { ...report, status: 'acknowledged' }
    },
  }))

  async function start(agent, entry, previous) {
    const signal = AbortSignal.any([lifetime.signal, entry.controller.signal])
    const path = await resolveWorkspace(ctx, agent.session)
    if (signal.aborted) return
    if (!path || (entry.path !== undefined && entry.path !== path)) {
      return { status: 'unknown-workspace' }
    }
    entry.path = path
    const report = await readWorkspace(path, signal, previous)
    if (signal.aborted || await resolveWorkspace(ctx, agent.session) !== path) return
    if (report.fingerprint && await receipts.has(report.path, report.fingerprint)) {
      return { ...report, status: 'acknowledged' }
    }
    return report
  }

  function schedule(agent, entry, previous) {
    const pending = start(agent, entry, previous).catch(() => undefined)
    entry.pending = pending
    active.add(pending)
    void pending.then(report => {
      active.delete(pending)
      if (entry.pending !== pending) return
      entry.report = report
      entry.pending = undefined
    })
    return pending
  }

  ctx.effect(() => async () => {
    lifetime.abort()
    await Promise.allSettled(active)
  }, 'gcm reminder cancellation')
  ctx.on('goal/changed', ({ agent, change }) => {
    const current = reports.get(agent.session)
    if (change.operation !== 'complete' || change.goal?.phase !== 'complete') {
      current?.controller.abort()
      reports.delete(agent.session)
      return
    }
    if (sameRef(current?.ref, change.ref)) return
    current?.controller.abort()
    const entry = { ref: change.ref, controller: new AbortController() }
    reports.set(agent.session, entry)
    schedule(agent, entry)
  })
  ctx.on('agent/disposed', ({ agent }) => {
    snapshots.delete(agent.session)
    reports.get(agent.session)?.controller.abort()
  })

  async function review(agent, action, fingerprint) {
    const entry = reports.get(agent.session)
    if (!entry) return null
    const pending = entry.pending
    let report = pending ? await pending : entry.report
    if (reports.get(agent.session) !== entry || entry.controller.signal.aborted || lifetime.signal.aborted) return null
    if (report?.path && await resolveWorkspace(ctx, agent.session) !== entry.path) return null
    if (action === 'retry' && report?.step && report.status !== 'unsupported') {
      report = pending ? report : await (entry.pending ?? schedule(agent, entry, report))
    } else if (action === 'acknowledge' && report?.status === 'checked' && report.fingerprint === fingerprint && fingerprint) {
      await receipts.put(report.path, fingerprint)
      report = entry.report = { ...report, status: 'acknowledged' }
    }
    if (report?.status === 'checked' && await receipts.has(report.path, report.fingerprint)) {
      return { ...report, status: 'acknowledged' }
    }
    return report ?? null
  }

  ctx.inject(['connection', 'webServer', 'agents'], inner => {
    inner.connection.rpc.handle('/gcm-finish-review', async (action, input, signal, peer) => {
      if (peer.principal.kind !== 'owner' || !['show', 'retry', 'acknowledge'].includes(action) ||
        typeof input?.sessionId !== 'string') {
        return { ok: false, error: { code: 'gcm-review/unavailable', message: 'Review unavailable', details: {} } }
      }
      signal.throwIfAborted()
      const agent = inner.agents.get(input.sessionId)
      return { ok: true, value: agent ? await review(agent, action, input.fingerprint) : null }
    })
  })

  ctx.inject(['commands'], inner => {
    inner.commands.register({
      name: command,
      description: 'Inspect the GCM read-only goal completion report',
      recordInput: false,
      handler: async ({ agent, rawInput }) => {
        const [action = 'show', fingerprint] = rawInput.trim().split(/\s+/).filter(Boolean)
        return { kind: 'success', text: JSON.stringify(await review(agent, action, fingerprint)) }
      },
    })
  })
}
