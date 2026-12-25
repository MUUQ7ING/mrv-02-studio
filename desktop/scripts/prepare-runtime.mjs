#!/usr/bin/env node
/**
 * Tier-4 Standalone Offline Runtime Builder for MRV-02 Desktop:
 * 1. Downloads static native `ffmpeg` and `ffprobe` binaries into `desktop/runtime/bin/`
 *    (zero Homebrew / dynamic dylib dependencies).
 * 2. Installs a portable, relocatable Python 3.12 (`python-build-standalone` via `uv`)
 *    into `desktop/runtime/python/`, installs `requirements.txt` runtime packages,
 *    sanitizes console script shebangs, prunes stdlib GUI/test/static-lib bloat,
 *    ad-hoc signs Mach-O binaries on macOS, and verifies clean `PATH=/usr/bin:/bin` execution.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createGunzip } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(__dirname, '..');
const repoRoot = resolve(desktopDir, '..');

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';
const forceRebuild = process.argv.includes('--force') || process.argv.includes('--force-runtime');

const runtimeDir = join(desktopDir, 'runtime');
const runtimeBinDir = join(runtimeDir, 'bin');
const runtimePyDir = join(runtimeDir, 'python');

const FFMPEG_RELEASE_BASE =
  process.env.MRV_FFMPEG_RELEASE_URL ||
  'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1';

const PYPI_MIRRORS = [
  'https://pypi.tuna.tsinghua.edu.cn/simple',
  'https://mirrors.aliyun.com/pypi/simple',
  'https://pypi.org/simple',
];

const CORE_IMPORT_CHECK =
  'import fastapi, uvicorn, yt_dlp, PIL, numpy, rapidfuzz, opencc, pypinyin, pip; print("MRV_RUNTIME_OK")';

function cleanEnv() {
  return IS_WIN
    ? { SystemRoot: process.env.SystemRoot || 'C:\\Windows', PATH: 'C:\\Windows\\System32', PYTHONNOUSERSITE: '1' }
    : { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', PYTHONNOUSERSITE: '1', LANG: 'en_US.UTF-8' };
}

function bundledPythonExe(pyRoot = runtimePyDir) {
  return IS_WIN ? join(pyRoot, 'python.exe') : join(pyRoot, 'bin', 'python3');
}

function findUvBinary() {
  const candidates = [];
  if (process.env.UV_BIN) candidates.push(process.env.UV_BIN);
  const pathDirs = (process.env.PATH || '').split(delimiter).filter(Boolean);
  const home = homedir();
  const searchDirs = IS_WIN
    ? [...pathDirs, join(home, '.local', 'bin'), join(home, '.cargo', 'bin')]
    : [...pathDirs, join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', join(home, '.cargo', 'bin')];

  const exeName = IS_WIN ? 'uv.exe' : 'uv';
  for (const dir of searchDirs) {
    const p = join(dir, exeName);
    if (existsSync(p)) return p;
  }
  throw new Error(
    'Could not locate `uv` binary required to fetch portable python-build-standalone. Install uv first (curl -LsSf https://astral.sh/uv/install.sh | sh).',
  );
}

function isStaticToolHealthy(binPath) {
  if (!existsSync(binPath)) return false;
  try {
    if (IS_MAC && process.arch === 'arm64') {
      const fileOut = execFileSync('/usr/bin/file', [binPath], { encoding: 'utf8' });
      if (!fileOut.includes('arm64')) return false;
    }
    const res = spawnSync(binPath, ['-version'], { env: cleanEnv(), stdio: 'ignore', timeout: 8000 });
    return res.status === 0;
  } catch {
    return false;
  }
}

function isBundledPythonHealthy() {
  const pyExe = bundledPythonExe();
  if (!existsSync(pyExe)) return false;
  try {
    const realPy = realpathSync(pyExe);
    const realRoot = realpathSync(runtimePyDir);
    if (!realPy.startsWith(realRoot)) {
      return false;
    }
    const res = spawnSync(pyExe, ['-c', CORE_IMPORT_CHECK], {
      env: cleanEnv(),
      encoding: 'utf8',
      timeout: 45000,
    });
    return res.status === 0 && (res.stdout || '').includes('MRV_RUNTIME_OK');
  } catch {
    return false;
  }
}

function relocateMacMachO(filePath, pyRoot) {
  if (!IS_MAC) return;
  if (filePath.endsWith('.dylib')) {
    execFileSync('/usr/bin/install_name_tool', ['-id', `@rpath/${basename(filePath)}`, filePath], {
      stdio: 'ignore',
    });
  }
  const otoolOut = execFileSync('/usr/bin/otool', ['-L', filePath], { encoding: 'utf8' });
  const lines = otoolOut.split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.endsWith(':')) continue;
    const depPath = trimmed.split(' (compatibility version')[0].trim();
    if (!depPath) continue;
    if (depPath.includes('.uv-python-stage') || (pyRoot && depPath.startsWith(pyRoot))) {
      execFileSync(
        '/usr/bin/install_name_tool',
        ['-change', depPath, `@rpath/${basename(depPath)}`, filePath],
        { stdio: 'ignore' },
      );
    }
  }
}

function verifyMacPortabilityAndSign(filePath) {
  if (!IS_MAC) return;
  const otoolOut = execFileSync('/usr/bin/otool', ['-L', filePath], { encoding: 'utf8' });
  const lines = otoolOut.split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.endsWith(':')) continue;
    if (
      trimmed.startsWith('/opt/homebrew') ||
      trimmed.startsWith('/usr/local/Cellar') ||
      trimmed.startsWith('/usr/local/opt') ||
      trimmed.startsWith('/Users/')
    ) {
      throw new Error(`Non-portable dylib link detected in ${filePath}:\n  ${trimmed}`);
    }
  }
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', filePath], { stdio: 'ignore' });
}

async function downloadGunzipBinary(toolName) {
  mkdirSync(runtimeBinDir, { recursive: true });
  const targetName = IS_WIN ? `${toolName}.exe` : toolName;
  const destPath = join(runtimeBinDir, targetName);

  if (!forceRebuild && isStaticToolHealthy(destPath)) {
    console.log(`[MRV-02 Runtime] ✓ Static ${targetName} already verified.`);
    return destPath;
  }

  const assetName = `${toolName}-${process.platform}-${process.arch}.gz`;
  const url = `${FFMPEG_RELEASE_BASE}/${assetName}`;
  console.log(`[MRV-02 Runtime] Downloading static ${assetName} from ${url} ...`);

  const gzTmpPath = `${destPath}.download.gz`;
  const tmpPath = `${destPath}.download.tmp`;
  rmSync(gzTmpPath, { force: true });
  rmSync(tmpPath, { force: true });

  const curlBin = IS_WIN ? 'curl.exe' : '/usr/bin/curl';
  if (existsSync(curlBin)) {
    execFileSync(
      curlBin,
      ['-fL', '--retry', '4', '--retry-delay', '2', '--retry-all-errors', '-o', gzTmpPath, url],
      { stdio: 'inherit' },
    );
    await pipeline(
      Readable.from(readFileSync(gzTmpPath)),
      createGunzip(),
      createWriteStream(tmpPath),
    );
    rmSync(gzTmpPath, { force: true });
  } else {
    let lastFetchErr = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        rmSync(tmpPath, { force: true });
        const resp = await fetch(url, { redirect: 'follow' });
        if (!resp.ok || !resp.body) {
          throw new Error(`Failed to download ${url}: HTTP ${resp.status} ${resp.statusText}`);
        }
        await pipeline(Readable.fromWeb(resp.body), createGunzip(), createWriteStream(tmpPath));
        lastFetchErr = null;
        break;
      } catch (err) {
        lastFetchErr = err;
        console.warn(`[MRV-02 Runtime] Download attempt ${attempt}/3 failed, retrying...`);
      }
    }
    if (lastFetchErr) throw lastFetchErr;
  }

  chmodSync(tmpPath, 0o755);
  renameSync(tmpPath, destPath);

  verifyMacPortabilityAndSign(destPath);
  if (!isStaticToolHealthy(destPath)) {
    throw new Error(`Downloaded static binary failed standalone health check: ${destPath}`);
  }
  console.log(`[MRV-02 Runtime] ✓ Installed standalone ${targetName} (${(statSync(destPath).size / (1024 * 1024)).toFixed(1)} MB)`);
  return destPath;
}

function sanitizeSysconfigPaths(pyRoot, srcPyDir) {
  const libDir = join(pyRoot, 'lib');
  if (!existsSync(libDir)) return;
  for (const pyVerDir of readdirSync(libDir).filter((d) => /^python3\.\d+$/.test(d))) {
    const stdRoot = join(libDir, pyVerDir);
    for (const entry of readdirSync(stdRoot)) {
      if (!entry.startsWith('_sysconfigdata') || !entry.endsWith('.py')) continue;
      const full = join(stdRoot, entry);
      let content = readFileSync(full, 'utf8');
      if (srcPyDir) content = content.split(srcPyDir).join('/install');
      content = content.split(pyRoot).join('/install');
      writeFileSync(full, content, 'utf8');
    }
  }
}

function sanitizePythonBinShebangs(pyRoot) {
  if (IS_WIN) return;
  const binDir = join(pyRoot, 'bin');
  if (!existsSync(binDir)) return;

  for (const name of readdirSync(binDir)) {
    const full = join(binDir, name);
    const st = lstatSync(full);
    if (st.isSymbolicLink() || !st.isFile()) continue;

    const buf = readFileSync(full);
    // Skip Mach-O / ELF binary executables
    if (buf.length < 4 || buf[0] !== 0x23 || buf[1] !== 0x21) continue;
    // Skip files containing NUL bytes
    if (buf.includes(0)) continue;

    const text = buf.toString('utf8');
    const nl = text.indexOf('\n');
    const firstLine = nl === -1 ? text : text.slice(0, nl);
    if (/python/i.test(firstLine)) {
      const rest = nl === -1 ? '' : text.slice(nl);
      writeFileSync(full, `#!/usr/bin/env python3${rest}`, { mode: 0o755 });
    }
  }
}

function prunePythonBloat(pyRoot) {
  // 1. Top-level headers, manpages, static archives, Tcl/Tk GUI runtime
  for (const rel of ['include', 'share', join('lib', 'pkgconfig')]) {
    rmSync(join(pyRoot, rel), { recursive: true, force: true });
  }

  const libDir = join(pyRoot, 'lib');
  if (existsSync(libDir)) {
    for (const entry of readdirSync(libDir)) {
      if (
        (entry.startsWith('libpython') && entry.endsWith('.a')) ||
        entry.startsWith('libtcl') ||
        entry.startsWith('libtk') ||
        entry.startsWith('tcl8') ||
        entry.startsWith('tk8') ||
        entry.startsWith('itcl') ||
        entry.startsWith('tdbc') ||
        entry.startsWith('thread')
      ) {
        rmSync(join(libDir, entry), { recursive: true, force: true });
      }
    }

    // 2. Stdlib test suite, tkinter/idle GUI packages, C embedding static config dir
    const pyStdDirs = readdirSync(libDir).filter((d) => /^python3\.\d+$/.test(d));
    for (const pyVerDir of pyStdDirs) {
      const stdRoot = join(libDir, pyVerDir);
      for (const sub of ['test', 'tests', 'tkinter', 'idlelib', 'turtledemo']) {
        rmSync(join(stdRoot, sub), { recursive: true, force: true });
      }
      for (const entry of readdirSync(stdRoot)) {
        if (entry.startsWith('config-3.')) {
          rmSync(join(stdRoot, entry), { recursive: true, force: true });
        }
      }
      const dynloadDir = join(stdRoot, 'lib-dynload');
      if (existsSync(dynloadDir)) {
        for (const ext of readdirSync(dynloadDir)) {
          if (ext.startsWith('_tkinter')) {
            rmSync(join(dynloadDir, ext), { force: true });
          }
        }
      }
    }
  }

  // 3. Strip __pycache__ / .pyc / .pyo across tree
  function stripBytecode(dir) {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        if (entry === '__pycache__') {
          rmSync(full, { recursive: true, force: true });
        } else {
          stripBytecode(full);
        }
      } else if (entry.endsWith('.pyc') || entry.endsWith('.pyo')) {
        rmSync(full, { force: true });
      }
    }
  }
  stripBytecode(pyRoot);
}

function verifyAndSignPythonMachO(pyRoot) {
  if (!IS_MAC) return;
  let signedCount = 0;

  function walk(dir) {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        walk(full);
        continue;
      }
      if (!st.isFile()) continue;

      const isCandidate =
        entry.endsWith('.so') ||
        entry.endsWith('.dylib') ||
        dir.endsWith('/bin');
      if (!isCandidate) continue;

      const fileOut = execFileSync('/usr/bin/file', [full], { encoding: 'utf8' });
      if (!fileOut.includes('Mach-O')) continue;

      relocateMacMachO(full, pyRoot);
      verifyMacPortabilityAndSign(full);
      signedCount += 1;
    }
  }

  walk(pyRoot);
  console.log(`[MRV-02 Runtime] ✓ Verified zero external Homebrew/user links & ad-hoc signed ${signedCount} Mach-O binaries.`);
}

function buildStandalonePython() {
  if (!forceRebuild && isBundledPythonHealthy()) {
    console.log('[MRV-02 Runtime] ✓ Portable Python 3.12 + runtime dependencies already verified.');
    return;
  }

  const uvBin = findUvBinary();
  const stageCache = join(desktopDir, '.uv-python-stage');
  rmSync(stageCache, { recursive: true, force: true });
  rmSync(runtimePyDir, { recursive: true, force: true });
  mkdirSync(stageCache, { recursive: true });
  mkdirSync(runtimeDir, { recursive: true });

  let stagedFromDir = '';
  try {
    console.log('[MRV-02 Runtime] Fetching portable CPython 3.12 (python-build-standalone) via uv...');
    execFileSync(
      uvBin,
      ['python', 'install', '--managed-python', '--no-bin', '--no-registry', '--install-dir', stageCache, '3.12'],
      { stdio: 'inherit' },
    );

    const installedCandidates = readdirSync(stageCache)
      .filter((name) => name.startsWith('cpython-3.12'))
      .map((name) => join(stageCache, name))
      .filter((p) => !lstatSync(p).isSymbolicLink() && statSync(p).isDirectory());

    if (installedCandidates.length === 0) {
      throw new Error(`No standalone cpython-3.12 directory found in ${stageCache}`);
    }
    const srcPyDir = installedCandidates[0];
    stagedFromDir = srcPyDir;
    console.log(`[MRV-02 Runtime] Staging portable Python from ${srcPyDir} -> ${runtimePyDir}`);

    if (IS_WIN) {
      cpSync(srcPyDir, runtimePyDir, { recursive: true, verbatimSymlinks: true });
    } else {
      execFileSync('/bin/cp', ['-RP', srcPyDir, runtimePyDir]);
    }
  } finally {
    rmSync(stageCache, { recursive: true, force: true });
  }

  // Remove PEP 668 EXTERNALLY-MANAGED markers placed by uv so our private bundled Python
  // allows direct --system package installation and runtime `python -m pip --target` updates.
  function removeExternallyManagedMarkers(dir) {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        removeExternallyManagedMarkers(full);
      } else if (entry === 'EXTERNALLY-MANAGED') {
        rmSync(full, { force: true });
      }
    }
  }
  removeExternallyManagedMarkers(runtimePyDir);

  const pyExe = bundledPythonExe();
  if (!existsSync(pyExe)) {
    throw new Error(`Expected Python executable missing at ${pyExe}`);
  }

  console.log('[MRV-02 Runtime] Ensuring pip is available for yt-dlp hot-updates...');
  try {
    execFileSync(pyExe, ['-m', 'ensurepip', '--upgrade'], { stdio: 'inherit' });
  } catch {
    execFileSync(uvBin, ['pip', 'install', '--python', pyExe, '--system', '--no-cache', 'pip'], {
      stdio: 'inherit',
    });
  }

  const reqFile = join(repoRoot, 'requirements.txt');
  let installed = false;
  let lastErr = null;
  for (const mirror of PYPI_MIRRORS) {
    console.log(`[MRV-02 Runtime] Installing requirements.txt via ${mirror} ...`);
    try {
      execFileSync(
        uvBin,
        ['pip', 'install', '--python', pyExe, '--system', '--no-cache', '-r', reqFile, '--index-url', mirror],
        { stdio: 'inherit' },
      );
      installed = true;
      break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (!installed) {
    throw lastErr || new Error('Failed to install requirements.txt into portable Python');
  }

  sanitizeSysconfigPaths(runtimePyDir, stagedFromDir);
  sanitizePythonBinShebangs(runtimePyDir);
  prunePythonBloat(runtimePyDir);
  verifyAndSignPythonMachO(runtimePyDir);

  if (!isBundledPythonHealthy()) {
    throw new Error('Portable Python failed final clean-environment import check!');
  }
}

function dirBytes(dir) {
  if (!existsSync(dir)) return 0;
  let total = 0;
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    const st = lstatSync(p);
    if (st.isSymbolicLink()) continue;
    total += st.isDirectory() ? dirBytes(p) : st.size;
  }
  return total;
}

async function main() {
  await downloadGunzipBinary('ffmpeg');
  await downloadGunzipBinary('ffprobe');
  buildStandalonePython();

  const pyMb = (dirBytes(runtimePyDir) / (1024 * 1024)).toFixed(1);
  const binMb = (dirBytes(runtimeBinDir) / (1024 * 1024)).toFixed(1);
  const totalMb = (dirBytes(runtimeDir) / (1024 * 1024)).toFixed(1);
  console.log(
    `[MRV-02 Runtime] ✓ Tier-4 offline runtime ready: total ${totalMb} MB uncompressed (Python: ${pyMb} MB, FFmpeg+FFprobe: ${binMb} MB) -> ${runtimeDir}`,
  );
}

main().catch((err) => {
  console.error('[MRV-02 Runtime] ERROR:', err);
  process.exit(1);
});
