import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_IMAGE_TOTAL_BASE64_BYTES,
  detectImageMediaTypeFromBase64,
  normalizeBase64Payload,
  normalizeImageFileName,
  prepareImageAttachment,
} from '../src/core/imageAttachment.ts';

function toBase64(bytes: number[]): string {
  return Buffer.from(bytes).toString('base64');
}

const JPEG_B64 = toBase64([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const PNG_B64 = toBase64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const WEBP_B64 = toBase64([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
const GIF_B64 = toBase64([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00]);
const HEIC_B64 = toBase64([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]);

test('detects JPEG, PNG, WebP, and GIF from Base64 file headers', () => {
  assert.equal(detectImageMediaTypeFromBase64(JPEG_B64), 'image/jpeg');
  assert.equal(detectImageMediaTypeFromBase64(PNG_B64), 'image/png');
  assert.equal(detectImageMediaTypeFromBase64(WEBP_B64), 'image/webp');
  assert.equal(detectImageMediaTypeFromBase64(GIF_B64), 'image/gif');
  assert.equal(detectImageMediaTypeFromBase64(HEIC_B64), null);
  assert.equal(detectImageMediaTypeFromBase64(''), null);
});

test('strips data URI prefixes and line wraps when normalizing Base64 payloads', () => {
  const wrapped = `data:image/png;base64,${JPEG_B64.slice(0, 6)}\r\n${JPEG_B64.slice(6)} `;
  assert.equal(normalizeBase64Payload(wrapped), JPEG_B64);
  assert.equal(detectImageMediaTypeFromBase64(wrapped), 'image/jpeg');
});

test('compressed PNG exported as JPEG bytes is labeled image/jpeg and normalized to .jpg', () => {
  const prepared = prepareImageAttachment(
    {
      uri: 'file:///cache/screenshot.png',
      mimeType: 'image/png',
      fileName: 'screenshot.png',
      base64: JPEG_B64,
    },
    { existingBase64Bytes: 0, fallbackPrefix: 'image', timestamp: 12345 },
  );
  assert.equal(prepared.ok, true);
  if (!prepared.ok) return;
  assert.equal(prepared.attachment.mediaType, 'image/jpeg');
  assert.equal(prepared.attachment.name, 'screenshot.jpg');
  assert.equal(prepared.attachment.data, JPEG_B64);
});

test('original PNG preserves image/png and .png extension', () => {
  const prepared = prepareImageAttachment(
    {
      uri: 'file:///cache/screenshot.png',
      mimeType: 'image/jpeg',
      fileName: 'screenshot.png',
      base64: PNG_B64,
    },
    { existingBase64Bytes: 0, fallbackPrefix: 'image', timestamp: 12345 },
  );
  assert.equal(prepared.ok, true);
  if (!prepared.ok) return;
  assert.equal(prepared.attachment.mediaType, 'image/png');
  assert.equal(prepared.attachment.name, 'screenshot.png');
});

test('rejects unsupported formats and batches exceeding the host Base64 payload budget', () => {
  const unsupported = prepareImageAttachment(
    { uri: 'file:///cache/photo.heic', mimeType: 'image/heic', base64: HEIC_B64 },
    { existingBase64Bytes: 0, fallbackPrefix: 'photo' },
  );
  assert.deepEqual(unsupported, { ok: false, reason: 'unsupported-format' });

  const tooLarge = prepareImageAttachment(
    { uri: 'file:///cache/big.jpg', mimeType: 'image/jpeg', base64: JPEG_B64 },
    {
      existingBase64Bytes: MAX_IMAGE_TOTAL_BASE64_BYTES - 4,
      fallbackPrefix: 'image',
    },
  );
  assert.deepEqual(tooLarge, { ok: false, reason: 'too-large' });
});

test('normalizes missing or mismatched image file names consistently', () => {
  assert.equal(normalizeImageFileName(undefined, 'image/webp', 'image', 99), 'image-99.webp');
  assert.equal(normalizeImageFileName('IMG_001.JPEG', 'image/jpeg', 'photo', 99), 'IMG_001.JPEG');
  assert.equal(normalizeImageFileName('shot.png', 'image/jpeg', 'image', 99), 'shot.jpg');
  assert.equal(normalizeImageFileName('noext', 'image/png', 'image', 99), 'noext.png');
});
