import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const version = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version;
const runtimeVersion = '22.23.4';
const runtimeName = `node-v${runtimeVersion}-win-x64`;
const runtimeHash = 'cbc74b5e0982c9dbb41525fd8fb5dcd32fbee237863f7829072f4639a1ce5f20';
const cache = join(root, 'artifacts', 'windows-cache');
const output = join(root, 'artifacts', 'windows');
const name = `Diary-Inbox-${version}-win-x64`;
const stage = join(output, name);
const archive = join(output, `${name}.zip`);
await mkdir(cache, { recursive: true });
await mkdir(output, { recursive: true });

function command(program, args, cwd) {
  const result = spawnSync(program, args, { cwd, stdio: 'inherit' });
  if (result.error || result.status !== 0) throw new Error(`${program} failed: ${result.error?.message ?? result.status}`);
}
const psQuote = value => `'${value.replaceAll("'", "''")}'`;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const runtimeZip = join(cache, `${runtimeName}.zip`);
try { await stat(runtimeZip); } catch {
  const response = await fetch(`https://nodejs.org/dist/v${runtimeVersion}/${runtimeName}.zip`, { signal: AbortSignal.timeout(180000) });
  if (!response.ok) throw new Error(`Official runtime download failed: ${response.status}`);
  await writeFile(`${runtimeZip}.download`, new Uint8Array(await response.arrayBuffer()));
  await cp(`${runtimeZip}.download`, runtimeZip);
  await rm(`${runtimeZip}.download`);
}
if (sha256(await readFile(runtimeZip)) !== runtimeHash) throw new Error('Official Windows runtime SHA-256 mismatch; remove the cached ZIP before retrying.');
console.log('Official Windows x64 runtime checksum verified.');

const extracted = join(cache, 'extracted');
await rm(extracted, { recursive: true, force: true });
await mkdir(extracted, { recursive: true });
if (process.platform === 'win32') {
  command('powershell.exe', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath ${psQuote(runtimeZip)} -DestinationPath ${psQuote(extracted)} -Force`]);
} else {
  command('unzip', ['-q', runtimeZip, '-d', extracted]);
}
const binary = await readFile(join(extracted, runtimeName, 'node.exe'));
const pe = binary.readUInt32LE(0x3c);
if (binary.toString('ascii', 0, 2) !== 'MZ' || binary.toString('ascii', pe, pe + 4) !== 'PE\0\0' || binary.readUInt16LE(pe + 4) !== 0x8664) throw new Error('Runtime is not a Windows x64 executable.');

await rm(stage, { recursive: true, force: true });
await mkdir(join(stage, 'runtime'), { recursive: true });
await mkdir(join(stage, 'app', 'desktop'), { recursive: true });
await mkdir(join(stage, 'app', 'src'), { recursive: true });
await cp(join(extracted, runtimeName, 'node.exe'), join(stage, 'runtime', 'node.exe'));
await cp(join(extracted, runtimeName, 'LICENSE'), join(stage, 'runtime', 'LICENSE'));
await cp(join(root, 'dist'), join(stage, 'app', 'dist'), { recursive: true });
await cp(join(stage, 'app', 'dist', 'favicon.ico'), join(stage, 'Diary-Inbox.ico'));

const rewriteImports = context => source => ts.visitNode(source, function visit(node) {
  if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text.startsWith('.') && node.moduleSpecifier.text.endsWith('.ts')) {
    return ts.factory.updateImportDeclaration(node, node.modifiers, node.importClause, ts.factory.createStringLiteral(node.moduleSpecifier.text.slice(0, -3) + '.js'), node.attributes);
  }
  return ts.visitEachChild(node, visit, context);
});
for (const file of [
  'desktop/main.ts', 'desktop/browser.ts', 'desktop/server.ts', 'desktop/storage.ts',
  'src/core.ts', 'src/sqlite-vault.ts', 'src/photo-storage.ts', 'src/diary-backup.ts', 'src/markdown-import.ts', 'src/markdown-format.ts'
]) {
  const result = ts.transpileModule(await readFile(join(root, file), 'utf8'), {
    fileName: file, reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    transformers: { before: [rewriteImports] }
  });
  const errors = result.diagnostics?.filter(d => d.category === ts.DiagnosticCategory.Error) ?? [];
  if (errors.length) throw new Error(errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')).join('\n'));
  await writeFile(join(stage, 'app', file.replace(/\.ts$/, '.js')), result.outputText);
}
await writeFile(join(stage, 'app', 'package.json'), JSON.stringify({ name: 'diary-inbox-portable', version, private: true, type: 'module', license: 'MIT' }, null, 2) + '\n');
for (const pkg of ['ciphers', 'hashes']) {
  await cp(join(root, 'node_modules', '@noble', pkg), join(stage, 'app', 'node_modules', '@noble', pkg), {
    recursive: true,
    filter: async path => (await stat(path)).isDirectory() || /(?:\.js|package\.json|LICENSE)$/.test(path)
  });
}
await mkdir(join(stage, 'app', 'node_modules', 'base64-js'), { recursive: true });
for (const file of ['index.js', 'package.json', 'LICENSE']) await cp(join(root, 'node_modules', 'base64-js', file),
  join(stage, 'app', 'node_modules', 'base64-js', file));
for (const doc of ['WINDOWS.md', 'WINDOWS.zh-CN.md']) await cp(join(root, 'desktop', doc), join(stage, doc));
function launcher(lan) {
  return [
    '@echo off', 'setlocal', 'title Diary Inbox',
    'if not exist "%~dp0runtime\\node.exe" (', '  echo Extract the entire ZIP before running this launcher.', '  pause', '  exit /b 1', ')',
    'echo Diary Inbox - keep this window open while using the diary.',
    `"%~dp0runtime\\node.exe" --disable-warning=ExperimentalWarning "%~dp0app\\desktop\\main.js" --open${lan ? ' --lan' : ''}`,
    'if errorlevel 1 pause', 'endlocal', ''
  ].join('\r\n');
}
await writeFile(join(stage, 'Start-Diary.cmd'), launcher(false));
await writeFile(join(stage, 'Start-Phone-Sync.cmd'), launcher(true));

// Execute the actual compiled backend using host Node and an isolated memory DB.
// Windows binaries cannot be executed by this check on another operating system.
const { DesktopStore } = await import(pathToFileURL(join(stage, 'app', 'desktop', 'storage.js')));
const { createDiaryServer } = await import(pathToFileURL(join(stage, 'app', 'desktop', 'server.js')));
const core = await import(pathToFileURL(join(stage, 'app', 'src', 'core.js')));
const store = new DesktopStore(':memory:');
const server = createDiaryServer(store, join(stage, 'app', 'dist'));
try {
  await new Promise((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const page = await fetch(origin);
  const html = await page.text();
  if (!page.ok || !html.includes('<html')) throw new Error('Packaged interface did not load.');
  const asset = html.match(/<script[^>]+src="([^"]+)"/);
  if (!asset || !(await fetch(new URL(asset[1], origin))).ok) throw new Error('Packaged browser assets did not load.');
  const favicon = await fetch(`${origin}/favicon.ico`);
  if (!favicon.ok || !html.includes('href="/favicon.ico"') ||
      !Buffer.from(await favicon.arrayBuffer()).equals(await readFile(join(stage, 'Diary-Inbox.ico')))) {
    throw new Error('Packaged diary icon did not load.');
  }
  if ((await fetch(`${origin}/api/store`)).status !== 401) throw new Error('Anonymous local API access was not denied.');
  const { session } = await (await fetch(`${origin}/api/session`)).json();
  const random = n => new Uint8Array(randomBytes(n));
  const diary = core.append(core.createVault('1', random), random, { date: '2026-01-15', text: 'Fictional Windows package smoke test.', updatedAt: '2026-01-15T12:00:00.000Z', deleted: false });
  const saved = await fetch(`${origin}/api/store`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Diary-Session': session }, body: JSON.stringify(diary) });
  if (!saved.ok || (await store.load()).revisions.length !== 1) throw new Error('Packaged SQLite write failed.');
  console.log(`Compiled package smoke test passed on ${process.platform}; no real diary files accessed.`);
} finally {
  server.closeAllConnections();
  await new Promise(done => server.close(done));
  store.close();
}
async function auditDirectory(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (/^(?:\.env.*|\.git|\.vercel|backups|exports|local-data)$|\.(?:sqlite(?:-.*)?|db|diary|pem|key|p12|pfx|keystore|jks|log)$/i.test(entry.name)) throw new Error(`Private-data file type found in package: ${entry.name}`);
    if (entry.isDirectory()) await auditDirectory(join(dir, entry.name));
  }
}
await auditDirectory(stage);
await writeFile(join(stage, 'BUILD-INFO.json'), JSON.stringify({ applicationVersion: version, architecture: 'win-x64', runtimeVersion, runtimeArchiveSha256: runtimeHash, backendSmokeTest: { hostPlatform: process.platform, passed: true }, windowsNativeTest: 'not performed' }, null, 2) + '\n');
await rm(archive, { force: true });
if (process.platform === 'win32') {
  command('powershell.exe', ['-NoProfile', '-Command', `Compress-Archive -LiteralPath ${psQuote(stage)} -DestinationPath ${psQuote(archive)} -Force`]);
} else {
  command('zip', ['-qr', archive, name], output);
}
await writeFile(`${archive}.sha256`, `${sha256(await readFile(archive))}  ${name}.zip\n`);
console.log(`Created artifacts/windows/${name}.zip`);
