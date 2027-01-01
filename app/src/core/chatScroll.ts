import { readingOffset } from './chatPresentation.ts';

export type ScrollFollowMode = 'following' | 'detached' | 'jumpingToBottom';

/** Content top padding (`styles.listContent.paddingTop`) of the inverted chat FlatList. */
export const CHAT_LIST_PADDING_TOP = 12;
export const SCROLL_BOTTOM_EPSILON = 2;
export const SCROLL_AWAY_FAB_THRESHOLD = 220;
export const SCROLL_TOUCH_GUARD_MS = 250;
export const SCROLL_LONG_PRESS_DETACH_MS = 350;
export const SCROLL_SETTLE_GUARD_MS = 240;
export const SCROLL_ANCHOR_GUARD_MS = 160;

export interface ChatScrollState {
  followMode: ScrollFollowMode;
  /** True while a finger is physically pressed on the list (from touchStart until touchEnd/touchCancel). */
  isTouching: boolean;
  touchStartedAt: number;
  /** True after a non-drag long press (e.g. text selection) until user drags or explicitly jumps to bottom. */
  selectionHold: boolean;
  isDragging: boolean;
  isMomentum: boolean;
  offset: number;
  viewportHeight: number;
  headerHeight: number;
  jumpUntil: number;
  touchGuardUntil: number;
  settleUntil: number;
  pendingAnchorFrom: number | null;
  pendingAnchorTarget: number | null;
  pendingAnchorUntil: number;
}

export interface ScrollEffect {
  cancelPendingAutoScroll?: boolean;
  markReadThrough?: boolean;
  clearReadThrough?: boolean;
  awayFromBottom?: boolean;
  scrollToOffset?: number;
}

export function createChatScrollState(): ChatScrollState {
  return {
    followMode: 'following',
    isTouching: false,
    touchStartedAt: 0,
    selectionHold: false,
    isDragging: false,
    isMomentum: false,
    offset: 0,
    viewportHeight: 0,
    headerHeight: 0,
    jumpUntil: 0,
    touchGuardUntil: 0,
    settleUntil: 0,
    pendingAnchorFrom: null,
    pendingAnchorTarget: null,
    pendingAnchorUntil: 0,
  };
}

function clearPendingAnchor(state: ChatScrollState) {
  state.pendingAnchorFrom = null;
  state.pendingAnchorTarget = null;
  state.pendingAnchorUntil = 0;
}

/**
 * Reconcile an expired `jumpingToBottom` window even when no trailing `onScroll` event arrived.
 */
export function reconcileExpiredJump(state: ChatScrollState, now: number): ScrollEffect {
  if (state.followMode !== 'jumpingToBottom' || now < state.jumpUntil) return {};
  state.jumpUntil = 0;
  if (state.offset <= SCROLL_BOTTOM_EPSILON && !state.selectionHold) {
    state.followMode = 'following';
    return { clearReadThrough: true, awayFromBottom: false };
  }
  state.followMode = 'detached';
  return {
    markReadThrough: true,
    awayFromBottom: state.offset > SCROLL_AWAY_FAB_THRESHOLD,
  };
}

export function onListTouchStart(state: ChatScrollState, now: number): ScrollEffect {
  state.isTouching = true;
  state.touchStartedAt = now;
  state.touchGuardUntil = now + SCROLL_TOUCH_GUARD_MS;
  // Touching an Android ScrollView aborts any active fling immediately and may cancel onMomentumScrollEnd.
  state.isMomentum = false;
  state.settleUntil = 0;
  clearPendingAnchor(state);

  const effect: ScrollEffect = { cancelPendingAutoScroll: true };
  if (state.followMode === 'jumpingToBottom') {
    state.jumpUntil = 0;
    if (state.offset <= SCROLL_BOTTOM_EPSILON && !state.selectionHold) {
      state.followMode = 'following';
      effect.clearReadThrough = true;
      effect.awayFromBottom = false;
    } else {
      state.followMode = 'detached';
      effect.markReadThrough = true;
      effect.awayFromBottom = state.offset > SCROLL_AWAY_FAB_THRESHOLD;
    }
  }
  return effect;
}

export function onListTouchEnd(
  state: ChatScrollState,
  now: number,
  opts?: { cancelled?: boolean },
): ScrollEffect {
  const holdMs = state.touchStartedAt > 0 ? Math.max(0, now - state.touchStartedAt) : 0;
  state.isTouching = false;
  state.touchStartedAt = 0;

  const effect = reconcileExpiredJump(state, now);
  // A long press (e.g. selecting text while streaming) detaches follow mode and holds
  // against spurious offsetY=0 scroll events until the user explicitly drags or jumps to bottom.
  if (!state.isDragging && holdMs >= SCROLL_LONG_PRESS_DETACH_MS) {
    state.selectionHold = true;
    if (state.followMode !== 'detached') {
      state.followMode = 'detached';
      effect.markReadThrough = true;
    }
    effect.cancelPendingAutoScroll = true;
    return effect;
  }

  // If touch was cancelled because ScrollView took over for dragging, keep drag state untouched.
  if (opts?.cancelled && state.isDragging) {
    return effect;
  }
  state.touchGuardUntil = 0;
  return effect;
}

export function onListScrollBeginDrag(state: ChatScrollState, now: number): ScrollEffect {
  state.isDragging = true;
  state.isMomentum = false;
  state.selectionHold = false;
  state.jumpUntil = 0;
  state.settleUntil = 0;
  state.touchGuardUntil = Math.max(state.touchGuardUntil, now + SCROLL_TOUCH_GUARD_MS);
  clearPendingAnchor(state);
  const effect: ScrollEffect = { cancelPendingAutoScroll: true };
  if (state.followMode === 'jumpingToBottom') {
    state.followMode = 'detached';
    effect.markReadThrough = true;
    effect.awayFromBottom = state.offset > SCROLL_AWAY_FAB_THRESHOLD;
  }
  return effect;
}

export function onListScroll(
  state: ChatScrollState,
  rawOffsetY: number,
  opts: { followReplies: boolean; isSearchActive: boolean; now: number },
): ScrollEffect {
  if (opts.isSearchActive) return {};
  const offsetY = Math.max(0, rawOffsetY);
  const effect: ScrollEffect = {};

  // Ignore stale pre-command native scroll frames right after JS adjusts the reading anchor,
  // checking direction so both upward growth (+delta) and keyboard-close shrinking (-delta) are guarded.
  if (
    !state.isDragging &&
    !state.isMomentum &&
    !state.isTouching &&
    state.pendingAnchorTarget !== null &&
    state.pendingAnchorFrom !== null
  ) {
    if (opts.now < state.pendingAnchorUntil) {
      const target = state.pendingAnchorTarget;
      const from = state.pendingAnchorFrom;
      if (Math.abs(offsetY - target) <= SCROLL_BOTTOM_EPSILON) {
        clearPendingAnchor(state);
        state.offset = offsetY;
      } else if (target > from && offsetY < target) {
        return {};
      } else if (target < from && offsetY > target) {
        return {};
      } else {
        clearPendingAnchor(state);
        state.offset = offsetY;
      }
    } else {
      clearPendingAnchor(state);
      state.offset = offsetY;
    }
  } else {
    state.offset = offsetY;
  }

  if (state.followMode === 'jumpingToBottom') {
    if (offsetY <= SCROLL_BOTTOM_EPSILON) {
      state.followMode = 'following';
      state.selectionHold = false;
      state.isMomentum = false;
      state.jumpUntil = 0;
      state.settleUntil = 0;
      effect.clearReadThrough = true;
    } else if (opts.now < state.jumpUntil) {
      return effect;
    } else {
      state.jumpUntil = 0;
      state.followMode = 'detached';
      effect.markReadThrough = true;
    }
    effect.awayFromBottom = offsetY > SCROLL_AWAY_FAB_THRESHOLD;
    return effect;
  }

  const userInteracting =
    state.isTouching || state.isDragging || state.isMomentum || opts.now < state.settleUntil;

  if (userInteracting) {
    if (offsetY > SCROLL_BOTTOM_EPSILON) {
      if (state.followMode !== 'detached') {
        state.followMode = 'detached';
        effect.markReadThrough = true;
        effect.cancelPendingAutoScroll = true;
      }
    } else if (!state.isDragging && !state.isTouching && !state.selectionHold && offsetY <= SCROLL_BOTTOM_EPSILON) {
      // Momentum decelerated cleanly to bottom.
      state.isMomentum = false;
      state.settleUntil = 0;
      if (state.followMode !== 'following') {
        state.followMode = 'following';
        effect.clearReadThrough = true;
      }
    }
  } else if (offsetY <= SCROLL_BOTTOM_EPSILON) {
    state.isMomentum = false;
    state.settleUntil = 0;
    // Never let a passive offsetY=0 scroll event re-enable auto-follow during active text selection.
    if (!state.selectionHold && state.followMode !== 'following') {
      state.followMode = 'following';
      effect.clearReadThrough = true;
    }
  } else if (state.followMode === 'following' && (!opts.followReplies || offsetY > 120)) {
    state.followMode = 'detached';
    effect.markReadThrough = true;
    effect.cancelPendingAutoScroll = true;
  }

  effect.awayFromBottom = offsetY > SCROLL_AWAY_FAB_THRESHOLD;
  return effect;
}

export function onListScrollEndDrag(
  state: ChatScrollState,
  rawOffsetY: number,
  velocityY: number,
  opts: { followReplies: boolean; isSearchActive: boolean; now: number },
): ScrollEffect {
  const offsetY = Math.max(0, rawOffsetY);
  const effect = onListScroll(state, offsetY, opts);
  state.isDragging = false;
  state.isTouching = false;
  state.touchStartedAt = 0;
  state.touchGuardUntil = 0;
  if (opts.isSearchActive) return effect;

  const hasVelocity = Math.abs(velocityY) > 0.05;
  if (hasVelocity) {
    // Guard the 1-2 frame gap on Android before onMomentumScrollBegin fires.
    state.settleUntil = opts.now + SCROLL_SETTLE_GUARD_MS;
    if (offsetY > SCROLL_BOTTOM_EPSILON || velocityY > 0.05) {
      if (state.followMode !== 'detached') {
        state.followMode = 'detached';
        effect.markReadThrough = true;
      }
      effect.cancelPendingAutoScroll = true;
    }
  } else if (offsetY <= SCROLL_BOTTOM_EPSILON) {
    state.settleUntil = 0;
    state.isMomentum = false;
    state.selectionHold = false;
    if (state.followMode !== 'following') {
      state.followMode = 'following';
      effect.clearReadThrough = true;
    }
  } else {
    state.settleUntil = 0;
    if (state.followMode !== 'detached') {
      state.followMode = 'detached';
      effect.markReadThrough = true;
      effect.cancelPendingAutoScroll = true;
    }
  }
  effect.awayFromBottom = offsetY > SCROLL_AWAY_FAB_THRESHOLD;
  return effect;
}

export function onListMomentumScrollBegin(state: ChatScrollState): ScrollEffect {
  state.isMomentum = true;
  state.settleUntil = 0;
  clearPendingAnchor(state);
  return { cancelPendingAutoScroll: true };
}

export function onListMomentumScrollEnd(
  state: ChatScrollState,
  rawOffsetY: number,
  opts: { followReplies: boolean; isSearchActive: boolean; now: number },
): ScrollEffect {
  state.isMomentum = false;
  state.isTouching = false;
  state.touchStartedAt = 0;
  state.settleUntil = 0;
  state.jumpUntil = 0;
  return onListScroll(state, rawOffsetY, opts);
}

export function onRequestScrollToBottom(
  state: ChatScrollState,
  opts: { reduceMotion: boolean; now: number },
): ScrollEffect {
  state.isTouching = false;
  state.touchStartedAt = 0;
  state.selectionHold = false;
  state.isDragging = false;
  state.isMomentum = false;
  state.settleUntil = 0;
  state.touchGuardUntil = 0;
  clearPendingAnchor(state);
  const alreadyAtBottom = state.offset <= SCROLL_BOTTOM_EPSILON;
  state.followMode = alreadyAtBottom ? 'following' : 'jumpingToBottom';
  state.jumpUntil = alreadyAtBottom ? 0 : opts.now + (opts.reduceMotion ? 100 : 900);
  return {
    clearReadThrough: true,
    awayFromBottom: false,
  };
}

/**
 * Pure read-only predicate: never mutates state or drops reconciliation effects.
 */
export function shouldAutoScrollOnContentSizeChange(
  state: ChatScrollState,
  opts: { followReplies: boolean; isSearchActive: boolean; now: number },
): boolean {
  if (opts.isSearchActive || !opts.followReplies) return false;
  if (state.followMode !== 'following') return false;
  if (state.isTouching || state.isDragging || state.isMomentum || state.selectionHold) return false;
  if (opts.now < state.settleUntil || opts.now < state.touchGuardUntil) return false;
  if (opts.now < state.jumpUntil) return false;
  return true;
}

/**
 * Reconcile any expired jump first and return its ScrollEffect alongside whether to auto-scroll.
 */
export function evaluateContentSizeChange(
  state: ChatScrollState,
  opts: { followReplies: boolean; isSearchActive: boolean; now: number },
): { effect: ScrollEffect; shouldAutoScroll: boolean } {
  const effect = reconcileExpiredJump(state, opts.now);
  const shouldAutoScroll = shouldAutoScrollOnContentSizeChange(state, opts);
  return { effect, shouldAutoScroll };
}

export function computeViewportResizeAdjustment(
  state: ChatScrollState,
  nextViewportHeight: number,
  opts: { isSearchActive: boolean; now: number },
): ScrollEffect {
  const effect = reconcileExpiredJump(state, opts.now);
  const prevHeight = state.viewportHeight;
  state.viewportHeight = nextViewportHeight;
  if (
    opts.isSearchActive ||
    state.followMode !== 'detached' ||
    state.isTouching ||
    state.isDragging ||
    state.isMomentum ||
    opts.now < state.settleUntil ||
    opts.now < state.touchGuardUntil ||
    opts.now < state.jumpUntil
  ) {
    return effect;
  }
  const prevOffset = state.offset;
  const nextOffset = readingOffset(prevOffset, prevHeight, nextViewportHeight, 0);
  if (Math.abs(nextOffset - prevOffset) < 1) return effect;
  state.offset = nextOffset;
  state.pendingAnchorFrom = prevOffset;
  state.pendingAnchorTarget = nextOffset;
  state.pendingAnchorUntil = opts.now + SCROLL_ANCHOR_GUARD_MS;
  effect.scrollToOffset = nextOffset;
  return effect;
}

export function computeStreamingAnswerAdjustment(
  state: ChatScrollState,
  opts: {
    prevAnswerHeight: number;
    nextAnswerHeight: number;
    followReplies: boolean;
    isSearchActive: boolean;
    now: number;
  },
): ScrollEffect {
  const effect = reconcileExpiredJump(state, opts.now);
  const growth = opts.nextAnswerHeight - opts.prevAnswerHeight;
  if (opts.isSearchActive || growth <= 0 || state.viewportHeight <= 0) return effect;

  // Native maintainVisibleContentPosition already anchors older messages once
  // the scroll offset is past the list header and the streaming message itself.
  const answerEndOffset = CHAT_LIST_PADDING_TOP + state.headerHeight + opts.prevAnswerHeight;
  if (state.offset >= answerEndOffset) return effect;

  if (
    !opts.followReplies &&
    state.followMode === 'following' &&
    opts.prevAnswerHeight >= state.viewportHeight &&
    !state.isTouching &&
    !state.isDragging &&
    !state.isMomentum &&
    opts.now >= state.settleUntil &&
    opts.now >= state.touchGuardUntil &&
    opts.now >= state.jumpUntil
  ) {
    state.followMode = 'detached';
    effect.markReadThrough = true;
  }

  if (
    state.followMode !== 'detached' ||
    state.isTouching ||
    state.isDragging ||
    state.isMomentum ||
    opts.now < state.settleUntil ||
    opts.now < state.touchGuardUntil ||
    opts.now < state.jumpUntil
  ) {
    return effect;
  }

  const prevOffset = state.offset;
  const nextOffset = readingOffset(prevOffset, state.viewportHeight, state.viewportHeight, growth);
  if (Math.abs(nextOffset - prevOffset) < 1) return effect;
  state.offset = nextOffset;
  state.pendingAnchorFrom = prevOffset;
  state.pendingAnchorTarget = nextOffset;
  state.pendingAnchorUntil = opts.now + SCROLL_ANCHOR_GUARD_MS;
  effect.scrollToOffset = nextOffset;
  return effect;
}
