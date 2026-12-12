import { appendFileSync, existsSync } from 'node:fs'
import { basename } from 'node:path'
import { createInterface } from 'node:readline'

const [trace, offline, partial] = process.argv.slice(2)
appendFileSync(`${trace}.pid`, `${process.pid}\n`)
const safe = new Set(['project_cleanup_policy', 'project_cleanup_plan'])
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
      value = { tool: { inputSchema: { properties: tool === 'project_cleanup_policy'
        ? { path: { type: 'string' } } : { mode: { enum: ['workspace'] } } } } }
    } else if (params.name === 'gcm_call' && Object.keys(params.arguments).length === 2 && args?.path) {
      if (tool === 'project_cleanup_policy' && Object.keys(args).length === 1) {
        value = { path: args.path, longTermRetention: basename(args.path) === 'retained', workspaceReleasePreauthorized: false }
      } else if (tool === 'project_cleanup_plan' && args.mode === 'workspace' && Object.keys(args).length === 2) {
        value = { path: args.path, mode: 'workspace', directoryStatus: 'available', executable: false, requiresApproval: false,
          candidates: [{ kind: 'container', identity: 'fixture-full-id', reference: 'fixture', state: 'stopped', reason: 'fixture ownership', references: [], action: 'remove', dataEffect: 'none' }],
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
