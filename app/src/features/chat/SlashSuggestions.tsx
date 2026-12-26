import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { DshIcon } from '../../components/DshIcon.tsx';
import type { CommandEntry } from '../../core/types.ts';
import type { AppTheme } from '../../theme.ts';

export interface SlashSuggestionItem extends CommandEntry {
  kind?: 'command' | 'skill';
}

interface SlashSuggestionsProps {
  theme: AppTheme;
  items: SlashSuggestionItem[];
  onSelect: (name: string) => void;
}

export const SlashSuggestions = React.memo(function SlashSuggestions({
  theme,
  items,
  onSelect,
}: SlashSuggestionsProps) {
  if (items.length === 0) return null;

  return (
    <ScrollView
      style={[
        styles.menu,
        { backgroundColor: theme.elevated, borderColor: theme.border },
      ]}
      keyboardShouldPersistTaps="handled"
      nestedScrollEnabled
    >
      {items.map((cmd, idx) => (
        <Pressable
          key={cmd.definitionId || `${cmd.name}:${idx}`}
          accessibilityRole="button"
          accessibilityLabel={`插入${cmd.kind === 'skill' ? '技能' : '指令'} /${cmd.name}${cmd.description ? `，${cmd.description}` : ''}`}
          onPress={() => onSelect(cmd.name)}
          style={({ pressed }) => [
            styles.item,
            idx < items.length - 1 && {
              borderBottomColor: theme.divider,
              borderBottomWidth: StyleSheet.hairlineWidth,
            },
            pressed && { backgroundColor: theme.surfaceAlt },
          ]}
        >
          <View style={styles.iconWrap}>
            <DshIcon
              name={cmd.kind === 'skill' ? 'Sparkles' : 'Terminal'}
              size={16}
              color={cmd.kind === 'skill' ? theme.accent : theme.textSecondary}
            />
          </View>
          <Text style={[styles.cmdName, { color: theme.accent }]}>/{cmd.name}</Text>
          {cmd.kind === 'skill' ? (
            <View style={[styles.skillBadge, { backgroundColor: theme.accentSoft }]}>
              <Text style={[styles.skillBadgeText, { color: theme.accent }]}>技能</Text>
            </View>
          ) : null}
          {cmd.description ? (
            <Text style={[styles.desc, { color: theme.textMuted }]} numberOfLines={1}>
              {cmd.description}
            </Text>
          ) : null}
        </Pressable>
      ))}
    </ScrollView>
  );
});

const styles = StyleSheet.create({
  menu: {
    flexGrow: 0,
    maxHeight: 240,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 16,
    marginHorizontal: 12,
    marginBottom: 6,
  },
  item: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  iconWrap: {
    marginRight: 8,
  },
  cmdName: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '700',
  },
  skillBadge: {
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    marginLeft: 6,
  },
  skillBadgeText: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '600',
  },
  desc: {
    fontSize: 13,
    lineHeight: 18,
    marginLeft: 8,
    flex: 1,
  },
});
