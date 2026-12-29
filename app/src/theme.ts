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
  dangerText: string;
  warning: string;
  warningSoft: string;
  warningText: string;
  success: string;
  successSoft: string;
  successText: string;
  codeBg: string;
  codeBorder: string;
  overlay: string;
  reasoningEffortLow: string;
  reasoningEffortHigh: string;
  reasoningEffortMax: string;
  reasoningEffortTextMax: string;
}

export const AIHUB_LAYOUT = {
  topBarHeight: 44,
  topBarHorizontalPadding: 14,
  topBarControlSize: 48,
  composerCardRadius: 22,
  menuCardRadius: 16,
} as const;

export const UI = {
  space: [4, 8, 12, 16, 20, 24, 32] as const,
  radius: {
    small: 8,
    control: 12,
    card: 16,
    sheet: 22,
    pill: 999,
  },
  hit: 48,
  pagePadding: 16,
  headerHeight: 56,
  iconSize: 20,
  typography: {
    pageTitle: { fontSize: 18, lineHeight: 26, fontWeight: '700' as const },
    sectionTitle: { fontSize: 15, lineHeight: 22, fontWeight: '600' as const },
    body: { fontSize: 16, lineHeight: 25, fontWeight: '400' as const },
    input: { fontSize: 16, lineHeight: 24, fontWeight: '400' as const },
    menu: { fontSize: 15, lineHeight: 22, fontWeight: '500' as const },
    secondary: { fontSize: 13, lineHeight: 19, fontWeight: '400' as const },
    meta: { fontSize: 12, lineHeight: 17, fontWeight: '400' as const },
    code: { fontSize: 13, lineHeight: 20, fontWeight: '400' as const },
    primaryButton: { fontSize: 15, lineHeight: 22, fontWeight: '600' as const },
  },
  motion: {
    pressMs: 80,
    releaseMs: 120,
    menuEnterMs: 160,
    menuExitMs: 120,
    sheetEnterMs: 240,
    sheetExitMs: 180,
    statusMs: 140,
  },
} as const;

export const DARK_THEME: AppTheme = {
  mode: 'dark',
  bg: '#0C1019',
  surface: '#191F2E',
  surfaceAlt: '#2A3349',
  elevated: '#223047',
  border: '#313B51',
  divider: 'rgba(241, 243, 247, 0.08)',
  menuBorder: '#536887',
  menuHairline: '#34435A',
  menuItemText: '#F1F3F7',
  text: '#F1F3F7',
  textSecondary: '#BBC2CE',
  textMuted: '#B1BFD3',
  placeholder: '#A8B8CF',
  primary: '#4176E6',
  accent: '#ABC7FF',
  accentSoft: '#263F71',
  accentText: '#0F1422',
  badgeBg: '#1F2F52',
  badgeText: '#ABC7FF',
  userBubble: '#243959',
  userText: '#F1F3F7',
  assistantBubble: 'transparent',
  danger: '#FF8291',
  dangerSoft: 'rgba(255, 130, 145, 0.14)',
  dangerText: '#29090D',
  warning: '#FFC266',
  warningSoft: 'rgba(255, 194, 102, 0.16)',
  warningText: '#261700',
  success: '#50D9A0',
  successSoft: 'rgba(80, 217, 160, 0.14)',
  successText: '#0B2017',
  codeBg: '#161920',
  codeBorder: '#2D333E',
  overlay: 'rgba(0, 0, 0, 0.54)',
  reasoningEffortLow: '#60A5FA',
  reasoningEffortHigh: '#A855F7',
  reasoningEffortMax: '#6D28D9',
  reasoningEffortTextMax: '#C4B5FD',
};

export const LIGHT_THEME: AppTheme = {
  mode: 'light',
  bg: '#F1F4FA',
  surface: '#FFFFFF',
  surfaceAlt: '#E9EEF8',
  elevated: '#FFFFFF',
  border: '#DBE3F0',
  divider: 'rgba(23, 26, 33, 0.08)',
  menuBorder: '#D3DAE5',
  menuHairline: 'rgba(23, 26, 33, 0.10)',
  menuItemText: '#171A21',
  text: '#171A21',
  textSecondary: '#485260',
  textMuted: '#53637A',
  placeholder: '#52647B',
  primary: '#324FC6',
  accent: '#324FC6',
  accentSoft: '#E4EEFF',
  accentText: '#FFFFFF',
  badgeBg: '#E4EEFF',
  badgeText: '#2B47B8',
  userBubble: '#E4EEFF',
  userText: '#171A21',
  assistantBubble: 'transparent',
  danger: '#BD2939',
  dangerSoft: 'rgba(189, 41, 57, 0.10)',
  dangerText: '#FFFFFF',
  warning: '#965600',
  warningSoft: 'rgba(150, 86, 0, 0.12)',
  warningText: '#FFFFFF',
  success: '#08794D',
  successSoft: 'rgba(8, 121, 77, 0.12)',
  successText: '#FFFFFF',
  codeBg: '#EFF2F6',
  codeBorder: '#DBE3F0',
  overlay: 'rgba(15, 19, 28, 0.44)',
  reasoningEffortLow: '#3B82F6',
  reasoningEffortHigh: '#7C3AED',
  reasoningEffortMax: '#4C1D95',
  reasoningEffortTextMax: '#6D28D9',
};

export function getTheme(mode: ThemeMode): AppTheme {
  return mode === 'light' ? LIGHT_THEME : DARK_THEME;
}
