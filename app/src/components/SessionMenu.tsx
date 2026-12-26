import { createRef, useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { menuFrame, type MenuRect } from '../core/sessionMenu.ts';
import type { SessionSummary } from '../core/types.ts';
import { UI, type AppTheme } from '../theme.ts';

interface Selection {
  session: SessionSummary;
  anchor: MenuRect;
}

export function useSessionMenu(host: string, enabled = true) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const request = useRef(0);
  const dismiss = useCallback(() => {
    request.current++;
    setSelection(null);
  }, []);
  useLayoutEffect(() => {
    dismiss();
    return () => { request.current++; };
  }, [host, enabled, dismiss]);

  const bindRow = useCallback((session: SessionSummary) => {
    const ref = createRef<View>();
    const open = () => {
      if (!enabled || !ref.current) return;
      const ticket = ++request.current;
      ref.current.measureInWindow((x, y, width, height) => {
        if (request.current !== ticket || width <= 0 || height <= 0) return;
        setSelection({ session, anchor: { x, y, width, height } });
      });
    };
    return { ref, open };
  }, [enabled]);

  return { selection, dismiss, bindRow };
}

const noInsets = { top: 0, bottom: 0, left: 0, right: 0 };

export function SessionMenu({ anchor, edgeToEdge, theme, onClose, children }: {
  anchor: MenuRect;
  edgeToEdge?: boolean;
  theme: AppTheme;
  onClose: () => void;
  children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const root = useRef<View>(null);
  const [bounds, setBounds] = useState<MenuRect>();
  const [height, setHeight] = useState(0);
  const reduced = useReducedMotion();
  const progress = useSharedValue(0);
  const frame = menuFrame(anchor, bounds ?? anchor, height, edgeToEdge ? insets : noInsets);
  const { dx, dy, scaleX, scaleY } = frame;
  const ready = !!bounds && height > 0;
  useLayoutEffect(() => {
    if (ready) progress.value = reduced ? 1 : withTiming(1, {
      duration: UI.motion.sheetEnterMs, easing: Easing.out(Easing.cubic),
    });
  }, [ready, progress, reduced]);

  const dim = useAnimatedStyle(() => ({ opacity: progress.value }));
  const expand = useAnimatedStyle(() => {
    const remaining = 1 - progress.value;
    return {
      opacity: Math.min(1, progress.value * 2.5),
      transform: [
        { translateX: dx * remaining }, { translateY: dy * remaining },
        { scaleX: 1 - (1 - scaleX) * remaining }, { scaleY: 1 - (1 - scaleY) * remaining },
      ],
    };
  });

  return (
    <View ref={root} collapsable={false} style={styles.root} accessibilityViewIsModal
      onLayout={() => root.current?.measureInWindow((x, y, width, h) => {
        if (width > 0 && h > 0) setBounds({ x, y, width, height: h });
      })}>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: theme.overlay }, dim]}>
        <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button"
          accessibilityLabel="关闭操作菜单" onPress={onClose} />
      </Animated.View>
      {bounds && (
        <Animated.View onLayout={e => setHeight(e.nativeEvent.layout.height)}
          style={[styles.card, {
            top: frame.top, left: frame.left, width: frame.width, maxHeight: frame.maxHeight,
            backgroundColor: theme.surface, borderColor: theme.border,
          }, expand]}>
          {children}
        </Animated.View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { ...StyleSheet.absoluteFillObject, zIndex: 200, elevation: 200 },
  card: { position: 'absolute', borderWidth: 1, borderRadius: UI.radius.card, overflow: 'hidden', elevation: 12 },
});
