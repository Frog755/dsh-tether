// ds-harness-remote packages/protocol at 92d6850 (MIT, see LICENSE.remote).
export function parseWireJson(input) {
  try {
    const text = typeof input === "string" ? input : new TextDecoder("utf-8", { fatal: true }).decode(input);
    const value = JSON.parse(text);
    const objects = [];
    for (let index = 0; index < text.length; index += 1) {
      const char = text[index];
      if (char === "{") objects.push(/* @__PURE__ */ new Set());
      else if (char === "[") objects.push(void 0);
      else if (char === "}" || char === "]") objects.pop();
      else if (char === '"') {
        const start = index;
        for (index += 1; index < text.length; index += 1) {
          if (text[index] === "\\") index += 1;
          else if (text[index] === '"') break;
        }
        let next = index + 1;
        while (next < text.length && /\s/u.test(text[next])) next += 1;
        if (text[next] !== ":") continue;
        const keys = objects[objects.length - 1];
        const key = JSON.parse(text.slice(start, index + 1));
        if (keys.has(key)) throw new Error("Duplicate JSON field.");
        keys.add(key);
      }
    }
    return value;
  } catch {
    throw new Error("Invalid wire JSON.");
  }
}
export const SECURE_FRAGMENT_CHUNK_BYTES = 48 * 1024;
export const MAX_SECURE_MESSAGE_BYTES = 4 * 1024 * 1024;
export const NEGOTIATED_SECURE_MESSAGE_BYTES = 16 * 1024 * 1024;
const MAX_SECURE_REASSEMBLY_BYTES = 32 * 1024 * 1024;
const SECURE_FRAGMENT_MAGIC = new Uint8Array([68, 83, 72, 70]);
const SECURE_FRAGMENT_VERSION = 1;
const SECURE_FRAGMENT_HEADER_BYTES = 17;
const MAX_IN_FLIGHT_SECURE_MESSAGES = 8;
export class SecureMessageCodec {
  nextMessageId = 1;
  assemblies = /* @__PURE__ */ new Map();
  messageLimit = MAX_SECURE_MESSAGE_BYTES;
  get maxMessageBytes() {
    return this.messageLimit;
  }
  enableLargeMessages() {
    this.messageLimit = NEGOTIATED_SECURE_MESSAGE_BYTES;
  }
  encode(message) {
    if (message.byteLength > this.messageLimit) {
      throw new Error("Secure message exceeds the reassembly limit.");
    }
    if (message.byteLength <= SECURE_FRAGMENT_CHUNK_BYTES) return [message];
    const messageId = this.nextMessageId;
    this.nextMessageId = messageId === 4294967295 ? 1 : messageId + 1;
    const total = Math.ceil(message.byteLength / SECURE_FRAGMENT_CHUNK_BYTES);
    const frames = [];
    for (let index = 0; index < total; index += 1) {
      const start = index * SECURE_FRAGMENT_CHUNK_BYTES;
      const chunk = message.subarray(start, Math.min(message.byteLength, start + SECURE_FRAGMENT_CHUNK_BYTES));
      const frame = new Uint8Array(SECURE_FRAGMENT_HEADER_BYTES + chunk.byteLength);
      frame.set(SECURE_FRAGMENT_MAGIC);
      frame[4] = SECURE_FRAGMENT_VERSION;
      const view = new DataView(frame.buffer);
      view.setUint32(5, messageId);
      view.setUint16(9, index);
      view.setUint16(11, total);
      view.setUint32(13, message.byteLength);
      frame.set(chunk, SECURE_FRAGMENT_HEADER_BYTES);
      frames.push(frame);
    }
    return frames;
  }
  decode(frame) {
    if (!isSecureFragment(frame)) {
      if (frame.byteLength > this.messageLimit) throw new Error("Secure message exceeds the reassembly limit.");
      return frame;
    }
    if (frame.byteLength < SECURE_FRAGMENT_HEADER_BYTES || frame[4] !== SECURE_FRAGMENT_VERSION) {
      throw new Error("Secure fragment header is invalid.");
    }
    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const messageId = view.getUint32(5);
    const index = view.getUint16(9);
    const total = view.getUint16(11);
    const totalBytes = view.getUint32(13);
    if (messageId === 0 || total < 2 || index >= total || totalBytes <= SECURE_FRAGMENT_CHUNK_BYTES || totalBytes > this.messageLimit || total !== Math.ceil(totalBytes / SECURE_FRAGMENT_CHUNK_BYTES)) {
      throw new Error("Secure fragment metadata is invalid.");
    }
    const expectedChunkBytes = Math.min(
      SECURE_FRAGMENT_CHUNK_BYTES,
      totalBytes - index * SECURE_FRAGMENT_CHUNK_BYTES
    );
    const chunk = frame.subarray(SECURE_FRAGMENT_HEADER_BYTES);
    if (chunk.byteLength !== expectedChunkBytes) throw new Error("Secure fragment length is invalid.");
    let assembly = this.assemblies.get(messageId);
    if (assembly === void 0) {
      if (index !== 0 || this.assemblies.size >= MAX_IN_FLIGHT_SECURE_MESSAGES) {
        throw new Error("Secure fragment sequence is invalid.");
      }
      let reservedBytes = totalBytes;
      for (const pending of this.assemblies.values()) reservedBytes += pending.totalBytes;
      if (reservedBytes > MAX_SECURE_REASSEMBLY_BYTES) throw new Error("Secure reassembly budget exceeded.");
      assembly = { total, totalBytes, receivedBytes: 0, chunks: [] };
      this.assemblies.set(messageId, assembly);
    }
    if (assembly.total !== total || assembly.totalBytes !== totalBytes || index !== assembly.chunks.length) {
      this.assemblies.delete(messageId);
      throw new Error("Secure fragment sequence is invalid.");
    }
    assembly.chunks.push(Uint8Array.from(chunk));
    assembly.receivedBytes += chunk.byteLength;
    if (assembly.chunks.length < total) return void 0;
    this.assemblies.delete(messageId);
    if (assembly.receivedBytes !== totalBytes) throw new Error("Secure message length is invalid.");
    const message = new Uint8Array(totalBytes);
    let offset = 0;
    for (const part of assembly.chunks) {
      message.set(part, offset);
      offset += part.byteLength;
    }
    return message;
  }
  reset() {
    this.nextMessageId = 1;
    this.messageLimit = MAX_SECURE_MESSAGE_BYTES;
    this.assemblies.clear();
  }
}
function isSecureFragment(frame) {
  if (frame.byteLength < SECURE_FRAGMENT_MAGIC.byteLength) return false;
  for (let index = 0; index < SECURE_FRAGMENT_MAGIC.byteLength; index += 1) {
    if (frame[index] !== SECURE_FRAGMENT_MAGIC[index]) return false;
  }
  return true;
}
