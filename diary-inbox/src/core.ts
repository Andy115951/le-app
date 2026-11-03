import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { gcm } from '@noble/ciphers/aes.js';
export const MAX_BYTES = 16 * 1024 * 1024;
export const MAX_REVISIONS = 20000;
export type Random = (length: number) => Uint8Array;
export type Content = { date: string; text: string; updatedAt: string; deleted: boolean };
export type Pairing = { url: string; token: string };
type Sealed = { nonce: string; ciphertext: string };

export type Gate = { salt: string; verifier: string };
export type Revision = { id: string; entryId: string; parents: string[]; content: Content };
export type Bundle = { format: 'diary-inbox'; header: { version: 2; vaultId: string }; revisions: Revision[]; gate?: Gate };
export type Entry = { id: string; heads: Revision[] };
export interface Store { load(): Promise<Bundle | null>; merge(bundle: Bundle): Promise<Bundle> }
const enc = new TextEncoder();
const hex = (s: unknown, length: number): s is string => typeof s === 'string' && s.length === length * 2 && /^[0-9a-f]+$/.test(s);
function assert(ok: unknown, message: string): asserts ok { if (!ok) throw new Error(message); }
export function needsPasswordSetup(bundle: Bundle | null) { return !bundle || !bundle.gate; }
function verifier(password: string, salt: string) { return bytesToHex(sha256(enc.encode(JSON.stringify(['diary-app-lock-v1', salt, password])))); }
export function createGate(password: string, random: Random): Gate {
  assert(password.length > 0, '请输入应用锁口令');
  const salt = bytesToHex(random(32));
  return { salt, verifier: verifier(password, salt) };
}
function validateContent(c: Content) {
  assert(c && validDate(c.date) && typeof c.text === 'string' && c.text.length <= 50000 && typeof c.deleted === 'boolean' && typeof c.updatedAt === 'string' && !Number.isNaN(Date.parse(c.updatedAt)), '日记内容格式错误');
}
export function validateBundle(value: unknown): Bundle {
  const b = value as Bundle;
  assert(b?.format === 'diary-inbox' && b.header?.version === 2 && hex(b.header.vaultId, 16), '不是受支持的日记备份');
  assert(Array.isArray(b.revisions) && b.revisions.length <= MAX_REVISIONS, '记录数量超出限制');
  const ids = new Map<string, Revision>();
  for (const r of b.revisions) {
    assert(r && hex(r.id, 16) && hex(r.entryId, 16), '记录编号错误');
    assert(Array.isArray(r.parents) && r.parents.length <= 64 && r.parents.every(p => hex(p, 16)), '记录版本错误');
    assert(!r.parents.includes(r.id) && new Set(r.parents).size === r.parents.length && !ids.has(r.id), '记录版本重复或循环');
    validateContent(r.content);
    ids.set(r.id, r);
  }
  const state = new Map<string, number>();
  for (const start of b.revisions) {
    const stack: [Revision, boolean][] = [[start, false]];
    while (stack.length) {
      const [r, leaving] = stack.pop()!;
      if (leaving) { state.set(r.id, 2); continue; }
      assert(state.get(r.id) !== 1, '记录版本存在循环');
      if (state.get(r.id) === 2) continue;
      state.set(r.id, 1); stack.push([r, true]);
      for (const p of r.parents) {
        const parent = ids.get(p);
        assert(parent && parent.entryId === r.entryId, '缺少前序版本');
        stack.push([parent, false]);
      }
    }
  }
  if (b.gate) assert(hex(b.gate.salt, 32) && hex(b.gate.verifier, 32), '应用锁设置无效');
  assert(enc.encode(JSON.stringify(b)).byteLength <= MAX_BYTES, '备份超过 16 MB 限制');
  return b;
}
export function parseBundle(text: string): Bundle {
  assert(text.length <= MAX_BYTES, '备份过大');
  return validateBundle(JSON.parse(text));
}
// App-lock settings stay on their device and are never exported or synced.
export function sharedBundle(bundle: Bundle): Bundle {
  return { format: bundle.format, header: bundle.header, revisions: bundle.revisions };
}
export function mergeBundles(local: Bundle | null, incoming: Bundle): Bundle {
  validateBundle(incoming);
  if (!local) return incoming;
  validateBundle(local);
  assert(local.header.vaultId === incoming.header.vaultId, '这是另一个日记本。请在空白设备导入同一本日记，不要分别创建。');
  const revisions = new Map(local.revisions.map(r => [r.id, r]));
  const identity = (r: Revision) => JSON.stringify([r.id, r.entryId, r.parents, r.content.date, r.content.text, r.content.updatedAt, r.content.deleted]);
  for (const r of incoming.revisions) {
    const prior = revisions.get(r.id);
    assert(!prior || identity(prior) === identity(r), '版本编号冲突，已停止导入');
    revisions.set(r.id, r);
  }
  return validateBundle({ ...local, ...(local.gate || incoming.gate ? { gate: local.gate ?? incoming.gate } : {}), revisions: [...revisions.values()].sort((a, b) => a.id.localeCompare(b.id)) });
}
export function createVault(password: string, random: Random): Bundle {
  const gate = createGate(password, random);
  return { format: 'diary-inbox', header: { version: 2, vaultId: bytesToHex(random(16)) }, revisions: [], gate };
}
export function unlock(bundle: Bundle, password: string): void {
  validateBundle(bundle);
  assert(password.length > 0, '请输入应用锁口令');
  assert(!bundle.gate || verifier(password, bundle.gate.salt) === bundle.gate.verifier, '应用锁口令不正确');
}
export function entries(bundle: Bundle): Entry[] {
  const revisions = bundle.revisions;
  const parents = new Set(revisions.flatMap(r => r.parents));
  const groups = new Map<string, Revision[]>();
  for (const r of revisions) if (!parents.has(r.id)) groups.set(r.entryId, [...(groups.get(r.entryId) ?? []), r]);
  return [...groups].map(([id, heads]) => ({ id, heads: heads.sort((a, b) => a.id.localeCompare(b.id)) }))
    .sort((a, b) => b.heads[0].content.date.localeCompare(a.heads[0].content.date) || a.id.localeCompare(b.id));
}
export function append(bundle: Bundle, random: Random, content: Content, entryId?: string, parents: string[] = []): Bundle {
  validateContent(content);
  const r = { id: bytesToHex(random(16)), entryId: entryId ?? bytesToHex(random(16)), parents: [...parents].sort(), content: { ...content } };
  return validateBundle({ ...bundle, revisions: [...bundle.revisions, r] });
}
export function markdown(bundle: Bundle) {
  return entries(bundle).flatMap(e => e.heads.filter(h => !h.content.deleted).map((h, i) => `# ${h.content.date}${e.heads.length > 1 ? ` (conflict ${i + 1})` : ''}\n\n${h.content.text}\n`)).join('\n---\n\n');
}
export async function exchange(pairing: Pairing, bundle: Bundle | null, random: Random): Promise<Bundle | null> {
  const requestId = bytesToHex(random(16));
  const res = await fetch(`${pairing.url}/sync`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(packTransport(pairing.token, { requestId, bundle: bundle ? sharedBundle(bundle) : null }, random, 'request'))
  });
  if (!res.ok) throw new Error('同步失败：检查电脑服务、同一 Wi-Fi、防火墙及配对码有效期');
  const text = await res.text();
  assert(text.length <= MAX_BYTES * 2 + 4096, '同步响应过大');
  const result = unpackTransport(pairing.token, JSON.parse(text), 'response') as { requestId: string; bundle: Bundle | null };
  assert(result.requestId === requestId, '同步响应不匹配');
  return result.bundle === null ? null : sharedBundle(validateBundle(result.bundle));
}

export function validDate(date: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(`${date}T00:00:00Z`)) && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
}
export function localDate(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}
function isHex(value: unknown, bytes?: number): value is string {
  return typeof value === 'string' && /^(?:[0-9a-f]{2})+$/.test(value) && (!bytes || value.length === bytes * 2);
}
const dec = new TextDecoder('utf-8', { fatal: true });
function seal(key: Uint8Array, bytes: Uint8Array, associated: Uint8Array, random: Random): Sealed {
  const nonce = random(12);
  return { nonce: bytesToHex(nonce), ciphertext: bytesToHex(gcm(key, nonce, associated).encrypt(bytes)) };
}
function open(key: Uint8Array, s: Sealed, associated: Uint8Array): Uint8Array {
  return gcm(key, hexToBytes(s.nonce), associated).decrypt(hexToBytes(s.ciphertext));
}
export function parsePairing(text: string): Pairing {
  const p = JSON.parse(text) as Pairing;
  const url = new URL(p.url);
  const octets = url.hostname.split('.').map(Number);
  assert(octets.length === 4 && octets.every(n => Number.isInteger(n) && n >= 0 && n <= 255) &&
    (octets[0] === 10 || octets[0] === 192 && octets[1] === 168 || octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31 || url.hostname === '127.0.0.1'), '只允许局域网 IPv4 地址');
  assert(url.protocol === 'http:' && url.pathname === '/' && !url.username && !url.password && !url.search && !url.hash && isHex(p.token, 32), '配对信息无效');
  return { url: url.origin, token: p.token };
}
export function packTransport(token: string, payload: unknown, random: Random, direction: 'request' | 'response'): Sealed {
  return seal(hexToBytes(token), enc.encode(JSON.stringify(payload)), enc.encode(`diary-pair-v1-${direction}`), random);
}
export function unpackTransport(token: string, payload: unknown, direction: 'request' | 'response'): unknown {
  const s = payload as Sealed;
  assert(s && isHex(s.nonce, 12) && isHex(s.ciphertext) && s.ciphertext.length >= 32 && s.ciphertext.length <= MAX_BYTES * 2 + 4096, '同步消息格式错误');
  return JSON.parse(dec.decode(open(hexToBytes(token), s, enc.encode(`diary-pair-v1-${direction}`))));
}
