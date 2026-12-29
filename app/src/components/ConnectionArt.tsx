import React from 'react';
import { View, StyleSheet } from 'react-native';
import Svg, { Circle, Defs, G, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

export function ConnectionArt() {
  return (
    <View pointerEvents="none" accessible={false} style={StyleSheet.absoluteFillObject}>
      <Svg width="100%" height="100%" viewBox="0 0 360 144" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id="sea" x1="0%" y1="0%" x2="100%" y2="75%">
            <Stop offset="0" stopColor="#233791" />
            <Stop offset=".47" stopColor="#3751D0" />
            <Stop offset=".78" stopColor="#6868F1" />
            <Stop offset="1" stopColor="#52B9EE" />
          </LinearGradient>
        </Defs>
        <Rect width="360" height="144" fill="url(#sea)" />
        {Array.from({ length: 14 }, (_, i) =>
          <Path key={i} d={`M${48 + 11*i} 154 C210 ${118 + 7*i} 206 ${-26 + 9*i} 375 ${10 + i*5}`}
            stroke="#BAF6FF" strokeWidth={0.8} opacity={0.09 + i*0.013} fill="none" />)}
      </Svg>
      <View style={{ position: 'absolute', top: 0, bottom: 0, right: 0, width: '44%' }}>
        <Svg width="100%" height="100%" viewBox="0 0 158 144">
          <Defs>
            <LinearGradient id="tile" x1="0%" y1="0%" x2="90%" y2="100%">
              <Stop offset="0" stopColor="#DBFCFF" stopOpacity=".91" />
              <Stop offset=".45" stopColor="#81B5FF" stopOpacity=".75" />
              <Stop offset="1" stopColor="#3851E8" stopOpacity=".68" />
            </LinearGradient>
          </Defs>
          <G transform="rotate(13 82 72)">
            <Rect x="56" y="32" width="78" height="84" rx="19" fill="#241D9C" opacity=".36" />
            <Rect x="54" y="27" width="78" height="84" rx="19" fill="#96FDFF" stroke="#B1FAFF" fillOpacity=".41" />
          </G>
          <G transform="rotate(-11 70 72)">
            <Rect x="31" y="31" width="82" height="88" rx="20" fill="#181C89" opacity=".34" />
            <Rect x="30" y="25" width="82" height="88" rx="20" fill="url(#tile)" stroke="#DCF8FF" strokeWidth="1.4" />
            <Path d="M46 61 V53 Q46 45 54 45 H62 M80 45 H88 Q96 45 96 53 V61 M46 77 V85 Q46 93 54 93 H62 M80 93 H88 Q96 93 96 85 V77"
              stroke="white" strokeWidth="4" strokeLinecap="round" fill="none" />
            <Path d="M58 56h10v10H58z M74 56h10v10H74z M58 72h10v10H58z M74 72h5v5h-5z M79 77h5v5h-5z" fill="white" />
            <Path d="M40 69 H102" stroke="#83FFF6" strokeWidth="2" strokeLinecap="round" />
          </G>
          <Path d="M124 12l2 7 7 2-7 2-2 7-2-7-7-2z M18 95l1.5 5L25 102l-5.5 1.5L18 109l-1.5-5.5L11 102l5.5-2z" fill="white" />
          <Circle cx="136" cy="99" r="2" fill="#B5FFF4" />
        </Svg>
      </View>
    </View>
  );
}
