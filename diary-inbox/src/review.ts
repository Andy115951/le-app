import { diaryTagUsage, type Entry, type Mood, type Revision } from './core.ts';

type ReviewEntry = { entry: Entry; heads: Revision[] };
type ReviewMonth = { days: Map<string, number>; entries: ReviewEntry[] };
const newestFirst = (a: Revision, b: Revision) => b.content.date.localeCompare(a.content.date) || a.id.localeCompare(b.id);
const newestEntryFirst = (a: ReviewEntry, b: ReviewEntry) => newestFirst(a.heads[0], b.heads[0]);

export function reviewByMonth(entries: Entry[]) {
  const months = new Map<string, ReviewMonth>();
  for (const entry of entries) {
    const byMonth = new Map<string, Revision[]>();
    for (const head of entry.heads) {
      if (head.content.deleted) continue;
      const month = head.content.date.slice(0, 7);
      const heads = byMonth.get(month) ?? [];
      heads.push(head);
      byMonth.set(month, heads);
    }
    for (const [month, heads] of byMonth) {
      const summary = months.get(month) ?? { days: new Map<string, number>(), entries: [] };
      heads.sort(newestFirst);
      for (const date of new Set(heads.map(head => head.content.date))) {
        summary.days.set(date, (summary.days.get(date) ?? 0) + 1);
      }
      summary.entries.push({ entry, heads });
      months.set(month, summary);
    }
  }
  for (const { entries } of months.values()) {
    entries.sort((a, b) => b.heads[0].content.date.localeCompare(a.heads[0].content.date) || a.entry.id.localeCompare(b.entry.id));
  }
  return months;
}

export function reviewByYear(months: ReadonlyMap<string, ReviewMonth>) {
  const years = new Map<string, { entryIds: Set<string>; days: number; months: Map<string, number> }>();
  for (const [month, summary] of months) {
    const year = month.slice(0, 4);
    const annual = years.get(year) ?? { entryIds: new Set<string>(), days: 0, months: new Map<string, number>() };
    for (const { entry } of summary.entries) annual.entryIds.add(entry.id);
    annual.days += summary.days.size;
    annual.months.set(month, summary.entries.length);
    years.set(year, annual);
  }
  return new Map([...years].map(([year, { entryIds, days, months }]) => [year, { diaries: entryIds.size, days, months }]));
}

export function reviewTopics(rows: readonly ReviewEntry[]) {
  const tags = diaryTagUsage(rows).sort((a, b) => b.count - a.count);
  const moodCounts = new Map<Mood, number>();
  for (const { heads } of rows) {
    const moods = new Set(heads.flatMap(({ content }) => !content.deleted && content.mood ? [content.mood] : []));
    for (const mood of moods) moodCounts.set(mood, (moodCounts.get(mood) ?? 0) + 1);
  }
  const moods = [...moodCounts].map(([mood, count]) => ({ mood, count }))
    .sort((a, b) => b.count - a.count || a.mood.localeCompare(b.mood));
  return { tags, moods };
}

export function reviewMemories(entries: Entry[], today: string) {
  const previousYears: ReviewEntry[] = [];
  const randomPool: { entry: Entry; head: Revision }[] = [];
  const todayYear = today.slice(0, 4);
  const monthDay = today.slice(4);
  for (const entry of entries) {
    const [head] = entry.heads;
    if (entry.heads.length === 1 && !head.content.deleted && head.content.date < today) randomPool.push({ entry, head });
    const heads = entry.heads.filter(({ content }) => !content.deleted &&
      content.date.slice(0, 4) < todayYear && content.date.slice(4) === monthDay);
    if (heads.length) previousYears.push({ entry, heads: heads.sort(newestFirst) });
  }
  return { previousYears: previousYears.sort(newestEntryFirst), randomPool };
}
