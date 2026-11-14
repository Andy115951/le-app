import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { append, createVault, sharedBundle } from '../src/core.ts';
import { loadWorkingDraft, loadWorkingDrafts, newDraftId, removeWorkingDraft, saveWorkingDraft, type DraftStorage, type WorkingDraft } from '../src/working-drafts.ts';
import { changeWritingTemplate, loadWritingTemplates } from '../src/writing-templates.ts';

function memoryStorage(): DraftStorage {
  const rows = new Map<string, string>();
  return {
    keys: () => [...rows.keys()],
    get: key => rows.get(key) ?? null,
    set: (key, value) => { rows.set(key, value); },
    remove: key => { rows.delete(key); }
  };
}

test('unfinished writing with an invalid date stays local to its diary and can be discarded', () => {
  const storage = memoryStorage();
  const diary = createVault(null, randomBytes);
  const id = newDraftId(randomBytes);
  const draft = { id, entryId: id, kind: 'write', date: '2024-02-30', text: 'Fictional pending entry.', parents: [] } as const;
  saveWorkingDraft(storage, diary.header.vaultId, { ...draft, parents: [] });
  assert.equal(loadWorkingDrafts(storage, diary)[0].text, draft.text);
  assert.equal(loadWorkingDrafts(storage, diary)[0].date, draft.date);
  assert.deepEqual(loadWorkingDrafts(storage, createVault(null, randomBytes)), []);
  assert.equal(sharedBundle(diary).revisions.length, 0);
  removeWorkingDraft(storage, diary.header.vaultId, id);
  assert.deepEqual(loadWorkingDrafts(storage, diary), []);
});

test('a single checkpoint read follows its current editor, parked state, and removal', () => {
  const storage = memoryStorage();
  const diary = createVault(null, randomBytes);
  const id = newDraftId(randomBytes);
  const owner = newDraftId(randomBytes);
  const draft: WorkingDraft = {
    kind: 'write', id, entryId: id, parents: [], date: '2026-02-28', text: 'Fictional draft.'
  };
  saveWorkingDraft(storage, diary.header.vaultId, draft, owner);
  assert.equal(loadWorkingDraft(storage, diary, id)?.owner, owner);
  const parked = { ...draft, text: 'Fictional revised draft.' };
  saveWorkingDraft(storage, diary.header.vaultId, parked);
  assert.equal(loadWorkingDraft(storage, diary, id)?.text, parked.text);
  assert.equal(loadWorkingDraft(storage, diary, id)?.owner, undefined);
  removeWorkingDraft(storage, diary.header.vaultId, id);
  assert.equal(loadWorkingDraft(storage, diary, id), null);
});

test('a photo-only working draft survives reopening and is retired only by a matching revision', () => {
  const storage = memoryStorage();
  const diary = createVault(null, randomBytes);
  const id = newDraftId(randomBytes);
  const photo = { id: 'a'.repeat(64), mime: 'image/png', size: 69 } as const;
  const draft: WorkingDraft = { kind: 'write', id, entryId: id, parents: [], date: '2026-02-28', text: '', photo };
  saveWorkingDraft(storage, diary.header.vaultId, draft);
  assert.deepEqual(loadWorkingDraft(storage, diary, id)?.photo, photo);
  const content = { date: draft.date, text: '', deleted: false, updatedAt: '2026-02-28T12:00:00Z' };
  const other = append(diary, randomBytes, { ...content, photo: { ...photo, id: 'b'.repeat(64) } }, id);
  assert.deepEqual(loadWorkingDraft(storage, other, id)?.photo, photo);
  const saved = append(other, randomBytes, { ...content, photo }, id);
  assert.equal(loadWorkingDraft(storage, saved, id), null);
});

test('reopening after a committed edit cannot create a duplicate revision, and a newer pending edit remains recoverable', () => {
  const storage = memoryStorage();
  const base = append(createVault(null, randomBytes), randomBytes, {
    date: '2024-02-15', text: 'Fictional original.', deleted: false, updatedAt: '2024-02-15T12:00:00Z'
  });
  const first = base.revisions[0];
  const edit: WorkingDraft = {
    id: newDraftId(randomBytes), kind: 'edit', revisionId: first.id, entryId: first.entryId,
    parents: [first.id], date: '2024-02-16', text: 'Fictional edit.', tagsText: '读书，周末', favorite: true
  };
  saveWorkingDraft(storage, base.header.vaultId, edit);
  const saved = append(base, randomBytes, {
    date: edit.date, text: edit.text, deleted: false, updatedAt: '2024-02-16T12:00:00Z',
    tags: ['读书', '周末'], favorite: true
  }, edit.entryId, edit.parents);
  assert.deepEqual(loadWorkingDrafts(storage, saved), []);
  saveWorkingDraft(storage, base.header.vaultId, { ...edit, tagsText: '读书', favorite: false });
  assert.equal(loadWorkingDrafts(storage, saved)[0].tagsText, '读书');
  assert.equal(loadWorkingDrafts(storage, saved)[0].favorite, false);
});

test('a mood-only edit and a pending mood removal remain recoverable until committed', () => {
  const storage = memoryStorage();
  const body = { date: '2024-02-15', text: 'Fictional unchanged text.', deleted: false, updatedAt: '2024-02-15T12:00:00Z' };
  const base = append(createVault(null, randomBytes), randomBytes, { ...body, mood: 'calm' });
  const first = base.revisions[0];
  const edit: WorkingDraft = {
    id: newDraftId(randomBytes), kind: 'edit', revisionId: first.id, entryId: first.entryId,
    parents: [first.id], date: body.date, text: body.text, mood: 'tired'
  };
  saveWorkingDraft(storage, base.header.vaultId, edit);
  assert.equal(loadWorkingDrafts(storage, base)[0].mood, 'tired');
  const saved = append(base, randomBytes, { ...body, mood: 'tired' }, edit.entryId, edit.parents);
  assert.deepEqual(loadWorkingDrafts(storage, saved), []);
  const current = saved.revisions.at(-1)!;
  const clear = { ...edit, revisionId: current.id, parents: [current.id], mood: undefined };
  saveWorkingDraft(storage, saved.header.vaultId, clear);
  assert.equal(loadWorkingDrafts(storage, saved).length, 1);
  const cleared = append(saved, randomBytes, body, clear.entryId, clear.parents);
  assert.deepEqual(loadWorkingDrafts(storage, cleared), []);
});

test('a merge draft can leave an original version pending and include an incoming version', () => {
  const storage = memoryStorage();
  const content = { date: '2026-02-15', text: 'Fictional merge base.', updatedAt: '2026-02-15T12:00:00Z', deleted: false };
  const initial = append(createVault(null, randomBytes), randomBytes, content);
  const base = initial.revisions[0];
  const other = append(initial, randomBytes, { ...content, text: 'Fictional pending branch.' }, base.entryId);
  const diary = append(other, randomBytes, { ...content, text: 'Fictional incoming branch.' }, base.entryId);
  const draft: WorkingDraft = {
    kind: 'edit', id: newDraftId(randomBytes), entryId: base.entryId, revisionId: base.id,
    parents: [base.id, diary.revisions[2].id], originalParents: [base.id, other.revisions[1].id],
    date: content.date, text: content.text
  };
  saveWorkingDraft(storage, diary.header.vaultId, draft);
  assert.deepEqual(loadWorkingDraft(storage, diary, draft.id)?.parents, draft.parents);
  const committed = append(diary, randomBytes, content, draft.entryId, draft.parents);
  assert.equal(loadWorkingDraft(storage, committed, draft.id), null);
});

test('local templates preserve formatting and stale edits cannot replace a newer template', () => {
  const storage = memoryStorage();
  const original = { id: newDraftId(randomBytes), title: 'Fictional template', body: 'Morning\n\nEvening\n' };
  assert.deepEqual(loadWritingTemplates(storage), []);
  assert.deepEqual(changeWritingTemplate(storage, undefined, original), [original]);
  const updated = { ...original, title: 'Fictional updated template' };
  assert.deepEqual(changeWritingTemplate(storage, original, updated), [updated]);
  assert.throws(() => changeWritingTemplate(storage, original, null), /其他窗口更新/);
  assert.deepEqual(loadWritingTemplates(storage), [updated]);
  assert.deepEqual(changeWritingTemplate(storage, updated, null), []);
});

test('an untouched template is a recoverable draft and a manual save consumes it once', () => {
  const storage = memoryStorage();
  const blank = createVault(null, randomBytes);
  const id = newDraftId(randomBytes);
  const draft: WorkingDraft = {
    kind: 'write', id, entryId: id, parents: [], date: '2024-02-15', text: 'Fictional outline.\n', templateOnly: true
  };
  saveWorkingDraft(storage, blank.header.vaultId, draft);
  const restored = loadWorkingDrafts(storage, blank)[0];
  assert.equal(restored.kind === 'write' && restored.templateOnly, true);
  assert.equal(restored.text, draft.text);
  assert.equal(sharedBundle(blank).revisions.length, 0);
  const committed = append(blank, randomBytes, {
    date: draft.date, text: draft.text, updatedAt: '2024-02-15T12:00:00Z', deleted: false
  }, draft.entryId);
  assert.deepEqual(loadWorkingDrafts(storage, committed), []);
});
