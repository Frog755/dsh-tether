import { negotiate } from './stream.js'
import { Control, envelope } from './channel.js'

export class RemoteClient {
  constructor(account) {
    this.account = account
    this.controls = new Map()
    this.channels = new Map()
  }

  close() {
    for (const control of this.controls.values()) control.close()
    this.controls.clear()
    this.channels.clear()
  }

  async open(hostId) {
    const peer = await this.account.verify(hostId)
    const url = await this.account.gateway(hostId)
    let control = this.controls.get(url)
    if (!control || control.closed) {
      control = new Control(this.account, url, () => {})
      this.controls.set(url, control)
    }
    await control.ready.promise
    const raw = await control.connect(peer)
    const channel = await negotiate(raw, this.account.uuid)
    channel.retire = () => {
      control.drop(raw)
      if (!control.pending && !control.channels.size) control.close()
    }
    this.attach(channel)
    return channel
  }

  channel(hostId) {
    let task = this.channels.get(hostId)
    if (!task) {
      task = this.open(hostId)
      this.channels.set(hostId, task)
      task.catch(() => { if (this.channels.get(hostId) === task) this.channels.delete(hostId) })
    }
    return task
  }

  attach(channel) {
    const pending = channel.pending = new Map()
    channel.onclose = () => {
      this.channels.delete(channel.peer.deviceId)
      for (const request of pending.values()) request.finish(new Error('DSH Remote 连接中断'))
    }
    channel.onmessage = ({ type, payload }) => {
      const request = pending.get(payload.requestId)
      if (!request) return
      if (type === 'event' && payload.name === 'tether.data') request.chunk(payload.data.body)
      if (type === 'rpc.response') request.finish(null, payload.result)
      if (type === 'rpc.error') request.finish(new Error('请确认电脑已启用 DSH Tether 中继'))
    }
  }

  request(hostId, params, signal, onChunk, probe = false) {
    return new Promise((resolve, reject) => {
      const id = this.account.uuid()
      let channel, timer, done = false
      const finish = (error, result) => {
        if (done) return
        done = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        channel?.pending.delete(id)
        if (error) reject(error)
        else resolve(result)
      }
      const abort = () => {
        finish(new Error('请求已取消或超时'))
        if (channel && !channel.closed) {
          // A silent peer may never deliver a close event. Retry on a new link,
          // without interrupting another request or closing a shared gateway.
          if (probe && params.method === 'GET' && params.path.endsWith('/instance') && !channel.pending.size) {
            channel.retire()
            return
          }
          try {
            channel.post(
              envelope(this.account.uuid(), 'rpc.request', { method: 'tether.cancel', params: { requestId: id } }),
              { control: true },
            )
          } catch (error) {
            if (error?.code !== 'remote/queue-full' && error?.code !== 'remote/message-too-large') {
              channel.close()
            }
          }
        }
      }
      const chunk = text => {
        clearTimeout(timer)
        timer = setTimeout(abort, 35000)
        onChunk?.(text)
      }
      if (signal?.aborted) return abort()
      signal?.addEventListener('abort', abort, { once: true })
      if (onChunk) timer = setTimeout(abort, 35000)
      this.channel(hostId).then(ch => {
        if (done) return
        channel = ch
        if (ch.closed) throw new Error('DSH Remote 已断开')
        ch.pending.set(id, { finish, chunk })
        ch.post(envelope(id, 'rpc.request', { method: 'tether.request', params }))
      }).catch(finish)
    })
  }
}
