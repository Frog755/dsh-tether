import test from 'node:test';
import assert from 'node:assert/strict';
import { DshBridgeClient, endpointsFromHostRoutes, parsePairingInvite } from '../src/core/client.ts';
import { installRelay, isRemote } from '../src/core/remote.ts';
import { sanitizeProfiles } from '../src/core/storage.ts';

const id = 'd43ad6c2-46c6-4bc6-98a9-039cab4d7b8e';
const baseUrl = 'dshremote://' + id;

test('Remote endpoints survive reload but cannot be injected in HTTP pairing links', () => {
  const endpoints = endpointsFromHostRoutes({ relay: baseUrl });
  assert.equal(endpoints[0].label, 'DSH Remote');
  const saved = sanitizeProfiles([{ instanceId: 'test', baseUrl, endpoints, deviceId: 'mobile' }]);
  assert.equal(saved[0].endpoints?.[0].url, baseUrl);
  assert.equal(parsePairingInvite('dshnative://pair?url=' + encodeURIComponent(baseUrl)), null);
  assert.equal(isRemote(baseUrl + '/extra'), false);
});

test('remote pairing, authenticated calls and split SSE use the relay only', async () => {
  const client = new DshBridgeClient({ baseUrl, deviceToken: 'test-token', fetchImpl: async () => assert.fail('HTTP request') });
  let requests = 0;
  installRelay(async (host, req, _signal, chunk) => {
    assert.equal(host, id);
    requests++;
    if (req.path.endsWith('/pair')) {
      assert.equal(req.authorization, undefined);
      assert.equal(req.method, 'POST');
      assert.equal(JSON.parse(req.body!).deviceName, 'phone');
    } else {
      assert.equal(req.authorization, 'Bearer test-token');
    }
    if (chunk) {
      chunk('event: snapshot\ndata: {"cur');
      chunk('sor":7}\n\n');
    }
    return { status: 200, body: '{"ok":true,"instanceId":"test"}' };
  });
  await client.pair({ deviceName: 'phone', pairingCode: '12345678', pairingNonce: 'x'.repeat(43) });
  assert.equal((await client.instance()).instanceId, 'test');
  const frames: string[] = [];
  await client.followSession({ sessionId: 'one', signal: new AbortController().signal }, frame => frames.push(frame.type));
  assert.deepEqual(frames, ['snapshot']);
  assert.equal(requests, 3);
});
