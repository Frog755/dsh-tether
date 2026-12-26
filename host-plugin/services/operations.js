import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export async function mapLimit(items, concurrency, mapper, signal) {
  const results = new Array(items.length)
  let cursor = 0
  const worker = async () => {
    while (cursor < items.length) {
      signal?.throwIfAborted()
      const index = cursor++
      results[index] = await mapper(items[index], index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(items.length, concurrency) }, worker))
  return results
}

export function createRequestCache({ ttlMs = 600_000, maxEntries = 256 } = {}) {
  const entries = new Map()
  return async function run(key, input, operation) {
    if (!key) return operation()
    const now = Date.now()
    for (const [id, entry] of entries) {
      if (entry.expiresAt <= now) entries.delete(id)
    }
    const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex')
    const previous = entries.get(key)
    if (previous) {
      if (previous.fingerprint !== fingerprint) {
        throw Object.assign(new Error('requestId was already used with different input'), {
          statusCode: 409, code: 'request-id-conflict',
        })
      }
      const result = await previous.promise
      return { status: result.status, body: { ...result.body, deduplicated: true } }
    }
    if (entries.size >= maxEntries) {
      const completed = [...entries].find(([, entry]) => Number.isFinite(entry.expiresAt))
      if (completed) entries.delete(completed[0])
      else throw Object.assign(new Error('too many pending requests'), { statusCode: 429, code: 'request-busy' })
    }
    const entry = { fingerprint, expiresAt: Infinity, promise: Promise.resolve().then(operation) }
    entries.set(key, entry)
    try {
      const result = await entry.promise
      entry.expiresAt = Date.now() + ttlMs
      return result
    } catch (error) {
      entries.delete(key)
      throw error
    }
  }
}

// All bridge instances in this process share the same write queue.
const storeQueuesKey = Symbol.for('dsh.context-limit.write-queues')
const storeQueues = globalThis[storeQueuesKey] ??= new Map()

export function saveSessionLimit(file, state, key, value) {
  const previous = storeQueues.get(file) || Promise.resolve()
  const task = previous.then(async () => {
    let current = {}
    try {
      current = JSON.parse(await readFile(file, 'utf8'))
      if (!current || typeof current !== 'object' || Array.isArray(current)) throw new Error('Invalid context settings')
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    const sessionLimits = { ...state.sessionLimits, ...current.sessionLimits, [key]: value }
    const data = JSON.stringify({ ...current, version: 2, limits: current.limits ?? state.limits, sessionLimits }, null, 2)
    const temporary = `${file}.${randomUUID()}.tmp`
    await mkdir(dirname(file), { recursive: true })
    try {
      await writeFile(temporary, data, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
      await rename(temporary, file)
    } catch (error) {
      await unlink(temporary).catch(() => {})
      throw error
    }
    Object.assign(state.sessionLimits, sessionLimits)
  })
  const tail = task.catch(() => {})
  storeQueues.set(file, tail)
  void tail.then(() => {
    if (storeQueues.get(file) === tail) storeQueues.delete(file)
  })
  return task
}
