import type { NotificationSettings, SessionEventRecord } from './types.ts';

export type NotificationCategory = 'turn-end' | 'goal-complete' | 'approval' | 'question';

export interface NotificationDescriptor {
  category: NotificationCategory;
  title: string;
  body: string;
  channelId: 'dsh-events' | 'dsh-interactions';
  /** Deep-link payload — intentionally excludes credentials and raw session content. */
  data: {
    instanceId: string;
    sessionId: string;
    category: NotificationCategory;
    seq?: number;
  };
}

/**
 * Classifies durable DSH events into sanitized local notification payloads
 * and deduplicates repeated notifications per `(instanceId, sessionId)` within a 5s window.
 */
export class NotificationDeduplicator {
  private readonly windowMs: number;
  private readonly lastSent = new Map<string, number>();

  constructor(windowMs = 5_000) {
    this.windowMs = windowMs;
  }

  evaluate(
    instanceId: string,
    sessionId: string,
    record: SessionEventRecord,
    settings: NotificationSettings,
    now = Date.now(),
  ): NotificationDescriptor | null {
    const ev = record.event;
    if (!ev) return null;

    let category: NotificationCategory | null = null;
    let title = '';
    let body = '';
    let channelId: 'dsh-events' | 'dsh-interactions' = 'dsh-events';

    if (ev.type === 'turn/end' && settings.turnEnd) {
      const status = typeof ev.data?.status === 'string' ? ev.data.status : 'completed';
      category = 'turn-end';
      title = status === 'error' ? 'DSH 任务出错' : status === 'aborted' ? 'DSH 任务已中断' : 'DSH 任务已完成';
      body = `会话 ${sessionId.slice(0, 24)} 状态：${status}`;
    } else if (ev.type === 'goal/change' && settings.turnEnd && ev.data?.status === 'complete') {
      category = 'goal-complete';
      title = 'DSH 目标已完成';
      body = `会话 ${sessionId.slice(0, 24)} 已完成当前目标`;
    } else if (ev.type === 'approval/asked' && settings.approval) {
      category = 'approval';
      channelId = 'dsh-interactions';
      title = '需要审批操作';
      body = `会话 ${sessionId.slice(0, 24)} 等待你的允许或拒绝`;
    } else if (ev.type === 'question/asked' && settings.question) {
      category = 'question';
      channelId = 'dsh-interactions';
      title = 'DSH 向你提问';
      body = `会话 ${sessionId.slice(0, 24)} 等待你的回复`;
    }

    if (!category) return null;
    const key = `${instanceId}:${sessionId}`;
    const previous = this.lastSent.get(key);
    // High-priority approval/question always supersedes passive cooldown when needed,
    // while identical-session spam within 5s is suppressed.
    if (previous !== undefined && now - previous < this.windowMs) return null;
    this.lastSent.set(key, now);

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
}

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  turnEnd: true,
  approval: true,
  question: true,
  backgroundMonitor: false,
};
