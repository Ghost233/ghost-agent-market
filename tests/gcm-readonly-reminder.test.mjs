import assert from 'node:assert/strict'
import test from 'node:test'
import { checkWorkspace } from '../dsh-market/gcm-readonly-reminder/check.mjs'

const path = '/fixture/project'
const policy = { path, longTermRetention: false, workspaceReleasePreauthorized: false }
const plan = { path, mode: 'workspace', directoryStatus: 'available', executable: false, requiresApproval: false,
  candidates: [], retained: [], confirmationRequired: [], unavailable: [], unassociated: [] }
const readHelp = tool => ({ tool: { inputSchema: { properties: tool === 'project_cleanup_policy'
  ? { path: { type: 'string' } } : { mode: { enum: ['workspace'] } } } } })

test('the check uses only the explicitly advertised workspace read contract', async () => {
  const calls = []
  const run = async (name, args) => {
    calls.push([name, args])
    if (name === 'gcm_help') return readHelp(args.tool)
    return args.tool === 'project_cleanup_policy' ? policy : plan
  }
  const result = await checkWorkspace(path, run)
  assert.equal(result.status, 'checked')
  assert.deepEqual(calls, [
    ['gcm_help', { tool: 'project_cleanup_policy' }],
    ['gcm_help', { tool: 'project_cleanup_plan' }],
    ['gcm_call', { tool: 'project_cleanup_policy', arguments: { path } }],
    ['gcm_call', { tool: 'project_cleanup_plan', arguments: { path, mode: 'workspace' } }],
  ])
})

test('a retry starts with the failed help call and keeps successful observations', async () => {
  const outage = async (_name, { tool }) => {
    if (tool === 'project_cleanup_policy') return readHelp(tool)
    throw new Error('fixture disconnected')
  }
  const first = await checkWorkspace(path, outage)
  assert.equal(first.status, 'unchecked')
  const calls = []
  const retry = async (name, args) => {
    calls.push([name, args.tool])
    if (name === 'gcm_help') return readHelp(args.tool)
    return args.tool === 'project_cleanup_policy' ? policy : plan
  }
  assert.equal((await checkWorkspace(path, retry, undefined, first)).status, 'checked')
  assert.deepEqual(calls, [
    ['gcm_help', 'project_cleanup_plan'],
    ['gcm_call', 'project_cleanup_policy'],
    ['gcm_call', 'project_cleanup_plan'],
  ])
})

test('different protection evidence cannot reuse a processed-state fingerprint', async () => {
  const item = { kind: 'container', identity: 'sha256:known', reference: 'name', state: 'stopped',
    reason: 'retention policy', references: ['/fixture'], action: 'none', dataEffect: 'none' }
  const read = async retained => checkWorkspace(path, async (name, { tool }) => {
    if (name === 'gcm_help') return readHelp(tool)
    return tool === 'project_cleanup_policy' ? policy : { ...plan, retained }
  })
  const result = await read([item, item])
  assert.equal(result.resources.length, 1)
  assert.equal(result.fingerprint, (await read([item])).fingerprint)
  assert.notEqual(result.fingerprint, (await read([{ ...item, reason: 'manual' }])).fingerprint)
  assert.equal((await read([{ ...item, identity: null }])).fingerprint, undefined)
})

test('incomplete directory identity and unavailable engines are never empty or comparable', async () => {
  for (const overrides of [{ directoryStatus: 'identityChanged' }, { unavailable: [{ reason: 'no engine' }] }]) {
    const result = await checkWorkspace(path, async (name, { tool }) => {
      if (name === 'gcm_help') return readHelp(tool)
      return tool === 'project_cleanup_policy' ? policy : { ...plan, ...overrides }
    })
    assert.equal(result.status, 'partial')
    assert.equal(result.fingerprint, undefined)
    assert.equal(result.step, 'plan')
  }
})

test('a legacy plan or substituted policy path is never followed', async () => {
  const calls = []
  const result = await checkWorkspace(path, async (name, { tool }) => {
    calls.push([name, tool])
    if (name === 'gcm_help') return readHelp(tool)
    return { ...policy, path: '/fixture/other-project' }
  })
  assert.equal(result.status, 'invalid')
  assert.equal(result.step, 'policy')
  assert.deepEqual(calls, [
    ['gcm_help', 'project_cleanup_policy'], ['gcm_help', 'project_cleanup_plan'], ['gcm_call', 'project_cleanup_policy'],
  ])
  const legacy = await checkWorkspace(path, async (name, { tool }) => {
    assert.equal(name, 'gcm_help')
    return tool === 'project_cleanup_policy' ? readHelp(tool) : { tool: { inputSchema: { properties: {} } } }
  })
  assert.equal(legacy.status, 'unsupported')
})
