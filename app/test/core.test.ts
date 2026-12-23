import test from 'node:test';
import assert from 'node:assert/strict';
import { SseParser } from '../src/core/sse.ts';
import {
  backfillFromCut,
  buildDisplayMessages,
  createSessionSyncState,
  filterSlashCommands,
  ingestFollowFrame,
} from '../src/core/sync.ts';
import { DEFAULT_NOTIFICATION_SETTINGS, NotificationDeduplicator } from '../src/core/notifications.ts';
import { BridgeApiError, DshBridgeClient } from '../src/core/client.ts';

test('SseParser handles chunk splits, CRLF, comments, and multiline data', () => {
  const parser = new SseParser();
  assert.deepEqual(parser.push(': keepalive\r\nid: 7\r\nevent: ev'), []);
  const out = parser.push('ent\r\ndata: line1\r\ndata: line2\r\n\r\n');
  assert.deepEqual(out, [{ id: '7', event: 'event', data: 'line1\nline2' }]);
});

test('sync state machine backfills snapshot cut C, buffers live events > C, deduplicates, and replays in order', async () => {
  const state = createSessionSyncState('host-a', 'session-1', 2);
  const snap = ingestFollowFrame(state, { type: 'snapshot', cursor: 5, records: [] });
  assert.equal(snap.needsBackfill, true);
  assert.equal(snap.throughSeq, 5);
  assert.equal(snap.afterSeq, 2);

  // Live events arriving during backfill: seq 6 & 7 must be buffered.
  ingestFollowFrame(state, {
    type: 'event',
    event: { type: 'assistant/message', seq: 6, data: { text: 'live-6' } },
  });
  ingestFollowFrame(state, {
    type: 'event',
    event: { type: 'assistant/message', seq: 7, data: { text: 'live-7' } },
  });
  assert.equal(state.records.length, 0);
  assert.equal(state.liveBuffer.length, 2);

  // Simulate backwards pagination returning seq 4..5, then 2..3 (with duplicate seq 4 and out-of-range seq 2).
  const calls: Array<{ throughSeq: number; beforeSeq?: number; maxMessages: number }> = [];
  const result = await backfillFromCut(
    state,
    async params => {
      calls.push(params);
      if (params.beforeSeq === undefined) {
        return {
          instanceId: 'host-a',
          hasMore: true,
          records: [
            { type: 'event', event: { type: 'user/message', seq: 4, data: { text: 'u4' } } },
            { type: 'event', event: { type: 'assistant/message', seq: 5, data: { text: 'a5' } } },
          ],
        };
      }
      return {
        instanceId: 'host-a',
        hasMore: false,
        records: [
          { type: 'event', event: { type: 'user/message', seq: 2, data: { text: 'old-2' } } },
          { type: 'event', event: { type: 'assistant/message', seq: 3, data: { text: 'a3' } } },
          { type: 'event', event: { type: 'user/message', seq: 4, data: { text: 'u4-dup' } } },
        ],
      };
    },
    { throughSeq: 5, afterSeq: 2, pageSize: 2 },
  );

  assert.equal(calls.length, 2);
  assert.equal(calls[0].throughSeq, 5);
  assert.equal(calls[1].beforeSeq, 4);
  assert.deepEqual(result, { applied: 3, replayed: 2, truncated: false });
  assert.deepEqual(state.records.map(r => r.event?.seq), [3, 4, 5, 6, 7]);
  assert.equal(state.confirmedCursor, 7);
  assert.equal(state.gaps.length, 0);

  // Re-ingesting seq 6 is ignored as a duplicate.
  const dup = ingestFollowFrame(state, {
    type: 'event',
    event: { type: 'assistant/message', seq: 6, data: { text: 'live-6-dup' } },
  });
  assert.equal(dup.inserted, false);
  assert.equal(state.records.length, 5);

  // Streaming text renders temporarily and clears on durable turn/end.
  ingestFollowFrame(state, { type: 'assistant-stream', delta: 'hel' });
  ingestFollowFrame(state, { type: 'assistant-stream', delta: 'lo' });
  const msgs = buildDisplayMessages(state);
  assert.equal(msgs[msgs.length - 1].streaming, true);
  assert.equal(msgs[msgs.length - 1].text, 'hello');
});

test('sync state machine records gaps when seq jumps past confirmed cursor', () => {
  const state = createSessionSyncState('host-a', 'session-1', 1);
  ingestFollowFrame(state, {
    type: 'event',
    event: { type: 'assistant/message', seq: 4, data: { text: 'jumped' } },
  });
  assert.deepEqual(state.gaps, [{ expectedFrom: 2, actualNext: 4 }]);
});

test('filterSlashCommands supports prefix, substring, and fuzzy matching', () => {
  const commands = [
    { name: 'compact', description: 'compress context' },
    { name: 'clear', description: 'clear messages' },
    { name: 'model', description: 'switch model' },
  ];
  assert.deepEqual(filterSlashCommands(commands, 'hello'), []);
  assert.deepEqual(filterSlashCommands(commands, '/').map(c => c.name), ['compact', 'clear', 'model']);
  assert.deepEqual(filterSlashCommands(commands, '/cm').map(c => c.name), ['compact']);
  assert.deepEqual(filterSlashCommands(commands, '/mod').map(c => c.name), ['model']);
});

test('NotificationDeduplicator enforces 5s per-session cooldown and strips sensitive content', () => {
  const dedup = new NotificationDeduplicator(5000);
  const first = dedup.evaluate(
    'host-a',
    'session-1',
    { type: 'event', event: { type: 'turn/end', seq: 10, data: { status: 'completed', secret: 'do-not-leak' } } },
    DEFAULT_NOTIFICATION_SETTINGS,
    1000,
  );
  assert.ok(first);
  assert.equal(first.channelId, 'dsh-events');
  assert.equal(JSON.stringify(first).includes('do-not-leak'), false);

  const throttled = dedup.evaluate(
    'host-a',
    'session-1',
    { type: 'event', event: { type: 'approval/asked', seq: 11 } },
    DEFAULT_NOTIFICATION_SETTINGS,
    3000,
  );
  assert.equal(throttled, null);

  const allowed = dedup.evaluate(
    'host-a',
    'session-1',
    { type: 'event', event: { type: 'approval/asked', seq: 12 } },
    DEFAULT_NOTIFICATION_SETTINGS,
    6001,
  );
  assert.ok(allowed);
  assert.equal(allowed.channelId, 'dsh-interactions');
});

test('DshBridgeClient sends auth header and surfaces structured BridgeApiError', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const client = new DshBridgeClient({
    baseUrl: 'https://10.126.126.8:39841',
    deviceToken: 'tok-123',
    fetchImpl: async (input, init) => {
      calls.push({ url: String(input), init });
      if (String(input).includes('/sessions')) {
        return new Response(JSON.stringify({ ok: true, instanceId: 'host-a', items: [{ sessionId: 's1' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({ ok: false, error: { code: 'command-not-found', message: 'unknown slash command' } }),
        { status: 404, headers: { 'content-type': 'application/json' } },
      );
    },
  });

  const sessions = await client.sessions();
  assert.equal(sessions.items[0].sessionId, 's1');
  assert.equal((calls[0].init?.headers as Record<string, string>).authorization, 'Bearer tok-123');

  await assert.rejects(
    client.sendMessage({ sessionId: 's1', text: '/nope' }),
    error => error instanceof BridgeApiError && error.status === 404 && error.code === 'command-not-found',
  );
});
