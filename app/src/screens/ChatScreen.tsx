import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  Dimensions,
  Easing,
  FlatList,
  Image,
  InteractionManager,
  KeyboardAvoidingView,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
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
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { DshIcon } from '../components/DshIcon.tsx';
import type { DshBridgeClient } from '../core/client.ts';
import {
  backfillFromCut,
  buildDisplayMessages,
  createSessionSyncState,
  deriveTurnActivity,
  filterSlashCommands,
  getSessionPreset,
  getSessionTitle,
  ingestFollowFrame,
  pathBasename,
  prependOlderPage,
  resolveSessionStatus,
  type TurnActivityState,
} from '../core/sync.ts';
import { NotificationDeduplicator } from '../core/notifications.ts';
import { FONT_SCALE_PX } from '../core/storage.ts';
import type {
  AgentPresetInfo,
  AppPreferences,
  ChatDisplayMessage,
  CommandEntry,
  HostProfile,
  ImageAttachment,
  ModelSelection,
  NotificationSettings,
  PendingInteraction,
  ProviderModels,
  QuestionAnswerEntry,
  SessionEventRecord,
  SessionSummary,
  SkillEntry,
} from '../core/types.ts';
import type { AppTheme } from '../theme.ts';
import { generateUuid, loadDrafts, saveDraft } from '../services/secureStore.ts';
import { presentLocalNotification } from '../services/notifications.ts';
import type { ThemeToggleOrigin } from '../services/themeTransition.ts';
import { MessageRow } from '../components/MessageRow.tsx';
import { ChatActivityRow, ChatSkeleton } from '../components/ChatActivityRow.tsx';
import { StatusDot } from '../components/StatusIndicator.tsx';
import { CommandPanel } from '../components/CommandPanel.tsx';
import { ModelPickerModal, formatEffortLabel, getEffortColor } from '../components/ModelPickerModal.tsx';
import { ActionSheetModal, TextPromptModal, type SheetAction } from '../components/ActionSheet.tsx';
import { AnchoredMenu, type OverlayHandle } from '../components/AnchoredMenu.tsx';
import { DRAWER_WIDTH, DrawerModal, type DrawerCacheData } from '../components/DrawerModal.tsx';

// Module-level in-memory message cache for 0ms instant session switching.
const SESSION_MESSAGES_CACHE = new Map<string, ChatDisplayMessage[]>();

interface Props {
  theme: AppTheme;
  profile: HostProfile;
  session: SessionSummary;
  initialModel?: ModelSelection;
  client: DshBridgeClient;
  notificationSettings: NotificationSettings;
  notificationDedup?: NotificationDeduplicator;
  preferences: AppPreferences;
  bookmarkCount: number;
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
  onOpenBookmarks: () => void;
  onOpenSettings: () => void;
  onBookmarkMessage: (sessionTitle: string, text: string) => void;
  onOpenSession?: (session: SessionSummary) => void;
}

export function ChatScreen({
  theme,
  profile,
  session: initialSession,
  initialModel,
  client,
  notificationSettings,
  notificationDedup,
  preferences,
  bookmarkCount,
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
  onOpenBookmarks,
  onOpenSettings,
  onBookmarkMessage,
  onOpenSession,
}: Props) {
  const insets = useSafeAreaInsets();
  const [session, setSession] = useState<SessionSummary>(initialSession);
  const initialDraftKey = `${profile.instanceId}:${initialSession.sessionId}`;
  const [messages, setMessages] = useState<ChatDisplayMessage[]>(
    () => SESSION_MESSAGES_CACHE.get(initialDraftKey) ?? [],
  );
  const [historyLoading, setHistoryLoading] = useState<boolean>(
    () => !initialSession.isDraft && (SESSION_MESSAGES_CACHE.get(initialDraftKey)?.length ?? 0) === 0,
  );
  const [turnActivity, setTurnActivity] = useState<TurnActivityState>({
    active: false,
    phase: 'thinking',
    label: '',
  });
  const [turnStartedAt, setTurnStartedAt] = useState<number>(Date.now());
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [turnHasError, setTurnHasError] = useState(false);
  const [turnCompletedRecent, setTurnCompletedRecent] = useState(false);
  const awayFromBottomRef = useRef(false);
  const turnActiveRef = useRef(false);
  const sendingRef = useRef(false);
  const [hasMoreHistory, setHasMoreHistory] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [commands, setCommands] = useState<CommandEntry[]>([]);
  const [skills, setSkills] = useState<SkillEntry[]>([]);
  const [agentPresets, setAgentPresets] = useState<AgentPresetInfo[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<string | undefined>(initialSession.agentPreset);
  const [originalImage, setOriginalImage] = useState(false);
  const [attachments, setAttachments] = useState<ImageAttachment[]>([]);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [interactions, setInteractions] = useState<PendingInteraction[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [connState, setConnState] = useState<'connecting' | 'live' | 'reconnecting'>('connecting');
  const [statusNote, setStatusNote] = useState('连接中...');
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [expandedThinking, setExpandedThinking] = useState<Record<string, boolean>>({});
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [selectedAnswers, setSelectedAnswers] = useState<Record<string, Record<string, string[]>>>({});
  const [customAnswers, setCustomAnswers] = useState<Record<string, string>>({});
  const [reconnectTick, setReconnectTick] = useState(0);

  const [providers, setProviders] = useState<ProviderModels[]>(cachedProviders);
  const [defaultModel, setDefaultModel] = useState<ModelSelection | null>(cachedDefaultModel);
  const [activeModel, setActiveModel] = useState<ModelSelection | null>(initialModel ?? null);
  const modelRef = useRef<OverlayHandle>(null);
  const menuRef = useRef<OverlayHandle>(null);
  const cmdRef = useRef<OverlayHandle>(null);
  const modelOpenRef = useRef(false);
  const menuOpenRef = useRef(false);
  const cmdOpenRef = useRef(false);

  const modalOpenSV = useSharedValue(0);
  const onModelVisibilityChange = useCallback(
    (open: boolean) => {
      modelOpenRef.current = open;
      modalOpenSV.value = open || menuOpenRef.current || cmdOpenRef.current ? 1 : 0;
    },
    [modalOpenSV],
  );
  const onMenuVisibilityChange = useCallback(
    (open: boolean) => {
      menuOpenRef.current = open;
      modalOpenSV.value = open || modelOpenRef.current || cmdOpenRef.current ? 1 : 0;
    },
    [modalOpenSV],
  );
  const onCmdVisibilityChange = useCallback(
    (open: boolean) => {
      cmdOpenRef.current = open;
      modalOpenSV.value = open || modelOpenRef.current || menuOpenRef.current ? 1 : 0;
    },
    [modalOpenSV],
  );

  const openModelPicker = useCallback(() => {
    menuRef.current?.close();
    cmdRef.current?.close();
    modelRef.current?.open();
  }, []);
  const toggleMenu = useCallback(() => {
    cmdRef.current?.close();
    modelRef.current?.close();
    menuRef.current?.toggle();
  }, []);
  const toggleCommandPanel = useCallback(() => {
    menuRef.current?.close();
    modelRef.current?.close();
    cmdRef.current?.toggle();
  }, []);
  const [showRename, setShowRename] = useState(false);
  const [showDrawer, setShowDrawer] = useState(false);
  const drawerProgress = useSharedValue(0);
  const startProgressSV = useSharedValue(0);
  const gestureActiveSV = useSharedValue(0);
  const screenWidthSV = useSharedValue(Dimensions.get('window').width);
  const contentOpacity = useSharedValue(1);
  const modelSelectSeqRef = useRef(0);
  const prevSessionMetaRef = useRef({
    id: initialSession.sessionId,
    isDraft: Boolean(initialSession.isDraft),
  });
  const animateDrawer = useCallback(
    (target: 0 | 1, velocity?: number) => {
      if (target === 1) {
        setShowDrawer(true);
        void onRefreshDrawer();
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
          if (finished && target === 0) {
            runOnJS(setShowDrawer)(false);
          }
        },
      );
    },
    [drawerProgress, onRefreshDrawer],
  );
  const openDrawer = useCallback(() => animateDrawer(1), [animateDrawer]);
  const closeDrawer = useCallback(() => animateDrawer(0), [animateDrawer]);
  const onDrawerDragStart = useCallback(() => {
    setShowDrawer(true);
    void onRefreshDrawer();
  }, [onRefreshDrawer]);

  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [bubbleMenuText, setBubbleMenuText] = useState<string | null>(null);

  // Android hardware back in ChatScreen: close inline search if active; never hijack right-edge
  // system back swipes (left-swipe on right edge) to pop open the left session drawer.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (
        showDrawer ||
        menuOpenRef.current ||
        modelOpenRef.current ||
        cmdOpenRef.current ||
        showRename ||
        Boolean(bubbleMenuText)
      ) {
        return false;
      }
      if (showSearch) {
        setSearchQuery('');
        setShowSearch(false);
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [bubbleMenuText, showDrawer, showRename, showSearch]);

  useEffect(() => {
    modalOpenSV.value =
      showRename || Boolean(bubbleMenuText) || menuOpenRef.current || modelOpenRef.current || cmdOpenRef.current
        ? 1
        : 0;
  }, [bubbleMenuText, modalOpenSV, showRename]);

  const hostDragActiveSV = useSharedValue(0);

  // Unified 120Hz/144Hz UI-thread drawer gesture: scrubs continuously back-and-forth across
  // closed <-> opening <-> open <-> closing in one finger drag or rapid repeated swipes.
  const drawerPan = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-10, 10])
        .failOffsetY([-18, 18])
        .onStart(e => {
          if (modalOpenSV.value === 1 || hostDragActiveSV.value === 1) {
            gestureActiveSV.value = 0;
            return;
          }
          const current = drawerProgress.value;
          const originX = e.x - e.translationX;
          // When closed, keep the rightmost 12% free for Android system back swipe-left.
          if (current < 0.02 && (originX > screenWidthSV.value * 0.88 || e.translationX < 0)) {
            gestureActiveSV.value = 0;
            return;
          }
          gestureActiveSV.value = 1;
          cancelAnimation(drawerProgress);
          startProgressSV.value = current;
          if (current < 0.02) {
            runOnJS(onDrawerDragStart)();
          }
        })
        .onUpdate(e => {
          if (gestureActiveSV.value !== 1) return;
          const next = startProgressSV.value + e.translationX / DRAWER_WIDTH;
          drawerProgress.value = Math.max(0, Math.min(1, next));
        })
        .onEnd(e => {
          if (gestureActiveSV.value !== 1) return;
          gestureActiveSV.value = 0;
          const vx = e.velocityX;
          const target: 0 | 1 = vx > 360 ? 1 : vx < -360 ? 0 : drawerProgress.value > 0.34 ? 1 : 0;
          drawerProgress.value = withSpring(
            target,
            {
              velocity: vx / DRAWER_WIDTH,
              damping: 26,
              stiffness: 320,
              mass: 0.82,
              overshootClamping: true,
              restDisplacementThreshold: 0.002,
              restSpeedThreshold: 0.01,
            },
            finished => {
              if (finished && target === 0) {
                runOnJS(setShowDrawer)(false);
              }
            },
          );
        })
        .onFinalize(() => {
          if (gestureActiveSV.value !== 1) return;
          gestureActiveSV.value = 0;
          const target: 0 | 1 = drawerProgress.value > 0.4 ? 1 : 0;
          drawerProgress.value = withSpring(
            target,
            { damping: 26, stiffness: 320, mass: 0.82, overshootClamping: true },
            finished => {
              if (finished && target === 0) {
                runOnJS(setShowDrawer)(false);
              }
            },
          );
        }),
    [drawerProgress, gestureActiveSV, modalOpenSV, onDrawerDragStart, screenWidthSV, startProgressSV],
  );
  const fontSize = FONT_SCALE_PX[preferences.fontScale] ?? 15;
  const draftKey = `${profile.instanceId}:${session.sessionId}`;

  useEffect(() => {
    let active = true;
    void loadDrafts().then(drafts => {
      if (active) setInput(drafts[draftKey] || '');
    });
    return () => {
      active = false;
    };
  }, [draftKey]);

  const handleInputChange = useCallback(
    (val: string) => {
      setInput(val);
      void saveDraft(draftKey, val).catch(() => {});
    },
    [draftKey],
  );

  const syncRef = useRef(createSessionSyncState(profile.instanceId, initialSession.sessionId));
  const localDedupRef = useRef(new NotificationDeduplicator(5_000));
  const dedup = notificationDedup ?? localDedupRef.current;
  const listRef = useRef<FlatList<ChatDisplayMessage>>(null);
  const lastFrameAtRef = useRef<number>(Date.now());
  // Keep newly sent optimistic user messages sticky across SSE flushes until the real user/message arrives.
  const pendingOptimisticRef = useRef<Array<{ id: string; text: string; timestamp: number }>>([]);

  // Foreground resume: immediately verify/reconnect SSE if app was backgrounded or idle >12s.
  useEffect(() => {
    const sub = AppState.addEventListener('change', nextState => {
      if (nextState === 'active') {
        void onRefreshDrawer();
        if (Date.now() - lastFrameAtRef.current > 12_000) {
          setReconnectTick(t => t + 1);
        }
      }
    });
    return () => sub.remove();
  }, [onRefreshDrawer]);

  useEffect(() => {
    const prev = prevSessionMetaRef.current;
    const nextIsDraft = Boolean(initialSession.isDraft);
    const switchedSession = prev.id !== initialSession.sessionId;
    const materializedCurrentDraft = prev.isDraft && !nextIsDraft;
    prevSessionMetaRef.current = { id: initialSession.sessionId, isDraft: nextIsDraft };
    setSession(initialSession);
    if (nextIsDraft) {
      setSelectedPresetId(initialSession.agentPreset);
    }
    // Reset activeModel when switching sessions/drafts, but preserve selection when a draft materializes.
    if (switchedSession && !materializedCurrentDraft) {
      modelSelectSeqRef.current += 1;
      setActiveModel(initialModel ?? null);
    }
  }, [initialModel, initialSession]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(prev => (prev === msg ? '' : prev)), 2000);
  }, []);

  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flushUi = useCallback(() => {
    if (flushTimerRef.current) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    const base = buildDisplayMessages(syncRef.current);
    // Drop any pending optimistic messages once the real user/message with matching text arrives.
    if (pendingOptimisticRef.current.length > 0) {
      const recentUserTexts = new Set(
        base
          .slice(-12)
          .filter(m => m.role === 'user')
          .map(m => m.text.trim()),
      );
      pendingOptimisticRef.current = pendingOptimisticRef.current.filter(
        opt => !recentUserTexts.has(opt.text.trim()),
      );
    }
    const merged: ChatDisplayMessage[] =
      pendingOptimisticRef.current.length > 0
        ? [
            ...base,
            ...pendingOptimisticRef.current.map(opt => ({
              id: opt.id,
              role: 'user' as const,
              text: opt.text,
              timestamp: opt.timestamp,
            })),
          ]
        : base;
    if (!session.isDraft) {
      SESSION_MESSAGES_CACHE.set(draftKey, merged);
    }
    setMessages(merged);
    setHasMoreHistory(syncRef.current.hasMoreHistory);
    const nextActivity = deriveTurnActivity(syncRef.current, {
      sending: sendingRef.current,
      hasPendingOptimistic: pendingOptimisticRef.current.length > 0,
    });
    if (nextActivity.active && !turnActiveRef.current) {
      turnActiveRef.current = true;
      setTurnStartedAt(Date.now());
      setTurnCompletedRecent(false);
    } else if (!nextActivity.active && turnActiveRef.current) {
      turnActiveRef.current = false;
      const lastEv = syncRef.current.records[syncRef.current.records.length - 1]?.event;
      const lastStatus =
        typeof lastEv?.data?.status === 'string'
          ? lastEv.data.status
          : typeof (lastEv?.data?.reason as { kind?: string } | undefined)?.kind === 'string'
            ? (lastEv?.data?.reason as { kind?: string }).kind
            : undefined;
      if (lastEv?.type === 'turn/end' && (lastStatus === 'error' || lastStatus === 'failed' || lastStatus === 'aborted')) {
        setTurnHasError(true);
        setTurnCompletedRecent(false);
      } else {
        setTurnHasError(false);
        setTurnCompletedRecent(true);
      }
    }
    setTurnActivity(prev =>
      prev.active === nextActivity.active &&
      prev.phase === nextActivity.phase &&
      prev.label === nextActivity.label
        ? prev
        : nextActivity,
    );
  }, [draftKey, session.isDraft]);

  const scheduleFlushUi = useCallback(() => {
    if (flushTimerRef.current) return;
    flushTimerRef.current = setTimeout(() => {
      flushTimerRef.current = null;
      flushUi();
    }, 50);
  }, [flushUi]);

  useEffect(() => {
    syncRef.current = createSessionSyncState(profile.instanceId, session.sessionId);
    if (session.isDraft) {
      pendingOptimisticRef.current = [];
      turnActiveRef.current = false;
      setTurnActivity({ active: false, phase: 'thinking', label: '' });
      setMessages([]);
      setHistoryLoading(false);
      setHasMoreHistory(false);
      setInteractions([]);
      setConnState('live');
      setStatusNote('新对话草稿');
      contentOpacity.value = 0;
      contentOpacity.value = withTiming(1, { duration: 220, easing: ReEasing.out(ReEasing.cubic) });
      let cancelled = false;
      void client
        .agentPresets()
        .then(res => {
          if (cancelled) return;
          const items = (res.items || []).filter(p => !p.broken);
          setAgentPresets(items);
          setSelectedPresetId(prev => prev ?? res.defaultId ?? items.find(p => p.isDefault)?.id ?? items[0]?.id);
        })
        .catch(() => {});
      void client
        .models()
        .then(res => {
          if (!cancelled) {
            setProviders(res.providers || []);
            setDefaultModel(res.defaultSelection || null);
          }
        })
        .catch(() => {});
      return () => {
        cancelled = true;
      };
    }

    const cached = SESSION_MESSAGES_CACHE.get(draftKey) ?? [];
    if (pendingOptimisticRef.current.length > 0 && cached.length === 0) {
      setMessages(
        pendingOptimisticRef.current.map(opt => ({
          id: opt.id,
          role: 'user' as const,
          text: opt.text,
          timestamp: opt.timestamp,
        })),
      );
      setHistoryLoading(false);
    } else {
      pendingOptimisticRef.current = [];
      setMessages(cached);
      setHistoryLoading(cached.length === 0);
      if (cached.length === 0) {
        contentOpacity.value = 0.01;
      } else {
        contentOpacity.value = 0.4;
        contentOpacity.value = withTiming(1, { duration: 180, easing: ReEasing.out(ReEasing.cubic) });
      }
    }
    turnActiveRef.current = false;
    awayFromBottomRef.current = false;
    setShowScrollBottom(false);
    setTurnHasError(false);
    setTurnCompletedRecent(false);
    setTurnActivity({ active: false, phase: 'thinking', label: '' });
    setHasMoreHistory(false);
    let cancelled = false;
    let attempt = 0;
    let sseLive = false;
    let httpHealthy = false;
    let initialHistorySettled = false;
    const isActivelySynced = () => httpHealthy || sseLive || Date.now() - lastFrameAtRef.current < 10_000;
    let activeAbort: AbortController | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let fallbackPollTimer: ReturnType<typeof setInterval> | null = null;
    let fallbackInFlight = false;
    const loadingSafetyTimer = setTimeout(() => {
      if (!cancelled) {
        setHistoryLoading(false);
        contentOpacity.value = withTiming(1, { duration: 180 });
      }
    }, 5_000);

    const notifyEventRecord = (record: SessionEventRecord) => {
      const note = dedup.evaluate(
        profile.instanceId,
        session.sessionId,
        record,
        notificationSettings,
        Date.now(),
        getSessionTitle(session),
      );
      if (note) {
        void presentLocalNotification(note).catch(err => {
          console.warn('[Notifications] presentLocalNotification failed:', err);
        });
      }
    };

    // Fast HTTP history/reply sync: loads old sessions immediately AND acts as a seamless
    // fallback whenever SSE is buffering or reconnecting on cellular/VPN/HTTP2 proxies.
    const syncViaHttp = async () => {
      if (cancelled || fallbackInFlight) return;
      fallbackInFlight = true;
      const shouldNotifyNew = initialHistorySettled;
      try {
        const page = await client.messages({ sessionId: session.sessionId, maxMessages: 50 });
        if (cancelled || !Array.isArray(page.records)) return;
        httpHealthy = true;
        lastFrameAtRef.current = Date.now();
        let insertedAny = false;
        for (const rec of page.records) {
          const info = ingestFollowFrame(syncRef.current, { type: 'event', event: rec.event });
          if (info.inserted) {
            insertedAny = true;
            if (shouldNotifyNew && rec.event) {
              notifyEventRecord({ type: 'event', event: rec.event });
            }
          }
        }
        initialHistorySettled = true;
        if (typeof page.hasMore === 'boolean') syncRef.current.hasMoreHistory = page.hasMore;
        if (insertedAny) {
          flushUi();
        }
        // Keep header clean while HTTP fallback sync is healthy (do not falsely show "重连中").
        if (!cancelled && !sseLive) {
          setConnState('live');
          setStatusNote('实时同步');
          if (page.records.length > 0) setError('');
        }
      } catch {
        httpHealthy = false;
        // Keep current messages; SSE or next fallback poll will retry.
      } finally {
        fallbackInFlight = false;
        if (!cancelled) {
          setHistoryLoading(false);
          contentOpacity.value = withTiming(1, { duration: 200, easing: ReEasing.out(ReEasing.cubic) });
        }
      }
    };
    void syncViaHttp();
    fallbackPollTimer = setInterval(() => {
      if (!sseLive) void syncViaHttp();
    }, 2_500);

    const interactionHandle = InteractionManager.runAfterInteractions(() => {
      if (cancelled) return;

      void client
        .commands(session.sessionId)
        .then(res => {
          if (!cancelled) {
            setCommands(res.items || []);
            if (Array.isArray(res.skills)) setSkills(res.skills);
          }
        })
        .catch(() => {});

      void client
        .models()
        .then(res => {
          if (!cancelled) {
            setProviders(res.providers || []);
            setDefaultModel(res.defaultSelection || null);
          }
        })
        .catch(() => {});

      const pollInteractions = async () => {
        try {
          const res = await client.interactions(session.sessionId);
          if (cancelled) return;
          const items = res.items || [];
          setInteractions(items);
          for (const item of items) {
            const note = dedup.evaluateInteraction(
              profile.instanceId,
              session.sessionId,
              item,
              notificationSettings,
              Date.now(),
              getSessionTitle(session),
            );
            if (note) {
              void presentLocalNotification(note).catch(err => {
                console.warn('[Notifications] interaction notification failed:', err);
              });
            }
          }
        } catch {
          // Keep current cards until next poll.
        }
      };
      pollTimer = setInterval(() => void pollInteractions(), 2000);
      void pollInteractions();

      const runFollow = async () => {
        while (!cancelled) {
          activeAbort = new AbortController();
          if (!isActivelySynced()) {
            setConnState(attempt === 0 ? 'connecting' : 'reconnecting');
            setStatusNote(attempt === 0 ? '连接中...' : `重连中 (#${attempt})`);
          }
          try {
            await client.followSession(
              { sessionId: session.sessionId, maxMessages: 50, signal: activeAbort.signal },
              frame => {
                lastFrameAtRef.current = Date.now();
                if ((frame as { type?: string }).type === 'session/heartbeat') {
                  sseLive = true;
                  setConnState('live');
                  setStatusNote('实时同步');
                  setError('');
                  attempt = 0;
                  return;
                }
                const info = ingestFollowFrame(syncRef.current, frame);
                if (frame.type === 'snapshot' && !info.needsBackfill) {
                  initialHistorySettled = true;
                }
                if (info.needsBackfill) {
                  const shouldNotifyBackfill = initialHistorySettled;
                  const backfilled: SessionEventRecord[] = [];
                  void backfillFromCut(
                    syncRef.current,
                    params => client.messages({ sessionId: session.sessionId, ...params }),
                    {
                      throughSeq: info.throughSeq,
                      afterSeq: info.afterSeq,
                      onInserted: rec => backfilled.push(rec),
                    },
                  )
                    .then(() => {
                      initialHistorySettled = true;
                      if (!cancelled) {
                        flushUi();
                        if (shouldNotifyBackfill) {
                          for (const rec of backfilled) {
                            if (rec.event) notifyEventRecord({ type: 'event', event: rec.event });
                          }
                        }
                      }
                    })
                    .catch(() => {
                      if (!cancelled) {
                        flushUi();
                        setReconnectTick(n => n + 1);
                      }
                    });
                } else {
                  if (frame.type === 'assistant-stream') {
                    scheduleFlushUi();
                  } else {
                    flushUi();
                  }
                  if (frame.type === 'event' && frame.event && info.inserted) {
                    notifyEventRecord({ type: 'event', event: frame.event });
                  }
                }
                sseLive = true;
                setConnState('live');
                setStatusNote('实时同步');
                setError('');
                attempt = 0;
              },
            );
            if (!cancelled) {
              sseLive = false;
              attempt++;
              if (!isActivelySynced()) {
                setConnState('reconnecting');
                setStatusNote('流已断开，重连中...');
              }
              await new Promise(resolve => setTimeout(resolve, Math.min(8_000, 800 * attempt)));
            }
          } catch (err) {
            if (cancelled) break;
            sseLive = false;
            attempt++;
            if (!isActivelySynced()) {
              setConnState('reconnecting');
              const msg = err instanceof Error ? err.message : '连接断开';
              setStatusNote(attempt <= 2 ? '重连中...' : `已断开 · 点此重连`);
              if (attempt >= 3) setError(msg);
            }
            const delayMs = Math.min(15_000, 1000 * 2 ** Math.min(attempt, 4));
            await new Promise(resolve => setTimeout(resolve, delayMs));
          }
        }
      };
      void runFollow();
    });

    return () => {
      cancelled = true;
      interactionHandle.cancel();
      if (pollTimer) clearInterval(pollTimer);
      if (fallbackPollTimer) clearInterval(fallbackPollTimer);
      clearTimeout(loadingSafetyTimer);
      activeAbort?.abort();
    };
  }, [client, dedup, draftKey, flushUi, notificationSettings, profile.instanceId, reconnectTick, scheduleFlushUi, session.isDraft, session.sessionId]);

  const handleLoadOlder = async () => {
    if (loadingOlder || !hasMoreHistory) return;
    setLoadingOlder(true);
    try {
      await prependOlderPage(
        syncRef.current,
        params => client.messages({ sessionId: session.sessionId, ...params }),
        40,
      );
      flushUi();
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载历史失败');
    } finally {
      setLoadingOlder(false);
    }
  };

  const allSlashEntries = useMemo(() => {
    const cmdEntries: Array<CommandEntry & { kind: 'command' | 'skill' }> = commands.map(c => ({
      ...c,
      kind: 'command',
    }));
    const seen = new Set(cmdEntries.map(c => c.name.toLowerCase()));
    for (const s of skills) {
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
  }, [commands, skills]);

  const slashSuggestions = useMemo(
    () => filterSlashCommands(allSlashEntries, input) as Array<CommandEntry & { kind?: 'command' | 'skill' }>,
    [allSlashEntries, input],
  );

  const activeModelLabel = useMemo(() => {
    const target = activeModel ?? defaultModel;
    if (!target) return '模型';
    for (const p of providers) {
      const m = p.models.find(item => item.provider === target.provider && item.id === target.model);
      if (m) return m.name;
    }
    return target.model;
  }, [activeModel, defaultModel, providers]);

  const handleSelectModel = useCallback(
    async (next: ModelSelection | null) => {
      const target = next ?? defaultModel;
      if (!target) {
        modelSelectSeqRef.current += 1;
        setActiveModel(null);
        showToast('已恢复默认模型');
        return;
      }
      // Draft sessions do not exist on the host yet; store locally and apply via sendMessage on first send.
      if (session.isDraft) {
        modelSelectSeqRef.current += 1;
        setActiveModel(next === null ? null : target);
        const eff = formatEffortLabel(target.reasoningEffort);
        showToast(next === null ? '已恢复默认模型' : `已选择：${target.model}${eff ? ` · ${eff}` : ''}`);
        return;
      }
      const seq = ++modelSelectSeqRef.current;
      const prevModel = activeModel;
      setActiveModel(next === null ? null : target);
      try {
        const res = await client.selectModel({ sessionId: session.sessionId, ...target });
        if (modelSelectSeqRef.current !== seq) return;
        const merged: ModelSelection = {
          ...res.selected,
          ...(target.reasoningEffort ? { reasoningEffort: target.reasoningEffort } : {}),
        };
        setActiveModel(next === null ? null : merged);
        const eff = formatEffortLabel(merged.reasoningEffort);
        showToast(next === null ? '已恢复默认模型' : `已切换：${merged.model}${eff ? ` · ${eff}` : ''}`);
      } catch (err) {
        if (modelSelectSeqRef.current !== seq) return;
        setActiveModel(prevModel);
        const msg = err instanceof Error ? err.message : '切换模型失败';
        setError(msg);
        showToast(`切换失败：${msg}`);
      }
    },
    [activeModel, client, defaultModel, session.isDraft, session.sessionId, showToast],
  );

  const handleRename = async (title: string) => {
    setShowRename(false);
    try {
      await client.renameSession({ sessionId: session.sessionId, title });
      setSession(prev => ({ ...prev, title }));
      showToast('已重命名');
    } catch (err) {
      setError(err instanceof Error ? err.message : '重命名失败');
    }
  };

  const handleFork = useCallback(async () => {
    try {
      const forked = await client.forkSession({ sessionId: session.sessionId });
      showToast('已创建分支');
      if (onOpenSession) {
        onOpenSession({ sessionId: forked.sessionId, cwd: session.cwd, running: false });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建分支失败');
    }
  }, [client, onOpenSession, session.cwd, session.sessionId, showToast]);

  const handleCopyText = useCallback(
    (text: string, label: string) => {
      void Clipboard.setStringAsync(text);
      showToast(label);
    },
    [showToast],
  );

  const handleBookmarkText = useCallback(
    (text: string) => {
      onBookmarkMessage(getSessionTitle(session), text);
      showToast('已收藏');
    },
    [onBookmarkMessage, session, showToast],
  );

  const handleToggleThinking = useCallback((id: string) => {
    setExpandedThinking(prev => ({ ...prev, [id]: !prev[id] }));
  }, []);

  const handleToggleTool = useCallback((id: string) => {
    setExpandedTools(prev => ({ ...prev, [id]: !prev[id] }));
  }, []);

  const handleSelectSlash = useCallback(
    (name: string) => {
      setInput(`/${name} `);
    },
    [],
  );

  const normalizeImageMime = (mime?: string | null): ImageAttachment['mediaType'] => {
    if (mime === 'image/png' || mime === 'image/webp' || mime === 'image/gif') return mime;
    return 'image/jpeg';
  };

  const handleTakePhoto = useCallback(async () => {
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) {
        setError('需要相机权限才能拍照');
        return;
      }
      const res = await ImagePicker.launchCameraAsync({
        mediaTypes: ['images'],
        base64: true,
        quality: originalImage ? 1 : 0.72,
      });
      if (res.canceled || !res.assets?.length) return;
      const asset = res.assets[0];
      if (!asset.base64) {
        setError('读取照片数据失败');
        return;
      }
      setAttachments(prev => [
        ...prev.slice(0, 3),
        {
          uri: asset.uri,
          mediaType: normalizeImageMime(asset.mimeType),
          data: asset.base64!,
          name: asset.fileName || `photo-${Date.now()}.jpg`,
        },
      ]);
      showToast('已添加照片');
    } catch (err) {
      setError(err instanceof Error ? err.message : '拍照失败');
    }
  }, [originalImage, showToast]);

  const handlePickMedia = useCallback(async () => {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        setError('需要相册权限才能选择图片');
        return;
      }
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        base64: true,
        allowsMultipleSelection: true,
        selectionLimit: 4,
        quality: originalImage ? 1 : 0.72,
      });
      if (res.canceled || !res.assets?.length) return;
      const added: ImageAttachment[] = [];
      for (const asset of res.assets) {
        if (!asset.base64) continue;
        added.push({
          uri: asset.uri,
          mediaType: normalizeImageMime(asset.mimeType),
          data: asset.base64,
          name: asset.fileName || `image-${Date.now()}.jpg`,
        });
      }
      if (added.length > 0) {
        setAttachments(prev => [...prev, ...added].slice(0, 4));
        showToast(`已添加 ${added.length} 张图片`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '选择图片失败');
    }
  }, [originalImage, showToast]);

  const handlePickFile = useCallback(async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true });
      if (res.canceled || !res.assets?.length) return;
      const asset = res.assets[0];
      if (!session.cwd) {
        setError('当前会话没有工作区目录，无法上传文件');
        return;
      }
      setUploadingFile(true);
      const response = await fetch(asset.uri);
      const blob = await response.blob();
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          const raw = typeof reader.result === 'string' ? reader.result : '';
          const idx = raw.indexOf(',');
          resolve(idx >= 0 ? raw.slice(idx + 1) : raw);
        };
        reader.onerror = () => reject(new Error('读取文件失败'));
        reader.readAsDataURL(blob);
      });
      const uploaded = await client.uploadFile({
        cwd: session.cwd,
        name: asset.name || `file-${Date.now()}`,
        dataBase64: base64,
      });
      setInput(prev => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}@${uploaded.relativePath} `);
      showToast(`已上传：${asset.name}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '上传文件失败');
    } finally {
      setUploadingFile(false);
    }
  }, [client, session.cwd, showToast]);

  const handleArchive = async () => {
    try {
      await client.archiveSession(session.sessionId, true);
      showToast('已归档');
      onBack();
    } catch (err) {
      setError(err instanceof Error ? err.message : '归档失败');
    }
  };

  const pendingRequestRef = useRef<{ draftKey: string; text: string; requestId: string } | null>(null);

  const handleSend = async () => {
    const text = input.trim();
    const pendingImages = attachments;
    if ((!text && pendingImages.length === 0) || sending) return;
    setSending(true);
    sendingRef.current = true;
    setError('');
    setTurnHasError(false);
    setTurnCompletedRecent(false);
    const optimisticId = `optimistic:${Date.now()}`;
    const previewText = text || `[图片 × ${pendingImages.length}]`;
    const reuseRequest =
      pendingRequestRef.current &&
      pendingRequestRef.current.draftKey === draftKey &&
      pendingRequestRef.current.text === text;
    const requestId = reuseRequest ? pendingRequestRef.current!.requestId : generateUuid();
    pendingRequestRef.current = { draftKey, text, requestId };
    if (!text.startsWith('/')) {
      const optEntry = { id: optimisticId, text: previewText, timestamp: Date.now() };
      pendingOptimisticRef.current = [...pendingOptimisticRef.current, optEntry];
      setMessages(prev => [...prev, { id: optimisticId, role: 'user', text: previewText, timestamp: optEntry.timestamp }]);
      turnActiveRef.current = true;
      setTurnStartedAt(Date.now());
      setTurnActivity({ active: true, phase: 'sending', label: '正在发送…' });
    }
    setInput('');
    setAttachments([]);
    void saveDraft(draftKey, '').catch(() => {});
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
    try {
      let targetSessionId = session.sessionId;
      // Materialize local draft session on first send (1:1 desktop DSH behavior).
      if (session.isDraft) {
        const created = await client.createSession({
          ...(session.workspaceId ? { workspaceId: session.workspaceId } : session.cwd ? { cwd: session.cwd } : {}),
          ...(selectedPresetId ? { agentPreset: selectedPresetId } : {}),
        });
        targetSessionId = created.sessionId;
        const materialized: SessionSummary = {
          sessionId: created.sessionId,
          cwd: created.cwd ?? session.cwd,
          workspaceId: session.workspaceId,
          agentPreset: created.agentPreset ?? selectedPresetId,
          updatedAt: Date.now(),
          running: true,
          blank: false,
        };
        setSession(materialized);
        onMaterializeDraft?.(materialized);
      }

      const res = await client.sendMessage({
        sessionId: targetSessionId,
        text,
        ...(pendingImages.length > 0
          ? {
              images: pendingImages.map(img => ({
                mediaType: img.mediaType,
                data: img.data,
                ...(img.name ? { name: img.name } : {}),
              })),
            }
          : {}),
        mode: preferences.defaultSendMode,
        requestId,
        clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        ...(activeModel ? { modelSelection: activeModel } : {}),
      });
      pendingRequestRef.current = null;
      if (res.kind === 'command') {
        showToast(`命令已执行 (${res.commandId || 'ok'})`);
        turnActiveRef.current = false;
        setTurnActivity({ active: false, phase: 'thinking', label: '' });
      } else {
        setTurnActivity({ active: true, phase: 'thinking', label: '思考中' });
      }
    } catch (err) {
      pendingOptimisticRef.current = pendingOptimisticRef.current.filter(o => o.id !== optimisticId);
      setMessages(prev => prev.filter(m => m.id !== optimisticId));
      turnActiveRef.current = false;
      setTurnHasError(true);
      setTurnActivity({ active: false, phase: 'thinking', label: '' });
      setInput(text);
      setAttachments(pendingImages);
      void saveDraft(draftKey, text).catch(() => {});
      setError(err instanceof Error ? err.message : '发送失败');
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const handleStop = async () => {
    try {
      await client.stopSession(session.sessionId);
      showToast('已请求停止');
    } catch (err) {
      setError(err instanceof Error ? err.message : '停止失败');
    }
  };

  const handleApproval = async (interactionId: string, outcome: 'allowed-once' | 'rejected') => {
    try {
      await client.respondApproval({ sessionId: session.sessionId, interactionId, outcome });
      setInteractions(prev => prev.filter(item => item.interactionId !== interactionId));
      showToast(outcome === 'allowed-once' ? '已允许' : '已拒绝');
    } catch (err) {
      setError(err instanceof Error ? err.message : '审批回复失败');
    }
  };

  const toggleQuestionOption = (interactionId: string, questionId: string, label: string, multiSelect?: boolean) => {
    setSelectedAnswers(prev => {
      const forInteraction = prev[interactionId] ?? {};
      const current = forInteraction[questionId] ?? [];
      let next: string[];
      if (multiSelect) {
        next = current.includes(label) ? current.filter(x => x !== label) : [...current, label];
      } else {
        next = current.includes(label) ? [] : [label];
      }
      return {
        ...prev,
        [interactionId]: { ...forInteraction, [questionId]: next },
      };
    });
  };

  const handleQuestionSubmit = async (interaction: PendingInteraction) => {
    const questions = interaction.questions || [];
    if (!questions.length) return;
    const forInteraction = selectedAnswers[interaction.interactionId] ?? {};
    const answers: QuestionAnswerEntry[] = questions.map(q => {
      const custom = customAnswers[`${interaction.interactionId}:${q.id}`]?.trim();
      return {
        id: q.id,
        selected: forInteraction[q.id] ?? [],
        ...(custom ? { custom } : {}),
      };
    });
    const unanswered = answers.some(a => a.selected.length === 0 && !a.custom);
    if (unanswered) {
      setError('请先选择或填写每个问题的回答再提交');
      return;
    }
    setError('');
    try {
      await client.respondQuestion({
        sessionId: session.sessionId,
        interactionId: interaction.interactionId,
        answers,
      });
      setInteractions(prev => prev.filter(item => item.interactionId !== interaction.interactionId));
      showToast('已提交回答');
    } catch (err) {
      setError(err instanceof Error ? err.message : '回答提交失败');
    }
  };

  const menuActions: SheetAction[] = useMemo(
    () => [
      { label: '搜索消息', icon: 'MagnifyingGlassSearch', onPress: () => setShowSearch(prev => !prev) },
      ...(session.cwd
        ? [{ label: '工作区文件', icon: 'FolderOpen' as const, onPress: onOpenFiles }]
        : []),
      { label: '打开远程终端', icon: 'Terminal', onPress: onOpenTerminal },
      { label: '重命名会话', icon: 'Edit', onPress: () => setShowRename(true) },
      { label: '创建分支 (Fork)', icon: 'Branch', onPress: () => void handleFork() },
      {
        label: '复制会话 ID',
        icon: 'Copy',
        onPress: () => {
          void Clipboard.setStringAsync(session.sessionId);
          showToast('已复制会话 ID');
        },
      },
      { label: '归档会话', icon: 'Archive', destructive: true, onPress: () => void handleArchive() },
    ],
    [handleFork, onOpenFiles, onOpenTerminal, session.cwd, session.sessionId, showToast],
  );

  const displayedMessages = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!showSearch || !q) return messages;
    return messages.filter(m =>
      `${m.text} ${m.thinking || ''} ${m.toolName || ''}`.toLowerCase().includes(q),
    );
  }, [messages, searchQuery, showSearch]);

  // Inverted FlatList anchors index 0 at the exact visual bottom with 0ms jump on cold start.
  const reversedMessages = useMemo(() => [...displayedMessages].reverse(), [displayedMessages]);

  const handleForkSync = useCallback(() => {
    void handleFork();
  }, [handleFork]);

  const renderMessageItem = useCallback(
    ({ item }: { item: ChatDisplayMessage }) => (
      <MessageRow
        item={item}
        theme={theme}
        fontSize={fontSize}
        thinkingOpen={Boolean(expandedThinking[item.id])}
        toolExpanded={Boolean(expandedTools[item.id])}
        onCopy={handleCopyText}
        onFork={handleForkSync}
        onToggleThinking={handleToggleThinking}
        onToggleTool={handleToggleTool}
      />
    ),
    [
      expandedThinking,
      expandedTools,
      fontSize,
      handleCopyText,
      handleForkSync,
      handleToggleThinking,
      handleToggleTool,
      theme,
    ],
  );

  const handleListScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const isAway = e.nativeEvent.contentOffset.y > 220;
    if (isAway !== awayFromBottomRef.current) {
      awayFromBottomRef.current = isAway;
      setShowScrollBottom(isAway);
    }
  }, []);

  const handleScrollToBottom = useCallback(() => {
    awayFromBottomRef.current = false;
    setShowScrollBottom(false);
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
  }, []);

  const headerStatusKind = useMemo(
    () =>
      resolveSessionStatus({
        hasPendingInput: interactions.length > 0,
        hasError: turnHasError,
        running: turnActivity.active || messages.some(m => m.streaming),
        completedRecently: turnCompletedRecent,
      }),
    [interactions.length, messages, turnActivity.active, turnCompletedRecent, turnHasError],
  );

  const preset = getSessionPreset(session);
  const folder = pathBasename(session.cwd);
  const chatParallaxStyle = useAnimatedStyle(() => ({
    transform: [
      {
        translateX: interpolate(
          drawerProgress.value,
          [0, 1],
          [0, Math.round(DRAWER_WIDTH * 0.16)],
          Extrapolation.CLAMP,
        ),
      },
    ],
  }));
  const contentFadeStyle = useAnimatedStyle(() => ({
    opacity: contentOpacity.value,
    transform: [{ translateY: interpolate(contentOpacity.value, [0, 1], [6, 0], Extrapolation.CLAMP) }],
  }));
  const floatingBg = theme.mode === 'dark' ? 'rgba(29,29,31,0.82)' : 'rgba(255,255,255,0.86)';

  return (
    <GestureDetector gesture={drawerPan}>
      <View
        style={[styles.container, { backgroundColor: theme.bg }]}
        onLayout={e => {
          const w = e.nativeEvent.layout.width;
          if (w > 0) screenWidthSV.value = w;
        }}
      >
        <Animated.View style={[styles.container, chatParallaxStyle]}>
        <KeyboardAvoidingView
          style={[styles.container, { backgroundColor: theme.bg }]}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          {/* Seamless edge-to-edge top mask (no hard divider, generous 48dp+ touch targets) */}
          <View
            style={[
              styles.floatingTopBar,
              {
                paddingTop: insets.top + 4,
                backgroundColor: theme.bg,
              },
            ]}
          >
            <TouchableOpacity
              accessibilityLabel="打开侧栏"
              style={styles.floatingIconHit}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              onPress={openDrawer}
              activeOpacity={0.65}
            >
              <DshIcon name="SidebarMenuMobile" size={23} color={theme.text} />
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.floatingTitleWrap}
              onPress={() => setReconnectTick(t => t + 1)}
              activeOpacity={0.65}
            >
              <StatusDot kind={headerStatusKind} theme={theme} size={7.5} />
              <Text style={[styles.headerTitle, { color: theme.text }]} numberOfLines={1}>
                {session.title?.trim()
                  ? session.title.trim()
                  : `${folder || '新对话'} · ${profile.label}`}
              </Text>
              {connState !== 'live' && !turnActivity.active && !messages.some(m => m.streaming) ? (
                <View style={[styles.connChip, { backgroundColor: theme.surfaceAlt, borderColor: theme.divider }]}>
                  <Text style={{ color: theme.textMuted, fontSize: 10.5, fontWeight: '600' }}>
                    {connState === 'connecting' ? '连接中' : '重连中'}
                  </Text>
                </View>
              ) : null}
            </TouchableOpacity>
            <Pressable
              accessibilityLabel="这一页的操作"
              style={({ pressed }) => [styles.floatingIconHit, pressed && { opacity: 0.55 }]}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              onPress={toggleMenu}
            >
              <DshIcon
                name="DotsHorizontalMoreMenu"
                size={23}
                color={theme.text}
              />
            </Pressable>
          </View>

      {showSearch ? (
        <View style={[styles.errorBar, { backgroundColor: theme.surface, borderBottomColor: theme.divider, borderBottomWidth: StyleSheet.hairlineWidth }]}>
          <TextInput
            style={[styles.customReply, { flex: 1, marginTop: 0, borderColor: theme.border, color: theme.text, backgroundColor: theme.bg }]}
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder="搜索当前对话内容..."
            placeholderTextColor={theme.textMuted}
            autoFocus
          />
          <Text style={{ color: theme.textMuted, fontSize: 11.5 }}>{displayedMessages.length} 条</Text>
          <TouchableOpacity
            onPress={() => {
              setSearchQuery('');
              setShowSearch(false);
            }}
          >
            <Text style={{ color: theme.accent, fontSize: 13 }}>关闭</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {error ? (
        <TouchableOpacity
          style={[styles.errorBar, { backgroundColor: theme.dangerSoft }]}
          onPress={() => setError('')}
        >
          <Text style={{ color: theme.danger, fontSize: 12, flex: 1 }}>{error}</Text>
          <Text style={{ color: theme.danger, fontSize: 12, fontWeight: '700' }}>✕</Text>
        </TouchableOpacity>
      ) : null}

      {toast ? (
        <View
          pointerEvents="none"
          style={[styles.toastBar, { top: insets.top + 56, backgroundColor: theme.elevated, borderColor: theme.border }]}
        >
          <Text style={{ color: theme.text, fontSize: 12.5 }}>{toast}</Text>
        </View>
      ) : null}

      {/* Message List (Inverted: 0ms instant bottom-anchoring on cold start & session switch) */}
      {!session.isDraft && historyLoading && reversedMessages.length === 0 ? (
        <ChatSkeleton theme={theme} paddingTop={insets.top + 58} />
      ) : reversedMessages.length === 0 ? (
        <Animated.View style={[styles.emptyWrap, { flex: 1, paddingTop: insets.top + 58 }, contentFadeStyle]}>
          <Image
            source={require('../../assets/icon.png')}
            style={styles.brandLogoLg}
            resizeMode="cover"
          />
          <Text style={{ color: theme.text, fontSize: 22, fontWeight: '700', marginBottom: 8 }}>
            探索未至之境
          </Text>
          <View style={styles.emptyChips}>
            {folder ? (
              <View style={[styles.infoPill, { backgroundColor: theme.surfaceAlt, flexDirection: 'row', alignItems: 'center', gap: 5 }]}>
                <DshIcon name="Folder" size={13} color={theme.textSecondary} />
                <Text style={{ color: theme.textSecondary, fontSize: 12 }}>{folder}</Text>
              </View>
            ) : null}
            {!session.isDraft && preset ? (
              <View style={[styles.infoPill, { backgroundColor: theme.accentSoft }]}>
                <Text style={{ color: theme.accent, fontSize: 12 }}>{preset}</Text>
              </View>
            ) : null}
          </View>
          {session.isDraft && agentPresets.length > 0 ? (
            <View style={styles.presetSection}>
              <Text style={{ color: theme.textMuted, fontSize: 11.5, fontWeight: '600', marginBottom: 8 }}>
                选择会话预设
              </Text>
              <View style={styles.emptyChips}>
                {agentPresets.map(p => {
                  const active = (selectedPresetId ?? '') === p.id;
                  return (
                    <TouchableOpacity
                      key={p.id}
                      accessibilityLabel={`预设 ${p.name || p.id}`}
                      style={[
                        styles.presetChip,
                        {
                          backgroundColor: active ? theme.accentSoft : theme.surface,
                          borderColor: active ? theme.accent : theme.border,
                        },
                      ]}
                      activeOpacity={0.7}
                      onPress={() => setSelectedPresetId(p.id)}
                    >
                      <Text
                        style={{
                          color: active ? theme.accent : theme.textSecondary,
                          fontSize: 12.5,
                          fontWeight: active ? '700' : '500',
                        }}
                      >
                        {p.name || p.id}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          ) : null}
          <Text style={{ color: theme.textMuted, fontSize: 13, textAlign: 'center', marginTop: 12 }}>
            发消息或创建任务，点 + 或输入 / 调用指令与 Skill
          </Text>
        </Animated.View>
      ) : (
        <Animated.View style={[styles.container, contentFadeStyle]}>
          <FlatList
            ref={listRef}
            inverted
            data={reversedMessages}
            keyExtractor={item => item.id}
            renderItem={renderMessageItem}
            contentContainerStyle={[styles.listContent, { paddingBottom: insets.top + 58 }]}
            initialNumToRender={12}
            maxToRenderPerBatch={8}
            windowSize={7}
            updateCellsBatchingPeriod={30}
            // Disable Android view clipping on inverted variable-height lists to stop phantom scroll jumps.
            removeClippedSubviews={false}
            maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
            onScroll={handleListScroll}
            scrollEventThrottle={16}
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
            ListHeaderComponent={
              <ChatActivityRow
                visible={turnActivity.active}
                phase={turnActivity.phase}
                label={turnActivity.label}
                startedAt={turnStartedAt}
                theme={theme}
              />
            }
            ListFooterComponent={
              hasMoreHistory ? (
                <TouchableOpacity
                  style={[styles.loadOlderBtn, { backgroundColor: theme.surface, borderColor: theme.border }]}
                  onPress={() => void handleLoadOlder()}
                  disabled={loadingOlder}
                >
                  {loadingOlder ? (
                    <ActivityIndicator size="small" color={theme.accent} />
                  ) : (
                    <Text style={{ color: theme.accent, fontSize: 12.5, fontWeight: '600' }}>加载更早消息</Text>
                  )}
                </TouchableOpacity>
              ) : null
            }
          />
          {showScrollBottom ? (
            <Pressable
              accessibilityLabel="回到最底部"
              onPress={handleScrollToBottom}
              style={({ pressed }) => [
                styles.scrollBottomFab,
                {
                  backgroundColor: theme.elevated,
                  borderColor: theme.border,
                  opacity: pressed ? 0.72 : 1,
                },
              ]}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <DshIcon name="ChevronDown" size={18} color={theme.text} />
            </Pressable>
          ) : null}
        </Animated.View>
      )}

      {/* Interaction Cards */}
      {interactions.map(item => (
        <View
          key={item.interactionId}
          style={[styles.interactionCard, { backgroundColor: theme.elevated, borderColor: theme.warning }]}
        >
          {item.kind === 'approval' ? (
            <>
              <Text style={{ color: theme.warning, fontWeight: '700', fontSize: 14 }}>
                需要审批：{item.toolName || '工具调用'}
              </Text>
              {item.reason ? (
                <Text style={{ color: theme.textSecondary, fontSize: 13, marginTop: 4 }}>{item.reason}</Text>
              ) : null}
              <View style={styles.interactionActions}>
                <TouchableOpacity
                  style={[styles.actionBtn, { backgroundColor: theme.dangerSoft, borderColor: theme.danger, borderWidth: 1 }]}
                  onPress={() => void handleApproval(item.interactionId, 'rejected')}
                >
                  <Text style={{ color: theme.danger, fontWeight: '700', fontSize: 13 }}>拒绝</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.actionBtn, { backgroundColor: theme.success }]}
                  onPress={() => void handleApproval(item.interactionId, 'allowed-once')}
                >
                  <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>允许一次</Text>
                </TouchableOpacity>
              </View>
            </>
          ) : (
            <>
              <Text style={{ color: theme.warning, fontWeight: '700', fontSize: 14, marginBottom: 4 }}>
                DSH 提问
              </Text>
              {(item.questions || []).map(q => {
                const picked = selectedAnswers[item.interactionId]?.[q.id] ?? [];
                return (
                  <View key={q.id} style={{ marginTop: 6 }}>
                    <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: '600' }}>
                      {q.question}
                      {q.multiSelect ? '（可多选）' : ''}
                    </Text>
                    {q.detail ? (
                      <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 2 }}>{q.detail}</Text>
                    ) : null}
                    <View style={styles.optionRow}>
                      {(q.options || []).map(opt => {
                        const isSelected = picked.includes(opt.label);
                        return (
                          <TouchableOpacity
                            key={opt.label}
                            style={[
                              styles.optionChip,
                              {
                                borderColor: isSelected ? theme.accent : theme.border,
                                backgroundColor: isSelected ? theme.accentSoft : theme.surface,
                              },
                            ]}
                            onPress={() =>
                              toggleQuestionOption(item.interactionId, q.id, opt.label, q.multiSelect)
                            }
                          >
                            <Text
                              style={{
                                color: isSelected ? theme.accent : theme.textSecondary,
                                fontSize: 12.5,
                                fontWeight: isSelected ? '700' : '500',
                              }}
                            >
                              {isSelected ? '✓ ' : ''}
                              {opt.label}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                    <TextInput
                      style={[
                        styles.customReply,
                        { borderColor: theme.border, color: theme.text, backgroundColor: theme.bg },
                      ]}
                      value={customAnswers[`${item.interactionId}:${q.id}`] || ''}
                      onChangeText={val =>
                        setCustomAnswers(prev => ({ ...prev, [`${item.interactionId}:${q.id}`]: val }))
                      }
                      placeholder="或输入自定义回答..."
                      placeholderTextColor={theme.textMuted}
                    />
                  </View>
                );
              })}
              <TouchableOpacity
                style={[styles.actionBtn, { backgroundColor: theme.accent, marginTop: 10, alignSelf: 'flex-end' }]}
                onPress={() => void handleQuestionSubmit(item)}
              >
                <Text style={{ color: theme.accentText, fontWeight: '700', fontSize: 13 }}>提交回答</Text>
              </TouchableOpacity>
            </>
          )}
        </View>
      ))}

      {/* Slash command + skill popup (full scrollable list, no 6-item cap) */}
      {slashSuggestions.length > 0 ? (
        <ScrollView
          style={[styles.slashMenu, { backgroundColor: theme.surface, borderTopColor: theme.border, maxHeight: 230 }]}
          keyboardShouldPersistTaps="handled"
        >
          {slashSuggestions.map((cmd, idx) => (
            <TouchableOpacity
              key={cmd.definitionId || `${cmd.name}:${idx}`}
              style={[styles.slashItem, { borderBottomColor: theme.divider }]}
              onPress={() => setInput(`/${cmd.name} `)}
            >
              <View style={{ marginRight: 6 }}>
                <DshIcon
                  name={cmd.kind === 'skill' ? 'Sparkles' : 'Terminal'}
                  size={15}
                  color={cmd.kind === 'skill' ? theme.accent : theme.textSecondary}
                />
              </View>
              <Text style={{ color: theme.accent, fontWeight: '700', fontSize: 13.5 }}>/{cmd.name}</Text>
              {cmd.kind === 'skill' ? (
                <Text
                  style={{
                    color: theme.accent,
                    backgroundColor: theme.accentSoft,
                    fontSize: 10.5,
                    fontWeight: '600',
                    paddingHorizontal: 5,
                    paddingVertical: 1,
                    borderRadius: 5,
                    marginLeft: 6,
                    overflow: 'hidden',
                  }}
                >
                  Skill
                </Text>
              ) : null}
              {cmd.description ? (
                <Text style={{ color: theme.textMuted, fontSize: 12, marginLeft: 8, flex: 1 }} numberOfLines={1}>
                  {cmd.description}
                </Text>
              ) : null}
            </TouchableOpacity>
          ))}
        </ScrollView>
      ) : null}

      {/* Floating Composer Card (Clean 1:1 AI-HUB) */}
      <View style={[styles.composerOuter, { paddingBottom: Math.max(insets.bottom, 10) }]}>
        {attachments.length > 0 || uploadingFile ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.attachStrip}
          >
            {attachments.map((att, idx) => (
              <View key={`${att.uri}:${idx}`} style={[styles.attachThumbWrap, { borderColor: theme.border }]}>
                <Image source={{ uri: att.uri }} style={styles.attachThumb} />
                <TouchableOpacity
                  style={styles.attachRemoveBtn}
                  onPress={() => setAttachments(prev => prev.filter((_, i) => i !== idx))}
                >
                  <DshIcon name="CloseBold" size={11} color="#FFFFFF" />
                </TouchableOpacity>
              </View>
            ))}
            {uploadingFile ? (
              <View style={[styles.attachUploading, { backgroundColor: theme.surfaceAlt }]}>
                <ActivityIndicator size="small" color={theme.accent} />
                <Text style={{ color: theme.textMuted, fontSize: 11.5, marginLeft: 6 }}>上传中...</Text>
              </View>
            ) : null}
          </ScrollView>
        ) : null}
        <View style={[styles.composerCard, { backgroundColor: theme.elevated, borderColor: theme.border }]}>
          <TextInput
            style={[styles.composerInput, { color: theme.text }]}
            value={input}
            onChangeText={handleInputChange}
            multiline
            placeholder="发消息或创建任务，/ 调用指令，@ 文件或对话"
            placeholderTextColor={theme.placeholder}
          />
          <View style={styles.composerFooter}>
            <Pressable
              accessibilityLabel="命令"
              style={({ pressed }) => [
                styles.plusCircleBtn,
                { backgroundColor: theme.surfaceAlt },
                pressed && { opacity: 0.58 },
              ]}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              onPress={toggleCommandPanel}
            >
              <DshIcon name="PlusComposer" size={20} color={theme.text} />
            </Pressable>

            <Pressable
              accessibilityLabel="选择模型"
              style={({ pressed }) => [
                styles.modelPill,
                { backgroundColor: theme.surfaceAlt },
                pressed && { opacity: 0.65 },
              ]}
              hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
              onPress={openModelPicker}
            >
              <Text
                style={[styles.modelPillName, { color: theme.text }]}
                numberOfLines={1}
                ellipsizeMode="middle"
              >
                {activeModel
                  ? `${activeModel.provider}/${activeModel.model}`
                  : defaultModel
                    ? `${defaultModel.provider}/${defaultModel.model}`
                    : activeModelLabel}
              </Text>
              {(activeModel?.reasoningEffort || defaultModel?.reasoningEffort) ? (
                <Text
                  style={{
                    color: getEffortColor(
                      activeModel?.reasoningEffort || defaultModel?.reasoningEffort,
                      theme.accent,
                    ),
                    fontSize: 13,
                    fontWeight: '700',
                    marginLeft: 6,
                  }}
                >
                  {formatEffortLabel(activeModel?.reasoningEffort || defaultModel?.reasoningEffort)}
                </Text>
              ) : null}
              <View style={{ marginLeft: 4 }}>
                <DshIcon
                  name="ChevronDown"
                  size={14}
                  color={theme.textMuted}
                />
              </View>
            </Pressable>

            {messages.some(m => m.streaming) ? (
              <TouchableOpacity
                accessibilityLabel="停止生成"
                style={[styles.ctrlBtn, { backgroundColor: theme.danger }]}
                onPress={() => void handleStop()}
              >
                <DshIcon name="Stop" size={16} color="#FFFFFF" />
              </TouchableOpacity>
            ) : (
              <TouchableOpacity
                accessibilityLabel="发送"
                style={[
                  styles.ctrlBtn,
                  {
                    backgroundColor: theme.accent,
                    opacity: sending || (!input.trim() && attachments.length === 0) ? 0.45 : 1,
                  },
                ]}
                onPress={() => void handleSend()}
                disabled={sending || (!input.trim() && attachments.length === 0)}
              >
                {sending ? (
                  <ActivityIndicator size="small" color={theme.accentText} />
                ) : (
                  <DshIcon name="ArrowUp" size={19} color={theme.accentText} />
                )}
              </TouchableOpacity>
            )}
          </View>
        </View>
      </View>

        </KeyboardAvoidingView>
      </Animated.View>

      <CommandPanel
        ref={cmdRef}
        theme={theme}
        commands={commands}
        skills={skills}
        originalImage={originalImage}
        onToggleOriginalImage={setOriginalImage}
        onTakePhoto={() => void handleTakePhoto()}
        onPickMedia={() => void handlePickMedia()}
        onPickFile={() => void handlePickFile()}
        onSelectSlash={handleSelectSlash}
        onVisibilityChange={onCmdVisibilityChange}
      />

      <ModelPickerModal
        ref={modelRef}
        theme={theme}
        providers={providers}
        selected={activeModel}
        defaultSelection={defaultModel}
        onSelect={next => void handleSelectModel(next)}
        onVisibilityChange={onModelVisibilityChange}
      />

      <AnchoredMenu
        ref={menuRef}
        actions={menuActions}
        theme={theme}
        onVisibilityChange={onMenuVisibilityChange}
      />

      <DrawerModal
        open={showDrawer}
        progress={drawerProgress}
        theme={theme}
        activeProfile={profile}
        profiles={profiles}
        allCaches={drawerCaches}
        currentSessionId={session.sessionId}
        client={client}
        cache={drawerCache}
        onRefreshCache={onRefreshDrawer}
        onRefreshHost={onRefreshHostDrawer}
        onReorderHosts={onReorderHosts}
        hostDragActiveSV={hostDragActiveSV}
        onSelectSession={next => onOpenSession?.(next)}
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
        onClose={() => setShowRename(false)}
      />

      <ActionSheetModal
        visible={Boolean(bubbleMenuText)}
        title="消息操作"
        actions={
          bubbleMenuText
            ? [
                {
                  label: '复制全文',
                  onPress: () => {
                    void Clipboard.setStringAsync(bubbleMenuText);
                    showToast('已复制回复');
                  },
                },
              ]
            : []
        }
        theme={theme}
        onClose={() => setBubbleMenuText(null)}
      />
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  edgeSwipeStrip: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    width: 24,
    zIndex: 15,
  },
  floatingTopBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 8,
    paddingBottom: 4,
    gap: 6,
  },
  floatingIconHit: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  floatingTitleWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 8,
  },
  headerTitle: { fontSize: 17.5, fontWeight: '700', textAlign: 'center', flexShrink: 1 },
  statusDot: { width: 7, height: 7, borderRadius: 3.5 },
  connChip: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 9,
    paddingHorizontal: 6,
    paddingVertical: 1.5,
  },
  scrollBottomFab: {
    position: 'absolute',
    right: 16,
    bottom: 14,
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 18,
    elevation: 6,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.16,
    shadowRadius: 5,
  },
  errorBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 7,
    gap: 8,
  },
  toastBar: {
    position: 'absolute',
    top: 62,
    alignSelf: 'center',
    zIndex: 90,
    elevation: 90,
    borderWidth: 1,
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  listContent: { padding: 12, paddingBottom: 18 },
  loadOlderBtn: {
    alignSelf: 'center',
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 6,
    marginBottom: 12,
  },
  emptyWrap: { alignItems: 'center', justifyContent: 'center', marginTop: 92, paddingHorizontal: 28 },
  brandLogoLg: { width: 52, height: 52, borderRadius: 14, marginBottom: 14 },
  brandDotLg: { width: 12, height: 12, borderRadius: 6, marginBottom: 14 },
  emptyChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'center' },
  presetSection: { marginTop: 18, alignItems: 'center' },
  presetChip: {
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 13,
    paddingVertical: 6.5,
  },
  infoPill: { borderRadius: 12, paddingHorizontal: 11, paddingVertical: 5 },
  userMsgBlock: { alignSelf: 'flex-end', maxWidth: '84%', marginBottom: 10 },
  userBubble: {
    borderRadius: 18,
    borderBottomRightRadius: 6,
    paddingHorizontal: 15,
    paddingVertical: 10,
  },
  userActionRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 12,
    marginTop: 4,
    paddingRight: 4,
  },
  assistantBubble: {
    alignSelf: 'stretch',
    paddingHorizontal: 4,
    paddingVertical: 4,
    marginBottom: 14,
  },
  assistantActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginTop: 8,
    paddingLeft: 2,
  },
  msgActionBtn: { paddingVertical: 3, paddingHorizontal: 4 },
  thinkingBar: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 8,
  },
  thinkingBox: {
    borderLeftWidth: 2,
    paddingLeft: 9,
    paddingVertical: 4,
    marginBottom: 8,
    borderRadius: 4,
  },
  toolCard: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
    marginBottom: 8,
  },
  toolHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  toolBody: {
    fontFamily: 'monospace',
    fontSize: 11.5,
    lineHeight: 17,
    padding: 8,
    borderRadius: 7,
    marginTop: 7,
  },
  systemWrap: { alignItems: 'center', marginVertical: 8 },
  systemPill: { fontSize: 11.5, paddingHorizontal: 10, paddingVertical: 3, borderRadius: 10, overflow: 'hidden' },
  interactionCard: {
    marginHorizontal: 10,
    marginBottom: 6,
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
  },
  interactionActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 10 },
  actionBtn: { paddingHorizontal: 16, paddingVertical: 8, borderRadius: 9 },
  optionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 },
  optionChip: { borderWidth: 1, borderRadius: 14, paddingHorizontal: 11, paddingVertical: 5 },
  customReply: {
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 10,
    paddingVertical: 7,
    marginTop: 7,
    fontSize: 13,
  },
  slashMenu: { borderTopWidth: 1, paddingHorizontal: 12 },
  slashItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  composerOuter: { paddingHorizontal: 12, paddingTop: 4, paddingBottom: 10 },
  attachStrip: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingBottom: 8 },
  attachThumbWrap: {
    width: 56,
    height: 56,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    position: 'relative',
  },
  attachThumb: { width: 56, height: 56 },
  attachRemoveBtn: {
    position: 'absolute',
    top: 3,
    right: 3,
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: 'rgba(0,0,0,0.65)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  attachUploading: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
  },
  modePillRow: { flexDirection: 'row', marginBottom: 8, paddingLeft: 2 },
  modePill: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  composerCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 22,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 10,
  },
  composerInput: {
    maxHeight: 120,
    minHeight: 42,
    fontSize: 15.5,
    lineHeight: 22,
    paddingVertical: 2,
  },
  composerFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 10,
    gap: 8,
  },
  plusCircleBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modelPill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    height: 36,
    borderRadius: 18,
    paddingHorizontal: 12,
  },
  modelPillName: {
    flex: 1,
    fontSize: 13.5,
    fontWeight: '600',
  },
  ctrlBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
