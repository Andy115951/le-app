import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { localDate, validDate } from './core';
import { dateInRange, dateMonth, dateRange, monthDays, monthRange, moveMonth, type DateRange } from './calendar';
import { palettes, useAppearance, type Palette } from './appearance';

const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
const monthPageSize = 12;

export function RecordedMonthList({ counts, selectedMonth, onSelect }: {
  counts: ReadonlyMap<string, number>;
  selectedMonth?: string;
  onSelect: (month: string) => void;
}) {
  const s = dateStyles[useAppearance().theme];
  const [limit, setLimit] = useState(monthPageSize);
  const months = useMemo(() => [...counts].sort(([a], [b]) => b.localeCompare(a)), [counts]);
  const shown = months.slice(0, limit);
  const selected = months.findIndex(([month]) => month === selectedMonth);
  if (selected >= limit) shown.push(months[selected]);
  return <View style={s.jump}>
    {shown.map(([value, count]) => {
      const active = value === selectedMonth;
      return <Pressable key={value} accessibilityRole="button" accessibilityState={{ selected: active }} aria-pressed={active}
        onPress={() => onSelect(value)} style={({ pressed }) => [s.button, s.soft, active && s.selected, pressed && s.pressed]}>
        <Text style={[s.buttonText, active && s.selectedText]}>{value.slice(0, 4)} 年 {Number(value.slice(5))} 月 · {count} 条日记</Text>
      </Pressable>;
    })}
    {months.length > shown.length && <Pressable accessibilityRole="button" onPress={() => setLimit(previous => previous + monthPageSize)}
      style={({ pressed }) => [s.button, s.soft, pressed && s.pressed]}>
      <Text style={s.buttonText}>显示更早月份</Text>
    </Pressable>}
  </View>;
}

export function DayGrid({ month, dayCounts, showDayCounts = true, onSelect, action, recordedOnly = false, disabled = false, selection }: {
  month: ReturnType<typeof dateMonth>;
  dayCounts?: ReadonlyMap<string, number>;
  showDayCounts?: boolean;
  onSelect: (date: string) => void;
  action: string;
  recordedOnly?: boolean;
  disabled?: boolean;
  selection?: { date?: string; range?: DateRange; firstDate?: string; highlightRange: boolean; pressedRange: boolean; rangeMode: boolean };
}) {
  const s = dateStyles[useAppearance().theme];
  const today = localDate();
  const days = monthDays(month);
  return <View>
    <View style={s.week}>{weekdays.map(day => <Text key={day} style={s.weekday}>{day}</Text>)}</View>
    {Array.from({ length: Math.ceil(days.length / 7) }, (_, week) => <View key={week} style={s.week}>
      {weekdays.map((_, day) => {
        const date = days[week * 7 + day];
        if (!date) return <View key={day} style={s.day} />;
        const count = dayCounts?.get(date) ?? 0;
        const label = dayCounts ? `${action} ${date}，${count} 条日记` : `${action} ${date}`;
        const selected = selection?.firstDate ? date === selection.firstDate : date === selection?.date ||
          (!!selection?.range && selection.rangeMode &&
            (date === selection.range.start || date === selection.range.end));
        const insideRange = !selection?.firstDate && !!selection?.range && selection.highlightRange && dateInRange(date, selection.range);
        const pressedDate = selected || (!!selection?.pressedRange && insideRange);
        const unavailable = disabled || (recordedOnly && !count);
        return <Pressable key={day} accessibilityRole="button" accessibilityLabel={label}
          accessibilityHint={!selection?.pressedRange && insideRange ? '在当前筛选范围内' : undefined}
          accessibilityState={{ selected: pressedDate, disabled: unavailable }} aria-pressed={pressedDate}
          disabled={unavailable} onPress={() => onSelect(date)}
          style={({ pressed }) => [s.day, date === today && s.today, (insideRange || (recordedOnly && !!count)) && s.soft,
            selected && s.selected, (pressed || unavailable) && s.pressed]}>
          <Text style={[s.dayText, selected && s.selectedText]}>{Number(date.slice(8))}</Text>
          {dayCounts && (showDayCounts
            ? <Text style={[s.dayCount, selected && s.selectedText]}>{count ? (count > 99 ? '99+' : count) : '\u00a0'}</Text>
            : <View style={[s.dayMark, !!count && s.hasEntries, !!count && selected && s.markSelected]} />)}
        </Pressable>;
      })}
    </View>)}
  </View>;
}

export default function DateField({ value, onChange, disabled = false, hint, error }: {
  value: string; onChange: (date: string) => void; disabled?: boolean; hint: string; error?: string;
}) {
  const { theme } = useAppearance();
  const colors = palettes[theme];
  const s = dateStyles[theme];
  const { fontScale } = useWindowDimensions();
  const [open, setOpen] = useState(false);
  const errorId = React.useId();
  const accessibility = Platform.OS === 'web'
    ? { 'aria-invalid': !!error, 'aria-describedby': error ? errorId : undefined }
    : { accessibilityHint: error };
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  return <View>
    <View style={s.row}>
      <View style={s.controls}>
        <TextInput accessibilityLabel="日记日期" {...accessibility} value={value} onChangeText={onChange}
          style={[s.input, { width: Math.min(200, 124 * fontScale) }]} placeholder="YYYY-MM-DD"
          placeholderTextColor={colors.muted} keyboardAppearance={theme} maxLength={10} editable={!disabled} autoCorrect={false} autoCapitalize="none" />
        <Pressable accessibilityRole="button" accessibilityLabel="打开日期选择器"
          aria-expanded={open} accessibilityState={{ disabled }} disabled={disabled}
          onPress={() => { Keyboard.dismiss(); setOpen(true); }}
          style={({ pressed }) => [s.button, s.soft, pressed && s.pressed]}>
          <Text style={s.buttonText}>选日期 ▾</Text>
        </Pressable>
      </View>
      <Text style={s.hint}>{hint}</Text>
    </View>
    {!!error && <Text nativeID={errorId} accessibilityRole="alert" accessibilityLiveRegion="polite" style={s.error}>{error}</Text>}
    {open && <DateCalendar initialDate={validDate(value) ? value : localDate()} selectedDate={value}
      onSelect={date => { setOpen(false); onChange(date); }} onClose={() => setOpen(false)} />}
  </View>;
}

export function DateCalendar({ initialDate, selectedDate, onSelect, onClose, dayCounts, monthCounts, selectedRange, onSelectRange, filtered,
  title = dayCounts ? '按日期筛选' : '选择日记日期' }: {
  initialDate: string;
  title?: string;
  selectedDate?: string;
  onSelect: (date: string) => void;
  onClose: () => void;
  dayCounts?: ReadonlyMap<string, number>;
  monthCounts?: ReadonlyMap<string, number>;
  selectedRange?: DateRange;
  onSelectRange?: (range: DateRange) => void;
  filtered?: boolean;
}) {
  const { theme } = useAppearance();
  const colors = palettes[theme];
  const s = dateStyles[theme];
  const { width, height, fontScale } = useWindowDimensions();
  const [month, setMonth] = useState(() => dateMonth(initialDate));
  const [jumping, setJumping] = useState(false);
  const [browsingMonths, setBrowsingMonths] = useState(false);
  const fullMonth = selectedRange && monthRange(dateMonth(selectedRange.start));
  const selectedMonth = fullMonth && fullMonth.start === selectedRange?.start && fullMonth.end === selectedRange.end
    ? fullMonth.start.slice(0, 7) : undefined;
  const [yearText, setYearText] = useState('');
  const [rangeMode, setRangeMode] = useState(!!onSelectRange && !!selectedRange && !selectedMonth);
  const [firstDate, setFirstDate] = useState<string>();
  const monthControl = useRef<React.ElementRef<typeof Pressable>>(null);
  const recordedMonthsControl = useRef<React.ElementRef<typeof Pressable>>(null);
  const focusMonth = useRef(false);
  const today = localDate();
  const monthTitle = `${String(month.year).padStart(4, '0')} 年 ${month.month + 1} 月`;
  const jumpYear = /^\d{4}$/.test(yearText) ? Number(yearText) : null;
  const centered = width >= 640 || height < 500;
  const gridPadding = width >= 352 ? 8 : width >= 324 ? 4 : 0;
  const showDayCounts = (Math.min(width - (centered ? 24 : 0), 440) - gridPadding * 2) / 7 >= 30 * fontScale;
  const atStart = month.year === 0 && month.month === 0;
  const atEnd = month.year === 9999 && month.month === 11;

  useEffect(() => {
    if (!jumping && focusMonth.current) {
      focusMonth.current = false;
      monthControl.current?.focus();
    }
  }, [jumping]);

  const backFromMonths = () => {
    setBrowsingMonths(false);
    if (Platform.OS === 'web') requestAnimationFrame(() => recordedMonthsControl.current?.focus());
  };

  const backToDays = () => {
    Keyboard.dismiss();
    focusMonth.current = Platform.OS === 'web';
    setJumping(false);
  };
  const cancel = () => { Keyboard.dismiss(); onClose(); };
  const selectDay = (date: string) => {
    if (!rangeMode || !onSelectRange) { onSelect(date); return; }
    if (firstDate) { onSelectRange(dateRange(firstDate, date)); return; }
    setFirstDate(date);
    setMonth(dateMonth(date));
  };
  const rangeHint = firstDate ? `已选 ${firstDate}，请选择另一天` : '请选择范围的第一天';

  return <Modal transparent visible animationType="none" accessibilityLabel={title}
    onRequestClose={jumping ? backToDays : browsingMonths ? backFromMonths : cancel}>
    <SafeAreaView style={s.overlay}>
      <Pressable accessible={false} aria-hidden tabIndex={-1} style={StyleSheet.absoluteFill} onPress={cancel} />
      <View style={[s.placement, centered && s.centered]} pointerEvents="box-none">
        <View style={[s.panel, centered && s.centeredPanel]} accessibilityViewIsModal>
          <View style={[s.row, s.panelHeader]}>
            <Text accessibilityRole="header" style={s.heading}>{jumping ? '跳转年月' : browsingMonths ? '有日记的月份' : title}</Text>
            <Pressable accessibilityRole="button" onPress={jumping ? backToDays : browsingMonths ? backFromMonths : cancel}
              style={({ pressed }) => [s.button, s.soft, pressed && s.pressed]}>
              <Text style={s.buttonText}>{jumping || browsingMonths ? '返回日历' : '取消'}</Text>
            </Pressable>
          </View>
          <ScrollView key={jumping ? 'jump' : browsingMonths ? 'months' : 'days'} style={s.calendarScroll}
            keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: gridPadding, paddingBottom: 8 }}>
            {jumping ? <View style={s.jump}>
              <Text style={s.label}>年份</Text>
              <TextInput accessibilityLabel="年份" value={yearText} onChangeText={setYearText} maxLength={4}
                autoFocus={Platform.OS === 'web'} inputMode="numeric" keyboardType="number-pad"
                placeholder="YYYY" placeholderTextColor={colors.muted} keyboardAppearance={theme} style={s.yearInput} />
              <Text accessibilityLiveRegion="polite" style={s.hint}>{jumpYear === null ? '请输入 4 位年份。' : '选择月份'}</Text>
              {Array.from({ length: 4 }, (_, row) => <View key={row} style={s.monthGridRow}>
                {[0, 1, 2].map(column => {
                  const index = row * 3 + column;
                  const selected = jumpYear === month.year && index === month.month;
                  const disabled = jumpYear === null;
                  return <Pressable key={index} accessibilityRole="button" accessibilityState={{ selected, disabled }}
                    {...(Platform.OS === 'web' ? { 'aria-pressed': selected } : {})}
                    disabled={disabled} onPress={() => {
                      if (jumpYear === null) return;
                      setMonth({ year: jumpYear, month: index });
                      backToDays();
                    }} style={({ pressed }) => [s.button, s.monthChoice, s.soft, selected && s.selected,
                      (pressed || disabled) && s.pressed]}>
                    <Text style={[s.buttonText, selected && s.selectedText]}>{index + 1} 月</Text>
                  </Pressable>;
                })}
              </View>)}
            </View> : browsingMonths && onSelectRange && monthCounts ? <>
              {filtered && <Text style={s.calendarHint}>月份条数按当前搜索和筛选条件统计。</Text>}
              <RecordedMonthList counts={monthCounts} selectedMonth={selectedMonth}
                onSelect={value => onSelectRange(monthRange(dateMonth(`${value}-01`)))} />
            </> : <>
              {!onSelectRange && selectedRange && <Text style={s.calendarHint}>
                当前筛选：{selectedRange.start} 至 {selectedRange.end}
              </Text>}
              {!!onSelectRange && <View style={s.filterMode}>
                <View style={s.controls}>
                  {[false, true].map(isRange => <Pressable key={String(isRange)} accessibilityRole="button"
                    accessibilityState={{ selected: rangeMode === isRange }} aria-pressed={rangeMode === isRange}
                    onPress={() => { setRangeMode(isRange); setFirstDate(undefined); }}
                    style={({ pressed }) => [s.button, s.soft, rangeMode === isRange && s.selected, pressed && s.pressed]}>
                    <Text style={[s.buttonText, rangeMode === isRange && s.selectedText]}>{isRange ? '日期范围' : '单日'}</Text>
                  </Pressable>)}
                </View>
                {rangeMode && <Text accessibilityLiveRegion="polite" style={s.hint}>{rangeHint}</Text>}
                {filtered && <Text style={s.hint}>{dayCounts?.size
                  ? showDayCounts ? '日期下方显示符合当前搜索和筛选条件的日记条数。' : '圆点标出符合当前搜索和筛选条件的日期。'
                  : '当前搜索和筛选条件下没有匹配日期。可返回调整条件。'}</Text>}
              </View>}
              <View style={[s.row, s.monthNav]}>
                <Pressable accessibilityRole="button" accessibilityLabel="上个月" accessibilityState={{ disabled: atStart }}
                  disabled={atStart} onPress={() => setMonth(current => moveMonth(current, -1))}
                  style={({ pressed }) => [s.button, (pressed || atStart) && s.pressed]}>
                  <Text style={s.arrow}>‹</Text>
                </Pressable>
                <Pressable ref={monthControl} accessibilityRole="button" accessibilityLabel={`跳转年月，当前 ${monthTitle}`}
                  onPress={() => { setYearText(String(month.year).padStart(4, '0')); setJumping(true); }}
                  style={({ pressed }) => [s.button, s.monthControl, s.soft, pressed && s.pressed]}>
                  <Text accessibilityLiveRegion="polite" style={s.monthTitle}>{monthTitle} ▾</Text>
                </Pressable>
                <Pressable accessibilityRole="button" accessibilityLabel="下个月" accessibilityState={{ disabled: atEnd }}
                  disabled={atEnd} onPress={() => setMonth(current => moveMonth(current, 1))}
                  style={({ pressed }) => [s.button, (pressed || atEnd) && s.pressed]}>
                  <Text style={s.arrow}>›</Text>
                </Pressable>
              </View>
              <DayGrid month={month} dayCounts={dayCounts} showDayCounts={showDayCounts}
                onSelect={selectDay} selection={{ date: selectedDate, range: selectedRange, firstDate,
                  highlightRange: rangeMode || !!selectedMonth || !onSelectRange, pressedRange: !!onSelectRange, rangeMode }}
                action={dayCounts && !rangeMode ? '筛选' : '选择'} />
            </>}
          </ScrollView>
          {!jumping && !browsingMonths && <View style={s.panelFooter}>
            {!!monthCounts?.size && onSelectRange && <Pressable ref={recordedMonthsControl} accessibilityRole="button"
              onPress={() => setBrowsingMonths(true)} style={({ pressed }) => [s.button, s.soft, pressed && s.pressed]}>
              <Text style={s.buttonText}>有日记的月份</Text>
            </Pressable>}
            {onSelectRange && <Pressable accessibilityRole="button" accessibilityLabel={`筛选整月，${monthTitle}`}
              onPress={() => onSelectRange(monthRange(month))}
              style={({ pressed }) => [s.button, s.soft, pressed && s.pressed]}>
              <Text style={s.buttonText}>筛选整月</Text>
            </Pressable>}
            <Pressable accessibilityRole="button" accessibilityLabel={dayCounts && !rangeMode ? '筛选今天' : '选择今天'}
              onPress={() => selectDay(today)} style={({ pressed }) => [s.button, s.soft, pressed && s.pressed]}>
              <Text style={s.buttonText}>今天</Text>
            </Pressable>
          </View>}
        </View>
      </View>
    </SafeAreaView>
  </Modal>;
}

function makeStyles(c: Palette) {
  return StyleSheet.create({
    row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
    controls: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', flexShrink: 1, gap: 8 },
    input: { color: c.ink, paddingVertical: 6, paddingHorizontal: 0, minHeight: 48, fontSize: 15, letterSpacing: 0.5 },
    button: { minWidth: 48, minHeight: 48, paddingHorizontal: 12, paddingVertical: 8, alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
    buttonText: { color: c.ink, fontSize: 14, fontWeight: '600', textAlign: 'center' },
    soft: { backgroundColor: c.secondary },
    pressed: { opacity: 0.58 },
    hint: { color: c.muted, fontSize: 13, lineHeight: 21 },
    calendarHint: { color: c.muted, fontSize: 13, lineHeight: 21, paddingHorizontal: 8, paddingTop: 12 },
    error: { color: c.danger, fontSize: 14, lineHeight: 21 },
    overlay: { flex: 1, backgroundColor: c.scrim },
    placement: { flex: 1, alignItems: 'center', justifyContent: 'flex-end' },
    centered: { justifyContent: 'center', paddingHorizontal: 12 },
    panel: { width: '100%', maxWidth: 440, maxHeight: '96%', backgroundColor: c.surface,
      borderTopLeftRadius: 18, borderTopRightRadius: 18, overflow: 'hidden' },
    centeredPanel: { borderRadius: 18 },
    panelHeader: { paddingHorizontal: 16, paddingVertical: 8, borderBottomWidth: 1, borderColor: c.border },
    heading: { color: c.ink, fontSize: 18, fontWeight: '700', flexShrink: 1 },
    calendarScroll: { flexGrow: 0, flexShrink: 1, minHeight: 0 },
    filterMode: { paddingHorizontal: 8, paddingTop: 8, gap: 4 },
    monthNav: { flexWrap: 'nowrap', gap: 4, paddingTop: 8 },
    arrow: { color: c.ink, fontSize: 26 },
    monthControl: { flex: 1 },
    monthTitle: { color: c.ink, fontSize: 16, fontWeight: '700', textAlign: 'center' },
    week: { flexDirection: 'row' },
    weekday: { flex: 1, textAlign: 'center', paddingVertical: 8, fontSize: 13, color: c.muted },
    day: { flex: 1, minWidth: 0, minHeight: 48, alignItems: 'center', justifyContent: 'center',
      borderRadius: 8, borderWidth: 1, borderColor: 'transparent' },
    dayText: { color: c.ink, fontSize: 15 },
    dayCount: { color: c.muted, fontSize: 11, lineHeight: 15 },
    today: { borderColor: c.controlBorder },
    selected: { backgroundColor: c.accent, borderColor: c.accent },
    selectedText: { color: c.onAccent, fontWeight: '700' },
    dayMark: { marginTop: 2, width: 4, height: 4, borderRadius: 2 },
    hasEntries: { backgroundColor: c.accent },
    markSelected: { backgroundColor: c.onAccent },
    panelFooter: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end', paddingHorizontal: 16, paddingVertical: 8,
      borderTopWidth: 1, borderColor: c.border },
    jump: { paddingHorizontal: 8, paddingVertical: 12, gap: 8 },
    label: { color: c.ink, fontSize: 15, fontWeight: '600' },
    yearInput: { minHeight: 48, borderWidth: 1, borderColor: c.controlBorder, borderRadius: 8, paddingHorizontal: 12,
      fontSize: 16, color: c.ink },
    monthGridRow: { flexDirection: 'row', gap: 8 },
    monthChoice: { flex: 1, minWidth: 0 }
  });
}

const dateStyles = { light: makeStyles(palettes.light), dark: makeStyles(palettes.dark) };
