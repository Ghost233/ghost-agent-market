import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const version = 1
const hash = /^[0-9a-f]{64}$/

export function createReceiptStore(directory) {
  const memory = new Map()
  const file = path => join(directory, createHash('sha256').update(path).digest('hex') + '.json')
  return {
    async has(path, fingerprint) {
      if (!hash.test(fingerprint ?? "")) return false
      if (!directory) return memory.get(path) === fingerprint
      try {
        const receipt = JSON.parse(await readFile(file(path), 'utf8'))
        return receipt.version === version && receipt.path === path && receipt.fingerprint === fingerprint
      } catch {
        return false
      }
    },
    async put(path, fingerprint) {
      if (!hash.test(fingerprint ?? '')) throw new Error('Invalid GCM workspace fingerprint')
      if (!directory) {
        memory.set(path, fingerprint)
        return
      }
      const target = file(path)
      const temporary = `${target}.${randomUUID()}`
      await mkdir(directory, { recursive: true, mode: 0o700 })
      try {
        await writeFile(temporary, JSON.stringify({ version, path, fingerprint }), { flag: 'wx', mode: 0o600 })
        await rename(temporary, target)
      } finally {
        await rm(temporary, { force: true })
      }
    },
  }
}
