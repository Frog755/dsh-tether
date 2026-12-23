import type { ThemeMode } from './core/types.ts';

export interface AppTheme {
  mode: ThemeMode;
  bg: string;
  surface: string;
  surfaceAlt: string;
  elevated: string;
  border: string;
  divider: string;
  menuBorder: string;
  menuHairline: string;
  menuItemText: string;
  text: string;
  textSecondary: string;
  textMuted: string;
  placeholder: string;
  primary: string;
  accent: string;
  accentSoft: string;
  accentText: string;
  badgeBg: string;
  badgeText: string;
  userBubble: string;
  userText: string;
  assistantBubble: string;
  danger: string;
  dangerSoft: string;
  warning: string;
  warningSoft: string;
  success: string;
  successSoft: string;
  codeBg: string;
  codeBorder: string;
  overlay: string;
  reasoningEffortLow: string;
  reasoningEffortHigh: string;
  reasoningEffortMax: string;
  reasoningEffortTextMax: string;
  reasoningEnergyStart: string;
  reasoningEnergyMid: string;
  reasoningEnergyHigh: string;
  reasoningEnergyEnd: string;
}

export const AIHUB_LAYOUT = {
  topBarHeight: 44,
  topBarHorizontalPadding: 14,
  topBarControlSize: 44,
  composerCardRadius: 20,
  menuCardRadius: 18,
} as const;

export const DARK_THEME: AppTheme = {
  mode: 'dark',
  bg: '#151517',
  surface: '#1D1D1F',
  surfaceAlt: '#252528',
  elevated: '#232327',
  border: 'rgba(255, 255, 255, 0.08)',
  divider: 'rgba(255, 255, 255, 0.07)',
  menuBorder: 'rgba(255, 255, 255, 0.12)',
  menuHairline: '#33353D',
  menuItemText: '#E8EAED',
  text: '#F9FAFB',
  textSecondary: '#ADB2B8',
  textMuted: '#81858C',
  placeholder: '#81858C',
  primary: '#4176E6',
  accent: '#679EFE',
  accentSoft: 'rgba(103, 158, 254, 0.14)',
  accentText: '#FFFFFF',
  badgeBg: '#1F3A52',
  badgeText: '#5AA9FF',
  userBubble: '#27282D',
  userText: '#F9FAFB',
  assistantBubble: 'transparent',
  danger: '#F25A5A',
  dangerSoft: 'rgba(242, 90, 90, 0.12)',
  warning: '#F59E0B',
  warningSoft: 'rgba(245, 158, 11, 0.16)',
  success: '#22C55E',
  successSoft: 'rgba(34, 197, 94, 0.14)',
  codeBg: '#1B1B1E',
  codeBorder: 'rgba(255, 255, 255, 0.08)',
  overlay: 'rgba(0, 0, 0, 0.50)',
  reasoningEffortLow: '#4D93F8',
  reasoningEffortHigh: '#9333EA',
  reasoningEffortMax: '#4C1D95',
  reasoningEffortTextMax: '#8B5CF6',
  reasoningEnergyStart: '#3B1178',
  reasoningEnergyMid: '#6D28D9',
  reasoningEnergyHigh: '#9333EA',
  reasoningEnergyEnd: '#C084FC',
};

export const LIGHT_THEME: AppTheme = {
  mode: 'light',
  bg: '#F7F7F8',
  surface: '#FFFFFF',
  surfaceAlt: '#F2F2F7',
  elevated: '#FFFFFF',
  border: 'rgba(17, 17, 17, 0.10)',
  divider: 'rgba(17, 17, 17, 0.08)',
  menuBorder: 'rgba(17, 17, 17, 0.12)',
  menuHairline: 'rgba(17, 17, 17, 0.14)',
  menuItemText: '#111111',
  text: '#111111',
  textSecondary: '#555555',
  textMuted: '#6B7078',
  placeholder: '#8B9098',
  primary: '#2F6FEB',
  accent: '#4D6BFE',
  accentSoft: 'rgba(77, 107, 254, 0.10)',
  accentText: '#FFFFFF',
  badgeBg: '#E4EDFD',
  badgeText: '#2563C7',
  userBubble: '#E4EDFD',
  userText: '#111111',
  assistantBubble: 'transparent',
  danger: '#C62828',
  dangerSoft: 'rgba(198, 40, 40, 0.10)',
  warning: '#B45309',
  warningSoft: 'rgba(180, 83, 9, 0.12)',
  success: '#1A7F37',
  successSoft: 'rgba(26, 127, 55, 0.12)',
  codeBg: '#F0F0F3',
  codeBorder: 'rgba(17, 17, 17, 0.08)',
  overlay: 'rgba(0, 0, 0, 0.45)',
  reasoningEffortLow: '#4D93F8',
  reasoningEffortHigh: '#9333EA',
  reasoningEffortMax: '#4C1D95',
  reasoningEffortTextMax: '#8B5CF6',
  reasoningEnergyStart: '#3B1178',
  reasoningEnergyMid: '#6D28D9',
  reasoningEnergyHigh: '#9333EA',
  reasoningEnergyEnd: '#C084FC',
};

export function getTheme(mode: ThemeMode): AppTheme {
  return mode === 'light' ? LIGHT_THEME : DARK_THEME;
}
