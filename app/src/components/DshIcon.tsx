import React from 'react';
import Svg, { Circle, Ellipse, Line, Path, Polygon, Polyline, Rect } from 'react-native-svg';
import { DSH_ICONS, type DshIconName, type DshSvgShape } from './dshIconsData.ts';

interface Props {
  name: DshIconName;
  size?: number;
  color?: string;
}

function resolveColor(val: string | number | undefined, color: string): string | undefined {
  if (val === undefined) return undefined;
  const s = String(val);
  if (s === 'currentColor') return color;
  return s;
}

function renderShape(shape: DshSvgShape, idx: number, color: string) {
  const raw = shape.attrs || {};
  const fill = raw.fill !== undefined ? resolveColor(raw.fill, color) : color;
  const stroke = raw.stroke !== undefined ? resolveColor(raw.stroke, color) : undefined;
  const common = {
    fill,
    ...(stroke ? { stroke } : {}),
    ...(raw.strokeWidth !== undefined ? { strokeWidth: raw.strokeWidth } : {}),
    ...(raw['stroke-width'] !== undefined ? { strokeWidth: raw['stroke-width'] } : {}),
    ...(raw.strokeLinecap !== undefined ? { strokeLinecap: raw.strokeLinecap as 'butt' | 'round' | 'square' } : {}),
    ...(raw['stroke-linecap'] !== undefined ? { strokeLinecap: raw['stroke-linecap'] as 'butt' | 'round' | 'square' } : {}),
    ...(raw.strokeLinejoin !== undefined ? { strokeLinejoin: raw.strokeLinejoin as 'miter' | 'round' | 'bevel' } : {}),
    ...(raw['stroke-linejoin'] !== undefined ? { strokeLinejoin: raw['stroke-linejoin'] as 'miter' | 'round' | 'bevel' } : {}),
    ...(raw.fillRule !== undefined ? { fillRule: raw.fillRule as 'evenodd' | 'nonzero' } : {}),
    ...(raw['fill-rule'] !== undefined ? { fillRule: raw['fill-rule'] as 'evenodd' | 'nonzero' } : {}),
    ...(raw.clipRule !== undefined ? { clipRule: raw.clipRule as 'evenodd' | 'nonzero' } : {}),
    ...(raw['clip-rule'] !== undefined ? { clipRule: raw['clip-rule'] as 'evenodd' | 'nonzero' } : {}),
    ...(raw.opacity !== undefined ? { opacity: Number(raw.opacity) } : {}),
  };

  switch (shape.tag) {
    case 'path':
      return <Path key={idx} d={String(raw.d || '')} {...common} />;
    case 'circle':
      return <Circle key={idx} cx={raw.cx} cy={raw.cy} r={raw.r} {...common} />;
    case 'rect':
      return (
        <Rect
          key={idx}
          x={raw.x}
          y={raw.y}
          width={raw.width}
          height={raw.height}
          rx={raw.rx}
          ry={raw.ry}
          {...common}
        />
      );
    case 'line':
      return <Line key={idx} x1={raw.x1} y1={raw.y1} x2={raw.x2} y2={raw.y2} {...common} />;
    case 'polyline':
      return <Polyline key={idx} points={String(raw.points || '')} {...common} />;
    case 'polygon':
      return <Polygon key={idx} points={String(raw.points || '')} {...common} />;
    case 'ellipse':
      return <Ellipse key={idx} cx={raw.cx} cy={raw.cy} rx={raw.rx} ry={raw.ry} {...common} />;
    default:
      return null;
  }
}

export const DshIcon = React.memo(function DshIcon({ name, size = 20, color = '#FFFFFF' }: Props) {
  const spec = DSH_ICONS[name];
  if (!spec) return null;
  return (
    <Svg width={size} height={size} viewBox={spec.viewBox} fill="none">
      {spec.shapes.map((shape, idx) => renderShape(shape as DshSvgShape, idx, color))}
    </Svg>
  );
});
