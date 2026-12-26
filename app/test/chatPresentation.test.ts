import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compactModelName, isCurrentChoice, latestSequence, newTurns, queueArchive,
  readingOffset, composerLayout, sheetBounds, workspacePreview,
} from '../src/core/chatPresentation.ts';
import { computeDrawerSemanticSignature } from '../src/runtime/syncHelpers.ts';
import type { ChatDisplayMessage } from '../src/core/types.ts';

test('workspace preview includes current and pending conversations beyond the first six', () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({
    sessionId: String(i), title: '同名会话', hasPendingInput: i === 8,
  }));
  assert.deepEqual(workspacePreview(rows, '9').map(r => Number(r.sessionId)), [0, 1, 2, 3, 4, 5, 8, 9]);
  assert.equal(workspacePreview(rows, '8').length, 7);
  assert.equal(workspacePreview(rows).length, 7);
  assert.equal(workspacePreview(rows, '9', '7').length, 9);
});

test('pending and error changes alone invalidate drawer content', () => {
  const signature = (hasPendingInput: boolean, hasError: boolean) => computeDrawerSemanticSignature({
    sessions: [{ sessionId: 'a', running: true, hasPendingInput, hasError }],
    workspaces: [], pinnedIds: [], archivedIds: [],
  });
  assert.notEqual(signature(false, false), signature(true, false));
  assert.notEqual(signature(false, false), signature(false, true));
});

test('compact model labels preserve both the variant and version', () => {
  assert.equal(compactModelName('provider/DeepSeek-V4.1-Flash'), 'V4.1 Flash');
  assert.equal(compactModelName('DeepSeek V4.1 Pro'), 'V4.1 Pro');
  assert.equal(compactModelName('Claude Sonnet 4.5'), 'Sonnet 4.5');
  assert.equal(compactModelName('OpenAI GPT-5.3-Codex'), 'GPT 5.3 Codex');
  assert.equal(compactModelName('Qwen3-32B'), 'Qwen3-32B');
  assert.equal(compactModelName('DeepSeek V4.1 Flash · WorkBuddy'), 'V4.1 Flash');
  assert.equal(compactModelName('DeepSeek-V4-Pro · route/a'), 'V4 Pro');
});

test('one toolbar adapts to dual actions and font scaling without moving controls', () => {
  assert.deepEqual(composerLayout(390, 1, false), { shortEffort: false, shortContext: false });
  assert.deepEqual(composerLayout(320, 1, true), { shortEffort: true, shortContext: true });
  assert.equal(composerLayout(390, 1, true).shortEffort, true);
  assert.equal(composerLayout(390, 1.4, false).shortEffort, true);
});

test('all sheets stay inside resized viewports, including a height below 260dp', () => {
  for (const height of [138, 240, 350, 430, 810, 1450]) {
    for (const inset of [0, 24, 44]) {
      const bounds = sheetBounds(height, 42, inset);
      assert.ok(bounds.bottom >= inset);
      assert.ok(bounds.maxHeight + bounds.bottom <= height - 42 - 8);
      assert.ok(bounds.maxHeight <= 640);
    }
  }
});

test('only the latest model response in the same chat may commit or roll back', () => {
  assert.ok(isCurrentChoice(4, 7, 4, 7));
  assert.ok(!isCurrentChoice(4, 6, 4, 7));
  assert.ok(!isCurrentChoice(3, 7, 4, 7));
});

test('older history, pending prompts, stream fragments and tools do not inflate unread turns', () => {
  const message = (role: ChatDisplayMessage['role'], seq?: number, text = ''): ChatDisplayMessage =>
    ({ id: role + seq, seq, role, text });
  const items = [message('user', 1), message('assistant', 2), message('trace', 3),
    { ...message('assistant'), streaming: true }];
  const since = latestSequence(items);
  assert.equal(since, 3);
  assert.equal(newTurns([message('user', 0), ...items, message('assistant', 4)], since), 0);
  items.push(message('user', 5), message('tool', 6), message('assistant', 7), message('assistant', 8));
  assert.equal(newTurns(items, since), 1);
  items.push(message('system', 9, '定时任务触发'), message('user'));
  assert.equal(newTurns(items, since), 2);
  assert.equal(latestSequence(items), 9);
});

test('inverted reading anchor survives keyboard resize and a growing code answer', () => {
  const shrunk = readingOffset(900, 630, 310, 48);
  assert.equal(shrunk, 1268);
  assert.equal(readingOffset(shrunk, 310, 630), 948);
  assert.equal(readingOffset(50, 320, 650), 0);
  assert.equal(readingOffset(50, 0, 650), 50);
});

test('rapid archives keep independent undo targets and exclude other devices and expired notices', () => {
  const first = { host: 'host-1', id: 'a', expires: 5000 };
  const second = { ...first, id: 'b', expires: 5500 };
  const both = queueArchive([first], second, 500);
  assert.deepEqual(both, [first, second]);
  assert.deepEqual(queueArchive(both, second, 5000), [second]);
  const other = { ...first, host: 'host-2', expires: 5800 };
  assert.deepEqual(queueArchive(both, other, 800), [other]);
});
