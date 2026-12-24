import type { NotificationSettings, PendingInteraction, SessionEventRecord, SessionSummary } from './types.ts';

export type NotificationCategory = 'turn-end' | 'goal-complete' | 'approval' | 'question' | 'test';

/**
 * Versioned Android notification channel IDs.
 * Android caches a channel's importance/sound/vibration permanently once created,
 * so v2 channels ensure HIGH/MAX importance with heads-up banners & vibration.
 */
export const CHANNEL_EVENTS = 'tether-events-v2';
export const CHANNEL_INTERACTIONS = 'tether-interactions-v2';
export const CHANNEL_MONITOR = 'tether-monitor';

export type NotificationChannelId = typeof CHANNEL_EVENTS | typeof CHANNEL_INTERACTIONS;

export interface NotificationDescriptor {
  category: NotificationCategory;
  title: string;
  body: string;
  channelId: NotificationChannelId;
  /** Deep-link payload — intentionally excludes credentials and raw session content. */
  data: {
    instanceId: string;
    sessionId: string;
    category: NotificationCategory;
    seq?: number;
    interactionId?: string;
  };
}

/**
 * Extract normalized turn-end status from both real DSH 0.2.2/0.3.0
 * (`ev.data.reason.kind`) and legacy/test (`ev.data.status`) shapes.
 */
export function extractTurnEndStatus(data?: Record<string, unknown>): string {
  if (!data || typeof data !== 'object') return 'completed';
  const reason = data.reason;
  if (reason && typeof reason === 'object' && typeof (reason as { kind?: unknown }).kind === 'string') {
    return (reason as { kind: string }).kind;
  }
  if (typeof reason === 'string' && reason.trim()) return reason.trim();
  if (typeof data.status === 'string' && data.status.trim()) return data.status.trim();
  return 'completed';
}

function isGoalCompletedEvent(data?: Record<string, unknown>): boolean {
  if (!data || typeof data !== 'object') return false;
  if (data.status === 'complete' || data.status === 'completed') return true;
  if (data.operation === 'complete') return true;
  const goal = data.goal;
  if (goal && typeof goal === 'object') {
    const gs = (goal as { status?: unknown }).status;
    if (gs === 'complete' || gs === 'completed') return true;
  }
  return false;
}

function formatStatusZh(status: string): string {
  switch (status.toLowerCase()) {
    case 'completed':
    case 'complete':
    case 'done':
    case 'ok':
    case 'success':
      return '已完成';
    case 'error':
    case 'failed':
      return '执行出错';
    case 'aborted':
    case 'stopped':
    case 'cancelled':
    case 'canceled':
      return '已停止';
    case 'interrupted':
      return '已中断';
    case 'blocked':
      return '已暂停';
    case 'max-tokens':
      return '已达输出上限';
    default:
      return '已结束';
  }
}

function formatTurnEndTitle(status: string): string {
  switch (status.toLowerCase()) {
    case 'error':
    case 'failed':
      return '任务执行出错';
    case 'aborted':
    case 'stopped':
    case 'cancelled':
    case 'canceled':
      return '任务已停止';
    case 'interrupted':
      return '任务已中断';
    case 'blocked':
      return '任务已暂停';
    case 'max-tokens':
      return '任务已达输出上限';
    default:
      return '任务已完成';
  }
}

/**
 * Classifies durable DSH events, pending interactions, and cross-session transitions
 * into sanitized local notification payloads and deduplicates repeated notifications
 * per `(instanceId, sessionId)` within a configurable window.
 */
export class NotificationDeduplicator {
  private readonly windowMs: number;
  private readonly lastSent = new Map<string, number>();
  private readonly lastCategory = new Map<string, NotificationCategory>();
  private readonly seenInteractionIds = new Set<string>();

  constructor(windowMs = 5_000) {
    this.windowMs = windowMs;
  }

  private accept(
    instanceId: string,
    sessionId: string,
    category: NotificationCategory,
    now: number,
  ): boolean {
    const key = `${instanceId}:${sessionId}`;
    const previous = this.lastSent.get(key);
    const prevCat = this.lastCategory.get(key);
    if (previous !== undefined && now - previous < this.windowMs) {
      // Allow urgent approval/question to break through a passive turn-end cooldown,
      // while still throttling rapid duplicate events of the same urgency class.
      const isUrgent = category === 'approval' || category === 'question';
      const prevWasUrgent = prevCat === 'approval' || prevCat === 'question';
      if (!isUrgent || prevWasUrgent) return false;
    }
    this.lastSent.set(key, now);
    this.lastCategory.set(key, category);
    return true;
  }

  evaluate(
    instanceId: string,
    sessionId: string,
    record: SessionEventRecord,
    settings: NotificationSettings,
    now = Date.now(),
    sessionTitle?: string,
  ): NotificationDescriptor | null {
    const ev = record.event;
    if (!ev) return null;

    const label = sessionTitle?.trim() || '当前会话';
    let category: NotificationCategory | null = null;
    let title = '';
    let body = '';
    let channelId: NotificationChannelId = CHANNEL_EVENTS;

    if (ev.type === 'turn/end' && settings.turnEnd) {
      const status = extractTurnEndStatus(ev.data);
      const zhStatus = formatStatusZh(status);
      category = 'turn-end';
      title = formatTurnEndTitle(status);
      body = `「${label}」${zhStatus}`;
    } else if (ev.type === 'goal/change' && settings.turnEnd && isGoalCompletedEvent(ev.data)) {
      category = 'goal-complete';
      title = '目标已完成';
      body = `「${label}」已完成当前目标`;
    } else if (ev.type === 'approval/asked' && settings.approval) {
      category = 'approval';
      channelId = CHANNEL_INTERACTIONS;
      title = '需要审批操作';
      const toolName = typeof ev.data?.toolName === 'string' && ev.data.toolName.trim() ? ev.data.toolName.trim() : '';
      body = toolName ? `「${label}」请求执行 ${toolName}` : `「${label}」等待你的允许或拒绝`;
    } else if (
      settings.question &&
      (ev.type === 'question/asked' || (ev.type === 'tool/call' && ev.data?.name === 'ask_user_question'))
    ) {
      category = 'question';
      channelId = CHANNEL_INTERACTIONS;
      title = '等待你回复';
      body = `「${label}」向你发起了提问`;
    }

    if (!category) return null;
    if (!this.accept(instanceId, sessionId, category, now)) return null;

    return {
      category,
      title,
      body,
      channelId,
      data: {
        instanceId,
        sessionId,
        category,
        ...(typeof ev.seq === 'number' ? { seq: ev.seq } : {}),
      },
    };
  }

  evaluateInteraction(
    instanceId: string,
    sessionId: string,
    interaction: PendingInteraction,
    settings: NotificationSettings,
    now = Date.now(),
    sessionTitle?: string,
  ): NotificationDescriptor | null {
    if (!interaction?.interactionId) return null;
    if (this.seenInteractionIds.has(interaction.interactionId)) return null;

    const label = sessionTitle?.trim() || '当前会话';
    if (interaction.kind === 'approval') {
      if (!settings.approval) return null;
      this.seenInteractionIds.add(interaction.interactionId);
      if (!this.accept(instanceId, sessionId, 'approval', now)) return null;
      const toolName = interaction.toolName?.trim() || '';
      return {
        category: 'approval',
        title: '需要审批操作',
        body: toolName ? `「${label}」请求执行 ${toolName}` : `「${label}」等待你的允许或拒绝`,
        channelId: CHANNEL_INTERACTIONS,
        data: {
          instanceId,
          sessionId,
          category: 'approval',
          interactionId: interaction.interactionId,
        },
      };
    }

    if (interaction.kind === 'question') {
      if (!settings.question) return null;
      this.seenInteractionIds.add(interaction.interactionId);
      if (!this.accept(instanceId, sessionId, 'question', now)) return null;
      return {
        category: 'question',
        title: '等待你回复',
        body: `「${label}」向你发起了提问`,
        channelId: CHANNEL_INTERACTIONS,
        data: {
          instanceId,
          sessionId,
          category: 'question',
          interactionId: interaction.interactionId,
        },
      };
    }

    return null;
  }

  evaluateSessionTransition(
    instanceId: string,
    session: SessionSummary,
    wasRunning: boolean,
    settings: NotificationSettings,
    now = Date.now(),
    sessionTitle?: string,
    hostLabel?: string,
  ): NotificationDescriptor | null {
    if (!settings.turnEnd) return null;
    if (!wasRunning || session.running) return null;
    if (!this.accept(instanceId, session.sessionId, 'turn-end', now)) return null;

    const label = sessionTitle?.trim() || session.title?.trim() || '会话';
    const hostSuffix = hostLabel?.trim() ? `（${hostLabel.trim()}）` : '';
    return {
      category: 'turn-end',
      title: '任务已完成',
      body: `「${label}」${hostSuffix}已完成`,
      channelId: CHANNEL_EVENTS,
      data: {
        instanceId,
        sessionId: session.sessionId,
        category: 'turn-end',
      },
    };
  }
}

export function buildTestNotification(): NotificationDescriptor {
  return {
    category: 'test',
    title: 'Tether 通知测试',
    body: '通知通道工作正常，可正常接收任务完成与审批提问提醒',
    channelId: CHANNEL_INTERACTIONS,
    data: {
      instanceId: '',
      sessionId: '',
      category: 'test',
    },
  };
}

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  turnEnd: true,
  approval: true,
  question: true,
  backgroundMonitor: false,
};
