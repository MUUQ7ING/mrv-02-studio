# MRV-02 Studio — User & Operations Guide

[English README](../README.md) · [简体中文 README](../README.zh-CN.md) · [Architecture](ARCHITECTURE.md)

本手册提供 MRV-02 Studio 的本地运行、工作台操作流程、桌面端打包与快捷键参考。

---

## 1. 环境准备与启动

需要 **Python 3.10+、Node.js 22+ 和 FFmpeg**。在仓库根目录依次执行：

```bash
# 1. 安装 Python 依赖
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt

# 2. 安装 Remotion 与 Web 工作台依赖并构建前端
npm --prefix remotion ci
npm --prefix web ci
npm --prefix web run build

# 3. 启动本地服务（默认 http://127.0.0.1:8022）
.venv/bin/python server.py
```

> **可选高精度 MIR 环境**：如需神经网络节拍分析（`CPJKU/beat_this`）与 `synctoolbox` 歌词对齐，可按 `requirements-beats.txt` 创建独立 `.venv-beats`；未安装时自动回退内置纯 NumPy 节拍追踪与 CENS+DTW 兜底实现。

### 运行时目录与局域网配置

- **工作区与配置隔离**：通过 `MRV_DATA_DIR`（工程与媒体目录）、`MRV_CONFIG_DIR`（本地 API 配置目录）、`MRV_CACHE_DIR`（Remotion 渲染缓存与桥接目录）及 `MRV_APP_DIR`（只读应用包路径）可将程序与用户数据完全解耦。
- **局域网安全访问**：设置 `MRV_LAN_HOST=<本机局域网IPv4> .venv/bin/python server.py` 生成一次性会话令牌链接（重定向至 `HttpOnly` + `SameSite=Strict` Cookie）；跨源调试前端时通过 `MRV_ALLOWED_ORIGINS` 指定逗号分隔白名单。
- **扩展音频提供方接口（可选）**：默认仅启用 `LocalAudioProvider`（本地音频 / CC0 示例）。如需挂载仓外自定义合法音源插件，可通过 `MRV_AUDIO_PROVIDER_MODULE` 指定模块路径；如需在本地开发环境启用可选外部账号适配器 UI，构建前端时传入 `VITE_MRV_EXTERNAL_ADAPTERS=1`。

---

## 2. 工作台核心流程

### 全局控制台（Dynamic Island 与双副机）
- **顶部灵动岛**：集成工程切换、批量管线抽屉、`HUD / FX` 副机固定、`2D / 3D` 硬件视角切换、`⌘/Ctrl + K` 指令面板、浅色/深色主题、背景氛围预设与自定义快捷键；在线演示模式下额外提供单行 `[AI DIRECTOR] [BEAT SYNC] [3D / FX]` 场景切换条。
- **双边缘副机**：左侧停靠 **MRV-03 HUD**（排版/系统字体选择器/卡片材质/图层开关/实时草稿），右侧停靠 **FX 副机**（旋钮级调节 4 种视觉舞台与 14 种音频反应修饰器参数），支持贴边滑出或图钉固定。

### Track Edit（单曲素材与精修）
1. **素材与谐波选曲（Source & Track Rack）**：
   - 在左侧 **Track Rack** 选曲、筛选缺失项或拖拽排序；选中曲目后自动高亮同调/邻调 Camelot 调性与 ±6%（含倍速/半速）BPM 兼容曲目，并可在 **开场与全局** 中切换正序（`#01 → #NN`）或倒序（`#NN → #01`）编号；
   - 支持 **Local File**（直接拖拽上传本地视频/音频，含大小上限与 `ffprobe` 校验）、**Cover Video**（用本地音频与封面合成 1080p 封面舞台视频）及 **Video URL**（公开元数据检索与候选预览）；
   - 点击 `✨` 触发 **MV Scout 多模态寻片**（右键或从批量抽屉打开 **AI ENGINE** 配置标准 OpenAI 兼容 API / 本地 Ollama 端点；合成单张 4×3 三帧导播监看总览图排除静态封面，无 Key 时自动降级至本地快照动态度 + 规则评分）。
2. **剪辑与节奏（Monitor + TAPE）**：
   - OLED 屏实时显示时间码、媒体响度（`-14 LUFS`）与 `BPM · Camelot 调性`；纯音频曲目直接通过 `/api/audio/{index}` 流式播放并渲染波形与强拍网格，无需先转码视频；
   - 下方统一 60 px NLE 波形尺带时间码刻度、高潮标记、强拍网格与强拍吸附（`🧲`），支持滚轮缩放与 `IN / OUT` 精确打点。
3. **歌词、文案与叠加（Lyrics & Copy / Overlays）**：
   - 导入本地 `.lrc` 或同步双语逐词歌词，支持旋钮偏移微调与基于 DTW 的自动音画对齐；HUD 副机支持检索并应用本机已安装字体（`GET /api/fonts`）至卡片、编号与双语歌词；
   - 多轨关键帧时间轴支持叠加背景模糊分页文案、图片、GIF 与静音视频。
4. **画面与衔接（Stage & FX / Entry & Cue）**：
   - 4 种视觉舞台：`mv`（原视频）、`fluid`（无 MV 曲目默认的 Apple Music 风格确定性流体封面背景）、`cover`（居中专辑封面）、`lyric_stage`（3D 侧立封面 + 弹簧双语歌词）；
   - 14 种可叠加音频反应修饰器：鼓点脉冲、3D 悬浮、赛博故障、复古胶片、封面叠黑胶、频谱地形、波形、HUD 频谱、环形频谱、电平矩阵、霓虹丝带、背景粒子、矢量网格、流光逐词歌词；
   - 配置 `BPM / HOOK`、画面转场（`TRANSITION`）、音乐混音（`AUDIO MIX`）、双轨音频重叠（`OVERLAP`）、黑场、入场预警与淡入淡出。

### Sequence Edit（整片编排与 1T/2T 双轨交接）
- **独立音画交接与双轨重叠**：画面转场揭开帧（`revealFrame`）控制视觉过渡与对拍，音乐混音支持 48 kHz 无压缩 PCM WAV 预渲染桥段（`equal_power` / `bass_swap` / `filter_sweep` / `echo_out` / `beat_cut`），也支持在 **2T 双轨模式** 下直接拖拽相邻片段产生实时重叠混音（`audio_overlap`）并单独拖拉片头/片尾淡入淡出手柄（`audio_fade_in` / `audio_fade_out`）。
- **1T / 2T 紧凑时间轴与齐拍**：点击 `1T / 2T` 切换单轨波形或 44 px A/B 双轨视图（与顶部 16 px 时间码标尺合计 60 px，拖拽时视口比例锁定不漂移），支持点击重叠标签即时提前 1.5 秒试听、使用 `SYNC IN / SYNC OUT / SYNC ALL` 对齐强拍（绿实线表示 `±35 ms` 已对齐）以及点击 `CUE` 精确定位交接点。

### 预览与离线导出
- **Studio**：打开 Remotion Studio（`http://127.0.0.1:3022`）逐帧检查时间轴。
- **MP4**：在本地渲染导出 1080p 60 fps 成片至 `output/`，支持实时进度日志与进程组级安全取消。可通过 `REMOTION_CONCURRENCY`、`REMOTION_JPEG_QUALITY`、`REMOTION_X264_PRESET` 调整性能与画质。

---

## 3. 离线桌面客户端（可选）

```bash
npm --prefix desktop install
npm --prefix desktop run dev
npm --prefix desktop run build:mac
# Windows 免安装便携文件夹（含离线渲染与便携数据目录）
npm --prefix desktop run build:win-portable
```

桌面端内置 Chromium 音视频与 WebGL2 引擎、可重定位便携 Python 3.12 与静态编译 FFmpeg，支持 macOS 安装包与 Windows 免安装便携版（`desktop/portable-guide.txt`）、工作区热切换与首次导出按需加载 Remotion 渲染组件。

---

## 4. 常用快捷键

点击顶部灵动岛键盘图标或按 `?` 可自定义并持久化到当前浏览器：

| 默认按键 | 操作 |
| --- | --- |
| `⌘/Ctrl + K` | 打开全局指令面板 |
| `M` | 切换 Track Edit / Sequence Edit |
| `1`–`5` | 切换右侧 Inspector 标签页（单曲 `1`–`5`；序列 `1`–`3`） |
| `⌘/Ctrl + S` | 保存当前修改 |
| `⌘/Ctrl + Z` / `⌘/Ctrl + Shift + Z` | 撤销 / 重做（最多 50 步） |
| `↑` / `↓` | 上一首 / 下一首 |
| `Space`（Track Edit 亦可用 `Enter`） | 播放 / 暂停 |
| `←` / `→` | 后退 / 前进 0.5 秒（按住 `Shift` 为 2 秒） |
| `[` / `]` | 上一片段 / 下一片段 |
| `I` / `O` | 设置入点 / 出点（Track Edit） |
| `X` / `A` | 切换原画面与 FX 预览 / 新增片段（Track Edit） |
| `Z` | 切换 Clip Zoom（Sequence Edit） |
| `F` | 切换视频全屏 |
