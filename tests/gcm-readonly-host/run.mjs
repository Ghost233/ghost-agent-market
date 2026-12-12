import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const resources = '/Applications/Ghost DSH Station.app/Contents/Resources'
const stationNode = join(resources, 'node')
const stationCli = join(resources, 'node_modules/@deepseek-ai/dsh/lib/bin.js')
const stationPackage = join(resources, 'node_modules/@deepseek-ai/dsh/package.json')
const base = fileURLToPath(new URL('../../', import.meta.url))
const fixture = fileURLToPath(new URL('.', import.meta.url))
const candidateRoot = join(base, 'dsh-market/gcm-readonly-reminder')
const candidate = join(candidateRoot, 'index.mjs')
const json = JSON.stringify

const revision = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: base, encoding: 'utf8' })
const branch = spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: base, encoding: 'utf8' })
if (revision.status || branch.status) throw new Error(revision.stderr || branch.stderr)
const manifest = JSON.parse(readFileSync(join(candidateRoot, 'package.json'), 'utf8'))
const digest = createHash('sha256')
for (const file of ['package.json', ...manifest.files.filter(file => file !== 'locale'), 'locale/en.json', 'locale/zh.json']) {
  digest.update(`${file}\0`).update(readFileSync(join(candidateRoot, file))).update('\0')
}
console.log(json({ stationCli, version: JSON.parse(readFileSync(stationPackage, 'utf8')).version,
  baseCommit: revision.stdout.trim(), branch: branch.stdout.trim(), candidateSha256: digest.digest('hex') }))

const runs = process.argv.includes('--web') ? [{ web: true }] : [{ disabled: false }, { disabled: true }]
for (const { web = false, disabled = false } of runs) {
  const directory = mkdtempSync(join(base, '.gcm-host-test-'))
  try {
    const home = join(directory, 'home')
    const trace = join(directory, 'mcp.jsonl')
    const evidence = join(directory, 'events.jsonl')
    const patch = join(directory, 'acceptance.yml')
    for (const folder of [home, join(directory, 'project'), join(directory, 'retained')]) mkdirSync(folder)
    for (const file of [trace, evidence]) writeFileSync(file, '')
    writeFileSync(patch, json([
      ...(web ? [{ id: 'web-runtime', config: { printUrl: false, openBrowser: false } }]
        : [{ id: 'headless-runner', disabled: true }]),
      { id: 'goal-round-driver', disabled: true },
      { insert: [
        { id: 'gcm-fixture', name: '@deepseek-ai/dsh-mcp-client', config: {
          serverName: 'ghost-container-manager', transport: 'stdio', command: stationNode,
          args: [join(fixture, 'mcp.mjs'), trace, join(directory, 'offline'), join(directory, 'partial')], toolCallTimeoutMs: 2000,
        } },
        { id: 'gcm-readonly-reminder', name: candidate, disabled, config: { receiptsDirectory: join(home, 'review') } },
        { id: 'gcm-fixture-driver', name: join(fixture, 'driver.mjs'), config: { directory, disabled, web } },
      ] },
    ]))
    const child = spawnSync(stationNode, [stationCli, '--profile', web ? 'web' : 'headless', '--patch', patch,
      ...(web ? ['--host', '127.0.0.1', '--port', '0', '--no-open'] : ['fixture'])], {
      cwd: directory, env: { PATH: '/usr/bin:/bin', TMPDIR: directory, DSH_HOME: home },
      encoding: 'utf8', timeout: 45_000, killSignal: 'SIGKILL',
    })
    process.stdout.write(child.stdout ?? "")
    process.stderr.write(child.stderr ?? "")
    process.stdout.write(readFileSync(evidence, 'utf8'))
    process.stdout.write(readFileSync(trace, 'utf8').replaceAll(directory, '<fixture-root>'))
    console.log(json({ web, disabled, exitCode: child.status, signal: child.signal }))
    if (child.error || child.status !== 0) throw child.error ?? new Error(`Host exited ${child.status}`)
    if (existsSync(`${trace}.pid`)) {
      for (const pid of readFileSync(`${trace}.pid`, 'utf8').trim().split('\n').map(Number)) {
        try { process.kill(pid, 0) } catch (error) {
          if (error.code === 'ESRCH') continue
          throw error
        }
        throw new Error(`MCP fixture process ${pid} is still running`)
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}
