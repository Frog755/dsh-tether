import { createContext } from 'react';
import type { Gesture } from 'react-native-gesture-handler';

// Nested horizontal gestures can take priority without passing refs through every renderer.
export const DrawerPanContext = createContext<ReturnType<typeof Gesture.Pan> | null>(null);
