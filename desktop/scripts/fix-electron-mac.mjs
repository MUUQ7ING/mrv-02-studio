#!/usr/bin/env node
/**
 * Workaround for Node 25+/26+ extract-zip partial symlink extraction on macOS:
 * If electron/dist/Electron.app is missing its framework binary, re-extract the cached zip using macOS `ditto -x -k`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform === 'darwin') {
  const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const electronDir = join(desktopDir, 'node_modules', 'electron');
  const pkgFile = join(electronDir, 'package.json');
  if (existsSync(pkgFile)) {
    const { version } = JSON.parse(readFileSync(pkgFile, 'utf8'));
    const distDir = join(electronDir, 'dist');
    const fwBin = join(
      distDir,
      'Electron.app',
      'Contents',
      'Frameworks',
      'Electron Framework.framework',
      'Electron Framework',
    );
    const pathTxt = join(electronDir, 'path.txt');
    const relExe = 'Electron.app/Contents/MacOS/Electron';

    if (!existsSync(fwBin) || !existsSync(pathTxt)) {
      const cacheRoot = join(homedir(), 'Library', 'Caches', 'electron');
      const zipName = `electron-v${version}-darwin-${process.arch}.zip`;
      let cachedZip = null;
      if (existsSync(cacheRoot)) {
        for (const sub of readdirSync(cacheRoot)) {
          const cand = join(cacheRoot, sub, zipName);
          if (existsSync(cand)) {
            cachedZip = cand;
            break;
          }
        }
      }
      if (cachedZip) {
        rmSync(distDir, { recursive: true, force: true });
        execFileSync('ditto', ['-x', '-k', cachedZip, distDir]);
        writeFileSync(pathTxt, relExe, 'utf8');
        console.log(`[MRV-02 Desktop] Repaired macOS Electron v${version} bundle via ditto.`);
      }
    }
  }
}
