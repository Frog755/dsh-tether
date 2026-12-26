import React from 'react';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

export type TerminalModifierIconVariant = 'lock-outline' | 'oneshot-ring' | 'release-x';

interface Props {
  variant: TerminalModifierIconVariant;
  size?: number;
  color: string;
  strokeWidth?: number;
}

/**
 * Precision vector glyphs for terminal modifier states.
 * Uses pure outline geometry so locked / one-shot states remain clearly
 * distinguishable in both light/dark themes and grayscale display modes.
 */
export const TerminalModifierIcon = React.memo(function TerminalModifierIcon({
  variant,
  size = 12,
  color,
  strokeWidth = 1.65,
}: Props) {
  if (variant === 'lock-outline') {
    return (
      <Svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <Path
          d="M5.25 7V5.15C5.25 3.6 6.48 2.35 8 2.35C9.52 2.35 10.75 3.6 10.75 5.15V7"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <Rect
          x={3.2}
          y={7}
          width={9.6}
          height={6.7}
          rx={1.85}
          stroke={color}
          strokeWidth={strokeWidth}
          fill="none"
        />
        <Path
          d="M8 9.45V11.25"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
        />
      </Svg>
    );
  }

  if (variant === 'oneshot-ring') {
    return (
      <Svg width={size} height={size} viewBox="0 0 12 12" fill="none">
        <Circle
          cx={6}
          cy={6}
          r={4.2}
          stroke={color}
          strokeWidth={1.5}
          fill="none"
        />
        <Circle cx={6} cy={6} r={1.65} fill={color} />
      </Svg>
    );
  }

  return (
    <Svg width={size} height={size} viewBox="0 0 12 12" fill="none">
      <Path
        d="M3.2 3.2L8.8 8.8M8.8 3.2L3.2 8.8"
        stroke={color}
        strokeWidth={1.6}
        strokeLinecap="round"
      />
    </Svg>
  );
});
