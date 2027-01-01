import type { ArchiveAction } from '../runtime/useArchiveUndo.tsx';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  FlatList,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  NativeModules,
  Platform,
  useWindowDimensions,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Easing as ReEasing,
  Extrapolation,
  cancelAnimation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import { ActionSheetModal, TextPromptModal, type SheetAction } from '../components/ActionSheet.tsx';
import { AnchoredMenu, type OverlayHandle } from '../components/AnchoredMenu.tsx';
import { ChatActivityRow, ChatSkeleton } from '../components/ChatActivityRow.tsx';
import { CommandPanel } from '../components/CommandPanel.tsx';
import { ContextLimitSheet } from '../components/ContextLimitSheet.tsx';
import { latestSequence, newTurns } from '../core/chatPresentation.ts';
import {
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
  type ChatScrollState,
  type ScrollEffect,
} from '../core/chatScroll.ts';
import { DrawerPanContext } from '../features/chat/DrawerPanContext.ts';
import { drawerEdgeWidth, drawerTarget } from '../features/chat/drawerGesture.ts';
import { getDrawerWidth, DrawerModal, type DrawerCacheData } from '../components/DrawerModal.tsx';
import { DshIcon } from '../components/DshIcon.tsx';
import { MessageRow } from '../components/MessageRow.tsx';
import { ModelPickerModal } from '../components/ModelPickerModal.tsx';
import type { DshBridgeClient } from '../core/client.ts';
import { NotificationDeduplicator } from '../core/notifications.ts';
import { FONT_SCALE_PX } from '../core/storage.ts';
import {
  applySlashSelection,
  extractSlashTrigger,
  filterSlashCommands,
  getSessionPreset,
  getSessionTitle,
  pathBasename,
  resolveSessionStatus,
} from '../core/sync.ts';
import type {
  AppPreferences,
  ChatDisplayMessage,
  HostProfile,
  ModelSelection,
  NotificationSettings,
  ProviderModels,
  SessionSummary,
} from '../core/types.ts';
import { ChatComposer } from '../features/chat/ChatComposer.tsx';
import { ChatHeader } from '../features/chat/ChatHeader.tsx';
import { FailedMessageBubble } from '../features/chat/FailedMessageBubble.tsx';
import { InteractionPanel } from '../features/chat/InteractionPanel.tsx';
import {
  DraftConflictModal,
  MessageInspectModal,
  SessionInfoSheet,
} from '../features/chat/MessageInspectModal.tsx';
import { SlashSuggestions, type SlashSuggestionItem } from '../features/chat/SlashSuggestions.tsx';
import { useAttachments } from '../features/chat/hooks/useAttachments.ts';
import { useChatDraft } from '../features/chat/hooks/useChatDraft.ts';
import { useInteractions } from '../features/chat/hooks/useInteractions.ts';
import { useMessageDelivery } from '../features/chat/hooks/useMessageDelivery.ts';
import { useSessionModel } from '../features/chat/hooks/useSessionModel.ts';
import { useSessionSync } from '../features/chat/hooks/useSessionSync.ts';
import type {
  ChatErrorChannel,
  ChatErrorState,
  DraftConflictState,
  MessageInspectState,
} from '../features/chat/types.ts';
import { useOverlayController, type OverlayKind } from '../hooks/useOverlayController.ts';
import type { ThemeToggleOrigin } from '../services/themeTransition.ts';
import type { AppTheme } from '../theme.ts';

interface Props {
  onArchive: ArchiveAction;
  theme: AppTheme;
  profile: HostProfile;
  session: SessionSummary;
  initialModel?: ModelSelection;
  client: DshBridgeClient;
  notificationSettings: NotificationSettings;
  notificationDedup?: NotificationDeduplicator;
  preferences: AppPreferences;
  drawerCache: DrawerCacheData;
  profiles?: HostProfile[];
  drawerCaches?: Record<string, DrawerCacheData>;
  cachedProviders: ProviderModels[];
  cachedDefaultModel: ModelSelection | null;
  onRefreshDrawer: () => Promise<void>;
  onRefreshHostDrawer?: (instanceId: string) => Promise<void>;
  onReorderHosts?: (fromIndex: number, toIndex: number) => void;
  onOpenHostSession?: (instanceId: string, session: SessionSummary) => void;
  onQuickNewChatOnHost?: (instanceId: string, cwd?: string, workspaceId?: string) => Promise<void>;
  onQuickNewChat: (cwd?: string, workspaceId?: string) => Promise<void>;
  onMaterializeDraft?: (created: SessionSummary) => void;
  onToggleTheme: (origin?: ThemeToggleOrigin) => void;
  onBack: () => void;
  onOpenTerminal: () => void;
  onOpenFiles: () => void;
  onOpenGit: () => void;
  onOpenSettings: () => void;
  onOpenSession?: (session: SessionSummary) => void;
}

export function ChatScreen({
  onArchive,
  theme,
  profile,
  session: initialSession,
  initialModel,
  client,
  notificationSettings,
  notificationDedup,
  preferences,
  drawerCache,
  profiles,
  drawerCaches,
  cachedProviders,
  cachedDefaultModel,
  onRefreshDrawer,
  onRefreshHostDrawer,
  onReorderHosts,
  onOpenHostSession,
  onQuickNewChatOnHost,
  onQuickNewChat,
  onMaterializeDraft,
  onToggleTheme,
  onBack,
  onOpenTerminal,
  onOpenFiles,
  onOpenGit,
  onOpenSettings,
  onOpenSession,
}: Props) {
  const insets = useSafeAreaInsets();
  const [session, setSession] = useState<SessionSummary>(initialSession);

  // Explicit draft materialization correlation (P0-01): never guess via `prev.isDraft && !nextIsDraft`.
  const materializedFromDraftRef = useRef<Map<string, string>>(new Map());
  const [sessionScopeKey, setSessionScopeKey] = useState<string>(
    () => `${profile.instanceId}:${initialSession.sessionId}`,
  );
  const currentScopeKeyRef = useRef(sessionScopeKey);
  currentScopeKeyRef.current = sessionScopeKey;

  useEffect(() => {
    const incomingKey = `${profile.instanceId}:${initialSession.sessionId}`;
    const mappedScope = materializedFromDraftRef.current.get(incomingKey);
    setSession(initialSession);
    if (mappedScope) {
      // Same logical session continuing from its materialized draft.
      if (currentScopeKeyRef.current !== mappedScope) {
        setSessionScopeKey(mappedScope);
      }
      return;
    }
    if (currentScopeKeyRef.current !== incomingKey) {
      setSessionScopeKey(incomingKey);
    }
  }, [initialSession, profile.instanceId]);

  const draftKey = `${profile.instanceId}:${session.sessionId}`;

  // Separated error channels (P1-06): network sync recovery never clears send/action errors.
  const [errors, setErrors] = useState<ChatErrorState>({ network: '', send: '', action: '' });
  const setChannelError = useCallback((channel: ChatErrorChannel, message: string) => {
    setErrors(prev => (prev[channel] === message ? prev : { ...prev, [channel]: message }));
  }, []);
  const clearChannelError = useCallback((channel: ChatErrorChannel) => {
    setErrors(prev => (prev[channel] === '' ? prev : { ...prev, [channel]: '' }));
  }, []);
  const onNetworkError = useCallback((msg: string) => setChannelError('network', msg), [setChannelError]);
  const onClearNetworkError = useCallback(() => clearChannelError('network'), [clearChannelError]);
  const onSendError = useCallback((msg: string) => setChannelError('send', msg), [setChannelError]);
  const onClearSendError = useCallback(() => clearChannelError('send'), [clearChannelError]);
  const onActionError = useCallback((msg: string) => setChannelError('action', msg), [setChannelError]);

  const [toast, setToast] = useState('');
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = useCallback((msg: string) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast(msg);
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      setToast('');
    }, 2200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Local UI state scoped to current session.
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const reduceMotion = useReducedMotion();
  const [readThrough, setReadThrough] = useState<number | null>(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [expandedThinking, setExpandedThinking] = useState<Record<string, boolean>>({});
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Modal / sheet payloads.
  const [showRename, setShowRename] = useState(false);
  const [showSessionInfo, setShowSessionInfo] = useState(false);
  const [messageActionItem, setMessageActionItem] = useState<ChatDisplayMessage | null>(null);
  const [inspectState, setInspectState] = useState<MessageInspectState | null>(null);
  const [draftConflict, setDraftConflict] = useState<DraftConflictState | null>(null);

  // Imperative overlay refs.
  const modelRef = useRef<OverlayHandle>(null);
  const menuRef = useRef<OverlayHandle>(null);
  const cmdRef = useRef<OverlayHandle>(null);
  const contextLimitRef = useRef<OverlayHandle>(null);

  // Drawer animation & versioned close state.
  const [sessionMenuOpen, setSessionMenuOpen] = useState(false);
  const [showDrawer, setShowDrawer] = useState(false);
  const drawerProgress = useSharedValue(0);
  const startProgressSV = useSharedValue(0);
  const gestureActiveSV = useSharedValue(0);
  const { width, height } = useWindowDimensions();
  const drawerWidth = getDrawerWidth(width);
  const activationWidth = Platform.OS === 'android' ? drawerEdgeWidth(width) : 32;
  const drawerGestureTokenSV = useSharedValue(0);
  const hostDragActiveSV = useSharedValue(0);
  const contentOpacity = useSharedValue(1);

  const closeImperativeOverlays = useCallback((except?: OverlayKind) => {
    if (except !== 'menu') menuRef.current?.close();
    if (except !== 'command') cmdRef.current?.close();
    if (except !== 'model') modelRef.current?.close();
    if (except !== 'context') contextLimitRef.current?.close();
  }, []);

  const showSearchRef = useRef(showSearch);
  showSearchRef.current = showSearch;
  const showDrawerRef = useRef(showDrawer);
  showDrawerRef.current = showDrawer;

  const animateDrawerRef = useRef<(target: 0 | 1, velocity?: number) => void>(() => {});

  const overlay = useOverlayController({
    onCloseImperative: closeImperativeOverlays,
    onBackCloseOverlay: kind => {
      if (kind === 'draftConflict') {
        setDraftConflict(null);
        overlay.finishCloseOverlay('draftConflict');
        return true;
      }
      if (kind === 'messageInspect') {
        setInspectState(null);
        overlay.finishCloseOverlay('messageInspect');
        return true;
      }
      if (kind === 'sessionInfo') {
        setShowSessionInfo(false);
        overlay.finishCloseOverlay('sessionInfo');
        return true;
      }
      if (kind === 'rename') {
        setShowRename(false);
        overlay.finishCloseOverlay('rename');
        return true;
      }
      if (kind === 'messageActions') {
        setMessageActionItem(null);
        overlay.finishCloseOverlay('messageActions');
        return true;
      }
      if (kind === 'menu') {
        menuRef.current?.close();
        return true;
      }
      if (kind === 'command') {
        cmdRef.current?.close();
        return true;
      }
      if (kind === 'model') {
        modelRef.current?.close();
        return true;
      }
      if (kind === 'context') {
        contextLimitRef.current?.close();
        return true;
      }
      if (showSearchRef.current) {
        setSearchQuery('');
        setShowSearch(false);
        return true;
      }
      if (showDrawerRef.current) {
        animateDrawerRef.current(0);
        return true;
      }
      // Never hijack right-edge Android back gesture to open the drawer.
      return false;
    },
  });

  const handleDrawerClosed = useCallback(() => {
    Keyboard.dismiss();
    setShowDrawer(false);
    overlay.finishCloseOverlay('drawer');
  }, [overlay]);

  const animateDrawer = useCallback(
    (target: 0 | 1, velocity?: number) => {
      const token = drawerGestureTokenSV.value + 1;
      drawerGestureTokenSV.value = token;
      if (target === 1) {
        Keyboard.dismiss();
        closeImperativeOverlays();
        overlay.openOverlay('drawer');
        setShowDrawer(true);
        void onRefreshDrawer();
      } else {
        overlay.beginCloseOverlay('drawer');
      }
      drawerProgress.value = withSpring(
        target,
        {
          velocity: velocity !== undefined ? velocity : 0,
          damping: 26,
          stiffness: 320,
          mass: 0.82,
          overshootClamping: true,
          restDisplacementThreshold: 0.002,
          restSpeedThreshold: 0.01,
        },
        finished => {
          if (finished && target === 0 && drawerGestureTokenSV.value === token) {
            runOnJS(handleDrawerClosed)();
          }
        },
      );
    },
    [closeImperativeOverlays, drawerGestureTokenSV, drawerProgress, handleDrawerClosed, onRefreshDrawer, overlay],
  );
  animateDrawerRef.current = animateDrawer;

  const openDrawer = useCallback(() => animateDrawer(1), [animateDrawer]);
  const closeDrawer = useCallback(() => animateDrawer(0), [animateDrawer]);

  const onDrawerDragStart = useCallback(() => {
    Keyboard.dismiss();
    closeImperativeOverlays();
    overlay.openOverlay('drawer');
    setShowDrawer(true);
    void onRefreshDrawer();
  }, [closeImperativeOverlays, onRefreshDrawer, overlay]);

  const onDrawerDragClosing = useCallback(() => {
    overlay.beginCloseOverlay('drawer');
  }, [overlay]);

  const canSwipeOpen = !showDrawer && !overlay.isBlockingOverlayOpen;
  useEffect(() => {
    if (Platform.OS !== 'android' || !canSwipeOpen) return;
    const windowModule = NativeModules.TetherWindow;
    windowModule?.setDrawerEdge(true);
    return () => windowModule?.setDrawerEdge(false);
  }, [canSwipeOpen, width, height]);

  // Native hit testing restricts only the initial down. Once open, the same
  // recognizer owns left swipes across both the list and the backdrop.
  const drawerPan = useMemo(
    () =>
      Gesture.Pan()
        .enabled(!sessionMenuOpen && !overlay.isBlockingOverlayOpen)
        .maxPointers(1)
        .hitSlop(showDrawer ? 0 : { left: 0, width: activationWidth })
        .activeOffsetX(showDrawer ? -10 : 10)
        .failOffsetY([-12, 12])
        .onStart(() => {
          if (hostDragActiveSV.value === 1) return;
          gestureActiveSV.value = 1;
          drawerGestureTokenSV.value += 1;
          cancelAnimation(drawerProgress);
          const current = drawerProgress.value;
          startProgressSV.value = current;
          if (current < 0.02) {
            runOnJS(onDrawerDragStart)();
          }
        })
        .onUpdate(e => {
          if (gestureActiveSV.value !== 1) return;
          const next = startProgressSV.value + e.translationX / drawerWidth;
          drawerProgress.value = Math.max(0, Math.min(1, next));
        })
        .onEnd(e => {
          if (gestureActiveSV.value !== 1) return;
          gestureActiveSV.value = 0;
          const vx = e.velocityX;
          const target = drawerTarget(startProgressSV.value, drawerProgress.value, vx);
          const token = drawerGestureTokenSV.value + 1;
          drawerGestureTokenSV.value = token;
          if (target === 0) {
            runOnJS(onDrawerDragClosing)();
          }
          drawerProgress.value = withSpring(
            target,
            {
              velocity: vx / drawerWidth,
              damping: 26,
              stiffness: 320,
              mass: 0.82,
              overshootClamping: true,
              restDisplacementThreshold: 0.002,
              restSpeedThreshold: 0.01,
            },
            finished => {
              if (finished && target === 0 && drawerGestureTokenSV.value === token) {
                runOnJS(handleDrawerClosed)();
              }
            },
          );
        })
        .onFinalize(() => {
          if (gestureActiveSV.value !== 1) return;
          gestureActiveSV.value = 0;
          const target: 0 | 1 = drawerProgress.value > 0.4 ? 1 : 0;
          const token = drawerGestureTokenSV.value + 1;
          drawerGestureTokenSV.value = token;
          if (target === 0) {
            runOnJS(onDrawerDragClosing)();
          }
          drawerProgress.value = withSpring(
            target,
            { damping: 26, stiffness: 320, mass: 0.82, overshootClamping: true },
            finished => {
              if (finished && target === 0 && drawerGestureTokenSV.value === token) {
                runOnJS(handleDrawerClosed)();
              }
            },
          );
        }),
    [
      drawerGestureTokenSV,
      drawerProgress,
      gestureActiveSV,
      handleDrawerClosed,
      hostDragActiveSV,
      onDrawerDragClosing,
      onDrawerDragStart,
      overlay.isBlockingOverlayOpen,
      sessionMenuOpen,
      showDrawer,
      activationWidth,
      drawerWidth,
      startProgressSV,
    ],
  );

  // Reset UI states cleanly whenever logical session scope changes.
  useEffect(() => {
    setErrors({ network: '', send: '', action: '' });
    setExpandedThinking({});
    setExpandedTools({});
    setShowSearch(false);
    setSearchQuery('');
    setShowRename(false);
    setShowSessionInfo(false);
    setPresetsOpen(false);
    setMessageActionItem(null);
    setInspectState(null);
    setDraftConflict(null);
    setShowScrollBottom(false);
    scrollStateRef.current = createChatScrollState();
    answerLayout.current = null;
    setReadThrough(null);
    awayFromBottomRef.current = false;
    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
    if (jumpTimerRef.current !== null) {
      clearTimeout(jumpTimerRef.current);
      jumpTimerRef.current = null;
    }
    overlay.resetAll();
    if (session.isDraft && !reduceMotion) {
      contentOpacity.value = 0;
      contentOpacity.value = withTiming(1, { duration: 200, easing: ReEasing.out(ReEasing.cubic) });
    } else {
      contentOpacity.value = 1;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionScopeKey]);

  // Keyboard visibility tracking.
  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, () => setKeyboardVisible(true));
    const hideSub = Keyboard.addListener(hideEvent, () => setKeyboardVisible(false));
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  // Draft hook (P0-03: edit version guard + 400ms debounce + serialized writes + background flush).
  const draft = useChatDraft(draftKey, sessionScopeKey);
  const inputRef = useRef<TextInput>(null);

  const handleComposerChange = useCallback(
    (val: string) => {
      draft.setInputUser(val);
      if (extractSlashTrigger(val, val.length)) {
        cmdRef.current?.close();
      }
    },
    [draft],
  );

  const handleAppendFileRef = useCallback(
    (relativePath: string) => {
      draft.updateInputUser(prev => {
        const sep = prev && !prev.endsWith(' ') ? ' ' : '';
        const text = `${prev}${sep}@${relativePath} `;
        return { text, cursor: text.length };
      });
    },
    [draft],
  );

  // Attachments hook (cap 4 without silent replacement + 15MB file upload pre-check + session abort).
  const attach = useAttachments({
    client,
    sessionKey: sessionScopeKey,
    sessionCwd: session.cwd,
    onAppendFileRef: handleAppendFileRef,
    onError: onSendError,
    onToast: showToast,
  });

  // Model & context limit hook (P1-05 versioned context limit + P1-18 effective model effort).
  const modelState = useSessionModel({
    client,
    instanceId: profile.instanceId,
    session,
    sessionScopeKey,
    initialModel,
    cachedProviders,
    cachedDefaultModel,
    onError: onActionError,
    onToast: showToast,
  });

  // Deduplicator for notifications.
  const localDedupRef = useRef(new NotificationDeduplicator(5_000));
  const dedup = notificationDedup ?? localDedupRef.current;

  // Interactions hook (P0-04 submit lock + poll merge protection).
  const interactionState = useInteractions({
    client,
    instanceId: profile.instanceId,
    session,
    sessionScopeKey,
    dedup,
    notificationSettings,
    onError: onActionError,
    onToast: showToast,
  });

  // Scroll refs & unified follow-state controller.
  const listRef = useRef<FlatList<ChatDisplayMessage>>(null);
  const awayFromBottomRef = useRef(false);
  const scrollRafRef = useRef<number | null>(null);
  const jumpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollStateRef = useRef<ChatScrollState>(createChatScrollState());
  const lastSequenceRef = useRef(-1);
  const answerLayout = useRef<{ key: string; height: number; streaming: boolean } | null>(null);
  const isSearchActiveRef = useRef(false);
  const followRepliesRef = useRef(preferences.followReplies);
  followRepliesRef.current = preferences.followReplies;

  const cancelPendingAutoScroll = useCallback(() => {
    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
    if (jumpTimerRef.current !== null) {
      clearTimeout(jumpTimerRef.current);
      jumpTimerRef.current = null;
    }
  }, []);

  const applyScrollEffect = useCallback(
    (effect: ScrollEffect) => {
      if (effect.cancelPendingAutoScroll) cancelPendingAutoScroll();
      if (effect.clearReadThrough) setReadThrough(null);
      if (effect.markReadThrough) setReadThrough(prev => prev ?? lastSequenceRef.current);
      if (effect.awayFromBottom !== undefined && effect.awayFromBottom !== awayFromBottomRef.current) {
        awayFromBottomRef.current = effect.awayFromBottom;
        setShowScrollBottom(effect.awayFromBottom);
      }
      if (effect.scrollToOffset !== undefined) {
        listRef.current?.scrollToOffset({ offset: effect.scrollToOffset, animated: false });
      }
    },
    [cancelPendingAutoScroll],
  );

  const scrollToBottomCoalesced = useCallback(
    (animated: boolean, force = false) => {
      if (scrollRafRef.current !== null) return;
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null;
        const state = scrollStateRef.current;
        if (!force) {
          const { effect, shouldAutoScroll } = evaluateContentSizeChange(state, {
            followReplies: followRepliesRef.current,
            isSearchActive: isSearchActiveRef.current,
            now: Date.now(),
          });
          applyScrollEffect(effect);
          if (!shouldAutoScroll) return;
        } else if (state.isTouching || state.isDragging || state.isMomentum || state.followMode === 'detached') {
          return;
        }
        listRef.current?.scrollToOffset({ offset: 0, animated: animated && !reduceMotion });
      });
    },
    [applyScrollEffect, reduceMotion],
  );

  useEffect(() => {
    return () => {
      cancelPendingAutoScroll();
    };
  }, [cancelPendingAutoScroll]);

  const handleScrollToBottom = useCallback(() => {
    cancelPendingAutoScroll();
    const now = Date.now();
    const effect = onRequestScrollToBottom(scrollStateRef.current, {
      reduceMotion: Boolean(reduceMotion),
      now,
    });
    applyScrollEffect(effect);
    scrollToBottomCoalesced(true, true);
    const remainingMs = scrollStateRef.current.jumpUntil - now;
    if (remainingMs > 0) {
      jumpTimerRef.current = setTimeout(() => {
        jumpTimerRef.current = null;
        applyScrollEffect(reconcileExpiredJump(scrollStateRef.current, Date.now()));
      }, remainingMs + 40);
    }
  }, [applyScrollEffect, cancelPendingAutoScroll, reduceMotion, scrollToBottomCoalesced]);

  // Bridge callbacks between delivery & sync hooks via refs to keep hooks decoupled and cycle-free.
  const flushUiRef = useRef<() => void>(() => {});
  const markTurnStartedRef = useRef<(label?: string) => void>(() => {});
  const reconcileSendRef = useRef<(kind: 'command' | 'prompt') => void>(() => {});
  const markSendFailedRef = useRef<() => void>(() => {});
  const selectedPresetRef = useRef<string | undefined>(session.agentPreset);

  const handleSessionMaterialized = useCallback(
    (fromDraftId: string, created: SessionSummary) => {
      const createdKey = `${profile.instanceId}:${created.sessionId}`;
      materializedFromDraftRef.current.set(createdKey, currentScopeKeyRef.current);
      // Clear old draft key entry once materialized.
      materializedFromDraftRef.current.set(`${profile.instanceId}:${fromDraftId}`, currentScopeKeyRef.current);
      setSession(created);
      onMaterializeDraft?.(created);
    },
    [onMaterializeDraft, profile.instanceId],
  );

  const delivery = useMessageDelivery({
    client,
    session,
    sessionScopeKey,
    selectedPresetIdRef: selectedPresetRef,
    activeModel: modelState.activeModel,
    defaultModel: modelState.defaultModel,
    contextLimit: modelState.contextLimit,
    preferences,
    onSessionMaterialized: handleSessionMaterialized,
    onFlushUi: useCallback(() => flushUiRef.current(), []),
    onTurnStarted: useCallback((label?: string) => markTurnStartedRef.current(label), []),
    onSendResolved: useCallback((kind: 'command' | 'prompt') => reconcileSendRef.current(kind), []),
    onSendFailed: useCallback(() => markSendFailedRef.current(), []),
    onSendError,
    onClearSendError,
    onToast: showToast,
    onScrollToBottom: handleScrollToBottom,
  });

  const sync = useSessionSync({
    client,
    instanceId: profile.instanceId,
    session,
    sessionScopeKey,
    dedup,
    notificationSettings,
    outgoingRef: delivery.outgoingRef,
    localCommandsRef: delivery.localCommandsRef,
    sendingRef: delivery.sendingRef,
    awayFromBottomRef,
    onMarkOutgoingSent: delivery.markOutgoingSent,
    onRefreshDrawer,
    onNetworkError,
    onClearNetworkError,
    onActionError,
    onToast: showToast,
  });

  flushUiRef.current = sync.flushUi;
  markTurnStartedRef.current = sync.markTurnStartedOptimistic;
  reconcileSendRef.current = sync.reconcileAfterSendResolved;
  markSendFailedRef.current = sync.markTurnSendFailed;
  selectedPresetRef.current = sync.selectedPresetId;

  // Map failed outgoing messages by id for O(1) lookup in renderMessageItem.
  const failedById = useMemo(() => {
    const map = new Map<string, (typeof delivery.outgoingList)[number]>();
    for (const item of delivery.outgoingList) {
      if (item.deliveryState === 'failed') map.set(item.id, item);
    }
    return map;
  }, [delivery.outgoingList]);

  // Send handler: validate exact serialized payload budget first so over-limit sends keep draft/attachments intact.
  const handleSend = useCallback(() => {
    if (modelState.modelPending) return;
    const text = draft.input;
    const images = attach.attachments;
    if ((!text.trim() && images.length === 0) || delivery.sending) return;
    const sizeCheck = client.validateSendMessagePayload(
      {
        sessionId: session.sessionId,
        text: text.trim(),
        images: images.map(img => ({
          mediaType: img.mediaType,
          data: img.data,
          ...(img.name ? { name: img.name } : {}),
        })),
        mode: preferences.defaultSendMode,
        requestId: '00000000-0000-4000-8000-000000000000',
        clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        ...(modelState.activeModel ? { modelSelection: modelState.activeModel } : {}),
      },
      attach.originalImage,
    );
    if (!sizeCheck.ok) {
      onSendError(sizeCheck.message);
      return;
    }
    draft.clearInputImmediate();
    attach.clearAttachments();
    const records = sync.syncRef.current.records;
    const afterSeq = records[records.length - 1]?.event?.seq ?? -1;
    void delivery.executeSend({ text, images, afterSeq });
  }, [
    attach,
    client,
    delivery,
    draft,
    modelState.activeModel,
    modelState.modelPending,
    onSendError,
    preferences.defaultSendMode,
    session.sessionId,
    sync.syncRef,
  ]);

  // Restore failed message to composer only on explicit user action; protect non-empty drafts!
  const handleEditFailedMessage = useCallback(
    (failedId: string) => {
      const target = delivery.getFailedMessage(failedId);
      if (!target) return;
      const hasCurrentDraft = draft.input.trim().length > 0 || attach.attachments.length > 0;
      if (hasCurrentDraft) {
        setDraftConflict({
          failedId: target.id,
          text: target.text,
          attachments: target.attachments,
        });
        overlay.openOverlay('draftConflict');
        return;
      }
      delivery.dismissFailedMessage(target.id);
      draft.setInputUser(target.text);
      if (target.attachments.length > 0) {
        attach.replaceAttachments(target.attachments);
      }
      requestAnimationFrame(() => inputRef.current?.focus());
    },
    [attach, delivery, draft, overlay],
  );

  const handleDraftConflictReplace = useCallback(() => {
    if (!draftConflict) return;
    const conflict = draftConflict;
    setDraftConflict(null);
    overlay.finishCloseOverlay('draftConflict');
    delivery.dismissFailedMessage(conflict.failedId);
    draft.setInputUser(conflict.text);
    attach.replaceAttachments(conflict.attachments);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [attach, delivery, draft, draftConflict, overlay]);

  const handleDraftConflictAppend = useCallback(() => {
    if (!draftConflict) return;
    const conflict = draftConflict;
    setDraftConflict(null);
    overlay.finishCloseOverlay('draftConflict');
    if (conflict.attachments.length > 0 && !attach.tryMergeAttachmentsAtomic(conflict.attachments)) {
      // Keep the failed message intact so the user never loses photos on budget overflow.
      return;
    }
    delivery.dismissFailedMessage(conflict.failedId);
    draft.updateInputUser(prev => {
      const combined = prev.trim() ? `${prev.trimEnd()}\n${conflict.text}` : conflict.text;
      return { text: combined, cursor: combined.length };
    });
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [attach, delivery, draft, draftConflict, overlay]);

  const handleCloseDraftConflict = useCallback(() => {
    setDraftConflict(null);
    overlay.finishCloseOverlay('draftConflict');
  }, [overlay]);

  // Overlay triggers.
  const openModelPicker = useCallback(() => {
    closeImperativeOverlays('model');
    Keyboard.dismiss();
    modelRef.current?.open();
  }, [closeImperativeOverlays]);

  const openContextLimitPicker = useCallback(() => {
    closeImperativeOverlays('context');
    Keyboard.dismiss();
    contextLimitRef.current?.open();
  }, [closeImperativeOverlays]);

  const toggleMenu = useCallback(() => {
    closeImperativeOverlays('menu');
    menuRef.current?.toggle();
  }, [closeImperativeOverlays]);

  const toggleCommandPanel = useCallback(() => {
    closeImperativeOverlays('command');
    if (!cmdRef.current?.isOpen()) {
      Keyboard.dismiss();
    }
    cmdRef.current?.toggle();
  }, [closeImperativeOverlays]);

  const onModelVisibilityChange = useCallback(
    (open: boolean) => overlay.syncImperativeOverlay('model', open),
    [overlay],
  );
  const onMenuVisibilityChange = useCallback(
    (open: boolean) => overlay.syncImperativeOverlay('menu', open),
    [overlay],
  );
  const onCmdVisibilityChange = useCallback(
    (open: boolean) => overlay.syncImperativeOverlay('command', open),
    [overlay],
  );
  const onContextLimitVisibilityChange = useCallback(
    (open: boolean) => overlay.syncImperativeOverlay('context', open),
    [overlay],
  );

  // Session actions.
  const handleRename = useCallback(
    async (title: string) => {
      setShowRename(false);
      overlay.finishCloseOverlay('rename');
      const trimmed = title.trim();
      if (!trimmed) return;
      try {
        await client.renameSession({ sessionId: session.sessionId, title: trimmed });
        setSession(prev => ({ ...prev, title: trimmed }));
        showToast('已重命名');
      } catch (err) {
        onActionError(err instanceof Error ? err.message : '重命名失败');
      }
    },
    [client, onActionError, overlay, session.sessionId, showToast],
  );

  const handleFork = useCallback(async () => {
    if (session.isDraft) {
      showToast('草稿尚未创建，发送消息后可创建分支');
      return;
    }
    try {
      const forked = await client.forkSession({ sessionId: session.sessionId });
      showToast('已创建分支');
      if (onOpenSession) {
        onOpenSession({ sessionId: forked.sessionId, cwd: session.cwd, running: false });
      }
    } catch (err) {
      onActionError(err instanceof Error ? err.message : '创建分支失败');
    }
  }, [client, onActionError, onOpenSession, session.cwd, session.isDraft, session.sessionId, showToast]);

  const handleArchive = useCallback(() => {
    onArchive({ ...session, running: session.running || sync.turnActivity.active || sync.messages.some(m => m.streaming),
      hasPendingInput: session.hasPendingInput || interactionState.interactions.length > 0 }, drawerCache.pinnedIds.includes(session.sessionId),
      archived => { if (archived) onBack(); });
  }, [drawerCache.pinnedIds, interactionState.interactions.length, onArchive, onBack, session, sync.messages, sync.turnActivity.active]);

  const handleCopyText = useCallback(
    (text: string, label: string) => {
      void Clipboard.setStringAsync(text).then(
        ok => showToast(ok ? label : '复制失败，请重试'),
        () => showToast('复制失败，请重试'),
      );
    },
    [showToast],
  );

  const handleToggleThinking = useCallback((id: string) => {
    setExpandedThinking(prev => ({ ...prev, [id]: !prev[id] }));
  }, []);

  const handleToggleTool = useCallback((id: string) => {
    setExpandedTools(prev => ({ ...prev, [id]: !prev[id] }));
  }, []);

  const handleLongPressMessage = useCallback(
    (item: ChatDisplayMessage) => {
      if (!item.text?.trim()) return;
      setMessageActionItem(item);
      overlay.openOverlay('messageActions');
    },
    [overlay],
  );

  const handleSelectSlash = useCallback(
    (name: string) => {
      draft.updateInputUser(prev => {
        const next = applySlashSelection(prev, name, draft.cursorPosRef.current);
        return { text: next.text, cursor: next.cursor };
      });
      cmdRef.current?.close();
      requestAnimationFrame(() => inputRef.current?.focus());
    },
    [draft],
  );

  // Slash suggestions.
  const allSlashEntries = useMemo<SlashSuggestionItem[]>(() => {
    const cmdEntries: SlashSuggestionItem[] = sync.commands.map(c => ({
      ...c,
      kind: 'command',
    }));
    const seen = new Set(cmdEntries.map(c => c.name.toLowerCase()));
    for (const s of sync.skills) {
      if (seen.has(s.name.toLowerCase())) continue;
      seen.add(s.name.toLowerCase());
      cmdEntries.push({
        definitionId: `skill:${s.name}`,
        name: s.name,
        description: s.description || s.whenToUse,
        kind: 'skill',
      });
    }
    return cmdEntries;
  }, [sync.commands, sync.skills]);

  const slashSuggestions = useMemo(
    () =>
      filterSlashCommands(allSlashEntries, draft.input, draft.cursorPos) as SlashSuggestionItem[],
    [allSlashEntries, draft.cursorPos, draft.input],
  );

  const menuActions: SheetAction[] = useMemo(
    () => [
      { label: '搜索消息', icon: 'MagnifyingGlassSearch', onPress: () => setShowSearch(prev => !prev) },
      ...(session.cwd
        ? [
            { label: '工作区文件', icon: 'FolderOpen' as const, onPress: onOpenFiles },
            { label: 'Git 变更与分支', icon: 'Branch' as const, onPress: onOpenGit },
          ]
        : []),
      { label: '打开远程终端', icon: 'Terminal', onPress: onOpenTerminal },
      ...(!session.isDraft
        ? [
            {
              label: '重命名会话',
              icon: 'Edit' as const,
              onPress: () => {
                setShowRename(true);
                overlay.openOverlay('rename');
              },
            },
            { label: '创建分支 (Fork)', icon: 'Branch' as const, onPress: () => void handleFork() },
            {
              label: '复制会话 ID',
              icon: 'Copy' as const,
              onPress: () => handleCopyText(session.sessionId, '已复制会话 ID'),
            },
            {
              label: '归档会话',
              icon: 'Archive' as const,
              destructive: true,
              onPress: () => void handleArchive(),
            },
          ]
        : []),
    ],
    [
      handleArchive,
      handleCopyText,
      handleFork,
      onOpenFiles,
      onOpenGit,
      onOpenTerminal,
      overlay,
      session.cwd,
      session.isDraft,
      session.sessionId,
    ],
  );

  // Long-press message action sheet items.
  const messageSheetActions: SheetAction[] = useMemo(() => {
    if (!messageActionItem) return [];
    const target = messageActionItem;
    const actions: SheetAction[] = [
      {
        label: '复制全文',
        icon: 'Copy',
        onPress: () => handleCopyText(target.text, '已复制全文'),
      },
      {
        label: '选择文本',
        icon: 'Edit',
        onPress: () => {
          setInspectState({ mode: 'select', item: target });
          overlay.openOverlay('messageInspect');
        },
      },
      {
        label: '查看 Markdown 源码',
        icon: 'Terminal',
        onPress: () => {
          setInspectState({ mode: 'markdown', item: target });
          overlay.openOverlay('messageInspect');
        },
      },
    ];
    return actions;
  }, [handleCopyText, messageActionItem, overlay]);

  // Filtered & display-ordered messages.
  const trimmedSearch = searchQuery.trim().toLowerCase();
  const isSearchActive = showSearch && trimmedSearch.length > 0;
  isSearchActiveRef.current = isSearchActive;

  const displayedMessages = useMemo(() => {
    if (!isSearchActive) return sync.messages;
    return sync.messages.filter(m =>
      `${m.text} ${m.thinking || ''} ${m.toolName || ''}`.toLowerCase().includes(trimmedSearch),
    );
  }, [isSearchActive, sync.messages, trimmedSearch]);

  const reversedMessages = useMemo(() => {
    const out = new Array<ChatDisplayMessage>(displayedMessages.length);
    for (let i = 0; i < displayedMessages.length; i++) {
      out[i] = displayedMessages[displayedMessages.length - 1 - i];
    }
    return out;
  }, [displayedMessages]);

  const fontSize = FONT_SCALE_PX[preferences.fontScale] ?? 16;

  const handleForkSync = useCallback(() => {
    void handleFork();
  }, [handleFork]);

  const handleRetryFailed = useCallback(
    (failedId: string) => {
      if (modelState.modelPending) {
        showToast('模型切换中，请稍后重试');
        return;
      }
      void delivery.retryFailedMessage(failedId);
    },
    [delivery, modelState.modelPending, showToast],
  );

  const handleViewportLayout = useCallback(
    (height: number) => {
      const effect = computeViewportResizeAdjustment(scrollStateRef.current, height, {
        isSearchActive,
        now: Date.now(),
      });
      applyScrollEffect(effect);
    },
    [applyScrollEffect, isSearchActive],
  );

  const handleAnswerLayout = useCallback(
    (item: ChatDisplayMessage, height: number) => {
      const key = sync.keyAliasMapRef.current.get(item.id) ?? item.id;
      const prev = answerLayout.current;
      answerLayout.current = { key, height, streaming: Boolean(item.streaming) };
      if (isSearchActive || !prev?.streaming || prev.key !== key || height <= prev.height) return;
      const effect = computeStreamingAnswerAdjustment(scrollStateRef.current, {
        prevAnswerHeight: prev.height,
        nextAnswerHeight: height,
        followReplies: preferences.followReplies,
        isSearchActive,
        now: Date.now(),
      });
      applyScrollEffect(effect);
    },
    [applyScrollEffect, isSearchActive, preferences.followReplies, sync.keyAliasMapRef],
  );

  const renderMessageItem = useCallback(
    ({ item, index }: { item: ChatDisplayMessage; index: number }) => {
      if (item.role === 'user' && item.failed) {
        const failedEntry = failedById.get(item.id);
        if (failedEntry) {
          return (
            <FailedMessageBubble
              theme={theme}
              fontSize={fontSize}
              item={failedEntry}
              retrying={delivery.sending}
              onRetry={handleRetryFailed}
              onEdit={handleEditFailedMessage}
              onDismiss={delivery.dismissFailedMessage}
            />
          );
        }
      }
      return (
        <MessageRow
          onAnswerLayout={index === 0 ? handleAnswerLayout : undefined}
          item={item}
          theme={theme}
          fontSize={fontSize}
          thinkingOpen={Boolean(expandedThinking[item.id])}
          toolExpanded={Boolean(expandedTools[item.id])}
          onCopy={handleCopyText}
          onFork={handleForkSync}
          onToggleThinking={handleToggleThinking}
          onToggleTool={handleToggleTool}
          onLongPressMessage={handleLongPressMessage}
        />
      );
    },
    [
      delivery.dismissFailedMessage,
      delivery.sending,
      expandedThinking,
      expandedTools,
      failedById,
      fontSize,
      handleCopyText,
      handleEditFailedMessage,
      handleForkSync,
      handleLongPressMessage,
      handleAnswerLayout,
      handleRetryFailed,
      handleToggleThinking,
      handleToggleTool,
      theme,
    ],
  );

  lastSequenceRef.current = latestSequence(sync.messages);
  const unseen = readThrough == null ? 0 : newTurns(sync.messages, readThrough);
  const announced = useRef(0);
  useEffect(() => {
    if (unseen > announced.current && !isSearchActive) {
      AccessibilityInfo.announceForAccessibility(`${unseen} 条新消息`);
    }
    announced.current = unseen;
  }, [unseen, isSearchActive]);

  const handleListTouchStart = useCallback(() => {
    const effect = onListTouchStart(scrollStateRef.current, Date.now());
    applyScrollEffect(effect);
  }, [applyScrollEffect]);

  const handleListTouchEnd = useCallback(() => {
    const effect = onListTouchEnd(scrollStateRef.current, Date.now());
    applyScrollEffect(effect);
  }, [applyScrollEffect]);

  const handleListTouchCancel = useCallback(() => {
    const effect = onListTouchEnd(scrollStateRef.current, Date.now(), { cancelled: true });
    applyScrollEffect(effect);
  }, [applyScrollEffect]);

  const handleListScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const effect = onListScroll(scrollStateRef.current, e.nativeEvent.contentOffset.y, {
        followReplies: preferences.followReplies,
        isSearchActive,
        now: Date.now(),
      });
      applyScrollEffect(effect);
    },
    [applyScrollEffect, isSearchActive, preferences.followReplies],
  );

  const beginReading = useCallback(() => {
    const effect = onListScrollBeginDrag(scrollStateRef.current, Date.now());
    applyScrollEffect(effect);
  }, [applyScrollEffect]);

  const handleListScrollEndDrag = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const effect = onListScrollEndDrag(
        scrollStateRef.current,
        e.nativeEvent.contentOffset.y,
        e.nativeEvent.velocity?.y ?? 0,
        {
          followReplies: preferences.followReplies,
          isSearchActive,
          now: Date.now(),
        },
      );
      applyScrollEffect(effect);
    },
    [applyScrollEffect, isSearchActive, preferences.followReplies],
  );

  const handleListMomentumBegin = useCallback(() => {
    const effect = onListMomentumScrollBegin(scrollStateRef.current);
    applyScrollEffect(effect);
  }, [applyScrollEffect]);

  const handleListMomentumEnd = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const effect = onListMomentumScrollEnd(
        scrollStateRef.current,
        e.nativeEvent.contentOffset.y,
        {
          followReplies: preferences.followReplies,
          isSearchActive,
          now: Date.now(),
        },
      );
      applyScrollEffect(effect);
    },
    [applyScrollEffect, isSearchActive, preferences.followReplies],
  );

  const isStreaming = useMemo(() => sync.messages.some(m => m.streaming), [sync.messages]);
  const isGenerating = sync.turnActivity.active || isStreaming;

  const returnLabel = unseen > 0 ? `${unseen} 条新消息` : isGenerating ? '正在续写' : '回到最新';

  const pendingInChat = interactionState.interactions.length > 0;
  const visibleDrawerCache = useMemo(() => {
    if (!showDrawer || !pendingInChat) return drawerCache;
    return {
      ...drawerCache,
      sessions: drawerCache.sessions.map(row => row.sessionId === session.sessionId
        ? { ...row, hasPendingInput: true } : row),
    };
  }, [drawerCache, pendingInChat, session.sessionId, showDrawer]);

  const headerStatusKind = useMemo(
    () =>
      resolveSessionStatus({
        hasPendingInput: interactionState.interactions.length > 0,
        hasError: sync.turnHasError,
        running: isGenerating,
        completedRecently: sync.turnCompletedRecent,
      }),
    [interactionState.interactions.length, isGenerating, sync.turnCompletedRecent, sync.turnHasError],
  );

  const keyExtractor = useCallback(
    (item: ChatDisplayMessage) => sync.keyAliasMapRef.current.get(item.id) ?? item.id,
    [sync.keyAliasMapRef],
  );

  const listHeaderElement = useMemo(
    () => (
      <View
        onLayout={e => {
          scrollStateRef.current.headerHeight = e.nativeEvent.layout.height;
        }}
      >
        <ChatActivityRow
          visible={sync.turnActivity.active}
          phase={sync.turnActivity.phase}
          label={sync.turnActivity.label}
          startedAt={sync.turnStartedAt}
          theme={theme}
        />
      </View>
    ),
    [sync.turnActivity.active, sync.turnActivity.label, sync.turnActivity.phase, sync.turnStartedAt, theme],
  );

  const listFooterElement = useMemo(
    () =>
      sync.hasMoreHistory ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="加载更早消息"
          accessibilityState={{ disabled: sync.loadingOlder, busy: sync.loadingOlder }}
          style={({ pressed }) => [
            styles.loadOlderBtn,
            { backgroundColor: theme.surface, borderColor: theme.border },
            pressed && styles.pressed,
          ]}
          onPress={() => void sync.handleLoadOlder()}
          disabled={sync.loadingOlder}
        >
          {sync.loadingOlder ? (
            <ActivityIndicator size="small" color={theme.accent} />
          ) : (
            <Text style={[styles.loadOlderText, { color: theme.accent }]}>加载更早消息</Text>
          )}
        </Pressable>
      ) : null,
    [sync.handleLoadOlder, sync.hasMoreHistory, sync.loadingOlder, theme.accent, theme.border, theme.surface],
  );

  const preset = getSessionPreset(session);
  const presetLabel = sync.agentPresets.find(p => p.id === sync.selectedPresetId)?.name || sync.selectedPresetId || '默认';
  const folder = pathBasename(session.cwd);
  const displayTitle = getSessionTitle(session);

  // Active banner error: prioritize send -> action -> network, keeping channels independent.
  const activeBannerError: { channel: ChatErrorChannel; message: string } | null = errors.send
    ? { channel: 'send', message: errors.send }
    : errors.action
      ? { channel: 'action', message: errors.action }
      : errors.network
        ? { channel: 'network', message: errors.network }
        : null;

  const chatParallaxStyle = useAnimatedStyle(() => ({
    transform: [
      {
        translateX: interpolate(
          drawerProgress.value,
          [0, 1],
          [0, Math.round(drawerWidth * 0.14)],
          Extrapolation.CLAMP,
        ),
      },
    ],
  }));

  const contentFadeStyle = useAnimatedStyle(() => ({
    opacity: contentOpacity.value,
    transform: [{ translateY: interpolate(contentOpacity.value, [0, 1], [6, 0], Extrapolation.CLAMP) }],
  }));

  const hideBackgroundA11y = overlay.isAnyOverlayOpen;

  return (
    <GestureDetector gesture={drawerPan}>
      <View style={[styles.container, { backgroundColor: theme.bg }]}>
        <Animated.View
          style={[styles.container, chatParallaxStyle]}
          importantForAccessibility={hideBackgroundA11y ? 'no-hide-descendants' : 'auto'}
          accessibilityElementsHidden={hideBackgroundA11y}
        >
          <KeyboardAvoidingView
            style={[styles.container, { backgroundColor: theme.bg }]}
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          >
            {/* Normal-flow Header (§6.1): eliminates overlap with search, sync banners & errors */}
            <ChatHeader
              theme={theme}
              topInset={insets.top}
              title={displayTitle}
              hostLabel={profile.label}
              folderName={folder || undefined}
              statusKind={headerStatusKind}
              connState={sync.connState}
              isStreamingOrActive={isGenerating}
              onOpenDrawer={openDrawer}
              onPressTitle={() => {
                setShowSessionInfo(true);
                overlay.openOverlay('sessionInfo');
              }}
              onToggleMenu={toggleMenu}
            />

            {/* Inline Search Bar */}
            {showSearch ? (
              <View
                style={[
                  styles.searchBar,
                  { backgroundColor: theme.surface, borderBottomColor: theme.divider },
                ]}
              >
                <DshIcon name="MagnifyingGlassSearch" size={16} color={theme.textMuted} />
                <TextInput
                  accessibilityLabel="搜索当前对话内容"
                  style={[styles.searchInput, { color: theme.text }]}
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                  placeholder="搜索当前对话内容..."
                  placeholderTextColor={theme.placeholder}
                  autoFocus
                />
                <Text style={[styles.searchCount, { color: theme.textMuted }]}>
                  {isSearchActive && !displayedMessages.length ? '无匹配' : `${displayedMessages.length} 条`}
                </Text>
                {searchQuery.length > 0 && (
                  <Pressable accessibilityRole="button" accessibilityLabel="清空搜索词"
                    onPress={() => setSearchQuery('')} style={styles.barActionBtn}>
                    <DshIcon name="CloseBold" size={15} color={theme.textMuted} />
                  </Pressable>
                )}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="关闭搜索"
                  onPress={() => {
                    setSearchQuery('');
                    setShowSearch(false);
                  }}
                  style={({ pressed }) => [styles.barActionBtn, pressed && styles.pressed]}
                >
                  <Text style={[styles.barActionText, { color: theme.accent }]}>关闭</Text>
                </Pressable>
              </View>
            ) : null}

            {/* Core P0-02: Sync Incomplete Banner with Continue Sync CTA */}
            {!session.isDraft && sync.syncIncomplete ? (
              <View
                style={[
                  styles.syncIncompleteBar,
                  { backgroundColor: theme.warningSoft, borderBottomColor: theme.divider },
                ]}
              >
                <DshIcon name="Clock" size={16} color={theme.warning} />
                <Text style={[styles.syncIncompleteText, { color: theme.warning }]}>
                  部分消息尚未同步
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="继续同步未完成的消息"
                  accessibilityState={{ disabled: sync.continuingSync, busy: sync.continuingSync }}
                  disabled={sync.continuingSync}
                  onPress={() => void sync.continueSync()}
                  style={({ pressed }) => [
                    styles.continueSyncBtn,
                    { backgroundColor: theme.surface, borderColor: theme.warning },
                    (pressed || sync.continuingSync) && styles.pressed,
                  ]}
                >
                  {sync.continuingSync ? (
                    <ActivityIndicator size="small" color={theme.warning} />
                  ) : (
                    <Text style={[styles.continueSyncText, { color: theme.warning }]}>继续同步</Text>
                  )}
                </Pressable>
              </View>
            ) : null}

            {/* Categorized Error Banner (P1-06) */}
            {activeBannerError ? (
              <View
                accessibilityRole="alert"
                style={[styles.errorBar, { backgroundColor: theme.dangerSoft }]}
              >
                <Text style={[styles.errorBarText, { color: theme.danger }]} numberOfLines={3}>
                  {activeBannerError.message}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="关闭错误提示"
                  onPress={() => clearChannelError(activeBannerError.channel)}
                  style={({ pressed }) => [styles.errorDismissBtn, pressed && styles.pressed]}
                >
                  <DshIcon name="CloseBold" size={14} color={theme.danger} />
                </Pressable>
              </View>
            ) : null}

            {/* Subtle background sync bar when showing cached messages while refreshing */}
            {!session.isDraft && sync.historySyncingBackground && reversedMessages.length > 0 ? (
              <View
                pointerEvents="none"
                style={[
                  styles.syncHintBar,
                  { backgroundColor: theme.surfaceAlt, borderBottomColor: theme.divider },
                ]}
              >
                <ActivityIndicator size="small" color={theme.accent} />
                <Text style={[styles.syncHintText, { color: theme.textMuted }]}>正在同步最新消息…</Text>
              </View>
            ) : null}

            {/* Main Content Area: Loading / Error / Timeout / Search Empty / Welcome / Inverted List */}
            {!session.isDraft && sync.historyLoadState === 'loading' && reversedMessages.length === 0 ? (
              <ChatSkeleton theme={theme} paddingTop={12} />
            ) : !session.isDraft &&
              (sync.historyLoadState === 'error' || sync.historyLoadState === 'timeout') &&
              sync.messages.length === 0 ? (
              <View style={styles.stateCenterWrap}>
                <View style={[styles.stateIconCircle, { backgroundColor: theme.dangerSoft }]}>
                  <DshIcon name="Reload" size={24} color={theme.danger} />
                </View>
                <Text style={[styles.stateTitle, { color: theme.text }]}>
                  {sync.historyLoadState === 'timeout' ? '加载对话超时' : '历史消息加载失败'}
                </Text>
                <Text style={[styles.stateSub, { color: theme.textMuted }]}>
                  {sync.historyError || '请检查网络与主机状态后重试'}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="重新加载对话历史"
                  onPress={sync.retryHistoryLoad}
                  style={({ pressed }) => [
                    styles.stateRetryBtn,
                    { backgroundColor: theme.accent },
                    pressed && styles.pressed,
                  ]}
                >
                  <DshIcon name="Reload" size={16} color={theme.accentText} />
                  <Text style={[styles.stateRetryText, { color: theme.accentText }]}>重新加载</Text>
                </Pressable>
              </View>
            ) : isSearchActive && reversedMessages.length === 0 ? (
              <View style={styles.stateCenterWrap}>
                <View style={[styles.stateIconCircle, { backgroundColor: theme.surfaceAlt }]}>
                  <DshIcon name="MagnifyingGlassSearch" size={24} color={theme.textMuted} />
                </View>
                <Text style={[styles.stateTitle, { color: theme.text }]}>未找到匹配的消息</Text>
                <Text style={[styles.stateSub, { color: theme.textMuted }]}>
                  没有包含“{searchQuery.trim()}”的记录
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="清空搜索条件"
                  onPress={() => setSearchQuery('')}
                  style={({ pressed }) => [
                    styles.stateRetryBtn,
                    { backgroundColor: theme.surfaceAlt, borderColor: theme.border, borderWidth: 1 },
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={[styles.stateRetryText, { color: theme.text }]}>清空搜索</Text>
                </Pressable>
              </View>
            ) : reversedMessages.length === 0 ? (
              <Animated.ScrollView style={[styles.container, contentFadeStyle]} contentContainerStyle={styles.emptyWrap}
                keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" showsVerticalScrollIndicator={false}>
                <Image
                  source={require('../../assets/icon.png')}
                  style={styles.brandLogoLg}
                  resizeMode="cover"
                />
                <Text style={[styles.welcomeTitle, { color: theme.text }]}>开始新对话</Text>
                <View style={styles.emptyChips}>
                  {folder ? (
                    <View style={[styles.infoPill, { backgroundColor: theme.surfaceAlt }]}>
                      <DshIcon name="Folder" size={14} color={theme.textSecondary} />
                      <Text style={[styles.infoPillText, { color: theme.textSecondary }]}>{folder}</Text>
                    </View>
                  ) : null}
                  {!session.isDraft && preset ? (
                    <View style={[styles.infoPill, { backgroundColor: theme.accentSoft }]}>
                      <Text style={[styles.infoPillText, { color: theme.accent }]}>{preset}</Text>
                    </View>
                  ) : null}
                </View>
                {session.isDraft && sync.agentPresets.length > 0 ? (
                  <View style={styles.presetSection}>
                    <Pressable accessibilityRole="button" accessibilityState={{ expanded: presetsOpen }}
                      accessibilityLabel={`会话预设，当前 ${presetLabel}`}
                      style={({ pressed }) => [styles.presetHeading, { backgroundColor: theme.surfaceAlt }, pressed && styles.pressed]}
                      onPress={() => setPresetsOpen(open => !open)}>
                      <DshIcon name="Sparkles" size={16} color={theme.accent} />
                      <Text style={{ color: theme.textSecondary, flexShrink: 1 }} numberOfLines={1}>
                        预设 · {presetLabel}
                      </Text>
                      <DshIcon name={presetsOpen ? 'ChevronUp' : 'ChevronDown'} size={14} color={theme.textMuted} />
                    </Pressable>
                    {presetsOpen && <View style={styles.emptyChips}>
                      {sync.agentPresets.map(p => {
                        const active = (sync.selectedPresetId ?? '') === p.id;
                        return (
                          <Pressable
                            key={p.id}
                            accessibilityRole="radio"
                            accessibilityLabel={`预设 ${p.name || p.id}`}
                            accessibilityState={{ selected: active, checked: active }}
                            style={({ pressed }) => [
                              styles.presetChip,
                              {
                                backgroundColor: active ? theme.accentSoft : theme.surface,
                                borderColor: active ? theme.accent : theme.border,
                              },
                              pressed && styles.pressed,
                            ]}
                            onPress={() => { sync.setSelectedPresetId(p.id); setPresetsOpen(false); }}
                          >
                            <Text
                              style={{
                                color: active ? theme.accent : theme.textSecondary,
                                fontSize: 13,
                                lineHeight: 18,
                                fontWeight: active ? '700' : '500',
                              }}
                            >
                              {p.name || p.id}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>}
                  </View>
                ) : null}
                <Text style={[styles.welcomeHint, { color: theme.textMuted }]}>
                  输入 / 调用指令，输入 @ 引用文件
                </Text>
              </Animated.ScrollView>
            ) : (
              <Animated.View style={[styles.container, contentFadeStyle]}>
                <DrawerPanContext.Provider value={drawerPan}>
                  <FlatList
                    ref={listRef}
                    inverted
                    data={reversedMessages}
                    keyExtractor={keyExtractor}
                    renderItem={renderMessageItem}
                    contentContainerStyle={styles.listContent}
                    initialNumToRender={8}
                    maxToRenderPerBatch={5}
                    windowSize={5}
                    updateCellsBatchingPeriod={24}
                    removeClippedSubviews={false}
                    overScrollMode="never"
                    maintainVisibleContentPosition={{
                      minIndexForVisible: 0,
                    }}
                    onContentSizeChange={() => {
                      const { effect, shouldAutoScroll } = evaluateContentSizeChange(scrollStateRef.current, {
                        followReplies: preferences.followReplies,
                        isSearchActive,
                        now: Date.now(),
                      });
                      applyScrollEffect(effect);
                      if (shouldAutoScroll) {
                        scrollToBottomCoalesced(false);
                      }
                    }}
                    onLayout={e => handleViewportLayout(e.nativeEvent.layout.height)}
                    onTouchStart={handleListTouchStart}
                    onTouchEnd={handleListTouchEnd}
                    onTouchCancel={handleListTouchCancel}
                    onScrollBeginDrag={beginReading}
                    onScrollEndDrag={handleListScrollEndDrag}
                    onMomentumScrollBegin={handleListMomentumBegin}
                    onMomentumScrollEnd={handleListMomentumEnd}
                    onScroll={handleListScroll}
                    onScrollToIndexFailed={() => {}}
                    scrollEventThrottle={16}
                    keyboardDismissMode="on-drag"
                    keyboardShouldPersistTaps="handled"
                    ListHeaderComponent={listHeaderElement}
                    ListFooterComponent={listFooterElement}
                  />
                </DrawerPanContext.Provider>
                {!isSearchActive && (showScrollBottom || (readThrough != null && (isGenerating || unseen > 0))) ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${returnLabel}，回到最新消息`}
                    onPress={handleScrollToBottom}
                    style={({ pressed }) => [
                      styles.scrollBottomFab,
                      {
                        backgroundColor: theme.elevated,
                        borderColor: theme.border,
                        opacity: pressed ? 0.72 : 1,
                      },
                    ]}
                  >
                    <DshIcon name="ChevronDown" size={18} color={theme.accent} />
                    <Text style={[styles.scrollBottomLabel, { color: theme.text }]}>{returnLabel}</Text>
                  </Pressable>
                ) : null}
              </Animated.View>
            )}

            {/* Approval & Question Interaction Cards (P0-04 & §6.3) */}
            <InteractionPanel
              theme={theme}
              hostLabel={profile.label}
              workspaceName={folder || undefined}
              interactions={interactionState.interactions}
              cardStates={interactionState.cardStates}
              selectedAnswers={interactionState.selectedAnswers}
              customAnswers={interactionState.customAnswers}
              onApprove={(id, outcome) => void interactionState.handleApproval(id, outcome)}
              onToggleOption={interactionState.toggleQuestionOption}
              onChangeCustomAnswer={interactionState.setCustomAnswer}
              onSubmitQuestion={interactionState.handleQuestionSubmit}
            />

            {/* Slash Command & Skill Suggestions */}
            <SlashSuggestions
              theme={theme}
              items={slashSuggestions}
              onSelect={handleSelectSlash}
            />

            {/* Contextual Toast anchored above composer */}
            {toast ? (
              <View pointerEvents="none" style={styles.composerToastWrap}>
                <View
                  style={[
                    styles.composerToastPill,
                    { backgroundColor: theme.elevated, borderColor: theme.border },
                  ]}
                >
                  <Text style={[styles.composerToastText, { color: theme.text }]} numberOfLines={2}>
                    {toast}
                  </Text>
                </View>
              </View>
            ) : null}

            {/* Measured Composer (§6.2, P1-13) */}
            <ChatComposer
              theme={theme}
              bottomInset={insets.bottom}
              keyboardVisible={keyboardVisible}
              inputRef={inputRef}
              input={draft.input}
              attachments={attach.attachments}
              uploadingFile={attach.uploadingFile}
              sending={delivery.sending}
              stopping={delivery.stopping}
              isGenerating={isGenerating}
              contextLimit={modelState.contextLimit}
              modelLabel={modelState.activeModelLabel}
              modelPending={modelState.modelPending}
              largeText={fontSize >= 18}
              reasoningEffort={modelState.effectiveReasoningEffort}
              onChangeText={handleComposerChange}
              onSelectionChange={draft.setCursorPos}
              onFocusInput={() => cmdRef.current?.close()}
              onToggleCommandPanel={toggleCommandPanel}
              onOpenContextLimit={openContextLimitPicker}
              onOpenModelPicker={openModelPicker}
              onRemoveAttachment={attach.removeAttachment}
              onSend={handleSend}
              onStop={() => void delivery.handleStop()}
            />
          </KeyboardAvoidingView>
        </Animated.View>

        {/* Sheets share the resized chat viewport. */}
        <CommandPanel
          ref={cmdRef}
          theme={theme}
          commands={sync.commands}
          skills={sync.skills}
          isDraft={!!session.isDraft}
          originalImage={attach.originalImage}
          onToggleOriginalImage={attach.setOriginalImage}
          onTakePhoto={() => void attach.handleTakePhoto()}
          onPickMedia={() => void attach.handlePickMedia()}
          onPickFile={() => void attach.handlePickFile()}
          onSelectSlash={handleSelectSlash}
          onVisibilityChange={onCmdVisibilityChange}
        />

        <ModelPickerModal
          ref={modelRef}
          theme={theme}
          providers={modelState.providers}
          selected={modelState.activeModel}
          defaultSelection={modelState.defaultModel}
          pending={modelState.modelPending}
          failure={modelState.failedSelection}
          onSelect={modelState.handleSelectModel}
          onVisibilityChange={onModelVisibilityChange}
        />

        <ContextLimitSheet
          ref={contextLimitRef}
          theme={theme}
          currentLimit={modelState.contextLimit}
          declaredWindow={modelState.declaredContextWindow}
          modelLabel={modelState.activeModelLabel}
          onSelectLimit={next => void modelState.handleSelectContextLimit(next)}
          onVisibilityChange={onContextLimitVisibilityChange}
        />

        <AnchoredMenu
          ref={menuRef}
          actions={menuActions}
          theme={theme}
          onVisibilityChange={onMenuVisibilityChange}
        />

        <DrawerModal
          onArchive={(target, pinned) => {
            if (target.sessionId === session.sessionId) handleArchive();
            else onArchive(target, pinned);
          }}
          open={showDrawer}
          progress={drawerProgress}
          theme={theme}
          activeProfile={profile}
          profiles={profiles}
          allCaches={drawerCaches}
          currentSessionId={session.sessionId}
          client={client}
          cache={visibleDrawerCache}
          onRefreshCache={onRefreshDrawer}
          onRefreshHost={onRefreshHostDrawer}
          onReorderHosts={onReorderHosts}
          onSessionMenuChange={setSessionMenuOpen}
          hostDragActiveSV={hostDragActiveSV}
          onSelectSession={next => {
            if (next.hasPendingInput) {
              setShowSearch(false);
              setSearchQuery('');
              if (next.sessionId === session.sessionId) {
                handleScrollToBottom();
                return;
              }
            }
            onOpenSession?.(next);
          }}
          onSelectHostSession={onOpenHostSession}
          onQuickNewChat={onQuickNewChat}
          onQuickNewChatOnHost={onQuickNewChatOnHost}
          onToggleTheme={onToggleTheme}
          onOpenSettings={onOpenSettings}
          onClose={closeDrawer}
        />

        <TextPromptModal
          visible={showRename}
          title="重命名会话"
          initialValue={getSessionTitle(session)}
          placeholder="输入新标题"
          theme={theme}
          onConfirm={val => void handleRename(val)}
          onClose={() => {
            setShowRename(false);
            overlay.finishCloseOverlay('rename');
          }}
        />

        <ActionSheetModal
          visible={Boolean(messageActionItem)}
          title="消息操作"
          actions={messageSheetActions}
          theme={theme}
          onClose={() => {
            setMessageActionItem(null);
            overlay.finishCloseOverlay('messageActions');
          }}
        />

        <MessageInspectModal
          theme={theme}
          state={inspectState}
          onCopy={handleCopyText}
          onClose={() => {
            setInspectState(null);
            overlay.finishCloseOverlay('messageInspect');
          }}
        />

        <SessionInfoSheet
          visible={showSessionInfo}
          theme={theme}
          title={displayTitle}
          hostLabel={profile.label}
          workspacePath={session.cwd}
          sessionId={session.sessionId}
          isDraft={session.isDraft}
          modelLabel={modelState.activeModelLabel}
          connStatusText={sync.statusNote}
          onCopySessionId={() => handleCopyText(session.sessionId, '已复制会话 ID')}
          onReconnect={() => {
            sync.triggerReconnect();
            showToast('正在重新连接…');
          }}
          onClose={() => {
            setShowSessionInfo(false);
            overlay.finishCloseOverlay('sessionInfo');
          }}
        />

        <DraftConflictModal
          theme={theme}
          conflict={draftConflict}
          onReplace={handleDraftConflictReplace}
          onAppend={handleDraftConflictAppend}
          onClose={handleCloseDraftConflict}
        />
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  pressed: {
    opacity: 0.68,
  },
  searchBar: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 4,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  searchInput: {
    flex: 1,
    minHeight: 40,
    fontSize: 15,
    lineHeight: 20,
    paddingVertical: 4,
  },
  searchCount: {
    fontSize: 12,
    lineHeight: 16,
  },
  barActionBtn: {
    minWidth: 48,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  barActionText: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '600',
  },
  syncIncompleteBar: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 6,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  syncIncompleteText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
  },
  continueSyncBtn: {
    minHeight: 36,
    minWidth: 80,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  continueSyncText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '700',
  },
  errorBar: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 16,
    paddingRight: 4,
    paddingVertical: 6,
    gap: 8,
  },
  errorBarText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 19,
  },
  errorDismissBtn: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  syncHintBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  syncHintText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
  },
  listContent: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 16,
  },
  loadOlderBtn: {
    alignSelf: 'center',
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingVertical: 8,
    marginBottom: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadOlderText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
  },
  scrollBottomFab: {
    position: 'absolute',
    right: 16,
    bottom: 12,
    minHeight: 48,
    minWidth: 48,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    zIndex: 18,
    elevation: 6,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.14,
    shadowRadius: 5,
  },
  scrollBottomLabel: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
  },
  stateCenterWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
    gap: 10,
  },
  stateIconCircle: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  stateTitle: {
    fontSize: 17,
    lineHeight: 24,
    fontWeight: '700',
    textAlign: 'center',
  },
  stateSub: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
  },
  stateRetryBtn: {
    marginTop: 6,
    minHeight: 48,
    borderRadius: 12,
    paddingHorizontal: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  stateRetryText: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: '600',
  },
  emptyWrap: {
    flexGrow: 1,
    paddingVertical: 16,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
  },
  brandLogoLg: {
    width: 56,
    height: 56,
    borderRadius: 14,
    marginBottom: 14,
  },
  welcomeTitle: {
    fontSize: 22,
    lineHeight: 30,
    fontWeight: '700',
    marginBottom: 10,
  },
  emptyChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    justifyContent: 'center',
  },
  infoPill: {
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  infoPillText: {
    flexShrink: 1,
    fontSize: 12,
    lineHeight: 17,
  },
  presetSection: {
    marginTop: 18,
    alignItems: 'center',
  },
  presetHeading: {
    minHeight: 48,
    borderRadius: 24,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    marginBottom: 8,
    gap: 8,
  },
  presetChip: {
    maxWidth: '100%',
    minHeight: 48,
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  welcomeHint: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
    marginTop: 14,
  },
  composerToastWrap: {
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingBottom: 6,
    zIndex: 95,
    elevation: 95,
  },
  composerToastPill: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 7,
    elevation: 4,
  },
  composerToastText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '500',
  },
});
