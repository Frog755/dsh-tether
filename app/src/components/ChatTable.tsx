import React, { useContext, useEffect, useMemo, useState } from 'react';
import { Platform, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withDecay } from 'react-native-reanimated';
import { DrawerPanContext } from '../features/chat/DrawerPanContext.ts';
import type { AppTheme } from '../theme.ts';
import { tableLayout, tableOffset } from '../utils/tableLayout.ts';

interface Props {
  headers: string[];
  rows: string[][];
  alignments?: ('left' | 'center' | 'right')[];
  theme: AppTheme;
  color?: string;
  fontSize?: number;
  renderInline?: (text: string, theme: AppTheme, color: string, size: number, key: string) => React.ReactNode;
}

export const ChatTable = React.memo(function ChatTable({
  headers, rows, alignments, theme, color = theme.text, fontSize = 14, renderInline,
}: Props) {
  const { fontScale } = useWindowDimensions();
  const [viewport, setViewport] = useState(0);
  const { widths, width, scrollable } = useMemo(
    () => tableLayout(headers, rows, fontSize * fontScale, viewport),
    [headers, rows, fontSize, fontScale, viewport],
  );
  const drawer = useContext(DrawerPanContext);
  const offset = useSharedValue(0);
  const limit = scrollable ? width - viewport : 0;
  const thumbWidth = width ? Math.min(viewport, Math.max(28, viewport * viewport / width)) : 0;

  useEffect(() => {
    cancelAnimation(offset);
    offset.value = tableOffset(offset.value, 0, limit);
  }, [limit, offset]);

  // The detector stays on the fixed viewport. Only the grid and its indicator move.
  const pan = useMemo(() => {
    const drag = Gesture.Pan()
      .enabled(scrollable)
      .maxPointers(1)
      .activeOffsetX([-5, 5])
      .failOffsetY([-8, 8])
      .shouldCancelWhenOutside(false)
      .onBegin(() => {
        cancelAnimation(offset);
      })
      .onChange(e => {
        offset.value = tableOffset(offset.value, e.changeX, limit);
      })
      .onEnd((e, success) => {
        if (success && Math.abs(e.velocityX) > 80) {
          offset.value = withDecay({ velocity: -e.velocityX, clamp: [0, limit] });
        }
      });
    if (drawer) drag.blocksExternalGesture(drawer);
    return drag;
  }, [drawer, limit, offset, scrollable]);
  const gridStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: -offset.value }],
  }));
  const thumbStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: limit ? offset.value * (viewport - thumbWidth) / limit : 0 }],
  }));
  if (!widths.length) return null;

  function renderRow(row: string[], index: number) {
    const header = index === -1;
    return (
      <View key={index} style={[styles.row, {
        backgroundColor: header ? theme.surfaceAlt : theme.surface,
        borderBottomColor: header ? theme.border : theme.divider,
        borderBottomWidth: index < rows.length - 1 ? StyleSheet.hairlineWidth : 0,
      }]}>
        {widths.map((cellWidth, col) => {
          const value = row[col] ?? '';
          const ink = header || col === 0 ? color : theme.textSecondary;
          return (
            <Text
              key={col}
              accessibilityRole={header ? 'header' : undefined}
              textBreakStrategy="balanced"
              selectable={Platform.OS !== 'android'}
              style={[styles.cell, {
                width: cellWidth, color: ink, fontSize, lineHeight: Math.round(fontSize * 1.5),
                fontWeight: header ? '700' : '400', textAlign: alignments?.[col] ?? 'left',
              }]}
            >
              {renderInline ? renderInline(value, theme, ink, fontSize, index + '-' + col) : value}
            </Text>
          );
        })}
      </View>
    );
  }

  return (
    <View style={[styles.frame, { borderColor: theme.border }]}>
      <GestureDetector gesture={pan}>
        <View onLayout={e => setViewport(e.nativeEvent.layout.width)} style={styles.viewport}>
          <Animated.View style={[{ width }, gridStyle]}>
            {headers.length > 0 && renderRow(headers, -1)}
            {rows.map(renderRow)}
          </Animated.View>
          {scrollable && (
            <View
              accessible
              accessibilityRole="adjustable"
              accessibilityLabel="表格横向滚动"
              accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
              onAccessibilityAction={({ nativeEvent }) => {
                const step = nativeEvent.actionName === 'increment' ? -viewport : viewport;
                offset.value = tableOffset(offset.value, step * 0.8, limit);
              }}
              style={{ backgroundColor: theme.divider }}
            >
              <Animated.View style={[styles.thumb, { width: thumbWidth, backgroundColor: theme.textMuted }, thumbStyle]} />
            </View>
          )}
        </View>
      </GestureDetector>
    </View>
  );
});

const styles = StyleSheet.create({
  frame: {
    width: '100%', overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12, marginVertical: 5,
  },
  viewport: { width: '100%', overflow: 'hidden' },
  thumb: { height: 3, borderRadius: 2 },
  row: { flexDirection: 'row' },
  cell: { flexShrink: 0, paddingHorizontal: 9, paddingVertical: 10, fontVariant: ['tabular-nums'] },
});
