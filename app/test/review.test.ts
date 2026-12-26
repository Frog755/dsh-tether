import assert from 'node:assert/strict';
import test from 'node:test';
import { createDraftSession, createInitialNavigationState, navigationReducer, pickLatestActiveSession } from '../src/runtime/navigation.ts';
import { computeHostPollIntervalMs, inferTurnOutcomeFromSession } from '../src/runtime/syncHelpers.ts';
import { PersistenceQueue } from '../src/runtime/persistenceQueue.ts';
import { parseMarkdownBlocks, parseMarkdownBlocksIncremental, tokenizeInlineMarkdown } from '../src/utils/markdownParser.ts';
import { parseDshUiPayload, extractChartModel, computeStackedBounds } from '../src/utils/dshChartModel.ts';
import { analyzePasteText, parseTerminalBridgeMessage, TerminalWriteQueue } from '../src/core/terminalKeys.ts';
import { DshBridgeClient, parsePairingInvite, sanitizeInviteUrl } from '../src/core/client.ts';
import { createSessionSyncState, ingestFollowFrame, buildDisplayMessages, prependOlderPage } from '../src/core/sync.ts';

test('a stale materialization cannot replace a newer draft in the same workspace', () => {
  const open = { type: 'OPEN_CHAT', instanceId: 'a', session: createDraftSession('/demo'), reason: 'user', forceNewDraftMount: true } as const;
  const first = navigationReducer(createInitialNavigationState(), open);
  const next = navigationReducer(first, open);
  assert.ok(first.route.name === 'chat' && next.route.name === 'chat');
  assert.notEqual(first.route.chatKey, next.route.chatKey);
  const materialize = { type: 'MATERIALIZE_DRAFT', instanceId: 'a', draftKey: first.route.chatKey, created: {sessionId: 's'} } as const;
  assert.deepEqual(navigationReducer(next, materialize).route, next.route);
  const ready = navigationReducer(first, materialize);
  assert.ok(ready.route.name === 'chat');
  assert.equal(ready.route.chatKey, first.route.chatKey);
  assert.equal(ready.route.session.sessionId, 's');
  const git = navigationReducer(ready, { type: 'PUSH', route: {name:'git', instanceId:'a', session:ready.route.session} });
  assert.equal(git.route.name, 'git');
  assert.deepEqual(navigationReducer(git, {type:'GO_BACK', hasActiveHost:true}).route, ready.route);
  assert.equal(pickLatestActiveSession([{sessionId:'archived'}],['archived']), null);
});

test('pause background polling, back off offline hosts and distinguish idle from success', () => {
  const base = { isActiveHost:false, activeHasLiveSse:false, hasRunningSession:false, hasOtherRunningSession:false,
    consecutiveFailures:0, isForeground:false, backgroundMonitor:false };
  assert.equal(computeHostPollIntervalMs(base), null);
  assert.equal(computeHostPollIntervalMs({...base, isForeground:true, consecutiveFailures:10}), 300000);
  assert.equal(inferTurnOutcomeFromSession({sessionId:'a',running:false}), 'unknown');
});

test('flush coalesces the most recent pending cache write', async () => {
  const q = new PersistenceQueue();
  const writes: number[] = [];
  for (const n of [1,2,3]) q.enqueue('cache', async () => { writes.push(n); }, {debounceMs: 5000});
  await q.flushAll();
  assert.deepEqual(writes,[3]);
});

test('copyable code preserves tags, whitespace and CRLF during streaming', () => {
  const raw = '  <details><summary> a </summary>\r\n<br/>\r\n';
  const start = 'Text\r\n\r\n~~~html\r\n' + raw;
  const full = start + '~~~\r\n';
  const blocks = parseMarkdownBlocks(full);
  const code = blocks.find(b => b.type === 'code');
  assert.ok(code?.type === 'code');
  assert.equal(code.content, raw);
  assert.deepEqual(parseMarkdownBlocksIncremental(parseMarkdownBlocksIncremental(null,start),full).blocks,blocks);
  assert.deepEqual(tokenizeInlineMarkdown('`<br>`'),[{type:'code',value:'<br>'}]);
});

test('typed rich nodes stay intact and stacked charts separate positive and negative values', () => {
  const checklist = {type:'checklist',items:[{id:'task',label:'test'}]};
  assert.deepEqual(parseDshUiPayload(JSON.stringify(checklist)), [checklist]);
  assert.equal(extractChartModel({type:'line', data:[1,2]}).kind, 'line');
  assert.deepEqual(computeStackedBounds([2,-3,5,-2].map(value => ({label:'a',data:[{label:'x',value}]})),1), {minY:-5,maxY:7});
});

test('terminal input is ordered, errors are visible and detached writes are cancelled', async () => {
  const q = new TerminalWriteQueue();
  const writes: number[] = [];
  const results = await Promise.all([1,2].map(n => q.enqueue('term','scope',async () => {
    await Promise.resolve();
    writes.push(n);
    if (n === 2) throw new Error('disconnected');
  })));
  assert.deepEqual(writes,[1,2]);
  assert.deepEqual(results.map(r=>r.ok), [true,false]);
  const first = q.enqueue('term','scope',async () => {});
  const stale = q.enqueue('term','scope',async () => { writes.push(3); });
  q.clearTerminal('term');
  await first;
  assert.equal((await stale).ok,false);
  assert.deepEqual(writes,[1,2]);
  assert.ok(analyzePasteText('line\n').needsConfirmation);
  assert.equal(parseTerminalBridgeMessage('{"type":"input","data":42}'),null);
});

test('display reuses completed turns and stops paging repeated history', async () => {
  const state = createSessionSyncState('a','s');
  ingestFollowFrame(state,{type:'event',event:{seq:4,type:'user/message',data:{text:'one'}}});
  ingestFollowFrame(state,{type:'event',event:{seq:5,type:'turn/end'}});
  const first = buildDisplayMessages(state);
  assert.equal(first.length,1);
  ingestFollowFrame(state,{type:'assistant-stream',delta:'more'});
  assert.equal(buildDisplayMessages(state)[0], first[0]);
  assert.equal((await prependOlderPage(state, async () => ({instanceId:'a',records:state.records.slice(),hasMore:true}))).hasMore,false);
});

test('JSON invitation and plain origins follow the same transport policy', () => {
  assert.equal(parsePairingInvite('{"hostUrl":"http://example.test","pairingCode":"12345678"}'),null);
  assert.equal(sanitizeInviteUrl('https://example.test:443/'),'https://example.test:443');
  assert.equal(sanitizeInviteUrl('https://example.test/path'),undefined);
});

test('a malformed success body does not record a healthy endpoint', async () => {
  const events: boolean[] = [];
  const client = new DshBridgeClient({baseUrl:'https://example.test', deviceToken:'test',
    onNetworkResult: result => events.push(result.ok),
    fetchImpl: async () => new Response('invalid',{status:200})});
  await assert.rejects(client.instance(), {code:'invalid-response'});
  assert.deepEqual(events,[false]);
});
