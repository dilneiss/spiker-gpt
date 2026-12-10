/**
 * Bundle the pinned tunnel-client release for one explicit packaging target.
 *
 * The release is pinned by version + SHA-256 in packaging-versions.mjs. Packaging stages
 * platform/arch-specific resources under resources/packaging; a host-target invocation also
 * mirrors the same verified files to resources/tunnel for development runs.
 */

import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, cp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';
import { TUNNEL_CLIENT } from './packaging-versions.mjs';
import { parseTarget, PLATFORM_INFO } from './packaging-targets.mjs';
import { fetchWithRetry } from './fetch-retry.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stagingRoot = path.join(root, 'resources', 'packaging', 'tunnel');
const devOutDir = path.join(root, 'resources', 'tunnel');
const cacheDir = path.join(root, 'node_modules', '.cache', 'tunnel-client');
const say = (message) => process.stdout.write(`${message}\n`);

async function download(url, target) {
  if (existsSync(target)) return;
  const result = await fetchWithRetry(url, { headers: { 'user-agent': 'spikergpt-build' } },
    { consume: async response => Buffer.from(await response.arrayBuffer()) });
  if (!Buffer.isBuffer(result)) throw new Error(`${url} -> HTTP ${result.status}`);
  const temporary = target + '.' + randomUUID() + '.part';
  try {
    await writeFile(temporary, result);
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function extractZip(zipPath, outDir) {
  if (process.platform === 'win32') {
    // Some Windows 10 installations have no tar.exe. The ZIP's hash is verified before extraction.
    const entries = unzipSync(await readFile(zipPath), { filter: entry => !entry.name.endsWith('/') });
    for (const [name, bytes] of Object.entries(entries)) {
      const relative = path.win32.normalize(name);
      if (path.win32.isAbsolute(relative) || relative === '..' || relative.startsWith('..\\') || relative.includes(':')) {
        throw new Error(`Unsafe tunnel archive path: ${name}`);
      }
      const destination = path.join(outDir, relative);
      await mkdir(path.dirname(destination), { recursive: true });
      await writeFile(destination, bytes);
    }
  } else {
    execFileSync('unzip', ['-q', '-o', zipPath, '-d', outDir], { stdio: 'inherit' });
  }
}

async function flattenSingleDirectory(outDir) {
  const entries = await readdir(outDir, { withFileTypes: true });
  if (entries.length !== 1 || !entries[0].isDirectory()) return;
  const inner = path.join(outDir, entries[0].name);
  for (const name of await readdir(inner)) await rename(path.join(inner, name), path.join(outDir, name));
  await rm(inner, { recursive: true, force: true });
}

async function main() {
  const { platform, arch } = parseTarget();
  const target = TUNNEL_CLIENT.targets[platform]?.[arch];
  if (!target) throw new Error(`No tunnel-client pin for ${platform}-${arch}`);

  const tag = TUNNEL_CLIENT.version;
  const upstreamOs = PLATFORM_INFO[platform].upstreamOs;
  const assetName = `tunnel-client-${tag}-${upstreamOs}-${target.upstreamArch}.zip`;
  const outDir = path.join(stagingRoot, platform, arch);
  const stamp = path.join(outDir, 'VERSION');
  if (process.argv.includes('--if-missing') && platform === process.platform && arch === process.arch) {
    const suffix = PLATFORM_INFO[platform].executableSuffix;
    const installed = await readFile(path.join(devOutDir, 'VERSION'), 'utf8').catch(() => '');
    if (installed.trim() === tag && ['tunnel-client', 'cloudflared'].every(name => existsSync(path.join(devOutDir, name + suffix)))) {
      say(`tunnel-client ${tag} is ready in resources/tunnel`);
      return;
    }
  }

  await mkdir(cacheDir, { recursive: true });
  const bundled = path.join(root, 'resources', 'tunnel-archives', assetName);
  const zipPath = existsSync(bundled) ? bundled : path.join(cacheDir, assetName);
  const url = `https://github.com/openai/tunnel-client/releases/download/${tag}/${assetName}`;
  await download(url, zipPath);

  const actual = createHash('sha256').update(await readFile(zipPath)).digest('hex');
  if (actual !== target.sha256) {
    if (zipPath !== bundled) await rm(zipPath, { force: true });
    throw new Error(`Checksum mismatch for ${assetName}\n  expected ${target.sha256}\n  got      ${actual}`);
  }
  say(`tunnel-client ${tag} ${platform}-${arch} checksum ok (${actual.slice(0, 16)}...)`);

  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  await extractZip(zipPath, outDir);
  await flattenSingleDirectory(outDir);

  const suffix = PLATFORM_INFO[platform].executableSuffix;
  const tunnelExecutable = path.join(outDir, `tunnel-client${suffix}`);
  const cloudflaredExecutable = path.join(outDir, `cloudflared${suffix}`);
  if (!existsSync(tunnelExecutable)) throw new Error(`${path.basename(tunnelExecutable)} was not in ${assetName}`);
  if (!existsSync(cloudflaredExecutable)) throw new Error(`${path.basename(cloudflaredExecutable)} was not in ${assetName}`);
  if (platform !== 'win32') {
    await chmod(tunnelExecutable, 0o755);
    await chmod(cloudflaredExecutable, 0o755);
  }
  await writeFile(stamp, `${tag}\n`, 'utf8');
  say(`tunnel-client ${tag} ${platform}-${arch} staged`);

  if (platform === process.platform && arch === process.arch) {
    await rm(devOutDir, { recursive: true, force: true });
    await cp(outDir, devOutDir, { recursive: true });
    say(`resources/tunnel mirrors ${platform}-${arch} for development`);
  }
}

main().catch((err) => {
  process.stderr.write(`\nCould not bundle tunnel-client: ${err.message}\n`);
  process.exit(1);
});
