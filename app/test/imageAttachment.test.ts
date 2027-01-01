import assert from 'node:assert/strict';
import test from 'node:test';
import { BridgeApiError, DshBridgeClient } from '../src/core/client.ts';
import {
  HTTP_MAX_IMAGE_BASE64_BYTES,
  MAX_IMAGE_TOTAL_BASE64_BYTES,
  REMOTE_MAX_IMAGE_BASE64_BYTES,
  buildSendMessageBody,
  detectImageMediaTypeFromBase64,
  mergeImageAttachmentsWithBudget,
  normalizeBase64Payload,
  normalizeImageFileName,
  planAtomicAttachmentMerge,
  prepareImageAttachment,
  validateSerializedRequestSize,
} from '../src/core/imageAttachment.ts';
import { installRelay } from '../src/core/remote.ts';

function toBase64(bytes: number[]): string {
  return Buffer.from(bytes).toString('base64');
}

const JPEG_B64 = toBase64([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const PNG_B64 = toBase64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const WEBP_B64 = toBase64([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
const GIF_B64 = toBase64([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00]);
const HEIC_B64 = toBase64([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]);

function makeLargeJpegBase64(rawBytes: number): string {
  const buf = Buffer.alloc(rawBytes, 0xab);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  buf[3] = 0xe0;
  return buf.toString('base64');
}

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

test('rejects unsupported formats and batches exceeding HTTP or Remote budgets', () => {
  const unsupported = prepareImageAttachment(
    { uri: 'file:///cache/photo.heic', mimeType: 'image/heic', base64: HEIC_B64 },
    { existingBase64Bytes: 0, fallbackPrefix: 'photo' },
  );
  assert.deepEqual(unsupported, { ok: false, reason: 'unsupported-format' });

  const tooLargeHttp = prepareImageAttachment(
    { uri: 'file:///cache/big.jpg', mimeType: 'image/jpeg', base64: JPEG_B64 },
    {
      existingBase64Bytes: MAX_IMAGE_TOTAL_BASE64_BYTES - 4,
      fallbackPrefix: 'image',
    },
  );
  assert.deepEqual(tooLargeHttp, { ok: false, reason: 'too-large' });

  // A 3 MiB raw JPEG (~4 MiB Base64) passes HTTP pick budget, but MUST be rejected in Remote mode.
  const threeMibJpeg = makeLargeJpegBase64(3 * 1024 * 1024);
  const onHttp = prepareImageAttachment(
    { uri: 'file:///cache/photo3m.jpg', base64: threeMibJpeg },
    { existingBase64Bytes: 0, fallbackPrefix: 'photo', isRemote: false },
  );
  assert.equal(onHttp.ok, true);

  const onRemote = prepareImageAttachment(
    { uri: 'file:///cache/photo3m.jpg', base64: threeMibJpeg },
    { existingBase64Bytes: 0, fallbackPrefix: 'photo', isRemote: true },
  );
  assert.deepEqual(onRemote, { ok: false, reason: 'too-large' });
});

test('Remote client rejects oversized serialized request before touching relay channel', async () => {
  const threeMibJpeg = makeLargeJpegBase64(3 * 1024 * 1024);
  let relayCalled = 0;
  installRelay(async () => {
    relayCalled += 1;
    return { status: 202, body: JSON.stringify({ ok: true, kind: 'prompt' }) };
  });

  const remoteClient = new DshBridgeClient({
    baseUrl: 'dshremote://01234567-89ab-4cde-8f01-23456789abcd',
    deviceToken: 'tok_secret_123',
  });
  assert.equal(remoteClient.isRemoteTransport(), true);

  // Pre-send validation catches it before clearing composer.
  const preCheck = remoteClient.validateSendMessagePayload(
    {
      sessionId: 'sess-1',
      text: 'check image',
      images: [{ mediaType: 'image/jpeg', data: threeMibJpeg, name: 'photo.jpg' }],
    },
    true,
  );
  assert.equal(preCheck.ok, false);

  // Direct client.sendMessage also refuses with 413 without calling relay.
  await assert.rejects(
    () =>
      remoteClient.sendMessage({
        sessionId: 'sess-1',
        text: 'check image',
        images: [{ mediaType: 'image/jpeg', data: threeMibJpeg, name: 'photo.jpg' }],
      }),
    (err: unknown) => err instanceof BridgeApiError && err.status === 413 && err.code === 'payload-too-large',
  );
  assert.equal(relayCalled, 0);

  // A 1.5 MiB raw JPEG (~2 MiB Base64) succeeds cleanly over Remote.
  const smallJpeg = makeLargeJpegBase64(1.5 * 1024 * 1024);
  const smallCheck = validateSerializedRequestSize({
    bodyJson: JSON.stringify(
      buildSendMessageBody({
        sessionId: 'sess-1',
        text: 'ok',
        images: [{ mediaType: 'image/jpeg', data: smallJpeg }],
      }),
    ),
    isRemote: true,
    hasImages: true,
  });
  assert.equal(smallCheck.ok, true);
  await remoteClient.sendMessage({
    sessionId: 'sess-1',
    text: 'ok',
    images: [{ mediaType: 'image/jpeg', data: smallJpeg }],
  });
  assert.equal(relayCalled, 1);
});

test('mergeImageAttachmentsWithBudget enforces both total bytes and count limits', () => {
  const halfHttp = makeLargeJpegBase64(Math.floor((HTTP_MAX_IMAGE_BASE64_BYTES * 0.6 * 3) / 4));
  const imgA = { uri: 'a', mediaType: 'image/jpeg' as const, data: halfHttp, name: 'a.jpg' };
  const imgB = { uri: 'b', mediaType: 'image/jpeg' as const, data: halfHttp, name: 'b.jpg' };
  const resHttp = mergeImageAttachmentsWithBudget([imgA], [imgB], { isRemote: false });
  assert.equal(resHttp.merged.length, 1);
  assert.equal(resHttp.skippedSizeLimit, 1);

  const halfRemote = makeLargeJpegBase64(Math.floor((REMOTE_MAX_IMAGE_BASE64_BYTES * 0.6 * 3) / 4));
  const rA = { uri: 'ra', mediaType: 'image/jpeg' as const, data: halfRemote, name: 'ra.jpg' };
  const rB = { uri: 'rb', mediaType: 'image/jpeg' as const, data: halfRemote, name: 'rb.jpg' };
  const resRemote = mergeImageAttachmentsWithBudget([rA], [rB], { isRemote: true });
  assert.equal(resRemote.merged.length, 1);
  assert.equal(resRemote.skippedSizeLimit, 1);

  // Atomic merge plan rejects cleanly without mutating when Remote budget or count cap is exceeded.
  const atomicFailSize = planAtomicAttachmentMerge([rA], [rB], { isRemote: true });
  assert.deepEqual(atomicFailSize, { ok: false, reason: 'size-limit', skippedCount: 1 });

  const tiny = { uri: 't', mediaType: 'image/jpeg' as const, data: JPEG_B64, name: 't.jpg' };
  const atomicFailCount = planAtomicAttachmentMerge([tiny, tiny, tiny], [tiny, tiny], { isRemote: true });
  assert.deepEqual(atomicFailCount, { ok: false, reason: 'count-limit', skippedCount: 1 });

  const atomicOk = planAtomicAttachmentMerge([tiny], [tiny], { isRemote: true });
  assert.equal(atomicOk.ok, true);
  if (atomicOk.ok) assert.equal(atomicOk.merged.length, 2);
});

test('normalizes missing or mismatched image file names consistently', () => {
  assert.equal(normalizeImageFileName(undefined, 'image/webp', 'image', 99), 'image-99.webp');
  assert.equal(normalizeImageFileName('IMG_001.JPEG', 'image/jpeg', 'photo', 99), 'IMG_001.JPEG');
  assert.equal(normalizeImageFileName('shot.png', 'image/jpeg', 'image', 99), 'shot.jpg');
  assert.equal(normalizeImageFileName('noext', 'image/png', 'image', 99), 'noext.png');
});
