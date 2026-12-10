import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';

const [targetArg, previousArg] = process.argv.slice(2);
if (!targetArg || !previousArg) throw new Error('Missing profile path.');
const target = path.resolve(targetArg);
const previous = path.resolve(previousArg);

if (target.toLowerCase() !== previous.toLowerCase() && !existsSync(target) && existsSync(previous)) {
  mkdirSync(path.dirname(target), { recursive: true });
  const staging = mkdtempSync(path.join(path.dirname(target), '.spikergpt-profile-'));
  try {
    const excluded = new Set(['control-api', 'singletonlock', 'singletoncookie', 'singletonsocket']);
    for (const name of readdirSync(previous)) {
      if (excluded.has(name.toLowerCase())) continue;
      cpSync(path.join(previous, name), path.join(staging, name), { recursive: true, errorOnExist: true, force: false });
    }
    // The final path appears only after the profile has been completely copied.
    // Another launcher that already created it keeps its copy.
    if (!existsSync(target)) {
      try { renameSync(staging, target); }
      catch (error) { if (!existsSync(target)) throw error; }
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
