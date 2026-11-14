import { createRevision, entries, MAX_REVISIONS, MAX_TAG_INPUT, mergeBundles, parseBundle, planTagRename, requireCurrentAppLock, revisionHistoryFingerprint, sharedBundle, transferReceipt,
  validateBundle, type Bundle, type Random, type Revision, type TagRenameCommit } from './core.ts';
import { matchMarkdownImport } from './markdown-import.ts';
import { photoSchema } from './photo-storage.ts';

export const vaultSchema = `
  CREATE TABLE IF NOT EXISTS diary_vault (
    id INTEGER PRIMARY KEY CHECK(id=1), header TEXT NOT NULL, gate TEXT
  );
  CREATE TABLE IF NOT EXISTS diary_revision (
    id TEXT PRIMARY KEY NOT NULL, entry_id TEXT NOT NULL, diary_date TEXT NOT NULL, revision TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS diary_revision_entry ON diary_revision(entry_id, id);
  CREATE INDEX IF NOT EXISTS diary_revision_date ON diary_revision(diary_date, id);
  ${photoSchema}
  CREATE INDEX IF NOT EXISTS diary_revision_photo_ref ON diary_revision(json_extract(revision, '$.content.photo.id'))
    WHERE json_type(revision, '$.content.photo') = 'object';
  CREATE TRIGGER IF NOT EXISTS diary_revision_photo_present
  BEFORE INSERT ON diary_revision
  WHEN json_type(NEW.revision, '$.content.photo') = 'object' AND NOT EXISTS (
    SELECT 1 FROM diary_photo
    WHERE id = json_extract(NEW.revision, '$.content.photo.id')
      AND mime = json_extract(NEW.revision, '$.content.photo.mime')
      AND size = json_extract(NEW.revision, '$.content.photo.size')
  )
  BEGIN
    SELECT RAISE(ABORT, '缺少日记照片数据');
  END;
`;
export const hasLegacyVault = "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='vault'";
export const readLegacyVault = 'SELECT bundle FROM vault WHERE id=1';
const readRevisions = `COALESCE((
    SELECT '[' || group_concat(revision, ',') || ']'
    FROM (SELECT revision FROM diary_revision ORDER BY id)
  ), '[]')`;
export const readVault = `
  SELECT header, gate, ${readRevisions} AS revisions
  FROM diary_vault WHERE id=1
`;
export const readChangedVault = `
  SELECT header, gate,
    CASE WHEN json_extract(header, '$.vaultId') = ? AND gate IS ?
      AND (SELECT count(*) FROM diary_revision) = ?
      THEN NULL ELSE ${readRevisions} END AS revisions
  FROM diary_vault WHERE id=1
`;
export const insertVault = 'INSERT INTO diary_vault(id,header,gate) VALUES(1,?,?)';
export const updateVaultGate = 'UPDATE diary_vault SET gate=? WHERE id=1';

export type VaultRow = { header: string; gate: string | null; revisions: string };
export type ChangedVaultRow = Omit<VaultRow, 'revisions'> & { revisions: string | null };
export function decodeChangedVault(row: ChangedVaultRow | null | undefined): Bundle | null {
  return row?.revisions != null ? decodeVault({ ...row, revisions: row.revisions }) : null;
}

export function decodeVault(row: VaultRow | null | undefined): Bundle | null {
  if (!row) return null;
  try {
    return validateBundle({
      format: 'diary-inbox', header: JSON.parse(row.header), revisions: JSON.parse(row.revisions),
      ...(row.gate === null ? {} : { gate: JSON.parse(row.gate) })
    });
  } catch {
    throw new Error('无法读取本机日记库');
  }
}

export function decodeLegacyVault(text: string): Bundle {
  try { return parseBundle(text); } catch { throw new Error('无法迁移本机日记库，原数据已保留'); }
}

export const encodeGate = (bundle: Bundle) => bundle.gate ? JSON.stringify(bundle.gate) : null;

export function planVaultWrite(before: Bundle | null, incoming: Bundle) {
  const merged = mergeBundles(before, incoming);
  const bundle = before ? merged : { ...merged, revisions: [...merged.revisions].sort((a, b) => a.id.localeCompare(b.id)) };
  const existingIds = new Set(before?.revisions.map(revision => revision.id));
  return { bundle, additions: bundle.revisions.filter(revision => !existingIds.has(revision.id)) };
}

export function planBackupWrite(before: Bundle | null, incoming: Bundle, expectedHistory: string, expectedGateSalt: string | null) {
  if (!before || before.header.vaultId !== incoming?.header?.vaultId ||
    typeof expectedHistory !== 'string' || !/^[a-f0-9]{64}$/.test(expectedHistory) ||
    (expectedGateSalt !== null && (typeof expectedGateSalt !== 'string' || !/^[a-f0-9]{64}$/.test(expectedGateSalt)))) {
    throw new Error('备份或导入预览无效');
  }
  if ((before.gate?.salt ?? null) !== expectedGateSalt || revisionHistoryFingerprint(before) !== expectedHistory) {
    return { bundle: before, additions: [], receipt: null };
  }
  const { bundle, additions } = planVaultWrite(before, sharedBundle(incoming));
  return { bundle, additions, receipt: transferReceipt(before, bundle) };
}

export function planMarkdownWrite(before: Bundle | null, incoming: Bundle, selectedIds: readonly string[] | undefined, expectedGateSalt: string | null) {
  validateBundle(incoming);
  if (!before || before.header.vaultId !== incoming.header.vaultId ||
    incoming.revisions.some(revision => revision.parents.length || revision.content.deleted)) {
    throw new Error('无法导入 Markdown 日记');
  }
  requireCurrentAppLock(before.gate, expectedGateSalt);
  const ids = new Set(before.revisions.map(revision => revision.id));
  const candidateIds = new Set(incoming.revisions.map(revision => revision.id));
  if (selectedIds !== undefined &&
    (!Array.isArray(selectedIds) || selectedIds.length > candidateIds.size || selectedIds.some(id => !candidateIds.has(id)))) {
    throw new Error('所选 Markdown 段落无效');
  }
  const selected = selectedIds === undefined ? candidateIds : new Set(selectedIds);
  // Keep matching IDs in the merge so an ID with different content is rejected.
  // Match the full file so unselected occurrences still count toward duplicates.
  const revisions = matchMarkdownImport(before, incoming.revisions)
    .filter(row => selected.has(row.revision.id) && (!row.exists || ids.has(row.revision.id))).map(row => row.revision);
  const { bundle, additions } = planVaultWrite(before, { ...sharedBundle(incoming), revisions });
  return { bundle, additions, skipped: selected.size - additions.length };
}

export function planTagRenameWrite(before: Bundle | null, commit: TagRenameCommit, random: Random, expectedGateSalt: string | null) {
  if (!before || !commit || before.header.vaultId !== commit.vaultId ||
    typeof commit.source !== 'string' || typeof commit.destination !== 'string' ||
    commit.source.length > MAX_TAG_INPUT || commit.destination.length > MAX_TAG_INPUT ||
    !Array.isArray(commit.parents) || !commit.parents.length || commit.parents.length > MAX_REVISIONS ||
    !commit.parents.every(id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id)) ||
    !Number.isSafeInteger(commit.conflicts) || commit.conflicts < 0) {
    throw new Error('标签变更请求无效');
  }
  requireCurrentAppLock(before.gate, expectedGateSalt);
  const expected = new Set(commit.parents);
  if (expected.size !== commit.parents.length) throw new Error('标签变更请求无效');
  const current = planTagRename(entries(before), commit.source, commit.destination);
  if (current.targets.length !== expected.size || current.conflicts !== commit.conflicts ||
    current.targets.some(({ parent }) => !expected.has(parent.id))) {
    return { bundle: before, additions: [], applied: false };
  }
  const updatedAt = new Date().toISOString();
  const additions = current.targets.map(({ parent, tags }) =>
    createRevision(random, { ...parent.content, tags, updatedAt }, parent.entryId, [parent.id]));
  const revisions = [...before.revisions, ...additions].sort((a, b) => a.id.localeCompare(b.id));
  return { bundle: validateBundle({ ...before, revisions }), additions, applied: true };
}

export function* revisionInserts(revisions: Revision[]) {
  // Stay below the 999 bound-variable limit of older SQLite builds.
  for (let offset = 0; offset < revisions.length; offset += 100) {
    const batch = revisions.slice(offset, offset + 100);
    yield {
      sql: `INSERT INTO diary_revision(id,entry_id,diary_date,revision) VALUES ${batch.map(() => '(?,?,?,?)').join(',')}`,
      params: batch.flatMap(revision => [revision.id, revision.entryId, revision.content.date, JSON.stringify(revision)])
    };
  }
}
