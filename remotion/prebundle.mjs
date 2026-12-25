#!/usr/bin/env node
/**
 * Pre-compile Remotion video template into a lightweight static bundle (~3-4 MB)
 * so the desktop installer never needs to ship 265 MB of remotion/node_modules.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from '@remotion/bundler';

const __dirname = dirname(fileURLToPath(import.meta.url));
const targetDir = resolve(process.argv[2] || join(__dirname, '..', 'desktop', 'prebuilt-remotion-bundle'));
const pkg = JSON.parse(readFileSync(join(__dirname, 'package.json'), 'utf8'));
const remotionVersion = (pkg.dependencies && pkg.dependencies.remotion) || '4.0.546';

const emptyPublic = mkdtempSync(join(tmpdir(), 'mrv-empty-pub-'));
try {
  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(targetDir, { recursive: true });

  console.log(`[MRV-02 Prebundle] Compiling Remotion template (v${remotionVersion}) -> ${targetDir}`);
  await bundle({
    entryPoint: join(__dirname, 'src', 'export.ts'),
    outDir: targetDir,
    publicDir: emptyPublic,
    webpackOverride: (config) => ({
      ...config,
      mode: 'production',
      devtool: false,
    }),
  });

  // Remove placeholder public dir and source maps to keep installer ultra-light (~2-3 MB compressed)
  rmSync(join(targetDir, 'public'), { recursive: true, force: true });
  const repoRoot = resolve(__dirname, '..');
  for (const name of readdirSync(targetDir)) {
    if (name.endsWith('.map') || name.endsWith('.LICENSE.txt')) {
      rmSync(join(targetDir, name), { force: true });
      continue;
    }
    if (name.endsWith('.html') || name.endsWith('.js')) {
      const p = join(targetDir, name);
      const raw = readFileSync(p, 'utf8');
      if (raw.includes(repoRoot)) {
        writeFileSync(p, raw.split(repoRoot).join('/mrv-app'), 'utf8');
      }
    }
  }
  writeFileSync(
    join(targetDir, 'bundle-meta.json'),
    JSON.stringify({ remotionVersion }, null, 2) + '\n',
    'utf8',
  );

  if (!existsSync(join(targetDir, 'index.html'))) {
    throw new Error('Prebundle finished without generating index.html');
  }
  console.log('[MRV-02 Prebundle] Static Remotion bundle ready ✓');
} finally {
  rmSync(emptyPublic, { recursive: true, force: true });
}
