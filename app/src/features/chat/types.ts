import type { ChatDisplayMessage, ImageAttachment } from '../../core/types.ts';

export type DeliveryState = 'sending' | 'sent' | 'failed';

export interface OutgoingMessageItem {
  id: string;
  requestId: string;
  text: string;
  previewText: string;
  attachments: ImageAttachment[];
  attachmentSignature: string;
  timestamp: number;
  afterSeq?: number;
  deliveryState: DeliveryState;
  errorMessage?: string;
}

export type InteractionStatus = 'pending' | 'submitting' | 'resolved' | 'failed';

export interface InteractionCardState {
  status: InteractionStatus;
  submittingAction?: 'allowed-once' | 'rejected' | 'submit';
  error?: string;
}

export type ChatErrorChannel = 'network' | 'send' | 'action';

export interface ChatErrorState {
  network: string;
  send: string;
  action: string;
}

export type HistoryLoadState = 'idle' | 'loading' | 'loaded' | 'timeout' | 'error';

export type SyncPhase =
  | 'initializing'
  | 'backfilling'
  | 'live'
  | 'recovering'
  | 'incomplete'
  | 'offline';

export interface PendingBackfillRange {
  throughSeq: number;
  afterSeq: number;
}

export interface MessageInspectState {
  mode: 'select' | 'markdown';
  item: ChatDisplayMessage;
}

export interface DraftConflictState {
  failedId: string;
  text: string;
  attachments: ImageAttachment[];
}

export function buildAttachmentSignature(attachments: ImageAttachment[]): string {
  if (attachments.length === 0) return '';
  return attachments
    .map(att => `${att.mediaType}:${att.name ?? ''}:${att.data.length}:${att.data.slice(0, 24)}`)
    .join('|');
}
