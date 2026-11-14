import React, { useEffect, useRef, useState } from 'react';
import { AppState, Linking, View, Text, Pressable, StyleSheet } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { palettes, useAppearance } from './appearance';
export default function Scanner({ onScan, onCancel }: { onScan: (text: string) => void; onCancel: () => void }) {
  const colors = palettes[useAppearance().theme];
  const button = [styles.button, { backgroundColor: colors.secondary }];
  const label = { color: colors.ink };
  const [permission, request, check] = useCameraPermissions({ get: false });
  const [permissionError, setPermissionError] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [settingsError, setSettingsError] = useState(false);
  const [cameraError, setCameraError] = useState(false);
  const scanned = useRef(false);
  useEffect(() => {
    let active = true;
    const refresh = () => {
      void check().then(() => { if (active) setPermissionError(false); }, () => {
        if (active) setPermissionError(true);
      });
    };
    refresh();
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    return () => { active = false; subscription.remove(); };
  }, [check]);
  const requestPermission = async () => {
    setRequesting(true);
    setPermissionError(false);
    try { await request(); }
    catch { setPermissionError(true); }
    finally { setRequesting(false); }
  };
  const openSettings = () => {
    setSettingsError(false);
    void Linking.openSettings().catch(() => setSettingsError(true));
  };
  return <View style={{ gap: 20 }}>
    <Text accessibilityRole="header" style={[styles.title, label]}>扫描电脑上的配对二维码</Text>
    {permissionError ? <Text accessibilityRole="alert" style={label}>无法检查相机权限。可以打开系统设置，或直接粘贴配对信息。</Text> :
      !permission ? <Text accessibilityLiveRegion="polite" style={label}>正在检查相机权限…</Text> :
      permission.granted ? cameraError ? <>
        <Text accessibilityRole="alert" style={label}>相机暂时打不开。可以重试，或粘贴电脑上的配对信息。</Text>
        <Pressable accessibilityRole="button" onPress={() => setCameraError(false)} style={button}><Text style={label}>重试打开相机</Text></Pressable>
      </> : <CameraView style={styles.camera} barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onMountError={() => setCameraError(true)} onBarcodeScanned={({ data }) => {
          if (scanned.current) return;
          scanned.current = true;
          onScan(data);
        }} /> : <Text accessibilityLiveRegion="polite" style={label}>
        {permission.canAskAgain ? '允许使用相机后即可扫码。也可以粘贴电脑上的配对信息。' : '相机权限已关闭。可以到系统设置开启，或粘贴电脑上的配对信息。'}
      </Text>}
    {permissionError || (permission && !permission.granted && !permission.canAskAgain) ?
      <Pressable accessibilityRole="button" onPress={openSettings} style={button}><Text style={label}>打开系统设置</Text></Pressable> :
      permission && !permission.granted && <Pressable accessibilityRole="button" accessibilityState={{ disabled: requesting }} disabled={requesting}
        onPress={requestPermission} style={button}><Text style={label}>{requesting ? '正在请求权限…' : '允许使用相机'}</Text></Pressable>}
    {settingsError && <Text accessibilityRole="alert" style={label}>请在手机系统设置中找到「留一句」，再开启相机权限。</Text>}
    <Pressable accessibilityRole="button" onPress={onCancel} style={button}><Text style={label}>改用粘贴配对信息</Text></Pressable>
  </View>;
}
const styles = StyleSheet.create({ title: { fontSize: 22 }, button: { padding: 18, borderRadius: 12 }, camera: { height: 330, borderRadius: 20 } });
