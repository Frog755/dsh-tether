import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHAT_LIST_PADDING_TOP,
  SCROLL_ANCHOR_GUARD_MS,
  SCROLL_SETTLE_GUARD_MS,
  SCROLL_TOUCH_GUARD_MS,
  computeStreamingAnswerAdjustment,
  computeViewportResizeAdjustment,
  createChatScrollState,
  onListMomentumScrollBegin,
  onListMomentumScrollEnd,
  onListScroll,
  onListScrollBeginDrag,
  onListScrollEndDrag,
  onListTouchStart,
  onRequestScrollToBottom,
  shouldAutoScrollOnContentSizeChange,
} from '../src/core/chatScroll.ts';

test('user upward drag immediately cancels auto-scroll and detaches follow mode', () => {
  const state = createChatScrollState();
  const t0 = 1000;

  assert.equal(
    shouldAutoScrollOnContentSizeChange(state, { followReplies: true, isSearchActive: false, now: t0 }),
    true,
  );

  // Touch down cancels pending auto-scroll even before touchSlop triggers drag.
  const touchFx = onListTouchStart(state, t0 + 10);
  assert.equal(touchFx.cancelPendingAutoScroll, true);
  assert.equal(
    shouldAutoScrollOnContentSizeChange(state, { followReplies: true, isSearchActive: false, now: t0 + 20 }),
    false,
  );

  const dragFx = onListScrollBeginDrag(state, t0 + 30);
  assert.equal(dragFx.cancelPendingAutoScroll, true);
  assert.equal(state.isDragging, true);

  // Small upward scroll while dragging detaches immediately.
  const scrollFx = onListScroll(state, 24, { followReplies: true, isSearchActive: false, now: t0 + 50 });
  assert.equal(state.followMode, 'detached');
  assert.equal(scrollFx.markReadThrough, true);
  assert.equal(scrollFx.cancelPendingAutoScroll, true);

  // End drag with velocity guards the gap before onMomentumScrollBegin.
  onListScrollEndDrag(state, 60, 1.5, { followReplies: true, isSearchActive: false, now: t0 + 80 });
  assert.equal(state.followMode, 'detached');
  assert.equal(state.isDragging, false);
  assert.equal(
    shouldAutoScrollOnContentSizeChange(state, { followReplies: true, isSearchActive: false, now: t0 + 100 }),
    false,
  );

  // Momentum keeps JS auto-scroll disabled.
  onListMomentumScrollBegin(state);
  assert.equal(state.isMomentum, true);
  assert.equal(
    shouldAutoScrollOnContentSizeChange(state, { followReplies: true, isSearchActive: false, now: t0 + 150 }),
    false,
  );

  onListMomentumScrollEnd(state, 360, { followReplies: true, isSearchActive: false, now: t0 + 300 });
  assert.equal(state.isMomentum, false);
  assert.equal(state.followMode, 'detached');
  assert.equal(
    shouldAutoScrollOnContentSizeChange(state, { followReplies: true, isSearchActive: false, now: t0 + 400 }),
    false,
  );
});

test('fast upward flick from offset 0 does not snap back during drag-to-momentum gap', () => {
  const state = createChatScrollState();
  onListScrollBeginDrag(state, 1000);
  // Finger lifts with upward velocity before native scroll offset leaves 0..2.
  const endFx = onListScrollEndDrag(state, 1, 2.4, {
    followReplies: true,
    isSearchActive: false,
    now: 1040,
  });
  assert.equal(state.followMode, 'detached');
  assert.equal(endFx.cancelPendingAutoScroll, true);
  assert.equal(
    shouldAutoScrollOnContentSizeChange(state, { followReplies: true, isSearchActive: false, now: 1050 }),
    false,
  );
  assert.equal(
    shouldAutoScrollOnContentSizeChange(state, {
      followReplies: true,
      isSearchActive: false,
      now: 1040 + SCROLL_SETTLE_GUARD_MS + 10,
    }),
    false,
  );
});

test('returning to bottom or tapping jump-to-bottom restores follow mode, and dragging interrupts jump', () => {
  const state = createChatScrollState();
  onListScrollBeginDrag(state, 1000);
  onListScroll(state, 420, { followReplies: true, isSearchActive: false, now: 1020 });
  onListScrollEndDrag(state, 420, 0, { followReplies: true, isSearchActive: false, now: 1040 });
  assert.equal(state.followMode, 'detached');

  // Tap scroll-to-bottom button -> enters jumpingToBottom.
  const reqFx = onRequestScrollToBottom(state, { reduceMotion: false, now: 1100 });
  assert.equal(state.followMode, 'jumpingToBottom');
  assert.equal(reqFx.clearReadThrough, true);
  assert.equal(reqFx.awayFromBottom, false);

  // User grabs list mid-jump -> immediately cancels jump and detaches.
  onListScrollBeginDrag(state, 1200);
  assert.equal(state.followMode, 'detached');

  // Scroll smoothly back to 0 and release -> restores following.
  onListScroll(state, 0, { followReplies: true, isSearchActive: false, now: 1250 });
  assert.equal(state.followMode, 'detached'); // Still dragging; don't re-attach mid-drag!
  const settleFx = onListScrollEndDrag(state, 0, 0, { followReplies: true, isSearchActive: false, now: 1300 });
  assert.equal(state.followMode, 'following');
  assert.equal(settleFx.clearReadThrough, true);
  assert.equal(
    shouldAutoScrollOnContentSizeChange(state, { followReplies: true, isSearchActive: false, now: 1300 + SCROLL_TOUCH_GUARD_MS }),
    true,
  );
});

test('streaming answer compensation skips older history anchored by MVCP and blocks stale scroll regression', () => {
  const state = createChatScrollState();
  state.viewportHeight = 700;
  state.headerHeight = 40;
  state.followMode = 'detached';

  // Reading older history past header + streaming bubble -> native MVCP handles it; JS must not touch scroll.
  state.offset = CHAT_LIST_PADDING_TOP + 40 + 500 + 20;
  const historyFx = computeStreamingAnswerAdjustment(state, {
    prevAnswerHeight: 500,
    nextAnswerHeight: 560,
    followReplies: true,
    isSearchActive: false,
    now: 2000,
  });
  assert.equal(historyFx.scrollToOffset, undefined);

  // Reading inside the streaming bubble itself -> JS compensates growth and guards stale onScroll.
  state.offset = 300;
  const insideFx = computeStreamingAnswerAdjustment(state, {
    prevAnswerHeight: 500,
    nextAnswerHeight: 560,
    followReplies: true,
    isSearchActive: false,
    now: 2100,
  });
  assert.equal(insideFx.scrollToOffset, 360);
  assert.equal(state.offset, 360);

  // Stale native scroll frame with old offset=300 (or 0) must not pull offset backwards or re-attach followMode!
  onListScroll(state, 300, { followReplies: true, isSearchActive: false, now: 2120 });
  assert.equal(state.offset, 360);
  assert.equal(state.followMode, 'detached');

  // Once native reports the new offset or guard expires, state syncs cleanly.
  onListScroll(state, 360, { followReplies: true, isSearchActive: false, now: 2140 });
  assert.equal(state.pendingAnchorOffset, null);
  assert.equal(state.offset, 360);

  // Shrinking height never triggers negative jump.
  const shrinkFx = computeStreamingAnswerAdjustment(state, {
    prevAnswerHeight: 560,
    nextAnswerHeight: 520,
    followReplies: true,
    isSearchActive: false,
    now: 2140 + SCROLL_ANCHOR_GUARD_MS,
  });
  assert.equal(shrinkFx.scrollToOffset, undefined);
});

test('viewport resize (keyboard) preserves reading offset when detached and never runs during drag/momentum', () => {
  const state = createChatScrollState();
  state.viewportHeight = 700;
  state.offset = 400;
  state.followMode = 'detached';

  const shrunkFx = computeViewportResizeAdjustment(state, 380, { isSearchActive: false, now: 3000 });
  assert.equal(shrunkFx.scrollToOffset, 720);
  assert.equal(state.offset, 720);

  state.isMomentum = true;
  const duringMomentumFx = computeViewportResizeAdjustment(state, 700, { isSearchActive: false, now: 3100 });
  assert.equal(duringMomentumFx.scrollToOffset, undefined);
  assert.equal(state.viewportHeight, 700);
});
