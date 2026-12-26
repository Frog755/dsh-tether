import test from 'node:test';
import assert from 'node:assert/strict';
import { SseParser, consumeSseWithXhr } from '../src/core/sse.ts';
import {
  applySlashSelection,
  backfillFromCut,
  buildDisplayMessages,
  createSessionSyncState,
  deriveTurnActivity,
  extractSlashTrigger,
  filterSlashCommands,
  formatContextLimit,
  ingestFollowFrame,
  parseContextLimitInput,
  resolveSessionStatus,
} from '../src/core/sync.ts';
import {
  buildTestNotification,
  CHANNEL_EVENTS,
  CHANNEL_INTERACTIONS,
  DEFAULT_NOTIFICATION_SETTINGS,
  extractTurnEndStatus,
  finishNotification,
  NotificationDeduplicator,
} from '../src/core/notifications.ts';
import {
  BridgeApiError,
  collectPairingCandidateUrls,
  DshBridgeClient,
  endpointsFromHostRoutes,
  mergeDiscoveredEndpoints,
  moveEndpoint,
  parsePairingInvite,
  pickBestEndpoint,
  pickBestRoute,
  racePairAcrossRoutes,
} from '../src/core/client.ts';
import {
  ChannelHealthLedger,
  computeTimebase,
  getChannelBudgets,
  shouldRerankChannels,
} from '../src/core/channelHealth.ts';
import {
  buildBreadcrumbs,
  classifyFileEntry,
  classifyFileReadError,
  formatFileSize,
} from '../src/core/fileUtils.ts';
import {
  applySearchHighlights,
  findCodeMatches,
  highlightCodeLines,
} from '../src/core/codeHighlight.ts';
import {
  applyTerminalModifiers,
  nextModifierOnLongPress,
  nextModifierOnTap,
  resolveTerminalStatusDot,
} from '../src/core/terminalKeys.ts';
import { buildTerminalHtml, getTerminalPalette } from '../src/services/terminalHtml.ts';
import { reorderProfiles } from '../src/core/storage.ts';
import type { HostProfile } from '../src/core/types.ts';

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

test('NotificationDeduplicator tracks independent events, parses real DSH events, and strips sensitive content', () => {
  const dedup = new NotificationDeduplicator(5000);
  const first = dedup.evaluate(
    'host-a',
    'session-1',
    { type: 'event', event: { type: 'turn/end', seq: 10, data: { reason: { kind: 'error', error: { message: 'boom' } }, secret: 'do-not-leak' } } },
    DEFAULT_NOTIFICATION_SETTINGS,
    1000,
    '调试会话',
  );
  assert.ok(first);
  assert.equal(first.channelId, CHANNEL_EVENTS);
  assert.equal(first.title, '任务执行出错');
  assert.equal(first.body, '「调试会话」执行出错');
  assert.equal(JSON.stringify(first).includes('do-not-leak'), false);

  // A distinct turn within 5s must still be delivered
  const passiveThrottled = dedup.evaluate(
    'host-a',
    'session-1',
    { type: 'event', event: { type: 'turn/end', seq: 11, data: { reason: { kind: 'completed' } } } },
    DEFAULT_NOTIFICATION_SETTINGS,
    2500,
  );
  assert.ok(passiveThrottled);

  // Urgent approval supersedes passive cooldown
  const urgentAllowed = dedup.evaluate(
    'host-a',
    'session-1',
    { type: 'event', event: { type: 'approval/asked', seq: 12, data: { toolName: 'shell' } } },
    DEFAULT_NOTIFICATION_SETTINGS,
    3000,
    '调试会话',
  );
  assert.ok(urgentAllowed);
  assert.equal(urgentAllowed.channelId, CHANNEL_INTERACTIONS);
  assert.equal(urgentAllowed.body, '「调试会话」请求执行 shell');

  // A distinct urgent event within 5s must still be delivered
  const urgentThrottled = dedup.evaluate(
    'host-a',
    'session-1',
    { type: 'event', event: { type: 'approval/asked', seq: 13 } },
    DEFAULT_NOTIFICATION_SETTINGS,
    4000,
  );
  assert.ok(urgentThrottled);

  // Real DSH question via tool/call ask_user_question after cooldown
  const questionNote = dedup.evaluate(
    'host-a',
    'session-1',
    { type: 'event', event: { type: 'tool/call', seq: 14, data: { name: 'ask_user_question' } } },
    DEFAULT_NOTIFICATION_SETTINGS,
    9001,
    '调试会话',
  );
  assert.ok(questionNote);
  assert.equal(questionNote.category, 'question');
  assert.equal(questionNote.channelId, CHANNEL_INTERACTIONS);

  // Real DSH goal/change completion
  const goalNote = dedup.evaluate(
    'host-a',
    'session-2',
    { type: 'event', event: { type: 'goal/change', seq: 20, data: { operation: 'update', goal: { status: 'completed' } } } },
    DEFAULT_NOTIFICATION_SETTINGS,
    10000,
  );
  assert.ok(goalNote);
  assert.equal(goalNote.category, 'goal-complete');

  // Interaction polling dedupes by interactionId
  const inter1 = dedup.evaluateInteraction(
    'host-a',
    'session-3',
    { interactionId: 'int-1', kind: 'question', sessionId: 'session-3', createdAt: 1000 },
    DEFAULT_NOTIFICATION_SETTINGS,
    10000,
    '产品规划',
  );
  assert.ok(inter1);
  assert.equal(inter1.category, 'question');
  const inter1Repeat = dedup.evaluateInteraction(
    'host-a',
    'session-3',
    { interactionId: 'int-1', kind: 'question', sessionId: 'session-3', createdAt: 1000 },
    DEFAULT_NOTIFICATION_SETTINGS,
    20000,
    '产品规划',
  );
  assert.equal(inter1Repeat, null);

  // Cross-session running -> idle transition
  const trans = dedup.evaluateSessionTransition(
    'host-b',
    { sessionId: 'session-9', title: '后端构建', running: false },
    true,
    DEFAULT_NOTIFICATION_SETTINGS,
    15000,
    '后端构建',
    'dsh-19292',
  );
  assert.ok(trans);
  assert.equal(trans.body, '「后端构建」（dsh-19292）已结束');
  assert.equal(extractTurnEndStatus({ reason: { kind: 'aborted' } }), 'aborted');
  assert.equal(buildTestNotification().channelId, CHANNEL_INTERACTIONS);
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
  assert.equal(sessions.items?.[0].sessionId, 's1');
  assert.equal((calls[0].init?.headers as Record<string, string>).authorization, 'Bearer tok-123');

  await assert.rejects(
    client.sendMessage({ sessionId: 's1', text: '/nope' }),
    error => error instanceof BridgeApiError && error.status === 404 && error.code === 'command-not-found',
  );
});

test('buildDisplayMessages skips plugin-injected context user/message records', () => {
  const state = createSessionSyncState('dsh-9292', 's-ctx');
  ingestFollowFrame(state, {
    type: 'snapshot',
    cursor: 3,
    records: [
      { type: 'event', event: { type: 'user/message', seq: 1, data: { source: { kind: 'plugin', plugin: 'memory' }, text: '<context>injected</context>' } } },
      { type: 'event', event: { type: 'user/message', seq: 2, data: { source: { kind: 'user' }, text: 'hello' } } },
      { type: 'event', event: { type: 'user/message', seq: 3, data: { source: { kind: 'plugin', plugin: 'compact' }, text: 'summary' } } },
    ],
  });
  const display = buildDisplayMessages(state);
  assert.equal(display.length, 2);
  assert.equal(display[0].role, 'user');
  assert.equal(display[0].text, 'hello');
  assert.equal(display[1].role, 'system');
  assert.equal(display[1].text, '已压缩上下文');
});

test('parsePairingInvite extracts LAN, EasyTier, GCE relay, and Cloudflare routes and pickBestRoute races properly', () => {
  const invite = parsePairingInvite(
    'dshnative://pair?v=1&url=https%3A%2F%2F192.168.110.75%3A39841&code=12345678&id=dsh-9292&lan=https%3A%2F%2F192.168.110.75%3A39841&et=https%3A%2F%2F10.91.91.91%3A39841&relay=https%3A%2F%2Fbridge-9292.frog755.cc.cd&cf=https%3A%2F%2Fdemo.trycloudflare.com',
  );
  assert.equal(invite?.routes?.lan, 'https://192.168.110.75:39841');
  assert.equal(invite?.routes?.easytier, 'https://10.91.91.91:39841');
  assert.equal(invite?.routes?.relay, 'https://bridge-9292.frog755.cc.cd');
  assert.equal(invite?.routes?.tunnel, 'https://demo.trycloudflare.com');

  const results = [
    { kind: 'lan' as const, url: 'https://192.168.110.75:39841', ok: false, latencyMs: 3000 },
    { kind: 'easytier' as const, url: 'https://10.91.91.91:39841', ok: true, latencyMs: 42 },
    { kind: 'relay' as const, url: 'https://bridge-9292.frog755.cc.cd', ok: true, latencyMs: 70 },
    { kind: 'tunnel' as const, url: 'https://demo.trycloudflare.com', ok: true, latencyMs: 120 },
  ];
  assert.equal(pickBestRoute(results, 'auto')?.kind, 'easytier');
  assert.equal(pickBestRoute(results, 'relay')?.kind, 'relay');
  assert.equal(pickBestRoute(results, 'tunnel')?.kind, 'tunnel');
});

test('dynamic endpoints support custom priority failover, lowest-latency auto mode, and merge', () => {
  const initial = endpointsFromHostRoutes({
    lan: 'https://192.168.110.75:39841',
    easytier: 'https://10.91.91.91:39841',
    relay: 'https://bridge-9292.frog755.cc.cd',
  });
  assert.equal(initial.length, 3);

  const custom = [
    { ...initial[0], enabled: false, source: 'manual' as const },
    { ...initial[1], label: '公司组网', source: 'manual' as const },
    { ...initial[2], label: 'GCE 美国节点', source: 'manual' as const },
    { id: 'ep-tokyo', label: '东京备用', url: 'https://tokyo.example.com', enabled: true, source: 'manual' as const },
  ];

  const reordered = moveEndpoint(custom, 3, 'top');
  assert.equal(reordered[0].id, 'ep-tokyo');

  const results = [
    { endpointId: custom[0].id, url: custom[0].url, ok: true, latencyMs: 5 },
    { endpointId: custom[1].id, url: custom[1].url, ok: true, latencyMs: 40 },
    { endpointId: custom[2].id, url: custom[2].url, ok: true, latencyMs: 180 },
    { endpointId: 'ep-tokyo', url: 'https://tokyo.example.com', ok: false, latencyMs: 3000 },
  ];

  // Manual mode skips unreachable #1 (Tokyo) and disabled LAN, picks #2 (公司组网)
  assert.equal(pickBestEndpoint(reordered, results, 'manual')?.url, 'https://10.91.91.91:39841');

  // Auto mode skips disabled LAN and picks lowest latency enabled reachable endpoint
  assert.equal(pickBestEndpoint(reordered, results, 'auto')?.url, 'https://10.91.91.91:39841');

  // If GCE is faster by >15ms, auto switches to GCE while manual stays on higher priority
  const fasterGce = [
    { endpointId: custom[1].id, url: custom[1].url, ok: true, latencyMs: 120 },
    { endpointId: custom[2].id, url: custom[2].url, ok: true, latencyMs: 70 },
  ];
  assert.equal(pickBestEndpoint(reordered, fasterGce, 'auto', custom[1].url)?.url, 'https://bridge-9292.frog755.cc.cd');
  assert.equal(pickBestEndpoint(reordered, fasterGce, 'manual', custom[1].url)?.url, 'https://10.91.91.91:39841');

  // Hysteresis keeps current endpoint when latency delta <= 15ms
  const closeLatency = [
    { endpointId: custom[1].id, url: custom[1].url, ok: true, latencyMs: 80 },
    { endpointId: custom[2].id, url: custom[2].url, ok: true, latencyMs: 70 },
  ];
  assert.equal(pickBestEndpoint(reordered, closeLatency, 'auto', custom[1].url)?.url, 'https://10.91.91.91:39841');

  // Merging discovered routes preserves custom labels, order, and enabled state
  const merged = mergeDiscoveredEndpoints(reordered, [
    { id: 'new-1', label: '服务器中转', url: 'https://bridge-9292.frog755.cc.cd', enabled: true, source: 'auto' },
    { id: 'new-2', label: '公网隧道', url: 'https://abc.trycloudflare.com', enabled: true, source: 'auto' },
  ]);
  assert.equal(merged.changed, true);
  assert.equal(merged.endpoints.find(e => e.url === 'https://bridge-9292.frog755.cc.cd')?.label, 'GCE 美国节点');
  assert.equal(merged.endpoints.find(e => e.url === 'https://192.168.110.75:39841')?.enabled, false);

  // Legacy auto labels (without source: 'manual') are cleanly normalized to category names
  const upgraded = mergeDiscoveredEndpoints(
    [
      { id: 'old-et', label: 'EasyTier', url: 'https://10.91.91.91:39841', enabled: true, source: 'auto' },
      { id: 'old-gce', label: 'GCE 中转', url: 'https://bridge-9292.frog755.cc.cd', enabled: true, source: 'auto' },
    ],
    [
      { id: 'auto-et', label: '虚拟组网', url: 'https://10.91.91.91:39841', enabled: true, source: 'auto' },
      { id: 'auto-gce', label: '服务器中转', url: 'https://bridge-9292.frog755.cc.cd', enabled: true, source: 'auto' },
    ],
  );
  assert.equal(upgraded.endpoints.find(e => e.id === 'old-et')?.label, '虚拟组网');
  assert.equal(upgraded.endpoints.find(e => e.id === 'old-gce')?.label, '服务器中转');

  // Rotating auto quick tunnel replaces previous auto quick tunnel in place
  const rotated = mergeDiscoveredEndpoints(merged.endpoints, [
    { id: 'new-3', label: '公网隧道', url: 'https://xyz.trycloudflare.com', enabled: true, source: 'auto' },
  ]);
  assert.equal(rotated.changed, true);
  assert.equal(rotated.endpoints.filter(e => e.url.includes('trycloudflare.com')).length, 1);
  assert.equal(rotated.endpoints.find(e => e.url.includes('trycloudflare.com'))?.url, 'https://xyz.trycloudflare.com');
});

test('ChannelHealthLedger enforces backoff thresholds, resume grace, adaptive timebase budgets, and rerank intervals', () => {
  assert.equal(computeTimebase([]), 80);
  assert.equal(computeTimebase([40, 60, 50, 1000]), 55);
  assert.equal(computeTimebase([1, 1]), 2);
  assert.equal(computeTimebase([9000, 8000]), 3000);

  const budgets = getChannelBudgets(100, 100, 'good');
  assert.equal(budgets.probeMs, 2500);
  assert.equal(budgets.requestMs, 10_000);
  assert.equal(budgets.writeGraceMs, 19_000);
  assert.equal(budgets.sseSilentMs, 35_000);

  const ledger = new ChannelHealthLedger();
  const t0 = 1_000_000;

  // Tunnel suspends on 1st failure; relay suspends on 2nd failure
  const tunFail = ledger.noteFailure('https://demo.trycloudflare.com', { kind: 'tunnel', isActive: false, now: t0 });
  assert.equal(tunFail.suspended, true);
  assert.equal(ledger.isSuspended('https://demo.trycloudflare.com', t0 + 1000), true);

  const relayFail1 = ledger.noteFailure('https://bridge.example.com', { kind: 'relay', isActive: true, now: t0 });
  assert.equal(relayFail1.suspended, false);
  assert.equal(relayFail1.shouldRerace, false);
  const relayFail2 = ledger.noteFailure('https://bridge.example.com', { kind: 'relay', isActive: true, now: t0 + 1000 });
  assert.equal(relayFail2.suspended, true);
  assert.equal(relayFail2.shouldRerace, true);

  // Success clears failures & arms 8s resume grace so a single blip does not re-suspend immediately
  ledger.noteSuccess('https://bridge.example.com', 90, true, t0 + 2000);
  assert.equal(ledger.isSuspended('https://bridge.example.com', t0 + 2000), false);
  const blip = ledger.noteFailure('https://bridge.example.com', { kind: 'tunnel', isActive: false, now: t0 + 3000 });
  assert.equal(blip.suspended, false);

  // Rerank interval respects LAN (180s) vs WAN (20s) and stress multipliers (1/3/9)
  assert.equal(shouldRerankChannels({ endpointCount: 2, onLan: false, stress: 'good', lastRankAt: t0, now: t0 + 19_000 }), false);
  assert.equal(shouldRerankChannels({ endpointCount: 2, onLan: false, stress: 'good', lastRankAt: t0, now: t0 + 21_000 }), true);
  assert.equal(shouldRerankChannels({ endpointCount: 2, onLan: false, stress: 'shaky', lastRankAt: t0, now: t0 + 50_000 }), true);
  assert.equal(shouldRerankChannels({ endpointCount: 2, onLan: true, stress: 'good', lastRankAt: t0, now: t0 + 120_000 }), false);
  assert.equal(shouldRerankChannels({ endpointCount: 2, onLan: true, stress: 'good', lastRankAt: t0, now: t0 + 185_000 }), true);
});

test('buildDisplayMessages collapses consecutive thinking, tool calls, and results into one trace pill', () => {
  const state = createSessionSyncState('dsh-9292', 's-trace');
  ingestFollowFrame(state, {
    type: 'snapshot',
    cursor: 5,
    records: [
      { type: 'event', event: { type: 'user/message', seq: 1, data: { source: { kind: 'user' }, text: '查一下日志' } } },
      { type: 'event', event: { type: 'assistant/message', seq: 2, data: { thinking: '先看看文件', content: [{ type: 'tool-call', id: 'c1', name: 'bash' }] } } },
      { type: 'event', event: { type: 'tool/call', seq: 3, data: { callId: 'c1', name: 'bash', arguments: { cmd: 'ls' } } } },
      { type: 'event', event: { type: 'tool/result', seq: 4, data: { callId: 'c1', name: 'bash', text: 'ok' } } },
      { type: 'event', event: { type: 'assistant/message', seq: 5, data: { text: '已经查完，一切正常。' } } },
    ],
  });
  const display = buildDisplayMessages(state);
  assert.equal(display.length, 3);
  assert.equal(display[0].role, 'user');
  assert.equal(display[1].role, 'trace');
  assert.equal(display[1].traceToolCount, 1);
  assert.equal(display[1].traceHasThinking, true);
  assert.ok(display[1].text.includes('已思考'));
  assert.ok(display[1].text.includes('调用 1 次工具'));
  assert.equal(display[2].role, 'assistant');
  assert.equal(display[2].text, '已经查完，一切正常。');
});

test('deriveTurnActivity reflects sending, thinking, streaming tool calls, and completion cleanly', () => {
  const state = createSessionSyncState('dsh-9292', 's-act');
  assert.equal(deriveTurnActivity(state).active, false);
  assert.equal(deriveTurnActivity(state, { sending: true }).phase, 'sending');

  ingestFollowFrame(state, {
    type: 'event',
    event: { type: 'user/message', seq: 1, data: { source: { kind: 'user' }, text: 'hi' } },
  });
  const afterUser = deriveTurnActivity(state);
  assert.equal(afterUser.active, true);
  assert.equal(afterUser.phase, 'thinking');

  ingestFollowFrame(state, {
    type: 'event',
    event: { type: 'tool/call', seq: 2, data: { callId: 'c9', name: 'read_file' } },
  });
  const inTool = deriveTurnActivity(state);
  assert.equal(inTool.active, true);
  assert.equal(inTool.phase, 'tool');
  assert.ok(inTool.label.includes('read_file'));

  ingestFollowFrame(state, {
    type: 'event',
    event: { type: 'tool/result', seq: 3, data: { callId: 'c9', name: 'read_file', text: 'done' } },
  });
  assert.equal(deriveTurnActivity(state).phase, 'thinking');

  ingestFollowFrame(state, {
    type: 'assistant-stream',
    frame: { type: 'chunk', chunk: { type: 'text-delta', text: '结果如下' } },
  });
  assert.equal(deriveTurnActivity(state).active, false);

  // If a tool call starts after preceding text in the same turn, the tool pill must still appear.
  ingestFollowFrame(state, {
    type: 'assistant-stream',
    frame: { type: 'chunk', chunk: { type: 'tool-call-start', name: 'grep_search' } },
  });
  const midTurnTool = deriveTurnActivity(state);
  assert.equal(midTurnTool.active, true);
  assert.equal(midTurnTool.phase, 'tool');
  assert.ok(midTurnTool.label.includes('grep_search'));

  // Subsequent text delta clears the active tool pill and returns to the streaming cursor.
  ingestFollowFrame(state, {
    type: 'assistant-stream',
    frame: { type: 'chunk', chunk: { type: 'text-delta', text: '补充说明' } },
  });
  assert.equal(deriveTurnActivity(state).active, false);

  ingestFollowFrame(state, {
    type: 'event',
    event: { type: 'assistant/message', seq: 4, data: { text: '结果如下' } },
  });
  assert.equal(deriveTurnActivity(state).active, false);
});

test('resolveSessionStatus enforces single semantic priority across all UI surfaces', () => {
  assert.equal(resolveSessionStatus({}), 'idle');
  assert.equal(resolveSessionStatus({ completedRecently: true }), 'completed');
  assert.equal(resolveSessionStatus({ running: true, completedRecently: true }), 'running');
  assert.equal(resolveSessionStatus({ running: true, hasError: true }), 'error');
  assert.equal(resolveSessionStatus({ running: true, hasError: true, hasPendingInput: true }), 'needs-input');
});

test('fileUtils classifies file entries, builds breadcrumbs, and categorizes 413/415 read failures', () => {
  assert.equal(classifyFileEntry({ name: 'src', kind: 'dir' }).visualKind, 'dir');
  assert.equal(classifyFileEntry({ name: 'App.tsx', kind: 'file' }).language, 'typescript');
  assert.equal(classifyFileEntry({ name: 'package.json', kind: 'file' }).visualKind, 'config');
  assert.equal(classifyFileEntry({ name: '.env.local', kind: 'file' }).visualKind, 'env');
  assert.equal(classifyFileEntry({ name: 'deploy.sh', kind: 'file' }).visualKind, 'shell');

  assert.deepEqual(buildBreadcrumbs('tether', 'app/src/screens'), [
    { label: 'tether', subpath: '' },
    { label: 'app', subpath: 'app' },
    { label: 'src', subpath: 'app/src' },
    { label: 'screens', subpath: 'app/src/screens' },
  ]);
  assert.equal(formatFileSize(1536), '1.5 KB');

  const binErr = classifyFileReadError(new BridgeApiError(415, 'binary-file', 'binary'));
  assert.equal(binErr.kind, 'binary');
  const bigErr = classifyFileReadError(new BridgeApiError(413, 'file-too-large', 'too large'));
  assert.equal(bigErr.kind, 'too-large');
});

test('codeHighlight tokenizes cross-line comments, JSON, and overlays search matches', () => {
  const src = '/* multi\nline */ const count = 42; // end';
  const lines = highlightCodeLines(src, 'typescript');
  assert.equal(lines.length, 2);
  assert.equal(lines[0][0].kind, 'comment');
  assert.equal(lines[1][0].kind, 'comment');
  assert.ok(lines[1].some(t => t.kind === 'keyword' && t.text === 'const'));
  assert.ok(lines[1].some(t => t.kind === 'number' && t.text === '42'));
  assert.ok(lines[1].some(t => t.kind === 'comment' && t.text.includes('// end')));

  const matches = findCodeMatches(src.split('\n'), 'count');
  assert.equal(matches.length, 1);
  assert.equal(matches[0].lineIndex, 1);
  const segs = applySearchHighlights(lines[1], [
    { start: matches[0].start, end: matches[0].end, globalIndex: 0 },
  ]);
  assert.ok(segs.some(s => s.text === 'count' && s.matchIndex === 0));
});

test('terminalKeys handles one-shot/locked modifiers and unified StatusDot semantics', () => {
  assert.equal(nextModifierOnTap('off'), 'oneshot');
  assert.equal(nextModifierOnTap('oneshot'), 'off');
  assert.equal(nextModifierOnLongPress('off'), 'locked');
  assert.equal(nextModifierOnLongPress('locked'), 'off');

  const oneShot = applyTerminalModifiers('c', 'oneshot', 'off');
  assert.equal(oneShot.data, '\x03');
  assert.equal(oneShot.nextCtrl, 'off');

  const locked = applyTerminalModifiers('d', 'locked', 'off');
  assert.equal(locked.data, '\x04');
  assert.equal(locked.nextCtrl, 'locked');

  const altB = applyTerminalModifiers('b', 'off', 'oneshot');
  assert.equal(altB.data, '\x1bb');
  assert.equal(altB.nextAlt, 'off');

  assert.equal(resolveTerminalStatusDot('connecting'), 'running');
  assert.equal(resolveTerminalStatusDot('connected'), 'completed');
  assert.equal(resolveTerminalStatusDot('disconnected'), 'needs-input');
  assert.equal(resolveTerminalStatusDot('error'), 'error');
});

test('buildTerminalHtml embeds offline xterm.js + FitAddon with zero CDN links and dual themes', () => {
  const darkHtml = buildTerminalHtml(14, 'dark');
  const lightHtml = buildTerminalHtml(14, 'light');
  assert.ok(darkHtml.includes('FitAddon'));
  assert.ok(darkHtml.includes(getTerminalPalette('dark').background));
  assert.ok(lightHtml.includes(getTerminalPalette('light').background));
  assert.equal(/<script[^>]+src=/i.test(darkHtml), false);
  assert.equal(/<link[^>]+href=/i.test(darkHtml), false);
});

test('sync state machine preserves contiguous cursor on out-of-order events and converges on reconnect', async () => {
  const state = createSessionSyncState('host-a', 'session-ooo');
  for (const seq of [0, 1, 2, 5]) {
    ingestFollowFrame(state, {
      type: 'event',
      event: { type: 'user/message', seq, data: { text: `m${seq}` } },
    });
  }
  assert.equal(state.confirmedCursor, 2);
  assert.deepEqual(state.gaps, [{ expectedFrom: 3, actualNext: 5 }]);

  const snap = ingestFollowFrame(state, { type: 'snapshot', cursor: 5, records: [] });
  assert.equal(snap.needsBackfill, true);
  assert.equal(snap.afterSeq, 2);
  await backfillFromCut(
    state,
    async () => ({
      instanceId: 'host-a',
      hasMore: false,
      records: [3, 4, 5].map(seq => ({ type: 'event', event: { type: 'user/message', seq, data: { text: `m${seq}` } } })),
    }),
    { throughSeq: snap.throughSeq, afterSeq: snap.afterSeq },
  );
  assert.deepEqual(state.records.map(r => r.event?.seq), [0, 1, 2, 3, 4, 5]);
  assert.equal(state.confirmedCursor, 5);
});

test('sync state machine backfills partial initial snapshot tail and keeps snapshotCut on backfill error', async () => {
  const partial = createSessionSyncState('host-a', 'session-partial');
  const res = ingestFollowFrame(partial, {
    type: 'snapshot',
    cursor: 10,
    hasMore: true,
    records: [
      { type: 'event', event: { type: 'user/message', seq: 5, data: {} } },
      { type: 'event', event: { type: 'assistant/message', seq: 6, data: {} } },
    ],
  });
  assert.equal(res.needsBackfill, true);
  assert.equal(res.afterSeq, 6);
  assert.equal(res.throughSeq, 10);

  await assert.rejects(
    backfillFromCut(
      partial,
      async () => {
        throw new Error('simulated network drop');
      },
      { throughSeq: res.throughSeq, afterSeq: res.afterSeq },
    ),
  );
  assert.equal(partial.snapshotCut, 10);
  assert.equal(partial.phase, 'incomplete');
  const live = ingestFollowFrame(partial, {
    type: 'event',
    event: { type: 'assistant/message', seq: 11, data: {} },
  });
  assert.equal(live.inserted, false);
  assert.equal(partial.liveBuffer.length, 1);
});

test('parsePairingInvite rejects non-HTTPS non-loopback deep-links and code-only deep-links', () => {
  assert.equal(parsePairingInvite('dshnative://pair?code=12345678&url=http://evil.example.com'), null);
  assert.equal(parsePairingInvite('dshnative://pair?code=12345678&url=javascript:alert(1)'), null);
  assert.equal(parsePairingInvite('dshnative://pair?code=12345678'), null);
  const loopback = parsePairingInvite('dshnative://pair?code=12345678&url=http://127.0.0.1:39841');
  assert.equal(loopback?.baseUrl, 'http://127.0.0.1:39841');
  assert.equal(loopback?.pairingCode, '12345678');
});

test('reorderProfiles moves host profiles immutably and ignores invalid indices', () => {
  const makeHost = (id: string): HostProfile => ({
    instanceId: id,
    label: id,
    baseUrl: `https://${id}.example.com`,
    routePrefix: '/dsh-bridge',
    certificatePin: null,
    deviceId: `dev-${id}`,
    deviceName: 'phone',
    pairedAt: 1,
  });
  const list = [makeHost('a'), makeHost('b'), makeHost('c')];

  const down = reorderProfiles(list, 0, 2);
  assert.deepEqual(down.map(h => h.instanceId), ['b', 'c', 'a']);
  assert.deepEqual(list.map(h => h.instanceId), ['a', 'b', 'c']);

  const up = reorderProfiles(list, 2, 0);
  assert.deepEqual(up.map(h => h.instanceId), ['c', 'a', 'b']);

  assert.equal(reorderProfiles(list, 1, 1), list);
  assert.equal(reorderProfiles(list, -1, 1), list);
  assert.equal(reorderProfiles(list, 0, 5), list);
  const single = [makeHost('only')];
  assert.equal(reorderProfiles(single, 0, 0), single);
});

test('extractSlashTrigger & applySlashSelection preserve existing text and dismiss after space', () => {
  const cmds = [
    { definitionId: '1', name: 'reframe', description: 'reframe prompt' },
    { definitionId: '2', name: 'compact', description: 'compact context' },
    { definitionId: '3', name: 'multi-agent', description: 'multi agent' },
  ];

  // Mid-sentence `/` trigger works and does not trigger on URLs
  assert.deepEqual(extractSlashTrigger('帮我用 /ref'), { start: 4, end: 8, query: 'ref' });
  assert.equal(extractSlashTrigger('看这个 https://a.com/ref'), null);
  assert.equal(extractSlashTrigger('/reframe '), null); // dismissed once space is typed

  // Mid-sentence filter works
  assert.deepEqual(filterSlashCommands(cmds, '请先用 /ref').map(c => c.name), ['reframe']);
  assert.deepEqual(filterSlashCommands(cmds, '/reframe '), []);

  // Selecting from slash popup replaces only trigger token, preserving prefix & suffix
  const mid = applySlashSelection('请帮我用 /ref 优化一下', 'reframe', 9);
  assert.equal(mid.text, '请帮我用 /reframe 优化一下');
  assert.equal(mid.cursor, '请帮我用 /reframe'.length);

  // Selecting from `+` panel without typing `/` inserts at cursor without wiping existing text
  const fromPlus = applySlashSelection('先把前面这段话留着', 'multi-agent', 9);
  assert.equal(fromPlus.text, '先把前面这段话留着 /multi-agent ');
});

test('parseContextLimitInput & formatContextLimit match Web dsh-context-limit rules', () => {
  assert.equal(formatContextLimit(131072), '128K');
  assert.equal(formatContextLimit(1048576), '1M');
  assert.equal(parseContextLimitInput('200K', 1048576).value, 204800);
  assert.equal(parseContextLimitInput('1.5M').value, 1572864);
  assert.equal(parseContextLimitInput('131,072', 1048576).value, 131072);
  assert.ok(parseContextLimitInput('1.5').error);
  assert.ok(parseContextLimitInput('0').error);
  assert.ok(parseContextLimitInput('1M', 1048576).error);
});

test('parsePairingInvite extracts embedded pairing URI from surrounding text', () => {
  const raw = '请复制配对链接：dshnative://pair?v=1&url=https%3A%2F%2F192.168.110.75%3A39841&code=12345678&relay=https%3A%2F%2Fbridge-9292.example.com 然后打开 Tether';
  const parsed = parsePairingInvite(raw);
  assert.ok(parsed);
  assert.equal(parsed.baseUrl, 'https://192.168.110.75:39841');
  assert.equal(parsed.pairingCode, '12345678');
  assert.equal(parsed.routes?.relay, 'https://bridge-9292.example.com');
});

test('collectPairingCandidateUrls orders routes by locality and deduplicates', () => {
  const urls = collectPairingCandidateUrls('https://192.168.110.75:39841/', {
    tunnel: 'https://abc.trycloudflare.com',
    relay: 'https://bridge-9292.example.com',
    easytier: 'https://10.91.91.91:39841',
    lan: 'https://192.168.110.75:39841',
  });
  assert.deepEqual(urls, [
    'https://192.168.110.75:39841',
    'https://10.91.91.91:39841',
    'https://bridge-9292.example.com',
    'https://abc.trycloudflare.com',
  ]);
});

test('racePairAcrossRoutes falls back to relay when LAN blackholes and aborts losing attempts', async () => {
  let lanAborted = false;
  const fakeFetch: typeof fetch = (input, init) => {
    const url = String(input);
    if (url.startsWith('https://192.168.110.75:39841')) {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          lanAborted = true;
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    }
    if (url.startsWith('https://bridge-9292.example.com')) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            ok: true,
            instanceId: 'dsh-9292',
            deviceId: 'dev-1',
            deviceToken: 'tok-123',
            certificatePin: null,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    }
    return Promise.reject(new Error('unexpected url'));
  };

  const res = await racePairAcrossRoutes({
    primaryUrl: 'https://192.168.110.75:39841',
    routes: {
      lan: 'https://192.168.110.75:39841',
      relay: 'https://bridge-9292.example.com',
    },
    pairingCode: '12345678',
    pairingNonce: 'nonce-1',
    deviceName: 'Android',
    timeoutMs: 2000,
    staggerMs: 20,
    fetchImpl: fakeFetch,
  });

  assert.equal(res.winningUrl, 'https://bridge-9292.example.com');
  assert.equal(res.result.deviceToken, 'tok-123');
  assert.equal(lanAborted, true);
});

test('racePairAcrossRoutes surfaces authoritative 401 over network timeout', async () => {
  const fakeFetch: typeof fetch = (input, init) => {
    const url = String(input);
    if (url.startsWith('https://192.168.110.75:39841')) {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    }
    return Promise.resolve(
      new Response(
        JSON.stringify({
          ok: false,
          error: { code: 'pairing-code-invalid', message: 'pairing code is invalid, expired, or already used' },
        }),
        { status: 401, headers: { 'content-type': 'application/json' } },
      ),
    );
  };

  await assert.rejects(
    racePairAcrossRoutes({
      primaryUrl: 'https://192.168.110.75:39841',
      routes: {
        lan: 'https://192.168.110.75:39841',
        relay: 'https://bridge-9292.example.com',
      },
      pairingCode: '00000000',
      pairingNonce: 'nonce-2',
      deviceName: 'Android',
      timeoutMs: 120,
      staggerMs: 10,
      fetchImpl: fakeFetch,
    }),
    (err: unknown) => err instanceof BridgeApiError && err.status === 401 && err.code === 'pairing-code-invalid',
  );
});

import { createRecordStore } from '../src/core/recordStore.ts';

test('encrypted store adapter bounds UTF-8 chunks, serializes updates and keeps the last complete version', async () => {
  const db = new Map<string, string>([['old', 'legacy']]);
  let version = 0;
  const store = createRecordStore({
    getItemAsync: async key => db.get(key) ?? null,
    setItemAsync: async (key, text) => {
      assert.ok(Buffer.byteLength(text) <= 1950);
      if (key === 'old.2.1') throw new Error('storage full');
      db.set(key, text);
    },
    deleteItemAsync: async key => { db.delete(key); },
  }, () => String(++version));
  const large = '蓝鲸🐋'.repeat(1400);
  assert.equal(await store.get('old'), 'legacy');
  await store.set('old', large);
  await assert.rejects(store.set('old', large + '!'), /storage full/);
  assert.equal(await store.get('old'), large);
  await Promise.all(['A','B','C'].map(s => store.update('new', old => (old ?? '') + s)));
  assert.equal(await store.get('new'), 'ABC');
});

test('separate approvals remain actionable, failed scheduling can retry, duplicates stay suppressed', () => {
  const d = new NotificationDeduplicator();
  const note = (id: string, host = 'a') => d.evaluateInteraction(host, 's', {
    interactionId: id, kind: 'approval', sessionId: 's', createdAt: 1,
  }, DEFAULT_NOTIFICATION_SETTINGS, 123);
  const first = note('one')!;
  assert.ok(first);
  assert.equal(note('one'), null);
  assert.ok(note('two'));
  assert.ok(note('one', 'b'));
  finishNotification(first, false);
  assert.ok(note('one'));
});

test('backfill resumes at the page limit and replays final events once', async () => {
  const state = createSessionSyncState('h','s',1);
  const snap = ingestFollowFrame(state, {type:'snapshot', cursor:4});
  ingestFollowFrame(state, {type:'event', event:{seq:5, type:'turn/end'}});
  const page = (seq: number) => ({instanceId:'h', hasMore:true, records:[{type:'event' as const, event:{type:'user/message',seq}}]});
  const res = await backfillFromCut(state, async () => page(4), {...snap,maxPages:1});
  assert.equal(res.truncated, true);
  assert.equal(state.phase, 'incomplete');
  assert.equal(state.snapshotCut, 4);
  state.streamingText = 'pending';
  const seen: number[] = [];
  await backfillFromCut(state, async ({beforeSeq}) => { seen.push(beforeSeq!); return page(beforeSeq! - 1); }, snap);
  assert.deepEqual(seen,[4,3]);
  assert.equal(state.confirmedCursor,5);
  assert.equal(state.streamingText,'');
  assert.equal(state.phase,'live');
  assert.deepEqual(state.gaps,[]);
});

test('synchronous XHR abort cannot turn a timeout or rotation into cancellation', async () => {
  const original = globalThis.XMLHttpRequest;
  let latest: Fake;
  class Fake {
    status = 200;
    responseText = '';
    onabort?: () => void;
    onprogress?: () => void;
    open() { latest = this; }
    send() {}
    abort() { this.onabort?.(); }
  }
  globalThis.XMLHttpRequest = Fake as unknown as typeof XMLHttpRequest;
  try {
    const open = (signal?: AbortSignal) => consumeSseWithXhr('https://example.test', {}, () => {}, signal, undefined, 15, 15);
    await assert.rejects(open(), {reason:'connect-timeout'});
    const heartbeat = open();
    latest!.responseText = ': hi\n\n';
    latest!.onprogress?.();
    await assert.rejects(heartbeat, {reason:'heartbeat-timeout'});
    const rotated = open();
    latest!.responseText = ':' + ' '.repeat(2 * 1024 * 1024) + '\n\n';
    latest!.onprogress?.();
    assert.equal(await rotated, 'rotated');
    const ctrl = new AbortController();
    const cancelled = open(ctrl.signal);
    ctrl.abort();
    assert.equal(await cancelled,'cancelled');
  } finally { globalThis.XMLHttpRequest = original; }
});
