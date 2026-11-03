export type Month = { year: number; month: number };

export function dateMonth(date: string): Month {
  return { year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)) - 1 };
}

export function moveMonth({ year, month }: Month, offset: number): Month {
  const index = Math.max(0, Math.min(9999 * 12 + 11, year * 12 + month + offset));
  return { year: Math.floor(index / 12), month: index % 12 };
}

export function monthDays({ year, month }: Month): (string | null)[] {
  const first = new Date(0);
  first.setUTCFullYear(year, month, 1);
  first.setUTCHours(12, 0, 0, 0);
  const last = new Date(first);
  last.setUTCMonth(month + 1, 0);
  const offset = (first.getUTCDay() + 6) % 7;
  const count = last.getUTCDate();
  return Array.from({ length: Math.ceil((offset + count) / 7) * 7 }, (_, i) => {
    const day = i - offset + 1;
    return day < 1 || day > count ? null : `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  });
}
