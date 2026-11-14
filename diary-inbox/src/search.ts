import { dateInRange } from './calendar.ts';
import { entryRevisions, MOOD_LABELS, tagKey, type Bundle, type Content, type Entry, type Revision } from './core.ts';
import type { HistoryFilters } from './saved-filters.ts';

const fullwidthOffset = 0xfee0;

export function diarySearch(query: string) {
  const terms = [...new Set(Array.from(query.matchAll(/(?:"([^"]*)"|“([^”]*)”|＂([^＂]*)＂)(?=\s|$)|(\S+)/gu),
    ([, straight, curly, fullwidth, word]) => (straight ?? curly ?? fullwidth ?? word).trim().replace(/\s+/gu, ' ')
      .replace(/[！-～]/gu, char => String.fromCharCode(char.charCodeAt(0) - fullwidthOffset))).filter(Boolean))];
  if (!terms.length) return undefined;
  // Match each width directly so excerpts and highlights keep offsets in the original text.
  const escaped = terms.sort((a, b) => b.length - a.length).map(term =>
    term.replace(/[ -~]/g, char => {
      if (char === ' ') return '\\s+';
      const code = char.charCodeAt(0);
      return `[\\x${code.toString(16)}${String.fromCharCode(code + fullwidthOffset)}]`;
    }));
  const patterns = escaped.map(term => new RegExp(term, 'iu'));
  return {
    highlight: new RegExp(`(${escaped.join('|')})`, 'iu'),
    matches: (...fields: (string | undefined)[]) => patterns.every(pattern =>
      fields.some(field => field !== undefined && pattern.test(field)))
  };
}

export function matchesDiaryContent(search: NonNullable<ReturnType<typeof diarySearch>>, content: Content): boolean {
  return search.matches(content.date, content.text, content.mood && MOOD_LABELS[content.mood], ...(content.tags ?? []));
}

export function matchingDiaryMetadata(content: Content, pattern: RegExp) {
  const fields = [];
  if (pattern.test(content.date)) fields.push('日期');
  if (content.tags?.some(tag => pattern.test(tag))) fields.push('标签');
  if (content.mood && pattern.test(MOOD_LABELS[content.mood])) fields.push('心情');
  return fields;
}

type HistoryMatch = { entry: Entry; matching: Revision[] };
export type HistoryVersionFilters = Pick<HistoryFilters, 'dates' | 'tag' | 'mood' | 'favorites' | 'photos'>;
type StructuredFilters = HistoryVersionFilters & Pick<HistoryFilters, 'conflicts'>;
export type HistoryFilterKey = keyof StructuredFilters;

export function searchDiaryHistory(entries: Entry[], search: ReturnType<typeof diarySearch>, history?: Bundle): HistoryMatch[] {
  return entries.flatMap(entry => {
    if (entry.heads.every(head => head.content.deleted)) return [];
    const matching = !search ? entry.heads : history ? searchLiveVersions(entryRevisions(history, entry.id), search)
      : entry.heads.filter(({ content }) => matchesDiaryContent(search, content));
    return matching.length ? [{ entry, matching }] : [];
  });
}

function matchesHistoryContent({ content }: Revision, filters: HistoryVersionFilters, tag: string | null | undefined) {
  if (content.deleted && (filters.dates || tag !== undefined || filters.mood || filters.favorites || filters.photos)) return false;
  if (filters.dates && !dateInRange(content.date, filters.dates)) return false;
  if (tag && !content.tags?.some(label => tagKey(label) === tag)) return false;
  if (tag === null && content.tags?.length) return false;
  if (filters.mood && content.mood !== filters.mood) return false;
  if (filters.photos && !content.photo) return false;
  return !filters.favorites || !!content.favorite;
}

export function searchLiveVersions(revisions: readonly Revision[], search: ReturnType<typeof diarySearch>, filters?: HistoryVersionFilters) {
  const tag = filters?.tag && tagKey(filters.tag);
  return revisions.filter(version => !version.content.deleted &&
    (!filters || matchesHistoryContent(version, filters, tag)) && (!search || matchesDiaryContent(search, version.content)));
}

export function filterDiaryHistory(rows: HistoryMatch[], filters: StructuredFilters): HistoryMatch[] {
  if (!filters.dates && filters.tag === undefined && !filters.mood && !filters.favorites && !filters.photos && !filters.conflicts) return rows;
  const tag = filters.tag && tagKey(filters.tag);
  return rows.flatMap(({ entry, matching: candidates }) => {
    if (filters.conflicts && entry.heads.length < 2) return [];
    const matching = candidates.filter(head => matchesHistoryContent(head, filters, tag));
    return matching.length ? [{ entry, matching }] : [];
  });
}

const clearableHistoryFilters: HistoryFilterKey[] = ['dates', 'tag', 'mood', 'favorites', 'photos', 'conflicts'];

export function historyFilterSuggestions(rows: HistoryMatch[], filters: StructuredFilters) {
  return clearableHistoryFilters.flatMap(key => {
    if (!filters[key] && !(key === 'tag' && filters.tag === null)) return [];
    const relaxed = { ...filters, [key]: undefined };
    const tag = relaxed.tag && tagKey(relaxed.tag);
    const count = rows.filter(({ entry, matching }) =>
      (!relaxed.conflicts || entry.heads.length > 1) &&
      matching.some(head => matchesHistoryContent(head, relaxed, tag))).length;
    return count ? [{ key, count }] : [];
  });
}

export function diarySearchExcerpt(text: string, pattern: RegExp): string {
  const match = pattern.exec(text);
  return match ? diarySearchContext(text, { start: match.index, end: match.index + match[0].length }) : text;
}

type SearchHit = { start: number; end: number };

export function diarySearchHits(text: string, pattern: RegExp): SearchHit[] {
  return Array.from(text.matchAll(new RegExp(pattern.source, `${pattern.flags}g`)), match =>
    ({ start: match.index, end: match.index + match[0].length }));
}

export function diarySearchContext(text: string, hit: SearchHit): string {
  const { before, match, after } = diarySearchContextParts(text, hit);
  return before + match + after;
}

export function diarySearchContextParts(text: string, hit: SearchHit) {
  const start = Math.max(0, hit.start - 12);
  const end = hit.end;
  const finish = end + 72;
  const before = text.slice(start, hit.start)
    .replace(/^[\uDC00-\uDFFF]/, '').replace(/\s+/g, ' ').trimStart();
  const after = text.slice(end, finish)
    .replace(/[\uD800-\uDBFF]$/, '').replace(/\s+/g, ' ').trimEnd();
  return {
    before: (start > 0 ? '…' : '') + before,
    match: text.slice(hit.start, end),
    after: after + (finish < text.length ? '…' : '')
  };
}
