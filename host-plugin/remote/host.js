import { randomBytes, randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { EventEmitter } from 'node:events'
import { Account } from './account.js'
import { Control, envelope } from './channel.js'

// Only requests made after an authenticated Noise handshake carry this mark.
// No HTTP header, local listener or loopback-only route can set it.
export const remotePeer = Symbol('DSH Remote peer')

export function serveChannel(channel, dispatch) {
  const requests = new Map()
  channel.onclose = () => {
    for (const res of requests.values()) res.destroy()
  }
  channel.onmessage = ({ id, type, payload }) => {
    if (type !== 'rpc.request') return
    const { method, params } = payload
    if (method === 'tether.cancel') return requests.get(params.requestId)?.destroy()
    const reply = (status, body = '', streaming = false) => {
      if (channel.closed) return
      const data = { status, body }
      channel.post(envelope(randomUUID(), streaming ? 'event' : 'rpc.response', streaming
        ? { name: 'tether.data', requestId: id, data }
        : { requestId: id, result: data }))
    }
    if (method !== 'tether.request' || !params || !['GET', 'POST'].includes(params.method) ||
        typeof params.path !== 'string' || !/^\/[a-z0-9/-]+(?:\?[^#]*)?$/i.test(params.path) ||
        params.path.startsWith('//') || requests.has(id)) return reply(400)
    if (typeof params.authorization !== 'string' && params.authorization !== undefined) return reply(400)
    if (requests.size >= 32) return reply(429)
    const req = Readable.from(params.body ? [String(params.body)] : [])
    req[remotePeer] = channel.peer.deviceId
    req.method = params.method
    req.url = params.path
    req.headers = { authorization: params.authorization }
    const res = Object.assign(new EventEmitter(), {
      statusCode: 200,
      setHeader() {},
      writeHead(status) { this.statusCode = status; this.headersSent = true },
      write(chunk) { reply(this.statusCode, String(chunk), true); return true },
      end(body) {
        if (this.destroyed || this.writableEnded) return
        reply(this.statusCode, body ? String(body) : '')
        this.writableEnded = this.writableFinished = true
        requests.delete(id)
        this.emit('close')
      },
      destroy() {
        if (this.destroyed) return
        this.destroyed = true
        requests.delete(id)
        this.emit('close')
        if (!channel.closed) reply(502)
      },
    })
    requests.set(id, res)
    // Dispatch exclusively to the existing phone API, never to an arbitrary URL.
    Promise.resolve(dispatch(req, res)).catch(() => res.destroy())
  }
}

export async function createRemoteHost(credentials, name, dispatch) {
  const { credentialKey } = await import('@deepseek-ai/dsh-credentials')
  const key = credentialKey('dsh-native-bridge', 'remote')
  const stored = await credentials.readRecord(key)
  const account = new Account({
    role: 'host', state: stored?.payload, rng: randomBytes, uuid: randomUUID,
    save: payload => credentials.modifyRecord(key, () => ({ kind: 'grant', payload })),
  })
  let control, timer, generation = 0, delay = 2000
  let status = '未启用', disposed = false
  function stop() {
    generation++
    clearTimeout(timer)
    control?.close()
    status = '未启用'
  }
  function retry(run) {
    if (run !== generation) return
    status = '连接中断，正在重试'
    timer = setTimeout(() => start(run), delay)
    delay = Math.min(30000, delay * 2)
    timer.unref?.()
  }
  async function start(run) {
    if (!account.state?.enabled || run !== generation) return
    status = '连接中'
    try {
      const url = await account.gateway()
      if (run !== generation) return
      control = new Control(account, url, channel => serveChannel(channel, dispatch))
      await control.ready.promise
      if (run !== generation) return
      control.onclose = () => retry(run)
      delay = 2000
      status = '在线'
    } catch (error) {
      if (run !== generation) return
      if (error.status === 401 || error.status === 403) status = '请重新登录'
      else retry(run)
    }
  }
  void start(generation)
  return {
    stop() { disposed = true; stop() },
    info: () => ({ enabled: Boolean(account.state?.enabled), registered: !!account.state, status, name: account.state?.device.name }),
    async configure({ action, code, email, password }) {
      if (action === 'login') {
        if (typeof WebSocket === 'undefined') throw new Error('请使用 Node.js 22 或更高版本')
        await account.login({ name: 'Tether · ' + name, code, email, password })
      } else if (account.state && (action === 'disable' || action === 'enable')) {
        await account.update(state => ({ ...state, enabled: action === 'enable' }))
      } else throw new Error('请先登记此电脑')
      if (disposed) return
      stop()
      void start(generation)
    },
  }
}
