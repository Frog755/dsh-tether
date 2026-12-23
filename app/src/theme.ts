import type { ThemeMode } from './core/types.ts';

export interface AppTheme {
  mode: ThemeMode;
  bg: string;
  surface: string;
  surfaceAlt: string;
  border: string;
  text: string;
  textMuted: string;
  accent: string;
  accentText: string;
  userBubble: string;
  userText: string;
  assistantBubble: string;
  danger: string;
  warning: string;
  success: string;
  codeBg: string;
}

export const DARK_THEME: AppTheme = {
  mode: 'dark',
  bg: '#0E1117',
  surface: '#161B22',
  surfaceAlt: '#1F2630',
  border: '#2D3542',
  text: '#E6EDF3',
  textMuted: '#8B949E',
  accent: '#4F8CFF',
  accentText: '#FFFFFF',
  userBubble: '#1D4ED8',
  userText: '#FFFFFF',
  assistantBubble: '#161B22',
  danger: '#EF4444',
  warning: '#F59E0B',
  success: '#22C55E',
  codeBg: '#0B0E14',
};

export const LIGHT_THEME: AppTheme = {
  mode: 'light',
  bg: '#F4F6F9',
  surface: '#FFFFFF',
  surfaceAlt: '#EBEEF3',
  border: '#D6DCE5',
  text: '#111827',
  textMuted: '#6B7280',
  accent: '#2563EB',
  accentText: '#FFFFFF',
  userBubble: '#2563EB',
  userText: '#FFFFFF',
  assistantBubble: '#FFFFFF',
  danger: '#DC2626',
  warning: '#D97706',
  success: '#16A34A',
  codeBg: '#F1F5F9',
};

export function getTheme(mode: ThemeMode): AppTheme {
  return mode === 'light' ? LIGHT_THEME : DARK_THEME;
}
