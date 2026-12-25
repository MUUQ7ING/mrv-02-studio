#!/usr/bin/env node
/**
 * Pre-packaging stage script for MRV-02 Desktop Installer:
 * 1. Builds web/dist (if missing or --build-web is passed).
 * 2. Pre-compiles Remotion template into minified static JS (~3-4 MB compressed, 0 node_modules).
 * 3. Stages a clean, privacy-safe whitelist into desktop/staged-backend/ for Electron extraResources bundling.
 */

import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(__dirname, '..');
const repoRoot = resolve(desktopDir, '..');

const forceBuild = process.argv.includes('--full') || process.argv.includes('--build-web');
const skipPrebundle = process.argv.includes('--skip-prebundle');
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';

// 1. Ensure web/dist exists
const webDist = join(repoRoot, 'web', 'dist');
if (forceBuild || !existsSync(join(webDist, 'index.html'))) {
  console.log('[MRV-02 Desktop] Building web frontend (web/dist)...');
  execFileSync(npmCmd, ['--prefix', join(repoRoot, 'web'), 'run', 'build'], { stdio: 'inherit' });
}

// 2. Ensure prebuilt-remotion-bundle exists
const prebuiltDir = join(desktopDir, 'prebuilt-remotion-bundle');
if (!skipPrebundle && (forceBuild || !existsSync(join(prebuiltDir, 'index.html')))) {
  console.log('[MRV-02 Desktop] Compiling static Remotion bundle...');
  execFileSync(process.execPath, [join(repoRoot, 'remotion', 'prebundle.mjs'), prebuiltDir], {
    stdio: 'inherit',
  });
}

// 3. Stage strict whitelist into desktop/staged-backend/
const stageRoot = join(desktopDir, 'staged-backend');
rmSync(stageRoot, { recursive: true, force: true });
mkdirSync(stageRoot, { recursive: true });

function copyFiltered(src, dst) {
  if (!existsSync(src)) return;
  cpSync(src, dst, {
    recursive: true,
    filter: (source) => {
      const base = source.split(/[/\\]/).pop() || '';
      if (base === '__pycache__' || base === '.DS_Store' || base.endsWith('.pyc')) {
        return false;
      }
      return true;
    },
  });
}

for (const file of ['server.py', 'requirements.txt', 'requirements-beats.txt', 'playlist.example.json']) {
  copyFiltered(join(repoRoot, file), join(stageRoot, file));
}

for (const dir of ['api', 'backend', 'scripts']) {
  copyFiltered(join(repoRoot, dir), join(stageRoot, dir));
}

copyFiltered(webDist, join(stageRoot, 'web', 'dist'));

// Remotion lightweight runtime files ONLY (no 265MB node_modules!)
mkdirSync(join(stageRoot, 'remotion', 'public'), { recursive: true });
for (const file of ['package.json', 'render.mjs', 'remotion.config.ts']) {
  const src = join(repoRoot, 'remotion', file);
  if (existsSync(src)) copyFiltered(src, join(stageRoot, 'remotion', file));
}
copyFiltered(join(repoRoot, 'remotion', 'public', 'sfx'), join(stageRoot, 'remotion', 'public', 'sfx'));

if (existsSync(join(prebuiltDir, 'index.html'))) {
  copyFiltered(prebuiltDir, join(stageRoot, 'prebuilt-remotion-bundle'));
}

function dirBytes(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    total += entry.isDirectory() ? dirBytes(p) : statSync(p).size;
  }
  return total;
}

const mb = (dirBytes(stageRoot) / (1024 * 1024)).toFixed(2);
console.log(`[MRV-02 Desktop] Staged clean app-backend (${mb} MB uncompressed, ~5 MB compressed) -> ${stageRoot}`);
