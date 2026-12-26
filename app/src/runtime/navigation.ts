import type { ModelSelection, SessionSummary } from '../core/types.ts';
import type { AppRoute, NavigationReason } from './types.ts';

export interface NavigationState {
  route: AppRoute;
  stack: AppRoute[];
  reason: NavigationReason;
  draftSeq: number;
}

const MAX_STACK_DEPTH = 12;

/**
 * Unified draft session factory for both same-host and cross-host "+ 对话" actions.
 */
export function createDraftSession(cwd?: string, workspaceId?: string): SessionSummary {
  const scope = workspaceId || cwd || 'default';
  return {
    sessionId: `__draft__:${scope}`,
    cwd,
    workspaceId,
    isDraft: true,
    updatedAt: Date.now(),
    running: false,
    blank: true,
  };
}

/**
 * Filter out archived, blank, and subagent sessions so auto-selection and
 * notifications only consider real user-facing conversations.
 */
export function isActiveDisplaySession(
  session: SessionSummary,
  archivedSet: ReadonlySet<string>,
): boolean {
  if (!session || !session.sessionId) return false;
  if (archivedSet.has(session.sessionId)) return false;
  if (session.blank) return false;
  if (session.origin === 'subagent' || session.parentSessionId) return false;
  return true;
}

/**
 * Return the latest non-archived active session, or null if none exist.
 * Never falls back to an archived session when all sessions are archived.
 */
export function pickLatestActiveSession(
  sessions: readonly SessionSummary[],
  archivedIds: readonly string[],
): SessionSummary | null {
  const archived = new Set(archivedIds);
  for (const s of sessions) {
    if (isActiveDisplaySession(s, archived)) return s;
  }
  return null;
}

export function buildStableChatKey(instanceId: string, sessionId: string, draftSeq?: number): string {
  if (typeof draftSeq === 'number') {
    return `${instanceId}:${sessionId}#${draftSeq}`;
  }
  return `${instanceId}:${sessionId}`;
}

export function createInitialNavigationState(route: AppRoute = { name: 'pairing' }): NavigationState {
  return {
    route,
    stack: [],
    reason: 'bootstrap',
    draftSeq: 0,
  };
}

export type NavigationAction =
  | {
      type: 'RESET_ROOT';
      route: Extract<AppRoute, { name: 'pairing' | 'sessions' }>;
      reason: NavigationReason;
    }
  | {
      type: 'OPEN_CHAT';
      instanceId: string;
      session: SessionSummary;
      initialModel?: ModelSelection;
      reason: NavigationReason;
      forceNewDraftMount?: boolean;
    }
  | {
      type: 'MATERIALIZE_DRAFT';
      draftKey: string;
      instanceId: string;
      created: SessionSummary;
    }
  | {
      type: 'PUSH';
      route: AppRoute;
      reason?: NavigationReason;
    }
  | {
      type: 'GO_BACK';
      fallbackChat?: { instanceId: string; session: SessionSummary } | null;
      hasActiveHost?: boolean;
    };

function routesEquivalent(a: AppRoute, b: AppRoute): boolean {
  if (a.name !== b.name) return false;
  if (a.name === 'chat' && b.name === 'chat') {
    return a.instanceId === b.instanceId && a.session.sessionId === b.session.sessionId && a.chatKey === b.chatKey;
  }
  if ((a.name === 'terminal' && b.name === 'terminal') || (a.name === 'files' && b.name === 'files') || (a.name === 'git' && b.name === 'git')) {
    return a.instanceId === b.instanceId && a.session.sessionId === b.session.sessionId;
  }
  return true;
}

export function canNavigationGoBack(state: NavigationState, hasActiveHost: boolean): boolean {
  if (state.stack.length > 0) return true;
  if (
    state.route.name === 'settings' ||
    state.route.name === 'devices' ||
    state.route.name === 'terminal' ||
    state.route.name === 'git' ||
    state.route.name === 'files'
  ) {
    return true;
  }
  if (state.route.name === 'pairing' && hasActiveHost) return true;
  return false;
}

export function navigationReducer(state: NavigationState, action: NavigationAction): NavigationState {
  switch (action.type) {
    case 'RESET_ROOT': {
      return {
        ...state,
        route: action.route,
        stack: [],
        reason: action.reason,
      };
    }

    case 'OPEN_CHAT': {
      const { instanceId, session, initialModel, reason, forceNewDraftMount } = action;
      const isDraft = Boolean(session.isDraft);

      // Preserve existing mount key when already showing the exact same non-draft session
      // (or the exact same draft unless caller explicitly requested a fresh draft mount).
      if (
        state.route.name === 'chat' &&
        state.route.instanceId === instanceId &&
        state.route.session.sessionId === session.sessionId &&
        (!isDraft || !forceNewDraftMount)
      ) {
        return {
          ...state,
          route: {
            name: 'chat',
            instanceId,
            session: { ...state.route.session, ...session },
            initialModel: initialModel ?? state.route.initialModel,
            chatKey: state.route.chatKey,
          },
          stack: [],
          reason,
        };
      }

      if (isDraft) {
        const nextDraftSeq = state.draftSeq + 1;
        return {
          route: {
            name: 'chat',
            instanceId,
            session,
            initialModel,
            chatKey: buildStableChatKey(instanceId, session.sessionId, nextDraftSeq),
          },
          stack: [],
          reason,
          draftSeq: nextDraftSeq,
        };
      }

      return {
        ...state,
        route: {
          name: 'chat',
          instanceId,
          session,
          initialModel,
          chatKey: buildStableChatKey(instanceId, session.sessionId),
        },
        stack: [],
        reason,
      };
    }

    case 'MATERIALIZE_DRAFT': {
      // Critical invariant: keep the exact same `chatKey` when a draft materializes into
      // a real session so React does NOT unmount ChatScreen mid-send and lose the first request!
      if (
        state.route.name === 'chat' &&
        state.route.instanceId === action.instanceId &&
        state.route.chatKey === action.draftKey &&
        state.route.session.isDraft
      ) {
        return {
          ...state,
          route: {
            ...state.route,
            session: { ...action.created, isDraft: false },
            chatKey: state.route.chatKey,
          },
        };
      }
      // Also update any draft chat sitting on the navigation stack if user navigated away transiently.
      const updatedStack = state.stack.map(entry =>
        entry.name === 'chat' && entry.instanceId === action.instanceId && entry.chatKey === action.draftKey && entry.session.isDraft
          ? { ...entry, session: { ...action.created, isDraft: false }, chatKey: entry.chatKey }
          : entry,
      );
      return { ...state, stack: updatedStack };
    }

    case 'PUSH': {
      if (routesEquivalent(state.route, action.route)) return state;
      const nextStack = [...state.stack, state.route].slice(-MAX_STACK_DEPTH);
      return {
        ...state,
        route: action.route,
        stack: nextStack,
        reason: action.reason ?? 'user',
      };
    }

    case 'GO_BACK': {
      if (state.stack.length > 0) {
        const prevRoute = state.stack[state.stack.length - 1];
        return {
          ...state,
          route: prevRoute,
          stack: state.stack.slice(0, -1),
          reason: 'user',
        };
      }

      // Deterministic fallbacks when stack is empty (e.g., deep-linked sub-screen).
      const { route } = state;
      if (route.name === 'devices') {
        return { ...state, route: { name: 'settings' }, stack: [], reason: 'user' };
      }
      if (route.name === 'terminal' || route.name === 'files' || route.name === 'git') {
        return {
          ...state,
          route: {
            name: 'chat',
            instanceId: route.instanceId,
            session: route.session,
            chatKey: buildStableChatKey(route.instanceId, route.session.sessionId),
          },
          stack: [],
          reason: 'user',
        };
      }
      if (route.name === 'settings' || (route.name === 'pairing' && action.hasActiveHost)) {
        if (action.fallbackChat) {
          return {
            ...state,
            route: {
              name: 'chat',
              instanceId: action.fallbackChat.instanceId,
              session: action.fallbackChat.session,
              chatKey: buildStableChatKey(
                action.fallbackChat.instanceId,
                action.fallbackChat.session.sessionId,
              ),
            },
            stack: [],
            reason: 'user',
          };
        }
        return { ...state, route: { name: 'sessions' }, stack: [], reason: 'user' };
      }
      return state;
    }

    default:
      return state;
  }
}
