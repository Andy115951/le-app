import React, { useEffect, useRef, useState } from 'react';
import { Keyboard, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { localDate, validDate } from './core';
import { dateMonth, monthDays, moveMonth } from './calendar';

const ink = '#264e40';
export default function DateField({ value, onChange, disabled = false, hint }: {
  value: string; onChange: (date: string) => void; disabled?: boolean; hint: string;
}) {
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(() => dateMonth(validDate(value) ? value : localDate()));
  const input = useRef<TextInput>(null);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  const today = localDate();
  const days = monthDays(month);
  const choose = (date: string) => { setOpen(false); onChange(date); };
  const toggle = () => {
    input.current?.blur(); Keyboard.dismiss();
    if (!open) setMonth(dateMonth(validDate(value) ? value : today));
    setOpen(!open);
  };
  return <View style={s.root}>
    <View style={s.row}>
      <View style={s.controls}>
        <TextInput ref={input} accessibilityLabel="日记日期" value={value} onChangeText={onChange}
          onFocus={() => setOpen(false)} style={s.input} placeholder="YYYY-MM-DD" placeholderTextColor="#92968c"
          maxLength={10} editable={!disabled} autoCorrect={false} autoCapitalize="none" />
        <Pressable accessibilityRole="button" accessibilityLabel={open ? '收起日期选择器' : '打开日期选择器'}
          accessibilityState={{ expanded: open, disabled }} disabled={disabled} onPress={toggle} style={s.toggle}>
          <Text style={s.toggleText}>选日期 {open ? '▴' : '▾'}</Text>
        </Pressable>
      </View>
      <Text style={s.hint}>{hint}</Text>
    </View>
    {open && <View accessibilityLabel="日期选择器" style={s.calendar}>
      <View style={s.row}>
        <Pressable accessibilityRole="button" accessibilityLabel="上个月" disabled={month.year === 0 && month.month === 0}
          onPress={() => setMonth(m => moveMonth(m, -1))} style={s.monthButton}><Text style={s.arrow}>‹</Text></Pressable>
        <Text accessibilityRole="header" style={s.monthTitle}>{month.year} 年 {month.month + 1} 月</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="下个月" disabled={month.year === 9999 && month.month === 11}
          onPress={() => setMonth(m => moveMonth(m, 1))} style={s.monthButton}><Text style={s.arrow}>›</Text></Pressable>
      </View>
      <View style={s.week}>{['一', '二', '三', '四', '五', '六', '日'].map(day => <Text key={day} style={s.weekday}>{day}</Text>)}</View>
      {Array.from({ length: days.length / 7 }, (_, week) => <View key={week} style={s.week}>
        {days.slice(week * 7, week * 7 + 7).map((date, day) => date ? <Pressable key={date}
          accessibilityRole="button" accessibilityLabel={`选择 ${date}`} accessibilityState={{ selected: date === value }}
          onPress={() => choose(date)} style={[s.day, date === today && s.today, date === value && s.selected]}>
          <Text style={[s.dayText, date === value && s.selectedText]}>{Number(date.slice(8))}</Text>
        </Pressable> : <View key={`empty-${day}`} style={s.day} />)}
      </View>)}
      <View style={s.footer}>
        <Pressable accessibilityRole="button" accessibilityLabel="选择今天" onPress={() => choose(today)} style={s.footerButton}><Text style={s.link}>今天</Text></Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="关闭日期选择器" onPress={() => setOpen(false)} style={s.footerButton}><Text style={s.link}>收起</Text></Pressable>
      </View>
    </View>}
  </View>;
}

const s = StyleSheet.create({
  root: { gap: 12 }, row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
  controls: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  input: { color: ink, paddingVertical: 6, paddingHorizontal: 0, minHeight: 44, width: 124, fontSize: 15, letterSpacing: 0.5 },
  toggle: { minHeight: 44, paddingHorizontal: 10, justifyContent: 'center', borderRadius: 8, backgroundColor: '#e9ede2' },
  toggleText: { color: ink, fontSize: 12 }, hint: { color: '#8b8f81', fontSize: 12, lineHeight: 21 },
  calendar: { width: '100%', maxWidth: 350, padding: 8, borderWidth: 1, borderColor: '#dcdfd3', borderRadius: 12, backgroundColor: '#f7f7f0', gap: 4 },
  monthButton: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }, arrow: { color: ink, fontSize: 28 },
  monthTitle: { color: ink, fontSize: 15, fontWeight: '600' }, week: { flexDirection: 'row' },
  weekday: { flex: 1, textAlign: 'center', paddingVertical: 8, fontSize: 11, color: '#8b8f81' },
  day: { flex: 1, minWidth: 0, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 8, borderWidth: 1, borderColor: 'transparent' },
  dayText: { color: ink, fontSize: 13 }, today: { borderColor: '#afbf9c' }, selected: { backgroundColor: ink, borderColor: ink }, selectedText: { color: '#fffef6', fontWeight: '600' },
  footer: { flexDirection: 'row', justifyContent: 'space-between', borderTopWidth: 1, borderColor: '#e1e3d6', marginTop: 6 },
  footerButton: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12 }, link: { color: ink, fontSize: 12 }
});
