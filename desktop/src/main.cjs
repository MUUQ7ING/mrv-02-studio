'use strict';

const { app, BrowserWindow, dialog, ipcMain, Menu, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const {
  BackendDaemon,
  PYPI_MIRRORS,
  inspectEnvironment,
  resolveDesktopPaths,
  runCommandAsync,
  venvPythonPath,
} = require('./runtime.cjs');

// Chromium GPU & Web Audio tuning for 60fps multi-track video transitions + Three.js 3D workstation:
// Caps Chromium TileManager & Skia GrDirectContext cache at 384 MB so stale rasterized tiles are evicted promptly.
app.commandLine.appendSwitch('force-gpu-mem-available-mb', '384');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const APP_ROOT = path.resolve(__dirname, '..', '..');
const daemon = new BackendDaemon();

// The portable build keeps projects, accounts and caches in a `data` folder beside the executable,
// so the whole folder can be copied to another computer or simply deleted.
const portableDataDir =
  app.isPackaged && fs.existsSync(path.join(process.resourcesPath, 'portable'))
    ? path.join(path.dirname(process.execPath), 'data')
    : null;
if (portableDataDir) app.setPath('userData', path.join(portableDataDir, 'app'));

let mainWindow = null;
let currentServerUrl = null;
let quitting = false;
let maintenanceRunning = false;

function prefsFilePath() {
  return path.join(app.getPath('userData'), 'desktop-prefs.json');
}

function loadPrefs() {
  try {
    const raw = fs.readFileSync(prefsFilePath(), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function savePrefs(patch) {
  const next = { ...loadPrefs(), ...patch };
  const target = prefsFilePath();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(next, null, 2) + '\n', 'utf8');
  return next;
}

function currentPaths() {
  const prefs = loadPrefs();
  const fallbackWs = portableDataDir
    ? path.join(portableDataDir, 'workspace')
    : !app.isPackaged && fs.existsSync(path.join(APP_ROOT, 'playlist.json'))
      ? APP_ROOT
      : undefined;
  return resolveDesktopPaths({
    isPackaged: app.isPackaged,
    appRoot: APP_ROOT,
    resourcesPath: process.resourcesPath,
    userDataDir: app.getPath('userData'),
    workspaceDir: prefs.workspaceDir || fallbackWs,
  });
}

function loadSplash(win, { workspace, error } = {}) {
  const splashPath = path.join(__dirname, 'splash.html');
  const query = {};
  if (workspace) query.workspace = workspace;
  if (error) query.error = error;
  return win.loadFile(splashPath, { query });
}

async function bootBackendIntoWindow(win) {
  const paths = currentPaths();
  await loadSplash(win, { workspace: paths.workspaceDir });
  try {
    const started = await daemon.start({
      paths,
      preferredPort: 8022,
      onProgress: (payload) => {
        if (!win.isDestroyed()) {
          win.webContents.send('mrv:boot-progress', payload);
        }
      },
    });
    currentServerUrl = started.url;
    buildApplicationMenu();
    if (!win.isDestroyed()) {
      await win.loadURL(started.url);
    }
  } catch (err) {
    currentServerUrl = null;
    if (!win.isDestroyed()) {
      await loadSplash(win, {
        workspace: paths.workspaceDir,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

async function chooseAndSwitchWorkspace() {
  const paths = currentPaths();
  const res = await dialog.showOpenDialog(mainWindow || undefined, {
    title: '选择 MRV-02 制片工作区文件夹',
    defaultPath: paths.workspaceDir,
    properties: ['openDirectory', 'createDirectory'],
    buttonLabel: '设为此工作区',
  });
  if (res.canceled || !res.filePaths[0]) return { switched: false };

  const chosen = res.filePaths[0];
  savePrefs({ workspaceDir: chosen });
  if (mainWindow && !mainWindow.isDestroyed()) {
    await bootBackendIntoWindow(mainWindow);
  }
  return { switched: true, workspaceDir: chosen };
}

async function hotUpdateYtDlp() {
  if (maintenanceRunning) return;
  const paths = currentPaths();
  const env = inspectEnvironment(paths);
  if (!env.python) {
    dialog.showErrorBox('尚未初始化 Python', '请先等待主服务完成初始化后再更新 yt-dlp。');
    return;
  }
  maintenanceRunning = true;
  buildApplicationMenu();
  try {
    fs.mkdirSync(paths.pyUpdatesDir, { recursive: true });
    let ok = false;
    let lastErr = '';
    for (const mirror of PYPI_MIRRORS) {
      try {
        await runCommandAsync(
          env.python,
          ['-m', 'pip', 'install', '--upgrade', '--no-deps', '--target', paths.pyUpdatesDir, 'yt-dlp', '-i', mirror],
          { env: { PATH: env.searchPath } },
        );
        ok = true;
        break;
      } catch (e) {
        lastErr = e instanceof Error ? e.message : String(e);
      }
    }
    if (!ok) throw new Error(lastErr || '镜像拉取失败');

    if (mainWindow && !mainWindow.isDestroyed()) {
      await bootBackendIntoWindow(mainWindow);
    }
    await dialog.showMessageBox(mainWindow || undefined, {
      type: 'info',
      title: 'yt-dlp 更新完成',
      message: '已将最新 yt-dlp 热更新至本地用户配置层，并重新加载后台服务。',
    });
  } catch (err) {
    dialog.showErrorBox('yt-dlp 更新失败', err instanceof Error ? err.message : String(err));
  } finally {
    maintenanceRunning = false;
    buildApplicationMenu();
  }
}

async function installNeuralBeatsEngine() {
  if (maintenanceRunning) return;
  const paths = currentPaths();
  const env = inspectEnvironment(paths);
  if (!env.python) {
    dialog.showErrorBox('尚未初始化 Python', '请先等待主服务完成初始化。');
    return;
  }
  const reqFile = path.join(paths.appDir, 'requirements-beats.txt');
  if (!fs.existsSync(reqFile)) {
    dialog.showErrorBox('缺少依赖清单', `未找到 ${reqFile}`);
    return;
  }

  const targetVenv = path.join(paths.configDir, '.venv-beats');
  const confirm = await dialog.showMessageBox(mainWindow || undefined, {
    type: 'question',
    buttons: ['开始后台下载安装', '取消'],
    defaultId: 0,
    cancelId: 1,
    title: '安装高精度音频与歌词对齐引擎',
    message: '将在用户配置目录按需安装 PyTorch / beat_this / synctoolbox 增强包（约需下载 1~2 GB）。',
    detail: `安装路径: ${targetVenv}\n安装期间你可以继续正常编辑视频，完成后立即生效。`,
  });
  if (confirm.response !== 0) return;

  maintenanceRunning = true;
  buildApplicationMenu();
  try {
    fs.mkdirSync(paths.configDir, { recursive: true });
    if (!fs.existsSync(targetVenv)) {
      await runCommandAsync(env.python, ['-m', 'venv', targetVenv], { env: { PATH: env.searchPath } });
    }
    const venvPy = venvPythonPath(targetVenv);
    let ok = false;
    let lastErr = '';
    for (const mirror of PYPI_MIRRORS) {
      try {
        await runCommandAsync(venvPy, ['-m', 'pip', 'install', '-r', reqFile, '-i', mirror], {
          env: { PATH: env.searchPath },
        });
        ok = true;
        break;
      } catch (e) {
        lastErr = e instanceof Error ? e.message : String(e);
      }
    }
    if (!ok) throw new Error(lastErr || '镜像安装失败');
    await dialog.showMessageBox(mainWindow || undefined, {
      type: 'info',
      title: '高精度音频引擎就绪',
      message: '神经网络节拍分析 (beat_this) 与 MV 歌词音轨对齐 (synctoolbox) 已安装就绪！',
    });
  } catch (err) {
    dialog.showErrorBox('高精度音频引擎安装失败', err instanceof Error ? err.message : String(err));
  } finally {
    maintenanceRunning = false;
    buildApplicationMenu();
  }
}

async function showEnvironmentDiagnostic() {
  const paths = currentPaths();
  const env = inspectEnvironment(paths);
  const lines = [
    `服务地址: ${currentServerUrl || '未启动'}`,
    `制片工作区 (MRV_DATA_DIR): ${paths.workspaceDir}`,
    `全局配置区 (MRV_CONFIG_DIR): ${paths.configDir}`,
    `运行缓存区 (MRV_CACHE_DIR): ${paths.cacheDir}`,
    '',
    `Chromium 内核: Electron ${process.versions.electron} (Chrome ${process.versions.chrome})`,
    `Python 引擎: ${env.python ? `${env.python} (${env.pythonVersion || 'ready'}${env.isBundledPython ? ', 内置离线版 ✓' : ''})` : '待初始化'}`,
    `FFmpeg: ${env.ffmpeg ? `${env.ffmpeg}${env.isBundledFfmpeg ? ' (内置离线版 ✓)' : ''}` : '未检测到 ✗（视频预处理与导出需要）'}`,
    `FFprobe: ${env.ffprobe || '未检测到 ✗'}`,
    `Node.js: ${env.node || '未检测到（MP4 离线渲染需要）'}`,
    `订阅 CLI 检测: ${env.clis.length ? env.clis.join(', ') : '未检测到 (可安装 gemini / codex / claude)'}`,
    `高精度音频引擎 (.venv-beats): ${env.beatsPython ? `已就绪 ✓ (${env.beatsPython})` : '未安装（当前使用内置纯 NumPy 引擎）'}`,
  ];
  await dialog.showMessageBox(mainWindow || undefined, {
    type: 'info',
    title: 'MRV-02 运行环境诊断',
    message: 'MRV-02 Studio 桌面端状态与依赖自检',
    detail: lines.join('\n'),
  });
}

function buildApplicationMenu() {
  const paths = currentPaths();
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about', label: '关于 MRV-02 Studio' },
              { type: 'separator' },
              { label: '运行环境诊断…', click: () => void showEnvironmentDiagnostic() },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit', label: '退出 MRV-02' },
            ],
          },
        ]
      : []),
    {
      label: '工作区',
      submenu: [
        {
          label: '打开 / 切换制片工作区…',
          accelerator: 'CmdOrCtrl+Shift+O',
          click: () => void chooseAndSwitchWorkspace(),
        },
        { type: 'separator' },
        {
          label: '显示当前工作区文件夹',
          click: () => void shell.openPath(paths.workspaceDir),
        },
        {
          label: '打开成片导出目录 (output/)',
          click: () => {
            const outDir = path.join(paths.workspaceDir, 'output');
            fs.mkdirSync(outDir, { recursive: true });
            void shell.openPath(outDir);
          },
        },
        {
          label: '打开全局账号与 AI 配置目录',
          click: () => {
            fs.mkdirSync(paths.configDir, { recursive: true });
            void shell.openPath(paths.configDir);
          },
        },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: '引擎与维护',
      submenu: [
        { label: '运行环境健康自检…', click: () => void showEnvironmentDiagnostic() },
        { type: 'separator' },
        {
          label: maintenanceRunning ? '正在执行后台维护任务…' : '一键热更新 yt-dlp 下载核心',
          enabled: !maintenanceRunning,
          click: () => void hotUpdateYtDlp(),
        },
        {
          label: '按需安装高精度节拍与对齐引擎 (.venv-beats)…',
          enabled: !maintenanceRunning,
          click: () => void installNeuralBeatsEngine(),
        },
        { type: 'separator' },
        {
          label: '重启本地后台服务',
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              void bootBackendIntoWindow(mainWindow);
            }
          },
        },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载界面' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function isLocalAppOrigin(targetUrl) {
  if (!currentServerUrl) return false;
  try {
    const target = new URL(targetUrl);
    const local = new URL(currentServerUrl);
    return (
      target.origin === local.origin ||
      (target.hostname === '127.0.0.1' && target.port === '3022')
    );
  } catch {
    return false;
  }
}

function createMainWindow() {
  const win = new BrowserWindow({
    width: 1520,
    height: 940,
    minWidth: 1180,
    minHeight: 740,
    backgroundColor: '#151618',
    title: 'MRV-02 Studio',
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isLocalAppOrigin(url)) return { action: 'allow' };
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith('file://') || isLocalAppOrigin(url)) return;
    if (/^https?:\/\//i.test(url)) {
      event.preventDefault();
      void shell.openExternal(url);
    }
  });

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  mainWindow = win;
  void bootBackendIntoWindow(win);
  return win;
}

ipcMain.handle('mrv:get-info', () => {
  const paths = currentPaths();
  return {
    version: app.getVersion(),
    serverUrl: currentServerUrl,
    workspaceDir: paths.workspaceDir,
    configDir: paths.configDir,
    cacheDir: paths.cacheDir,
  };
});

ipcMain.handle('mrv:switch-workspace', () => chooseAndSwitchWorkspace());

ipcMain.handle('mrv:reveal-folder', (_evt, kind) => {
  const paths = currentPaths();
  const target =
    kind === 'output'
      ? path.join(paths.workspaceDir, 'output')
      : kind === 'config'
        ? paths.configDir
        : paths.workspaceDir;
  fs.mkdirSync(target, { recursive: true });
  return shell.openPath(target);
});

ipcMain.handle('mrv:retry-boot', async () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    await bootBackendIntoWindow(mainWindow);
  }
  return { ok: Boolean(currentServerUrl) };
});

const gotSingleInstance = app.requestSingleInstanceLock();
if (!gotSingleInstance) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    buildApplicationMenu();
    createMainWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', (event) => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    daemon.stop().finally(() => app.exit(0));
  });
}
