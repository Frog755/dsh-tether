import React from 'react';
import { Pressable, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

interface TouchIconButtonProps {
  label: string;
  onPress: () => void;
  children: React.ReactNode;
  disabled?: boolean;
  selected?: boolean;
  expanded?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * Accessible 48x48dp minimum touch-target button with centered icon and consistent press feedback.
 */
export const TouchIconButton = React.memo(function TouchIconButton({
  label,
  onPress,
  children,
  disabled = false,
  selected,
  expanded,
  style,
}: TouchIconButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{
        disabled,
        ...(selected !== undefined ? { selected } : {}),
        ...(expanded !== undefined ? { expanded } : {}),
      }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        style,
        { opacity: disabled ? 0.4 : pressed ? 0.68 : 1 },
      ]}
    >
      {children}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  button: {
    minWidth: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 24,
  },
});
