import React from 'react';
import { Text, Pressable } from 'react-native';
import { palettes, useAppearance } from './appearance';
// Metro selects Scanner.native.tsx on Android; desktop does not request a camera.
export default function Scanner(_props: { onScan: (text: string) => void; onCancel: () => void }) {
  const colors = palettes[useAppearance().theme];
  return <Pressable accessibilityRole="button" onPress={_props.onCancel}>
    <Text style={{ color: colors.text }}>请用安卓端扫描电脑二维码，或手动粘贴配对信息。点击返回。</Text>
  </Pressable>;
}
