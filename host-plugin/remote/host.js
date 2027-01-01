import { endpoint, streamChannel } from './stream.js'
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
    for (const res of [...requests.values()]) res.destroy(false)
  }
  channel.ondrain = () => {
    for (const res of [...requests.values()]) {
      if (!res.destroyed && !res.writableEnded) res.emit('drain')
    }
  }
  channel.onmessage = ({ id, type, payload }) => {
    if (type !== 'rpc.request') return
    const { method, params } = payload
    if (method === 'tether.cancel') return requests.get(params?.requestId)?.destroy(false)
    const reply = (status, body = '', streaming = false, control = false) => {
      if (channel.closed) return { ok: false, drain: false, code: 'remote/closed' }
      const data = { status, body }
      try {
        const accepted = channel.post(
          envelope(randomUUID(), streaming ? 'event' : 'rpc.response', streaming
            ? { name: 'tether.data', requestId: id, data }
            : { requestId: id, result: data }),
          control ? { control: true } : undefined,
        )
        return { ok: true, drain: accepted === false }
      } catch (error) {
        const code = error?.code
        if (code === 'remote/queue-full' || code === 'remote/message-too-large') {
          return { ok: false, drain: false, code }
        }
        try { channel.close() } catch {}
        return { ok: false, drain: false, code: code || 'remote/error' }
      }
    }
    if (method !== 'tether.request' || !params || !['GET', 'POST'].includes(params.method) ||
        typeof params.path !== 'string' || !/^\/[a-z0-9/-]+(?:\?[^#]*)?$/i.test(params.path) ||
        params.path.startsWith('//') || requests.has(id)) return reply(400, '', false, true)
    if (typeof params.authorization !== 'string' && params.authorization !== undefined) return reply(400, '', false, true)
    if (requests.size >= 32) return reply(429, '', false, true)
    const req = Readable.from(params.body ? [String(params.body)] : [])
    req[remotePeer] = channel.peer.deviceId
    req.method = params.method
    req.url = params.path
    req.headers = { authorization: params.authorization }
    const res = Object.assign(new EventEmitter(), {
      statusCode: 200,
      setHeader() {},
      writeHead(status) { this.statusCode = status; this.headersSent = true },
      write(chunk) {
        if (this.destroyed || this.writableEnded) return false
        const result = reply(this.statusCode, String(chunk), true)
        if (!result.ok) {
          // Host-initiated stream termination on overflow/oversized frame:
          // notify client via reserved control lane so it reconnects immediately instead of waiting 35s.
          this.destroy(true, result.code === 'remote/message-too-large' ? 413 : 503)
          return false
        }
        return !result.drain
      },
      end(body) {
        if (this.destroyed || this.writableEnded) return
        const text = body ? String(body) : ''
        const result = reply(this.statusCode, text)
        if (!result.ok && !channel.closed) {
          const tooLarge = result.code === 'remote/message-too-large'
          reply(
            tooLarge ? 413 : 503,
            JSON.stringify({
              ok: false,
              error: {
                code: tooLarge ? 'remote-response-too-large' : 'remote-queue-full',
                message: tooLarge ? '响应内容超过 DSH Remote 单条上限' : 'DSH Remote 传输队列繁忙，请稍后重试',
              },
            }),
            false,
            true,
          )
        }
        this.writableEnded = this.writableFinished = true
        requests.delete(id)
        this.emit('close')
      },
      destroy(notify = true, status = 502) {
        if (this.destroyed) return
        this.destroyed = true
        requests.delete(id)
        this.emit('close')
        if (notify !== false && !channel.closed) {
          const code = typeof status === 'number' ? status : 502
          const body = code === 503
            ? JSON.stringify({ ok: false, error: { code: 'remote-queue-full', message: 'DSH Remote 传输队列繁忙，请稍后重试' } })
            : code === 413
              ? JSON.stringify({ ok: false, error: { code: 'remote-response-too-large', message: '响应内容超过 DSH Remote 单条上限' } })
              : ''
          reply(code, body, false, true)
        }
      },
    })
    requests.set(id, res)
    // Dispatch exclusively to the existing phone API, never to an arbitrary URL.
    Promise.resolve()
      .then(() => {
        if (channel.closed || res.destroyed || res.writableEnded) return
        return dispatch(req, res)
      })
      .catch(() => res.destroy(true))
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
  let loginSession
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
    if (!account.state?.enabled || run !== generation || typeof WebSocket === 'undefined') return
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
    info: () => ({ enabled: Boolean(account.state?.enabled), registered: !!account.state,
      supported: typeof WebSocket !== 'undefined',
      status: typeof WebSocket === 'undefined' ? '需要 Node.js 22.13 或以上' : status,
      name: account.state?.device.name }),
    async configure({ action, code, email, password, provider, attempt }) {
      if (action === 'cancel') {
        if (loginSession?.attempt === attempt) loginSession = undefined
        return { cancelled: true }
      }
      if (['start', 'poll', 'login', 'enable'].includes(action) && typeof WebSocket === 'undefined') {
        throw new Error('DSH Remote 需要 Node.js 22.13 或以上')
      }
      if (action === 'providers') return { items: await account.providers() }
      if (action === 'start') {
        loginSession = { ...await account.startLogin(provider), attempt: randomUUID() }
        return { attempt: loginSession.attempt, scanUrl: loginSession.scanUrl }
      }
      if (action === 'poll') {
        if (!loginSession || attempt !== loginSession.attempt) throw new Error('DSH Remote 请重新选择登录平台')
        if (!await account.pollLogin(loginSession, 'Tether · ' + name,
          () => !disposed && loginSession?.attempt === attempt)) return { pending: true }
      } else if (action === 'login') {
        await account.login({ name: 'Tether · ' + name, code, email, password })
      } else if (account.state && (action === 'disable' || action === 'enable')) {
        await account.update(state => ({ ...state, enabled: action === 'enable' }))
      } else throw new Error('请先登记此电脑')
      loginSession = undefined
      if (disposed) return
      stop()
      void start(generation)
    },
  }
}

// Registration only advertises the endpoint. Remote enforces its local grant
// and authenticated peer, then Tether independently checks pairing and tokens.
export function registerRemoteStream(ctx, dispatch) {
  let registered = false
  ctx.inject?.(['dsHarnessRemote'], scope => {
    if (!scope.dsHarnessRemote?.registerPluginStream) return
    const handler = async (stream, deviceId) => {
      const channel = streamChannel({ deviceId }, packet => stream.write(packet), () => stream.close())
      serveChannel(channel, dispatch)
      try {
        while (!channel.closed) {
          const bytes = await stream.read()
          if (bytes === null) break
          channel.receive(bytes)
        }
      } finally { channel.close() }
    }
    try {
      scope.dsHarnessRemote.registerPluginStream(scope, endpoint, handler)
      registered = true
      scope.effect?.(() => () => { registered = false })
    } catch {
      ctx.logger?.warn?.('Remote stream registration failed. Load DSH Tether by package name dsh-native-bridge.')
    }
  })
  return () => registered
}
