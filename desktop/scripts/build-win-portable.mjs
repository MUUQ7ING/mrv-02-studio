#!/usr/bin/env node
/**
 * Builds the no-install Windows x64 folder (and its .zip) from macOS or Windows.
 *
 * Nothing is taken from the build machine: Python, FFmpeg, Node, the Remotion renderer and its headless
 * browser are all fetched as Windows binaries, so the target computer needs neither installs nor network
 * access to preview and export.
 *
 * Needs `uv` (on PATH or via UV_BIN) and `npm --prefix desktop ci`.
 */

import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createGunzip } from 'node:zlib';
import { Arch, Platform, build } from 'electron-builder';

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(desktopDir, '..');
const releaseDir = join(desktopDir, 'release');
const cacheDir = join(releaseDir, 'win-cache');
const runtimeDir = join(releaseDir, 'win-runtime');

const require = createRequire(import.meta.url);
const pkg = require('../package.json');
const remotionVersion = require('../../remotion/package.json').dependencies['@remotion/renderer'];
const { getChromeDownloadUrl } = require(
  '../../remotion/node_modules/@remotion/renderer/dist/browser/get-chrome-download-url.js',
);

const NODE_VERSION = 'v22.16.0';
const PYTHON_BUILD = '20261215';
const PYTHON_VERSION = '3.12.16';
const FFMPEG_BASE = 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1';

// Explorer refuses to extract paths over 260 characters; leave room for the folder the user picks.
const MAX_RELATIVE_PATH = 180;

const UV = process.env.UV_BIN || 'uv';
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function run(cmd, args, options = {}) {
  execFileSync(cmd, args, { stdio: 'inherit', ...options });
}

async function download(name, url) {
  const target = join(cacheDir, name);
  if (existsSync(target)) return target;
  console.log(`[Win] Downloading ${name}`);
  const partial = `${target}.part`;
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`${url}: HTTP ${response.status}`);
  await pipeline(response.body, createWriteStream(partial));
  renameSync(partial, target);
  return target;
}

function extract(archive, target, args = []) {
  mkdirSync(target, { recursive: true });
  run('tar', ['-xf', archive, '-C', target, ...args]);
}

async function gunzip(archive, target) {
  await pipeline(createReadStream(archive), createGunzip(), createWriteStream(target));
}

function walk(dir, visit) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, visit);
    else visit(path);
  }
}

async function prepareRuntime() {
  rmSync(runtimeDir, { recursive: true, force: true });
  const binDir = join(runtimeDir, 'bin');
  mkdirSync(binDir, { recursive: true });
  mkdirSync(cacheDir, { recursive: true });

  const pythonAsset = `cpython-${PYTHON_VERSION}+${PYTHON_BUILD}-x86_64-pc-windows-msvc-install_only_stripped.tar.gz`;
  const browserUrl = getChromeDownloadUrl({ platform: 'win64', version: null, chromeMode: 'headless-shell' });
  const [python, node, ffmpeg, ffprobe, browser] = await Promise.all([
    download(
      pythonAsset,
      `https://github.com/astral-sh/python-build-standalone/releases/download/${PYTHON_BUILD}/${encodeURIComponent(pythonAsset)}`,
    ),
    download(`node-${NODE_VERSION}.zip`, `https://nodejs.org/dist/${NODE_VERSION}/node-${NODE_VERSION}-win-x64.zip`),
    download('ffmpeg.gz', `${FFMPEG_BASE}/ffmpeg-win32-x64.gz`),
    download('ffprobe.gz', `${FFMPEG_BASE}/ffprobe-win32-x64.gz`),
    download(`headless-browser-${remotionVersion}.zip`, browserUrl),
  ]);

  extract(node, binDir, ['--strip-components', '1', `node-${NODE_VERSION}-win-x64/node.exe`]);
  await gunzip(ffmpeg, join(binDir, 'ffmpeg.exe'));
  await gunzip(ffprobe, join(binDir, 'ffprobe.exe'));

  // Python: `uv --python-platform` evaluates Windows-only dependencies that pip would skip on macOS.
  extract(python, runtimeDir);
  const pythonDir = join(runtimeDir, 'python');
  const sitePackages = join(pythonDir, 'Lib', 'site-packages');
  run(UV, [
    'pip', 'install',
    '--python-platform', 'x86_64-pc-windows-msvc',
    '--python-version', '3.12',
    '--only-binary', ':all:',
    '--target', sitePackages,
    '-r', join(repoRoot, 'requirements.txt'),
  ]);
  for (const unused of [
    'include', 'libs', 'tcl',
    join('Lib', 'test'), join('Lib', 'tkinter'), join('Lib', 'idlelib'), join('Lib', 'turtledemo'),
    join('Lib', 'site-packages', 'bin'),
  ]) {
    rmSync(join(pythonDir, unused), { recursive: true, force: true });
  }

  const rendererDir = join(runtimeDir, 'remotion-renderer');
  mkdirSync(rendererDir);
  writeFileSync(
    join(rendererDir, 'package.json'),
    JSON.stringify({
      private: true,
      dependencies: { remotion: remotionVersion, '@remotion/renderer': remotionVersion },
    }, null, 2),
  );
  // Without --no-bin-links npm leaves symlinks, which Windows unzip tools fail on.
  run(NPM, ['install', '--os=win32', '--cpu=x64', '--no-bin-links', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd: rendererDir,
  });
  const compositor = join(rendererDir, 'node_modules', '@remotion', 'compositor-win32-x64-msvc');
  if (!existsSync(join(compositor, 'remotion.exe'))) throw new Error('Windows compositor was not installed');

  const browserStage = join(runtimeDir, 'browser-stage');
  extract(browser, browserStage);
  let browserExe = '';
  walk(browserStage, (path) => {
    if (/[/\\](chrome-)?headless[-_]shell\.exe$/.test(path)) browserExe = path;
  });
  if (!browserExe) throw new Error('No headless browser executable in the download');
  const browserDir = join(runtimeDir, 'headless-browser');
  renameSync(dirname(browserExe), browserDir);
  rmSync(browserStage, { recursive: true, force: true });
  const expectedExe = join(browserDir, 'chrome-headless-shell.exe');
  if (!existsSync(expectedExe)) renameSync(join(browserDir, browserExe.split(/[/\\]/).pop()), expectedExe);
}

async function main() {
  run(process.execPath, [join(desktopDir, 'scripts', 'prepare-bundle.mjs'), '--full']);
  await prepareRuntime();

  const unpackedDir = join(releaseDir, 'win-unpacked');
  rmSync(unpackedDir, { recursive: true, force: true });
  await build({
    projectDir: desktopDir,
    targets: Platform.WINDOWS.createTarget('dir', Arch.x64),
    publish: 'never',
    config: {
      ...pkg.build,
      extraResources: [
        { from: 'staged-backend', to: 'app-backend', filter: ['**/*'] },
        { from: relative(desktopDir, runtimeDir), to: 'runtime', filter: ['**/*'] },
      ],
    },
  });

  writeFileSync(join(unpackedDir, 'resources', 'portable'), '');
  copyFileSync(join(desktopDir, 'portable-guide.txt'), join(unpackedDir, '使用说明.txt'));

  walk(unpackedDir, (path) => {
    const rel = relative(unpackedDir, path);
    if (rel.length > MAX_RELATIVE_PATH) throw new Error(`Path too long for Windows (${rel.length}): ${rel}`);
  });

  const folder = 'MRV-02-Studio-Win';
  const finalDir = join(releaseDir, folder);
  const zipPath = join(releaseDir, `${folder}.zip`);
  rmSync(finalDir, { recursive: true, force: true });
  rmSync(zipPath, { force: true });
  renameSync(unpackedDir, finalDir);
  run('tar', ['-a', '-cf', zipPath, '-C', releaseDir, folder], {
    env: { ...process.env, LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', COPYFILE_DISABLE: '1' },
  });
  console.log(`[Win] ${zipPath} (${(statSync(zipPath).size / 1048576).toFixed(0)} MB)`);
}

main().catch((error) => {
  console.error('[Win] ERROR:', error);
  process.exit(1);
});
