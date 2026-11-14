import { AppLockChangedError, applyRevisionCommit, applyVaultRefresh, createGate, createRevision, createVault, entries, markdown, mergeBundles, sharedBundle, unlock, verifyGate, VaultMismatchError, type Bundle, type Content, type Gate, type Random, type Revision, type Store, type TagRenameCommit } from './core.ts';
import type { BackupPhoto } from './diary-backup.ts';

export async function loadCurrentVault(store: Store, known: Bundle): Promise<Bundle | null> {
  if (!store.loadChanged) return store.load();
  const latest = await store.loadChanged(known);
  if (!latest) return known;
  if ('missing' in latest) return null;
  return 'additions' in latest ? applyVaultRefresh(known, latest) : latest;
}

export class Session {
  private active = true;
  private authorizedGateSalt: string | null;
  private entryCache?: { revisions: Bundle['revisions']; entries: ReturnType<typeof entries> };
  private constructor(public bundle: Bundle, private store: Store, private random: Random) {
    this.authorizedGateSalt = bundle.gate?.salt ?? null;
  }
  static async create(password: string | null, store: Store, random: Random) {
    return new Session(await store.merge(createVault(password, random)), store, random);
  }
  // Load and refresh already validate the stored history at the storage boundary.
  static openStored(bundle: Bundle, password: string | null, store: Store, random: Random) {
    verifyGate(bundle.gate, password);
    return new Session(bundle, store, random);
  }
  static async open(bundle: Bundle, password: string | null, store: Store, random: Random, photos?: BackupPhoto[]) {
    const local = await store.load();
    const combined = mergeBundles(local, bundle);
    unlock(combined, password);
    const requestedGate = !bundle.gate && !combined.gate && password !== null ? createGate(password, random) : null;
    if (!local && requestedGate) combined.gate = requestedGate;
    let saved = combined;
    if (!local || combined.revisions.length !== local.revisions.length) {
      saved = await store.merge(combined, undefined, photos);
      unlock(saved, password);
    }
    const session = new Session(saved, store, random);
    if (!saved.gate && requestedGate) await session.changeGate(requestedGate, '');
    return session;
  }
  private requireUnlocked() {
    if (!this.active) throw new Error('日记本已锁定');
  }
  get entries() {
    this.requireUnlocked();
    if (this.entryCache?.revisions !== this.bundle.revisions) {
      this.entryCache = { revisions: this.bundle.revisions, entries: entries(this.bundle) };
    }
    return this.entryCache.entries;
  }
  async refresh(shouldApply?: () => boolean): Promise<boolean> {
    this.requireUnlocked();
    const known = this.bundle;
    const disk = await (this.store.loadChanged ? this.store.loadChanged(known) : this.store.load());
    this.requireUnlocked();
    if (shouldApply && !shouldApply()) return false;
    // A save or lock change may already have moved this session past the response.
    if (this.bundle !== known) return this.refresh(shouldApply);
    if (!disk && this.store.loadChanged) return false;
    if (!disk || 'missing' in disk) throw new Error('无法读取本机日记库');
    if ('additions' in disk) {
      this.bundle = applyVaultRefresh(known, disk);
    } else {
      this.bundle = mergeBundles(disk, this.bundle);
    }
    return true;
  }
  verifyPassword(password: string) {
    this.requireUnlocked();
    verifyGate(this.bundle.gate, password);
  }
  needsUnlock(gateSalt: string | null) {
    return gateSalt !== null && gateSalt !== this.authorizedGateSalt;
  }
  async changeGate(next: Gate | null, password: string) {
    this.verifyPassword(password);
    this.bundle = await this.store.updateGate({
      vaultId: this.bundle.header.vaultId, expected: this.bundle.gate ?? null, next
    }, password);
    this.authorizedGateSalt = this.bundle.gate?.salt ?? null;
  }
  async save(content: Content, id?: string, parents: string[] = []) {
    return this.appendRevision(content, id, parents, false);
  }
  async saveDraft(content: Content, id: string | undefined, parents: string[]) {
    return this.appendRevision(content, id, parents, true);
  }
  private async writeWithAppLock<T>(write: (expectedGateSalt: string | null) => Promise<T>): Promise<T> {
    this.requireUnlocked();
    const gateSalt = this.bundle.gate?.salt;
    const expectedGateSalt = this.authorizedGateSalt;
    try {
      return await write(expectedGateSalt);
    } catch (error) {
      if (error instanceof AppLockChangedError && this.authorizedGateSalt === expectedGateSalt && this.bundle.gate?.salt === gateSalt) {
        this.bundle = applyVaultRefresh(this.bundle, { additions: [], gate: error.gate });
      }
      throw error;
    }
  }
  async commitRevision(revision: Revision, reuseDraft = false, photoBytes?: Uint8Array) {
    this.requireUnlocked();
    const known = this.bundle;
    return this.writeWithAppLock(async expectedGateSalt => {
      const commit = { vaultId: known.header.vaultId, revision, reuseDraft, expectedGateSalt };
      if (this.store.commitRevision) {
        const result = await this.store.commitRevision(commit, known, photoBytes);
        this.bundle = this.bundle === known ? result.bundle : mergeBundles(result.bundle, this.bundle);
        return result.revision;
      }
      if (photoBytes) throw new Error('当前存储不支持保存照片');
      await this.refresh();
      const result = applyRevisionCommit(this.bundle, commit);
      this.bundle = result.bundle === this.bundle ? result.bundle : await this.store.merge(result.bundle);
      return result.revision;
    });
  }
  private async appendRevision(content: Content, id: string | undefined, parents: string[], reuseDraft: boolean) {
    return this.commitRevision(createRevision(this.random, content, id, parents), reuseDraft);
  }
  async import(incoming: Bundle) {
    this.requireUnlocked();
    const known = this.bundle;
    this.bundle = await this.store.merge(mergeBundles(known, sharedBundle(incoming)), known);
  }
  async acceptSync(known: Bundle, incoming: Bundle, photos?: BackupPhoto[]) {
    this.requireUnlocked();
    if (incoming.header.vaultId !== known.header.vaultId) throw new VaultMismatchError();
    if (incoming.revisions === known.revisions) return;
    if (!this.store.mergeSyncedRevisions) {
      if (photos?.length) throw new Error('当前存储不支持接收同步照片');
      return this.import(incoming);
    }
    // Delta replies share the original objects. Full replies can include distinct objects
    // under known IDs, so pass them through to the store's collision check as well.
    const knownById = new Map(known.revisions.map(revision => [revision.id, revision]));
    const received = incoming.revisions.filter(revision => knownById.get(revision.id) !== revision);
    if (!received.length) return;
    this.bundle = await this.writeWithAppLock(expected => this.store.mergeSyncedRevisions!(known, received, expected, photos));
  }
  async importBackup(incoming: Bundle, expectedHistory: string, photos?: BackupPhoto[]) {
    this.requireUnlocked();
    const expectedGateSalt = this.bundle.gate ? this.authorizedGateSalt : null;
    const { bundle, receipt } = await this.store.importBackup(incoming, expectedHistory, expectedGateSalt, photos);
    this.bundle = bundle;
    return receipt;
  }
  async importMarkdown(incoming: Bundle, selectedIds: readonly string[]) {
    const { bundle, added, skipped } = await this.writeWithAppLock(expected => this.store.importMarkdown(incoming, selectedIds, expected));
    this.bundle = bundle;
    return { added, skipped };
  }
  async renameTag(commit: TagRenameCommit) {
    const { bundle, applied } = await this.writeWithAppLock(expected => this.store.renameTag(commit, expected));
    this.bundle = bundle;
    return applied;
  }
  markdown() { this.requireUnlocked(); return markdown(this.bundle); }
  lock() { this.active = false; }
}
