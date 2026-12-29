import React from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import type { AppPreferences, FontScalePreset, NotificationSettings, ThemeMode } from '../core/types.ts';
import type { McpPermissionLevel } from '../services/mcpNode.ts';
import type { AppTheme } from '../theme.ts';
import { DshIcon } from './DshIcon.tsx';
import type { DshIconName } from './dshIconsData.ts';

/** Unified icon size across all Settings screens and components (18 dp). */
export const SETTINGS_ICON_SIZE = 18;

export type SettingsGroupKey = 'device' | 'appearance' | 'chat' | 'notifications';
export type SettingsSubView = 'home' | 'advanced' | 'remoteMcp';

export interface SettingsBadge {
  label: string;
  bg: string;
  color: string;
}

export interface SettingsChoiceOption<T extends string> {
  value: T;
  label: string;
}

export const FONT_SCALE_SHORT_LABELS: Record<FontScalePreset, string> = {
  small: '小',
  standard: '标准',
  large: '大',
  xlarge: '特大',
};

export const SEND_MODE_SHORT_LABELS: Record<'queue' | 'steer', string> = {
  queue: '排队',
  steer: '引导',
};

export const SEND_MODE_DESCRIPTIONS: Record<'queue' | 'steer', string> = {
  queue: 'AI 回复期间发送的新消息会按顺序排队，当前回复结束后自动继续。',
  steer: 'AI 回复期间发送的新消息会立即作为引导注入当前任务。',
};

export const MCP_POLICY_SHORT_LABELS: Record<McpPermissionLevel, string> = {
  ALLOW: '允许',
  ASK: '询问',
  FORBID: '禁止',
};

export function getPreviousSubView(current: SettingsSubView): SettingsSubView | null {
  if (current === 'remoteMcp') return 'advanced';
  if (current === 'advanced') return 'home';
  return null;
}

export function buildDeviceSummary(
  activeLabel: string,
  profileCount: number,
  pingResult: { ok: boolean; latencyMs: number } | null,
): string {
  const hostName = activeLabel.trim() || '当前设备';
  const countPart = `共 ${profileCount} 台`;
  if (pingResult?.ok) {
    return `${hostName} · ${countPart} · ${pingResult.latencyMs} ms`;
  }
  return `${hostName} · ${countPart}`;
}

export function buildAppearanceSummary(themeMode: ThemeMode, fontScale: FontScalePreset): string {
  const modeLabel = themeMode === 'dark' ? '深色' : '浅色';
  const sizeLabel = FONT_SCALE_SHORT_LABELS[fontScale] ?? '标准';
  return `${modeLabel} · ${sizeLabel}字号`;
}

export function buildChatSummary(preferences: AppPreferences): string {
  const sendLabel = `${SEND_MODE_SHORT_LABELS[preferences.defaultSendMode] ?? '排队'}发送`;
  const flags: string[] = [sendLabel];
  if (preferences.restoreLastChat) flags.push('恢复上次');
  if (preferences.followReplies) flags.push('跟随回复');
  if (flags.length === 1) flags.push('手动滚动');
  return flags.join(' · ');
}

export function buildNotificationSummary(
  permissionOk: boolean | null,
  settings: NotificationSettings,
): string {
  if (permissionOk === false) {
    return '系统通知权限未开启，点击展开授权';
  }
  const enabledCount =
    (settings.turnEnd ? 1 : 0) + (settings.approval ? 1 : 0) + (settings.question ? 1 : 0);
  const prefix = permissionOk === null ? '权限检测中' : '已开启';
  if (enabledCount === 0) {
    return settings.backgroundMonitor
      ? `${prefix} · 提醒已静默 · 后台监听开`
      : `${prefix} · 所有提醒已关闭`;
  }
  const parts = [`${prefix} · ${enabledCount}/3 项提醒`];
  if (settings.backgroundMonitor) parts.push('后台保活');
  return parts.join(' · ');
}

export function buildAdvancedSummary(mcpSupported: boolean): string {
  if (mcpSupported) {
    return '远程工具 · 诊断 · 配对码';
  }
  return '诊断 · 配对码 · 关于';
}

interface SettingsSectionProps {
  theme: AppTheme;
  icon: DshIconName;
  title: string;
  summary: string;
  expanded: boolean;
  onToggle: () => void;
  badge?: SettingsBadge;
  children: React.ReactNode;
}

export const SettingsSection = React.memo(function SettingsSection({
  theme,
  icon,
  title,
  summary,
  expanded,
  onToggle,
  badge,
  children,
}: SettingsSectionProps) {
  const { fontScale } = useWindowDimensions();
  const largeFont = fontScale >= 1.3;
  const tint = icon === 'Chat' ? theme.success : icon === 'Clock' ? theme.warning
    : icon === 'Moon' || icon === 'Sun' ? (theme.mode === 'dark' ? '#CCB3FF' : '#6942BB') : theme.accent;
  const a11yLabel = `${title}，${summary}${badge ? `，${badge.label}` : ''}`;

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: theme.surface,
          borderColor: theme.border,
          elevation: expanded ? 3 : 1,
          shadowColor: '#192749',
        },
      ]}
    >
      <Pressable
        accessible={true}
        accessibilityRole="button"
        accessibilityLabel={a11yLabel}
        accessibilityState={{ expanded }}
        onPress={onToggle}
        style={({ pressed }) => [
          styles.sectionHeader,
          expanded && { backgroundColor: tint + '0F' },
          largeFont && styles.rowTopAligned,
          pressed && { backgroundColor: theme.surfaceAlt },
        ]}
      >
        <View
          style={[
            styles.iconBox,
            largeFont && styles.iconBoxTopAligned,
            { backgroundColor: tint + '22' },
          ]}
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden={true}
        >
          <DshIcon
            name={icon}
            size={SETTINGS_ICON_SIZE}
            color={tint}
          />
        </View>
        <View
          style={styles.rowTextWrap}
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden={true}
        >
          <View style={styles.titleLine}>
            <Text style={[styles.sectionTitle, { color: theme.text }]}>{title}</Text>
            {badge ? (
              <View style={[styles.statusBadge, { backgroundColor: badge.bg }]}>
                <Text style={[styles.statusBadgeText, { color: badge.color }]}>{badge.label}</Text>
              </View>
            ) : null}
          </View>
          <Text style={[styles.rowSub, { color: theme.textMuted }]}>{summary}</Text>
        </View>
        <View
          style={[styles.trailingWrap, largeFont && styles.iconBoxTopAligned]}
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden={true}
        >
          <DshIcon
            name={expanded ? 'ChevronUp' : 'ChevronDown'}
            size={SETTINGS_ICON_SIZE}
            color={expanded ? theme.accent : theme.textMuted}
          />
        </View>
      </Pressable>

      {expanded ? (
        <View
          style={[
            styles.sectionBody,
            {
              borderTopColor: theme.menuHairline,
            },
          ]}
        >
          {children}
        </View>
      ) : null}
    </View>
  );
});

interface SettingsNavRowProps {
  theme: AppTheme;
  icon?: DshIconName;
  title: string;
  summary?: string;
  summaryTone?: 'muted' | 'success' | 'danger' | 'warning';
  onPress: () => void;
  isLast?: boolean;
  accentTitle?: boolean;
  rightBadge?: SettingsBadge;
  rightValue?: { text: string; color: string; tabular?: boolean };
  busy?: boolean;
  disabled?: boolean;
  showChevron?: boolean;
  trailingIcon?: DshIconName;
  expanded?: boolean;
  accessibilityLabelOverride?: string;
}

export const SettingsNavRow = React.memo(function SettingsNavRow({
  theme,
  icon,
  title,
  summary,
  summaryTone = 'muted',
  onPress,
  isLast = false,
  accentTitle = false,
  rightBadge,
  rightValue,
  busy = false,
  disabled = false,
  showChevron = true,
  trailingIcon = 'ChevronRight',
  expanded,
  accessibilityLabelOverride,
}: SettingsNavRowProps) {
  const { fontScale } = useWindowDimensions();
  const largeFont = fontScale >= 1.3;
  const isDisabled = disabled || busy;

  const summaryColor =
    summaryTone === 'success'
      ? theme.success
      : summaryTone === 'danger'
        ? theme.danger
        : summaryTone === 'warning'
          ? theme.warning
          : theme.textMuted;

  const a11yLabel =
    accessibilityLabelOverride ??
    [title, summary, rightBadge?.label, rightValue?.text].filter(Boolean).join('，');

  return (
    <Pressable
      accessible={true}
      accessibilityRole="button"
      accessibilityLabel={a11yLabel}
      accessibilityState={{
        busy,
        disabled: isDisabled,
        ...(expanded !== undefined ? { expanded } : {}),
      }}
      disabled={isDisabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        largeFont && styles.rowTopAligned,
        !isLast && {
          borderBottomColor: theme.menuHairline,
          borderBottomWidth: StyleSheet.hairlineWidth,
        },
        isDisabled && styles.rowDisabled,
        pressed && !isDisabled && { backgroundColor: theme.surfaceAlt },
      ]}
    >
      {icon ? (
        <View
          style={[
            styles.iconBox,
            largeFont && styles.iconBoxTopAligned,
            { backgroundColor: theme.surfaceAlt },
          ]}
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden={true}
        >
          <DshIcon
            name={icon}
            size={SETTINGS_ICON_SIZE}
            color={accentTitle ? theme.accent : theme.textSecondary}
          />
        </View>
      ) : null}

      <View
        style={styles.rowTextWrap}
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden={true}
      >
        <View style={styles.titleLine}>
          <Text style={[styles.rowTitle, { color: accentTitle ? theme.accent : theme.text }]}>
            {title}
          </Text>
          {largeFont && rightBadge && !busy ? (
            <View style={[styles.statusBadge, { backgroundColor: rightBadge.bg }]}>
              <Text style={[styles.statusBadgeText, { color: rightBadge.color }]}>
                {rightBadge.label}
              </Text>
            </View>
          ) : null}
        </View>
        {summary ? (
          <Text style={[styles.rowSub, { color: summaryColor }]}>{summary}</Text>
        ) : null}
        {largeFont && rightValue && !busy ? (
          <Text
            style={[
              styles.inlineRightValue,
              {
                color: rightValue.color,
                fontVariant: rightValue.tabular ? ['tabular-nums'] : undefined,
              },
            ]}
          >
            {rightValue.text}
          </Text>
        ) : null}
      </View>

      <View
        style={[styles.trailingWrap, largeFont && styles.iconBoxTopAligned]}
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden={true}
      >
        {busy ? (
          <ActivityIndicator size="small" color={theme.accent} />
        ) : !largeFont && rightBadge ? (
          <View style={[styles.statusBadge, { backgroundColor: rightBadge.bg }]}>
            <Text style={[styles.statusBadgeText, { color: rightBadge.color }]}>
              {rightBadge.label}
            </Text>
          </View>
        ) : !largeFont && rightValue ? (
          <Text
            style={[
              styles.rightValueText,
              {
                color: rightValue.color,
                fontVariant: rightValue.tabular ? ['tabular-nums'] : undefined,
              },
            ]}
          >
            {rightValue.text}
          </Text>
        ) : null}

        {showChevron && !busy ? (
          <DshIcon name={trailingIcon} size={SETTINGS_ICON_SIZE} color={theme.textMuted} />
        ) : null}
      </View>
    </Pressable>
  );
});

interface SettingsSwitchRowProps {
  theme: AppTheme;
  icon?: DshIconName;
  title: string;
  subtitle?: string;
  value: boolean;
  onValueChange: (val: boolean) => void;
  isLast?: boolean;
  switchContainerRef?: React.RefObject<View>;
  disabled?: boolean;
}

/**
 * Full-row accessible switch:
 * - Entire row is a single screen-reader focus stop (`accessibilityRole="switch"`).
 * - Inner Switch is non-interactive (`pointerEvents="none"`, no `onValueChange`) so tapping
 *   anywhere on the row — including directly over the switch thumb — toggles exactly once.
 */
export const SettingsSwitchRow = React.memo(function SettingsSwitchRow({
  theme,
  icon,
  title,
  subtitle,
  value,
  onValueChange,
  isLast = false,
  switchContainerRef,
  disabled = false,
}: SettingsSwitchRowProps) {
  const { fontScale } = useWindowDimensions();
  const largeFont = fontScale >= 1.3;

  return (
    <Pressable
      accessible={true}
      accessibilityRole="switch"
      accessibilityLabel={subtitle ? `${title}，${subtitle}` : title}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      onPress={() => {
        if (!disabled) onValueChange(!value);
      }}
      style={({ pressed }) => [
        styles.row,
        largeFont && styles.rowTopAligned,
        !isLast && {
          borderBottomColor: theme.menuHairline,
          borderBottomWidth: StyleSheet.hairlineWidth,
        },
        disabled && styles.rowDisabled,
        pressed && !disabled && { backgroundColor: theme.surfaceAlt },
      ]}
    >
      {icon ? (
        <View
          style={[
            styles.iconBox,
            largeFont && styles.iconBoxTopAligned,
            { backgroundColor: theme.surfaceAlt },
          ]}
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden={true}
        >
          <DshIcon name={icon} size={SETTINGS_ICON_SIZE} color={theme.textSecondary} />
        </View>
      ) : null}

      <View
        style={styles.rowTextWrap}
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden={true}
      >
        <Text style={[styles.rowTitle, { color: theme.text }]}>{title}</Text>
        {subtitle ? (
          <Text style={[styles.rowSub, { color: theme.textMuted }]}>{subtitle}</Text>
        ) : null}
      </View>

      <View
        ref={switchContainerRef}
        collapsable={false}
        pointerEvents="none"
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden={true}
        style={largeFont ? styles.switchTopAligned : undefined}
      >
        <Switch
          value={value}
          disabled={disabled}
          accessible={false}
          importantForAccessibility="no"
          trackColor={{ false: theme.menuBorder, true: theme.accent }}
          thumbColor="#FFFFFF"
        />
      </View>
    </Pressable>
  );
});

interface SettingsChoiceGroupProps<T extends string> {
  theme: AppTheme;
  title: string;
  subtitle?: string;
  options: ReadonlyArray<SettingsChoiceOption<T>>;
  selectedValue: T | null;
  onSelect: (value: T) => void;
  isLast?: boolean;
  disabled?: boolean;
  loadingLabel?: string;
  footer?: React.ReactNode;
}

/**
 * Option group where the active selection is marked with short text + 18 dp Check icon,
 * and options wrap gracefully under large system font sizes.
 */
export function SettingsChoiceGroup<T extends string>({
  theme,
  title,
  subtitle,
  options,
  selectedValue,
  onSelect,
  isLast = false,
  disabled = false,
  loadingLabel,
  footer,
}: SettingsChoiceGroupProps<T>) {
  const { width, fontScale } = useWindowDimensions();
  const stacked = (width - 64) / options.length < 70 * fontScale;
  return (
    <View
      style={[
        styles.choiceBlock,
        !isLast && {
          borderBottomColor: theme.menuHairline,
          borderBottomWidth: StyleSheet.hairlineWidth,
        },
        disabled && styles.rowDisabled,
      ]}
    >
      <Text style={[styles.rowTitle, { color: theme.text }]}>{title}</Text>
      {subtitle ? (
        <Text style={[styles.rowSub, { color: theme.textMuted }]}>{subtitle}</Text>
      ) : null}

      {loadingLabel ? (
        <View style={styles.choiceLoadingRow}>
          <View style={[styles.statusBadge, { backgroundColor: theme.surfaceAlt }]}>
            <Text style={[styles.statusBadgeText, { color: theme.textMuted }]}>{loadingLabel}</Text>
          </View>
        </View>
      ) : (
        <View accessibilityRole="radiogroup" accessibilityLabel={title} style={[styles.choiceRow, stacked && { flexDirection: 'column' }]}>
          {options.map(opt => {
            const active = selectedValue === opt.value;
            return (
              <Pressable
                key={opt.value}
                accessible={true}
                accessibilityRole="radio"
                accessibilityLabel={`${title}，${opt.label}`}
                accessibilityState={{ checked: active, selected: active, disabled }}
                disabled={disabled}
                onPress={() => onSelect(opt.value)}
                style={({ pressed }) => [
                  styles.choiceChip,
                  !stacked && { flex: 1 },
                  {
                    backgroundColor: active ? theme.accent : theme.surfaceAlt,
                    borderColor: active ? theme.accent : 'transparent',
                    opacity: disabled ? 0.5 : pressed ? 0.78 : 1,
                  },
                ]}
              >
                {active && stacked && <DshIcon name="Check" size={SETTINGS_ICON_SIZE} color={theme.accentText} />}
                <Text
                  style={[
                    styles.choiceChipText,
                    {
                      color: active ? theme.accentText : theme.textSecondary,
                      fontWeight: active ? '700' : '500',
                    },
                  ]}
                >
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}

      {footer ? <View style={styles.choiceFooter}>{footer}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 20,
    overflow: 'hidden',
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 18,
    minHeight: 76,
    gap: 12,
  },
  sectionTitle: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '600',
  },
  sectionBody: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 16,
    minHeight: 56,
    gap: 12,
  },
  rowTopAligned: {
    alignItems: 'flex-start',
  },
  rowDisabled: {
    opacity: 0.55,
  },
  iconBox: {
    width: 40,
    height: 40,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  iconBoxTopAligned: {
    marginTop: 2,
  },
  switchTopAligned: {
    marginTop: 2,
  },
  rowTextWrap: {
    flex: 1,
    minWidth: 0,
  },
  titleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  rowTitle: {
    fontSize: 15,
    lineHeight: 21,
    fontWeight: '600',
  },
  rowSub: {
    fontSize: 13,
    lineHeight: 19,
    marginTop: 3,
  },
  trailingWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  statusBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 10,
    flexShrink: 0,
  },
  statusBadgeText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  rightValueText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '700',
  },
  inlineRightValue: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '700',
    marginTop: 4,
  },
  choiceBlock: {
    paddingHorizontal: 14,
    paddingVertical: 16,
  },
  choiceLoadingRow: {
    flexDirection: 'row',
    marginTop: 10,
  },
  choiceRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 14,
  },
  choiceChip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    minHeight: 48,
    paddingHorizontal: 5,
    paddingVertical: 8,
    borderRadius: 11,
    borderWidth: 1,
  },
  choiceChipText: {
    textAlign: 'center',
    flexShrink: 1,
    fontSize: 13.5,
    lineHeight: 19,
  },
  choiceFooter: {
    marginTop: 12,
  },
});
