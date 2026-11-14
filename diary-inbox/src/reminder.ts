export const reminderFrequencies = { daily: '每天', weekdays: '周一至周五', weekends: '周六和周日' } as const;
export type ReminderFrequency = keyof typeof reminderFrequencies;
export type ReminderStatus = { minute: number | null; frequency: ReminderFrequency; allowed: boolean };

export interface DiaryReminder {
  status(): Promise<ReminderStatus>;
  configure(minute: number | null, frequency: ReminderFrequency): Promise<ReminderStatus>;
}

export function reminderMinute(text: string) {
  const time = text.trim().replace(/[０-９：]/g, char => String.fromCharCode(char.charCodeAt(0) - 0xfee0));
  const match = /^(\d{1,2}):([0-5]\d)$/.exec(time);
  if (!match || Number(match[1]) > 23) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function reminderTime(minute: number) {
  const hour = Math.floor(minute / 60);
  return `${String(hour).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
}
