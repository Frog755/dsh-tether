import { base64, chachaPoly, NqHandshake, noiseIk, sha256H } from './vendor.js'
import { parseWireJson, SecureMessageCodec } from './codec.js'
import { VERSION } from './account.js'

const utf8 = value => new TextEncoder().encode(value)
const invalid = () => { throw new Error('DSH Remote 协议校验失败') }
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

// The server only sees v1 control messages and authenticated Noise ciphertext.
export class Channel {
  constructor(account, peer, id, send) {
    const { device, privateKey } = account.state
    const initiator = device.role === 'client'
    const [host, client] = initiator ? [peer, device] : [device, peer]
    if (typeof id !== 'string' || !id || id.includes('\0')) invalid()
    this.id = id
    this.peer = peer
    this.target = device.deviceId
    this.send = send
    this.codec = new SecureMessageCodec()
    this.handshake = new NqHandshake(noiseIk(), {
      prologue: utf8(`DSH-REMOTE\0v=1\0connection=${id}\0host=${host.deviceId}\0client=${client.deviceId}`),
      initiator, rng: account.rng, cipher: chachaPoly, hash: sha256H,
      s: { secretKey: base64.decode(privateKey), publicKey: base64.decode(device.identityKey) },
      ...(initiator && { rs: base64.decode(peer.identityKey) }),
    })
    if (this.handshake.getName() !== 'Noise_IK_25519_ChaChaPoly_SHA256') invalid()
  }

  forward(type, payload) {
    if (this.closed) invalid()
    this.send(type, { connectionId: this.id, targetDeviceId: this.peer.deviceId, ...payload })
  }

  write(step) {
    const buffer = new Uint8Array(this.handshake.getNextMessageOverhead())
    this.handshake.writeMessage(new Uint8Array(), buffer)
    this.forward('secure.handshake', { step, data: base64.encode(buffer) })
  }

  accept(p, host) {
    if (!this.handshake || p.targetDeviceId !== this.target || p.step !== (host ? 1 : 2)) invalid()
    const bytes = base64.decode(p.data)
    if (this.handshake.readMessage(bytes, new Uint8Array(bytes.length)) !== 0 ||
        base64.encode(this.handshake.getRemoteStatic()) !== this.peer.identityKey) invalid()
    if (host) this.write(2)
    this.transport = this.handshake.finalize()
    this.handshake = null
  }

  post(message) {
    if (this.closed) throw Object.assign(new Error('DSH Remote 已断开'), { code: 'remote/closed' })
    const encoded = utf8(JSON.stringify(message))
    if (encoded.byteLength > this.codec.maxMessageBytes) {
      throw Object.assign(new Error('DSH Remote 消息过大'), { code: 'remote/message-too-large' })
    }
    const frames = this.codec.encode(encoded)
    for (const frame of frames) {
      const counter = Number(this.transport.sendingNonce())
      this.forward('relay', { counter, ciphertext: base64.encode(this.transport.sendVec(frame)) })
    }
    return true
  }

  receive(p) {
    if (!this.transport || p.targetDeviceId !== this.target ||
        p.counter !== Number(this.transport.receivingNonce())) invalid()
    const bytes = this.codec.decode(this.transport.receiveVec(base64.decode(p.ciphertext)))
    if (!bytes) return
    const message = parseWireJson(bytes)
    if (message.v !== 1 || !message.id || !message.payload) invalid()
    this.onmessage(message)
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.transport = this.handshake = null
    this.codec.reset()
    this.onclose?.()
  }
}

export function envelope(id, type, payload) {
  return { v: 1, id, type, timestamp: Date.now(), payload }
}

// One control socket per device/gateway. v1 accepted frames omit the Host ID,
// so serialize only connection setup and multiplex the established channels.
export class Control {
  constructor(account, url, onChannel) {
    this.account = account
    this.host = account.role === 'host'
    this.onChannel = onChannel
    this.channels = new Map()
    this.ready = deferred()
    this.queue = Promise.resolve()
    this.socket = new WebSocket(url)
    this.timer = setTimeout(() => this.close(), 15000)
    this.socket.onopen = async () => {
      try {
        const { role, deviceId } = account.state.device
        this.send('hello', { role, deviceId, accessToken: await account.token(), protocols: [1],
          clientVersion: VERSION, capabilities: ['transport.relay', 'tether.bridge.v1'] })
      } catch (error) { this.close(error) }
    }
    this.socket.onmessage = ({ data }) => {
      try {
        if (typeof data !== 'string' || data.length > 1048576) invalid()
        const { v, type, payload, id, timestamp } = parseWireJson(data)
        if (v !== 1 || typeof id !== 'string' || !id || !Number.isSafeInteger(timestamp) || !payload ||
            (type !== 'relay' && utf8(data).length > 65536)) invalid()
        this.handle(type, payload)
      } catch (error) { this.close(error) }
    }
    this.socket.onclose = this.socket.onerror = () => this.close()
  }

  send = (type, payload) => {
    if (this.closed || this.socket.readyState !== 1 || this.socket.bufferedAmount > 8 * 1024 * 1024) {
      this.close()
      throw new Error('DSH Remote 连接不可用')
    }
    this.socket.send(JSON.stringify(envelope(this.account.uuid(), type, payload)))
  }

  connect(peer) {
    const task = this.queue.then(async () => {
      await this.ready.promise
      for (const channel of this.channels.values()) {
        if (channel.peer.deviceId === peer.deviceId && !channel.closed) return channel
      }
      const pending = this.pending = { peer, ...deferred() }
      const timer = setTimeout(() => this.close(), 15000)
      try {
        this.send('connect.request', { hostDeviceId: peer.deviceId, preferredTransports: ['relay'] })
        return await pending.promise
      } finally {
        clearTimeout(timer)
        this.pending = null
      }
    })
    this.queue = task.catch(() => {})
    return task
  }

  async incoming(p) {
    const { connectionId, clientDeviceId, clientIdentityKey } = p
    try {
      if (p.authorization !== 'account' || typeof clientIdentityKey !== 'string' ||
          !p.preferredTransports?.includes('relay') || this.channels.has(connectionId)) invalid()
      const peer = await this.account.verify(clientDeviceId, clientIdentityKey)
      if (this.closed) return
      for (const ch of this.channels.values()) {
        if (ch.peer.deviceId === clientDeviceId) this.drop(ch)
      }
      const ch = new Channel(this.account, peer, connectionId, this.send)
      this.channels.set(connectionId, ch)
      this.send('connect.accepted', { connectionId })
    } catch {
      if (!this.closed) this.send('connect.rejected', { connectionId })
    }
  }

  handle(type, p) {
    if (this.closed) return
    this.lastSeen = Date.now()
    if (type === 'ping') return this.send('pong', { nonce: p.nonce })
    if (type === 'hello.ack') {
      if (this.online || p.protocol !== 1 || !p.capabilities?.includes('transport.relay')) invalid()
      this.online = true
      clearTimeout(this.timer)
      const interval = Math.max(3000, Number(p.heartbeatIntervalMs) || 25000)
      this.watch = setInterval(() => { if (Date.now() - this.lastSeen > interval * 3) this.close() }, interval)
      return this.ready.resolve(this)
    }
    if (!this.online) invalid()
    const id = p.connectionId
    const ch = this.channels.get(id)
    if (type === 'error' || type === 'connect.rejected') {
      if (ch) return this.drop(ch)
      // A revoked stream may already be gone when the gateway retires its link.
      if (id && p.code === 'CONNECTION_REPLACED') return
      if (!this.host) this.close(new Error('DSH Remote 连接失败，请确认目标电脑在线'))
      return
    }
    if (type === 'connect.incoming' && this.host) {
      void this.incoming(p).catch(() => this.close())
    } else if (type === 'connect.accepted' && !this.host) {
      if (ch || !this.pending || this.pending.id) invalid()
      this.pending.id = id
      const next = new Channel(this.account, this.pending.peer, id, this.send)
      this.channels.set(id, next)
      next.write(1)
    } else if (ch) {
      try {
        if (type === 'secure.handshake') {
          ch.accept(p, this.host)
          this.onChannel(ch)
          if (!this.host) this.pending.resolve(ch)
        } else if (type === 'relay') ch.receive(p)
      } catch { this.drop(ch) }
    }
  }

  drop(ch) {
    this.channels.delete(ch.id)
    ch.close()
    if (this.pending?.id === ch.id) this.pending.reject(new Error('DSH Remote 握手失败'))
  }

  close(error = new Error('DSH Remote 已断开')) {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.timer)
    clearInterval(this.watch)
    this.ready.reject(error)
    this.pending?.reject(error)
    for (const ch of this.channels.values()) this.drop(ch)
    this.socket.close()
    this.onclose?.()
  }
}
