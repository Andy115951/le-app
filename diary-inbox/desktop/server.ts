import { createServer, type IncomingMessage } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { networkInterfaces } from 'node:os';
import { AppLockChangedError, MAX_REVISIONS, MAX_SYNC_MESSAGE, RevisionCollisionError, VaultCapacityError, VaultMismatchError, sharedBundle, parseBundle, validateBundle, packTransport, unpackTransport, parseRevisionIds, requireCurrentAppLock,
  type Bundle, type GateChange, type Revision, type RevisionCommit } from '../src/core.ts';
import type { DesktopStore } from './storage.ts';
import { MAX_BACKUP_BYTES, serializeDiaryBackup } from '../src/diary-backup.ts';
import { decodePhoto, encodePhoto, MAX_PHOTO_STORAGE_BYTES, samePhoto, validPhotoReference } from '../src/photo-storage.ts';

export function createDiaryServer(store: DesktopStore, webRoot: string, { lan = false } = {}) {
  const session = randomBytes(32).toString('hex');
  let pairing: { id: string; token: string; expires: number; staged: Map<string, ReturnType<typeof decodePhoto>>; stagedBytes: number } | null = null;
  let pairTimer: ReturnType<typeof setTimeout> | undefined;
  const seen = new Set<string>();
  const failures = new Map<string, { count: number; since: number }>();
  const equal = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const local = (req: IncomingMessage) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');
  const read = async (req: IncomingMessage, limit = MAX_SYNC_MESSAGE) => {
    let size = 0;
    const chunks: Buffer[] = [];
    if (Number(req.headers['content-length']) > limit) throw new Error('请求过大');
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw new Error('请求过大');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  };
  const root = resolve(webRoot);
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'");
    const reply = (status: number, data: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data)); };
    try {
      const { pathname: path, searchParams } = new URL(req.url ?? '/', 'http://localhost');
      const expectedHost = `127.0.0.1:${(server.address() as { port: number }).port}`;
      const trustedHost = req.headers.host === expectedHost;
      if (path === '/sync') {
        // Native clients do not send Origin. Never expose the LAN endpoint to browser scripts.
        if (!lan || req.headers.origin || req.method !== 'POST') return reply(403, { error: '仅接受已配对设备' });
        const address = req.socket.remoteAddress ?? '';
        const attempts = failures.get(address);
        if (attempts && Date.now() - attempts.since < 60000 && attempts.count >= 10) return reply(429, { error: '请稍后重试' });
        const badPair = () => {
          if (failures.size > 1024) failures.clear();
          failures.set(address, { count: attempts && Date.now() - attempts.since < 60000 ? attempts.count + 1 : 1, since: attempts?.since && Date.now() - attempts.since < 60000 ? attempts.since : Date.now() });
          return reply(401, { error: '配对码失效，请在电脑重新开启配对' });
        };
        const activePair = pairing;
        if (!activePair || activePair.expires <= Date.now()) return badPair();
        let payload: { requestId: string } & (
          { kind: 'manifest'; vaultId: string; ids: string; digest?: string; digestVersion?: 2; photoSync?: true } |
          { kind: 'delta'; vaultId: string; ids: string; revisions: Revision[]; digest: string; digestVersion?: 2; photoSync?: true } |
          { kind: 'photo-put'; vaultId: string; reference: unknown; data: unknown } |
          { kind: 'photo-get'; vaultId: string; id: string } |
          { kind?: undefined; bundle: Bundle | null; reply?: 'missing'; photoSync?: true });
        try {
          const envelope = JSON.parse(await read(req));
          if (pairing !== activePair || activePair.expires <= Date.now()) return badPair();
          payload = unpackTransport(activePair.token, envelope, 'request') as typeof payload;
          if (typeof payload.requestId !== 'string' || !/^[a-f0-9]{32}$/.test(payload.requestId)) return badPair();
          // Android's HTTP client can replay the same POST after a dropped connection.
          // Reject it without invalidating the pairing. A manual retry uses a fresh ID.
          if (seen.has(payload.requestId)) return reply(425, { error: '同步请求已处理，请重试同步' });
          if (seen.size > 2 * MAX_REVISIONS + 1000) return badPair();
          seen.add(payload.requestId);
        } catch { return badPair(); }
        const respond = (data: object) => reply(200, packTransport(activePair.token, { requestId: payload.requestId, ...data },
          randomBytes, 'response'));
        try {
          if (payload.kind === 'photo-put' || payload.kind === 'photo-get') {
            if (typeof payload.vaultId !== 'string' || !/^[a-f0-9]{32}$/.test(payload.vaultId)) throw new Error('日记本编号无效');
            const current = await store.load();
            if (current && current.header.vaultId !== payload.vaultId) throw new VaultMismatchError();
            if (pairing !== activePair || activePair.expires <= Date.now()) return badPair();
            if (payload.kind === 'photo-get') {
              if (!current || typeof payload.id !== 'string' || !store.hasPhotoReference(payload.id)) {
                throw new Error('缺少日记照片');
              }
              const photo = await store.photos.load(payload.id);
              if (!photo) throw new Error('缺少日记照片');
              if (pairing !== activePair || activePair.expires <= Date.now()) return badPair();
              return respond(encodePhoto(photo));
            }
            if (!validPhotoReference(payload.reference)) throw new Error('照片引用格式错误');
            const key = `${payload.vaultId}:${payload.reference.id}`;
            const staged = activePair.staged.get(key);
            if (!staged && activePair.stagedBytes + payload.reference.size > MAX_PHOTO_STORAGE_BYTES) {
              throw new Error('照片同步超过容量上限');
            }
            const photo = decodePhoto(payload.data, payload.reference);
            if (staged && !samePhoto(staged.photo, photo.photo)) throw new Error('照片内容冲突');
            activePair.staged.set(key, photo);
            if (!staged) activePair.stagedBytes += photo.photo.size;
            return respond({ ok: true });
          }
          if (payload.photoSync !== true && store.hasPhotoReference()) {
            return reply(412, { error: '照片同步需要更新两端' });
          }
          if (pairing !== activePair || activePair.expires <= Date.now()) return badPair();
          if (payload.kind === 'manifest' || payload.kind === 'delta') {
            if (typeof payload.vaultId !== 'string' || !/^[a-f0-9]{32}$/.test(payload.vaultId)) throw new Error('日记本编号无效');
            if (payload.digestVersion !== undefined && payload.digestVersion !== 2) throw new Error('同步校验格式错误');
            if (payload.kind === 'manifest') {
              const needed = store.syncManifest(payload.vaultId, payload.ids);
              if (!needed && typeof payload.digest === 'string') {
                return respond({ missing: store.receiveDelta(payload.vaultId, payload.ids, [], payload.digest, payload.digestVersion) });
              }
              return respond({ needed });
            }
            const staged = new Map<string, ReturnType<typeof decodePhoto>>();
            if (payload.photoSync && Array.isArray(payload.revisions)) for (const revision of payload.revisions) {
              const id = revision?.content?.photo?.id;
              if (typeof id !== 'string') continue;
              const photo = activePair.staged.get(`${payload.vaultId}:${id}`);
              if (photo) staged.set(id, photo);
            }
            const missing = store.receiveDelta(payload.vaultId, payload.ids, payload.revisions, payload.digest, payload.digestVersion, staged);
            for (const [id, photo] of staged) {
              activePair.staged.delete(`${payload.vaultId}:${id}`);
              activePair.stagedBytes -= photo.photo.size;
            }
            return respond({ missing });
          }
          const incoming = payload.bundle === null ? null : sharedBundle(validateBundle(payload.bundle));
          const result = incoming ? await store.receive(incoming) : await store.load();
          if (incoming && result && payload.reply === 'missing') {
            const known = new Set(incoming.revisions.map(revision => revision.id));
            return respond({ missing: result.revisions.filter(revision => !known.has(revision.id)) });
          }
          return respond({ bundle: result ? sharedBundle(result) : null });
        } catch (error) {
          if (error instanceof VaultMismatchError) return reply(409, { error: error.message });
          if (error instanceof RevisionCollisionError) return reply(422, { error: error.message });
          throw error;
        }
      }
      // All UI and local APIs require both loopback and an exact Host header (DNS rebinding defense).
      if (!local(req) || !trustedHost) return reply(403, { error: '请在本机打开 127.0.0.1 地址' });
      const origin = req.headers.origin;
      if (origin && origin !== `http://${expectedHost}`) return reply(403, { error: '来源不受信任' });
      if (path === '/api/session' && req.method === 'GET') return reply(200, { session });
      if (path.startsWith('/api/')) {
        if (!equal(req.headers['x-diary-session']?.toString() ?? '', session)) return reply(401, { error: '请刷新本机页面' });
        if (path === '/api/store' && req.method === 'GET') return reply(200, await store.load());
        if (path === '/api/store' && req.method === 'POST') return reply(200, await store.merge(parseBundle(await read(req))));
        if (path === '/api/editor-photo' && req.method === 'POST') {
          const { vaultId, expectedGateSalt, reference, data } = JSON.parse(await read(req));
          if (!validPhotoReference(reference)) throw new Error('照片引用格式错误');
          return reply(200, await store.saveEditorPhoto(vaultId, expectedGateSalt, decodePhoto(data, reference)));
        }
        if (path === '/api/editor-photo/read' && req.method === 'POST') {
          const { vaultId, expectedGateSalt, reference } = JSON.parse(await read(req));
          const current = await store.load();
          if (!current || current.header.vaultId !== vaultId || !validPhotoReference(reference)) {
            throw new Error('照片引用格式错误');
          }
          requireCurrentAppLock(current.gate, expectedGateSalt);
          const photo = await store.photos.load(reference.id);
          if (!photo || !samePhoto(photo, reference)) return reply(404, { error: '找不到这张照片' });
          return reply(200, encodePhoto(photo));
        }
        if (path === '/api/backup-restore' && req.method === 'POST') {
          const { bundle, photos } = JSON.parse(await read(req, MAX_BACKUP_BYTES));
          if (!Array.isArray(photos)) throw new Error('备份中的照片数据不完整');
          return reply(200, await store.merge(validateBundle(bundle), undefined, photos));
        }
        if (path === '/api/backup-export' && req.method === 'POST') {
          const { vaultId, revisions, expectedGateSalt } = JSON.parse(await read(req));
          const before = await store.load();
          if (!before || before.header.vaultId !== vaultId) throw new Error('本机日记本已变化');
          requireCurrentAppLock(before.gate, expectedGateSalt);
          const ids = parseRevisionIds(revisions);
          const selected = { ...before, revisions: before.revisions.filter(revision => ids.has(revision.id)) };
          if (selected.revisions.length !== ids.size) throw new Error('已载入的备份版本不可用');
          validateBundle(selected);
          return reply(200, { text: await serializeDiaryBackup(selected, store.photos.load) });
        }
        if (path === '/api/store/refresh' && req.method === 'POST') {
          return reply(200, store.loadForClient(JSON.parse(await read(req))));
        }
        if (path === '/api/backup-import' && req.method === 'POST') {
          const { incoming, expectedHistory, expectedGateSalt, photos } = JSON.parse(await read(req, MAX_BACKUP_BYTES));
          return reply(200, await store.importBackup(validateBundle(incoming), expectedHistory, expectedGateSalt, photos));
        }
        if (path === '/api/markdown-import' && req.method === 'POST') {
          const { selectedIds, expectedGateSalt, ...bundle } = JSON.parse(await read(req));
          if (expectedGateSalt === undefined) return reply(400, { error: '请刷新页面后再导入' });
          return reply(200, await store.importMarkdown(validateBundle(bundle), selectedIds, expectedGateSalt));
        }
        if (path === '/api/tag-rename' && req.method === 'POST') {
          const { expectedGateSalt, ...commit } = JSON.parse(await read(req));
          return reply(200, await store.renameTag(commit, expectedGateSalt));
        }
        if (path === '/api/revision' && req.method === 'POST') {
          const commit = JSON.parse(await read(req)) as RevisionCommit & { knownHistory?: unknown };
          if (commit?.expectedGateSalt === undefined) return reply(400, { error: '请刷新页面后再保存' });
          return reply(200, await store.commitRevisionForClient(commit, commit?.knownHistory));
        }
        if (path === '/api/sync-status' && req.method === 'GET') return reply(200, store.syncStatus());
        if (path === '/api/lock' && req.method === 'PUT') {
          const { change, password } = JSON.parse(await read(req)) as { change?: GateChange; password?: string };
          if (!change || typeof password !== 'string' || change.next?.recoveryId !== undefined) {
            return reply(400, { error: '应用锁设置无效' });
          }
          try { return reply(200, await store.updateGate(change, password)); }
          catch (error) {
            if (error instanceof VaultCapacityError) throw error;
            return reply(400, { error: '无法更新应用锁，请检查当前口令并重新打开应用' });
          }
        }
        if (path === '/api/pair' && req.method === 'POST') {
          if (!lan) return reply(403, { error: '请先以局域网模式启动电脑端' });
          const next = { id: randomBytes(16).toString('hex'), token: randomBytes(32).toString('hex'), expires: Date.now() + 5 * 60000,
            staged: new Map<string, ReturnType<typeof decodePhoto>>(), stagedBytes: 0 };
          pairing?.staged.clear();
          pairing = next;
          clearTimeout(pairTimer);
          pairTimer = setTimeout(() => { pairing = null; }, 5 * 60000).unref();
          seen.clear();
          const urls = Object.values(networkInterfaces()).flatMap(list => list ?? []).filter(i => i.family === 'IPv4' && !i.internal).map(i => `http://${i.address}:${(server.address() as { port: number }).port}`);
          return reply(200, { id: next.id, token: next.token, expires: next.expires, urls, photoSync: true });
        }
        if (path === '/api/pair' && req.method === 'GET') {
          return reply(200, { lan, id: pairing && pairing.expires > Date.now() ? pairing.id : null });
        }
        if (path === '/api/pair' && req.method === 'DELETE') {
          const id = searchParams.get('id');
          if (id !== null && id !== pairing?.id) return reply(200, { ok: false });
          pairing?.staged.clear();
          pairing = null;
          clearTimeout(pairTimer);
          return reply(200, { ok: true });
        }
        return reply(404, { error: '接口不存在' });
      }
      if (req.method !== 'GET') return reply(405, { error: '方法不受支持' });
      const file = resolve(root, `.${decodeURIComponent(path === '/' ? '/index.html' : path)}`);
      if (!file.startsWith(root + sep)) return reply(403, { error: '路径不受支持' });
      const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.ico': 'image/x-icon', '.json': 'application/json' };
      const data = await readFile(file);
      res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' }); res.end(data);
    } catch (error) {
      if (error instanceof AppLockChangedError) return reply(409, { code: 'app-lock-changed', gate: error.gate, error: error.message });
      if (error instanceof VaultCapacityError) return reply(413, { capacity: error.limit, error: error.message });
      reply(400, { error: '操作失败：检查备份格式、日记本是否一致及容量限制' });
    }
  });
  server.on('close', () => { clearTimeout(pairTimer); pairing = null; });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  return server;
}
