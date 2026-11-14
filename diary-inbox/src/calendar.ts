export type Month = { year: number; month: number };
export type DateRange = { start: string; end: string };

export function dateRange(first: string, second: string): DateRange {
  return first <= second ? { start: first, end: second } : { start: second, end: first };
}

export function dateInRange(date: string, { start, end }: DateRange): boolean {
  return start <= date && date <= end;
}

export function dateMonth(date: string): Month {
  return { year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)) - 1 };
}

export function moveMonth({ year, month }: Month, offset: number): Month {
  const index = Math.max(0, Math.min(9999 * 12 + 11, year * 12 + month + offset));
  return { year: Math.floor(index / 12), month: index % 12 };
}

export function monthRange({ year, month }: Month): DateRange {
  const last = new Date(0);
  last.setUTCFullYear(year, month + 1, 0);
  const prefix = `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}`;
  return { start: `${prefix}-01`, end: `${prefix}-${last.getUTCDate()}` };
}

export function monthDays({ year, month }: Month): (string | null)[] {
  const { start, end } = monthRange({ year, month });
  const first = new Date(`${start}T00:00:00Z`);
  const offset = (first.getUTCDay() + 6) % 7;
  const count = Number(end.slice(8));
  const prefix = start.slice(0, 7);
  return Array.from({ length: Math.ceil((offset + count) / 7) * 7 }, (_, i) => {
    const day = i - offset + 1;
    return day < 1 || day > count ? null : `${prefix}-${String(day).padStart(2, '0')}`;
  });
}
