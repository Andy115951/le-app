import { isMood, markdownMetadataLabel, MAX_BYTES, MAX_DIARY_TEXT, MAX_REVISIONS, tagKey, validDate, validateTags, VaultCapacityError,
  type Bundle, type Content, type Revision } from './core.ts';
import { markdownDateHeading, markdownMetadataLine, nextMarkdownFence, unwrapMarkdownBody } from './markdown-format.ts';

type MarkdownEntry = Pick<Content, 'date' | 'text' | 'tags' | 'favorite' | 'mood'>;

function readMarkdownMetadata(line: string | undefined, label: string | undefined, date: string) {
  const match = line && markdownMetadataLine.exec(line);
  if (!match) return undefined;
  try {
    const { tags, favorite, mood } = JSON.parse(match[1]) as Pick<Content, 'tags' | 'favorite' | 'mood'>;
    if (tags !== undefined) validateTags(tags);
    if ((favorite !== undefined && typeof favorite !== 'boolean') || (mood !== undefined && !isMood(mood))) throw new Error();
    const fields = { ...(tags?.length ? { tags } : {}), ...(favorite ? { favorite } : {}), ...(mood ? { mood } : {}) };
    if (label && markdownMetadataLabel(fields) === label) return fields;
  } catch {
    throw new Error(`${date} 的 Markdown 标签、收藏或心情格式无效。`);
  }
}

export function matchMarkdownImport(local: Bundle, incoming: readonly Revision[]) {
  const key = ({ content }: Revision) => JSON.stringify([
    content.date, content.text.replace(/\r\n?/g, '\n').replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, ''),
    (content.tags ?? []).map(tagKey).sort(), content.favorite ?? false, content.mood ?? null
  ]);
  const candidates = incoming.map(key);
  const needed = new Set(candidates);
  const candidateIds = new Set(incoming.map(revision => revision.id));
  const matchingEntries = new Map<string, Set<string>>();
  const matchingIds = new Map<string, { value: string; entryId: string }>();
  // Count distinct diary entries, including their earlier versions and entries in Trash.
  for (const revision of local.revisions) {
    if (revision.content.deleted) continue;
    const value = key(revision);
    if (!needed.has(value)) continue;
    if (candidateIds.has(revision.id)) matchingIds.set(revision.id, { value, entryId: revision.entryId });
    const matches = matchingEntries.get(value);
    if (matches) matches.add(revision.entryId);
    else matchingEntries.set(value, new Set([revision.entryId]));
  }
  // A retried preview already knows which occurrences it wrote. Reserve
  // those entries before matching other occurrences by content.
  const exact = incoming.map((revision, index) => {
    const match = matchingIds.get(revision.id);
    const value = candidates[index];
    if (!match || match.value !== value || match.entryId !== revision.entryId) return false;
    matchingEntries.get(value)?.delete(match.entryId);
    return true;
  });
  const counts = new Map([...matchingEntries].map(([value, matches]) => [value, matches.size]));
  return incoming.map((revision, index) => {
    if (exact[index]) return { revision, exists: true };
    const value = candidates[index];
    const count = counts.get(value) ?? 0;
    if (count) counts.set(value, count - 1);
    return { revision, exists: count > 0 };
  });
}

export function markdownImportUsage(
  rows: readonly { bytes: number }[],
  current: { bytes: number; revisions: number }
) {
  if (!rows.length) return current;
  return {
    revisions: current.revisions + rows.length,
    bytes: rows.reduce((bytes, row) => bytes + row.bytes + 1, current.bytes) - (current.revisions ? 0 : 1)
  };
}

export function fitMarkdownImport<T extends { bytes: number }>(
  rows: readonly T[], current: { bytes: number; revisions: number }
): T[] {
  const fitted: T[] = [];
  let bytes = current.bytes;
  let revisions = current.revisions;
  for (const row of rows) {
    if (revisions >= MAX_REVISIONS) break;
    const next = bytes + row.bytes + (revisions ? 1 : 0);
    if (next > MAX_BYTES) continue;
    bytes = next;
    revisions++;
    fitted.push(row);
  }
  return fitted;
}

export function parseMarkdownEntries(source: string): MarkdownEntry[] {
  const entries: MarkdownEntry[] = [];
  let date: string | undefined;
  let body: string[] = [];
  let fence: string | undefined;
  const finish = (hasNext: boolean) => {
    if (!date) return;
    // The diary exporter separates consecutive entries with a standalone rule.
    let end = body.length;
    while (end && !body[end - 1].trim()) end--;
    if (hasNext && end >= 2 && body[end - 1] === '---' && !body[end - 2].trim()) {
      end--;
      while (end && !body[end - 1].trim()) end--;
    }
    let start = 0;
    while (start < end && !body[start].trim()) start++;
    const metadata = body[start + 1] === '' ? readMarkdownMetadata(body[start], body[start + 2], date) : undefined;
    if (metadata) {
      start += 3;
      while (start < end && !body[start].trim()) start++;
    }
    const lines = body.slice(start, end);
    const text = unwrapMarkdownBody(lines) ?? lines.join('\n').replace(/\n+$/, '');
    if (!text.trim()) throw new Error(`${date} 的正文为空。`);
    if (text.length > MAX_DIARY_TEXT) throw new Error(`${date} 的正文超过 50,000 字符。`);
    if (entries.length >= MAX_REVISIONS) throw new VaultCapacityError('revisions');
    entries.push({ date, text, ...metadata });
  };
  for (const line of source.replace(/^\uFEFF/, '').split(/\r\n?|\n/)) {
    if (fence) {
      fence = nextMarkdownFence(line, fence);
      body.push(line);
      continue;
    }
    const match = markdownDateHeading.exec(line);
    if (match) {
      finish(true);
      if (!validDate(match[1])) throw new Error(`日记日期无效：${match[1]}。`);
      date = match[1];
      body = [];
    } else if (date) {
      fence = nextMarkdownFence(line, fence);
      body.push(line);
    } else if (line.trim()) {
      throw new Error('文件须从 # YYYY-MM-DD 日期标题开始。');
    }
  }
  if (fence) throw new Error(`${date} 的代码块尚未关闭。`);
  finish(false);
  if (!entries.length) throw new Error('没有可导入的日记，请使用 # YYYY-MM-DD 日期标题。');
  return entries;
}
