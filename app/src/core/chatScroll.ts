import { readingOffset } from './chatPresentation.ts';

export type ScrollFollowMode = 'following' | 'detached' | 'jumpingToBottom';

/** Content top padding (`styles.listContent.paddingTop`) of the inverted chat FlatList. */
export const CHAT_LIST_PADDING_TOP = 12;
export const SCROLL_BOTTOM_EPSILON = 2;
export const SCROLL_AWAY_FAB_THRESHOLD = 220;
export const SCROLL_TOUCH_GUARD_MS = 250;
export const SCROLL_SETTLE_GUARD_MS = 240;
export const SCROLL_ANCHOR_GUARD_MS = 160;

export interface ChatScrollState {
  followMode: ScrollFollowMode;
  isDragging: boolean;
  isMomentum: boolean;
  offset: number;
  viewportHeight: number;
  headerHeight: number;
  jumpUntil: number;
  touchGuardUntil: number;
  settleUntil: number;
  pendingAnchorOffset: number | null;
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
    isDragging: false,
    isMomentum: false,
    offset: 0,
    viewportHeight: 0,
    headerHeight: 0,
    jumpUntil: 0,
    touchGuardUntil: 0,
    settleUntil: 0,
    pendingAnchorOffset: null,
    pendingAnchorUntil: 0,
  };
}

export function onListTouchStart(state: ChatScrollState, now: number): ScrollEffect {
  state.touchGuardUntil = now + SCROLL_TOUCH_GUARD_MS;
  state.pendingAnchorOffset = null;
  state.pendingAnchorUntil = 0;
  return { cancelPendingAutoScroll: true };
}

export function onListScrollBeginDrag(state: ChatScrollState, now: number): ScrollEffect {
  state.isDragging = true;
  state.isMomentum = false;
  state.jumpUntil = 0;
  state.settleUntil = 0;
  state.touchGuardUntil = Math.max(state.touchGuardUntil, now + SCROLL_TOUCH_GUARD_MS);
  state.pendingAnchorOffset = null;
  state.pendingAnchorUntil = 0;
  const effect: ScrollEffect = { cancelPendingAutoScroll: true };
  if (state.followMode === 'jumpingToBottom') {
    state.followMode = 'detached';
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

  // Ignore stale pre-command native scroll frames right after JS adjusts the reading anchor.
  if (!state.isDragging && !state.isMomentum && state.pendingAnchorOffset !== null) {
    if (opts.now < state.pendingAnchorUntil) {
      if (Math.abs(offsetY - state.pendingAnchorOffset) <= SCROLL_BOTTOM_EPSILON) {
        state.pendingAnchorOffset = null;
        state.pendingAnchorUntil = 0;
        state.offset = offsetY;
      } else if (offsetY < state.pendingAnchorOffset) {
        return {};
      } else {
        state.pendingAnchorOffset = null;
        state.pendingAnchorUntil = 0;
        state.offset = offsetY;
      }
    } else {
      state.pendingAnchorOffset = null;
      state.pendingAnchorUntil = 0;
      state.offset = offsetY;
    }
  } else {
    state.offset = offsetY;
  }

  if (state.followMode === 'jumpingToBottom') {
    if (offsetY <= SCROLL_BOTTOM_EPSILON) {
      state.followMode = 'following';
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
    state.isDragging || state.isMomentum || opts.now < state.settleUntil;

  if (userInteracting) {
    if (offsetY > SCROLL_BOTTOM_EPSILON) {
      if (state.followMode !== 'detached') {
        state.followMode = 'detached';
        effect.markReadThrough = true;
        effect.cancelPendingAutoScroll = true;
      }
    } else if (!state.isDragging && offsetY <= SCROLL_BOTTOM_EPSILON) {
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
    if (state.followMode !== 'following') {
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
  state.pendingAnchorOffset = null;
  state.pendingAnchorUntil = 0;
  return { cancelPendingAutoScroll: true };
}

export function onListMomentumScrollEnd(
  state: ChatScrollState,
  rawOffsetY: number,
  opts: { followReplies: boolean; isSearchActive: boolean; now: number },
): ScrollEffect {
  state.isMomentum = false;
  state.settleUntil = 0;
  state.jumpUntil = 0;
  return onListScroll(state, rawOffsetY, opts);
}

export function onRequestScrollToBottom(
  state: ChatScrollState,
  opts: { reduceMotion: boolean; now: number },
): ScrollEffect {
  state.isDragging = false;
  state.isMomentum = false;
  state.settleUntil = 0;
  state.touchGuardUntil = 0;
  state.pendingAnchorOffset = null;
  state.pendingAnchorUntil = 0;
  state.followMode = state.offset <= SCROLL_BOTTOM_EPSILON ? 'following' : 'jumpingToBottom';
  state.jumpUntil = opts.now + (opts.reduceMotion ? 100 : 900);
  return {
    clearReadThrough: true,
    awayFromBottom: false,
  };
}

export function shouldAutoScrollOnContentSizeChange(
  state: ChatScrollState,
  opts: { followReplies: boolean; isSearchActive: boolean; now: number },
): boolean {
  if (opts.isSearchActive || !opts.followReplies) return false;
  if (state.followMode !== 'following') return false;
  if (state.isDragging || state.isMomentum) return false;
  if (opts.now < state.settleUntil || opts.now < state.touchGuardUntil) return false;
  if (opts.now < state.jumpUntil) return false;
  return true;
}

export function computeViewportResizeAdjustment(
  state: ChatScrollState,
  nextViewportHeight: number,
  opts: { isSearchActive: boolean; now: number },
): ScrollEffect {
  const prevHeight = state.viewportHeight;
  state.viewportHeight = nextViewportHeight;
  if (
    opts.isSearchActive ||
    state.followMode !== 'detached' ||
    state.isDragging ||
    state.isMomentum ||
    opts.now < state.settleUntil ||
    opts.now < state.touchGuardUntil ||
    opts.now < state.jumpUntil
  ) {
    return {};
  }
  const nextOffset = readingOffset(state.offset, prevHeight, nextViewportHeight, 0);
  if (Math.abs(nextOffset - state.offset) < 1) return {};
  state.offset = nextOffset;
  state.pendingAnchorOffset = nextOffset;
  state.pendingAnchorUntil = opts.now + SCROLL_ANCHOR_GUARD_MS;
  return { scrollToOffset: nextOffset };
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
  const growth = opts.nextAnswerHeight - opts.prevAnswerHeight;
  if (opts.isSearchActive || growth <= 0 || state.viewportHeight <= 0) return {};

  // Native maintainVisibleContentPosition already anchors older messages once
  // the scroll offset is past the list header and the streaming message itself.
  const answerEndOffset = CHAT_LIST_PADDING_TOP + state.headerHeight + opts.prevAnswerHeight;
  if (state.offset >= answerEndOffset) return {};

  const effect: ScrollEffect = {};
  if (
    !opts.followReplies &&
    state.followMode === 'following' &&
    opts.prevAnswerHeight >= state.viewportHeight &&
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
    state.isDragging ||
    state.isMomentum ||
    opts.now < state.settleUntil ||
    opts.now < state.touchGuardUntil ||
    opts.now < state.jumpUntil
  ) {
    return effect;
  }

  const nextOffset = readingOffset(state.offset, state.viewportHeight, state.viewportHeight, growth);
  if (Math.abs(nextOffset - state.offset) < 1) return effect;
  state.offset = nextOffset;
  state.pendingAnchorOffset = nextOffset;
  state.pendingAnchorUntil = opts.now + SCROLL_ANCHOR_GUARD_MS;
  effect.scrollToOffset = nextOffset;
  return effect;
}
