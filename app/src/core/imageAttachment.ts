import type { ImageAttachment } from './types.ts';

export const MAX_IMAGE_ATTACHMENTS = 4;

/** Host `/session/send` enforces a 12 MiB HTTP JSON body limit. */
export const HTTP_MAX_REQUEST_BODY_BYTES = 12 * 1024 * 1024;
/** Built-in & plugin DSH Remote channels enforce a 4 MiB encrypted message limit. */
export const REMOTE_MAX_SECURE_MESSAGE_BYTES = 4 * 1024 * 1024;
/** Reserve headroom for Remote RPC envelope framing, UUIDs, auth header, and JSON escaping. */
export const REMOTE_ENVELOPE_SAFETY_MARGIN_BYTES = 4 * 1024;

/**
 * Pick-time Base64 total image budgets (leaving headroom for text prompt & JSON/envelope overhead):
 * - Direct HTTP(S): 10.5 MiB Base64 (~7.87 MiB raw) inside the 12 MiB HTTP body limit.
 * - DSH Remote: 3.75 MiB Base64 (~2.81 MiB raw) inside the 4 MiB secure message limit.
 */
export const HTTP_MAX_IMAGE_BASE64_BYTES = Math.floor(10.5 * 1024 * 1024);
export const REMOTE_MAX_IMAGE_BASE64_BYTES = Math.floor(3.75 * 1024 * 1024);
/** Backwards-compatible alias for direct HTTP Base64 budget. */
export const MAX_IMAGE_TOTAL_BASE64_BYTES = HTTP_MAX_IMAGE_BASE64_BYTES;

/** File upload raw-byte limits before Base64 (+33%) expansion. */
export const HTTP_MAX_UPLOAD_FILE_BYTES = 8 * 1024 * 1024;
export const REMOTE_MAX_UPLOAD_FILE_BYTES = Math.floor(2.8 * 1024 * 1024);

export function getImageBase64Budget(isRemote: boolean): number {
  return isRemote ? REMOTE_MAX_IMAGE_BASE64_BYTES : HTTP_MAX_IMAGE_BASE64_BYTES;
}

export function getUploadFileMaxBytes(isRemote: boolean): number {
  return isRemote ? REMOTE_MAX_UPLOAD_FILE_BYTES : HTTP_MAX_UPLOAD_FILE_BYTES;
}

/**
 * Pure UTF-8 byte length calculation (works identically in Hermes RN and Node without Buffer).
 */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * Measure exact serialized wire bytes for a request body on either direct HTTP(S)
 * or DSH Remote (`tether.request` RPC envelope with double-JSON-encoded body string).
 */
export function measureRequestWireBytes(opts: {
  bodyJson: string;
  isRemote: boolean;
  path?: string;
  method?: string;
  authorization?: string;
}): number {
  if (!opts.isRemote) {
    return utf8ByteLength(opts.bodyJson);
  }
  const sampleEnvelope = JSON.stringify({
    v: 1,
    id: '00000000-0000-4000-8000-000000000000',
    type: 'rpc.request',
    timestamp: 1700000000000,
    payload: {
      method: 'tether.request',
      params: {
        path: opts.path ?? '/api/companion/v1/session/send',
        method: opts.method ?? 'POST',
        ...(opts.authorization ? { authorization: opts.authorization } : {}),
        body: opts.bodyJson,
      },
    },
  });
  return utf8ByteLength(sampleEnvelope);
}

export function getRequestWireLimitBytes(isRemote: boolean): number {
  return isRemote
    ? REMOTE_MAX_SECURE_MESSAGE_BYTES - REMOTE_ENVELOPE_SAFETY_MARGIN_BYTES
    : HTTP_MAX_REQUEST_BODY_BYTES;
}

export function formatPayloadTooLargeMessage(opts: {
  isRemote: boolean;
  hasImages?: boolean;
  originalImage?: boolean;
}): string {
  if (opts.isRemote) {
    if (opts.hasImages) {
      return opts.originalImage
        ? '当前通过 DSH Remote 连接，单次请求超过 4 MiB 上限，请切换“压缩”模式或减少图片数量'
        : '当前通过 DSH Remote 连接，单次请求超过 4 MiB 上限，请减少图片数量或精简文本';
    }
    return '当前通过 DSH Remote 连接，单次请求超过 4 MiB 上限，请缩减发送内容';
  }
  if (opts.hasImages) {
    return opts.originalImage
      ? '单次发送内容超过宿主 12 MiB 上限，请切换“压缩”模式或减少图片数量'
      : '单次发送内容超过宿主 12 MiB 上限，请减少图片数量';
  }
  return '单次发送内容超过宿主 12 MiB 上限，请缩减发送内容';
}

export function validateSerializedRequestSize(opts: {
  bodyJson: string;
  isRemote: boolean;
  path?: string;
  method?: string;
  authorization?: string;
  hasImages?: boolean;
  originalImage?: boolean;
}): { ok: true; wireBytes: number; limitBytes: number } | { ok: false; wireBytes: number; limitBytes: number; message: string } {
  const wireBytes = measureRequestWireBytes(opts);
  const limitBytes = getRequestWireLimitBytes(opts.isRemote);
  if (wireBytes > limitBytes) {
    return {
      ok: false,
      wireBytes,
      limitBytes,
      message: formatPayloadTooLargeMessage({
        isRemote: opts.isRemote,
        hasImages: opts.hasImages,
        originalImage: opts.originalImage,
      }),
    };
  }
  return { ok: true, wireBytes, limitBytes };
}

export function buildSendMessageBody(params: {
  sessionId: string;
  text: string;
  images?: Array<{
    mediaType: ImageAttachment['mediaType'];
    data: string;
    name?: string;
  }>;
  mode?: 'queue' | 'steer';
  requestId?: string;
  clientTimeZone?: string;
  modelSelection?: { provider: string; model: string; reasoningEffort?: string } | null;
}): Record<string, unknown> {
  const content: Array<Record<string, unknown>> = [];
  if (params.text.trim()) {
    content.push({ type: 'text', text: params.text });
  }
  if (params.images && params.images.length > 0) {
    for (const img of params.images) {
      content.push({
        type: 'image',
        mediaType: img.mediaType,
        data: img.data,
        ...(img.name ? { name: img.name } : {}),
      });
    }
  }
  return {
    sessionId: params.sessionId,
    content,
    ...(params.mode ? { mode: params.mode } : {}),
    ...(params.requestId ? { requestId: params.requestId } : {}),
    ...(params.clientTimeZone ? { clientTimeZone: params.clientTimeZone } : {}),
    ...(params.modelSelection ? { modelSelection: params.modelSelection } : {}),
  };
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < BASE64_ALPHABET.length; i++) {
  BASE64_LOOKUP[BASE64_ALPHABET.charCodeAt(i)] = i;
}

const MIME_TO_EXT: Record<ImageAttachment['mediaType'], string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

/**
 * Strip optional data-URI prefix and any ASCII whitespace/newlines from a Base64 payload.
 */
export function normalizeBase64Payload(raw: string): string {
  const trimmed = raw.trim();
  const dataUriMatch = /^data:[^;,]+;base64,/i.exec(trimmed);
  const body = dataUriMatch ? trimmed.slice(dataUriMatch[0].length) : trimmed;
  return body.replace(/\s+/g, '');
}

/**
 * Decode up to `maxBytes` from the head of a Base64 string without relying on Node `Buffer` or `atob`.
 */
function decodeBase64Prefix(base64: string, maxBytes: number): Uint8Array {
  const out = new Uint8Array(maxBytes);
  let outLen = 0;
  let buf = 0;
  let bits = 0;

  for (let i = 0; i < base64.length && outLen < maxBytes; i++) {
    const code = base64.charCodeAt(i);
    if (code === 61 /* '=' */) break;
    if (code >= 128) return out.subarray(0, outLen);
    const val = BASE64_LOOKUP[code];
    if (val < 0) continue;
    buf = (buf << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[outLen++] = (buf >> bits) & 0xff;
    }
  }
  return out.subarray(0, outLen);
}

/**
 * Sniff actual image MIME type from Base64 file signature bytes.
 * Returns `null` when bytes do not match JPEG, PNG, WebP, or GIF.
 */
export function detectImageMediaTypeFromBase64(
  rawBase64: string,
): ImageAttachment['mediaType'] | null {
  const clean = normalizeBase64Payload(rawBase64);
  if (clean.length < 12) return null;
  const bytes = decodeBase64Prefix(clean, 12);
  if (bytes.length < 3) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  // GIF: GIF87a or GIF89a
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif';
  }
  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

export function normalizeImageFileName(
  fileName: string | null | undefined,
  mediaType: ImageAttachment['mediaType'],
  fallbackPrefix: 'photo' | 'image',
  timestamp = Date.now(),
): string {
  const ext = MIME_TO_EXT[mediaType];
  const raw = fileName?.trim();
  if (!raw) return `${fallbackPrefix}-${timestamp}.${ext}`;
  const dotIdx = raw.lastIndexOf('.');
  if (dotIdx > 0 && dotIdx < raw.length - 1) {
    const base = raw.slice(0, dotIdx);
    const currentExt = raw.slice(dotIdx + 1).toLowerCase();
    const matches =
      (mediaType === 'image/jpeg' && (currentExt === 'jpg' || currentExt === 'jpeg')) ||
      currentExt === ext;
    return matches ? raw : `${base}.${ext}`;
  }
  return `${raw}.${ext}`;
}

export function totalAttachmentsBase64Bytes(items: readonly ImageAttachment[]): number {
  let total = 0;
  for (const item of items) {
    total += item.data.length;
  }
  return total;
}

export type PreparedImageResult =
  | { ok: true; attachment: ImageAttachment }
  | { ok: false; reason: 'empty' | 'unsupported-format' | 'too-large' };

export function prepareImageAttachment(
  asset: {
    uri: string;
    base64?: string | null;
    fileName?: string | null;
    mimeType?: string | null;
  },
  opts: {
    existingBase64Bytes: number;
    fallbackPrefix: 'photo' | 'image';
    isRemote?: boolean;
    maxTotalBase64Bytes?: number;
    timestamp?: number;
  },
): PreparedImageResult {
  if (!asset.base64) return { ok: false, reason: 'empty' };
  const data = normalizeBase64Payload(asset.base64);
  if (!data) return { ok: false, reason: 'empty' };

  const mediaType = detectImageMediaTypeFromBase64(data);
  if (!mediaType) return { ok: false, reason: 'unsupported-format' };

  const budget = opts.maxTotalBase64Bytes ?? getImageBase64Budget(Boolean(opts.isRemote));
  if (opts.existingBase64Bytes + data.length > budget) {
    return { ok: false, reason: 'too-large' };
  }

  return {
    ok: true,
    attachment: {
      uri: asset.uri,
      mediaType,
      data,
      name: normalizeImageFileName(asset.fileName, mediaType, opts.fallbackPrefix, opts.timestamp),
    },
  };
}

export function mergeImageAttachmentsWithBudget(
  existing: readonly ImageAttachment[],
  incoming: readonly ImageAttachment[],
  opts: { isRemote: boolean; maxTotalBase64Bytes?: number },
): {
  merged: ImageAttachment[];
  addedCount: number;
  skippedCountLimit: number;
  skippedSizeLimit: number;
} {
  const budget = opts.maxTotalBase64Bytes ?? getImageBase64Budget(opts.isRemote);
  const merged = [...existing];
  let runningBytes = totalAttachmentsBase64Bytes(existing);
  let addedCount = 0;
  let skippedCountLimit = 0;
  let skippedSizeLimit = 0;

  for (const item of incoming) {
    if (merged.length >= MAX_IMAGE_ATTACHMENTS) {
      skippedCountLimit += 1;
      continue;
    }
    if (runningBytes + item.data.length > budget) {
      skippedSizeLimit += 1;
      continue;
    }
    merged.push(item);
    runningBytes += item.data.length;
    addedCount += 1;
  }

  return { merged, addedCount, skippedCountLimit, skippedSizeLimit };
}

export type AtomicAttachmentMergePlan =
  | { ok: true; merged: ImageAttachment[] }
  | { ok: false; reason: 'count-limit' | 'size-limit'; skippedCount: number };

/**
 * Atomic merge check for restoring failed message attachments into an existing draft.
 * Either every incoming attachment fits within count & byte budgets, or nothing is modified.
 */
export function planAtomicAttachmentMerge(
  existing: readonly ImageAttachment[],
  incoming: readonly ImageAttachment[],
  opts: { isRemote: boolean; maxTotalBase64Bytes?: number },
): AtomicAttachmentMergePlan {
  if (incoming.length === 0) {
    return { ok: true, merged: [...existing] };
  }
  const result = mergeImageAttachmentsWithBudget(existing, incoming, opts);
  if (result.skippedSizeLimit > 0) {
    return { ok: false, reason: 'size-limit', skippedCount: result.skippedSizeLimit };
  }
  if (result.skippedCountLimit > 0) {
    return { ok: false, reason: 'count-limit', skippedCount: result.skippedCountLimit };
  }
  return { ok: true, merged: result.merged };
}
