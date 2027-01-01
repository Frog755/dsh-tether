import type { ImageAttachment } from './types.ts';

export const MAX_IMAGE_ATTACHMENTS = 4;
/**
 * Host `/session/send` enforces a 12 MiB JSON body limit.
 * Base64 expands raw bytes by ~4/3, so cap total Base64 image data at 10.5 MiB
 * (~7.87 MiB raw) to leave comfortable headroom for prompt text and JSON framing.
 */
export const MAX_IMAGE_TOTAL_BASE64_BYTES = Math.floor(10.5 * 1024 * 1024);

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
    maxTotalBase64Bytes?: number;
    timestamp?: number;
  },
): PreparedImageResult {
  if (!asset.base64) return { ok: false, reason: 'empty' };
  const data = normalizeBase64Payload(asset.base64);
  if (!data) return { ok: false, reason: 'empty' };

  const mediaType = detectImageMediaTypeFromBase64(data);
  if (!mediaType) return { ok: false, reason: 'unsupported-format' };

  const budget = opts.maxTotalBase64Bytes ?? MAX_IMAGE_TOTAL_BASE64_BYTES;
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
