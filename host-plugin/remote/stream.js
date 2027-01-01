// DS Harness Remote 0.6.13 plugin.stream.v1 (docs/protocol.md §16).
// One ordered byte stream carries length-prefixed Tether envelopes, including SSE.
import { MAX_SECURE_MESSAGE_BYTES, parseWireJson } from './codec.js'
import { base64 } from './vendor.js'
import { envelope } from './channel.js'

export const endpoint = 'tether/companion'
const chunkSize = 24 * 1024
const HIGH_WATER_BYTES = MAX_SECURE_MESSAGE_BYTES
const MAX_QUEUED_BYTES = MAX_SECURE_MESSAGE_BYTES * 2
const CONTROL_RESERVE_BYTES = 256 * 1024
const MAX_CONTROL_MESSAGE_BYTES = 16 * 1024
const unavailable = () => new Error('请在电脑 Remote 设置 → 第三方插件授权中允许 DSH Tether（dsh-native-bridge）')

function isControlEnvelope(message, byteLength, options) {
  if (byteLength > MAX_CONTROL_MESSAGE_BYTES) return false
  if (options?.control) return true
  return message?.payload?.method === 'tether.cancel' || message?.type === 'rpc.error'
}

export function streamChannel(peer, write, shutdown) {
  let queued = 0, queue = Promise.resolve()
  let buffer = new Uint8Array(4), used = 0, header = true
  return {
    peer,
    closed: false,
    close() {
      if (this.closed) return
      this.closed = true
      this.onclose?.()
      shutdown()
    },
    post(message, options) {
      if (this.closed) return false
      const bytes = new TextEncoder().encode(JSON.stringify(message))
      if (bytes.length > MAX_SECURE_MESSAGE_BYTES) {
        throw Object.assign(new Error('DSH Remote 消息过大'), { code: 'remote/message-too-large' })
      }
      const limit = isControlEnvelope(message, bytes.length, options)
        ? MAX_QUEUED_BYTES + CONTROL_RESERVE_BYTES
        : MAX_QUEUED_BYTES
      if (queued + bytes.length > limit) {
        throw Object.assign(new Error('DSH Remote 传输队列已满，请稍后重试'), {
          code: 'remote/queue-full',
          retryable: true,
        })
      }
      queued += bytes.length
      const packet = new Uint8Array(bytes.length + 4)
      new DataView(packet.buffer).setUint32(0, bytes.length)
      packet.set(bytes, 4)
      queue = queue.then(async () => {
        try {
          if (!this.closed) await write(packet)
        } finally {
          const wasHigh = queued >= HIGH_WATER_BYTES
          const wasControlSaturated = queued > MAX_QUEUED_BYTES
          queued = Math.max(0, queued - bytes.length)
          if (
            !this.closed &&
            (
              (wasHigh && queued < HIGH_WATER_BYTES) ||
              (wasControlSaturated && queued <= MAX_QUEUED_BYTES) ||
              (wasHigh && queued === 0)
            )
          ) {
            try { this.ondrain?.() } catch {}
          }
        }
      }).catch(() => this.close())
      return queued < HIGH_WATER_BYTES
    },
    receive(bytes) {
      for (let pos = 0; !this.closed && pos < bytes.length;) {
        const count = Math.min(buffer.length - used, bytes.length - pos)
        buffer.set(bytes.subarray(pos, pos + count), used)
        pos += count
        used += count
        if (used !== buffer.length) continue
        if (header) {
          const size = new DataView(buffer.buffer).getUint32(0)
          if (!size || size > MAX_SECURE_MESSAGE_BYTES) throw new Error('DSH Remote 消息长度无效')
          buffer = new Uint8Array(size)
        } else {
          const message = parseWireJson(buffer)
          if (message?.v !== 1 || !message.id || !message.payload) throw new Error('DSH Remote 消息无效')
          this.onmessage(message)
          buffer = new Uint8Array(4)
        }
        header = !header
        used = 0
      }
    },
  }
}

// Official streams use standard padded base64. Noise uses unpadded base64url.
function encode(bytes) {
  const text = base64.encode(bytes).replace(/-/g, '+').replace(/_/g, '/')
  return text + '='.repeat((4 - text.length % 4) % 4)
}

export async function negotiate(channel, uuid) {
  const pending = new Map()
  const id = uuid()
  let stream, outgoing = 0, incoming = 0
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const requestId = uuid()
    const timer = setTimeout(() => channel.close(), 30000)
    const finish = (error, result) => {
      clearTimeout(timer)
      pending.delete(requestId)
      if (error) reject(error)
      else resolve(result)
    }
    pending.set(requestId, finish)
    try { channel.post(envelope(requestId, 'rpc.request', { method, params })) }
    catch (error) { finish(error) }
  })
  const send = async frame => {
    const result = await rpc('plugin.stream', { ...frame, id })
    if (result?.id !== id) throw unavailable()
  }
  channel.onclose = () => {
    for (const finish of pending.values()) finish(new Error('DSH Remote 连接中断'))
    stream?.close()
  }
  channel.onmessage = ({ type, payload }) => {
    if (type === 'rpc.response' || type === 'rpc.error') {
      pending.get(payload.requestId)?.(type === 'rpc.error' ? unavailable() : null, payload.result)
    } else if (type === 'event' && payload.event === 'plugin.stream.frame' && payload.data?.id === id) {
      const { op, bytes, seq } = payload.data
      if (!stream || op !== 'data' || seq !== incoming++ || typeof bytes !== 'string' ||
          !bytes.length || bytes.length > 32768) return channel.close()
      const chunk = base64.decode(bytes.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''))
      if (encode(chunk) !== bytes) return channel.close()
      stream.receive(chunk)
      void send({ op: 'ack', seq }).catch(() => channel.close())
    }
  }
  try {
    const description = await rpc('harness.transport.describe', {})
    // Built-in Tether hosts return this response; no separate plugin grant is needed.
    if (description?.status === 400 && description.body === '') return channel
    if (!description?.capabilities?.includes('plugin.stream.v1')) {
      throw new Error('请更新电脑的 ds-harness-remote 插件并允许 DSH Tether')
    }
    stream = streamChannel(channel.peer, async packet => {
      for (let pos = 0; pos < packet.length; pos += chunkSize) {
        await send({ op: 'data', seq: outgoing++, bytes: encode(packet.subarray(pos, pos + chunkSize)) })
      }
    }, () => channel.close())
    await send({ op: 'open', deviceId: channel.peer.deviceId, packageName: 'dsh-native-bridge', endpoint })
    return stream
  } catch (error) {
    channel.close()
    throw error
  }
}
