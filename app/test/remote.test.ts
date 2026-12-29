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

test('Remote distinguishes directory auth, plugin permission and pairing, including a failed warm sample', async () => {
  const client = new DshBridgeClient({baseUrl, deviceToken:'fixture'});
  const { probeFailureLabel } = await import('../src/core/remote.ts');
  const ok = {status:200,body:'{"ok":true}'};
  for (const warm of [false, true]) {
    let calls = 0;
    installRelay(async (_,req,_signal,_chunk,probe) => {
      assert.equal(probe,true);
      assert.equal(req.method,'GET');
      if (calls++ === 0 && warm) return ok;
      return {status:401,body:'{"ok":false}'};
    });
    const pair = await client.ping();
    assert.equal(pair.error, '需重新配对');
    assert.equal(pair.coldMs !== undefined, warm);
    calls = 0;
    installRelay(async () => {
      if (calls++ === 0 && warm) return ok;
      throw new Error('DSH Remote · 请检查账号或重新登录 (401)');
    });
    assert.equal(probeFailureLabel(baseUrl, (await client.ping()).error), '请重新登录');
  }
  assert.equal(probeFailureLabel(baseUrl,'请在电脑 Remote 设置 → 第三方插件授权中允许 DSH Tether（dsh-native-bridge）'), '检查插件授权');
  assert.equal(probeFailureLabel(baseUrl,'unknown private detail'), '不可达');
  assert.equal(probeFailureLabel('https://example.org','请先登录 DSH Remote'), '不可达');
});

test('the probe deadline works with a relay that rejects with a plain Error', async () => {
  const client = new DshBridgeClient({baseUrl, deviceToken:'fixture'});
  for (const warm of [false, true]) {
    let calls = 0;
    installRelay(async (_,req,signal) => {
      if (calls++ === 0 && warm) return {status:200,body:'{"ok":true}'};
      return new Promise((_,reject) => signal!.addEventListener('abort', () => reject(new Error('请求已取消或超时'))));
    });
    assert.equal((await client.ping(25)).error,'连接超时');
  }
});
