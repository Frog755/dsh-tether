import React from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Path, Polyline, Rect } from 'react-native-svg';
import type { FileClassification } from '../core/fileUtils.ts';
import type { AppTheme } from '../theme.ts';
import { DshIcon } from './DshIcon.tsx';

function withAlpha(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(128,128,128,${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

export const FileTypeIcon = React.memo(function FileTypeIcon({
  classification,
  theme,
  size = 36,
}: {
  classification: FileClassification;
  theme: AppTheme;
  size?: number;
}) {
  const accent = theme.mode === 'dark' ? classification.accentDark : classification.accentLight;
  const tileBg = withAlpha(accent, theme.mode === 'dark' ? 0.14 : 0.11);
  const iconSize = Math.round(size * 0.5);
  const radius = Math.round(size * 0.26);

  const renderGlyph = () => {
    switch (classification.visualKind) {
      case 'dir':
        return <DshIcon name="Folder" size={iconSize} color={accent} />;
      case 'shell':
        return <DshIcon name="Terminal" size={iconSize} color={accent} />;
      case 'image':
        return <DshIcon name="ImageSquare" size={iconSize} color={accent} />;
      case 'code':
        return (
          <Svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none">
            <Polyline
              points="8 7 3 12 8 17"
              stroke={accent}
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <Polyline
              points="16 7 21 12 16 17"
              stroke={accent}
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <Path
              d="M14 4.5 10 19.5"
              stroke={accent}
              strokeWidth="1.9"
              strokeLinecap="round"
            />
          </Svg>
        );
      case 'config':
        return (
          <Svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none">
            <Path
              d="M9 4.5C7.5 4.5 7 5.5 7 7v2.5c0 1.2-.8 2.2-2 2.5 1.2.3 2 1.3 2 2.5V17c0 1.5.5 2.5 2 2.5"
              stroke={accent}
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <Path
              d="M15 4.5c1.5 0 2 1 2 2.5v2.5c0 1.2.8 2.2 2 2.5-1.2.3-2 1.3-2 2.5V17c0 1.5-.5 2.5-2 2.5"
              stroke={accent}
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </Svg>
        );
      case 'style':
        return (
          <Svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none">
            <Path
              d="M5 9h14M4 15h14M10 4 8 20M16 4l-2 16"
              stroke={accent}
              strokeWidth="2"
              strokeLinecap="round"
            />
          </Svg>
        );
      case 'doc':
        return (
          <Svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none">
            <Path
              d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z"
              stroke={accent}
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <Path d="M14 3v5h5M9 13h6M9 17h4" stroke={accent} strokeWidth="1.9" strokeLinecap="round" />
          </Svg>
        );
      case 'env':
      case 'lock':
        return (
          <Svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none">
            <Rect x="5" y="11" width="14" height="9.5" rx="2.2" stroke={accent} strokeWidth="2" />
            <Path
              d="M8.5 11V7.8a3.5 3.5 0 0 1 7 0V11"
              stroke={accent}
              strokeWidth="2"
              strokeLinecap="round"
            />
          </Svg>
        );
      case 'archive':
        return (
          <Svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none">
            <Rect x="3.5" y="4.5" width="17" height="4.5" rx="1.2" stroke={accent} strokeWidth="1.9" />
            <Path
              d="M5 9v9.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V9M10 13h4"
              stroke={accent}
              strokeWidth="1.9"
              strokeLinecap="round"
            />
          </Svg>
        );
      default:
        return (
          <Svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none">
            <Path
              d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z"
              stroke={accent}
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <Path d="M14 3v5h5" stroke={accent} strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
          </Svg>
        );
    }
  };

  return (
    <View style={[styles.tile, { width: size, height: size, borderRadius: radius, backgroundColor: tileBg }]}>
      {renderGlyph()}
    </View>
  );
});

export const WrapTextIcon = React.memo(function WrapTextIcon({
  size = 18,
  color,
}: {
  size?: number;
  color: string;
}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M4 6h16M4 12h12a3 3 0 0 1 0 6h-3" stroke={color} strokeWidth="2" strokeLinecap="round" />
      <Polyline
        points="15 15.5 12.5 18 15 20.5"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path d="M4 18h5" stroke={color} strokeWidth="2" strokeLinecap="round" />
    </Svg>
  );
});

export const EyeToggleIcon = React.memo(function EyeToggleIcon({
  visible,
  size = 18,
  color,
}: {
  visible: boolean;
  size?: number;
  color: string;
}) {
  if (visible) {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
        <Path
          d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"
          stroke={color}
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <Path
          d="M12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z"
          stroke={color}
          strokeWidth="1.9"
        />
      </Svg>
    );
  }
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M3 3l18 18M10.58 10.58a2 2 0 0 0 2.84 2.84"
        stroke={color}
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M9.88 5.09A9.77 9.77 0 0 1 12 4.88c5.5 0 9.5 6.12 9.5 7.12 0 .54-1.31 2.59-3.44 4.35M6.36 6.36C4.07 8.03 2.5 10.67 2.5 12c0 1 4 7.12 9.5 7.12 1.56 0 3.01-.45 4.28-1.18"
        stroke={color}
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
});

const styles = StyleSheet.create({
  tile: {
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
});
