'use strict';

const { spawn, spawnSync, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const IS_WIN = process.platform === 'win32';
const PYPI_MIRRORS = [
  'https://pypi.tuna.tsinghua.edu.cn/simple',
  'https://mirrors.aliyun.com/pypi/simple',
  'https://pypi.org/simple',
];

function extraSystemPaths(runtimeBinDir, runtimePyBinDir) {
  const list = [];
  if (runtimeBinDir && fs.existsSync(runtimeBinDir)) {
    list.push(runtimeBinDir);
  }
  if (runtimePyBinDir && fs.existsSync(runtimePyBinDir)) {
    list.push(runtimePyBinDir);
  }
  const home = os.homedir();
  if (!IS_WIN) {
    for (const p of [
      '/opt/homebrew/bin',
      '/usr/local/bin',
      path.join(home, '.local', 'bin'),
      path.join(home, '.cargo', 'bin'),
      path.join(home, '.bun', 'bin'),
      path.join(home, '.npm-global', 'bin'),
    ]) {
      if (fs.existsSync(p)) list.push(p);
    }
    const nvmRoot = path.join(home, '.nvm', 'versions', 'node');
    if (fs.existsSync(nvmRoot)) {
      try {
        const vers = fs.readdirSync(nvmRoot).sort().reverse();
        for (const v of vers) {
          const bin = path.join(nvmRoot, v, 'bin');
          if (fs.existsSync(bin)) {
            list.push(bin);
            break;
          }
        }
      } catch {
        // ignore
      }
    }
  } else {
    const appData = process.env.APPDATA || '';
    if (appData && fs.existsSync(path.join(appData, 'npm'))) {
      list.push(path.join(appData, 'npm'));
    }
  }
  return list;
}

function buildAugmentedPath(runtimeBinDir, baseEnv = process.env, runtimePyBinDir = null) {
  const cur = baseEnv.PATH || baseEnv.Path || '';
  const parts = cur.split(path.delimiter).filter(Boolean);
  const prepend = extraSystemPaths(runtimeBinDir, runtimePyBinDir).filter((p) => !parts.includes(p));
  return [...prepend, ...parts].join(path.delimiter);
}

function whichSync(binName, searchPath) {
  const exts = IS_WIN ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of (searchPath || '').split(path.delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const full = path.join(dir, binName + ext);
      try {
        if (fs.statSync(full).isFile()) return full;
      } catch {
        // ignore
      }
    }
  }
  return null;
}

function venvPythonPath(venvDir) {
  return IS_WIN
    ? path.join(venvDir, 'Scripts', 'python.exe')
    : path.join(venvDir, 'bin', 'python');
}

function resolveDesktopPaths({ isPackaged, appRoot, resourcesPath, userDataDir, workspaceDir }) {
  const resolvedAppDir = isPackaged
    ? path.join(resourcesPath, 'app-backend')
    : appRoot;
  const devBundledRuntime = path.join(appRoot, 'desktop', 'runtime');
  const runtimeRoot = isPackaged
    ? path.join(resourcesPath, 'runtime')
    : fs.existsSync(devBundledRuntime)
      ? devBundledRuntime
      : path.join(userDataDir, 'runtime');
  const runtimeBinDir = path.join(runtimeRoot, 'bin');
  const runtimePyBinDir = IS_WIN
    ? path.join(runtimeRoot, 'python', 'Scripts')
    : path.join(runtimeRoot, 'python', 'bin');
  const managedVenvDir = path.join(userDataDir, 'runtime', 'python-venv');
  const configDir = path.join(userDataDir, 'config');
  const cacheDir = path.join(userDataDir, 'cache');
  const pyUpdatesDir = path.join(userDataDir, 'py-updates');
  const defaultWorkspace =
    workspaceDir ||
    path.join(os.homedir(), IS_WIN ? 'Videos' : 'Movies', 'MRV-02 Workspace');

  return {
    appDir: resolvedAppDir,
    runtimeRoot,
    runtimeBinDir,
    runtimePyBinDir,
    managedVenvDir,
    configDir,
    cacheDir,
    pyUpdatesDir,
    workspaceDir: defaultWorkspace,
  };
}

function pythonHasCoreDeps(pyExe, pyUpdatesDir) {
  if (!pyExe || !fs.existsSync(pyExe)) return false;
  const existingPyPath = process.env.PYTHONPATH || '';
  const pyPath = [pyUpdatesDir, ...existingPyPath.split(path.delimiter)]
    .filter(Boolean)
    .join(path.delimiter);
  try {
    const res = spawnSync(
      pyExe,
      [
        '-c',
        'import importlib.util, sys; mods=("fastapi","uvicorn","yt_dlp","PIL","numpy","rapidfuzz","opencc","pypinyin"); sys.exit(0 if all(importlib.util.find_spec(m) for m in mods) else 1)',
      ],
      {
        env: { ...process.env, PYTHONPATH: pyPath },
        stdio: 'ignore',
        timeout: 20000,
        windowsHide: true,
      },
    );
    return res.status === 0;
  } catch {
    return false;
  }
}

function findReadyPython(paths, searchPath) {
  const candidates = [];
  if (process.env.MRV_PYTHON && process.env.MRV_PYTHON.trim()) {
    candidates.push(process.env.MRV_PYTHON.trim());
  }
  candidates.push(
    IS_WIN
      ? path.join(paths.runtimeRoot, 'python', 'python.exe')
      : path.join(paths.runtimeRoot, 'python', 'bin', 'python3'),
  );
  candidates.push(venvPythonPath(paths.managedVenvDir));
  candidates.push(venvPythonPath(path.join(paths.appDir, '.venv')));
  const sysPy3 = whichSync('python3', searchPath);
  const sysPy = whichSync('python', searchPath);
  if (sysPy3) candidates.push(sysPy3);
  if (sysPy) candidates.push(sysPy);

  for (const cand of candidates) {
    if (cand && pythonHasCoreDeps(cand, paths.pyUpdatesDir)) {
      return cand;
    }
  }
  return null;
}

function runCommandAsync(exe, args, { env, cwd, onOutput } = {}) {
  return new Promise((resolve, reject) => {
    const logs = [];
    const proc = spawn(exe, args, {
      cwd,
      env: { ...process.env, PYTHONUNBUFFERED: '1', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const handleChunk = (chunk) => {
      const text = String(chunk);
      logs.push(text);
      if (onOutput) {
        const lastLine = text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).pop();
        if (lastLine) onOutput(lastLine);
      }
    };
    proc.stdout.on('data', handleChunk);
    proc.stderr.on('data', handleChunk);
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve(logs.join(''));
      else reject(new Error(logs.join('').split(/\r?\n/).slice(-10).join('\n') || `exit ${code}`));
    });
  });
}

/**
 * Layer-1 On-Demand Python Bootstrapper with domestic PyPI mirror fallback (Tsinghua -> Aliyun -> PyPI).
 */
async function ensureOrBootstrapPython(paths, searchPath, onProgress = () => {}) {
  const ready = findReadyPython(paths, searchPath);
  if (ready) {
    onProgress({ percent: 45, stage: '已检测到就绪的本地 Python 引擎', log: `✓ Python: ${ready}` });
    return ready;
  }

  const reqFile = path.join(paths.appDir, 'requirements.txt');
  if (!fs.existsSync(reqFile)) {
    throw new Error(`缺少依赖清单: ${reqFile}`);
  }

  fs.mkdirSync(path.dirname(paths.managedVenvDir), { recursive: true });
  const targetPy = venvPythonPath(paths.managedVenvDir);
  const uvBin = whichSync('uv', searchPath);

  if (!fs.existsSync(targetPy)) {
    onProgress({
      percent: 25,
      stage: '首次启动：正在创建轻量隔离运行环境…',
      log: 'Initializing isolated Python runtime (first-run only)...',
    });
    if (uvBin) {
      await runCommandAsync(uvBin, ['venv', '--python', '3.12', paths.managedVenvDir], {
        env: { PATH: searchPath },
        onOutput: (line) => onProgress({ percent: 30, stage: '正在准备隔离 Python…', log: line }),
      });
    } else {
      const basePy = whichSync('python3', searchPath) || whichSync('python', searchPath);
      if (!basePy) {
        throw new Error('未检测到 Python 3.10+ 或 uv。请先安装 Python 3.10+（macOS: brew install python）后点击重试。');
      }
      await runCommandAsync(basePy, ['-m', 'venv', paths.managedVenvDir], {
        env: { PATH: searchPath },
      });
    }
  }

  for (let i = 0; i < PYPI_MIRRORS.length; i++) {
    const mirror = PYPI_MIRRORS[i];
    const basePct = 36 + i * 12;
    onProgress({
      percent: basePct,
      stage: `首次初始化：正在同步核心组件 (源 ${i + 1}/${PYPI_MIRRORS.length})…`,
      log: `Installing core dependencies via ${mirror} ...`,
    });
    try {
      if (uvBin) {
        await runCommandAsync(
          uvBin,
          ['pip', 'install', '--python', targetPy, '-r', reqFile, '--index-url', mirror],
          {
            env: { PATH: searchPath },
            onOutput: (line) => onProgress({ percent: Math.min(72, basePct + 8), stage: '正在下载核心包…', log: line }),
          },
        );
      } else {
        await runCommandAsync(
          targetPy,
          ['-m', 'pip', 'install', '--disable-pip-version-check', '-r', reqFile, '-i', mirror],
          {
            env: { PATH: searchPath },
            onOutput: (line) => onProgress({ percent: Math.min(72, basePct + 8), stage: '正在下载核心包…', log: line }),
          },
        );
      }
      if (pythonHasCoreDeps(targetPy, paths.pyUpdatesDir)) {
        onProgress({ percent: 75, stage: '基础运行环境初始化完成', log: '✓ Python runtime ready.' });
        return targetPy;
      }
    } catch {
      // try next mirror
    }
  }

  throw new Error('安装 Python 核心依赖失败，请检查网络连接后重试。');
}

function inspectEnvironment(paths) {
  const searchPath = buildAugmentedPath(paths.runtimeBinDir, process.env, paths.runtimePyBinDir);
  const python = findReadyPython(paths, searchPath);
  const uv = whichSync('uv', searchPath);
  const ffmpeg = process.env.FFMPEG_PATH || whichSync('ffmpeg', searchPath);
  const ffprobe = process.env.FFPROBE_PATH || whichSync('ffprobe', searchPath);
  const node = whichSync('node', searchPath);
  const clis = ['gemini', 'codex', 'claude'].filter((c) => Boolean(whichSync(c, searchPath)));
  const beatsPython = [
    venvPythonPath(path.join(paths.configDir, '.venv-beats')),
    venvPythonPath(path.join(paths.appDir, '.venv-beats')),
  ].find((p) => fs.existsSync(p)) || null;

  let pythonVersion = null;
  if (python) {
    try {
      pythonVersion = execFileSync(python, ['--version'], {
        encoding: 'utf8',
        timeout: 4000,
        windowsHide: true,
      }).trim();
    } catch {
      pythonVersion = null;
    }
  }

  const isBundledPython = Boolean(python && python.startsWith(paths.runtimeRoot));
  const isBundledFfmpeg = Boolean(ffmpeg && ffmpeg.startsWith(paths.runtimeRoot));

  return {
    python,
    pythonVersion,
    isBundledPython,
    uv,
    ffmpeg,
    ffprobe,
    isBundledFfmpeg,
    node,
    clis,
    beatsPython,
    searchPath,
    serverScript: path.join(paths.appDir, 'server.py'),
  };
}

function findAvailablePort(preferredPort = 8022) {
  const tryPort = (port) =>
    new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.unref();
      srv.on('error', reject);
      srv.listen({ host: '127.0.0.1', port }, () => {
        const addr = srv.address();
        const actual = typeof addr === 'object' && addr ? addr.port : port;
        srv.close(() => resolve(actual));
      });
    });

  return tryPort(preferredPort).catch(() => tryPort(0));
}

function checkBackendHealth(port, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/api/status', timeout: timeoutMs },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      },
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitForBackend(port, proc, { timeoutMs = 45000, intervalMs = 200 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc && proc.exitCode !== null) {
      throw new Error(`后端进程提前退出 (exit code: ${proc.exitCode})`);
    }
    if (await checkBackendHealth(port)) {
      return true;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`等待 MRV-02 本地服务响应超时 (127.0.0.1:${port})`);
}

class BackendDaemon {
  constructor() {
    this.proc = null;
    this.port = null;
    this.logs = [];
  }

  _appendLog(chunk) {
    const lines = String(chunk).split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      this.logs.push(line);
      if (this.logs.length > 160) this.logs.shift();
    }
  }

  async start({ paths, preferredPort = 8022, onProgress = () => {} }) {
    await this.stop();

    const searchPath = buildAugmentedPath(paths.runtimeBinDir, process.env, paths.runtimePyBinDir);
    const serverScript = path.join(paths.appDir, 'server.py');
    if (!fs.existsSync(serverScript)) {
      throw new Error(`未找到后端入口: ${serverScript}`);
    }

    const python = await ensureOrBootstrapPython(paths, searchPath, onProgress);

    for (const d of [paths.workspaceDir, paths.configDir, paths.cacheDir, paths.pyUpdatesDir]) {
      fs.mkdirSync(d, { recursive: true });
    }

    const port = await findAvailablePort(preferredPort);
    const studioPort = await findAvailablePort(3022);
    this.port = port;
    this.logs = [];

    onProgress({
      percent: 82,
      stage: '正在启动 MRV-02 本地工作台服务…',
      log: `Starting FastAPI studio server on 127.0.0.1:${port} ...`,
    });

    const existingPyPath = process.env.PYTHONPATH || '';
    const pyPathParts = [paths.pyUpdatesDir, ...existingPyPath.split(path.delimiter)].filter(Boolean);
    const envReport = inspectEnvironment(paths);

    const childEnv = {
      ...process.env,
      PATH: searchPath,
      PYTHONPATH: pyPathParts.join(path.delimiter),
      PYTHONUNBUFFERED: '1',
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONUTF8: '1',
      MRV_APP_DIR: paths.appDir,
      MRV_DATA_DIR: paths.workspaceDir,
      MRV_CONFIG_DIR: paths.configDir,
      MRV_CACHE_DIR: paths.cacheDir,
      MRV_WEB_PORT: String(port),
      MRV_STUDIO_PORT: String(studioPort),
    };
    if (envReport.ffmpeg) childEnv.FFMPEG_PATH = envReport.ffmpeg;
    if (envReport.ffprobe) childEnv.FFPROBE_PATH = envReport.ffprobe;
    if (envReport.beatsPython) childEnv.BEAT_THIS_PYTHON = envReport.beatsPython;

    const bundledRenderer = path.join(paths.runtimeRoot, 'remotion-renderer');
    if (fs.existsSync(bundledRenderer)) childEnv.MRV_BUNDLED_RENDERER_DIR = bundledRenderer;
    const bundledBrowser = path.join(
      paths.runtimeRoot,
      'headless-browser',
      IS_WIN ? 'chrome-headless-shell.exe' : 'chrome-headless-shell',
    );
    if (fs.existsSync(bundledBrowser)) childEnv.MRV_BROWSER_EXECUTABLE = bundledBrowser;

    const proc = spawn(python, [serverScript], {
      cwd: paths.workspaceDir,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: !IS_WIN,
    });
    this.proc = proc;

    proc.stdout.on('data', (d) => this._appendLog(d));
    proc.stderr.on('data', (d) => this._appendLog(d));

    try {
      await waitForBackend(port, proc);
    } catch (err) {
      const tail = this.logs.slice(-12).join('\n');
      await this.stop();
      throw new Error(`${err.message}${tail ? `\n\n最近日志:\n${tail}` : ''}`);
    }

    onProgress({ percent: 100, stage: '就绪，正在进入工作台…' });
    return {
      port,
      studioPort,
      url: `http://127.0.0.1:${port}`,
      envReport,
    };
  }

  async stop(timeoutMs = 3000) {
    const proc = this.proc;
    this.proc = null;
    this.port = null;
    if (!proc || proc.exitCode !== null) return;

    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      proc.once('exit', done);

      try {
        if (!IS_WIN && proc.pid) {
          process.kill(-proc.pid, 'SIGTERM');
        } else if (proc.pid) {
          // Killing only the server would leave a running export's browser and encoder behind.
          spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
            stdio: 'ignore',
            timeout: timeoutMs,
            windowsHide: true,
          });
        } else {
          proc.kill('SIGTERM');
        }
      } catch {
        try {
          proc.kill();
        } catch {
          done();
        }
      }

      setTimeout(() => {
        if (settled) return;
        try {
          if (!IS_WIN && proc.pid) {
            process.kill(-proc.pid, 'SIGKILL');
          } else {
            proc.kill('SIGKILL');
          }
        } catch {
          // ignore
        }
        done();
      }, timeoutMs).unref();
    });
  }
}

module.exports = {
  BackendDaemon,
  PYPI_MIRRORS,
  buildAugmentedPath,
  checkBackendHealth,
  findAvailablePort,
  findReadyPython,
  inspectEnvironment,
  resolveDesktopPaths,
  runCommandAsync,
  venvPythonPath,
  whichSync,
};
