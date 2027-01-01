import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHAT_LIST_PADDING_TOP,
  SCROLL_ANCHOR_GUARD_MS,
  SCROLL_LONG_PRESS_DETACH_MS,
  SCROLL_SETTLE_GUARD_MS,
  SCROLL_TOUCH_GUARD_MS,
  computeStreamingAnswerAdjustment,
  computeViewportResizeAdjustment,
  createChatScrollState,
  evaluateContentSizeChange,
  onListMomentumScrollBegin,
  onListMomentumScrollEnd,
  onListScroll,
  onListScrollBeginDrag,
  onListScrollEndDrag,
  onListTouchEnd,
  onListTouchStart,
  onRequestScrollToBottom,
  reconcileExpiredJump,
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

test('long-pressing streaming message suppresses auto-scroll past 600ms and detaches on release for selection', () => {
  const state = createChatScrollState();
  const t0 = 1000;

  onListTouchStart(state, t0);
  // Still holding finger after 600ms (well beyond 250ms touch guard) -> MUST NOT auto-scroll.
  assert.equal(
    shouldAutoScrollOnContentSizeChange(state, { followReplies: true, isSearchActive: false, now: t0 + 600 }),
    false,
  );

  // Finger lifts (or Android selection cancels touch) after long press -> detaches & activates selectionHold.
  const endFx = onListTouchEnd(state, t0 + SCROLL_LONG_PRESS_DETACH_MS + 250, { cancelled: true });
  assert.equal(state.isTouching, false);
  assert.equal(state.followMode, 'detached');
  assert.equal(state.selectionHold, true);
  assert.equal(endFx.markReadThrough, true);

  // Even if native emits a passive offsetY=0 scroll event while text selection is active,
  // followMode MUST stay detached and auto-scroll MUST stay off.
  onListScroll(state, 0, { followReplies: true, isSearchActive: false, now: t0 + 1100 });
  assert.equal(state.followMode, 'detached');
  assert.equal(
    shouldAutoScrollOnContentSizeChange(state, { followReplies: true, isSearchActive: false, now: t0 + 1200 }),
    false,
  );

  // Explicit scroll-to-bottom button clears selectionHold and resumes following.
  onRequestScrollToBottom(state, { reduceMotion: false, now: t0 + 1300 });
  assert.equal(state.selectionHold, false);
  assert.equal(state.followMode, 'following');
  assert.equal(
    shouldAutoScrollOnContentSizeChange(state, { followReplies: true, isSearchActive: false, now: t0 + 1350 }),
    true,
  );

  // Short tap (< 350ms) at bottom keeps following once released.
  const tapState = createChatScrollState();
  onListTouchStart(tapState, t0);
  onListTouchEnd(tapState, t0 + 80);
  assert.equal(tapState.followMode, 'following');
  assert.equal(tapState.selectionHold, false);
  assert.equal(
    shouldAutoScrollOnContentSizeChange(tapState, { followReplies: true, isSearchActive: false, now: t0 + 90 }),
    true,
  );
});

test('touching list to halt Android momentum clears isMomentum even if onMomentumScrollEnd never fires', () => {
  const state = createChatScrollState();
  state.viewportHeight = 700;
  state.offset = 350;
  state.followMode = 'detached';
  onListMomentumScrollBegin(state);
  assert.equal(state.isMomentum, true);

  // Finger presses down to stop the fling and lifts without dragging.
  onListTouchStart(state, 2000);
  assert.equal(state.isMomentum, false);
  onListTouchEnd(state, 2080);
  assert.equal(state.isTouching, false);
  assert.equal(state.isMomentum, false);

  // Streaming compensation is NOT stuck blocked by stale isMomentum.
  const compFx = computeStreamingAnswerAdjustment(state, {
    prevAnswerHeight: 500,
    nextAnswerHeight: 540,
    followReplies: true,
    isSearchActive: false,
    now: 2100,
  });
  assert.equal(compFx.scrollToOffset, 390);
});

test('fast upward flick from offset 0 does not snap back during drag-to-momentum gap', () => {
  const state = createChatScrollState();
  onListScrollBeginDrag(state, 1000);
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

test('touch interrupting jump-to-bottom before RAF or jump timeout never leaves state stuck in jumpingToBottom', () => {
  // Case 1: Touch starts before RAF executes.
  const state = createChatScrollState();
  state.viewportHeight = 700;
  state.offset = 420;
  state.followMode = 'detached';

  onRequestScrollToBottom(state, { reduceMotion: false, now: 1000 });
  assert.equal(state.followMode, 'jumpingToBottom');

  const touchFx = onListTouchStart(state, 1005);
  assert.equal(touchFx.cancelPendingAutoScroll, true);
  assert.equal(state.followMode, 'detached');
  assert.equal(touchFx.awayFromBottom, true);

  onListTouchEnd(state, 1050);
  // Streaming compensation works immediately without waiting for any onScroll event.
  const compFx = computeStreamingAnswerAdjustment(state, {
    prevAnswerHeight: 500,
    nextAnswerHeight: 540,
    followReplies: true,
    isSearchActive: false,
    now: 3200,
  });
  assert.equal(compFx.scrollToOffset, 460);

  // Case 2: Jump expires at 900ms, contentSizeChange arrives at 910ms BEFORE 940ms timer.
  // Pure predicate must NOT mutate state; evaluateContentSizeChange returns the FAB-restore ScrollEffect!
  const state2 = createChatScrollState();
  state2.offset = 400;
  state2.followMode = 'detached';
  onRequestScrollToBottom(state2, { reduceMotion: false, now: 0 });
  assert.equal(state2.followMode, 'jumpingToBottom');
  assert.equal(
    shouldAutoScrollOnContentSizeChange(state2, { followReplies: true, isSearchActive: false, now: 910 }),
    false,
  );
  // Pure query did not swallow the transition!
  assert.equal(state2.followMode, 'jumpingToBottom');

  const evalRes = evaluateContentSizeChange(state2, { followReplies: true, isSearchActive: false, now: 910 });
  assert.equal(evalRes.shouldAutoScroll, false);
  assert.equal(state2.followMode, 'detached');
  assert.equal(evalRes.effect.awayFromBottom, true);
  assert.equal(evalRes.effect.markReadThrough, true);

  // Subsequent 940ms timer is a clean no-op.
  assert.deepEqual(reconcileExpiredJump(state2, 940), {});

  // If offset was already 0 when expired, evaluateContentSizeChange restores following and enables auto-scroll.
  const state3 = createChatScrollState();
  state3.offset = 0;
  state3.followMode = 'jumpingToBottom';
  state3.jumpUntil = 5900;
  const eval3 = evaluateContentSizeChange(state3, { followReplies: true, isSearchActive: false, now: 7000 });
  assert.equal(eval3.shouldAutoScroll, true);
  assert.equal(state3.followMode, 'following');
  assert.equal(eval3.effect.clearReadThrough, true);
});

test('returning to bottom or tapping jump-to-bottom restores follow mode, and dragging interrupts jump', () => {
  const state = createChatScrollState();
  onListScrollBeginDrag(state, 1000);
  onListScroll(state, 420, { followReplies: true, isSearchActive: false, now: 1020 });
  onListScrollEndDrag(state, 420, 0, { followReplies: true, isSearchActive: false, now: 1040 });
  assert.equal(state.followMode, 'detached');

  const reqFx = onRequestScrollToBottom(state, { reduceMotion: false, now: 1100 });
  assert.equal(state.followMode, 'jumpingToBottom');
  assert.equal(reqFx.clearReadThrough, true);
  assert.equal(reqFx.awayFromBottom, false);

  onListScrollBeginDrag(state, 1200);
  assert.equal(state.followMode, 'detached');

  onListScroll(state, 0, { followReplies: true, isSearchActive: false, now: 1250 });
  assert.equal(state.followMode, 'detached');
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

  state.offset = CHAT_LIST_PADDING_TOP + 40 + 500 + 20;
  const historyFx = computeStreamingAnswerAdjustment(state, {
    prevAnswerHeight: 500,
    nextAnswerHeight: 560,
    followReplies: true,
    isSearchActive: false,
    now: 2000,
  });
  assert.equal(historyFx.scrollToOffset, undefined);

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

  onListScroll(state, 300, { followReplies: true, isSearchActive: false, now: 2120 });
  assert.equal(state.offset, 360);
  assert.equal(state.followMode, 'detached');

  onListScroll(state, 360, { followReplies: true, isSearchActive: false, now: 2140 });
  assert.equal(state.pendingAnchorTarget, null);
  assert.equal(state.offset, 360);

  const shrinkFx = computeStreamingAnswerAdjustment(state, {
    prevAnswerHeight: 560,
    nextAnswerHeight: 520,
    followReplies: true,
    isSearchActive: false,
    now: 2140 + SCROLL_ANCHOR_GUARD_MS,
  });
  assert.equal(shrinkFx.scrollToOffset, undefined);
});

test('keyboard close reverse compensation ignores stale higher offset and computes exact next offset', () => {
  const state = createChatScrollState();
  state.viewportHeight = 380;
  state.offset = 400;
  state.followMode = 'detached';

  // Keyboard closes -> viewport grows from 380 to 680 -> target offset decreases 400 -> 100.
  const closeFx = computeViewportResizeAdjustment(state, 680, { isSearchActive: false, now: 3000 });
  assert.equal(closeFx.scrollToOffset, 100);
  assert.equal(state.offset, 100);

  // Delayed stale onScroll with previous offset 400 must be ignored (direction-aware guard).
  onListScroll(state, 400, { followReplies: true, isSearchActive: false, now: 3020 });
  assert.equal(state.offset, 100);

  // Subsequent layout resize 680 -> 700 adjusts from 100 -> 80 (not 400 -> 380).
  const nextFx = computeViewportResizeAdjustment(state, 700, { isSearchActive: false, now: 3040 });
  assert.equal(nextFx.scrollToOffset, 80);
  assert.equal(state.offset, 80);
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
