import { append, createGate, createVault, entries, markdown, mergeBundles, unlock, type Bundle, type Content, type Random, type Store } from './core.ts';

export class Session {
  private active = true;
  private constructor(public bundle: Bundle, private store: Store, private random: Random) {}
  static async create(password: string, store: Store, random: Random) {
    return new Session(await store.merge(createVault(password, random)), store, random);
  }
  static async open(bundle: Bundle, password: string, store: Store, random: Random) {
    const combined = mergeBundles(await store.load(), bundle);
    unlock(combined, password);
    if (!combined.gate) combined.gate = createGate(password, random);
    return new Session(await store.merge(combined), store, random);
  }
  private requireUnlocked() {
    if (!this.active) throw new Error('日记本已锁定');
  }
  get entries() { this.requireUnlocked(); return entries(this.bundle); }
  async refresh() {
    this.requireUnlocked();
    const disk = await this.store.load();
    this.requireUnlocked();
    if (disk) this.bundle = mergeBundles(this.bundle, disk);
  }
  async save(content: Content, id?: string, parents: string[] = []) {
    await this.refresh();
    const next = append(this.bundle, this.random, content, id, parents);
    const r = next.revisions[next.revisions.length - 1];
    this.bundle = await this.store.merge(next);
    return r;
  }
  async import(incoming: Bundle) {
    this.requireUnlocked();
    this.bundle = await this.store.merge(mergeBundles(this.bundle, incoming));
  }
  markdown() { this.requireUnlocked(); return markdown(this.bundle); }
  lock() { this.active = false; }
}
