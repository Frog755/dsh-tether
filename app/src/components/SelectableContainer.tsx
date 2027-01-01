import React from 'react';
import { Platform, UIManager, View, type ViewProps, requireNativeComponent } from 'react-native';

const NativeSelectableContainer =
  Platform.OS === 'android' && UIManager.getViewManagerConfig?.('TetherSelectableContainer')
    ? requireNativeComponent<ViewProps>('TetherSelectableContainer')
    : null;

export function SelectableContainer(props: ViewProps) {
  if (NativeSelectableContainer) {
    return <NativeSelectableContainer {...props} />;
  }
  return <View {...props} />;
}
