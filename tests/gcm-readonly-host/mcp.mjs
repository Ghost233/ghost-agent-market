import { appendFileSync, existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { createInterface } from 'node:readline'

const [trace, offline, partial, mode] = process.argv.slice(2)
appendFileSync(`${trace}.pid`, `${process.pid}\n`)
const safe = new Set(["project_cleanup_policy", "project_cleanup_plan"])
const homeRepo = mode === "home-repo"
const lifecycle = homeRepo || mode === "wrap-up"
const fixtureCandidate = { id: "fixture-1", kind: "container", identity: "fixture-full-id", action: "remove" }
const fixtureCandidates = [fixtureCandidate, { ...fixtureCandidate, id: "fixture-2", identity: "fixture-second-id" }]
const shared = [{ id: "protected", reason: "shared" }]
const plans = new Map()
const records = new Map()
let stopped = false
const legacy = path => basename(path) === "legacy"
if (lifecycle) {
  for (const tool of ["project_cleanup_execute", "project_cleanup_records", "container_inspect"]) safe.add(tool)
}
function capabilities(tool) {
  if (tool === "project_cleanup_policy") return { path: { type: "string" } }
  if (tool === "project_cleanup_plan") {
    if (existsSync(join(dirname(trace), "legacy"))) return { path: { type: "string" } }
    return { path: { type: "string" }, mode: { enum: ["workspace"] }, ...(lifecycle ? { prepareApproval: { type: "boolean" }, preauthorized: { type: "boolean" }, workspaceAction: { enum: ["pause", "resume"] } } : {}) }
  }
  if (tool === "container_inspect") return { id: { type: "string" } }
  if (tool === "project_cleanup_execute") return { preauthorized: { type: "boolean" } }
  return { planId: { type: "string" }, offset: { type: "integer" } }
}
function lifecycleCall(tool, args) {
  if (tool === "container_inspect" && args.id === "fixture-full-id") {
    return { container: { status: stopped ? "stopped" : "running", configuration: { docker: { Id: args.id } } } }
  }
  const { path, planId } = args
  if (homeRepo && !["project", "manual", "retained"].some(name => path === join(dirname(trace), name))) {
    throw new Error(`Outside the confirmed fixture batch: ${path}`)
  }
  if (homeRepo && tool === "project_cleanup_plan" && args.mode === "workspace" && Object.keys(args).length === 2) {
    const keep = basename(path) === "retained"
    return { path, mode: "workspace", directoryStatus: "available", executable: false, requiresApproval: false,
      candidates: keep ? [] : fixtureCandidates, retained: keep ? [{ id: "protected", reason: "long-term retention" }] : shared,
      confirmationRequired: [], unassociated: [], unavailable: [] }
  }
  if (tool === "project_cleanup_plan" && args.mode === "workspace" && args.prepareApproval === true && !legacy(path)) {
    const id = basename(path) + "-plan"
    const plan = { path, mode: "workspace", directoryStatus: "available", planId: id, executable: true,
      workspaceReleasePreauthorized: args.preauthorized === true, preauthorized: args.preauthorized === true,
      requiresApproval: args.preauthorized !== true, candidates: fixtureCandidates,
      retained: shared, confirmationRequired: [], unavailable: [], unassociated: [] }
    if (args.workspaceAction) plan.workspaceAction = args.workspaceAction
    plans.set(id, plan)
    return plan
  }
  if (tool === "project_cleanup_execute") {
    const plan = plans.get(planId)
    const approved = homeRepo && plan?.preauthorized ? ["fixture-1", "fixture-2"] : ["fixture-1"]
    if (plan?.path !== path || Boolean(args.preauthorized) !== plan.preauthorized || args.confirmedVolume !== undefined ||
      JSON.stringify(args.approved) !== JSON.stringify(approved)) throw new Error("Invalid fixture approval")
    plans.delete(planId)
    if (plan.workspaceAction) {
      if (Object.keys(args).length !== 3) throw new Error("The action must be bound to the plan")
      stopped = plan.workspaceAction === "pause"
      return { path, planId, workspaceAction: plan.workspaceAction, changed: [{ identity: "fixture-full-id",
        state: stopped ? "stopped" : "running" }], skipped: [], failed: [], deleted: [] }
    }
    records.set(planId, { path, source: plan.preauthorized ? "preauthorized" : "mcp" })
    return { path, planId, deleted: [], pending: args.approved }
  }
  if (tool === "project_cleanup_records") {
    const record = records.get(planId)
    if (record?.path !== path) throw new Error("Unknown fixture plan")
    const first = args.offset === undefined
    const failed = homeRepo && record.source === "preauthorized" && !first
    return { path, planId, records: [{ source: record.source, id: "fixture-1", status: first ? "submitted" : "deleted",
      observation: first ? "present" : "absent" }, ...(failed ? [{ source: record.source, id: "fixture-2",
      status: "failed", observation: "present", reason: "fixture busy" }] : [])], hasMore: first, ...(first ? { nextOffset: 1 } : {}) }
  }
}
const tools = ['gcm_help', 'gcm_call'].map(name => ({ name, inputSchema: { type: 'object' } }))
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) continue
  let result
  let error
  if (method === 'initialize') {
    result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'gcm-fixture', version: '1' } }
  } else if (method === 'tools/list') {
    result = { tools }
  } else if (method === 'tools/call') {
    appendFileSync(trace, JSON.stringify(params) + "\n")
    const { tool, arguments: args } = params.arguments
    if (existsSync(offline)) process.exit(0)
    let value
    if (!safe.has(tool)) throw new Error(`Unexpected tool ${tool}`)
    if (params.name === 'gcm_help' && Object.keys(params.arguments).length === 1) {
      value = { tool: { inputSchema: { properties: capabilities(tool) } } }
    } else if (params.name === 'gcm_call' && Object.keys(params.arguments).length === 2 && (args?.path || tool === 'container_inspect')) {
      if (lifecycle) value = lifecycleCall(tool, args)
      if (tool === 'project_cleanup_policy' && Object.keys(args).length === 1) {
        value = { path: args.path, longTermRetention: basename(args.path) === 'retained', workspaceReleasePreauthorized: lifecycle && basename(args.path) === 'project' }
      } else if (!value && tool === 'project_cleanup_plan' && args.mode === 'workspace' && Object.keys(args).length === 2) {
        value = { path: args.path, mode: 'workspace', directoryStatus: 'available', executable: false, requiresApproval: false,
          candidates: [{ kind: 'container', identity: 'fixture-full-id', reference: 'fixture', state: 'stopped', reason: existsSync(join(dirname(trace), 'changed')) ? 'fixture changed ownership evidence' : 'fixture ownership', references: [], action: 'remove', dataEffect: 'none' }],
          retained: [], confirmationRequired: [], unavailable: existsSync(partial) ? [{ kind: 'engine', reason: 'fixture unavailable' }] : [], unassociated: [] }
      }
    }
    if (!value) throw new Error(`Unexpected call: ${JSON.stringify(params)}`)
    result = { content: [{ type: 'text', text: 'fixture summary' }], structuredContent: value }
  } else {
    error = { code: -32601, message: 'Method not found' }
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...(error ? { error } : { result }) }) + '\n')
}
