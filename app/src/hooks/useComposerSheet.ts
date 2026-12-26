import { useCallback, useEffect, useState } from 'react';
import { Keyboard, Platform, useWindowDimensions, type LayoutChangeEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { sheetBounds } from '../core/chatPresentation.ts';

export function useComposerSheet(open: boolean) {
  const { top, bottom } = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const [measured, setMeasured] = useState(0);
  const [ime, setIme] = useState(0);
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    setMeasured(event.nativeEvent.layout.height);
  }, []);
  useEffect(() => {
    if (!open) return;
    const ios = Platform.OS === 'ios';
    const show = Keyboard.addListener(ios ? 'keyboardWillShow' : 'keyboardDidShow',
      event => setIme(event.endCoordinates.height));
    const hide = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => setIme(0));
    return () => { show.remove(); hide.remove(); setIme(0); };
  }, [open]);
  const inset = Platform.OS === 'ios' ? ime : 0;
  const bounds = sheetBounds((measured || height) - inset, top, ime ? 0 : bottom);
  return {
    onLayout,
    searching: ime > 0,
    bounds: { ...bounds, bottom: bounds.bottom + inset },
  };
}
