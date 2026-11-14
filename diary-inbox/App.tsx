import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, BackHandler, FlatList, Image, Keyboard, KeyboardAvoidingView, Linking, Modal, Platform, Pressable, ScrollView, StyleSheet, Switch as NativeSwitch, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import QRCode from 'react-native-qrcode-svg';
import { backupContents, compareBackupHistory, createGate, createRevision, diaryTagUsage, entryRevisions, exchangeWithPhotos, findRevision, markdownEntries, markdownRevision, mergeBundles, revisionHistoryFingerprint, localDate, parsePairing, validDate,
  MAX_BYTES, MAX_DIARY_TEXT, MAX_REVISIONS, MAX_REVISION_PARENTS, MAX_TAG_INPUT, MAX_TAG_LENGTH, MAX_TAGS, MOOD_LABELS, planTagRename, revisionJsonBytes, splitTags, tagKey, transferChanges, transferReceipt, vaultSnapshotBytes,
  AppLockChangedError, SyncPairingError, VaultCapacityError, type Bundle, type Content, type DesktopSyncStatus, type Entry, type Gate, type Mood, type Pairing, type Revision,
  type TransferChanges, type TransferEntryChange, type TransferReceipt, type VaultLimit } from './src/core';
import { backupFileContents, changeRecoveredDraft, changeSavedFilters, diaryReminder, download, draftStorage, listenForSharedText, loadSyncPhoto, localApi, openDraftOwner, pickBackup, pickDiaryPhoto, random, readEditorPhoto, readEditorPhotoUrl, requestReminderPermission, resetAppPassword, saveEditorPhoto, screenLock, store } from './src/platform';
import { parseDiaryBackup, type BackupPhoto } from './src/diary-backup';
import type { PhotoReference } from './src/photo-storage';
import { loadCurrentVault, Session } from './src/session';
import Scanner from './src/Scanner';
import DateField, { DateCalendar, DayGrid, RecordedMonthList } from './src/DateField';
import { dateInRange, dateMonth, monthRange, type DateRange } from './src/calendar';
import { reviewByMonth, reviewByYear, reviewMemories, reviewTopics } from './src/review';
import { reminderFrequencies, reminderMinute, reminderTime, type DiaryReminder, type ReminderFrequency, type ReminderStatus } from './src/reminder';
import { diarySearch, diarySearchContextParts, diarySearchExcerpt, diarySearchHits, filterDiaryHistory,
  historyFilterSuggestions, matchesDiaryContent, matchingDiaryMetadata, searchDiaryHistory, searchLiveVersions,
  type HistoryFilterKey, type HistoryVersionFilters } from './src/search';
import { isSavedFilterKey, loadSavedFilters, MAX_FILTER_NAME, removeHistoryFilter, renameSavedFilterTag, saveHistoryFilter,
  type HistoryFilters, type HistoryOrder, type SavedFilter } from './src/saved-filters';
import { fitMarkdownImport, markdownImportUsage, matchMarkdownImport, parseMarkdownEntries } from './src/markdown-import';
import { compareDiaryBodies } from './src/body-diff';
import { isWorkingDraftKey, loadWorkingDraft, loadWorkingDrafts, newDraftId, removeWorkingDraft, saveWorkingDraft, type StoredDraft, type WorkingDraft } from './src/working-drafts';
import { changeWritingTemplate, loadWritingTemplates, MAX_TEMPLATE_BODY, MAX_TEMPLATE_TITLE, MAX_TEMPLATES,
  type WritingTemplate } from './src/writing-templates';
import { AppearanceContext, loadAppearance, palettes, saveAppearance, textSizes, useAppearance,
  type Appearance, type Palette } from './src/appearance';

const tabs = [['write', '随手记'], ['history', '日记本'], ['review', '回顾'], ['sync', '我的']] as const;
type Tab = typeof tabs[number][0];
const prompts = [
  { title: '今天一句话', question: '如果只留一句话，今天你想记住什么？' },
  { title: '三件小事', question: '今天发生了哪三件小事？它们里有什么让你想多记一句？' },
  { title: '晚间复盘', question: '今天什么做得顺利？明天你想试试什么？' }
] as const;
type WritingPrompt = typeof prompts[number];
const monthLabel = (month: string) => `${month.slice(0, 4)} 年 ${Number(month.slice(5, 7))} 月`;
const leaveEditMessage = '请先保存修改、留作草稿或取消编辑';
type LockAction = 'enable' | 'change' | 'disable' | 'enableRecovery' | 'disableRecovery';
type OpeningStep = 'choose' | 'create' | 'receive';
const lockLabels: Record<LockAction, string> = {
  enable: '开启应用锁', change: '修改日记口令', disable: '关闭应用锁',
  enableRecovery: '开启锁屏找回', disableRecovery: '关闭锁屏找回'
};
type EditorValues = { date: string; text: string; tagsText: string; favorite: boolean; mood?: Mood; photo?: PhotoReference };
type Draft = EditorValues & { id?: string; checkpointId?: string; parents: string[]; saved: string; templateOnly?: true };
type ReviewSource = 'month' | 'anniversary' | 'random';
type VersionSearchScope = { query: string; filters?: HistoryVersionFilters };
type SelectedEntry = {
  vaultId: string; entryId: string; revisionId: string; reviewSource?: ReviewSource; fromSync?: true; compareConflict?: true;
  versionSearchScope?: VersionSearchScope; historicalMatchId?: string;
};
type EntryEdit = EditorValues & { checkpointId: string; revisionId: string; parents: string[]; originalParents: string[]; original: string };
const sameParentSelection = ({ parents, originalParents }: EntryEdit) =>
  parents.length === originalParents.length && parents.every(parent => originalParents.includes(parent));
type DeleteConfirmation = false | { kind: 'write'; revision?: Revision } | { kind: 'detail'; revision: Revision; resolving: boolean };
type ImportSource = { source: 'backup' | 'computer'; incoming: Bundle; photos?: BackupPhoto[] };
type ImportPreview = ImportSource & {
  before: Bundle | null; locked: boolean; updated?: boolean;
} & ({ limit: VaultLimit } | { limit?: undefined; changes: TransferChanges; affected: TransferEntryChange[] });
type BackupCheck = {
  vaultId: string;
  history: string;
  contents: ReturnType<typeof backupContents>;
  comparison: ReturnType<typeof compareBackupHistory>;
};
type TagRename = { source: string; destination: string; preview?: ReturnType<typeof planTagRename> };
type VerifiedBackup = { at: string; history: string };
type TimelineRow = { entry: Entry; heads: Revision[]; month?: string; trashPreview?: Content; matchingVersionCount?: number };
const syncDetailsPageSize = 20;
const relaxFilterLabels: Record<HistoryFilterKey, string> = {
  dates: '不限日期', tag: '不限标签', mood: '不限心情', favorites: '包含未收藏', photos: '不限照片', conflicts: '包含无冲突'
};
const fresh = (date = localDate()): Draft => ({ parents: [], text: '', date, tagsText: '', favorite: false, saved: '' });
const fingerprint = (d: EditorValues) => JSON.stringify([d.text, d.date, splitTags(d.tagsText), d.favorite, d.mood ?? null, d.photo?.id ?? null]);
const hasPendingWriting = (draft: Draft) => !!(draft.id || draft.text.trim() || draft.photo) && fingerprint(draft) !== draft.saved;
const editorErrors = {
  date: '请输入有效日期，格式为 YYYY-MM-DD。',
  text: '请输入日记正文或添加照片。'
};
type EditorField = keyof typeof editorErrors;
const invalidEditorField = (values: EditorValues): EditorField | null =>
  !validDate(values.date) ? 'date' : !values.text.trim() && !values.photo ? 'text' : null;
class EditorValidationError extends Error {}
const editorValues = (content: Content): EditorValues => ({
  date: content.date, text: content.text, tagsText: (content.tags ?? []).join('，'), favorite: content.favorite ?? false,
  mood: content.mood, photo: content.photo
});
const entryContent = ({ date, text, tagsText, favorite, mood, photo }: EditorValues): Content => {
  const tags = splitTags(tagsText);
  return { date, text, updatedAt: new Date().toISOString(), deleted: false,
    ...(tags.length ? { tags } : {}), ...(favorite ? { favorite } : {}), ...(mood ? { mood } : {}), ...(photo ? { photo } : {}) };
};
const transferKey = (kind: 'backup' | 'verified-backup' | 'backup-reminder' | 'import' | 'sync' | 'received', vaultId: string) => 'diary-transfer:' + kind + ':' + vaultId;
const memoryPreferenceKey = 'diary-review:show-memories';
const transferTime = (at: string) => new Date(at).toLocaleString('zh-CN');
const showError = (value: unknown, fallback: string) => value instanceof Error ? value.message : fallback;
const formatBytes = (bytes: number) => bytes < 1024 ? `${bytes} B`
  : bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1024 ** 2).toFixed(2)} MiB`;
type Capacity = { bytes: number; revisions: number };
const capacityFraction = ({ bytes, revisions }: Capacity) => Math.max(bytes / MAX_BYTES, revisions / MAX_REVISIONS);
function readReceipt(kind: 'import' | 'sync' | 'received', vaultId: string): TransferReceipt | null {
  const stored = draftStorage.get(transferKey(kind, vaultId));
  if (!stored) return null;
  const receipt = JSON.parse(stored) as TransferReceipt | null;
  if (receipt?.entryIds && (!Array.isArray(receipt.entryIds) || receipt.entryIds.length > MAX_REVISIONS ||
    receipt.entryIds.some(id => typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)))) return null;
  return receipt?.vaultId === vaultId && Number.isFinite(Date.parse(receipt.at)) &&
    receipt.changes && Object.values(receipt.changes).every(value => Number.isSafeInteger(value) && value >= 0)
    ? receipt : null;
}

function previewImport(source: ImportSource, before: Bundle | null, locked: boolean): ImportPreview {
  let merged: Bundle;
  try { merged = mergeBundles(before, source.incoming); }
  catch (error) {
    if (!(error instanceof VaultCapacityError)) throw error;
    return { ...source, before, locked, limit: error.limit };
  }
  const affected: TransferEntryChange[] = [];
  const changes = locked ? transferChanges(null, source.incoming) : transferChanges(before, merged, change => {
    affected.push(change);
  });
  // Surface moves to Trash and changed conflicts first.
  const priority = (row: TransferEntryChange) => row.kind === 'deleted' ? 0 : row.heads.length > 1 ? 1 : 2;
  affected.sort((a, b) => priority(a) - priority(b));
  return { ...source, before, locked, changes, affected };
}

function useStyles() {
  const { theme, textSize } = useAppearance();
  return stylesByAppearance[theme][textSize];
}
function Button({ title, onPress, secondary = false, disabled = false, selected, expanded, shortcut, accessibilityLabel, nativeID }: {
  title: string; onPress: () => void; secondary?: boolean; disabled?: boolean; selected?: boolean; expanded?: boolean; shortcut?: string;
  accessibilityLabel?: string;
  nativeID?: string;
}) {
  const s = useStyles();
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} nativeID={nativeID}
    accessibilityState={{ disabled, selected }} aria-expanded={expanded}
    {...(Platform.OS === 'web' && selected !== undefined ? { 'aria-pressed': selected } : {})}
    {...(Platform.OS === 'web' && shortcut ? { 'aria-keyshortcuts': shortcut } : {})}
    disabled={disabled} onPress={onPress}
    style={({ pressed }) => [s.button, secondary && s.secondary, disabled ? s.disabled : pressed && s.buttonPressed]}>
    <Text style={[s.buttonText, secondary && s.secondaryButtonText]}>{title}</Text>
  </Pressable>;
}
function Field(props: React.ComponentPropsWithRef<typeof TextInput>) {
  const { theme } = useAppearance();
  const s = useStyles();
  return <TextInput keyboardAppearance={theme} placeholderTextColor={palettes[theme].muted}
    {...props} style={[s.input, props.style]} />;
}
function DiaryBody({ value, onChangeText, disabled, placeholder, error }: {
  value: string; onChangeText: (text: string) => void; disabled: boolean; placeholder?: string; error?: string;
}) {
  const s = useStyles();
  const errorId = React.useId();
  const accessibility = Platform.OS === 'web'
    ? { 'aria-invalid': !!error, 'aria-describedby': error ? errorId : undefined }
    : { accessibilityHint: error };
  return <>
    <Field accessibilityLabel="日记正文" {...accessibility} multiline textAlignVertical="top" value={value}
      editable={!disabled} placeholder={placeholder} maxLength={MAX_DIARY_TEXT} style={s.editor} onChangeText={onChangeText} />
    {!!error && <Text nativeID={errorId} accessibilityRole="alert" accessibilityLiveRegion="polite" style={s.error}>{error}</Text>}
  </>;
}

function describeVersionFilters({ dates, tag, mood, favorites, photos }: HistoryVersionFilters) {
  return [dates && (dates.start === dates.end ? dates.start : `${dates.start} 至 ${dates.end}`),
    tag === null ? '未加标签' : tag && `标签 ${tag}`, mood && MOOD_LABELS[mood], favorites && '只看收藏',
    photos && '只看有照片'].filter(Boolean).join(' · ');
}

function describeHistoryFilters(filters: HistoryFilters) {
  const { query, includeHistory, conflicts, order } = filters;
  return [query && `关键词 ${query}`, includeHistory && '含历史版本', describeVersionFilters(filters), conflicts && '只看冲突',
    order === 'modified' ? '按最近修改' : order === 'date' ? '按日记日期' : undefined].filter(Boolean).join(' · ');
}

function SavedFilterPanel({ vaultId, current, busy, onApply }: {
  vaultId: string; current: HistoryFilters | null; busy: boolean; onApply: (filters: HistoryFilters) => void;
}) {
  const s = useStyles();
  const [items, setItems] = useState<SavedFilter[]>([]);
  const [name, setName] = useState('');
  const [removing, setRemoving] = useState<SavedFilter>();
  const [editing, setEditing] = useState<{ previous: SavedFilter; name: string; replacement: HistoryFilters | null }>();
  const [saving, setSaving] = useState(false);
  const disabled = busy || saving;
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    const reload = () => {
      try { setItems(loadSavedFilters(draftStorage, vaultId)); }
      catch { setError('无法读取本机的常用筛选。'); }
    };
    reload();
    if (Platform.OS !== 'web') return;
    const onStorage = (event: StorageEvent) => {
      if (isSavedFilterKey(vaultId, event.key)) reload();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [vaultId]);
  useEffect(() => {
    if (editing && !items.some(item => item.id === editing.previous.id)) {
      setEditing(undefined);
      setError('正在编辑的常用筛选已在其他窗口删除。');
    }
    if (removing && !items.some(item => item.id === removing.id)) setRemoving(undefined);
  }, [items, editing, removing]);
  const change = async (job: () => void, message: string, finish: () => void) => {
    setSaving(true);
    setError(''); setNotice('');
    try {
      await changeSavedFilters(vaultId, job);
      finish();
      setItems(loadSavedFilters(draftStorage, vaultId));
      setNotice(message);
    } catch (e) { setError(showError(e, '无法更新本机的常用筛选。')); }
    finally { setSaving(false); }
  };
  const beginEdit = (previous: SavedFilter) => {
    setRemoving(undefined);
    setError(''); setNotice('');
    setEditing({ previous, name: previous.name, replacement: null });
  };
  return <View style={s.card}>
    {!items.length && <Text style={s.body}>还没有常用筛选。</Text>}
    {items.map(item => <View key={item.id} style={s.versionRow}>
      <Text style={s.body} numberOfLines={2}>{describeHistoryFilters(item.filters)}</Text>
      <View style={s.actions}>
        <Button title={`应用「${item.name}」`} disabled={disabled} onPress={() => onApply(item.filters)} />
        <Button title={`编辑「${item.name}」`} secondary disabled={disabled} onPress={() => beginEdit(item)} />
        {removing?.id === item.id ? <>
          <Button title="确认删除筛选" secondary disabled={disabled} onPress={() => change(
            () => removeHistoryFilter(draftStorage, vaultId, removing), '已删除常用筛选。', () => setRemoving(undefined))} />
          <Button title="取消删除" secondary disabled={disabled} onPress={() => setRemoving(undefined)} />
        </> : <Button title={`删除「${item.name}」`} secondary disabled={disabled} onPress={() => {
          setEditing(undefined); setRemoving(item); setError(''); setNotice('');
        }} />}
      </View>
      {editing?.previous.id === item.id && <View style={s.tagField}>
        <Text accessibilityRole="header" style={s.sectionTitle}>编辑「{editing.previous.name}」</Text>
        <Field accessibilityLabel="编辑筛选名称" maxLength={MAX_FILTER_NAME}
          editable={!disabled} value={editing.name} onChangeText={name => setEditing({ ...editing, name })} />
        <Text style={s.body}>{editing.replacement ? '将保存的条件' : '已保存的条件'}</Text>
        <Text style={s.body}>{describeHistoryFilters(editing.replacement ?? editing.previous.filters)}</Text>
        <View style={s.actions}>
          {editing.replacement ? <Button title="恢复原条件" secondary disabled={disabled}
            onPress={() => setEditing({ ...editing, replacement: null })} />
            : current && <Button title="用当前条件替换" secondary disabled={disabled}
              onPress={() => setEditing({ ...editing, replacement: current })} />}
          <Button title="保存筛选修改" disabled={disabled || !editing.name.trim()} onPress={() => change(
            () => saveHistoryFilter(draftStorage, vaultId, {
              ...editing.previous, name: editing.name.trim(), filters: editing.replacement ?? editing.previous.filters
            }, editing.previous), '已更新常用筛选。', () => { setEditing(undefined); Keyboard.dismiss(); })} />
          <Button title="取消编辑筛选" secondary disabled={disabled} onPress={() => { setEditing(undefined); setError(''); }} />
        </View>
        {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
      </View>}
    </View>)}
    {!editing && (current ? <View style={s.tagField}>
      <Field accessibilityLabel="常用筛选名称" placeholder="给当前筛选命名" maxLength={MAX_FILTER_NAME}
        editable={!disabled} value={name} onChangeText={setName} />
      <Button title="保存当前筛选" disabled={disabled || !name.trim()} onPress={() => change(
        () => saveHistoryFilter(draftStorage, vaultId, { id: newDraftId(random), name: name.trim(), filters: current }),
        '已保存到常用筛选。', () => { setName(''); Keyboard.dismiss(); })} />
    </View> : <Text style={s.body}>设置筛选条件或选择「按最近修改」后可在这里保存。</Text>)}
    {!!error && !editing && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
    {!!notice && <Text accessibilityLiveRegion="polite" style={s.notice}>{notice}</Text>}
  </View>;
}

function Switch(props: React.ComponentProps<typeof NativeSwitch>) {
  const colors = palettes[useAppearance().theme];
  return <NativeSwitch trackColor={{ false: colors.controlBorder, true: colors.accent }}
    thumbColor={props.value ? colors.onAccent : colors.surface} {...props} />;
}

function WritingReminderSettings({ reminder, busy }: { reminder: DiaryReminder; busy: boolean }) {
  const s = useStyles();
  const [status, setStatus] = useState<ReminderStatus>();
  const [time, setTime] = useState('21:00');
  const [frequency, setFrequency] = useState<ReminderFrequency>('daily');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [error, setError] = useState('');
  const [permissionBlocked, setPermissionBlocked] = useState(false);
  const [timeError, setTimeError] = useState(false);
  const timeErrorId = React.useId();
  useEffect(() => {
    let active = true;
    const load = (initial: boolean) => reminder.status().then(next => {
      if (!active || savingRef.current) return;
      setStatus(next);
      if (initial && next.minute !== null) {
        setTime(reminderTime(next.minute));
        setFrequency(next.frequency ?? 'daily');
      }
      if (next.allowed) setPermissionBlocked(false);
    }).catch(() => { if (active && !savingRef.current) setError('无法读取提醒设置，请重新打开「我的」。'); });
    void load(true);
    const subscription = AppState.addEventListener('change', next => { if (next === 'active') void load(false); });
    return () => { active = false; subscription.remove(); };
  }, [reminder]);
  const enabled = status?.minute != null;
  const blocked = permissionBlocked || (enabled && status?.allowed === false);
  const configure = async (enable: boolean) => {
    if (!status || savingRef.current) return;
    const minute = enable ? reminderMinute(time) : null;
    if (enable && minute === null) { setTimeError(true); return; }
    savingRef.current = true;
    setSaving(true); setError(''); setTimeError(false);
    try {
      if (enable && !await requestReminderPermission()) { setPermissionBlocked(true); return; }
      const next = await reminder.configure(minute, frequency);
      setStatus(next);
      setPermissionBlocked(enable && !next.allowed);
      if (enable && minute !== null && next.minute === minute && next.allowed) setTime(reminderTime(minute));
    } catch { setError('无法更新提醒，请重试。'); }
    finally { savingRef.current = false; setSaving(false); }
  };
  return <View style={s.card}>
    <Text accessibilityRole="header" style={s.sectionTitle}>写日记提醒</Text>
    {status && <>
      <Text accessibilityLiveRegion="polite" style={s.body}>{enabled && status.allowed
        ? `${reminderFrequencies[status.frequency ?? 'daily']} ${reminderTime(status.minute!)} 左右提醒`
        : blocked ? '系统通知已关闭，允许后才会收到提醒。' : '提醒未开启'}</Text>
      <View style={s.tagField}>
        <Text style={s.body}>提醒频率</Text>
        <View style={s.actions}>{(Object.keys(reminderFrequencies) as ReminderFrequency[]).map(value =>
          <Button key={value} title={reminderFrequencies[value]} selected={frequency === value} secondary={frequency !== value}
            disabled={busy || saving} onPress={() => setFrequency(value)} />)}
        </View>
      </View>
      <View style={s.tagField}>
        <Text style={s.body}>提醒时间（24 小时制）</Text>
        <Field accessibilityLabel="提醒时间" accessibilityHint={timeError ? '请输入有效时间，例如 21:00' : '例如 21:00'}
          aria-invalid={timeError} aria-describedby={timeError ? timeErrorId : undefined}
          value={time} placeholder="21:00" maxLength={8} autoCorrect={false} editable={!busy && !saving}
          onChangeText={text => { setTime(text); setTimeError(false); }} />
        {timeError && <Text nativeID={timeErrorId} accessibilityRole="alert" style={s.error}>请输入有效时间，例如 21:00。</Text>}
      </View>
      <View style={s.actions}>
        <Button title={enabled ? '保存提醒设置' : '开启提醒'} disabled={busy || saving} onPress={() => void configure(true)} />
        {enabled && <Button title="关闭提醒" secondary disabled={busy || saving} onPress={() => void configure(false)} />}
        {blocked && <Button title="打开系统设置" secondary disabled={busy || saving}
          onPress={() => void Linking.openSettings().catch(() => setError('无法打开系统设置，请从手机设置里开启通知。'))} />}
      </View>
    </>}
    <Text style={s.muted}>提醒只在这台手机上生效。系统可能延后送达，通知不会显示日记内容。</Text>
    {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
  </View>;
}

function AppearanceSettings({ onChange, busy }: { onChange: (value: Appearance) => void; busy: boolean }) {
  const appearance = useAppearance();
  const s = useStyles();
  const [error, setError] = useState('');
  const change = (patch: Partial<Appearance>) => {
    try { onChange({ ...appearance, ...patch }); setError(''); }
    catch { setError('外观设置保存失败，请重试'); }
  };
  return <View style={s.card}>
    <Text accessibilityRole="header" style={s.sectionTitle}>外观</Text>
    <View style={s.tagField}>
      <Text style={s.body}>配色</Text>
      <View style={s.actions}>
        <Button title="浅色" selected={appearance.theme === 'light'} secondary={appearance.theme !== 'light'}
          disabled={busy} onPress={() => change({ theme: 'light' })} />
        <Button title="深色" selected={appearance.theme === 'dark'} secondary={appearance.theme !== 'dark'}
          disabled={busy} onPress={() => change({ theme: 'dark' })} />
      </View>
    </View>
    <View style={s.tagField}>
      <Text style={s.body}>正文字号</Text>
      <View style={s.actions}>
        {(Object.keys(textSizes) as Appearance['textSize'][]).map(textSize => <Button key={textSize}
          title={textSizes[textSize].label} selected={appearance.textSize === textSize} secondary={appearance.textSize !== textSize}
          disabled={busy} onPress={() => change({ textSize })} />)}
      </View>
    </View>
    <Text accessibilityLabel="正文预览：今天，留一点给自己。" style={s.readText}>今天，留一点给自己。</Text>
    {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
  </View>;
}

function TemplateSettings({ templates, onChange, busy }: {
  templates: WritingTemplate[]; onChange: (templates: WritingTemplate[]) => void; busy: boolean;
}) {
  const s = useStyles();
  const [form, setForm] = useState<{ previous?: WritingTemplate; title: string; body: string } | null>(null);
  const [removing, setRemoving] = useState<WritingTemplate | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const commit = (previous: WritingTemplate | undefined, next: WritingTemplate | null) => {
    try {
      onChange(changeWritingTemplate(draftStorage, previous, next));
      setForm(null); setRemoving(null); setError('');
      setMessage(next ? '模板已保存' : '模板已删除');
    } catch (value) {
      setError(showError(value, '写作模板保存失败'));
      setMessage('');
    }
  };
  const edit = (previous?: WritingTemplate) => {
    setForm({ previous, title: previous?.title ?? '', body: previous?.body ?? '' });
    setRemoving(null); setError(''); setMessage('');
  };
  return <View style={s.card}>
    <Text accessibilityRole="header" style={s.sectionTitle}>写作模板</Text>
    {!!message && <Text accessibilityLiveRegion="polite" style={s.body}>{message}</Text>}
    {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
    {form ? <>
      <View style={s.tagField}>
        <Text style={s.body}>模板标题</Text>
        <Field accessibilityLabel="模板标题" value={form.title} editable={!busy} maxLength={MAX_TEMPLATE_TITLE}
          onChangeText={title => setForm({ ...form, title })} />
      </View>
      <View style={s.tagField}>
        <Text style={s.body}>模板内容</Text>
        <Field accessibilityLabel="模板内容" value={form.body} multiline textAlignVertical="top"
          style={s.templateBody} editable={!busy} maxLength={MAX_TEMPLATE_BODY}
          onChangeText={body => setForm({ ...form, body })} />
      </View>
      <View style={s.actions}>
        <Button title="保存模板" disabled={busy || !form.title.trim() || !form.body.trim()} onPress={() => {
          commit(form.previous, { id: form.previous?.id ?? newDraftId(random), title: form.title.trim(), body: form.body });
        }} />
        <Button title="取消" secondary disabled={busy} onPress={() => { setForm(null); setError(''); }} />
      </View>
    </> : <>
      {templates.length === 0 && <Text style={s.body}>添加一份常用的写作提纲，以后可以插入空白日记。</Text>}
      {templates.map(template => <View key={template.id} style={s.versionRow}>
        <Text accessibilityRole="header" style={s.entryDate}>{template.title}</Text>
        <Text numberOfLines={2} style={s.body}>{template.body}</Text>
        {removing?.id === template.id ? <View style={s.actions}>
          <Button title="确认删除模板" disabled={busy} onPress={() => commit(removing, null)} />
          <Button title="取消删除" secondary disabled={busy} onPress={() => { setRemoving(null); setError(''); }} />
        </View> : <View style={s.actions}>
          <Button title="编辑模板" secondary disabled={busy} onPress={() => edit(template)} />
          <Button title="删除模板" secondary disabled={busy} onPress={() => {
            setRemoving(template); setError(''); setMessage('');
          }} />
        </View>}
      </View>)}
      {templates.length < MAX_TEMPLATES && <View style={s.actions}>
        <Button title="添加模板" disabled={busy} onPress={() => edit()} />
      </View>}
    </>}
  </View>;
}

function TagsField({ value, onChangeText, disabled, availableTags }: {
  value: string;
  onChangeText: (text: string) => void;
  disabled: boolean;
  availableTags: readonly string[];
}) {
  const s = useStyles();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(12);
  const selectedTags = splitTags(value);
  const selectedKeys = new Set(selectedTags.map(tagKey));
  const selectedText = selectedTags.join('，');
  const atLimit = selectedTags.length >= MAX_TAGS;
  const queryKey = tagKey(query);
  const matching = open ? availableTags.filter(tag => tagKey(tag).includes(queryKey)) : [];
  return <View style={s.tagField}>
    <Text style={s.body}>标签（可选，用逗号分隔）</Text>
    <Field accessibilityLabel="日记标签" placeholder="读书，周末" value={value}
      editable={!disabled} maxLength={MAX_TAG_INPUT} autoCorrect={false} onChangeText={onChangeText} />
    {availableTags.length > 0 && <View style={s.actions}>
      <Button title={open ? '收起已有标签' : '选已有标签'} secondary expanded={open} disabled={disabled} onPress={() => {
        setOpen(!open); setQuery(''); setLimit(12);
      }} />
    </View>}
    {open && availableTags.length > 0 && <View style={s.tagChoices}>
      <Field accessibilityLabel="查找已有标签" placeholder="查找已有标签" value={query} editable={!disabled}
        autoCorrect={false} onChangeText={text => { setQuery(text); setLimit(12); }} />
      {atLimit && <Text accessibilityLiveRegion="polite" style={s.muted}>已选满 {MAX_TAGS} 个标签</Text>}
      {matching.length ? <View style={s.actions}>
        {matching.slice(0, limit).map(tag => {
          const key = tagKey(tag);
          const selected = selectedKeys.has(key);
          const nextText = selectedText ? `${selectedText}，${tag}` : tag;
          const unavailable = disabled || (!selected && (atLimit || nextText.length > MAX_TAG_INPUT));
          return <Pressable key={key} accessibilityRole="button" accessibilityLabel={tag}
            accessibilityState={{ selected, disabled: unavailable }}
            {...(Platform.OS === 'web' ? { 'aria-pressed': selected } : {})}
            disabled={unavailable} onPress={() => {
              onChangeText(selected ? selectedTags.filter(label => tagKey(label) !== key).join('，') : nextText);
            }} style={({ pressed }) => [s.button, s.tagChoice, !selected && s.secondary,
              unavailable ? s.disabled : pressed && s.buttonPressed]}>
            <Text style={[s.buttonText, !selected && s.secondaryButtonText]}>{tag}</Text>
          </Pressable>;
        })}
      </View> : <Text accessibilityLiveRegion="polite" style={s.muted}>没有匹配的标签</Text>}
      {matching.length > limit && <View style={s.actions}>
        <Button title="显示更多已有标签" secondary disabled={disabled} onPress={() => setLimit(limit + 12)} />
      </View>}
    </View>}
  </View>;
}

const moods = Object.keys(MOOD_LABELS) as Mood[];
function MoodOptions({ value, onChange, disabled, clearLabel }: {
  value?: Mood; onChange: (mood?: Mood) => void; disabled: boolean; clearLabel: string;
}) {
  const s = useStyles();
  return <View style={s.actions}>
    {moods.map(mood => <Button key={mood} title={MOOD_LABELS[mood]} selected={value === mood}
      secondary={value !== mood} disabled={disabled} onPress={() => onChange(mood)} />)}
    {value && <Button title={clearLabel} secondary disabled={disabled} onPress={() => onChange()} />}
  </View>;
}

function MoodField({ value, onChange, disabled }: {
  value?: Mood; onChange: (mood?: Mood) => void; disabled: boolean;
}) {
  const s = useStyles();
  const [open, setOpen] = useState(false);
  return <View style={s.tagField}>
    <View style={s.actions}>
      <Button title={value ? `心情：${MOOD_LABELS[value]}` : '添加心情（可选）'} secondary expanded={open}
        disabled={disabled} onPress={() => setOpen(!open)} />
    </View>
    {open && <MoodOptions value={value} clearLabel="清除心情" disabled={disabled} onChange={mood => {
      onChange(mood); setOpen(false);
    }} />}
  </View>;
}

function SearchText({ text, pattern }: { text: string; pattern?: RegExp }) {
  const s = useStyles();
  if (!pattern) return text;
  return text.split(pattern).map((part, index) => index % 2 === 1
    ? <Text key={index} style={s.searchMatch}>{part}</Text>
    : part);
}

function ReadingSearchHits({ content, pattern, busy }: { content: Content; pattern?: RegExp; busy: boolean }) {
  const s = useStyles();
  const { text } = content;
  const hits = useMemo(() => pattern ? diarySearchHits(text, pattern) : [], [text, pattern]);
  const [index, setIndex] = useState(0);
  const [jump, setJump] = useState<string | null>(null);
  useEffect(() => { setIndex(0); setJump(null); }, [text, pattern]);
  const fields = pattern ? matchingDiaryMetadata(content, pattern) : [];
  const fieldSummary = fields.length > 0 && <Text style={s.body}>
    搜索命中 · {(hits.length ? ['正文', ...fields] : fields).join('、')}
  </Text>;
  if (!hits.length) return fieldSummary || null;
  const active = Math.min(index, hits.length - 1);
  const { before, match, after } = diarySearchContextParts(text, hits[active]);
  const target = jump === null ? NaN : Number(jump);
  const canJump = Number.isInteger(target) && target >= 1 && target <= hits.length;
  const jumpToMatch = () => {
    if (busy || !canJump) return;
    Keyboard.dismiss();
    setIndex(target - 1);
  };
  return <View style={s.versionPreview}>
    {fieldSummary}
    <Text accessibilityLiveRegion="polite" style={s.body}>正文命中 {active + 1} / {hits.length}</Text>
    <Text selectable style={s.readText}>{before}<Text style={s.searchMatch}>{match}</Text>{after}</Text>
    {hits.length > 1 && <View style={s.actions}>
      <Button title="上一处命中" secondary disabled={busy || active === 0} onPress={() => setIndex(active - 1)} />
      <Button title="下一处命中" secondary disabled={busy || active === hits.length - 1} onPress={() => setIndex(active + 1)} />
      {hits.length > 5 && <Button title={jump === null ? '跳到指定命中' : '收起命中跳转'} secondary disabled={busy}
        expanded={jump !== null} onPress={() => setJump(jump === null ? '' : null)} />}
    </View>}
    {jump !== null && <View style={s.tagField}>
      <Text style={s.body}>输入命中序号（1–{hits.length}）</Text>
      <Field accessibilityLabel="命中序号" inputMode="numeric" keyboardType="number-pad" returnKeyType="go"
        value={jump} editable={!busy} onChangeText={value => setJump(value.replace(/[^0-9]/g, ''))}
        onSubmitEditing={jumpToMatch} />
      <View style={s.actions}><Button title="跳转" disabled={busy || !canJump} onPress={jumpToMatch} /></View>
    </View>}
  </View>;
}

function EntryMetadata({ content, search, onBrowseTag, disabled = false }: {
  content: Content; search?: RegExp; onBrowseTag?: (tag: string) => void; disabled?: boolean;
}) {
  const s = useStyles();
  if (!content.tags?.length && !content.favorite && !content.mood) return null;
  return <View style={[s.metadata, onBrowseTag && s.readingMetadata]}>
    {content.favorite && <Text style={s.favoriteBadge}>★ 已收藏</Text>}
    {content.mood && <Text style={s.moodBadge}>心情：<SearchText text={MOOD_LABELS[content.mood]} pattern={search} /></Text>}
    {content.tags?.map(tag => onBrowseTag ?
      <Pressable key={tagKey(tag)} accessibilityRole="button" accessibilityLabel={`查看标签「${tag}」的日记`}
        accessibilityState={{ disabled }} disabled={disabled} onPress={() => onBrowseTag(tag)}
        style={({ pressed }) => [s.button, s.secondary, s.tagChoice, disabled ? s.disabled : pressed && s.buttonPressed]}>
        <Text style={[s.buttonText, s.secondaryButtonText]}><SearchText text={tag} pattern={search} /> ›</Text>
      </Pressable> :
      <Text key={tagKey(tag)} style={s.tagBadge}><SearchText text={tag} pattern={search} /></Text>)}
  </View>;
}

function EntryCard({ entry, heads, disabled, onOpen, trashPreview, activeRevision, search, showModified, idPrefix, matchingVersionCount }: {
  entry: Entry;
  heads: Revision[];
  disabled: boolean;
  onOpen: (entry: Entry, revisionId: string) => void;
  trashPreview?: Content;
  activeRevision?: string;
  search?: RegExp;
  showModified?: boolean;
  idPrefix?: string;
  matchingVersionCount?: number;
}) {
  const s = useStyles();
  const [focusedHead, setFocusedHead] = useState<string | null>(null);
  const inTrash = entry.heads.every(head => head.content.deleted);
  const conflicted = entry.heads.length > 1 && !inTrash;
  return <View style={s.entry}>
    {conflicted && <Text style={[s.conflict, s.conflictCardLabel]}>有多个版本</Text>}
    {heads.map(head => {
      const content = trashPreview ?? head.content;
      const { date, deleted, favorite, tags, mood } = content;
      const active = head.id === activeRevision;
      const preview = deleted ? '此版本已删除' : content.text;
      const excerpt = search && !deleted ? diarySearchExcerpt(preview, search) : preview;
      const snippet = excerpt.trim().slice(0, 48).replace(/\s+/g, ' ');
      const action = inTrash ? '查看已删除日记' : conflicted ? '查看日记版本' : '查看日记';
      const modified = showModified && !deleted ? `修改于 ${transferTime(content.updatedAt)}` : '';
      const historical = matchingVersionCount !== undefined && !entry.heads.some(version => version.id === head.id);
      const versionLabel = [historical && '历史版本', (matchingVersionCount ?? 0) > 1 && `${matchingVersionCount} 个版本符合条件`]
        .filter(Boolean).join(' · ');
      const label = [action, date, snippet, favorite ? '已收藏' : '', mood ? `心情：${MOOD_LABELS[mood]}` : '',
        tags?.length ? '标签：' + tags.join('、') : '', content.photo ? '有照片' : '', modified, versionLabel]
        .filter(Boolean).join('，');
      return <Pressable key={head.id} accessibilityRole="button" accessibilityState={{ disabled }}
        nativeID={idPrefix ? `${idPrefix}-${head.id}` : undefined}
        {...(active && Platform.OS === 'web' ? { 'aria-current': 'true' } : {})}
        accessibilityLabel={label} onFocus={() => setFocusedHead(head.id)} onBlur={() => setFocusedHead(null)}
        onPress={() => onOpen(entry, head.id)} disabled={disabled}
        style={({ pressed }) => [s.entryTarget, active && s.entryActive, focusedHead === head.id && s.entryFocused,
          pressed && s.entryPressed, disabled && { opacity: 0.65 }]}>
        <View style={s.row}>
          <Text style={s.entryDate}><SearchText text={date} pattern={search} /></Text>
          <Text accessible={false} aria-hidden style={s.entryArrow}>›</Text>
        </View>
        {inTrash && <Text style={s.body}>删除于 {new Date(head.content.updatedAt).toLocaleString('zh-CN')}</Text>}
        {!!versionLabel && <Text style={s.muted}>{versionLabel}</Text>}
        {!!modified && <Text style={s.muted}>{modified}</Text>}
        <Text style={s.entryText} numberOfLines={4}><SearchText text={excerpt} pattern={deleted ? undefined : search} /></Text>
        {content.photo && <Text style={s.muted}>有照片</Text>}
        {!deleted && <EntryMetadata content={content} search={search} />}
      </Pressable>;
    })}
  </View>;
}

function TransferSummary({ changes, previewOnly = false }: { changes: TransferChanges; previewOnly?: boolean }) {
  const s = useStyles();
  if (previewOnly) return <Text style={s.body}>
    {changes.added} 条日记 · {changes.revisions} 个历史版本 · {changes.conflicts} 条有冲突
  </Text>;
  if (!changes.revisions) return <Text style={s.body}>没有新版本</Text>;
  return <View style={s.tagField}>
    <Text style={s.body}>新增或恢复 {changes.added} 条 · 更新 {changes.updated} 条 · 移入回收站 {changes.deleted} 条</Text>
    <Text style={s.body}>收到 {changes.revisions} 个版本 · {changes.conflicts} 条有冲突</Text>
  </View>;
}

function CapacityMeter({ title, used, max, label }: { title: string; used: number; max: number; label: string }) {
  const s = useStyles();
  const percent = Math.min(100, Math.floor(used * 100 / max));
  return <View style={s.tagField}>
    <View style={s.row}><Text style={s.body}>{title}</Text><Text style={s.body}>{label}</Text></View>
    <View style={s.capacityTrack} accessibilityRole="progressbar" accessibilityLabel={title}
      accessibilityValue={{ min: 0, max: 100, now: percent, text: label }}>
      <View style={[s.capacityFill, { width: `${percent}%` }]} />
    </View>
  </View>;
}

function CapacityDetails({ capacity }: { capacity: Capacity }) {
  const s = useStyles();
  const fraction = capacityFraction(capacity);
  return <View style={s.capacityDetails}>
    <Text accessibilityRole="header" style={s.sectionTitle}>日记库容量</Text>
    <CapacityMeter title="数据大小" used={capacity.bytes} max={MAX_BYTES} label={`${formatBytes(capacity.bytes)} / 16 MiB`} />
    <CapacityMeter title="历史版本" used={capacity.revisions} max={MAX_REVISIONS}
      label={`${capacity.revisions.toLocaleString('zh-CN')} / 20,000`} />
    {fraction >= 0.85 && <Text style={s.warning}>{fraction >= 1 ? '日记库已满。' : '日记库接近上限。'}
      历史版本和回收站记录也计入容量。</Text>}
  </View>;
}

function CapacitySaveNotice({ limit, busy, exportError, onBackup, onDraft, fallback }: {
  limit: VaultLimit; busy: boolean; exportError: string; onBackup: () => void; onDraft: () => void;
  fallback: React.ReactNode;
}) {
  const s = useStyles();
  return <View style={s.warning}>
    <Text accessibilityRole="alert" style={s.body}>{new VaultCapacityError(limit).message}。本次修改仍在编辑框中。</Text>
    <Text style={s.body}>可以分别导出已保存的日记和当前草稿。两个文件均为明文。</Text>
    <View style={s.actions}>
      <Button title="备份已保存的日记" secondary disabled={busy} onPress={onBackup} />
      <Button title="导出当前草稿文本" secondary disabled={busy} onPress={onDraft} />
    </View>
    {fallback}
    {!!exportError && <Text accessibilityRole="alert" style={s.error}>{exportError}</Text>}
  </View>;
}

function BackupCheckCard({ check, stale, busy, onClose }: { check: BackupCheck; stale: boolean; busy: boolean; onClose: () => void }) {
  const s = useStyles();
  const [limit, setLimit] = useState(0);
  const { active, trashed, conflicts, revisions, firstDate, lastDate } = check.contents;
  const comparison = check.comparison;
  return <View style={s.warning}>
    <Text accessibilityRole="header" style={s.sectionTitle}>备份文件可读取</Text>
    <View accessibilityLiveRegion="polite" style={s.tagField}>
      <Text style={s.body}>{active} 条日记 · 回收站 {trashed} 条 · {revisions} 个历史版本</Text>
      {!!firstDate && <Text style={s.body}>日记日期 {firstDate}{lastDate !== firstDate ? ` 至 ${lastDate}` : ''}</Text>}
      {conflicts > 0 && <Text style={s.body}>{conflicts} 条有冲突</Text>}
      {stale && <Text style={s.body}>本机日记已更新，以下比较结果为上次检查时的记录。</Text>}
      {comparison ? <>
        <Text style={s.body}>这是当前日记本的备份。</Text>
        {comparison.mismatched > 0 ? <Text accessibilityRole="alert" style={s.error}>
          有 {comparison.mismatched} 个版本编号相同、内容不同，无法合并这份备份。
        </Text> : <>
          <Text style={s.body}>{comparison.localOnly > 0
            ? `${comparison.missingEntries.length} 条日记的 ${comparison.localOnly} 个版本未包含在这份备份中。`
            : '这份备份包含检查时本机的所有已保存版本。'}</Text>
          {comparison.backupOnly > 0 && <Text style={s.body}>备份另有 {comparison.backupOnly} 个本机没有的版本。</Text>}
        </>}
      </> : <Text style={s.body}>这是另一个日记本的备份，可在空白设备恢复。</Text>}
    </View>
    {!!comparison?.missingEntries.length && <>
      <Button title={limit ? '收起缺失版本详情' : '查看缺失版本详情'} expanded={!!limit} secondary disabled={busy}
        onPress={() => setLimit(limit ? 0 : 10)} />
      {comparison.missingEntries.slice(0, limit).map(({ version, saved, deleted }) => <View key={version.entryId} style={s.versionRow}>
        <Text style={s.entryDate}>{version.content.date} · {[saved ? `${saved} 个内容版本` : '', deleted ? `${deleted} 次删除` : ''].filter(Boolean).join(' · ')}</Text>
        <Text style={s.entryText} numberOfLines={2}>{version.content.deleted ? '最近缺少的版本是删除记录' : version.content.text.slice(0, 200)}</Text>
      </View>)}
      {limit > 0 && limit < comparison.missingEntries.length && <Button title="显示更多日记" secondary disabled={busy}
        onPress={() => setLimit(limit + 10)} />}
    </>}
    <View style={s.actions}><Button title="关闭检查结果" secondary disabled={busy} onPress={onClose} /></View>
  </View>;
}

function ImportDialog({ title, busy, children, actions, onCancel }: {
  title: string; busy: boolean; children: React.ReactNode; actions: React.ReactNode; onCancel: () => void;
}) {
  const s = useStyles();
  return <Modal visible transparent animationType="none" accessibilityLabel={title} onRequestClose={() => {
    if (!busy) onCancel();
  }}>
    <SafeAreaView style={s.shareOverlay}>
      <View style={[s.card, s.sharePanel, s.importPanel]} accessibilityViewIsModal>
        <View {...(Platform.OS === 'web' ? { tabIndex: -1 } : {})}>
          <Text accessibilityRole="header" style={s.sectionTitle}>{title}</Text>
        </View>
        <ScrollView style={s.importSummary} contentContainerStyle={s.tagField}>{children}</ScrollView>
        {actions}
      </View>
    </SafeAreaView>
  </Modal>;
}

const PhotoAccess = React.createContext<{
  load: (photo: PhotoReference) => Promise<string>;
  save: (photo: PhotoReference, reportError: (message: string) => void) => Promise<void>;
} | null>(null);

function DiaryPhotoView({ photo, busy, preview = false }: { photo: PhotoReference; busy: boolean; preview?: boolean }) {
  const s = useStyles();
  const { height } = useWindowDimensions();
  const access = React.useContext(PhotoAccess);
  const loadPhoto = access?.load;
  const [open, setOpen] = useState(false);
  const [uri, setUri] = useState('');
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<{ text: string; error?: true }>();
  const visible = preview || open;
  useEffect(() => {
    if (!visible || !loadPhoto) return;
    let active = true;
    setError(''); setUri('');
    void loadPhoto(photo).then(uri => { if (active) setUri(uri); })
      .catch(() => { if (active) setError('照片暂时无法读取'); });
    return () => { active = false; };
  }, [visible, loadPhoto, photo, attempt]);
  if (!access) return null;
  const close = () => { setOpen(false); setSaveFeedback(undefined); };
  const buttonText = Platform.OS === 'web' ? '下载原图' : '分享原图';
  const save = async () => {
    setSaving(true);
    setSaveFeedback(undefined);
    try {
      let failed = false;
      await access.save(photo, message => { failed = true; setSaveFeedback({ text: message, error: true }); });
      if (!failed && Platform.OS === 'web') setSaveFeedback({ text: '已发起原图下载' });
    } finally { setSaving(false); }
  };
  const image = error ? <View style={s.tagField}>
    <Text accessibilityRole="alert" style={s.error}>{error}</Text>
    <View style={s.actions}><Button title="重新读取照片" secondary disabled={busy} onPress={() => setAttempt(previous => previous + 1)} /></View>
  </View> : uri ?
    <Image source={{ uri }} accessibilityLabel="日记照片" accessible resizeMode="contain"
      style={preview && !open ? s.photoPreview : [s.photoLarge, { height: Math.min(640, Math.max(96, height - 200)) }]}
      onError={() => setError('无法显示这张照片')} /> : <Text accessibilityLiveRegion="polite" style={s.muted}>正在读取照片…</Text>;
  return <View style={s.tagField}>
    {preview && !open && image}
    <View style={s.actions}>
      <Button title="查看照片" secondary disabled={busy} onPress={() => setOpen(true)} />
    </View>
    {open && <ImportDialog title="日记照片" busy={saving} onCancel={close} actions={<View style={s.tagField}>
      {saveFeedback && <Text accessibilityRole={saveFeedback.error ? 'alert' : undefined} accessibilityLiveRegion="polite"
        style={saveFeedback.error ? s.error : s.muted}>{saveFeedback.text}</Text>}
      <View style={s.actions}>
        <Button title={saving ? '正在准备原图…' : buttonText} disabled={busy || saving || !uri} onPress={() => void save()} />
        <Button title="关闭照片" secondary disabled={saving} onPress={close} />
      </View>
    </View>}>
      {image}
    </ImportDialog>}
  </View>;
}

function PhotoField({ photo, busy, onChange }: { photo?: PhotoReference; busy: boolean; onChange: (remove: boolean) => void }) {
  const s = useStyles();
  return <View style={s.tagField}>
    {photo && <DiaryPhotoView key={photo.id} photo={photo} busy={busy} preview />}
    <View style={s.actions}>
      <Button title={photo ? '更换照片' : '添加照片'} secondary disabled={busy} onPress={() => onChange(false)} />
      {photo && <Button title="移除照片" secondary disabled={busy} onPress={() => onChange(true)} />}
    </View>
  </View>;
}

function VersionExport({ version, busy, onExport, accessibilityLabel }: {
  version: Revision; busy: boolean; onExport: (version: Revision, reportError: (message: string) => void) => Promise<boolean>;
  accessibilityLabel?: string;
}) {
  const s = useStyles();
  const [preview, setPreview] = useState<Revision | null>(null);
  const [error, setError] = useState('');
  return <>
    <Button title="导出此版本…" accessibilityLabel={accessibilityLabel} secondary disabled={busy} onPress={() => {
      setError('');
      setPreview(version);
    }} />
    {preview && <ImportDialog title="导出单篇日记" busy={busy} onCancel={() => setPreview(null)} actions={<View style={s.actions}>
      <Button title="确认导出 Markdown" disabled={busy} onPress={async () => {
        setError('');
        if (await onExport(preview, setError)) setPreview(null);
      }} />
      <Button title="取消" secondary disabled={busy} onPress={() => setPreview(null)} />
    </View>}>
      <Text style={s.entryDate}>{preview.content.date} · 保存于 {transferTime(preview.content.updatedAt)}</Text>
      <Text style={s.body}>文件包含这一版本的明文正文和日记信息。</Text>
      {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
    </ImportDialog>}
  </>;
}

function ImportPreviewCard({ preview, busy, error, onConfirm, onCancel }: {
  preview: ImportPreview;
  busy: boolean;
  error?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const s = useStyles();
  const title = preview.source === 'backup' ? '备份预览' : '接收预览';
  const summary = <>
    {preview.updated && <Text accessibilityLiveRegion="polite" style={s.notice}>本机日记刚刚有更新，请核对新的导入预览</Text>}
    {preview.limit ? <View style={s.tagField}>
      <Text accessibilityRole="alert" style={s.error}>合并后{new VaultCapacityError(preview.limit).message}。未导入任何版本。</Text>
      {!preview.locked && preview.before && <CapacityDetails capacity={{
        bytes: vaultSnapshotBytes(preview.before), revisions: preview.before.revisions.length
      }} />}
      <Text style={s.body}>{preview.locked ? '关闭预览后可打开本机日记。' : '关闭预览后可继续使用本机日记，也可导出本机备份。'}</Text>
    </View> : <>
      <TransferSummary changes={preview.changes} previewOnly={preview.locked} />
      {preview.locked && <Text style={s.body}>{preview.before
        ? '打开日记本后可查看合并结果。' : '确认后可用这份备份打开日记本。'}</Text>}
      {!preview.locked && preview.changes.conflicts > 0 && <Text style={s.body}>冲突版本会全部保留，可在日记本里合并。</Text>}
      {!!preview.affected.length && <ImportEntryChanges key={preview.updated ? 'updated' : 'initial'}
        rows={preview.affected} busy={busy} />}
    </>}
    {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
  </>;
  const actions = <View style={s.actions}>
    {!preview.limit && <Button title={preview.source === 'backup' ? '确认导入' : '确认接收'} disabled={busy} onPress={onConfirm} />}
    <Button title={preview.limit ? '关闭预览' : '取消'} secondary disabled={busy} onPress={onCancel} />
  </View>;
  if (preview.locked) return <View style={s.warning}>
    <Text accessibilityRole="header" style={s.sectionTitle}>{title}</Text>
    {summary}
    {actions}
  </View>;
  return <ImportDialog title={title} busy={busy} onCancel={onCancel} actions={actions}>{summary}</ImportDialog>;
}

const newestVersionFirst = (a: Revision, b: Revision) =>
  Date.parse(b.content.updatedAt) - Date.parse(a.content.updatedAt) || b.id.localeCompare(a.id);

const latestReadableHead = (heads: Revision[]) => heads.reduce((latest, candidate) =>
  (latest.content.deleted !== candidate.content.deleted
    ? !candidate.content.deleted
    : newestVersionFirst(candidate, latest) < 0) ? candidate : latest);

const importChangeLabels: Record<TransferEntryChange['kind'], string> = {
  added: '新增或恢复', updated: '更新', deleted: '移入回收站', history: '回收站历史更新'
};

function ImportEntryChanges({ rows, busy }: { rows: TransferEntryChange[]; busy: boolean }) {
  const s = useStyles();
  const [limit, setLimit] = useState(0);
  return <>
    <View style={s.actions}>
      <Button title={limit ? '收起条目明细' : '查看条目明细'} secondary expanded={!!limit} disabled={busy}
        onPress={() => setLimit(limit ? 0 : 10)} />
    </View>
    {rows.slice(0, limit).map(({ kind, heads, prior }) => {
      const visible = heads.filter(head => !head.content.deleted);
      const previousIds = new Set(prior.map(head => head.id));
      const incoming = visible.filter(head => !previousIds.has(head.id));
      const local = prior.filter(head => !head.content.deleted);
      const candidates = kind === 'deleted' ? local : incoming.length ? incoming : visible;
      const { content, entryId } = [...(candidates.length ? candidates : heads)].sort(newestVersionFirst)[0];
      const comparison = local.length && incoming.length ? backupComparisonVersions(local, incoming) : [];
      return <View key={entryId} style={s.versionRow}>
        <Text style={s.entryDate}>{content.date} · {importChangeLabels[kind]}{heads.length > 1 ? ' · 有冲突' : ''}</Text>
        {content.text.length > 0 && <Text style={s.entryText} numberOfLines={2}>{content.text.slice(0, 200)}</Text>}
        {comparison.length >= 2 && <BodyDifferences key={comparison.map(item => item.version.id).join(':')}
          versions={comparison} busy={busy} showMetadata />}
      </View>;
    })}
    {limit > 0 && limit < rows.length && <Button title="显示更多条目" secondary disabled={busy}
      onPress={() => setLimit(limit + 10)} />}
  </>;
}

type ComparisonVersion = { version: Revision; label: string };

function backupComparisonVersions(local: Revision[], incoming: Revision[]): ComparisonVersion[] {
  const labelled = (versions: Revision[], label: string) => [...versions].sort(newestVersionFirst).map((version, index) => ({
    version, label: versions.length > 1 ? `${label}版本 ${index + 1}` : `${label}版本`
  }));
  const [newestBackup, ...otherBackup] = labelled(incoming, '备份');
  const [newestLocal, ...otherLocal] = labelled(local, '本机');
  return [newestLocal, newestBackup, ...otherLocal, ...otherBackup];
}

function BodyDifferences({ versions, busy, showMetadata }: {
  versions: ComparisonVersion[]; busy: boolean; showMetadata?: boolean;
}) {
  const s = useStyles();
  const [open, setOpen] = useState(false);
  const [pair, setPair] = useState<{ first: string; second: string }>();
  const [picker, setPicker] = useState<'first' | 'second'>();
  const [limit, setLimit] = useState(8);
  const previousSecond = versions.find(item => item.version.id === pair?.second);
  const first = versions.find(item => item.version.id === pair?.first) ??
    versions.find(item => item !== (previousSecond ?? versions[0]))!;
  const second = previousSecond ?? versions.find(item => item !== first)!;
  return <View style={s.tagField}>
    <View style={s.actions}>
      <Button title={open ? '收起正文差异' : '查看正文差异'} secondary expanded={open} disabled={busy}
        onPress={() => {
          setPair({ first: first.version.id, second: second.version.id });
          setPicker(undefined);
          setOpen(!open);
        }} />
    </View>
    {open && <>
      {versions.length > 2 && <View style={s.tagField}>
        <View style={s.actions}>
          <Button title={`第一份 · ${first.label}`} secondary expanded={picker === 'first'} disabled={busy}
            onPress={() => { setPicker(picker === 'first' ? undefined : 'first'); setLimit(8); }} />
          <Button title={`第二份 · ${second.label}`} secondary expanded={picker === 'second'} disabled={busy}
            onPress={() => { setPicker(picker === 'second' ? undefined : 'second'); setLimit(8); }} />
        </View>
        {picker && <>
          <Text style={s.body}>{picker === 'first' ? '选择第一份正文' : '选择第二份正文'}</Text>
          {versions.slice(0, limit).map(item => {
            const selected = item === (picker === 'first' ? first : second);
            const other = item === (picker === 'first' ? second : first);
            return <View key={item.version.id} style={s.actions}>
              <Button title={`${item.label} · ${transferTime(item.version.content.updatedAt)}`}
                selected={selected} secondary={!selected} disabled={busy || other}
                onPress={() => {
                  const current = { first: first.version.id, second: second.version.id };
                  setPair({ ...current, [picker]: item.version.id });
                  setPicker(undefined);
                }} />
            </View>;
          })}
          {versions.length > limit && <Button title="显示更多可对照版本" secondary disabled={busy} onPress={() => setLimit(limit + 8)} />}
        </>}
      </View>}
      {showMetadata && [first, second].map(({ version, label }) => <View key={version.id} style={s.versionPreview}>
        <Text style={s.entryDate}>{label} · {version.content.date}</Text>
        <EntryMetadata content={version.content} />
      </View>)}
      <BodyDifferenceLines key={`${first.version.id}:${second.version.id}`} before={first} after={second} busy={busy}
        identicalMessage={showMetadata ? '两份正文的行内容相同。' : undefined} />
    </>}
  </View>;
}

function BodyDifferenceLines({ before, after, busy, identicalMessage = '两份正文的行内容相同。日期、标签等可在下方对照。' }: {
  before: ComparisonVersion; after: ComparisonVersion; busy: boolean; identicalMessage?: string;
}) {
  const s = useStyles();
  const [limit, setLimit] = useState(6);
  const [expandedChange, setExpandedChange] = useState<number>();
  const beforeText = before.version.content.text;
  const afterText = after.version.content.text;
  const comparison = useMemo(() => compareDiaryBodies(beforeText, afterText), [beforeText, afterText]);
  return comparison.changes.length ? <>
      {comparison.coarse && <Text style={s.body}>正文较长，以下展示未对齐的段落。完整正文可在各版本查看。</Text>}
      {comparison.changes.slice(0, limit).map(({ beforeLine, afterLine, before: oldLines, after: newLines }, index) => {
        const expanded = expandedChange === index;
        const oldText = oldLines.join('\n');
        const newText = newLines.join('\n');
        const long = oldLines.length > 6 || newLines.length > 6 || oldText.length > 70 || newText.length > 70;
        return <View key={index} style={s.versionRow}>
          {!!oldLines.length && <View style={s.versionPreview}>
            <Text style={s.entryDate}>{before.label} · 第 {beforeLine} 行起</Text>
            <Text selectable style={s.readText} numberOfLines={expanded ? undefined : 6}>{oldText || '（空行）'}</Text>
          </View>}
          {!!newLines.length && <View style={s.versionPreview}>
            <Text style={s.entryDate}>{after.label} · 第 {afterLine} 行起</Text>
            <Text selectable style={s.readText} numberOfLines={expanded ? undefined : 6}>{newText || '（空行）'}</Text>
          </View>}
          {long && <View style={s.actions}>
            <Button title={expanded ? '收起这处差异' : '展开这处差异'} expanded={expanded} secondary disabled={busy}
              onPress={() => setExpandedChange(expanded ? undefined : index)} />
          </View>}
        </View>;
      })}
      {comparison.changes.length > limit && <Button title="显示更多差异" secondary disabled={busy}
        onPress={() => setLimit(limit + 6)} />}
    </> : <Text accessibilityLiveRegion="polite" style={s.body}>{identicalMessage}</Text>;
}

function ConflictComparison({ heads, columns, busy, search, onEdit, onDelete, onExport }: {
  heads: Revision[]; columns: boolean; busy: boolean; search?: RegExp; onEdit: (version: Revision) => void; onDelete: (version: Revision) => void;
  onExport: React.ComponentProps<typeof VersionExport>['onExport'];
}) {
  const s = useStyles();
  const [expanded, setExpanded] = useState<string[]>([]);
  const versions = useMemo(() => [...heads].sort(newestVersionFirst), [heads]);
  const live = versions.flatMap((version, index) => version.content.deleted ? [] : [{ version, label: `版本 ${index + 1}` }]);
  return <>
    <Text accessibilityRole="header" style={s.sectionTitle}>对比冲突版本</Text>
    <Text style={s.body}>选一份作为编辑起点。保存时会生成合并版本，已有版本留在历史中。</Text>
    {live.length >= 2 && <BodyDifferences versions={live} busy={busy} />}
    <View style={[s.conflictVersions, columns && versions.length === 2 && s.conflictColumns]}>
      {versions.map((version, index) => {
        const number = index + 1;
        const { content } = version;
        const open = expanded.includes(version.id);
        return <View key={version.id} style={[s.card, columns && versions.length === 2 && s.conflictColumn]}>
          <Text accessibilityRole="header" style={s.sectionTitle}>版本 {number}</Text>
          <Text style={s.entryDate}>日记日期 <SearchText text={content.date} pattern={search} /></Text>
          <Text style={s.body}>保存于 {new Date(content.updatedAt).toLocaleString('zh-CN')}</Text>
          {content.deleted ? <Text style={s.conflict}>此版本将日记移入回收站</Text> : <>
            <EntryMetadata content={content} search={search} />
            <ReadingSearchHits content={content} pattern={search} busy={busy} />
            <Text selectable style={s.readText} numberOfLines={open ? undefined : 8}>{content.text}</Text>
            {content.photo && <DiaryPhotoView key={content.photo.id} photo={content.photo} busy={busy} />}
            {(content.text.length > 70 || content.text.split('\n').length > 6) && <View style={s.actions}>
              <Button title={open ? `收起版本 ${number} 正文` : `展开版本 ${number} 正文`} expanded={open}
                secondary disabled={busy} onPress={() => setExpanded(previous =>
                  open ? previous.filter(id => id !== version.id) : [...previous, version.id])} />
            </View>}
          </>}
          <View style={s.actions}>
            <Button title={content.deleted ? `保留版本 ${number} 的删除结果` : `用版本 ${number} 合并`}
              secondary={content.deleted} disabled={busy} onPress={() => content.deleted ? onDelete(version) : onEdit(version)} />
            {!content.deleted && <VersionExport version={version} busy={busy} onExport={onExport}
              accessibilityLabel={`导出此版本，版本 ${number}`} />}
          </View>
        </View>;
      })}
    </View>
  </>;
}

function AppendVersionBody({ text, busy, onAppend }: {
  text: string; busy: boolean; onAppend: (text: string) => boolean;
}) {
  const s = useStyles();
  const [feedback, setFeedback] = useState<'added' | 'tooLong'>();
  return <>
    <Button title="追加正文" secondary disabled={busy}
      onPress={() => setFeedback(onAppend(text) ? 'added' : 'tooLong')} />
    {feedback === 'added' && <Text accessibilityLiveRegion="polite" style={s.notice}>已追加到编辑框末尾。</Text>}
    {feedback === 'tooLong' && <Text accessibilityRole="alert" style={s.error}>
      追加后会超过正文长度上限。可选择需要的片段复制到编辑框。
    </Text>}
  </>;
}

function IncomingEntryVersions({ versions, parents, busy, onToggle, onAppend }: {
  versions: Revision[]; parents: string[]; busy: boolean; onToggle: (id: string) => void; onAppend: (text: string) => boolean;
}) {
  const s = useStyles();
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(6);
  const ordered = useMemo(() => [...versions].sort(newestVersionFirst), [versions]);
  const pending = versions.filter(version => !parents.includes(version.id)).length;
  return <View style={s.warning}>
    <Text accessibilityLiveRegion="polite" style={s.body}>
      {pending ? `还有 ${pending} 个新版本未纳入本次合并。` : '新收到的版本已纳入本次合并。'}
    </Text>
    <Button title={open ? '收起新版本' : '查看新版本'} secondary expanded={open} disabled={busy} onPress={() => setOpen(!open)} />
    {open && <>
      <Text style={s.body}>纳入后会以编辑框里的内容作为合并结果，原版本仍可在历史中查看。</Text>
      {ordered.slice(0, limit).map((version, index) => {
        const included = parents.includes(version.id);
        return <View key={version.id} style={s.versionRow}>
          <Text style={s.entryDate}>新版本 {index + 1} · {version.content.date}</Text>
          {version.content.deleted ? <Text style={s.body}>此版本删除了日记。</Text> : <>
            <EntryMetadata content={version.content} />
            <Text selectable style={s.readText}>{version.content.text}</Text>
          </>}
          <View style={s.actions}>
            <Button title={included ? `取消纳入新版本 ${index + 1}` : `纳入新版本 ${index + 1}`} secondary={!included}
              selected={included} disabled={busy || (!included && parents.length >= MAX_REVISION_PARENTS)} onPress={() => onToggle(version.id)} />
            {!version.content.deleted && !!version.content.text.trim() &&
              <AppendVersionBody text={version.content.text} busy={busy} onAppend={onAppend} />}
          </View>
        </View>;
      })}
      {ordered.length > limit && <Button title="显示更多新版本" secondary disabled={busy} onPress={() => setLimit(limit + 6)} />}
      {pending > 0 && parents.length >= MAX_REVISION_PARENTS && <Text style={s.body}>本次已选满，请先保存，再处理其余版本。</Text>}
    </>}
  </View>;
}

function OriginalMergeVersions({ versions, baseId, parents, busy, onToggle, onAppend }: {
  versions: Revision[]; baseId: string; parents: string[]; busy: boolean;
  onToggle: (id: string) => void; onAppend: (text: string) => boolean;
}) {
  const s = useStyles();
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(6);
  return <View style={s.warning}>
    <Text accessibilityLiveRegion="polite" style={s.body}>本次已纳入 {parents.length} 个版本。</Text>
    <View style={s.actions}>
      <Button title={open ? '收起合并范围' : '调整合并范围'} secondary expanded={open} disabled={busy}
        onPress={() => setOpen(!open)} />
    </View>
    {open && <>
      <Text style={s.body}>取消纳入的版本可以稍后处理。保存时使用编辑框里的内容。</Text>
      {versions.slice(0, limit).map((version, index) => {
        const included = parents.includes(version.id);
        return <View key={version.id} style={s.versionRow}>
          <Text style={s.entryDate}>原版本 {index + 1} · {transferTime(version.content.updatedAt)}</Text>
          <Text selectable style={s.body}>{version.content.deleted ? '此版本删除了日记。' : version.content.text}</Text>
          {version.id === baseId ? <Text style={s.body}>编辑起点 · 已纳入</Text> : <View style={s.actions}>
            <Button title={included ? `取消纳入原版本 ${index + 1}` : `纳入原版本 ${index + 1}`} secondary={!included}
              selected={included} disabled={busy || (!included && parents.length >= MAX_REVISION_PARENTS)}
              onPress={() => onToggle(version.id)} />
            {!version.content.deleted && !!version.content.text.trim() &&
              <AppendVersionBody text={version.content.text} busy={busy} onAppend={onAppend} />}
          </View>}
        </View>;
      })}
      {versions.length > limit && <Button title="显示更多原版本" secondary disabled={busy} onPress={() => setLimit(limit + 6)} />}
    </>}
  </View>;
}

function EntryVersions({ revisions, current, busy, inTrash, canRestore, columns, search, initialScope, onRestore, onExport }: {
  revisions: readonly Revision[];
  current: Revision[];
  busy: boolean;
  inTrash: boolean;
  canRestore: boolean;
  columns: boolean;
  search?: RegExp;
  initialScope?: VersionSearchScope;
  onRestore: (revision: Revision, reportError: (message: string) => void) => Promise<boolean>;
  onExport: React.ComponentProps<typeof VersionExport>['onExport'];
}) {
  const s = useStyles();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Revision | null>(null);
  const [restore, setRestore] = useState<{ revision: Revision; error?: string } | null>(null);
  const [limit, setLimit] = useState(20);
  const [query, setQuery] = useState(initialScope?.query ?? '');
  const [filters, setFilters] = useState(initialScope?.filters);
  const versionSearch = useMemo(() => diarySearch(query), [query]);
  const highlight = versionSearch?.highlight;
  const previewHighlight = initialScope ? highlight : highlight ?? search;
  const ordered = useMemo(() => [...revisions].sort(newestVersionFirst), [revisions]);
  const matching = useMemo(() => {
    if (!inTrash && (filters || (initialScope && versionSearch))) return searchLiveVersions(ordered, versionSearch, filters);
    if (!versionSearch) return ordered;
    return ordered.filter(({ content }) => matchesDiaryContent(versionSearch, content.deleted ? { ...content, text: '' } : content));
  }, [ordered, versionSearch, initialScope, filters, inTrash]);
  const searchField = useRef<TextInput>(null);
  const updateQuery = (text: string) => {
    setQuery(text);
    setLimit(20);
  };
  const latestContent = inTrash && ordered.find(version => !version.content.deleted);
  const isCurrent = (version: Revision) => current.some(head => head.id === version.id);
  const prepareRestore = (version: Revision) => {
    const parents = current.slice(0, MAX_REVISION_PARENTS).map(head => head.id);
    setRestore({ revision: createRevision(random, { ...version.content, updatedAt: new Date().toISOString() }, version.entryId, parents) });
  };
  const compare = preview && !isCurrent(preview) && current.length === 1 ? current[0] : null;
  const renderVersion = (version: Revision, label: string) => <View style={[s.versionPreview, columns && compare && s.versionPreviewColumn]}>
    <Text accessibilityRole="header" style={s.sectionTitle}>{label}</Text>
    <Text style={s.entryDate}>日记日期 <SearchText text={version.content.date} pattern={previewHighlight} /></Text>
    <Text style={s.body}>保存于 {new Date(version.content.updatedAt).toLocaleString('zh-CN')}</Text>
    <EntryMetadata content={version.content} search={previewHighlight} />
    {version.content.photo && <DiaryPhotoView key={version.content.photo.id} photo={version.content.photo} busy={busy} />}
    <ReadingSearchHits content={version.content.deleted ? { ...version.content, text: '' } : version.content}
      pattern={previewHighlight} busy={busy} />
    <Text selectable style={s.readText}>{version.content.deleted ? '此版本标记为删除' : version.content.text}</Text>
  </View>;

  return <>
    <View style={s.actions}>
      {!open && latestContent && <Button title="恢复最近内容" disabled={busy} onPress={() => {
        setPreview(latestContent); prepareRestore(latestContent); setOpen(true);
      }} />}
      <Button title={open ? '收起版本历史' : '版本历史'} secondary expanded={open} disabled={busy} onPress={() => {
        setOpen(!open); setPreview(null); setRestore(null);
      }} />
    </View>
    {open && <View style={s.card}>
      {preview ? <>
        <View style={s.actions}><Button title="返回版本列表" secondary disabled={busy} onPress={() => {
          setPreview(null); setRestore(null);
        }} />
          {!preview.content.deleted && !restore && <VersionExport key={preview.id} version={preview} busy={busy} onExport={onExport}
            accessibilityLabel="导出此版本，所选历史版本" />}
        </View>
        {compare && !preview.content.deleted && !compare.content.deleted &&
          <BodyDifferences key={`${preview.id}:${compare.id}`} versions={[
            { version: compare, label: '当前版本' }, { version: preview, label: '所选历史版本' }
          ]} busy={busy} />}
        <View style={[s.conflictVersions, columns && compare && s.conflictColumns]}>
          {renderVersion(preview, isCurrent(preview) ? '当前版本' : '所选历史版本')}
          {compare && renderVersion(compare, inTrash ? '回收站状态' : '当前版本')}
        </View>
        {restore ? <View style={s.warning}>
          <Text style={s.body}>恢复这个版本的日期、正文、照片、标签、收藏和心情。所有已有版本都会保留。</Text>
          {current.some(head => head.id !== restore.revision.id && !restore.revision.parents.includes(head.id)) &&
            <Text accessibilityLiveRegion="polite" style={s.body}>未纳入本次恢复的当前版本仍可继续处理。</Text>}
          {!!restore.error && <Text accessibilityRole="alert" style={s.error}>{restore.error}</Text>}
          <View style={s.actions}>
            <Button title={restore.error ? '重试恢复' : '确认恢复'} disabled={busy} onPress={async () => {
              const restored = await onRestore(restore.revision, error => setRestore({ revision: restore.revision, error }));
              if (restored) { setPreview(null); setRestore(null); }
            }} />
            <Button title="取消恢复" secondary disabled={busy} onPress={() => setRestore(null)} />
          </View>
        </View> : canRestore && !isCurrent(preview) && !preview.content.deleted && <View style={s.actions}>
          <Button title="恢复此版本" disabled={busy} onPress={() => prepareRestore(preview)} />
        </View>}
      </> : <>
        <Text accessibilityRole="header" style={s.sectionTitle}>版本历史</Text>
        {(ordered.length > 1 || !!initialScope) && <>
          <Text style={s.body}>搜索历史版本</Text>
          <View style={s.actions}>
            <Field ref={searchField} accessibilityLabel="搜索历史版本" placeholder="正文、日记日期、标签或心情"
              value={query} onChangeText={updateQuery} editable={!busy} style={s.timelineSearch} />
            {!!query && <Button title="清除版本搜索" secondary disabled={busy} onPress={() => {
              updateQuery(''); searchField.current?.focus();
            }} />}
          </View>
        </>}
        {!inTrash && filters && <View style={s.tagField}>
          <Text style={s.body}>日记本筛选 · {describeVersionFilters(filters)}</Text>
          <View style={s.actions}><Button title="取消日记本筛选" secondary disabled={busy} onPress={() => {
            setFilters(undefined); setLimit(20);
          }} /></View>
        </View>}
        {(versionSearch || (!inTrash && filters)) && <Text accessibilityLiveRegion="polite" style={s.body}>
          {matching.length ? `${matching.length} 个版本符合条件` : '没有匹配的版本。试试调整关键词或清除筛选。'}
        </Text>}
        {matching.slice(0, limit).map(version => {
          const { content } = version;
          const excerpt = content.deleted ? '已标记删除' : highlight ? diarySearchExcerpt(content.text, highlight) : content.text;
          const savedAt = transferTime(content.updatedAt);
          return <Pressable key={version.id} accessibilityRole="button" disabled={busy}
            accessibilityLabel={`查看版本 ${content.date}，保存于 ${savedAt}${content.photo ? '，有照片' : ''}`}
            onPress={() => setPreview(version)} style={({ pressed }) => [s.versionRow, pressed && { opacity: 0.65 }]}>
            <View style={s.row}>
              <Text style={s.entryDate}><SearchText text={content.date} pattern={highlight} /></Text>
              {isCurrent(version) && <Text style={s.body}>当前版本</Text>}
            </View>
            <Text style={s.body}>{savedAt}</Text>
            {content.photo && <Text style={s.muted}>有照片</Text>}
            <Text numberOfLines={2} style={s.entryText}><SearchText text={excerpt} pattern={content.deleted ? undefined : highlight} /></Text>
            <EntryMetadata content={content} search={highlight} />
          </Pressable>;
        })}
        {matching.length > limit && <Button title="显示更多版本" secondary disabled={busy} onPress={() => setLimit(limit + 20)} />}
      </>}
    </View>}
  </>;
}

export default function App() {
  const [appearance, setAppearance] = useState(() => loadAppearance(draftStorage));
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const root = document.documentElement;
    root.style.colorScheme = appearance.theme;
    root.style.backgroundColor = palettes[appearance.theme].canvas;
  }, [appearance.theme]);
  const changeAppearance = (value: Appearance) => {
    saveAppearance(draftStorage, value);
    setAppearance(value);
  };
  return <SafeAreaProvider>
    <AppearanceContext.Provider value={appearance}>
      <Diary onAppearanceChange={changeAppearance} />
      <StatusBar style={appearance.theme === 'dark' ? 'light' : 'dark'} />
    </AppearanceContext.Provider>
  </SafeAreaProvider>;
}

function Diary({ onAppearanceChange }: { onAppearanceChange: (value: Appearance) => void }) {
  const s = useStyles();
  const colors = palettes[useAppearance().theme];
  const { width, fontScale } = useWindowDimensions();
  const wide = width >= 880;
  const [loaded, setLoaded] = useState(false);
  const [vault, setVault] = useState<Bundle | null>(null);
  const capacity = useMemo(() => vault ? { bytes: vaultSnapshotBytes(vault), revisions: vault.revisions.length } : null, [vault]);
  const [session, setSession] = useState<Session | null>(null);
  const [openingStep, setOpeningStep] = useState<OpeningStep>('choose');
  const [showUnlockOptions, setShowUnlockOptions] = useState(false);
  const sessionRef = useRef<Session | null>(null);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [lockAction, setLockAction] = useState<LockAction | null>(null);
  const [forgot, setForgot] = useState(false);
  const [recoveryGrant, setRecoveryGrant] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('write');
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [reviewMonth, setReviewMonth] = useState<string>();
  const [reviewLimit, setReviewLimit] = useState(20);
  const [memoriesEnabled, setMemoriesEnabled] = useState(true);
  const [showAnniversary, setShowAnniversary] = useState(false);
  const [anniversaryLimit, setAnniversaryLimit] = useState(6);
  const lastRandomEntry = useRef<string | undefined>(undefined);
  const [writingPicker, setWritingPicker] = useState<'prompt' | 'template' | null>(null);
  const [writingTemplates, setWritingTemplates] = useState<WritingTemplate[]>([]);
  const [writingPrompt, setWritingPrompt] = useState<WritingPrompt>();
  const [selectedEntry, setSelectedEntry] = useState<SelectedEntry | null>(null);
  const [entryEdit, setEntryEdit] = useState<EntryEdit | null>(null);
  const entryContentDirty = !!entryEdit && fingerprint(entryEdit) !== entryEdit.original;
  const entryEditDirty = !!entryEdit && (entryContentDirty || !sameParentSelection(entryEdit));
  const resolvingEntryEdit = !!entryEdit && entryEdit.parents.length > 1;
  const [draft, setDraft] = useState<Draft>(fresh);
  const draftRef = useRef(draft);
  const draftOwner = useRef<string | undefined>(undefined);
  const draftAtLock = useRef<{ vaultId: string; draft: Draft } | null>(null);
  const tagRenameAtLock = useRef<{ vaultId: string; form: Pick<TagRename, 'source' | 'destination'> } | null>(null);
  const [recoveredDrafts, setRecoveredDrafts] = useState<StoredDraft[]>([]);
  const [sharedTexts, setSharedTexts] = useState<string[]>([]);
  const [shareError, setShareError] = useState('');
  const sharedTextScroll = useRef<ScrollView>(null);
  useEffect(() => listenForSharedText(text => setSharedTexts(current => [...current, text])), []);
  const [discardDraftPreview, setDiscardDraftPreview] = useState<StoredDraft | null>(null);
  const [checkpointFailed, setCheckpointFailed] = useState(false);
  const [list, setList] = useState<Entry[]>([]);
  const [syncDetails, setSyncDetails] = useState<TransferReceipt | null>(null);
  const [syncReturnTarget, setSyncReturnTarget] = useState<{ entryId: string; revisionId: string } | null>(null);
  const [query, setQuery] = useState('');
  const [includeHistory, setIncludeHistory] = useState(false);
  const [historyDates, setHistoryDates] = useState<DateRange>();
  const historyDate = historyDates?.start === historyDates?.end ? historyDates?.start : undefined;
  const historyMonth = historyDates?.start.endsWith('-01') && historyDates.end === monthRange(dateMonth(historyDates.start)).end
    ? historyDates.start.slice(0, 7) : undefined;
  const [historyTag, setHistoryTag] = useState<string | null>();
  const [tagRename, setTagRename] = useState<TagRename | null>(null);
  const [tagRenameError, setTagRenameError] = useState('');
  const [historyMood, setHistoryMood] = useState<Mood>();
  const [conflictsOnly, setConflictsOnly] = useState(false);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [photosOnly, setPhotosOnly] = useState<true>();
  const [historyPicker, setHistoryPicker] = useState<'tag' | 'mood' | 'saved' | null>(null);
  const [tagSearch, setTagSearch] = useState('');
  const [tagLimit, setTagLimit] = useState(24);
  const [tagOrder, setTagOrder] = useState<'name' | 'usage'>('name');
  const [showCalendar, setShowCalendar] = useState(false);
  const [choosingNewEntryDate, setChoosingNewEntryDate] = useState(false);
  const [showTrash, setShowTrash] = useState(false);
  const [historyOrder, setHistoryOrder] = useState<HistoryOrder>('date');
  const [trashQuery, setTrashQuery] = useState('');
  const trashSearch = useMemo(() => diarySearch(trashQuery), [trashQuery]);
  const historyScroll = useRef<FlatList<TimelineRow>>(null);
  const timelineOffsets = useRef({ history: 0, trash: 0 });
  const timelineMode = showTrash ? 'trash' : 'history';
  const restoreTimelineOffset = useRef<{ mode: typeof timelineMode; offset: number } | null>(null);
  const historySearch = useRef<TextInput>(null);
  const historyHeading = useRef<React.ElementRef<typeof View>>(null);
  const openingFilteredHistory = useRef(false);
  const [historyVisited, setHistoryVisited] = useState(false);
  const historyFocus = useRef<HTMLElement | null>(null);
  const reviewScroll = useRef<ScrollView>(null);
  const reviewMonthHeading = useRef<View>(null);
  const reviewOffset = useRef(0);
  const reviewRestoreOffset = useRef<number | null>(null);
  const monthlyReview = useMemo(() => tab === 'review' ? reviewByMonth(list) : null, [tab, list]);
  const [showReviewMonths, setShowReviewMonths] = useState(false);
  const [reviewYear, setReviewYear] = useState<string>();
  const [showReviewDays, setShowReviewDays] = useState(false);
  const [showReviewTopics, setShowReviewTopics] = useState(false);
  const [reviewTagLimit, setReviewTagLimit] = useState(8);
  const reviewMonthCounts = useMemo(() => new Map([...monthlyReview ?? []].map(([month, summary]) =>
    [month, summary.entries.length])), [monthlyReview]);
  const today = localDate();
  const memories = useMemo(() => tab === 'review' && memoriesEnabled ? reviewMemories(list, today) : null,
    [tab, memoriesEnabled, list, today]);
  const currentMonth = today.slice(0, 7);
  const recordedMonths = monthlyReview ? [...monthlyReview.keys()].sort().reverse() : [];
  const activeMonth = reviewMonth ?? (monthlyReview?.has(currentMonth) ? currentMonth : recordedMonths[0] ?? currentMonth);
  const activeMonthRange = monthRange(dateMonth(`${activeMonth}-01`));
  const reviewMonths = [...new Set([...recordedMonths, currentMonth, activeMonth])].sort().reverse();
  const monthIndex = reviewMonths.indexOf(activeMonth);
  const monthReview = monthlyReview?.get(activeMonth);
  const monthTopics = useMemo(() => monthReview && reviewTopics(monthReview.entries), [monthReview]);
  const annualReview = useMemo(() => monthlyReview && reviewYear !== undefined ? reviewByYear(monthlyReview) : null,
    [monthlyReview, reviewYear !== undefined]);
  const reviewYears = reviewYear ? [...new Set([...annualReview?.keys() ?? [], currentMonth.slice(0, 4), reviewYear])].sort().reverse() : [];
  const reviewYearIndex = reviewYear ? reviewYears.indexOf(reviewYear) : -1;
  const yearReview = reviewYear ? annualReview?.get(reviewYear) : undefined;
  const search = useMemo(() => diarySearch(query), [query]);
  const searchHistory = search && includeHistory ? vault ?? undefined : undefined;
  const searchingVersions = !!searchHistory;
  const hasVersionFilters = !!(historyDates || historyTag !== undefined || historyMood || favoritesOnly || photosOnly);
  const versionSearchScope = useMemo<VersionSearchScope | undefined>(() => searchingVersions ? {
    query,
    filters: hasVersionFilters ? { dates: historyDates, tag: historyTag, mood: historyMood, favorites: favoritesOnly, photos: photosOnly } : undefined
  } : undefined, [searchingVersions, query, hasVersionFilters, historyDates, historyTag, historyMood, favoritesOnly, photosOnly]);
  const tagUsage = useMemo(() => diaryTagUsage(list), [list]);
  const availableTags = useMemo(() => tagUsage.map(({ label }) => label), [tagUsage]);
  const hasNonDateFilters = !!(search || historyTag !== undefined || historyMood || favoritesOnly || photosOnly || conflictsOnly);
  const hasFilters = hasNonDateFilters || !!historyDates;
  const matchingTags = useMemo(() => {
    if (historyPicker !== 'tag') return [];
    const key = tagKey(tagSearch);
    const matches = tagUsage.filter(tag => tag.key.includes(key));
    return tagOrder === 'usage' ? matches.sort((a, b) => b.count - a.count) : matches;
  }, [historyPicker, tagSearch, tagUsage, tagOrder]);
  const searchedHistory = useMemo(() => searchDiaryHistory(list, search, searchHistory), [list, search, searchHistory]);
  const matchingHistory = useMemo(() => filterDiaryHistory(searchedHistory, {
    tag: historyTag, mood: historyMood, favorites: favoritesOnly, photos: photosOnly, conflicts: conflictsOnly
  }), [searchedHistory, historyTag, historyMood, favoritesOnly, photosOnly, conflictsOnly]);
  const historyEntries = useMemo(() => matchingHistory.flatMap(({ entry, matching: candidates }) => {
    const matching = historyDates
      ? candidates.filter(({ content }) => !content.deleted && dateInRange(content.date, historyDates))
      : candidates;
    if (!matching.length) return [];
    const dated = matching.filter(head => !head.content.deleted);
    const date = (dated.length ? dated : matching).reduce((latest, head) =>
      head.content.date > latest ? head.content.date : latest, '');
    const latest = historyOrder === 'modified' && dated.length ? dated.reduce((recent, head) =>
      newestVersionFirst(head, recent) < 0 ? head : recent) : undefined;
    const representative = searchHistory && (latest ?? matching.reduce((chosen, head) =>
      head.content.date > chosen.content.date || (head.content.date === chosen.content.date && newestVersionFirst(head, chosen) < 0)
        ? head : chosen));
    const heads = representative ? [representative] : matching;
    const modified = historyOrder === 'date' ? 0 : latest ? Date.parse(latest.content.updatedAt) : -Infinity;
    return [{ entry, heads, matching, date, modified, latest }];
  }).sort((a, b) => b.modified - a.modified || b.date.localeCompare(a.date) || a.entry.id.localeCompare(b.entry.id)),
  [matchingHistory, historyDates, historyOrder, searchHistory]);
  const filterSuggestions = useMemo(() => tab === 'history' && !showTrash && !historyEntries.length && hasFilters
    ? historyFilterSuggestions(searchedHistory, {
      dates: historyDates, tag: historyTag, mood: historyMood, favorites: favoritesOnly, photos: photosOnly, conflicts: conflictsOnly
    }) : [],
  [tab, showTrash, historyEntries.length, hasFilters, searchedHistory, historyDates, historyTag, historyMood, favoritesOnly, photosOnly, conflictsOnly]);
  const canKeepOnlySearch = !!search && searchedHistory.length > 0 && !filterSuggestions.length;
  const calendarCounts = useMemo(() => {
    const days = new Map<string, number>();
    const months = new Map<string, number>();
    let latestDate: string | undefined;
    if (!showCalendar) return { days, months, latestDate };
    for (const { matching } of matchingHistory) {
      const dates = new Set(matching.filter(head => !head.content.deleted).map(head => head.content.date));
      for (const date of dates) {
        days.set(date, (days.get(date) ?? 0) + 1);
        if (!latestDate || date > latestDate) latestDate = date;
      }
      for (const month of new Set([...dates].map(date => date.slice(0, 7)))) {
        months.set(month, (months.get(month) ?? 0) + 1);
      }
    }
    return { days, months, latestDate };
  }, [showCalendar, matchingHistory]);
  const trashedEntries = useMemo(() => list.filter(entry => entry.heads.every(head => head.content.deleted)), [list]);
  const trashPreviews = useMemo(() => {
    const previews = new Map<string, Revision>();
    if ((!showTrash && !syncDetails) || !vault) return previews;
    const ids = new Set(trashedEntries.map(entry => entry.id));
    for (const revision of vault.revisions) {
      if (revision.content.deleted || !ids.has(revision.entryId)) continue;
      const prior = previews.get(revision.entryId);
      if (!prior || newestVersionFirst(revision, prior) < 0) {
        previews.set(revision.entryId, revision);
      }
    }
    return previews;
  }, [showTrash, syncDetails, trashedEntries, vault]);
  const timelineRows = useMemo<TimelineRow[]>(() => {
    if (showTrash) return trashedEntries.flatMap(entry => {
      const deletion = entry.heads.reduce((latest, head) => newestVersionFirst(head, latest) < 0 ? head : latest);
      const trashPreview = trashPreviews.get(entry.id)?.content;
      const content = trashPreview ?? deletion.content;
      if (trashSearch && !matchesDiaryContent(trashSearch, content)) return [];
      return [{ entry, heads: [deletion], trashPreview }];
    }).sort((a, b) => newestVersionFirst(a.heads[0], b.heads[0]));
    return historyEntries.map(({ entry, heads, matching, date, latest }, index) => {
      const month = date.slice(0, 7);
      const groupByMonth = historyOrder === 'date' && !historyDate;
      return {
        entry, heads: latest ? [latest, ...heads.filter(head => head.id !== latest.id)] : heads,
        matchingVersionCount: searchHistory ? matching.length : undefined,
        month: groupByMonth && month !== historyEntries[index - 1]?.date.slice(0, 7) ? month : undefined
      };
    });
  }, [showTrash, trashedEntries, trashPreviews, trashSearch, historyEntries, historyDate, historyOrder, searchHistory]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [saveState, setSaveState] = useState('尚未输入');
  const [editValidation, setEditValidation] = useState<{ id: string; field: EditorField } | null>(null);
  const [saveLimit, setSaveLimit] = useState<{ area: 'write' | 'edit'; limit: VaultLimit } | null>(null);
  const [capacityExportError, setCapacityExportError] = useState('');
  const [pairText, setPairText] = useState('');
  const [recentPairing, setRecentPairing] = useState<(Pairing & { expires: number }) | null>(null);
  useEffect(() => {
    if (!recentPairing) return;
    const expire = () => setRecentPairing(current => current === recentPairing ? null : current);
    const timer = setTimeout(expire, Math.max(0, recentPairing.expires - Date.now()));
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active' && recentPairing.expires <= Date.now()) expire();
    });
    return () => { clearTimeout(timer); subscription.remove(); };
  }, [recentPairing]);
  const [desktopPairing, setDesktopPairing] = useState<
    { id: string; token: string; expires: number; urls: string[]; photoSync?: true } | 'expired' | 'closed' | null>(null);
  const [lanMode, setLanMode] = useState<'checking' | 'enabled' | 'disabled' | 'unavailable'>('checking');
  const [address, setAddress] = useState('');
  const activePairing = typeof desktopPairing === 'object' ? desktopPairing : null;
  useEffect(() => {
    if (Platform.OS !== 'web' || !activePairing) return;
    let timer: ReturnType<typeof setTimeout>;
    const checkExpiry = () => {
      clearTimeout(timer);
      const remaining = activePairing.expires - Date.now();
      if (remaining <= 0) {
        setDesktopPairing(current => current === activePairing ? 'expired' : current);
      } else {
        timer = setTimeout(checkExpiry, remaining);
      }
    };
    checkExpiry();
    document.addEventListener('visibilitychange', checkExpiry);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', checkExpiry);
    };
  }, [activePairing]);
  useEffect(() => {
    if (Platform.OS !== 'web' || tab !== 'sync' || !session) return;
    let disposed = false;
    let checking = false;
    const checkPairing = async () => {
      if (checking || document.hidden) return;
      checking = true;
      try {
        const { lan, id } = await localApi('/api/pair') as { lan: boolean; id: string | null };
        if (disposed) return;
        setLanMode(lan ? 'enabled' : 'disabled');
        if (activePairing && id !== activePairing.id) {
          setDesktopPairing(current => current === activePairing
            ? activePairing.expires <= Date.now() ? 'expired' : 'closed'
            : current);
        }
      } catch {
        if (!disposed) setLanMode('unavailable');
      } finally {
        checking = false;
      }
    };
    void checkPairing();
    const interval = activePairing ? setInterval(checkPairing, 2000) : undefined;
    document.addEventListener('visibilitychange', checkPairing);
    return () => {
      disposed = true;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', checkPairing);
    };
  }, [activePairing, session, tab]);
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [backupCheck, setBackupCheck] = useState<BackupCheck | null>(null);
  const [backupError, setBackupError] = useState('');
  const [backupFallback, setBackupFallback] = useState<'settings' | 'write' | 'edit' | null>(null);
  const [pendingImport, setPendingImport] = useState<ImportSource | null>(null);
  const [lastImport, setLastImport] = useState<TransferReceipt | null>(null);
  const [lastSync, setLastSync] = useState<TransferReceipt | null>(null);
  const [lastReceived, setLastReceived] = useState<TransferReceipt>();
  const [syncDetailsLimit, setSyncDetailsLimit] = useState(syncDetailsPageSize);
  const syncDetailEntries = useMemo(() => {
    if (!syncDetails?.entryIds) return [];
    const ids = new Set(syncDetails.entryIds);
    return list.filter(entry => ids.has(entry.id));
  }, [list, syncDetails]);
  const [backupHandoffAt, setBackupHandoffAt] = useState<string | null>(null);
  const [verifiedBackup, setVerifiedBackup] = useState<VerifiedBackup | null>(null);
  const [backupReminderEnabled, setBackupReminderEnabled] = useState(false);
  const reloadBackupStatus = useCallback((vaultId: string, changedKey: string | null = null) => {
    const handoffKey = transferKey('backup', vaultId);
    const verifiedKey = transferKey('verified-backup', vaultId);
    const reminderKey = transferKey('backup-reminder', vaultId);
    try {
      if (changedKey === null || changedKey === handoffKey) {
        const at = draftStorage.get(handoffKey);
        setBackupHandoffAt(at && Number.isFinite(Date.parse(at)) ? at : null);
      }
      if (changedKey === null || changedKey === reminderKey) {
        setBackupReminderEnabled(draftStorage.get(reminderKey) === 'on');
      }
      if (changedKey === null || changedKey === verifiedKey) {
        const stored = draftStorage.get(verifiedKey);
        let verified: Partial<VerifiedBackup> | null = null;
        try { verified = stored ? JSON.parse(stored) : null; } catch { /* Ignore malformed receipts. */ }
        setVerifiedBackup(typeof verified?.at === 'string' && Number.isFinite(Date.parse(verified.at)) &&
          typeof verified.history === 'string' && /^[a-f0-9]{64}$/.test(verified.history)
          ? { at: verified.at, history: verified.history } : null);
      }
    } catch {
      // Keep the on-screen state when local storage is temporarily unavailable.
    }
  }, []);
  const settingsScroll = useRef<ScrollView>(null);
  const settingsOffset = useRef(0);
  const restoreSyncOffset = useRef<number | null>(null);
  const backupHeading = useRef<React.ElementRef<typeof View>>(null);
  const jumpToBackup = useRef(false);
  const backupHistory = useMemo(() => (tab === 'sync' || (tab === 'write' && backupReminderEnabled)) && vault && (verifiedBackup || backupCheck)
    ? revisionHistoryFingerprint(vault) : null, [tab, vault, verifiedBackup, backupCheck, backupReminderEnabled]);
  const backupNeedsCheck = !!backupHistory && !!verifiedBackup && verifiedBackup.history !== backupHistory;
  const showBackupReminder = backupReminderEnabled && !!vault?.revisions.length && (!verifiedBackup || backupNeedsCheck);
  const [syncError, setSyncError] = useState<{ message: string; needsPairing: boolean } | null>(null);
  const [syncPhase, setSyncPhase] = useState('');
  const [scan, setScan] = useState(false);
  const [showEditorSync, setShowEditorSync] = useState(false);
  const [covered, setCovered] = useState(false);
  const [exportConfirm, setExportConfirm] = useState(false);
  const [markdownImport, setMarkdownImport] = useState<Bundle | null>(null);
  const [excludedMarkdownIds, setExcludedMarkdownIds] = useState<ReadonlySet<string>>(() => new Set());
  const [showExistingMarkdown, setShowExistingMarkdown] = useState(false);
  const markdownMatches = useMemo(() => session && vault && markdownImport?.header.vaultId === vault.header.vaultId
    ? matchMarkdownImport(vault, markdownImport.revisions).map((row, index) => ({
      ...row, number: index + 1, bytes: row.exists ? 0 : revisionJsonBytes(row.revision)
    })) : [],
    [session, vault, markdownImport]);
  const markdownCandidates = markdownMatches.filter(row => !row.exists);
  const markdownExisting = markdownMatches.length - markdownCandidates.length;
  const visibleMarkdown = showExistingMarkdown ? markdownMatches : markdownCandidates;
  const markdownSelected = markdownCandidates.filter(({ revision }) => !excludedMarkdownIds.has(revision.id));
  const markdownProjected = capacity && markdownImportUsage(markdownSelected, capacity);
  const markdownLimit = markdownProjected && (markdownProjected.revisions > MAX_REVISIONS ? 'revisions'
    : markdownProjected.bytes > MAX_BYTES ? 'bytes' : null);
  const [markdownPreviewLimit, setMarkdownPreviewLimit] = useState(10);
  const [expandedMarkdownId, setExpandedMarkdownId] = useState<string>();
  const [markdownError, setMarkdownError] = useState('');
  const [markdownExportError, setMarkdownExportError] = useState('');
  const [filteredExportError, setFilteredExportError] = useState('');
  const [filteredExport, setFilteredExport] = useState<{ text: string; diaries: number; revisions: number } | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<DeleteConfirmation>(false);
  const jobs = useRef<Promise<unknown>>(Promise.resolve());
  const operations = useRef(0);
  const lockAfterOperation = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const refresh = (ss = sessionRef.current) => {
    if (!ss) return;
    const entries = ss.entries;
    setList(entries); setVault(ss.bundle);
    const current = draftRef.current;
    if (!current.id || fingerprint(current) !== current.saved) return;
    const heads = entries.find(entry => entry.id === current.id)?.heads;
    if (heads?.length !== 1 || current.parents.includes(heads[0].id)) return;
    const [latest] = heads;
    setDeleteConfirm(previous => previous && previous.kind === 'write' ? false : previous);
    if (latest.content.deleted) {
      resetDraft();
      setSaveState('上一条日记已移到回收站');
      return;
    }
    const values = editorValues(latest.content);
    updateDraft({ ...current, ...values, saved: fingerprint(values), parents: [latest.id] });
    setSaveState('已载入这条日记的最新版本');
  };
  const rememberTransfer = (kind: 'import' | 'sync', receipt: TransferReceipt) => {
    if (kind === 'import') setLastImport(receipt);
    else {
      setLastSync(receipt);
      if (receipt.changes.revisions) setLastReceived(receipt);
    }
    try {
      const json = JSON.stringify(receipt);
      draftStorage.set(transferKey(kind, receipt.vaultId), json);
      if (kind === 'sync' && receipt.changes.revisions) draftStorage.set(transferKey('received', receipt.vaultId), json);
    } catch { /* Keep the current status visible. */ }
  };
  const updateDraft = (next: Draft) => { draftRef.current = next; setDraft(next); };
  const clearWritingPrompt = () => { setWritingPicker(null); setWritingPrompt(undefined); };
  const resetDraft = (date?: string) => {
    updateDraft(fresh(date)); clearWritingPrompt(); setSaveState('尚未输入'); setSaveLimit(null); setCapacityExportError('');
  };
  const checkpoint = (data: WorkingDraft, parked = false) => {
    const vaultId = sessionRef.current?.bundle.header.vaultId;
    if (!vaultId) return;
    try {
      const stored = saveWorkingDraft(draftStorage, vaultId, data, parked ? undefined : draftOwner.current);
      setCheckpointFailed(false);
      return stored;
    } catch {
      setCheckpointFailed(true);
    }
  };
  const forgetCheckpoint = (id?: string) => {
    const vaultId = sessionRef.current?.bundle.header.vaultId;
    if (!id || !vaultId) return true;
    try {
      removeWorkingDraft(draftStorage, vaultId, id);
      setRecoveredDrafts(current => current.filter(draft => draft.id !== id));
      setCheckpointFailed(false);
      return true;
    } catch {
      setCheckpointFailed(true);
      return false;
    }
  };
  const checkpointWriting = (d: Draft, parked = false) => {
    if (!d.checkpointId) return;
    if (!hasPendingWriting(d)) {
      forgetCheckpoint(d.checkpointId);
      return;
    }
    return checkpoint({
      kind: 'write', id: d.checkpointId, entryId: d.id ?? d.checkpointId,
      parents: d.parents, date: d.date, text: d.text, tagsText: d.tagsText, favorite: d.favorite, mood: d.mood, photo: d.photo,
      templateOnly: d.templateOnly
    }, parked);
  };
  const keepWritingDraft = () => {
    const d = draftRef.current;
    if (!hasPendingWriting(d)) return;
    const stored = checkpointWriting(d, true);
    if (!stored) throw new Error('草稿未能保存，内容仍在编辑框中。');
    setRecoveredDrafts(current => [stored, ...current.filter(draft => draft.id !== stored.id)]);
  };
  const refreshRecoveredDrafts = (ss: Session, editId?: string) => {
    try {
      setRecoveredDrafts(loadWorkingDrafts(draftStorage, ss.bundle).filter(d =>
        d.id !== draftRef.current.checkpointId && d.id !== editId));
    } catch {
      setCheckpointFailed(true);
    }
  };
  const refreshTemplates = () => {
    try { setWritingTemplates(loadWritingTemplates(draftStorage)); } catch { /* Diary writing remains available. */ }
  };
  const resetHistoryScroll = () => {
    setFilteredExport(null);
    historyFocus.current = null;
    restoreTimelineOffset.current = null;
    timelineOffsets.current[timelineMode] = 0;
    historyScroll.current?.scrollToOffset({ offset: 0, animated: false });
  };
  const switchTrashMode = (visible: boolean) => {
    if (visible === showTrash) return;
    const mode = visible ? 'trash' : 'history';
    restoreTimelineOffset.current = { mode, offset: timelineOffsets.current[mode] };
    setFilteredExport(null);
    historyFocus.current = null;
    setShowTrash(visible);
  };
  const restoreTimelineScroll = () => {
    const pending = restoreTimelineOffset.current;
    if (pending?.mode !== timelineMode || !historyScroll.current) return;
    restoreTimelineOffset.current = null;
    historyScroll.current.scrollToOffset({ offset: pending.offset, animated: false });
  };
  useEffect(() => {
    // Content size handles a changed layout. The frame also covers lists with equal heights.
    const frame = requestAnimationFrame(restoreTimelineScroll);
    return () => cancelAnimationFrame(frame);
  }, [timelineMode]);
  const clearHistoryFilters = (keepQuery = false) => {
    if (!keepQuery) { setQuery(''); setIncludeHistory(false); }
    setHistoryDates(undefined);
    setHistoryTag(undefined); setHistoryMood(undefined); setFavoritesOnly(false);
    setPhotosOnly(undefined);
    setTagRename(null); setTagRenameError('');
    setConflictsOnly(false);
    setShowCalendar(false); setChoosingNewEntryDate(false); setHistoryPicker(null); setTagSearch(''); setTagLimit(24);
    resetHistoryScroll();
  };
  const relaxHistoryFilter = (key: HistoryFilterKey) => {
    switch (key) {
      case 'dates': setHistoryDates(undefined); break;
      case 'tag': setHistoryTag(undefined); setTagRename(null); setTagRenameError(''); break;
      case 'mood': setHistoryMood(undefined); break;
      case 'favorites': setFavoritesOnly(false); break;
      case 'photos': setPhotosOnly(undefined); break;
      case 'conflicts': setConflictsOnly(false); break;
    }
    setHistoryPicker(null);
    resetHistoryScroll();
  };
  const resetLockForm = (action: LockAction | null = null) => {
    setLockAction(action); setCurrentPassword(''); setPassword(''); setConfirm('');
  };
  const enter = (ss: Session) => {
    resetLockForm(); setForgot(false); setRecoveryGrant(null);
    setOpeningStep('choose'); setShowUnlockOptions(false);
    setVault(ss.bundle);
    if (ss.bundle.gate && Platform.OS !== 'web' && AppState.currentState === 'background') {
      ss.lock();
      return;
    }
    const vaultId = ss.bundle.header.vaultId;
    const resumeEntry = selectedEntry?.vaultId === vaultId;
    const resumeImport = importPreview && !importPreview.locked && importPreview.incoming.header.vaultId === vaultId;
    if (resumeImport) {
      try { setImportPreview({ ...previewImport(importPreview, ss.bundle, false), updated: true }); }
      catch (error) { setImportPreview(null); setBackupError(showError(error, '无法更新导入预览')); }
    }
    const resumeMarkdown = markdownImport?.header.vaultId === vaultId;
    const resumeBackupCheck = backupCheck?.vaultId === vaultId;
    const resumeTagRename = tagRenameAtLock.current?.vaultId === vaultId ? tagRenameAtLock.current.form : null;
    tagRenameAtLock.current = null;
    if (resumeTagRename) {
      setHistoryTag(resumeTagRename.source);
      setTagRename(resumeTagRename);
      setTagRenameError('请重新预览，核对当前受影响的日记。');
    }
    if (markdownImport && !resumeMarkdown) setMarkdownImport(null);
    if (backupCheck && !resumeBackupCheck) setBackupCheck(null);
    const pendingWrite = draftAtLock.current?.vaultId === vaultId ? draftAtLock.current.draft : null;
    draftAtLock.current = null;
    if (!resumeEntry) { setSelectedEntry(null); setEntryEdit(null); }
    sessionRef.current = ss; setSession(ss);
    setTab(resumeImport || resumeMarkdown || (resumeBackupCheck && tab === 'sync') ? 'sync'
      : resumeTagRename ? 'history' : resumeEntry ? (tab === 'review' ? 'review' : 'history') : 'write');
    refresh(ss);
    refreshTemplates();
    if (pendingWrite) {
      updateDraft(pendingWrite);
      setSaveState(pendingWrite.templateOnly ? '模板已填入，等待补写' : '有待保存的草稿');
    } else resetDraft();
    refreshRecoveredDrafts(ss, resumeEntry ? entryEdit?.checkpointId : undefined);
    try {
      setMemoriesEnabled(draftStorage.get(memoryPreferenceKey) !== 'off');
      setLastImport(readReceipt('import', vaultId));
      if (Platform.OS !== 'web') {
        setLastSync(readReceipt('sync', vaultId));
        setLastReceived(readReceipt('received', vaultId) ?? undefined);
      }
    } catch {
      // A local preference or receipt failure does not prevent opening the diary.
    }
    setBackupHandoffAt(null);
    setVerifiedBackup(null);
    setBackupReminderEnabled(false);
    jumpToBackup.current = false;
    reloadBackupStatus(vaultId);
  };
  const run = async (job: () => Promise<void>, reportError: (message: string) => void = setError) => {
    if (operations.current > 0) return;
    operations.current++;
    setBusy(true); setError(''); setNotice('');
    try { await job(); } catch (e) {
      if (e instanceof AppLockChangedError) refresh();
      reportError(showError(e, '操作失败，请重试'));
    }
    finally {
      operations.current--; setBusy(operations.current > 0);
      if (lockAfterOperation.current && operations.current === 0) {
        lockAfterOperation.current = false;
        try { await lock(); } catch { setError('锁定前保存失败，请重试保存'); }
        finally { setCovered(false); }
      }
    }
  };
  const savePhoto = (reference: PhotoReference, reportError: (message: string) => void) => run(async () => {
    const ss = sessionRef.current;
    if (!ss || ss.needsUnlock(ss.bundle.gate?.salt ?? null)) throw new Error('请先解锁日记本');
    const photo = await readEditorPhoto(ss.bundle, reference);
    if (sessionRef.current !== ss || ss.needsUnlock(ss.bundle.gate?.salt ?? null) || lockAfterOperation.current) {
      throw new Error('请解锁后再试');
    }
    const extension = photo.mime === 'image/png' ? 'png' : 'jpg';
    await download(new Uint8Array(photo.bytes), `diary-photo-${photo.id.slice(0, 12)}.${extension}`, photo.mime);
  }, reportError);
  useEffect(() => {
    const open = async () => {
      if (Platform.OS === 'web') draftOwner.current = await openDraftOwner(newDraftId(random));
      const saved = await store.load();
      setVault(saved);
      if (saved && !saved.gate) enter(Session.openStored(saved, null, store, random));
    };
    void open().catch(e => setError(e instanceof Error ? e.message : '本机存储不可用')).finally(() => setLoaded(true));
  }, []);
  useEffect(() => {
    if (Platform.OS !== 'web' || !session) return;
    let stopped = false;
    let inFlight = false;
    let seenReceipt = '';
    const canApply = () => !stopped && sessionRef.current === session && !document.hidden && operations.current === 0;
    const poll = async () => {
      if (inFlight || !canApply()) return;
      inFlight = true;
      try {
        const status = await localApi('/api/sync-status') as DesktopSyncStatus | null;
        if (!canApply() || status?.vaultId !== session.bundle.header.vaultId) return;
        // Versions are append-only. Lock settings can change without adding a version.
        const known = session.bundle;
        if (status.revisionCount > known.revisions.length || status.gateSalt !== (known.gate?.salt ?? null)) {
          const applied = await session.refresh(() => canApply() && session.bundle === known);
          if (!applied || !canApply()) return;
          refresh(session);
        }
        const signature = JSON.stringify([status.receipt, status.lastReceived]);
        if (signature !== seenReceipt) {
          setLastSync(status.receipt);
          setLastReceived(status.lastReceived);
          seenReceipt = signature;
        }
      } catch {
        // Manual refresh and the next poll can retry if the desktop service is restarting.
      } finally {
        inFlight = false;
      }
    };
    void poll();
    const interval = setInterval(poll, 8000);
    window.addEventListener('focus', poll);
    document.addEventListener('visibilitychange', poll);
    return () => {
      stopped = true;
      clearInterval(interval);
      window.removeEventListener('focus', poll);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [session]);
  const flush = useCallback((saveTemplate = false): Promise<void> => {
    clearTimeout(timer.current);
    const next = jobs.current.catch(() => {}).then(async () => {
      const ss = sessionRef.current;
      const d = draftRef.current;
      if (!ss) return;
      if (!d.id && !d.text.trim() && !d.photo) { setSaveState('尚未输入'); return; }
      if (d.templateOnly && !saveTemplate) { setSaveState('模板已填入，等待补写'); return; }
      if (fingerprint(d) === d.saved) { setSaveState('已保存到本机'); return; }
      try {
        const invalid = invalidEditorField(d);
        if (invalid) throw new EditorValidationError(editorErrors[invalid]);
        setSaveState('正在保存…');
        const r = await ss.saveDraft(entryContent(d), d.id ?? d.checkpointId, d.parents);
        const current = draftRef.current;
        const saved = fingerprint(d);
        // UI navigation waits for this queue, so the editor still refers to this entry.
        const updated = { ...current, id: r.entryId, parents: [r.id], saved, templateOnly: undefined };
        updateDraft(updated);
        checkpointWriting(updated);
        refresh(ss);
        setSaveLimit(null);
        if (draftRef.current === updated) setSaveState(fingerprint(current) === saved ? '已保存到本机' : '等待保存…');
      } catch (error) {
        setSaveState('保存失败');
        if (error instanceof AppLockChangedError) refresh(ss);
        if (error instanceof VaultCapacityError) setSaveLimit({ area: 'write', limit: error.limit });
        throw error;
      }
    });
    jobs.current = next;
    return next;
  }, []);
  const finishOrKeepWriting = async () => {
    try { await flush(); } catch {
      keepWritingDraft();
      setNotice('这条日记暂未保存，可在「未保存的草稿」继续。');
      return;
    }
    keepWritingDraft();
  };
  const waitForWritingSave = async () => {
    clearTimeout(timer.current);
    await jobs.current.catch(() => {});
  };
  const reportWithPendingWriting = (message: string) => {
    setNotice(hasPendingWriting(draftRef.current) ? `${message}。未保存的草稿仍在「随手记」。` : message);
  };
  const lock = useCallback(async (settingsChanged = false) => {
    const ss = sessionRef.current;
    if (!ss) return;
    if (!ss.bundle.gate) {
      await flush();
      return;
    }
    if (settingsChanged) await waitForWritingSave();
    else await flush().catch(() => {});
    if (hasPendingWriting(draftRef.current)) {
      draftAtLock.current = { vaultId: ss.bundle.header.vaultId, draft: draftRef.current };
    }
    if (settingsChanged && !ss.bundle.gate) {
      draftAtLock.current = null;
      return;
    }
    tagRenameAtLock.current = tagRename && tab === 'history' ? {
      vaultId: ss.bundle.header.vaultId, form: { source: tagRename.source, destination: tagRename.destination }
    } : null;
    ss.lock(); sessionRef.current = null; setSession(null);
    resetLockForm(); setForgot(false); setRecoveryGrant(null);
    resetDraft(); setWritingTemplates([]); setList([]); setShowTrash(false); setTrashQuery(''); setHistoryVisited(false); clearHistoryFilters();
    timelineOffsets.current = { history: 0, trash: 0 };
    setReviewMonth(undefined); setShowReviewMonths(false); setShowReviewDays(false); setReviewLimit(20); reviewOffset.current = 0; reviewRestoreOffset.current = null;
    setReviewYear(undefined);
    setShowReviewTopics(false); setReviewTagLimit(8);
    setShowAnniversary(false); setAnniversaryLimit(6); lastRandomEntry.current = undefined;
    setRecoveredDrafts([]); setDiscardDraftPreview(null);
    setLastImport(null); setLastSync(null); setLastReceived(undefined); setSyncDetails(null); setBackupHandoffAt(null); setSyncError(null); setSyncPhase(''); setBackupError('');
    restoreSyncOffset.current = null;
    setSyncReturnTarget(null);
    setBackupFallback(null);
    setVerifiedBackup(null);
    setBackupReminderEnabled(false);
    jumpToBackup.current = false;
    setMarkdownError('');
    setFilteredExport(null);
    setPassword(''); setConfirm(''); setPairText(''); setRecentPairing(null); setDesktopPairing(null); setScan(false); setShowEditorSync(false);
    setExportConfirm(false); setDeleteConfirm(false); setError('');
    setNotice(settingsChanged ? '应用锁已更新，请重新解锁。未保存的文字可在解锁后继续编辑。' : '');
    if (Platform.OS === 'web' && activePairing) {
      await localApi(`/api/pair?id=${activePairing.id}`, 'DELETE').catch(() => {});
    }
  }, [activePairing, flush, tab, tagRename]);
  const needsUnlock = !!session?.needsUnlock(vault?.gate?.salt ?? null);
  const readPhoto = useCallback(async (reference: PhotoReference) => {
    const ss = sessionRef.current;
    if (!ss) throw new Error('请先解锁日记本');
    try {
      const uri = await readEditorPhotoUrl(ss.bundle, reference);
      if (sessionRef.current !== ss) throw new Error('请先解锁日记本');
      return uri;
    } catch (error) {
      if (error instanceof AppLockChangedError) {
        await ss.refresh();
        if (sessionRef.current === ss) refresh(ss);
      }
      throw error;
    }
  }, []);
  useEffect(() => {
    if (Platform.OS !== 'web' || !session || needsUnlock) return;
    const vaultId = session.bundle.header.vaultId;
    const onStorage = (event: StorageEvent) => {
      if (sessionRef.current === session && event.storageArea === window.localStorage) reloadBackupStatus(vaultId, event.key);
    };
    window.addEventListener('storage', onStorage);
    // Catch changes between loading the diary and subscribing to events.
    reloadBackupStatus(vaultId);
    return () => window.removeEventListener('storage', onStorage);
  }, [session, needsUnlock, reloadBackupStatus]);
  const activeEditId = entryEdit?.checkpointId;
  useEffect(() => {
    if (Platform.OS !== 'web' || !session || needsUnlock) return;
    let pending: ReturnType<typeof setTimeout> | undefined;
    const reloadDrafts = () => {
      if (sessionRef.current === session) refreshRecoveredDrafts(session, activeEditId);
    };
    const onStorage = (event: StorageEvent) => {
      if (!isWorkingDraftKey(session.bundle.header.vaultId, event.key)) return;
      clearTimeout(pending);
      pending = setTimeout(reloadDrafts, 150);
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', reloadDrafts);
    return () => {
      clearTimeout(pending);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', reloadDrafts);
    };
  }, [session, activeEditId, needsUnlock]);
  useEffect(() => {
    if (Platform.OS === 'web' && session && !needsUnlock) refreshRecoveredDrafts(session, activeEditId);
  }, [session, vault?.revisions, activeEditId, needsUnlock]);
  useEffect(() => {
    if (!needsUnlock || busy || covered || sessionRef.current !== session) return;
    setCovered(true);
    void lock(true).catch(() => setError('锁定前保存失败，请重试保存')).finally(() => setCovered(false));
  }, [busy, covered, needsUnlock, lock, session]);
  useEffect(() => {
    if (tab === 'history' && session) setHistoryVisited(true);
  }, [session, tab]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state !== 'background' || Platform.OS === 'web') return;
      setRecoveryGrant(null);
      if (!sessionRef.current) return;
      if (sessionRef.current.bundle.gate) setCovered(true);
      if (operations.current > 0) { lockAfterOperation.current = true; return; }
      lock().catch(() => setError('保存失败，请返回后重试保存')).finally(() => setCovered(false));
    });
    return () => sub.remove();
  }, [lock]);
  useEffect(() => {
    if (Platform.OS !== 'web' || !session) return;
    let timeout: ReturnType<typeof setTimeout>;
    const arm = () => {
      clearTimeout(timeout);
      if (vault?.gate) timeout = setTimeout(() => lock().catch(() => setError('锁定前保存失败，请先保存')), 5 * 60000);
    };
    arm(); document.addEventListener('pointerdown', arm); document.addEventListener('keydown', arm, true);
    return () => { clearTimeout(timeout); document.removeEventListener('pointerdown', arm); document.removeEventListener('keydown', arm, true); };
  }, [session, vault?.gate, lock]);
  useEffect(() => {
    if (Platform.OS !== 'web' || (!session && !entryEditDirty)) return;
    const unload = (event: BeforeUnloadEvent) => {
      const d = draftRef.current;
      if (checkpointFailed && (entryEditDirty || hasPendingWriting(d))) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', unload);
    return () => window.removeEventListener('beforeunload', unload);
  }, [session, entryEditDirty, checkpointFailed]);
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const show = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', () => setKeyboardVisible(true));
    const hide = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => setKeyboardVisible(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  useEffect(() => {
    if (Platform.OS !== 'android' || !session ||
      !((tab === 'history' && (selectedEntry || showTrash)) || (tab === 'review' && selectedEntry))) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (operations.current > 0) return true;
      if (entryEditDirty) {
        setError(leaveEditMessage);
      } else if (entryEdit) {
        setEntryEdit(null);
        setError('');
      } else if (deleteConfirm) {
        setDeleteConfirm(false);
      } else if (!selectedEntry) {
        switchTrashMode(false);
      } else {
        if (selectedEntry.fromSync && syncDetails) {
          restoreSyncOffset.current = settingsOffset.current;
          setTab('sync');
        }
        setSelectedEntry(null);
        setError('');
        setNotice('');
      }
      return true;
    });
    return () => sub.remove();
  }, [session, tab, selectedEntry, entryEdit, entryEditDirty, deleteConfirm, showTrash, syncDetails]);
  const changed = (patch: Partial<Draft>) => {
    setDeleteConfirm(previous => previous && previous.kind === 'write' ? false : previous);
    if (patch.text) setWritingPicker(null);
    const current = draftRef.current;
    const templateOnly = patch.templateOnly ?? (patch.photo === undefined && (patch.text === undefined || patch.text === current.text)
      ? current.templateOnly : undefined);
    const next = { ...current, ...patch, templateOnly, checkpointId: current.checkpointId ?? newDraftId(random) };
    updateDraft(next);
    checkpointWriting(next);
    setError(''); setSaveLimit(null); setCapacityExportError(''); clearTimeout(timer.current);
    setSaveState(templateOnly ? '模板已填入，等待补写' : '等待保存…');
    if (!templateOnly) timer.current = setTimeout(() => flush().catch(error => {
      if (!(error instanceof VaultCapacityError || error instanceof EditorValidationError)) setError(showError(error, '保存失败'));
    }), 900);
  };
  const changePhoto = (apply: (photo?: PhotoReference) => void, remove: boolean) => {
    if (remove) { apply(); return; }
    return run(async () => {
      const ss = sessionRef.current;
      if (!ss) return;
      const bytes = await pickDiaryPhoto();
      if (!bytes || sessionRef.current !== ss) return;
      const photo = await saveEditorPhoto(ss.bundle, bytes);
      if (sessionRef.current === ss) apply(photo);
    });
  };
  const saveWriting = () => run(async () => {
    try { await flush(true); } catch (error) {
      if (!(error instanceof VaultCapacityError || error instanceof EditorValidationError)) throw error;
    }
  });
  const insertTemplate = (template: WritingTemplate) => {
    if (!sessionRef.current || operations.current > 0 || draftRef.current.id || draftRef.current.text) return;
    clearWritingPrompt();
    changed({ text: template.body, templateOnly: true });
  };
  const authenticate = (skipLock = false) => {
    if (operations.current > 0 || sessionRef.current) return;
    return run(async () => {
      const before = vault ? await loadCurrentVault(store, vault) : pendingImport ? await store.load() : null;
      if (before !== vault) setVault(before);
      if (vault && (!before || before.header.vaultId !== vault.header.vaultId)) {
        resetLockForm();
        throw new Error('本机日记本已变化，请重新打开');
      }
      const credential = skipLock ? null : password;
      if (!skipLock && !before?.gate && !vault?.gate && password !== confirm) throw new Error('两次口令不一致');
      const ss = before ? Session.openStored(before, credential, store, random)
        : pendingImport ? await Session.open(pendingImport.incoming, credential, store, random, pendingImport.photos)
        : await Session.create(credential, store, random);
      if (before && !before.gate && !vault?.gate && credential !== null) {
        await ss.changeGate(createGate(credential, random), '');
      }
      enter(ss);
      if (pendingImport) {
        setPendingImport(null);
        if (before) {
          setTab('sync');
          try { setImportPreview(previewImport(pendingImport, ss.bundle, false)); }
          catch (error) { setBackupError(showError(error, '无法预览日记')); }
        } else {
          rememberTransfer(pendingImport.source === 'backup' ? 'import' : 'sync', transferReceipt(null, ss.bundle, pendingImport.source === 'computer'));
          setNotice(pendingImport.source === 'backup' ? '备份已导入' : '已接收电脑上的日记');
        }
      }
    });
  };
  const cancelOpening = () => {
    Keyboard.dismiss();
    resetLockForm();
    setPendingImport(null); setImportPreview(null); setScan(false);
    setOpeningStep('choose'); setPairText(''); setSyncError(null); setBackupError(''); setError('');
  };
  useEffect(() => {
    if (Platform.OS !== 'android' || session || forgot ||
      (!scan && openingStep === 'choose' && !pendingImport && !importPreview?.locked)) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (operations.current > 0) return true;
      if (scan) setScan(false);
      else if (importPreview?.locked) { setImportPreview(null); setBackupError(''); }
      else cancelOpening();
      return true;
    });
    return () => back.remove();
  }, [session, forgot, openingStep, pendingImport, importPreview, scan]);
  const changeLock = () => {
    if (operations.current > 0 || !lockAction) return;
    return run(async () => {
      await waitForWritingSave();
      const ss = sessionRef.current;
      if (!ss) throw new Error('请先打开日记本');
      const gate = ss.bundle.gate;
      ss.verifyPassword(currentPassword);
      let next: Gate | null = null;
      let newRecoveryId: string | null = null;
      if (lockAction === 'enable' || lockAction === 'change') {
        if (password !== confirm) throw new Error('两次口令不一致');
        next = createGate(password, random);
        if (gate?.recoveryId) next.recoveryId = gate.recoveryId;
      } else if (lockAction === 'enableRecovery') {
        if (!gate || !screenLock?.isAvailable()) throw new Error('请先在手机系统中设置安全锁屏');
        newRecoveryId = await screenLock.enroll();
        if (!newRecoveryId) return;
        next = { ...gate, recoveryId: newRecoveryId };
      } else if (lockAction === 'disableRecovery' && gate) {
        next = { salt: gate.salt, verifier: gate.verifier };
      }
      try {
        await ss.changeGate(next, currentPassword);
      } catch (e) {
        if (newRecoveryId) await screenLock?.forget(newRecoveryId).catch(() => {});
        throw e;
      }
      if (gate?.recoveryId && gate.recoveryId !== next?.recoveryId) {
        await screenLock?.forget(gate.recoveryId).catch(() => {});
      }
      refresh(ss); resetLockForm(); reportWithPendingWriting('应用锁设置已保存');
    });
  };
  const authorizeReset = () => {
    const recoveryId = vault?.gate?.recoveryId;
    const deviceLock = screenLock;
    if (operations.current > 0 || !deviceLock || !recoveryId) return;
    return run(async () => {
      setRecoveryGrant(await deviceLock.authorize(recoveryId));
    });
  };
  const resetPassword = () => {
    const gate = vault?.gate;
    if (operations.current > 0 || !vault || !gate?.recoveryId || !recoveryGrant || AppState.currentState === 'background') return;
    return run(async () => {
      if (password !== confirm) throw new Error('两次口令不一致');
      const next = { ...createGate(password, random), recoveryId: gate.recoveryId };
      setRecoveryGrant(null);
      const saved = await resetAppPassword({ vaultId: vault.header.vaultId, expected: gate, next }, recoveryGrant);
      setVault(saved);
      setForgot(false);
      resetLockForm();
      setNotice('日记口令已重设，请使用新口令解锁');
    });
  };
  const changeTab = (next: Tab, showBackup = false) => {
    if (next === tab && !selectedEntry && !(tab === 'history' && showTrash)) {
      if (tab === 'history') resetHistoryScroll();
      return;
    }
    if (entryEditDirty) { setError(leaveEditMessage); return; }
    return run(async () => {
      try { await flush(); }
      catch {
        const stored = checkpointWriting(draftRef.current);
        setNotice(stored ? '日记还未保存，草稿已留在「随手记」。' : '日记还未保存，内容仍在「随手记」编辑框中。');
      }
      try { await sessionRef.current?.refresh(); refresh(); }
      catch { setError('暂时无法刷新，当前显示的是上次载入的日记。'); }
      if (next === 'write' || next === 'sync') refreshTemplates();
      if (tab === 'review' && !selectedEntry && next !== 'review') reviewRestoreOffset.current = reviewOffset.current;
      if (tab === 'history' && next === 'history' && !selectedEntry) {
        switchTrashMode(false);
      }
      setDiscardDraftPreview(null);
      jumpToBackup.current = showBackup;
      setTab(next); setSelectedEntry(null); setEntryEdit(null); setDeleteConfirm(false); resetLockForm();
    });
  };
  const startNewEntry = (date?: string) => run(async () => {
    await finishOrKeepWriting();
    if (tab === 'review') reviewRestoreOffset.current = reviewOffset.current;
    resetDraft(date);
    setTab('write'); setSelectedEntry(null); setEntryEdit(null); setDeleteConfirm(false);
  });
  const newEntry = () => {
    if (operations.current > 0 || choosingNewEntryDate) return;
    if (entryEditDirty) { setError(leaveEditMessage); return; }
    if (tab === 'history' && !showTrash && historyDates && !historyDate) {
      Keyboard.dismiss();
      setChoosingNewEntryDate(true);
      return;
    }
    return startNewEntry(tab === 'history' && !showTrash ? historyDate : undefined);
  };
  const withRecoveredDraft = async (snapshot: StoredDraft, change: (latest: StoredDraft, ss: Session) => void) => {
    const ss = sessionRef.current;
    if (!ss || snapshot.id === draftRef.current.checkpointId || snapshot.id === activeEditId) return;
    await changeRecoveredDraft(snapshot.id, isOpen => {
      if (sessionRef.current !== ss) return;
      const latest = loadWorkingDraft(draftStorage, ss.bundle, snapshot.id);
      if (!latest) {
        refreshRecoveredDrafts(ss, activeEditId);
        throw new Error('这份草稿已保存或移除。');
      }
      if (latest.owner && latest.owner !== draftOwner.current && isOpen(latest.owner)) {
        throw new Error('这份草稿正在另一个窗口编辑。请在那里继续。');
      }
      change(latest, ss);
    });
  };
  const discardDraft = (pending: StoredDraft) => run(async () => {
    setDiscardDraftPreview(null);
    await withRecoveredDraft(pending, (latest, ss) => {
      if (JSON.stringify(latest) !== JSON.stringify(pending)) {
        refreshRecoveredDrafts(ss, activeEditId);
        throw new Error('草稿已有更新，请核对内容后再丢弃。');
      }
      if (!forgetCheckpoint(latest.id)) throw new Error('草稿未能丢弃，请重试。');
    });
  });
  const resumeDraft = (snapshot: StoredDraft) => run(async () => {
    if (entryEditDirty) throw new Error(leaveEditMessage);
    await waitForWritingSave();
    await withRecoveredDraft(snapshot, (pending, ss) => {
      const original = pending.kind === 'edit' ? findRevision(ss.bundle, pending.revisionId) : undefined;
      if (pending.kind === 'edit' && original?.entryId !== pending.entryId) throw new Error('找不到这份草稿对应的日记版本');
      const current = draftRef.current;
      const parkCurrent = hasPendingWriting(current);
      const parked = parkCurrent ? checkpointWriting(current, true) : undefined;
      if (parkCurrent && !parked) throw new Error('草稿未能保存，内容仍在编辑框中。');
      if (!checkpoint(pending)) {
        if (parked) checkpointWriting(current);
        throw new Error('草稿未能打开，请重试。');
      }
      if (parked || pending.kind === 'write') resetDraft();
      const recoveredValues: EditorValues = {
        date: pending.date, text: pending.text, tagsText: pending.tagsText ?? '', favorite: pending.favorite ?? false, mood: pending.mood, photo: pending.photo
      };
      if (pending.kind === 'write') {
        updateDraft({
          id: pending.parents.length ? pending.entryId : undefined,
          ...recoveredValues, checkpointId: pending.id, parents: pending.parents, saved: '',
          templateOnly: pending.parents.length ? undefined : pending.templateOnly
        });
        setTab('write');
        setSelectedEntry(null);
        setEntryEdit(null);
        setSaveState(pending.templateOnly ? '模板已填入，等待补写' : '有待保存的草稿');
      } else if (original) {
        const fromReview = tab === 'review' && selectedEntry?.entryId === pending.entryId;
        setSelectedEntry({ vaultId: ss.bundle.header.vaultId, entryId: pending.entryId, revisionId: pending.revisionId,
          reviewSource: fromReview ? selectedEntry.reviewSource : undefined });
        setEntryEdit({
          checkpointId: pending.id, revisionId: pending.revisionId,
          ...recoveredValues, parents: pending.parents, originalParents: pending.originalParents ?? pending.parents,
          original: fingerprint(editorValues(original.content))
        });
        setTab(fromReview ? 'review' : 'history');
      }
      setRecoveredDrafts(current => {
        const remaining = current.filter(draft => draft.id !== pending.id && draft.id !== parked?.id);
        return parked ? [parked, ...remaining] : remaining;
      });
      setDiscardDraftPreview(null);
      setDeleteConfirm(false);
      setNotice(parked ? '已打开草稿，刚才写的内容已留作草稿。' : '已打开未保存的草稿');
    });
  });
  const sharedText = sharedTexts[0];
  const sharedTextTooLong = !!sharedText && sharedText.length > MAX_DIARY_TEXT;
  const dismissSharedText = () => {
    sharedTextScroll.current?.scrollTo({ y: 0, animated: false });
    setSharedTexts(current => current.slice(1));
    setShareError('');
  };
  const saveSharedText = () => {
    const ss = sessionRef.current;
    if (!ss || !sharedText || sharedTextTooLong || operations.current > 0) return;
    try {
      const id = newDraftId(random);
      const stored = saveWorkingDraft(draftStorage, ss.bundle.header.vaultId, {
        id, entryId: id, kind: 'write', date: localDate(), text: sharedText, parents: []
      });
      setRecoveredDrafts(current => [stored, ...current]);
      dismissSharedText();
      setNotice('已存到「随手记 → 未保存的草稿」');
    } catch {
      setShareError('草稿保存失败，请重试。');
    }
  };
  const readBackupFile = async () => {
    setBackupError('');
    const text = await pickBackup();
    if (text === null) return null;
    try {
      return parseDiaryBackup(text);
    } catch (e) {
      if (e instanceof SyntaxError) throw new Error('文件无法读取，请选择完整的 .diary 备份');
      throw e;
    }
  };
  const checkBackup = () => run(async () => {
    setBackupCheck(null);
    setImportPreview(null);
    const backup = await readBackupFile();
    const ss = sessionRef.current;
    if (!backup || !ss) return;
    const { bundle: incoming } = backup;
    await ss.refresh();
    refresh(ss);
    const comparison = compareBackupHistory(ss.bundle, incoming);
    const history = revisionHistoryFingerprint(ss.bundle);
    setBackupCheck({ vaultId: ss.bundle.header.vaultId, history, contents: backupContents(incoming), comparison });
    if (comparison && comparison.localOnly === 0 && comparison.mismatched === 0) {
      const verified = { at: new Date().toISOString(), history };
      setVerifiedBackup(verified);
      try {
        draftStorage.set(transferKey('verified-backup', ss.bundle.header.vaultId), JSON.stringify(verified));
      } catch { /* Keep the check result visible if local receipt storage is unavailable. */ }
    }
  }, setBackupError);
  const changeBackupReminder = (enabled: boolean) => run(async () => {
    const ss = sessionRef.current;
    if (!ss) return;
    setBackupError('');
    draftStorage.set(transferKey('backup-reminder', ss.bundle.header.vaultId), enabled ? 'on' : 'off');
    setBackupReminderEnabled(enabled);
  }, () => setBackupError('备份提醒设置保存失败，请重试。'));
  const importFile = () => run(async () => {
    setBackupCheck(null);
    setImportPreview(null);
    const backup = await readBackupFile();
    if (!backup) return;
    const ss = sessionRef.current;
    if (ss) {
      await ss.refresh();
      refresh(ss);
    }
    setImportPreview(previewImport({ source: 'backup', incoming: backup.bundle, photos: backup.photos }, ss?.bundle ?? await store.load(), !ss));
  }, setBackupError);
  const confirmImport = () => {
    if (!importPreview || importPreview.limit) return;
    return run(async () => {
      setBackupError('');
      const ss = sessionRef.current;
      if (!ss) {
        mergeBundles(await store.load(), importPreview.incoming);
        setPendingImport({ source: importPreview.source, incoming: importPreview.incoming, photos: importPreview.photos });
        setImportPreview(null);
        return;
      }
      if (!importPreview.before) throw new Error('请重新选择备份并预览');
      await waitForWritingSave();
      const receipt = await ss.importBackup(importPreview.incoming, revisionHistoryFingerprint(importPreview.before), importPreview.photos);
      refresh(ss);
      if (!receipt) {
        if (!ss.needsUnlock(ss.bundle.gate?.salt ?? null)) {
          setImportPreview({ ...previewImport(importPreview, ss.bundle, false), updated: true });
        }
        return;
      }
      rememberTransfer(importPreview.source === 'backup' ? 'import' : 'sync', receipt);
      setImportPreview(null);
      reportWithPendingWriting(importPreview.source === 'backup' ? '备份已导入' : '已接收电脑上的日记');
    }, setBackupError);
  };
  const downloadSavedBackup = async (area: 'settings' | 'write' | 'edit', loaded = false) => {
    const ss = sessionRef.current;
    if (!ss) return;
    if (!loaded) {
      setBackupFallback(null);
      try { await ss.refresh(); }
      catch {
        setBackupFallback(area);
        return;
      }
      refresh(ss);
    }
    if (ss.needsUnlock(ss.bundle.gate?.salt ?? null)) throw new Error('应用锁已更新，请解锁后再导出备份。');
    const text = await backupFileContents(ss.bundle);
    if (sessionRef.current !== ss || ss.needsUnlock(ss.bundle.gate?.salt ?? null)) throw new Error('请解锁后再导出备份。');
    await download(text, `diary-${localDate()}${loaded ? '-loaded' : ''}.diary`, 'application/json');
    setBackupFallback(null);
    const at = new Date().toISOString();
    setBackupHandoffAt(at);
    try { draftStorage.set(transferKey('backup', ss.bundle.header.vaultId), at); } catch { /* Keep the current status visible. */ }
    setNotice(loaded ? '已打开已载入版本的备份保存流程，请确认目标位置有文件。'
      : '已打开备份保存流程，请确认目标位置有文件');
  };
  const exportBackup = (area: 'settings' | 'write' | 'edit', loaded = false) => {
    const reportError = area === 'settings' ? setBackupError : setCapacityExportError;
    return run(async () => {
      reportError('');
      await downloadSavedBackup(area, loaded);
    }, reportError);
  };
  const backupFallbackActions = (area: 'settings' | 'write' | 'edit') => backupFallback === area && <View style={s.tagField}>
    <Text accessibilityRole="alert" style={s.body}>暂时无法读取最新日记。可以重试，或导出当前已载入的 {vault?.revisions.length ?? 0} 个版本。已载入的版本可能缺少最近保存的内容。</Text>
    <View style={s.actions}>
      <Button title="重试导出最新备份" secondary disabled={busy} onPress={() => exportBackup(area)} />
      <Button title="导出已载入的备份" secondary disabled={busy} onPress={() => exportBackup(area, true)} />
      <Button title="关闭备份提示" secondary disabled={busy} onPress={() => setBackupFallback(null)} />
    </View>
  </View>;
  const previewTagRename = () => run(async () => {
    const ss = sessionRef.current;
    if (!ss || !tagRename) return;
    Keyboard.dismiss();
    setTagRenameError('');
    await ss.refresh();
    refresh(ss);
    setTagRename({ ...tagRename, preview: planTagRename(ss.entries, tagRename.source, tagRename.destination) });
  }, setTagRenameError);
  const confirmTagRename = () => run(async () => {
    const ss = sessionRef.current;
    if (!ss || !tagRename?.preview?.targets.length || entryEditDirty) return;
    setTagRenameError('');
    await waitForWritingSave();
    const preview = tagRename.preview;
    const applied = await ss.renameTag({
      vaultId: ss.bundle.header.vaultId, source: tagRename.source, destination: preview.target,
      parents: preview.targets.map(({ parent }) => parent.id), conflicts: preview.conflicts
    });
    refresh(ss);
    if (!applied) {
      const current = planTagRename(ss.entries, tagRename.source, tagRename.destination);
      setTagRename({ ...tagRename, preview: current });
      setTagRenameError('日记版本有更新，请核对新的影响范围。');
      return;
    }
    setHistoryTag(preview.target);
    setHistoryPicker(null);
    setTagRename(null);
    resetHistoryScroll();
    const message = `已更新 ${preview.targets.length} 条日记的标签`;
    if (preview.conflicts && tagKey(tagRename.source) !== tagKey(preview.target)) {
      setNotice(`${message}。有冲突的日记仍使用原标签，相关常用筛选继续保留。`);
      return;
    }
    try {
      const vaultId = ss.bundle.header.vaultId;
      const { updated, failed } = await changeSavedFilters(vaultId, () =>
        renameSavedFilterTag(draftStorage, vaultId, tagRename.source, preview.target));
      setNotice(updated ? `${message}，同步更新 ${updated} 个常用筛选。` : message);
      if (failed) setError(`有 ${failed} 个本机常用筛选未能更新。`);
    } catch {
      setNotice(message);
      setError('无法读取本机的常用筛选。');
    }
  }, setTagRenameError);
  const cancelMarkdownImport = () => {
    setMarkdownImport(null);
    setExcludedMarkdownIds(new Set());
    setShowExistingMarkdown(false);
    setExpandedMarkdownId(undefined);
    setMarkdownError('');
  };
  const previewMarkdownImport = () => run(async () => {
    const ss = sessionRef.current;
    if (!ss) return;
    cancelMarkdownImport();
    const text = await pickBackup('markdown');
    if (text === null) return;
    const updatedAt = new Date().toISOString();
    const revisions = parseMarkdownEntries(text).map(entry =>
      createRevision(random, { ...entry, updatedAt, deleted: false }));
    const incoming = { format: ss.bundle.format, header: ss.bundle.header, revisions };
    if (vaultSnapshotBytes(incoming) > MAX_BYTES) throw new Error('这份 Markdown 转成日记后超过 16 MiB，请拆成多个文件再导入。');
    await ss.refresh();
    refresh(ss);
    setMarkdownPreviewLimit(10);
    setMarkdownImport(incoming);
  }, setMarkdownError);
  const confirmMarkdownImport = () => run(async () => {
    const ss = sessionRef.current;
    if (!ss || !markdownImport || !markdownSelected.length || markdownLimit) return;
    setMarkdownError('');
    let result;
    try { result = await ss.importMarkdown(markdownImport, markdownSelected.map(({ revision }) => revision.id)); }
    catch (error) {
      if (error instanceof VaultCapacityError) {
        await ss.refresh().catch(() => {});
        refresh(ss);
      }
      throw error;
    }
    refresh(ss);
    cancelMarkdownImport();
    setNotice(`已导入 ${result.added} 条 Markdown 日记${result.skipped ? `，跳过 ${result.skipped} 段已有内容` : ''}`);
  }, setMarkdownError);
  const previewFilteredExport = () => {
    Keyboard.dismiss();
    setFilteredExportError('');
    const rows = historyEntries.flatMap(({ entry, matching }) => {
      const revisions = matching.filter(revision => !revision.content.deleted);
      return revisions.length ? [{ entry, revisions }] : [];
    });
    setFilteredExport({
      text: markdownEntries(rows),
      diaries: rows.length,
      revisions: rows.reduce((total, row) => total + row.revisions.length, 0)
    });
  };
  const exportFiltered = () => {
    if (!filteredExport?.diaries) return;
    return run(async () => {
      const ss = sessionRef.current;
      if (!ss) return;
      setFilteredExportError('');
      await refreshForMarkdownExport(ss);
      await download(filteredExport.text, `diary-filtered-${localDate()}.md`, 'text/markdown');
      setFilteredExport(null);
      setNotice('已打开筛选结果的保存流程');
    }, setFilteredExportError);
  };
  const refreshForMarkdownExport = async (ss: Session) => {
    await ss.refresh();
    refresh(ss);
    if (ss.needsUnlock(ss.bundle.gate?.salt ?? null)) throw new Error('应用锁已更新，请解锁后再导出。');
  };
  const confirmMarkdownExport = () => run(async () => {
    const ss = sessionRef.current;
    if (!ss) return;
    setMarkdownExportError('');
    await refreshForMarkdownExport(ss);
    await download(ss.markdown(), `diary-${localDate()}.md`, 'text/markdown');
    setExportConfirm(false);
  }, setMarkdownExportError);
  const downloadDraftText = async (draft: Pick<WorkingDraft, 'date' | 'text' | 'tagsText' | 'mood' | 'favorite'>) => {
    const date = validDate(draft.date) ? draft.date : localDate();
    const tags = splitTags(draft.tagsText ?? '');
    const metadata = [draft.date, tags.length ? `标签：${tags.join('、')}` : '',
      draft.mood ? `心情：${MOOD_LABELS[draft.mood]}` : '', draft.favorite ? '已收藏' : ''].filter(Boolean);
    await download(`${metadata.join('\n')}\n\n${draft.text}`, `diary-draft-${date}.txt`, 'text/plain');
    setNotice('已打开草稿文本保存流程');
  };
  const exportStoredDraft = (pending: StoredDraft) => run(async () => {
    const ss = sessionRef.current;
    if (!ss) return;
    const latest = loadWorkingDraft(draftStorage, ss.bundle, pending.id);
    if (!latest) {
      refreshRecoveredDrafts(ss, activeEditId);
      throw new Error('这份草稿已保存或移除。');
    }
    await downloadDraftText(latest);
  });
  const sync = (text = pairText, reusable?: Pairing & { expires: number }) => run(async () => {
    Keyboard.dismiss();
    setSyncError(null); setSyncPhase('正在连接电脑…');
    let pairing: Pairing | undefined;
    try {
      if (reusable) {
        pairing = reusable;
        if (reusable.expires <= Date.now()) throw new SyncPairingError('配对码已过期，请在电脑生成新配对码。');
      } else {
        try { pairing = parsePairing(text); }
        catch { throw new Error('配对信息无效，请重新扫码或粘贴电脑上的完整配对信息'); }
      }
      await flush().catch(() => {});
      const ss = sessionRef.current;
      if (!ss) {
        const remote = await exchangeWithPhotos(pairing, null, random, loadSyncPhoto);
        if (!remote) throw new Error('电脑端还是空白，请先在一端创建日记本');
        setImportPreview(previewImport({ source: 'computer', incoming: remote.bundle, photos: remote.photos }, await store.load(), true));
      } else {
        await ss.refresh();
        const before = ss.bundle;
        setSyncPhase('正在交换日记…');
        const combined = await exchangeWithPhotos(pairing, before, random, loadSyncPhoto);
        if (!combined) throw new Error('电脑未返回同步结果，请重试');
        await ss.acceptSync(before, combined.bundle, combined.photos);
        refresh(ss);
        rememberTransfer('sync', transferReceipt(before, ss.bundle, true));
        // Only a successful exchange with the open diary can replace the current in-memory pairing.
        const expires = pairing.expires === undefined ? 0 : Math.min(pairing.expires, Date.now() + 5 * 60000);
        setRecentPairing(expires > Date.now() ? { ...pairing, expires } : null);
        reportWithPendingWriting('两端日记已交换并保存');
      }
      setPairText(''); setScan(false); setShowEditorSync(false);
    } catch (e) {
      if (e instanceof AppLockChangedError) refresh();
      const needsPairing = e instanceof SyncPairingError;
      if (needsPairing) {
        if (!reusable) setPairText('');
        setRecentPairing(current => current?.token === pairing?.token ? null : current);
      }
      const message = e instanceof VaultCapacityError
        ? `${e.message}，本次同步未完成。可继续使用已保存的日记，或从「我的 → 日记备份」导出。`
        : showError(e, '同步失败，请重试');
      setSyncError({ message, needsPairing });
    } finally {
      setSyncPhase('');
    }
  });
  const setEditorSync = (visible: boolean) => {
    Keyboard.dismiss();
    setScan(false); setPairText(''); setSyncError(null); setShowEditorSync(visible);
  };
  const syncControls = <>
    {!!syncError && <Text accessibilityRole="alert" style={s.error}>{syncError.message}</Text>}
    {recentPairing && !scan && !pairText.trim() && <Button title="与上次的电脑再次同步" disabled={busy}
      onPress={() => sync('', recentPairing)} />}
    {scan ? <Scanner onScan={text => { setScan(false); setPairText(text); void sync(text); }} onCancel={() => setScan(false)} /> :
      <Button title={syncError?.needsPairing ? '扫描新配对码' : '扫描电脑二维码并同步'} disabled={busy} onPress={() => setScan(true)} />}
    <Text style={s.body}>电脑配对信息</Text>
    <Field accessibilityLabel="配对信息" placeholder="粘贴电脑上的配对信息" multiline autoCapitalize="none" autoCorrect={false}
      value={pairText} onChangeText={text => { setPairText(text); setSyncError(null); }} editable={!busy} />
    <Button title={syncError && !syncError.needsPairing ? '重试同步' : '连接电脑并同步'}
      secondary disabled={busy || !pairText.trim()} onPress={() => sync()} />
    {!!syncPhase && <Text accessibilityLiveRegion="polite" style={s.body}>{syncPhase}</Text>}
  </>;
  const detail = selectedEntry && list.find(entry => entry.id === selectedEntry.entryId);
  const writingEntry = tab === 'write' && draft.id ? list.find(entry => entry.id === draft.id) : undefined;
  const writingHasNewVersions = writingEntry?.heads.some(head => !draft.parents.includes(head.id));
  const detailInTrash = !!detail && detail.heads.every(head => head.content.deleted);
  const trashedDetailContent = detailInTrash ? trashPreviews.get(detail.id)?.content : undefined;
  const latestDetailRevision = detail && latestReadableHead(detail.heads);
  const selectedDetailHead = detail && detail.heads.find(head => head.id === selectedEntry?.revisionId);
  const earlierVersion = vault && selectedEntry && !selectedDetailHead && !detailInTrash
    ? findRevision(vault, selectedEntry.revisionId) : undefined;
  const earlierDetailRevision = earlierVersion?.entryId === selectedEntry?.entryId ? earlierVersion : undefined;
  const detailRevision = selectedDetailHead || earlierDetailRevision || latestDetailRevision;
  const readableDetailContent = detailInTrash ? trashedDetailContent : detailRevision?.content;
  const readableDetailVersion = detailInTrash ? (detail && trashPreviews.get(detail.id)) : detailRevision;
  const detailDraft = detail && recoveredDrafts.find(draft => draft.kind === 'edit' && draft.entryId === detail.id);
  const writingValidation = saveState === '保存失败' ? invalidEditorField(draft) : null;
  const detailValidation = entryEdit && editValidation?.id === entryEdit.checkpointId ? editValidation.field : null;
  const incomingEditVersions = entryEdit && detail ? detail.heads.filter(head => !entryEdit.originalParents.includes(head.id)) : [];
  const originalMergeVersions = useMemo(() => vault && entryEdit && entryEdit.originalParents.length > 1
    ? entryEdit.originalParents.flatMap(id => findRevision(vault, id) ?? []) : [], [entryEdit?.originalParents, vault]);
  const detailHasConflict = !!detail && !detailInTrash && detail.heads.length > 1;
  const detailDeletion = deleteConfirm && deleteConfirm.kind === 'detail' ? deleteConfirm : null;
  const writingDeletion = deleteConfirm && deleteConfirm.kind === 'write' ? deleteConfirm : null;
  const readingEntry = (tab === 'history' || tab === 'review') && detailRevision;
  const openedVersionScope = selectedEntry?.versionSearchScope;
  const openedHistoryQuery = openedVersionScope?.query;
  const openedHistorySearch = useMemo(() => openedHistoryQuery ? diarySearch(openedHistoryQuery) : undefined, [openedHistoryQuery]);
  const readingSearch = tab === 'history' && !selectedEntry?.fromSync
    ? (showTrash ? trashSearch : openedHistorySearch ?? search)?.highlight : undefined;
  const readingSearchVersion = !!readingSearch && !!selectedDetailHead && !selectedEntry?.compareConflict;
  const showingHistoryList = tab === 'history' && !detailRevision;
  const splitHistory = Platform.OS === 'web' && width >= 1160 && tab === 'history' && !selectedEntry?.fromSync;
  const timelineVisible = showingHistoryList || splitHistory;
  const showingReview = tab === 'review' && !detailRevision;
  const reviewSource = tab === 'review' ? selectedEntry?.reviewSource : undefined;
  const readingHistory = tab === 'history' && !showTrash ? historyEntries : undefined;
  const readingReview = reviewSource === 'month' ? monthReview?.entries
    : reviewSource === 'anniversary' ? memories?.previousYears : undefined;
  const readingEntries = selectedEntry?.fromSync
    ? syncDetailEntries.map(entry => ({ entry, heads: entry.heads }))
    : readingHistory ?? readingReview ?? [];
  const readingFromSync = !!readingEntry && !!selectedEntry?.fromSync && !entryEdit;
  useEffect(() => {
    if (Platform.OS !== 'web' || !readingFromSync) return;
    document.getElementById('return-to-sync-details')?.focus();
  }, [readingFromSync]);
  useEffect(() => {
    if (tab !== 'sync' || !syncReturnTarget || busy) return;
    const frame = requestAnimationFrame(() => {
      const y = restoreSyncOffset.current;
      restoreSyncOffset.current = null;
      if (y !== null) settingsScroll.current?.scrollTo({ y, animated: false });
      if (Platform.OS === 'web') {
        const row = document.getElementById(`sync-entry-${syncReturnTarget.entryId}`);
        const revision = document.getElementById(`sync-revision-${syncReturnTarget.revisionId}`);
        const target = revision ?? row?.querySelector<HTMLElement>('[role="button"]') ?? document.getElementById('sync-details-heading');
        if (target) {
          target.focus({ preventScroll: true });
          const viewport = settingsScroll.current?.getScrollableNode();
          if (viewport instanceof HTMLElement) {
            const bounds = target.getBoundingClientRect();
            const visible = viewport.getBoundingClientRect();
            if (bounds.top < visible.top || bounds.bottom > visible.bottom) target.scrollIntoView({ block: 'nearest' });
          }
        }
      }
      setSyncReturnTarget(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [tab, busy, syncReturnTarget]);
  const readingIndex = detail && !entryEdit && readingEntries.length > 1
    ? readingEntries.findIndex(({ entry }) => entry.id === detail.id) : -1;
  useEffect(() => {
    if (!showingHistoryList || !openingFilteredHistory.current) return;
    openingFilteredHistory.current = false;
    timelineOffsets.current.history = 0;
    historyScroll.current?.scrollToOffset({ offset: 0, animated: false });
    if (Platform.OS === 'web') historyHeading.current?.focus();
  }, [showingHistoryList]);
  useEffect(() => {
    if (!showingHistoryList || !historyFocus.current) return;
    const target = historyFocus.current;
    historyFocus.current = null;
    if (target.isConnected) target.focus({ preventScroll: true });
  }, [showingHistoryList]);
  useEffect(() => {
    if (Platform.OS !== 'web' || !session || !timelineVisible || showCalendar) return;
    const searchShortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'f') return;
      event.preventDefault();
      historyScroll.current?.scrollToOffset({ offset: 0, animated: false });
      historySearch.current?.focus();
    };
    window.addEventListener('keydown', searchShortcut, true);
    return () => window.removeEventListener('keydown', searchShortcut, true);
  }, [session, timelineVisible, showCalendar]);
  const closeEntry = () => {
    if (selectedEntry?.fromSync && syncDetails) {
      restoreSyncOffset.current = settingsOffset.current;
      setTab('sync');
    }
    setSelectedEntry(null); setEntryEdit(null); setDeleteConfirm(false); setError(''); setNotice('');
    if (saveLimit?.area === 'edit') setSaveLimit(null);
  };
  const changeTrashMode = (visible: boolean) => {
    if (entryEditDirty) { setError(leaveEditMessage); return; }
    closeEntry(); switchTrashMode(visible);
  };
  const openFilteredHistory = ({ tag, dates, mood }: { tag?: string; dates?: DateRange; mood?: Mood }) => {
    if (operations.current > 0 || entryEdit || deleteConfirm) return;
    clearHistoryFilters();
    setHistoryTag(tag); setHistoryDates(dates); setHistoryMood(mood);
    setShowTrash(false);
    openingFilteredHistory.current = true;
    closeEntry();
    setTab('history');
  };
  const browseDetailTag = (tag: string) => openFilteredHistory({ tag });
  const browseReview = (filters: { dates: DateRange; tag?: string; mood?: Mood }) => {
    if (operations.current > 0) return;
    setReviewMonth(activeMonth);
    reviewRestoreOffset.current = reviewOffset.current;
    openFilteredHistory(filters);
  };
  const selectEntry = (entry: Entry, revisionId: string, reviewSource?: ReviewSource, scope?: VersionSearchScope) => {
    if (!session) return;
    setSelectedEntry({ vaultId: session.bundle.header.vaultId, entryId: entry.id, revisionId, reviewSource, versionSearchScope: scope,
      historicalMatchId: scope && !entry.heads.some(head => head.id === revisionId) ? revisionId : undefined });
    setEntryEdit(null); setDeleteConfirm(false); setError(''); setNotice('');
  };
  const openEntry = (entry: Entry, revisionId: string, source?: ReviewSource) => {
    if (!session) return;
    const scope = tab === 'history' && !showTrash ? versionSearchScope : undefined;
    if (detail?.id === entry.id && detailRevision?.id === revisionId && scope === openedVersionScope) return;
    if (entryEditDirty) { setError(leaveEditMessage); return; }
    if (showingReview) {
      setReviewMonth(activeMonth);
      reviewRestoreOffset.current = reviewOffset.current;
    } else if (tab === 'history' && Platform.OS === 'web' && document.activeElement instanceof HTMLElement &&
      document.activeElement.getAttribute('role') === 'button') {
      historyFocus.current = document.activeElement;
    }
    selectEntry(entry, revisionId, source, scope);
  };
  const openSyncedEntry = (entry: Entry, revisionId: string) => {
    if (!session || operations.current > 0 || entryEditDirty) return;
    setSyncReturnTarget({ entryId: entry.id, revisionId });
    setSelectedEntry({ vaultId: session.bundle.header.vaultId, entryId: entry.id, revisionId, fromSync: true });
    setEntryEdit(null); setDeleteConfirm(false); setError(''); setNotice('');
    setTab('history');
  };
  const syncDetailsButton = (receipt: TransferReceipt) => !!receipt.entryIds?.length && <Button
    title="查看同步明细" secondary disabled={busy} expanded={syncDetails?.at === receipt.at} onPress={() => {
      setSyncDetailsLimit(syncDetailsPageSize);
      setSyncDetails(syncDetails?.at === receipt.at ? null : receipt);
    }} />;
  const moveReadingEntry = (offset: -1 | 1) => {
    if (operations.current > 0 || deleteConfirm || readingIndex < 0) return;
    const index = readingIndex + offset;
    const next = readingEntries[index];
    if (!next) return;
    if (selectedEntry?.fromSync) {
      const head = latestReadableHead(next.heads);
      openSyncedEntry(next.entry, head.id);
      setSyncDetailsLimit(limit => Math.max(limit, Math.ceil((index + 1) / syncDetailsPageSize) * syncDetailsPageSize));
      if (Platform.OS === 'web' && (offset < 0 ? index === 0 : index === readingEntries.length - 1)) {
        const current = offset < 0 ? 'read-previous-sync-diary' : 'read-next-sync-diary';
        if (document.activeElement?.id === current) requestAnimationFrame(() => {
          document.getElementById(offset < 0 ? 'read-next-sync-diary' : 'read-previous-sync-diary')?.focus();
        });
      }
      return;
    }
    const history = readingHistory?.[index];
    const scope = readingHistory && versionSearchScope;
    const head = scope ? history?.heads[0] : history?.latest ?? history?.matching.find(revision => !revision.content.deleted) ?? history?.matching[0] ??
      next.heads.find(revision => !revision.content.deleted);
    if (head) selectEntry(next.entry, head.id, reviewSource, scope);
  };
  const openRandomMemory = () => {
    if (!memories?.randomPool.length) return;
    const pool = memories.randomPool.length > 1
      ? memories.randomPool.filter(({ entry }) => entry.id !== lastRandomEntry.current)
      : memories.randomPool;
    const { entry, head } = pool[Math.floor(Math.random() * pool.length)];
    lastRandomEntry.current = entry.id;
    openEntry(entry, head.id, 'random');
  };
  const changeMemories = (enabled: boolean) => run(async () => {
    draftStorage.set(memoryPreferenceKey, enabled ? 'on' : 'off');
    setMemoriesEnabled(enabled);
    setShowAnniversary(false); setAnniversaryLimit(6); lastRandomEntry.current = undefined;
    reviewOffset.current = 0; reviewRestoreOffset.current = null;
  });
  const changeReviewMonth = (month: string) => {
    setReviewMonth(month); setReviewLimit(20); setReviewTagLimit(8);
    reviewOffset.current = 0; reviewRestoreOffset.current = null;
    reviewScroll.current?.scrollTo({ y: 0, animated: false });
  };
  const editEntry = (version: Revision) => {
    if (!detail || !selectedEntry || version.content.deleted || !detail.heads.some(head => head.id === version.id)) return;
    const values = editorValues(version.content);
    const others = detail.heads.filter(head => head.id !== version.id).sort(newestVersionFirst);
    const parents = [version.id, ...others.map(head => head.id)].slice(0, MAX_REVISION_PARENTS);
    setSelectedEntry({ ...selectedEntry, revisionId: version.id });
    setEntryEdit({
      checkpointId: newDraftId(random), revisionId: version.id,
      ...values, original: fingerprint(values),
      parents, originalParents: parents
    });
    setDeleteConfirm(false); setError(''); setNotice('');
  };
  const checkpointEdit = (edit: EntryEdit, entryId: string, parked = false) => checkpoint({
    kind: 'edit', id: edit.checkpointId, revisionId: edit.revisionId, entryId, parents: edit.parents, originalParents: edit.originalParents,
    date: edit.date, text: edit.text, tagsText: edit.tagsText, favorite: edit.favorite, mood: edit.mood, photo: edit.photo
  }, parked);
  const changeEntryEdit = (patch: Partial<EditorValues & { parents: string[] }>) => {
    if (!entryEdit || !selectedEntry) return;
    const next = { ...entryEdit, ...patch };
    setEntryEdit(next);
    setEditValidation(current => current && patch[current.field] === undefined ? current : null);
    setError(''); setSaveLimit(null); setCapacityExportError('');
    if (fingerprint(next) === next.original && sameParentSelection(next)) {
      forgetCheckpoint(next.checkpointId);
      return;
    }
    checkpointEdit(next, selectedEntry.entryId);
  };
  const toggleMergeParent = (id: string) => {
    if (!entryEdit || id === entryEdit.revisionId) return;
    if (entryEdit.parents.includes(id)) changeEntryEdit({ parents: entryEdit.parents.filter(parent => parent !== id) });
    else if (entryEdit.parents.length < MAX_REVISION_PARENTS) changeEntryEdit({ parents: [...entryEdit.parents, id] });
  };
  const appendMergeBody = (text: string) => {
    if (!entryEdit) return false;
    const separator = entryEdit.text ? '\n\n' : '';
    if (entryEdit.text.length + separator.length + text.length > MAX_DIARY_TEXT) return false;
    changeEntryEdit({ text: entryEdit.text + separator + text });
    return true;
  };
  const keepEntryDraft = () => {
    if (!entryEdit || !entryEditDirty || !selectedEntry) return;
    const stored = checkpointEdit(entryEdit, selectedEntry.entryId, true);
    if (!stored) { setError('草稿保存失败，修改仍在编辑框中，请重试'); return; }
    setRecoveredDrafts(current => [stored, ...current.filter(draft => draft.id !== stored.id)]);
    setEntryEdit(null); setSaveLimit(null); setCapacityExportError(''); setError('');
    setNotice('已留作草稿，可在这条日记或「随手记」继续编辑');
  };
  const saveEntryEdit = () => {
    if (!entryEdit || !selectedEntry || !session || (!entryContentDirty && !resolvingEntryEdit)) return;
    return run(async () => {
      const invalid = invalidEditorField(entryEdit);
      if (invalid) {
        setEditValidation({ id: entryEdit.checkpointId, field: invalid });
        return;
      }
      setEditValidation(null);
      let revision: Revision;
      try { revision = await session.saveDraft(entryContent(entryEdit), selectedEntry.entryId, entryEdit.parents); }
      catch (error) {
        if (!(error instanceof VaultCapacityError)) throw error;
        setSaveLimit({ area: 'edit', limit: error.limit });
        return;
      }
      setSaveLimit(null);
      forgetCheckpoint(entryEdit.checkpointId);
      refresh(session);
      setSelectedEntry({ ...selectedEntry, revisionId: revision.id });
      setEntryEdit(null);
      const stillConflicted = session.entries.some(entry => entry.id === revision.entryId && entry.heads.length > 1);
      setNotice(stillConflicted ? '修改已保存，还有其他版本待处理' : resolvingEntryEdit ? '已保存合并版本' : '修改已保存');
    });
  };
  const toggleFavorite = () => {
    if (!detail || !selectedDetailHead || !selectedEntry || !session || detail.heads.length !== 1 || selectedDetailHead.content.deleted) return;
    return run(async () => {
      const favorite = !selectedDetailHead.content.favorite;
      const revision = await session.save({ ...selectedDetailHead.content, favorite, updatedAt: new Date().toISOString() },
        detail.id, [selectedDetailHead.id]);
      refresh(session);
      setSelectedEntry({ ...selectedEntry, revisionId: revision.id });
      setNotice(favorite ? '已收藏' : '已取消收藏');
    });
  };
  const exportEntryVersion: React.ComponentProps<typeof VersionExport>['onExport'] = async (version, reportError) => {
    if (!session || sessionRef.current !== session || version.content.deleted) return false;
    let exported = false;
    await run(async () => {
      await refreshForMarkdownExport(session);
      await download(markdownRevision(version.content), `diary-entry-${version.content.date}.md`, 'text/markdown');
      setNotice('已打开单篇日记的保存流程');
      exported = true;
    }, reportError);
    return exported;
  };
  const restoreEntryVersion = async (requested: Revision, reportError: (message: string) => void) => {
    if (!detail || !selectedEntry || !session || requested.entryId !== detail.id || requested.content.deleted) return false;
    let restored = false;
    await run(async () => {
      const revision = await session.commitRevision(requested, true);
      refresh(session);
      setSelectedEntry({ ...selectedEntry, revisionId: revision.id });
      const conflicted = session.entries.some(entry => entry.id === revision.entryId && entry.heads.length > 1);
      setNotice(conflicted ? '已恢复为新版本，还有其他版本待处理' : '已恢复为新版本');
      restored = true;
    }, reportError);
    return restored;
  };
  const requestDetailDeletion = (version: Revision) => {
    if (!detail || !detail.heads.some(head => head.id === version.id)) return;
    const parents = [version.id, ...detail.heads.filter(head => head.id !== version.id).map(head => head.id)].slice(0, MAX_REVISION_PARENTS);
    const revision = createRevision(random, { date: version.content.date, text: '', deleted: true,
      updatedAt: new Date().toISOString() }, detail.id, parents);
    setDeleteConfirm({ kind: 'detail', revision, resolving: version.content.deleted });
  };
  const deleteEntryFromDetail = () => {
    if (!detail || !selectedEntry || !session || !detailDeletion || detailDeletion.revision.entryId !== detail.id) return;
    return run(async () => {
      const revision = await session.commitRevision(detailDeletion.revision);
      refresh(session);
      setDeleteConfirm(false);
      if (session.entries.some(entry => entry.id === detail.id && entry.heads.some(head => !head.content.deleted))) {
        setSelectedEntry({ ...selectedEntry, revisionId: revision.id });
        setNotice('删除版本已保存，还有其他版本待处理');
      } else {
        setSelectedEntry(null);
        setNotice('日记已移到回收站');
      }
    });
  };
  const deleteEntryFromWriting = () => {
    if (!writingDeletion || !session) return;
    return run(async () => {
      await flush();
      const current = draftRef.current;
      if (!current.id || current.id !== draft.id || !draft.parents.every(parent => current.parents.includes(parent))) {
        setDeleteConfirm(false);
        setNotice('这条日记已更新，请核对后再删除');
        return;
      }
      const revision = writingDeletion.revision ?? createRevision(random, {
        date: current.date, text: '', deleted: true, updatedAt: new Date().toISOString()
      }, current.id, current.parents);
      setDeleteConfirm({ kind: 'write', revision });
      await session.commitRevision(revision);
      refresh(); resetDraft(); setDeleteConfirm(false);
      const remains = session.entries.some(entry => entry.id === revision.entryId && entry.heads.some(head => !head.content.deleted));
      setNotice(remains ? '删除版本已保存，还有其他版本待处理' : '日记已移到回收站');
    });
  };
  useEffect(() => {
    if (Platform.OS !== 'web' || !session) return;
    const handleShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.shiftKey || !(event.ctrlKey || event.metaKey) ||
        document.querySelector('[aria-modal="true"]')) return;
      if (event.altKey && event.code === 'KeyN') {
        event.preventDefault();
        if (!event.repeat && !busy) void newEntry();
      } else if (!event.altKey && event.key.toLowerCase() === 's' && (entryEdit || tab === 'write')) {
        event.preventDefault();
        if (event.repeat || busy) return;
        if (entryEdit) void saveEntryEdit();
        else if (draftRef.current.id || draftRef.current.text.trim() || draftRef.current.photo) void saveWriting();
      }
    };
    // TextInput on the web stops key events before they bubble to the window.
    window.addEventListener('keydown', handleShortcut, true);
    return () => window.removeEventListener('keydown', handleShortcut, true);
  });
  const conflictCount = list.filter(entry => entry.heads.length > 1 && entry.heads.some(head => !head.content.deleted)).length;
  const openConflictQueue = () => {
    clearHistoryFilters();
    setShowTrash(false); setConflictsOnly(true);
    void changeTab('history');
  };
  const reviewWritingVersions = () => run(async () => {
    await flush().catch(() => {});
    const entry = sessionRef.current?.entries.find(item => item.id === draftRef.current.id);
    const version = entry?.heads.find(head => !head.content.deleted);
    if (!entry || !version) return;
    clearHistoryFilters(); setShowTrash(false); selectEntry(entry, version.id); setTab('history');
  });
  const editorCapacityNotice = (area: 'write' | 'edit', values: EditorValues) => {
    if (saveLimit?.area === area) return <CapacitySaveNotice limit={saveLimit.limit} busy={busy}
      exportError={capacityExportError} onBackup={() => exportBackup(area)} fallback={backupFallbackActions(area)}
      onDraft={() => run(async () => {
        setCapacityExportError('');
        await downloadDraftText(values);
      }, setCapacityExportError)} />;
    if (!capacity || capacityFraction(capacity) < 0.85) return null;
    return <Text style={s.warning}>{capacityFraction(capacity) >= 1 ? '日记库已满。' : '日记库接近上限。'}
      可在「我的 → 日记备份」查看容量。</Text>;
  };
  const pairJson = activePairing && address ? JSON.stringify({ url: address, token: activePairing.token,
    incremental: true, digestVersion: 2, photoSync: activePairing.photoSync, expires: activePairing.expires }) : '';
  const alert = <>{error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null}{notice ? <Text accessibilityLiveRegion="polite" style={s.notice}>{notice}</Text> : null}</>;
  if (!loaded) return <View style={s.loading}><ActivityIndicator color={colors.ink} /><Text style={s.muted}>打开本机日记本…</Text></View>;
  if (covered || needsUnlock) return <View style={s.loading}><Text style={s.brand}>留一句</Text><Text style={s.muted}>{needsUnlock ? '正在锁定日记本' : '正在保存并锁定'}</Text></View>;
  if (!session) return <SafeAreaView style={s.root}><ScrollView contentContainerStyle={s.gateWrap} keyboardShouldPersistTaps="handled"><View style={s.gate}>
    <Text style={s.eyebrow}>A LITTLE ROOM FOR YOUR DAY</Text><Text style={s.gateTitle}>留一句</Text>
    <Text style={s.subtitle}>一句也算日记。{ '\n' }今天，留一点给自己。</Text>
    <View style={s.line} />
    {alert}
    {!!backupError && <Text accessibilityRole="alert" style={s.error}>{backupError}</Text>}
    {scan ? <Scanner onScan={t => { setScan(false); setPairText(t); void sync(t); }} onCancel={() => setScan(false)} /> : forgot ? <>
      <Text accessibilityRole="header" style={s.sectionTitle}>忘记日记口令</Text>
      {recoveryGrant ? <>
        <Text style={s.body}>锁屏验证已通过。重设口令会保留日记和所有历史版本。</Text>
        <Field accessibilityLabel="新的日记口令" placeholder="新的日记口令" secureTextEntry autoCapitalize="none" autoCorrect={false} editable={!busy} value={password} onChangeText={setPassword} />
        <Field accessibilityLabel="确认新的日记口令" placeholder="再输入一次新口令" secureTextEntry autoCapitalize="none" autoCorrect={false} editable={!busy} value={confirm} onChangeText={setConfirm} onSubmitEditing={resetPassword} />
        <Button title="重设日记口令" disabled={busy || !password || !confirm} onPress={resetPassword} />
      </> : vault?.gate?.recoveryId && screenLock?.isAvailable() ? <>
        <Text style={s.body}>使用这台手机的锁屏 PIN、图案或密码验证，验证后可以设置新的日记口令。</Text>
        <Button title="验证手机锁屏" disabled={busy} onPress={authorizeReset} />
      </> : <Text style={s.body}>这台设备未开启锁屏找回，或锁屏验证不可用。可以在空白设备导入日记备份，也可以从仍能打开日记的设备导出备份。</Text>}
      <Button title="返回解锁" secondary disabled={busy} onPress={() => {
        setForgot(false); setRecoveryGrant(null); resetLockForm(); setError('');
      }} />
    </> : importPreview?.locked ? <ImportPreviewCard preview={importPreview} busy={busy} error={backupError} onConfirm={confirmImport}
      onCancel={() => { setImportPreview(null); setBackupError(''); }} /> : <>
      {!pendingImport && openingStep === 'receive' ? <>
        <Text accessibilityRole="header" style={s.sectionTitle}>从电脑接收</Text>
        <Text style={s.body}>在电脑的「我的 → 局域网同步」打开配对，两台设备连接同一 Wi-Fi。</Text>
        {!!syncError && <Text accessibilityRole="alert" style={s.error}>{syncError.message}</Text>}
        <Button title={syncError?.needsPairing ? '扫描新配对码' : '扫描配对二维码'} disabled={busy} onPress={() => setScan(true)} />
        <Field placeholder="粘贴电脑配对信息" accessibilityLabel="配对信息" value={pairText} onChangeText={text => {
          setPairText(text); setSyncError(null);
        }} multiline editable={!busy} />
        {!!pairText.trim() && <Button title={syncError ? '重试接收' : '接收日记本'} onPress={() => sync()} disabled={busy} />}
        {!!syncPhase && <Text accessibilityLiveRegion="polite" style={s.body}>{syncPhase}</Text>}
        <Button title="返回" secondary disabled={busy} onPress={cancelOpening} />
      </> : !vault && !pendingImport && openingStep === 'choose' ? <>
        <Text accessibilityRole="header" style={s.sectionTitle}>开始使用</Text>
        <Button title="新建日记本" disabled={busy} onPress={() => { setBackupError(''); setOpeningStep('create'); }} />
        <Button title="导入日记备份" secondary disabled={busy} onPress={importFile} />
        {Platform.OS !== 'web' && <Button title="从电脑接收日记本" secondary disabled={busy}
          onPress={() => { setBackupError(''); setOpeningStep('receive'); }} />}
      </> : <>
        <Text accessibilityRole="header" style={s.sectionTitle}>{vault?.gate ? '解锁你的日记本'
          : pendingImport ? '打开已有日记本' : '新建日记本'}</Text>
        {pendingImport && <View style={s.warning}>
          <Text style={s.body}>{pendingImport.source === 'backup' ? '备份已选定' : '电脑日记已选定'}。
            {vault ? '打开日记本后可预览合并结果。' : '可以设置本机口令，也可以直接打开。'}</Text>
        </View>}
        {!vault?.gate && <Text style={s.muted}>应用锁可稍后在「我的」设置。日记和备份以明文保存。</Text>}
        {!vault?.gate && <Button title="不设口令，直接进入" disabled={busy} onPress={() => authenticate(true)} />}
        <Field accessibilityLabel="日记本口令" secureTextEntry autoCapitalize="none" autoCorrect={false} editable={!busy} placeholder={vault?.gate ? '输入口令' : '设置应用锁口令（可选）'} value={password} onChangeText={setPassword} onSubmitEditing={vault?.gate ? () => authenticate() : undefined} />
        {!vault?.gate && <Field accessibilityLabel="再次输入口令" secureTextEntry autoCapitalize="none" autoCorrect={false} editable={!busy} placeholder="再输入一次" value={confirm} onChangeText={setConfirm} onSubmitEditing={() => authenticate()} />}
        <Button title={busy ? '正在处理…' : vault?.gate ? '解锁日记本' : '设置口令并进入'} secondary={!vault?.gate} disabled={busy || !password} onPress={() => authenticate()} />
        {vault?.gate && <Button title="忘记口令？" secondary disabled={busy} onPress={() => {
          resetLockForm(); setForgot(true); setError(''); setNotice('');
        }} />}
        {(pendingImport || !vault?.gate) && <Button title={pendingImport ? '取消导入或接收' : '返回'} secondary disabled={busy} onPress={cancelOpening} />}
        {!!vault?.gate && !pendingImport && <>
          <Button title="导入与接收选项" secondary expanded={showUnlockOptions} disabled={busy}
            onPress={() => setShowUnlockOptions(!showUnlockOptions)} />
          {showUnlockOptions && <>
            <Button title="导入日记备份" secondary disabled={busy} onPress={importFile} />
            {Platform.OS !== 'web' && <Button title="从电脑接收日记本" secondary disabled={busy} onPress={() => setOpeningStep('receive')} />}
          </>}
        </>}
      </>}
    </>}
    <Text style={s.footer}>本地 SQLite · 本机应用锁 · 无云端账号</Text>
  </View></ScrollView></SafeAreaView>;


  const timelineHeader = <View style={s.timelineHeader}>
    {showingHistoryList && alert}
    {showingHistoryList && checkpointFailed &&
      <Text accessibilityRole="alert" style={s.error}>本机草稿存储暂不可用，请在退出前保存日记。</Text>}
    {showTrash ? <>
      <View style={s.row}>
        <Text accessibilityRole="header" style={s.pageTitle}>回收站</Text>
        <Button title="返回日记本" secondary disabled={busy} onPress={() => changeTrashMode(false)} />
      </View>
      <View style={s.row}>
        <Field ref={historySearch} accessibilityLabel="搜索回收站" placeholder="关键词或“完整短语”"
          value={trashQuery} style={s.timelineSearch} onChangeText={text => { setTrashQuery(text); resetHistoryScroll(); }} />
        {!!trashQuery && <Button title="清除回收站搜索" secondary disabled={busy} onPress={() => {
          setTrashQuery(''); resetHistoryScroll(); historySearch.current?.focus();
        }} />}
      </View>
      <Text accessibilityLiveRegion="polite" style={s.body}>
        {timelineRows.length} 条{trashSearch ? '符合条件' : '已删除 · 最近删除优先'}
      </Text>
    </> : <>
      <View style={s.row}>
        <View ref={historyHeading} {...(Platform.OS === 'web' ? { tabIndex: -1 } : {})}>
          <Text accessibilityRole="header" style={s.pageTitle}>日记本</Text>
        </View>
        <Button title="新建日记" shortcut="Control+Alt+N Meta+Alt+N" disabled={busy} onPress={newEntry} />
      </View>
      <View style={s.row}>
        <Field ref={historySearch} accessibilityLabel="搜索日记" placeholder="关键词或“完整短语”" value={query}
          style={s.timelineSearch} onChangeText={text => {
            setQuery(text);
            if (!text.trim()) setIncludeHistory(false);
            resetHistoryScroll();
          }} />
        {!!query && <Button title="清除搜索" secondary disabled={busy} onPress={() => {
          setQuery(''); setIncludeHistory(false); resetHistoryScroll(); historySearch.current?.focus();
        }} />}
      </View>
      <View style={s.actions}>
        {search && <Button title="包含历史版本" secondary={!includeHistory} selected={includeHistory} disabled={busy} onPress={() => {
          Keyboard.dismiss(); setIncludeHistory(!includeHistory); resetHistoryScroll();
        }} />}
        <Button title={showCalendar ? '收起筛选日历' : '按日期筛选'} secondary expanded={showCalendar} disabled={busy} onPress={() => {
          Keyboard.dismiss(); setShowCalendar(!showCalendar); setHistoryPicker(null);
        }} />
        <Button title={historyPicker === 'tag' ? '收起标签' : '按标签筛选'} secondary expanded={historyPicker === 'tag'}
          disabled={busy} onPress={() => {
            setHistoryPicker(historyPicker === 'tag' ? null : 'tag'); setTagSearch(''); setTagLimit(24);
          }} />
        <Button title={historyPicker === 'mood' ? '收起心情' : historyMood ? `心情：${MOOD_LABELS[historyMood]}` : '按心情筛选'}
          secondary={!historyMood} expanded={historyPicker === 'mood'} disabled={busy} onPress={() => {
            setHistoryPicker(historyPicker === 'mood' ? null : 'mood');
        }} />
        <Button title="只看收藏" secondary={!favoritesOnly} selected={favoritesOnly} disabled={busy} onPress={() => {
          setFavoritesOnly(!favoritesOnly); resetHistoryScroll();
        }} />
        <Button title="只看有照片" secondary={!photosOnly} selected={!!photosOnly} disabled={busy} onPress={() => {
          setPhotosOnly(photosOnly ? undefined : true); resetHistoryScroll();
        }} />
        <Button title="常用筛选" secondary expanded={historyPicker === 'saved'} disabled={busy}
          onPress={() => { Keyboard.dismiss(); setHistoryPicker(historyPicker === 'saved' ? null : 'saved'); }} />
        {(conflictCount > 0 || conflictsOnly) && <Button title={conflictCount ? `只看冲突（${conflictCount}）` : '只看冲突'}
          secondary={!conflictsOnly} selected={conflictsOnly} disabled={busy} onPress={() => {
            setConflictsOnly(!conflictsOnly); resetHistoryScroll();
          }} />}
        <Button title={trashedEntries.length ? `回收站（${trashedEntries.length}）` : '回收站'} secondary disabled={busy}
          onPress={() => changeTrashMode(true)} />
        {!!historyDates && <Button title="清除日期筛选" secondary disabled={busy} onPress={() => {
          setHistoryDates(undefined); resetHistoryScroll();
        }} />}
      </View>
      {historyPicker === 'saved' && session && <SavedFilterPanel key={session.bundle.header.vaultId} vaultId={session.bundle.header.vaultId}
        busy={busy} current={hasFilters || historyOrder === 'modified' ? { query: query.trim(), dates: historyDates, tag: historyTag, mood: historyMood,
          favorites: favoritesOnly, photos: photosOnly, conflicts: conflictsOnly, order: historyOrder, includeHistory: searchHistory ? true : undefined } : null} onApply={filters => {
          clearHistoryFilters();
          setQuery(filters.query); setHistoryDates(filters.dates); setHistoryTag(filters.tag); setHistoryMood(filters.mood);
          setIncludeHistory(!!filters.includeHistory);
          setFavoritesOnly(filters.favorites); setConflictsOnly(filters.conflicts);
          setPhotosOnly(filters.photos);
          if (filters.order) setHistoryOrder(filters.order);
        }} />}
      {historyTag !== undefined && <View style={s.row}>
        <Text style={s.body}>{historyTag === null ? '未加标签' : `标签 ${historyTag}`}</Text>
        <View style={s.actions}>
          {historyTag !== null && <Button title="重命名标签…" secondary disabled={busy || entryEditDirty} onPress={() => {
            setTagRenameError(''); setTagRename({ source: historyTag, destination: '' });
          }} />}
          <Button title="清除标签筛选" secondary disabled={busy} onPress={() => {
            setHistoryTag(undefined); setTagRename(null); setTagRenameError(''); resetHistoryScroll();
          }} />
        </View>
      </View>}
      {tagRename && <View style={s.card}>
        <Text accessibilityRole="header" style={s.sectionTitle}>重命名「{tagRename.source}」</Text>
        <Field accessibilityLabel="新标签名称" placeholder="新标签名称" value={tagRename.destination}
          editable={!busy} maxLength={MAX_TAG_LENGTH} autoCorrect={false} onChangeText={destination => {
            setTagRename({ source: tagRename.source, destination }); setTagRenameError('');
          }} />
        {tagRename.preview && <Text accessibilityLiveRegion="polite" style={s.body}>
          将更新整个日记本中使用此标签的 {tagRename.preview.targets.length} 条日记。
          {tagRename.preview.conflicts > 0 && `有 ${tagRename.preview.conflicts} 条日记存在冲突，将跳过。`}
          {tagRename.preview.targets.length > 0 && (tagRename.preview.conflicts &&
            tagKey(tagRename.source) !== tagKey(tagRename.preview.target)
            ? ' 相关常用筛选会保留原标签。' : ' 本机常用筛选中的对应标签也会更新。')}
        </Text>}
        {!!tagRenameError && <Text accessibilityRole="alert" style={s.error}>{tagRenameError}</Text>}
        <View style={s.actions}>
          {tagRename.preview ? <Button title="确认重命名标签" disabled={busy || entryEditDirty || !tagRename.preview.targets.length}
            onPress={confirmTagRename} /> : <Button title="预览标签变更" disabled={busy || !tagRename.destination.trim()}
            onPress={previewTagRename} />}
          <Button title="取消重命名" secondary disabled={busy} onPress={() => { setTagRename(null); setTagRenameError(''); }} />
        </View>
      </View>}
      {historyPicker === 'mood' && <View style={s.card}>
        <MoodOptions value={historyMood} disabled={busy} clearLabel="清除心情筛选" onChange={mood => {
          setHistoryMood(mood); setHistoryPicker(null); resetHistoryScroll();
        }} />
      </View>}
      {historyPicker === 'tag' && <View style={s.card}>
        <View style={s.actions}><Button title="未加标签" secondary={historyTag !== null} selected={historyTag === null}
          disabled={busy} onPress={() => {
            setHistoryTag(historyTag === null ? undefined : null); setTagRename(null); setTagRenameError('');
            setHistoryPicker(null); resetHistoryScroll();
          }} /></View>
        {availableTags.length > 0 ? <>
          <Field accessibilityLabel="查找标签" placeholder="查找标签" value={tagSearch} onChangeText={text => {
            setTagSearch(text); setTagLimit(24);
          }} />
          {tagUsage.length > 1 && <View style={s.actions}>
            {(['name', 'usage'] as const).map(order => <Button key={order} title={order === 'name' ? '按名称' : '按使用次数'}
              secondary={tagOrder !== order} selected={tagOrder === order} disabled={busy}
              onPress={() => { setTagOrder(order); setTagLimit(24); }} />)}
          </View>}
          <Text style={s.muted}>条数按整个日记本统计。</Text>
          {matchingTags.length > 0 ? <View style={s.actions}>
            {matchingTags.slice(0, tagLimit).map(({ key, label, count }) => {
              const selected = !!historyTag && tagKey(historyTag) === key;
              return <Button key={key} title={`${label} · ${count} 条`} selected={selected} secondary={!selected} disabled={busy}
                onPress={() => {
                    setHistoryTag(selected ? undefined : label); setTagRename(null); setTagRenameError('');
                    setHistoryPicker(null); resetHistoryScroll();
                }} />;
            })}
          </View> : <Text style={s.body}>没有匹配的标签</Text>}
          {matchingTags.length > tagLimit && <Button title="显示更多标签" secondary disabled={busy}
            onPress={() => setTagLimit(tagLimit + 24)} />}
        </> : <Text style={s.body}>还没有标签。写日记或编辑时可以添加。</Text>}
      </View>}
      <Text accessibilityLiveRegion="polite" style={s.body}>
        {historyDate ? `${historyDate} · ` : historyMonth ? `${monthLabel(historyMonth)} · `
          : historyDates ? `${historyDates.start} 至 ${historyDates.end} · ` : ''}
        {historyEntries.length} 条{hasFilters ? '符合条件' : '日记'}
      </Text>
      {historyEntries.length > 1 && <View style={s.actions}>
        <Button title="按日记日期" secondary={historyOrder !== 'date'} selected={historyOrder === 'date'}
          disabled={busy} onPress={() => { if (historyOrder !== 'date') { setHistoryOrder('date'); resetHistoryScroll(); } }} />
        <Button title="按最近修改" secondary={historyOrder !== 'modified'} selected={historyOrder === 'modified'}
          disabled={busy} onPress={() => { if (historyOrder !== 'modified') { setHistoryOrder('modified'); resetHistoryScroll(); } }} />
      </View>}
      {!filteredExport && hasFilters && historyEntries.some(({ matching }) => matching.some(revision => !revision.content.deleted)) &&
        <View style={s.actions}>
          <Button title="导出筛选结果…" secondary disabled={busy} onPress={previewFilteredExport} />
        </View>}
      {filteredExport && <View style={s.warning}>
        <Text accessibilityRole="header" style={s.sectionTitle}>导出筛选结果</Text>
        <Text style={s.body}>{filteredExport.diaries} 条日记 · {filteredExport.revisions} 个符合条件的版本</Text>
        <Text style={s.body}>将导出点击时的筛选结果，文件包含明文日记。</Text>
        <View style={s.actions}>
          <Button title="确认导出 Markdown" disabled={busy} onPress={exportFiltered} />
          <Button title="取消导出" secondary disabled={busy} onPress={() => setFilteredExport(null)} />
        </View>
        {!!filteredExportError && <Text accessibilityRole="alert" style={s.error}>{filteredExportError}</Text>}
      </View>}
    </>}
  </View>;
  const timelineEmpty = showTrash
    ? <Text style={s.body}>{trashSearch && trashedEntries.length ? '没有匹配的已删除日记。试试减少关键词。' : '回收站为空'}</Text>
    : <View style={s.empty}>
      <Text style={s.sectionTitle}>{hasFilters ? '没有符合条件的日记' : '还没有日记'}</Text>
      {filterSuggestions.length > 0 ? <View style={s.actions}>
        {filterSuggestions.map(({ key, count }) => <Button key={key} title={`${relaxFilterLabels[key]} · ${count} 条`}
          secondary disabled={busy} onPress={() => relaxHistoryFilter(key)} />)}
      </View> : canKeepOnlySearch ? <Button title={`仅按关键词搜索 · ${searchedHistory.length} 条`}
        secondary disabled={busy} onPress={() => clearHistoryFilters(true)} />
        : !!search && <Text style={s.body}>{includeHistory ? '试试减少关键词，或调整其他筛选条件。' : '可以搜索历史版本，或试试减少关键词。'}</Text>}
      {hasFilters && <Button title="清除筛选" secondary disabled={busy} onPress={() => clearHistoryFilters()} />}
    </View>;
  const navigation = <View accessibilityRole="tablist" style={wide ? s.nav : s.mobileNav}>
    {tabs.map(([key, label]) => <Pressable key={key} accessibilityRole="tab"
      accessibilityState={{ selected: tab === key, disabled: busy }} disabled={busy} onPress={() => changeTab(key)}
      style={({ pressed }) => [s.navItem, !wide && s.mobileNavItem, tab === key && s.navActive, pressed && s.entryPressed]}>
      <Text style={[s.navText, tab === key && s.navTextActive]}>{label}</Text>
    </Pressable>)}
  </View>;
  return <PhotoAccess.Provider value={{ load: readPhoto, save: savePhoto }}><SafeAreaView style={s.root}><KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
    {importPreview && !importPreview.locked && <ImportPreviewCard preview={importPreview} busy={busy} error={backupError}
      onConfirm={confirmImport} onCancel={() => { setImportPreview(null); setBackupError(''); }} />}
    {markdownImport?.header.vaultId === session.bundle.header.vaultId && !importPreview &&
      <ImportDialog title="Markdown 导入预览" busy={busy} onCancel={cancelMarkdownImport} actions={
        <View style={s.actions}>
          <Button title="确认添加为新日记" disabled={busy || !markdownSelected.length || !!markdownLimit} onPress={confirmMarkdownImport} />
          <Button title="取消 Markdown 导入" secondary disabled={busy} onPress={cancelMarkdownImport} />
        </View>
      }>
        <Text accessibilityLiveRegion="polite" style={s.body}>
          已选 {markdownSelected.length} 段 · 可新增 {markdownCandidates.length} 段 · 已存在 {markdownExisting} 段
        </Text>
        {!!markdownLimit && capacity && <View style={s.warning}>
          <Text accessibilityRole="alert" style={s.body}>{new VaultCapacityError(markdownLimit).message}。请减少勾选。</Text>
          <Text style={s.body}>{markdownLimit === 'revisions'
            ? `当前还可新增 ${Math.max(0, MAX_REVISIONS - capacity.revisions)} 个版本。`
            : `当前剩余 ${formatBytes(Math.max(0, MAX_BYTES - capacity.bytes))}。`}</Text>
          <Button title="按文件顺序选择可导入段落" secondary disabled={busy} onPress={() => {
            const fitted = new Set(fitMarkdownImport(markdownSelected, capacity).map(({ revision }) => revision.id));
            setExcludedMarkdownIds(new Set(markdownImport.revisions.filter(revision => !fitted.has(revision.id)).map(revision => revision.id)));
            setMarkdownError('');
          }} />
        </View>}
        {markdownExisting > 0 && <Text style={s.body}>日期、正文、标签、收藏和心情均相同的内容会跳过，匹配范围包括历史版本和回收站。</Text>}
        {markdownExisting > 0 && <View style={s.actions}>
          <Button title={showExistingMarkdown ? '隐藏已存在段落' : '显示已存在段落'} secondary
            expanded={showExistingMarkdown} disabled={busy} onPress={() => {
              setShowExistingMarkdown(!showExistingMarkdown);
              setMarkdownPreviewLimit(10);
              setExpandedMarkdownId(undefined);
            }} />
        </View>}
        {markdownCandidates.length > 0 && <View style={s.actions}>
          <Button title="全选可新增段落" secondary disabled={busy || markdownSelected.length === markdownCandidates.length}
            onPress={() => { setExcludedMarkdownIds(new Set()); setMarkdownError(''); }} />
          <Button title="取消全选" secondary disabled={busy || !markdownSelected.length}
            onPress={() => {
              setExcludedMarkdownIds(new Set(markdownImport.revisions.map(revision => revision.id)));
              setMarkdownError('');
            }} />
        </View>}
        {visibleMarkdown.slice(0, markdownPreviewLimit).map(({ revision, exists, number }) => {
          const { date, text } = revision.content;
          const checked = !excludedMarkdownIds.has(revision.id);
          const expanded = expandedMarkdownId === revision.id;
          const previewTitle = expanded ? '收起全文' : '查看全文';
          const toggleSelection = () => {
            setMarkdownError('');
            setExcludedMarkdownIds(current => {
              const next = new Set(current);
              if (!next.delete(revision.id)) next.add(revision.id);
              return next;
            });
          };
          return <View key={revision.id} style={s.versionRow}>
            <Text style={s.entryDate}>{date}{exists ? ' · 已存在' : ''}</Text>
            <View style={s.actions}>
              {!exists && <Pressable accessibilityRole="checkbox"
                accessibilityLabel={`导入此段，段落 ${number}，${date}，${text.trim().slice(0, 48)}`}
                accessibilityState={{ checked, disabled: busy }} aria-checked={checked} disabled={busy}
                {...(Platform.OS === 'web' ? { onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
                  if (event.key !== ' ') return;
                  event.preventDefault();
                  if (!event.repeat && !busy) toggleSelection();
                } } : {})}
                onPress={toggleSelection}
                style={({ pressed }) => [s.button, s.secondary, busy ? s.disabled : pressed && s.buttonPressed]}>
                <Text style={[s.buttonText, s.secondaryButtonText]}>{checked ? '☑' : '☐'} 导入此段</Text>
              </Pressable>}
              <Button title={previewTitle} accessibilityLabel={`${previewTitle}，段落 ${number}，${date}`}
                secondary expanded={expanded} disabled={busy}
                onPress={() => setExpandedMarkdownId(expanded ? undefined : revision.id)} />
            </View>
            <Text style={s.entryText} numberOfLines={expanded ? undefined : 3} selectable={expanded}>{text}</Text>
            <EntryMetadata content={revision.content} />
          </View>;
        })}
        {visibleMarkdown.length > markdownPreviewLimit && <Button title="显示更多段落"
          secondary disabled={busy} onPress={() => setMarkdownPreviewLimit(limit => limit + 10)} />}
        {!!markdownError && <Text accessibilityRole="alert" style={s.error}>{markdownError}</Text>}
      </ImportDialog>}
    {!!sharedText && !busy && !importPreview && !markdownImport && <Modal visible transparent animationType="none" onRequestClose={dismissSharedText}>
      <SafeAreaView style={s.shareOverlay}>
        <View style={[s.card, s.sharePanel]} accessibilityViewIsModal>
          <Text accessibilityRole="header" style={s.sectionTitle}>收到分享内容</Text>
          {sharedTextTooLong && <Text accessibilityRole="alert" style={s.error}>
            分享内容超过 50,000 字符。这里只显示开头，请选取较短的内容重新分享。
          </Text>}
          <ScrollView ref={sharedTextScroll} style={s.sharePreview} persistentScrollbar>
            <Text selectable style={s.readText}>{sharedTextTooLong ? `${sharedText.slice(0, 1000)}…` : sharedText}</Text>
          </ScrollView>
          {!!shareError && <Text accessibilityRole="alert" style={s.error}>{shareError}</Text>}
          <View style={s.actions}>
            <Button title="存为新草稿" disabled={sharedTextTooLong} onPress={saveSharedText} />
            <Button title="忽略" secondary onPress={dismissSharedText} />
          </View>
        </View>
      </SafeAreaView>
    </Modal>}
    <View style={[s.app, !wide && { flexDirection: 'column' }]}>
      <View style={[s.sidebar, !wide && s.mobileHeader]}>
        <View><Text style={[s.brand, !wide && s.mobileBrand]}>留一句<Text style={s.brandDot}> ·</Text></Text>
          {wide && <Text style={s.brandCaption}>你的日记收件箱</Text>}</View>
        {wide && navigation}
        {wide && <View style={s.sideFoot}><Text style={s.muted}>不必写满一天。{ '\n' }记得的一瞬间就很好。</Text><Text style={s.localBadge}>● 只存于自己的设备</Text></View>}
        {vault?.gate && <Pressable accessibilityRole="button" disabled={busy} onPress={() => run(lock)} style={s.lockButton}><Text style={s.lockText}>锁定日记本</Text></Pressable>}
      </View>
      <View style={[s.workspace, splitHistory && s.splitWorkspace]}>
      {(timelineVisible || historyVisited) && <View style={[splitHistory ? s.splitTimeline : s.timelinePane,
        !timelineVisible && s.timelineHidden]}
        pointerEvents={timelineVisible ? 'auto' : 'none'}
        importantForAccessibility={timelineVisible ? 'auto' : 'no-hide-descendants'}
        aria-hidden={!timelineVisible} {...(Platform.OS === 'web' ? { inert: !timelineVisible } : {})}>
        <FlatList ref={historyScroll} data={timelineRows} testID="diary-timeline"
          onScroll={event => {
            if (!restoreTimelineOffset.current && timelineVisible) {
              timelineOffsets.current[timelineMode] = Math.max(0, event.nativeEvent.contentOffset.y);
            }
          }} scrollEventThrottle={16} onContentSizeChange={restoreTimelineScroll}
          keyExtractor={row => row.entry.id} initialNumToRender={12} maxToRenderPerBatch={12} windowSize={7}
          removeClippedSubviews={false} scrollEnabled={timelineVisible}
          ListHeaderComponent={timelineHeader} ListEmptyComponent={timelineEmpty}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={[s.main, s.timelineContent, !wide && { padding: 22 }, splitHistory && s.splitTimelineContent]}
          renderItem={({ item }) => <View style={s.timelineRow}>
            {!!item.month && <Text accessibilityRole="header" style={s.monthHeading}>{monthLabel(item.month)}</Text>}
            <EntryCard entry={item.entry} heads={item.heads} disabled={busy} onOpen={openEntry} trashPreview={item.trashPreview}
              matchingVersionCount={item.matchingVersionCount}
              showModified={!showTrash && historyOrder === 'modified'}
              search={(showTrash ? trashSearch : search)?.highlight}
              activeRevision={splitHistory && detail?.id === item.entry.id ? detailRevision?.id : undefined} />
          </View>} />
      </View>}
      {(!showingHistoryList || splitHistory) && <View style={s.readingPane}>
      {readingEntry && <View style={[s.detailToolbar, !wide && { paddingHorizontal: 22 }, splitHistory && s.splitToolbar]}>
        {entryEdit ? <>
          <Button title="取消编辑" secondary disabled={busy} onPress={() => {
            if (forgetCheckpoint(entryEdit.checkpointId)) { setEntryEdit(null); setError(''); }
          }} />
          {entryEditDirty && <Button title="留作草稿" secondary disabled={busy} onPress={keepEntryDraft} />}
          <Button title={busy ? '正在保存…' : resolvingEntryEdit ? '保存并合并' : '保存修改'}
            shortcut="Control+S Meta+S"
            disabled={busy || (!entryContentDirty && !resolvingEntryEdit)} onPress={saveEntryEdit} />
        </> : <>
          <Button title={selectedEntry?.fromSync && syncDetails ? '返回同步明细' : splitHistory ? '关闭详情' : tab === 'review' ? '返回回顾' : showTrash ? '返回回收站' : '返回日记本'}
            nativeID={readingFromSync ? 'return-to-sync-details' : undefined} secondary disabled={busy} onPress={closeEntry} />
          {reviewSource === 'random' && (memories?.randomPool.length ?? 0) > 1 &&
            <Button title="换一条" secondary disabled={busy || !!deleteConfirm} onPress={openRandomMemory} />}
          {selectedDetailHead && !selectedDetailHead.content.deleted && detail?.heads.length === 1 && <Button
            title={detailRevision.content.favorite ? '取消收藏' : '收藏日记'} secondary
            selected={!!detailRevision.content.favorite} disabled={busy || !!deleteConfirm} onPress={toggleFavorite} />}
          {!detailHasConflict && selectedDetailHead && !selectedDetailHead.content.deleted && <Button title="编辑"
            disabled={busy || !!deleteConfirm} onPress={() => editEntry(detailRevision)} />}
          {detailHasConflict && readingSearch && selectedDetailHead && <Button
            title={selectedEntry?.compareConflict ? '返回所选版本' : '对比冲突版本'} secondary disabled={busy || !!deleteConfirm}
            onPress={() => setSelectedEntry(current => current && { ...current, compareConflict: current.compareConflict ? undefined : true })} />}
          {readingIndex >= 0 && <View style={[s.row, s.readingNavigation]}>
            <Button title="上一篇" nativeID={readingFromSync ? 'read-previous-sync-diary' : undefined}
              secondary disabled={busy || !!deleteConfirm || readingIndex === 0}
              onPress={() => moveReadingEntry(-1)} />
            <Text accessibilityLiveRegion="polite" style={s.muted}>第 {readingIndex + 1} / {readingEntries.length} 篇</Text>
            <Button title="下一篇" nativeID={readingFromSync ? 'read-next-sync-diary' : undefined}
              secondary disabled={busy || !!deleteConfirm || readingIndex === readingEntries.length - 1}
              onPress={() => moveReadingEntry(1)} />
          </View>}
        </>}
        {!entryEdit && earlierDetailRevision && latestDetailRevision && !detailDeletion && <View style={[s.warning, s.readingNavigation]}>
          <Text accessibilityLiveRegion="polite" style={s.body}>{selectedEntry?.historicalMatchId === earlierDetailRevision.id
            ? '你正在查看命中的历史版本。' : '这条日记有更新。你正在查看先前打开的版本。'}</Text>
          <Button title={detailHasConflict ? '对比当前版本' : '查看最新版本'} secondary disabled={busy} onPress={() => {
            if (selectedEntry) setSelectedEntry({ ...selectedEntry, revisionId: latestDetailRevision.id,
              compareConflict: detailHasConflict ? true : undefined });
          }} />
        </View>}
      </View>}
      {showingHistoryList ? <View style={s.detailEmpty}>
        <Text style={s.sectionTitle}>{showTrash ? '选择一条已删除的日记' : '选择一条日记'}</Text>
      </View> : <ScrollView key={readingEntry ? `detail-${detail?.id}-${entryEdit ? 'edit' : 'read'}` : tab} style={{ flex: 1 }}
        ref={showingReview ? reviewScroll : tab === 'sync' ? settingsScroll : undefined}
        onScroll={tab === 'sync' ? event => {
          if (restoreSyncOffset.current === null) settingsOffset.current = event.nativeEvent.contentOffset.y;
        } : showingReview ? event => {
          if (reviewRestoreOffset.current === null) reviewOffset.current = event.nativeEvent.contentOffset.y;
        } : undefined}
        scrollEventThrottle={16}
        onContentSizeChange={tab === 'sync' ? () => {
          const y = restoreSyncOffset.current;
          if (y === null || Platform.OS === 'web' && syncReturnTarget) return;
          restoreSyncOffset.current = null;
          settingsScroll.current?.scrollTo({ y, animated: false });
        } : showingReview ? () => {
          if (reviewRestoreOffset.current === null) return;
          const y = reviewRestoreOffset.current;
          reviewRestoreOffset.current = null;
          reviewScroll.current?.scrollTo({ y, animated: false });
        } : undefined}
        contentContainerStyle={[s.main, !wide && { padding: 22 }, splitHistory && s.splitDetailContent]} keyboardShouldPersistTaps="handled">
        {alert}
        {checkpointFailed && <Text accessibilityRole="alert" style={s.error}>本机草稿存储暂不可用，请在退出前保存日记。</Text>}
        {tab === 'write' && <>
          <Text accessibilityRole="header" style={s.pageTitle}>随手记</Text>
          {showBackupReminder && <View style={s.warning}>
            <Text style={s.body}>{verifiedBackup ? '上次检查备份后，日记有新版本。' : '还没有确认过一份完整备份。'}</Text>
            <View style={s.actions}>
              <Button title="前往日记备份" secondary disabled={busy} onPress={() => changeTab('sync', true)} />
            </View>
          </View>}
          {!!recoveredDrafts.length && <View style={s.card}>
            <Text accessibilityRole="header" style={s.sectionTitle}>未保存的草稿</Text>
            {recoveredDrafts.map(pending => <View key={pending.id} style={s.versionRow}>
              <Text style={s.entryDate}>{validDate(pending.date) ? pending.date : '日期待修正'} · {pending.kind === 'edit' ? '编辑日记' : '随手记'}</Text>
              <Text style={s.entryText} numberOfLines={2}>{pending.text || '空白正文'}</Text>
              <View style={s.actions}>
                <Button title="继续草稿" disabled={busy} onPress={() => resumeDraft(pending)} />
                <Button title="导出草稿文本" secondary disabled={busy} onPress={() => exportStoredDraft(pending)} />
                {discardDraftPreview?.id === pending.id ? <>
                  <Button title="确认丢弃" secondary disabled={busy} onPress={() => discardDraft(discardDraftPreview)} />
                  <Button title="取消丢弃" secondary disabled={busy} onPress={() => setDiscardDraftPreview(null)} />
                </> : <Button title="丢弃草稿" secondary disabled={busy} onPress={() => setDiscardDraftPreview(pending)} />}
              </View>
            </View>)}
          </View>}
          <View style={s.paper}>
            <DateField value={draft.date} onChange={date => changed({ date })} disabled={busy}
              hint={draft.id ? '继续这一页' : '新的一页'} error={writingValidation === 'date' ? editorErrors.date : undefined} />
            <View style={s.line} />
            {writingHasNewVersions && <View style={s.warning}>
              <Text accessibilityLiveRegion="polite" style={s.body}>这条日记有其他版本。当前正文保留，可打开日记查看版本。</Text>
              <Button title="查看这条日记的版本" secondary disabled={busy} onPress={reviewWritingVersions} />
            </View>}
            {writingPrompt ? <View style={s.prompt}>
              <Text style={s.body}>{writingPrompt.question}</Text>
              <View style={s.actions}><Button title="收起写作提示" secondary disabled={busy} onPress={clearWritingPrompt} /></View>
            </View> : !draft.id && !draft.text && <>
              <View style={s.actions}>
                <Button title="写作提示" secondary expanded={writingPicker === 'prompt'} disabled={busy}
                  onPress={() => setWritingPicker(writingPicker === 'prompt' ? null : 'prompt')} />
                {writingTemplates.length > 0 && <Button title="使用模板" secondary expanded={writingPicker === 'template'} disabled={busy}
                  onPress={() => setWritingPicker(writingPicker === 'template' ? null : 'template')} />}
              </View>
              {writingPicker === 'prompt' && <View style={s.actions}>{prompts.map(prompt =>
                <Button key={prompt.title} title={prompt.title} secondary disabled={busy} onPress={() => {
                  setWritingPrompt(prompt); setWritingPicker(null);
                }} />)}</View>}
              {writingPicker === 'template' && <View style={s.actions}>{writingTemplates.map(template =>
                <Button key={template.id} title={`插入「${template.title}」`} secondary disabled={busy}
                  onPress={() => insertTemplate(template)} />)}</View>}
            </>}
            {draft.templateOnly && <View style={s.actions}>
              <Button title="移除模板" secondary disabled={busy} onPress={() => changed({ text: '' })} />
            </View>}
            <DiaryBody value={draft.text} onChangeText={text => changed({ text })} disabled={busy}
              placeholder="从一句话开始…" error={writingValidation === 'text' ? editorErrors.text : undefined} />
            <PhotoField photo={draft.photo} busy={busy} onChange={remove => changePhoto(photo => changed({ photo }), remove)} />
            <TagsField value={draft.tagsText} disabled={busy} availableTags={availableTags}
              onChangeText={tagsText => changed({ tagsText })} />
            <MoodField value={draft.mood} disabled={busy} onChange={mood => changed({ mood })} />
            <View style={s.row}><Text accessibilityLiveRegion="polite" style={s.saveText}>{saveState}</Text><Text style={s.muted}>{draft.text.length} 字</Text></View>
          </View>
          <View style={s.actions}><Button title={saveState === '保存失败' ? '重试保存' : '保存到本机'}
            disabled={busy || (!draft.id && !draft.text.trim() && !draft.photo)}
            shortcut="Control+S Meta+S"
            onPress={saveWriting} />
            <Button title="另起一条" secondary disabled={busy} onPress={() => run(async () => { await finishOrKeepWriting(); resetDraft(); setDeleteConfirm(false); })} />
            {hasPendingWriting(draft) && <Button title="留作草稿" secondary disabled={busy} onPress={() => run(async () => {
              clearTimeout(timer.current);
              await jobs.current.catch(() => {});
              clearTimeout(timer.current);
              keepWritingDraft();
              resetDraft();
              setDeleteConfirm(false);
              setNotice('已留作草稿，可在「未保存的草稿」继续。');
            })} />}
          </View>
          {editorCapacityNotice('write', draft)}
          {draft.id && !hasPendingWriting(draft) && !writingDeletion && <View style={s.actions}>
            <Button title="删除这条" secondary disabled={busy} onPress={() => setDeleteConfirm({ kind: 'write' })} />
          </View>}
          {writingDeletion && <View style={s.warning}><Text style={s.body}>日记可在回收站恢复。删除会同步到其他设备。</Text><View style={s.actions}>
            <Button title="确认删除" onPress={deleteEntryFromWriting} disabled={busy} />
            <Button title="取消" secondary disabled={busy} onPress={() => setDeleteConfirm(false)} />
          </View></View>}
          {conflictCount > 0 && <View style={s.actions}>
            <Button title={`查看待处理冲突（${conflictCount}）`} secondary disabled={busy} onPress={openConflictQueue} />
          </View>}
          <Text style={s.footer}>输入停顿后自动保存。</Text>
        </>}
        {readingEntry && detailRevision && <>
          {entryEdit ? <>
            <Text accessibilityRole="header" style={s.sectionTitle}>{resolvingEntryEdit || originalMergeVersions.length > 1 ? '合并日记版本' : '编辑日记'}</Text>
            {Platform.OS === 'android' && <View style={s.actions}>
              <Button title="与电脑同步…" secondary disabled={busy} onPress={() => setEditorSync(true)} />
            </View>}
            {showEditorSync && <ImportDialog title="与电脑同步" busy={busy} onCancel={() => setEditorSync(false)} actions={
              <Button title="返回编辑" secondary disabled={busy} onPress={() => setEditorSync(false)} />
            }>
              <Text style={s.body}>在电脑的「我的 → 局域网同步」生成配对码。同步会保留当前编辑内容。</Text>
              {syncControls}
            </ImportDialog>}
            {originalMergeVersions.length > 1 && <OriginalMergeVersions versions={originalMergeVersions}
              baseId={entryEdit.revisionId} parents={entryEdit.parents} busy={busy} onToggle={toggleMergeParent} onAppend={appendMergeBody} />}
            {incomingEditVersions.length > 0 && <IncomingEntryVersions versions={incomingEditVersions} parents={entryEdit.parents}
              busy={busy} onToggle={toggleMergeParent} onAppend={appendMergeBody} />}
            <View style={s.paper}>
              <DateField value={entryEdit.date} disabled={busy} hint="日记日期" onChange={date => changeEntryEdit({ date })}
                error={detailValidation === 'date' ? editorErrors.date : undefined} />
              <View style={s.line} />
              <DiaryBody value={entryEdit.text} onChangeText={text => changeEntryEdit({ text })} disabled={busy}
                error={detailValidation === 'text' ? editorErrors.text : undefined} />
              <PhotoField photo={entryEdit.photo} busy={busy} onChange={remove => changePhoto(photo => changeEntryEdit({ photo }), remove)} />
              <TagsField value={entryEdit.tagsText} disabled={busy} availableTags={availableTags}
                onChangeText={tagsText => changeEntryEdit({ tagsText })} />
              <MoodField value={entryEdit.mood} disabled={busy} onChange={mood => changeEntryEdit({ mood })} />
              {resolvingEntryEdit && <View style={s.row}>
                <Text style={s.body}>收藏此版本</Text>
                <Switch accessibilityLabel="收藏此版本" value={entryEdit.favorite} disabled={busy}
                  onValueChange={favorite => changeEntryEdit({ favorite })} />
              </View>}
              {entryEditDirty && !checkpointFailed && <Text style={s.saveText}>草稿已保存在本机</Text>}
            </View>
            {editorCapacityNotice('edit', entryEdit)}
          </> : <>
            {detailDraft && <View style={s.actions}>
              <Button title="继续编辑草稿" secondary disabled={busy || !!deleteConfirm} onPress={() => resumeDraft(detailDraft)} />
            </View>}
            {detailHasConflict && detail && !earlierDetailRevision && !readingSearchVersion ? !detailDeletion && <ConflictComparison key={`conflicts-${detail.id}`} heads={detail.heads}
              columns={Platform.OS === 'web' && width >= 1280} busy={busy} search={readingSearch}
              onEdit={editEntry} onDelete={requestDetailDeletion} onExport={exportEntryVersion} /> : <View style={[s.entry, s.detailPaper]}>
              <Text accessibilityRole="header" style={s.sectionTitle}>
                <SearchText text={trashedDetailContent ? trashedDetailContent.date : detailRevision.content.date} pattern={readingSearch} />
              </Text>
              {detailInTrash && <Text style={s.muted}>这条日记在回收站
                {(showTrash || selectedEntry?.fromSync) && latestDetailRevision ? ` · 删除于 ${transferTime(latestDetailRevision.content.updatedAt)}` : ''}
              </Text>}
              {readableDetailContent && !readableDetailContent.deleted && <>
                <EntryMetadata content={readableDetailContent} search={readingSearch}
                  onBrowseTag={detailInTrash ? undefined : browseDetailTag} disabled={busy || !!detailDeletion} />
                <ReadingSearchHits content={readableDetailContent} pattern={readingSearch} busy={busy} />
                <Text selectable style={s.readText}>{readableDetailContent.text}</Text>
                {readableDetailContent.photo && <DiaryPhotoView key={readableDetailContent.photo.id} photo={readableDetailContent.photo} busy={busy} />}
                {!detailDeletion && readableDetailVersion && <View style={s.actions}>
                  <VersionExport key={readableDetailVersion.id} version={readableDetailVersion} busy={busy} onExport={exportEntryVersion} />
                </View>}
              </>}
              {readableDetailContent?.deleted && <Text style={s.readText}>此版本已删除</Text>}
            </View>}
            {detailDeletion && <View style={s.warning}>
              <Text style={s.body}>{detailDeletion.resolving
                ? '保留删除结果会生成一个合并版本。已有正文可从回收站的版本历史恢复。'
                : '日记可在回收站恢复。删除会同步到其他设备。'}</Text>
              {detail?.heads.some(head => head.id !== detailDeletion.revision.id && !detailDeletion.revision.parents.includes(head.id)) &&
                <Text accessibilityLiveRegion="polite" style={s.body}>收到了其他版本。确认时只处理刚才选定的版本。</Text>}
              <View style={s.actions}>
                <Button title={detailDeletion.resolving ? '确认保留删除结果' : '确认删除'} disabled={busy} onPress={deleteEntryFromDetail} />
                <Button title="取消删除" secondary disabled={busy} onPress={() => setDeleteConfirm(false)} />
              </View>
            </View>}
            {detail && vault && <EntryVersions key={JSON.stringify([detail.id, openedVersionScope])} revisions={entryRevisions(vault, detail.id)}
              current={detail.heads} busy={busy || !!detailDeletion} inTrash={detailInTrash} canRestore={!detailHasConflict}
              columns={Platform.OS === 'web' && width >= 1280} search={readingSearch} initialScope={openedVersionScope}
              onRestore={restoreEntryVersion} onExport={exportEntryVersion} />}
            {!detailDeletion && selectedDetailHead && !detailInTrash && !detailHasConflict && <View style={s.actions}>
              <Button title="删除日记" secondary disabled={busy} onPress={() => requestDetailDeletion(detailRevision)} />
            </View>}
          </>}
        </>}
        {showingReview && <>
          <Text accessibilityRole="header" style={s.pageTitle}>按月回顾</Text>
          {(recordedMonths.length > 0 || reviewYear) && <View style={s.actions}>
            <Button title={reviewYear ? '收起年度回顾' : '年度回顾'} expanded={!!reviewYear} secondary disabled={busy}
              onPress={() => setReviewYear(reviewYear ? undefined : activeMonth.slice(0, 4))} />
          </View>}
          {reviewYear && <View style={s.card}>
            <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={s.sectionTitle}>{reviewYear} 年回顾</Text>
            <Text style={s.body}>{yearReview ? `${yearReview.diaries} 条日记 · ${yearReview.days} 个日期` : '这一年还没有日记'}</Text>
            <View style={s.actions}>
              <Button title="更早年份" secondary disabled={busy || reviewYearIndex >= reviewYears.length - 1}
                onPress={() => setReviewYear(reviewYears[reviewYearIndex + 1])} />
              <Button title="较近年份" secondary disabled={busy || reviewYearIndex <= 0}
                onPress={() => setReviewYear(reviewYears[reviewYearIndex - 1])} />
              {yearReview && <Button title="在日记本查看全年" secondary disabled={busy}
                onPress={() => browseReview({ dates: { start: `${reviewYear}-01-01`, end: `${reviewYear}-12-31` } })} />}
            </View>
            {yearReview && <View style={s.actions}>
              {[...yearReview.months].sort(([a], [b]) => a.localeCompare(b)).map(([month, count]) =>
                <Button key={month} title={`${Number(month.slice(5))} 月 · ${count} 条`}
                  accessibilityLabel={`回顾 ${monthLabel(month)}的 ${count} 条日记`} secondary disabled={busy}
                  onPress={() => {
                    setReviewYear(undefined);
                    changeReviewMonth(month);
                    if (Platform.OS === 'web') requestAnimationFrame(() => reviewMonthHeading.current?.focus());
                  }} />)}
            </View>}
          </View>}
          {memories && (memories.randomPool.length > 0 || memories.previousYears.length > 0) &&
            <View style={s.actions}>
              {memories.randomPool.length > 0 && <Button title="随机回看" secondary disabled={busy} onPress={openRandomMemory} />}
              {memories.previousYears.length > 0 && <Button
                title={showAnniversary ? '收起往年今日' : `往年今日（${memories.previousYears.length}）`}
                secondary expanded={showAnniversary} disabled={busy} onPress={() => {
                  setShowAnniversary(!showAnniversary); setAnniversaryLimit(6);
                }} />}
            </View>}
          {showAnniversary && memories && memories.previousYears.length > 0 && <View style={s.reviewMemories}>
            <Text accessibilityRole="header" style={s.sectionTitle}>往年今日</Text>
            {memories.previousYears.slice(0, anniversaryLimit).map(({ entry, heads }) =>
              <EntryCard key={entry.id} entry={entry} heads={heads} disabled={busy}
                onOpen={(entry, revision) => openEntry(entry, revision, 'anniversary')} />)}
            {memories.previousYears.length > anniversaryLimit && <Button title="显示更多往年今日" secondary disabled={busy}
              onPress={() => setAnniversaryLimit(limit => limit + 12)} />}
          </View>}
          <View style={s.card}>
            <View ref={reviewMonthHeading} {...(Platform.OS === 'web' ? { tabIndex: -1 } : {})}>
              <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={s.sectionTitle}>{monthLabel(activeMonth)}</Text>
            </View>
            <Text style={s.body}>{monthReview?.entries.length ?? 0} 条日记 · {monthReview?.days.size ?? 0} 个日期</Text>
            <View style={s.actions}>
              {monthReview && <>
                <Button title="在日记本查看" secondary disabled={busy}
                  onPress={() => browseReview({ dates: activeMonthRange })} />
                <Button title={showReviewDays ? '收起按天查看' : '按天查看'} secondary disabled={busy} expanded={showReviewDays}
                  onPress={() => setShowReviewDays(!showReviewDays)} />
              </>}
              {monthTopics && (monthTopics.tags.length > 0 || monthTopics.moods.length > 0) &&
                <Button title={showReviewTopics ? '收起主题与心情' : '主题与心情'} secondary disabled={busy} expanded={showReviewTopics}
                  onPress={() => setShowReviewTopics(!showReviewTopics)} />}
              {recordedMonths.length > 0 && <Button title="选择月份" secondary disabled={busy} expanded={showReviewMonths}
                onPress={() => setShowReviewMonths(true)} />}
              <Button title="更早月份" secondary disabled={busy || monthIndex >= reviewMonths.length - 1}
                onPress={() => changeReviewMonth(reviewMonths[monthIndex + 1])} />
              <Button title="较近月份" secondary disabled={busy || monthIndex <= 0}
                onPress={() => changeReviewMonth(reviewMonths[monthIndex - 1])} />
              {activeMonth !== currentMonth && <Button title="回到本月" secondary disabled={busy}
                onPress={() => changeReviewMonth(currentMonth)} />}
            </View>
            {showReviewDays && monthReview && <DayGrid month={dateMonth(`${activeMonth}-01`)} dayCounts={monthReview.days}
              showDayCounts={width >= 300 * fontScale} action="查看" recordedOnly disabled={busy}
              onSelect={date => browseReview({ dates: { start: date, end: date } })} />}
          </View>
          {showReviewTopics && monthTopics && (monthTopics.tags.length > 0 || monthTopics.moods.length > 0) &&
            <View style={s.card}>
              {monthTopics.tags.length > 0 && <>
                <Text accessibilityRole="header" style={s.sectionTitle}>本月标签</Text>
                <View style={s.actions}>{monthTopics.tags.slice(0, reviewTagLimit).map(({ key, label, count }) =>
                  <Button key={key} title={`${label} · ${count} 条`} accessibilityLabel={`查看本月标签「${label}」的 ${count} 条日记`}
                    secondary disabled={busy} onPress={() => browseReview({ dates: activeMonthRange, tag: label })} />)}
                </View>
                {monthTopics.tags.length > reviewTagLimit && <View style={s.actions}>
                  <Button title="显示更多标签" secondary disabled={busy} onPress={() => setReviewTagLimit(limit => limit + 8)} />
                </View>}
              </>}
              {monthTopics.moods.length > 0 && <>
                <Text accessibilityRole="header" style={s.sectionTitle}>本月心情</Text>
                <View style={s.actions}>{monthTopics.moods.map(({ mood, count }) =>
                  <Button key={mood} title={`${MOOD_LABELS[mood]} · ${count} 条`}
                    accessibilityLabel={`查看本月心情为「${MOOD_LABELS[mood]}」的 ${count} 条日记`}
                    secondary disabled={busy} onPress={() => browseReview({ dates: activeMonthRange, mood })} />)}
                </View>
              </>}
            </View>}
          {showReviewMonths && <ImportDialog title="选择回顾月份" busy={busy} onCancel={() => setShowReviewMonths(false)}
            actions={<Button title="取消" secondary disabled={busy} onPress={() => setShowReviewMonths(false)} />}>
            <RecordedMonthList counts={reviewMonthCounts} selectedMonth={activeMonth} onSelect={month => {
              setShowReviewMonths(false);
              changeReviewMonth(month);
            }} />
          </ImportDialog>}
          {monthReview ? <>
            {monthReview.entries.slice(0, reviewLimit).map(({ entry, heads }) =>
              <EntryCard key={entry.id} entry={entry} heads={heads} disabled={busy}
                onOpen={(entry, revision) => openEntry(entry, revision, 'month')} />)}
            {monthReview.entries.length > reviewLimit && <Button title="显示更多日记" secondary disabled={busy}
              onPress={() => setReviewLimit(limit => limit + 20)} />}
          </> : <View style={s.empty}>
            <Text style={s.body}>{recordedMonths.length ? '这个月还没有日记' : '写下第一条日记后，就能在这里回看'}</Text>
            <Button title="写一条日记" secondary disabled={busy} onPress={newEntry} />
          </View>}
        </>}
        {tab === 'sync' && <>
          <Text accessibilityRole="header" style={s.pageTitle}>我的</Text>
          <AppearanceSettings onChange={onAppearanceChange} busy={busy} />
          {diaryReminder && <WritingReminderSettings reminder={diaryReminder} busy={busy} />}
          <View style={s.card}>
            <Text accessibilityRole="header" style={s.sectionTitle}>应用锁</Text>
            <View style={s.row}>
              <Text style={s.body}>进入时要求日记口令</Text>
              <Switch accessibilityLabel="进入时要求日记口令" value={!!vault?.gate} disabled={busy}
                onValueChange={on => { resetLockForm(on ? 'enable' : 'disable'); setError(''); setNotice(''); }} />
            </View>
            {!!vault?.gate && screenLock && <>
              <View style={s.row}>
                <Text style={s.body}>允许用手机锁屏密码重设</Text>
                <Switch accessibilityLabel="允许用手机锁屏密码重设" value={!!vault.gate.recoveryId}
                  disabled={busy || (!vault.gate.recoveryId && !screenLock.isAvailable())}
                  onValueChange={on => { resetLockForm(on ? 'enableRecovery' : 'disableRecovery'); setError(''); setNotice(''); }} />
              </View>
              <Text style={s.body}>{screenLock.isAvailable()
                ? '开启后，知道本机锁屏密码的人可以重设日记口令。'
                : '锁屏找回需要 Android 11 或以上，并已设置安全锁屏。'}</Text>
            </>}
            {lockAction ? <View style={s.lockForm}>
              <Text style={s.body}>{lockLabels[lockAction]}</Text>
              {!!vault?.gate && <Field accessibilityLabel="当前日记口令" placeholder="当前日记口令" secureTextEntry autoCapitalize="none" autoCorrect={false} editable={!busy} value={currentPassword} onChangeText={setCurrentPassword} />}
              {(lockAction === 'enable' || lockAction === 'change') && <>
                <Field accessibilityLabel="新的日记口令" placeholder="新的日记口令" secureTextEntry autoCapitalize="none" autoCorrect={false} editable={!busy} value={password} onChangeText={setPassword} />
                <Field accessibilityLabel="确认新的日记口令" placeholder="再输入一次新口令" secureTextEntry autoCapitalize="none" autoCorrect={false} editable={!busy} value={confirm} onChangeText={setConfirm} />
              </>}
              <View style={s.actions}>
                <Button title={busy ? '正在处理…' : '确认' + lockLabels[lockAction]} onPress={changeLock}
                  disabled={busy || (!!vault?.gate && !currentPassword) || ((lockAction === 'enable' || lockAction === 'change') && (!password || !confirm))} />
                <Button title="取消" secondary disabled={busy} onPress={() => { resetLockForm(); setError(''); }} />
              </View>
            </View> : !!vault?.gate && <Button title="修改日记口令" secondary disabled={busy} onPress={() => {
              resetLockForm('change'); setError(''); setNotice('');
            }} />}
            <Text style={s.muted}>应用锁和找回设置只在本机生效。</Text>
          </View>
          <View style={s.card}>
            <Text accessibilityRole="header" style={s.sectionTitle}>回顾</Text>
            <View style={s.row}>
              <Text style={s.body}>显示往事入口</Text>
              <Switch accessibilityLabel="显示往事入口" value={memoriesEnabled} disabled={busy} onValueChange={changeMemories} />
            </View>
            <Text style={s.body}>控制「随机回看」和「往年今日」，只在本机生效。</Text>
          </View>
          <View style={s.card}><Text style={s.sectionTitle}>局域网同步</Text><Text style={s.body}>手机与电脑连同一个 Wi-Fi。配对码有效期 5 分钟。</Text>
            {lastSync ? <View style={s.tagField}>
              <Text accessibilityLiveRegion="polite" style={s.body}>
                {Platform.OS === 'web' ? '最近一次手机同步' : '上次同步或接收'} · {transferTime(lastSync.at)}
              </Text>
              <TransferSummary changes={lastSync.changes} />
              {syncDetailsButton(lastSync)}
              {!lastSync.changes.revisions && lastReceived && <View style={s.tagField}>
                <Text style={s.muted}>上次收到新版本 · {transferTime(lastReceived.at)}</Text>
                <TransferSummary changes={lastReceived.changes} />
                {syncDetailsButton(lastReceived)}
              </View>}
            </View> : <Text style={s.body}>还没有成功同步的记录</Text>}
            {syncDetails && <View style={s.tagField}>
              <View nativeID="sync-details-heading" {...(Platform.OS === 'web' ? { tabIndex: -1 } : {})}>
                <Text accessibilityRole="header" style={s.sectionTitle}>同步明细</Text>
              </View>
              <Text accessibilityLiveRegion="polite" style={s.muted}>
                {syncDetailEntries.length} 条日记 · {transferTime(syncDetails.at)}
              </Text>
              {syncDetailEntries.slice(0, syncDetailsLimit).map(entry => {
                const deleted = entry.heads.every(head => head.content.deleted);
                return <View key={entry.id} nativeID={`sync-entry-${entry.id}`} style={s.tagField}>
                  {deleted && <Text style={s.muted}>回收站</Text>}
                  <EntryCard entry={entry} heads={deleted ? [latestReadableHead(entry.heads)] : entry.heads} disabled={busy} onOpen={openSyncedEntry} idPrefix="sync-revision"
                    trashPreview={deleted ? trashPreviews.get(entry.id)?.content : undefined} />
                </View>;
              })}
              <View style={s.actions}>
                {syncDetailsLimit < syncDetailEntries.length && <Button title="显示更多同步日记" secondary disabled={busy}
                  onPress={() => setSyncDetailsLimit(limit => limit + syncDetailsPageSize)} />}
                <Button title="关闭同步明细" secondary disabled={busy} onPress={() => setSyncDetails(null)} />
              </View>
            </View>}
            {conflictCount > 0 && <View style={s.actions}>
              <Button title={`查看待处理冲突（${conflictCount}）`} secondary disabled={busy} onPress={openConflictQueue} />
            </View>}
            {Platform.OS === 'web' ? <>
              <Text accessibilityLiveRegion="polite" style={s.body}>{
                lanMode === 'checking' ? '正在检查局域网模式…' :
                lanMode === 'unavailable' ? '暂时无法连接电脑端。请确认服务已启动，再刷新页面。' :
                lanMode === 'disabled' ? '当前仅本机可用。如需手机同步，先关闭电脑端，再运行 npm run desktop:lan。Windows 免安装版可双击 Start-Phone-Sync.cmd。' :
                '局域网模式已开启。若防火墙询问，请允许专用网络访问。'
              }</Text>
              {desktopPairing === 'expired' && <Text accessibilityLiveRegion="polite" style={s.body}>配对码已过期。</Text>}
              {desktopPairing === 'closed' && <Text accessibilityLiveRegion="polite" style={s.body}>当前配对码已关闭或被替换。</Text>}
              <View style={s.actions}><Button title={desktopPairing ? '重新生成配对码' : '生成临时配对码'} disabled={busy || lanMode !== 'enabled'} onPress={() => run(async () => {
                const result = await localApi('/api/pair', 'POST');
                setDesktopPairing(result);
                setAddress(current => result.urls.includes(current) ? current : result.urls[0] ?? '');
              })} />{activePairing && <Button title="关闭配对" secondary disabled={busy} onPress={() => run(async () => {
                await localApi(`/api/pair?id=${activePairing.id}`, 'DELETE');
                setDesktopPairing(null);
              })} />}
              <Button title="刷新日记" secondary disabled={busy} onPress={() => run(async () => {
                await session.refresh(); refresh();
                const status = await localApi('/api/sync-status') as DesktopSyncStatus | null;
                if (status?.vaultId === session.bundle.header.vaultId) {
                  setLastSync(status.receipt);
                  setLastReceived(status.lastReceived);
                }
                setNotice('已刷新本机日记');
              })} /></View>
              {activePairing && <><Text style={s.muted}>选择与手机同网段的电脑地址。</Text><View style={s.actions}>{activePairing.urls.map(a => <Button key={a} title={a} secondary={address !== a} onPress={() => setAddress(a)} />)}</View>
                <Field accessibilityLabel="电脑局域网地址" value={address} autoCapitalize="none" onChangeText={setAddress} />
                {!!pairJson && <View style={s.qr}><QRCode value={pairJson} size={200} color="#264e40" backgroundColor="#ffffff" /></View>}
                <Text style={s.muted}>有效至 {new Date(activePairing.expires).toLocaleTimeString()} · 配对信息等同临时钥匙，请勿转发</Text>
                <Field accessibilityLabel="可复制的配对信息" value={pairJson} editable={false} multiline style={{ fontSize: 12 }} /></>}
            </> : syncControls}
          </View>
          <View style={s.card} onLayout={event => {
            if (!jumpToBackup.current) return;
            const y = event.nativeEvent.layout.y;
            jumpToBackup.current = false;
            requestAnimationFrame(() => {
              if (Platform.OS === 'web') backupHeading.current?.focus();
              settingsScroll.current?.scrollTo({ y, animated: false });
            });
          }}>
            <View ref={backupHeading} {...(Platform.OS === 'web' ? { tabIndex: -1 } : {})}>
              <Text accessibilityRole="header" style={s.sectionTitle}>日记备份</Text>
            </View>
            <Text style={s.body}>备份包含完整日记历史，是明文文件。导入会合并同一本日记的版本。</Text>
            <View style={s.row}>
              <Text style={s.body}>在随手记显示备份提醒</Text>
              <Switch accessibilityLabel="在随手记显示备份提醒" value={backupReminderEnabled} disabled={busy} onValueChange={changeBackupReminder} />
            </View>
            {capacity && <CapacityDetails capacity={capacity} />}
            <View style={s.actions}><Button title="导出日记备份" disabled={busy} onPress={() => exportBackup('settings')} />
              <Button title="检查备份" secondary disabled={busy} onPress={checkBackup} />
              <Button title="选择备份并预览" secondary disabled={busy} onPress={importFile} /></View>
            {backupFallbackActions('settings')}
            {backupCheck && <BackupCheckCard check={backupCheck} stale={backupCheck.history !== backupHistory} busy={busy}
              onClose={() => setBackupCheck(null)} />}
            {!!backupError && !importPreview && <Text accessibilityRole="alert" style={s.error}>{backupError}</Text>}
            {!!vault?.revisions.length && <View style={s.tagField}>
              <Text accessibilityLiveRegion="polite" style={s.body}>{verifiedBackup
                ? `上次确认备份覆盖本机历史 · ${transferTime(verifiedBackup.at)}`
                : '尚未确认有备份覆盖本机历史。导出后可选择文件检查。'}</Text>
              {backupNeedsCheck && <Text accessibilityLiveRegion="polite" style={s.warning}>
                本机历史在上次检查后有变化。请检查已有备份，或重新导出并检查。
              </Text>}
            </View>}
            {backupHandoffAt && <Text style={s.body}>上次打开备份保存流程 · {transferTime(backupHandoffAt)}。请确认目标位置有文件。</Text>}
            {lastImport && <View style={s.tagField}>
              <Text accessibilityLiveRegion="polite" style={s.body}>上次导入 · {transferTime(lastImport.at)}</Text>
              <TransferSummary changes={lastImport.changes} />
            </View>}
          </View>
          <View style={s.card}><Text accessibilityRole="header" style={s.sectionTitle}>Markdown 导入与导出</Text>
            <Text style={s.body}>导入以「# YYYY-MM-DD」开头的分段日记。</Text>
            <Button title="选择 Markdown 并预览" secondary disabled={busy} onPress={previewMarkdownImport} />
            {!!markdownError && !markdownImport && <Text accessibilityRole="alert" style={s.error}>{markdownError}</Text>}
            {!exportConfirm ? <Button title="导出 Markdown…" secondary disabled={busy} onPress={() => { setMarkdownExportError(''); setExportConfirm(true); }} /> : <View style={s.warning}><Text style={s.body}>这份文件包含未加密的日记正文。仅保存到你信任的位置。</Text><View style={s.actions}>
              <Button title="确认导出明文" disabled={busy} onPress={confirmMarkdownExport} />
              <Button title="取消" secondary disabled={busy} onPress={() => setExportConfirm(false)} /></View>
              {!!markdownExportError && <Text accessibilityRole="alert" style={s.error}>{markdownExportError}</Text>}
            </View>}
          </View>
          <TemplateSettings templates={writingTemplates} onChange={setWritingTemplates} busy={busy} />
          <Text style={s.footer}>日记和备份以明文保存，应用锁仅限制界面访问。开启应用锁后，安卓切至后台时锁定，电脑闲置 5 分钟后锁定。</Text>
        </>}
      </ScrollView>}
      </View>}
      </View>
      {!wide && !keyboardVisible && navigation}
      {timelineVisible && !showTrash && showCalendar && <DateCalendar
        initialDate={historyDates?.end ?? calendarCounts.latestDate ?? localDate()}
        selectedDate={historyDate} selectedRange={historyDate ? undefined : historyDates}
        dayCounts={calendarCounts.days} monthCounts={calendarCounts.months}
        filtered={hasNonDateFilters} onClose={() => setShowCalendar(false)}
        onSelect={date => {
          setHistoryDates({ start: date, end: date }); setShowCalendar(false); resetHistoryScroll();
        }}
        onSelectRange={range => {
          setHistoryDates(range); setShowCalendar(false); resetHistoryScroll();
        }} />}
      {tab === 'history' && !showTrash && choosingNewEntryDate && historyDates && <DateCalendar
        title="选择新日记日期"
        selectedRange={historyDates}
        initialDate={dateInRange(localDate(), historyDates) ? localDate() : historyDates.end}
        onClose={() => setChoosingNewEntryDate(false)} onSelect={date => {
          setChoosingNewEntryDate(false);
          void startNewEntry(date);
        }} />}
    </View>
  </KeyboardAvoidingView></SafeAreaView></PhotoAccess.Provider>;
}

function makeStyles(c: Palette, size: Appearance['textSize']) {
  const type = textSizes[size];
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: c.canvas }, loading: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 20, backgroundColor: c.canvas },
    shareOverlay: { flex: 1, backgroundColor: c.scrim, justifyContent: 'center', alignItems: 'center', padding: 16 },
    sharePanel: { width: '100%', maxWidth: 440, maxHeight: '95%' },
    importPanel: { padding: 16, gap: 10 },
    importSummary: { flexGrow: 0, flexShrink: 1, minHeight: 0 },
    sharePreview: { flexGrow: 0, flexShrink: 1, minHeight: 0, maxHeight: 220 },
    gateWrap: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 26 }, gate: { width: '100%', maxWidth: 480, gap: 18, paddingVertical: 30 },
    eyebrow: { color: c.muted, fontSize: 10, fontWeight: '700', letterSpacing: 2.8 }, gateTitle: { color: c.ink, fontSize: 54, fontWeight: '600', letterSpacing: 5 },
    subtitle: { color: c.muted, fontSize: 15, lineHeight: 27, marginBottom: 8 }, sectionTitle: { color: c.ink, fontSize: 20, fontWeight: '600', lineHeight: 29 },
    muted: { color: c.muted, fontSize: 12, lineHeight: 21 }, body: { color: c.text, fontSize: 14, lineHeight: 25 },
    input: { borderWidth: 1, borderColor: c.controlBorder, backgroundColor: c.surface, borderRadius: 12, padding: 15, color: c.ink, fontSize: 15, minHeight: 50 },
    button: { backgroundColor: c.accent, borderRadius: 10, paddingHorizontal: 22, paddingVertical: 14, alignItems: 'center', justifyContent: 'center', minHeight: 48, maxWidth: '100%' },
    secondary: { backgroundColor: c.secondary }, buttonText: { color: c.onAccent, fontSize: 13, fontWeight: '600' },
    secondaryButtonText: { color: c.ink }, disabled: { opacity: 0.55 }, buttonPressed: { opacity: 0.8 },
    line: { height: 1, backgroundColor: c.border, marginVertical: 10 }, footer: { color: c.muted, fontSize: 11, lineHeight: 21, marginTop: 12 },
    app: { flex: 1, flexDirection: 'row' }, sidebar: { width: 236, padding: 30, backgroundColor: c.chrome, borderRightWidth: 1, borderColor: c.border, gap: 24 },
    workspace: { flex: 1, minWidth: 0 },
    splitWorkspace: { flexDirection: 'row' },
    splitTimeline: { width: '38%', minWidth: 348, maxWidth: 442, flexShrink: 0, borderRightWidth: 1, borderColor: c.border },
    splitTimelineContent: { padding: 20, paddingBottom: 36 },
    readingPane: { flex: 1, minWidth: 0 },
    detailEmpty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
    splitDetailContent: { padding: 28, paddingBottom: 52 },
    splitToolbar: { paddingHorizontal: 28 },
    timelinePane: StyleSheet.absoluteFill,
    timelineHidden: { opacity: 0 },
    timelineContent: { gap: 0 },
    timelineHeader: { gap: 16, marginBottom: 18 },
    timelineSearch: { flex: 1, minWidth: 140 },
    timelineRow: { gap: 12, marginBottom: 18 },
    mobileHeader: { width: '100%', paddingHorizontal: 20, paddingVertical: 4, minHeight: 56, gap: 8, borderRightWidth: 0,
      borderBottomWidth: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' },
    brand: { color: c.ink, fontSize: 29, fontWeight: '600', letterSpacing: 3 }, brandDot: { color: c.brand }, brandCaption: { color: c.muted, fontSize: 11, marginTop: 8, letterSpacing: 2 },
    mobileBrand: { fontSize: 22 },
    nav: { gap: 8, marginTop: 24 },
    mobileNav: { flexDirection: 'row', gap: 8, padding: 4, paddingHorizontal: 8, borderTopWidth: 1,
      backgroundColor: c.chrome, borderColor: c.border },
    navItem: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 8, borderRadius: 10 },
    mobileNavItem: { flex: 1, minWidth: 0, alignItems: 'center', paddingHorizontal: 4 },
    navActive: { backgroundColor: c.selected }, navText: { color: c.text, fontSize: 14, textAlign: 'center' },
    navTextActive: { color: c.ink, fontWeight: '700' }, sideFoot: { flex: 1, justifyContent: 'flex-end', gap: 24 },
    localBadge: { color: c.muted, fontSize: 10 },
    lockButton: { minHeight: 48, justifyContent: 'center', alignSelf: 'flex-start' }, lockText: { color: c.ink, fontSize: 13 },
    main: { width: '100%', maxWidth: 940, alignSelf: 'center', padding: 52, gap: 18, paddingBottom: 70 },
    pageTitle: { color: c.ink, fontSize: 30, fontWeight: '500', lineHeight: 44, letterSpacing: 0.4, marginTop: 9 },
    row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' },
    paper: { backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, borderRadius: 18, padding: 24, minHeight: 360, gap: 8 },
    editor: { borderWidth: 0, backgroundColor: 'transparent', padding: 0, minHeight: 260, fontSize: type.font, lineHeight: type.line + 2, flexGrow: 1 },
    saveText: { color: c.ink, fontSize: 13 }, actions: { flexDirection: 'row', gap: 10, flexWrap: 'wrap' },
    error: { padding: 16, backgroundColor: c.dangerSurface, color: c.danger, borderRadius: 12, lineHeight: 23, fontSize: 13 },
    notice: { padding: 16, backgroundColor: c.successSurface, color: c.success, borderRadius: 12, lineHeight: 23, fontSize: 13 },
    warning: { color: c.caution, padding: 18, backgroundColor: c.cautionSurface, borderRadius: 12, gap: 14 },
    capacityDetails: { gap: 8 },
    capacityTrack: { height: 8, borderRadius: 4, backgroundColor: c.secondary, overflow: 'hidden' },
    capacityFill: { height: '100%', backgroundColor: c.accent },
    entry: { borderWidth: 1, borderColor: c.border, borderRadius: 16, backgroundColor: c.surface },
    detailPaper: { padding: 22, gap: 12 },
    photoPreview: { width: '100%', height: 150, borderRadius: 8, backgroundColor: c.canvas },
    photoLarge: { width: '100%', backgroundColor: c.canvas },
    entryTarget: { minHeight: 48, borderWidth: 2, borderColor: 'transparent', borderRadius: 15, padding: 16, gap: 8 },
    entryActive: { backgroundColor: c.selected, borderColor: c.controlBorder },
    entryFocused: { borderColor: c.ink },
    entryPressed: { opacity: 0.65 },
    entryArrow: { fontSize: 24, lineHeight: 24, color: c.ink },
    entryDate: { fontSize: 16, color: c.ink, letterSpacing: 1 }, entryText: { fontSize: type.font - 1, lineHeight: type.line - 4, color: c.text },
    searchMatch: { color: c.caution, backgroundColor: c.cautionSurface, fontWeight: '700' },
    conflict: { color: c.caution, fontSize: 13 }, conflictCardLabel: { paddingHorizontal: 16, paddingTop: 12 },
    conflictVersions: { gap: 12 },
    conflictColumns: { flexDirection: 'row', alignItems: 'flex-start' },
    conflictColumn: { flex: 1, minWidth: 0, padding: 16 },
    readText: { color: c.ink, fontSize: type.font, lineHeight: type.line },
    tagField: { gap: 4, marginBottom: 8 },
    tagChoices: { gap: 10, marginTop: 6 },
    tagChoice: { maxWidth: '100%', paddingHorizontal: 14 },
    metadata: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    readingMetadata: { alignItems: 'center', gap: 8 },
    tagBadge: { color: c.ink, backgroundColor: c.secondary, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, fontSize: 13 },
    favoriteBadge: { color: c.caution, backgroundColor: c.cautionSurface, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, fontSize: 13 },
    moodBadge: { color: c.ink, backgroundColor: c.secondary, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, fontSize: 13 },
    monthHeading: { color: c.ink, fontWeight: '700', fontSize: 16, marginTop: 8 },
    reviewMemories: { gap: 12 },
    prompt: { backgroundColor: c.subtle, padding: 12, borderRadius: 10, gap: 8 },
    templateBody: { minHeight: 144, lineHeight: 24 },
    versionRow: { borderTopWidth: 1, borderColor: c.border, paddingVertical: 12, gap: 6 },
    versionPreview: { padding: 12, backgroundColor: c.subtle, borderRadius: 10, gap: 8 },
    versionPreviewColumn: { flex: 1, minWidth: 0 },
    detailToolbar: { width: '100%', maxWidth: 940, alignSelf: 'center', paddingHorizontal: 52, paddingVertical: 12,
      flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8 },
    readingNavigation: { width: '100%' },
    empty: { alignItems: 'center', paddingVertical: 40, gap: 18 },
    card: { padding: 24, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, borderRadius: 16, gap: 18 },
    lockForm: { gap: 12 },
    qr: { padding: 20, backgroundColor: '#fff', alignSelf: 'flex-start', borderRadius: 12 }
  });
}

function stylesFor(colors: Palette) {
  return { normal: makeStyles(colors, 'normal'), large: makeStyles(colors, 'large'), largest: makeStyles(colors, 'largest') };
}

const stylesByAppearance = { light: stylesFor(palettes.light), dark: stylesFor(palettes.dark) };
