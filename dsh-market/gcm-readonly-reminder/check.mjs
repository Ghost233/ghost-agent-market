import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'

const POLICY = 'project_cleanup_policy'
const PLAN = 'project_cleanup_plan'
export const groups = ['candidates', 'retained', 'confirmationRequired', 'unavailable', 'unassociated']

function supportsContract(help, tool) {
  const properties = help?.tool?.inputSchema?.properties
  return tool === POLICY ? properties?.path?.type === 'string'
    : properties?.mode?.enum?.includes('workspace') === true
}

export async function checkWorkspace(path, run, signal, previous) {
  let policy
  const steps = ['policy-help', 'plan-help', 'policy', 'plan']
  // A retried plan must use a fresh policy decision; capability reads can be reused.
  const first = Math.min(2, steps.indexOf(previous?.step ?? steps[0]))
  let step = steps[first]
  try {
    for (const [index, tool] of [POLICY, PLAN].entries()) {
      if (first > index) continue
      step = steps[index]
      if (!supportsContract(await run('gcm_help', { tool }), tool)) return { status: 'unsupported', path, step }
    }
    step = steps[2]
    policy = await run('gcm_call', { tool: POLICY, arguments: { path } })
    if (!isAbsolute(path) || policy?.path !== path ||
      typeof policy.longTermRetention !== 'boolean' || typeof policy.workspaceReleasePreauthorized !== 'boolean') {
      return { status: 'invalid', path, step, unverified: policy }
    }
    if (policy.longTermRetention) return { status: 'retained', path: policy.path, policy }
    step = steps[3]
    const plan = await run('gcm_call', { tool: PLAN, arguments: { path: policy.path, mode: 'workspace' } })
    if (plan?.mode !== 'workspace' || plan.path !== policy.path || plan.executable !== false ||
      typeof plan.requiresApproval !== 'boolean' ||
      !['available', 'missing', 'identityUnverified', 'identityChanged'].includes(plan.directoryStatus) ||
      !groups.every(group => Array.isArray(plan[group]))) {
      return { status: 'invalid', path: policy.path, policy, step, unverified: plan }
    }
    const observations = collectResources(plan)
    const retryPlan = plan.directoryStatus !== 'available' || plan.unavailable.length > 0
    const status = retryPlan || observations.gaps.length ? 'partial' : 'checked'
    const result = { status, path: policy.path, policy, plan, ...observations, ...(retryPlan ? { step } : {}) }
    const fingerprint = stateFingerprint(result)
    return fingerprint === undefined ? result : { ...result, fingerprint }
  } catch {
    signal?.throwIfAborted()
    return { status: 'unchecked', path: policy?.path ?? path, step, ...(policy ? { policy } : {}) }
  }
}

function text(value) {
  return typeof value === 'string' && value.length > 0
}

function resourceKey(item) {
  if (!text(item?.kind) || !text(item.identity)) return undefined
  if (item.engine === 'kubernetes') {
    if (!text(item.targetId) || !text(item.namespaceUid)) return undefined
    return JSON.stringify(['kubernetes', item.targetId, item.namespaceUid, item.kind, item.identity])
  }
  return JSON.stringify(['docker', item.kind, item.identity])
}

function protectionKnown(item) {
  return (text(item?.reason) || (Array.isArray(item?.reasons) && item.reasons.length > 0)) &&
    Array.isArray(item.references) && (item.engine !== 'kubernetes' || item.ownership != null)
}

function collectResources(plan) {
  const resources = new Map()
  const gaps = new Map()
  for (const group of groups) {
    for (const item of plan[group]) {
      const key = resourceKey(item)
      if (key === undefined || !protectionKnown(item)) {
        gaps.set(key ?? canonical({ group, item }), { ...(key === undefined ? {} : { key }), group, item })
      }
      if (key === undefined) continue
      const observations = resources.get(key) ?? []
      if (!observations.some(observed => canonical(observed) === canonical({ group, item }))) {
        observations.push({ group, item })
      }
      resources.set(key, observations)
    }
  }
  return { resources: [...resources].map(([key, observations]) => ({ key, observations })), gaps: [...gaps.values()] }
}

function canonical(value) {
  if (Array.isArray(value)) return JSON.stringify([...new Set(value.map(canonical))].sort())
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  return JSON.stringify(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
}

function stateFingerprint({ path, policy, plan, gaps }) {
  if (plan.directoryStatus !== 'available' || gaps.length || plan.unavailable.length) return undefined
  const state = { path, longTermRetention: policy.longTermRetention,
    workspaceReleasePreauthorized: policy.workspaceReleasePreauthorized,
    directoryStatus: plan.directoryStatus, requiresApproval: plan.requiresApproval,
    ...Object.fromEntries(groups.map(group => [group, plan[group]])) }
  return createHash('sha256').update(canonical(state)).digest('hex')
}
