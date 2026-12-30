# MRV-02 Studio

**AI 辅助的确定性音乐视频编排与生产工作台**

[English](README.md) · [简体中文](README.zh-CN.md) · [架构文档](docs/ARCHITECTURE.md) · [压测与评测](docs/BENCHMARKS.md) · [使用指南](docs/USER_GUIDE.md)

[![CI](https://img.shields.io/badge/Tests-190%2B%20pytest%20%2B%2012%20AST%20Guards-22c55e)](#压测与验证指标)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-ff5e2b)](https://muuq7ing.github.io/mrv-02-studio/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B-3776ab)](#快速开始)

**MRV-02 Studio** 是一个本地优先（Local-First）的音乐视频编排与渲染工作台，用于把歌单与本地音视频素材做成强拍对齐、1080p 60 fps 的完整成片。项目将 **混合 AI 编排与音频信号分析**、**SQLite WAL 持久化本地后端** 以及 **浏览器实时预览与离线 MP4 导出同源的 Remotion 渲染管线** 整合在同一套工作流中。

<p align="center">
  <img src="docs/assets/hero-preview.png" alt="MRV-02 Studio 工作台主界面" width="100%" />
</p>

> **[在浏览器中直接体验在线互动版 →](https://muuq7ing.github.io/mrv-02-studio/)** *（免安装 · 纯前端运行 · 1.35 MB 静态资源）*
>
> 内置 3 首原创 CC0 合成器电音（`120 / 124 / 128 BPM`，Camelot 调性 `8B → 8B → 9B`）、离线算好的真实节拍网格与波形、预渲染 48 kHz PCM WAV 跨曲混音、实时 FFT 音频特效，以及来自 **DeepSeek 真实评测** 的 **AI Director** 交互式回放。
>
> 点开顶部快捷栏即可直达核心场景：**`[AI DIRECTOR]`**（查看谐波排序、受限补丁 Diff 与 50 步撤销） · **`[BEAT SYNC]`**（体验强拍波形对齐与 PCM WAV 混音） · **`[3D / FX]`**（切换程序化 WebGL2 硬件视角与 FX 实时调参）。

---

## 核心界面预览

| AI Director 智能编导与人工审批 Diff | 免下载 4×3 三帧导播监看总览图 |
| :---: | :---: |
| ![AI Director HITL Diff 与审批动图](docs/assets/demo-01-director.gif) | ![4x3 多候选三帧导播总览图](docs/assets/demo-02-contact-sheet.png) |
| 谐波动态规划排序、强 Schema 约束生成、内存级对拍自修复，以及支持局部勾选与 50 步撤销的 Diff 审批抽屉。 | 每个候选采样 20% / 50% / 80% 三帧并先做本地像素变化预筛，剔除静态封面后再拼成单张总览图送审。 |

| Sequence 强拍对齐与 48 kHz WAV 混音 | 程序化 WebGL2 3D 硬件工作台 |
| :---: | :---: |
| ![Sequence 强拍对齐与 WAV 交接动图](docs/assets/demo-03-beat-sync.gif) | ![程序化 WebGL2 3D 机箱旋转动图](docs/assets/demo-04-3d-fx.gif) |
| 画面转场揭开帧与 48 kHz PCM WAV 跨曲混音（`bass_swap`、`filter_sweep`、`echo_out`）彼此解耦，避免 AAC priming 切点偏移。 | 不依赖外部 3D 模型文件：纯代码生成的哑光机箱材质、自定义 OLED 玻璃反光着色器与 `matrix3d` 活体 DOM 透视投影。 |

---

## 核心设计

### AI 智能编排与音频分析

- **Playlist Director Agent（`backend/director_agent.py`、`backend/qa_verifier.py`）**
  直接让大模型输出完整的视频时间轴配置很容易出现格式错乱、特效冲突和切点脱拍。这里把编排拆成了有界 4 步闭环：
  1. **确定性排序**：`N ≤ 12` 用 Held-Karp 动态规划（更大歌单用贪心 + 2-opt）联合优化 Camelot 调性兼容、BPM 平滑度与能量曲线；
  2. **强约束生成**：单次 Strict JSON Schema 调用生成视觉舞台、修饰器、转场方案与推荐文案；
  3. **内存级质检与自修复**：`qa_verifier` 在 `< 20 ms` 内校验 Schema、转场揭开帧对拍精度（`≤ 3 帧`）、修饰器互斥与文案护栏，先确定性回吸附脱拍交接点，必要时触发至多 1 次定向 LLM 修复；
  4. **人工确认接管**：任务挂起为 `WAITING_APPROVAL` 并立即释放 Worker 线程，将受控的 `PlaylistChanges` Diff 交给前端逐曲勾选，应用后自动接入 50 步撤销栈。

  在 18 组多曲风歌单的 **Live DeepSeek (`deepseek-chat`)** 实测中，纯 LLM 基线仅达到 **Schema 5.6% / 对拍 0%**（P95 误差 `14,241 帧`）；混合架构将 **Schema 与 QA 通过率提升至 100%**（P95 误差 **`1 帧 = 16.7 ms`**），Camelot 兼容率从 **67.2% 提升至 98.0%**，单歌单均摊成本约 **`$0.00236`**。

- **免下载三帧导播总览图（`backend/mv_scout.py`、`backend/ai_runtime.py`）**
  无需下载整段候选视频，也不必逐帧发送 12 张独立图片：先对各候选 20% / 50% / 80% 三帧做本地像素 MAD 动态度打分（零 LLM 成本、耗时 `~2 ms`，在 30 组评测中即将 `Precision@1` 从 **63.3% 提至 86.7%**、静态封面拦截率从 **57.1% 提至 100%**），再拼为单张 4×3 导播图送审，并提供四级优雅降级。全部模型调用统一走标准 OpenAI 兼容 HTTP API（支持 DeepSeek、OpenAI、Gemini 或本机 Ollama），外部元数据经消毒清洗并由 `<untrusted_data>` XML 标签隔离。

- **混合 MIR 节拍追踪与非线性歌词对齐（`backend/beatmap.py`、`backend/lyrics_sync.py`）**
  神经网络节拍与副歌检测（`CPJKU/beat_this` + `pychorus`）运行在独立子进程中并通过 `--batch-stdin` 摊销启动开销，同时内置零依赖的纯 NumPy 兜底实现（STFT、Ellis DP 节拍追踪与 Camelot 24 调性检测）；歌词同步基于 CENS + MrMsDTW，能自适应处理带剧情片头或中段停顿的 MV。

### 本地持久化引擎与确定性渲染

- **SQLite WAL 四表任务状态机与可观测性（`backend/job_store.py`、`backend/job_runner.py`）**
  所有耗时任务（AI 编排、音频分析、混音与渲染）统一落盘至 `jobs`、`job_steps`、`job_events`、`llm_traces` 四张 WAL 表，底层通过 `JobStore` / `WorkerBackend` Protocol 隔离，支持幂等防重、步骤级 `input_hash` 断点复用、重启孤儿任务恢复、非阻塞人工审批、`Last-Event-ID` 断线续传 SSE、轮转 JSONL 结构化日志（`contextvars` 透传链路 ID）及 `/healthz`、`/readyz`、`/api/metrics`。

- **三端单源契约与本地并发一致性（`backend/schema.py`、`backend/playlist_service.py`）**
  由一份 Pydantic v2 Schema（禁用 `inf/nan`、确定性 UUID5 `song_id`）自动向 `web/` 与 `remotion/` 生成 TypeScript 类型并在 CI 校验。状态保存采用 canonical SHA-256 `revision` 乐观锁（冲突返 409 细粒度合并）、业务键防异步回写覆盖、原子 `fsync + os.replace` 写入、跨项目引用计数媒体回收、磁盘 LRU 清理、默认 fail-closed 本地/局域网令牌鉴权、SSRF 校验及流式上传限制。

- **48 kHz PCM WAV 混音、A/B 双轨 NLE 时间轴与帧级确定性渲染（`backend/audio_transitions.py`、`remotion/src/`）**
  同时支持预渲染 48 kHz PCM WAV 跨曲桥段（`bass_swap`、`filter_sweep`、`echo_out`，消除 AAC ~21 ms priming 切点偏移）与实时 A/B 双轨音频重叠混音（Song / Clip 级 `audio_overlap`、`audio_fade_in/out`），搭配统一 60 px 高度的 1T/2T 紧凑时间轴（时间码标尺、锁定比例拖拽、边缘裁剪与淡入淡出手柄、交接区一键试听）。浏览器 `<Player>` 预览与离线 1080p 60 fps MP4 导出共用同一套确定性 Remotion 渲染树（AST 规则全量禁止 `Math.random` / `Date.now`，内置 30 秒滑窗共享 FFT 缓存，并为无 MV 曲目提供确定性 Apple Music 风格流体封面背景舞台）。

- **硬件控制台交互体验与免安装便携桌面版（`docs/UI_WORKSTATION_SPEC.md`、`desktop/`）**
  受 Braun 与 Teenage Engineering 音频硬件启发，提供 Track Rack 实时 BPM / Camelot 谐波兼容高亮、纯音频流式波形剪辑、全系统字体选择器（`GET /api/fonts`）覆盖 HUD 与双语歌词、歌单正序/倒序编号切换、Vite CSS `@layer` 级联顺序守卫，以及 macOS 与 Windows 免安装便携桌面打包（`build:win-portable`）。

---

## 系统架构

```mermaid
flowchart TB
    subgraph Client["Web 工作台 (React 19 · WebGL2 · Remotion Player)"]
        UI["2D / 程序化 3D 硬件工作台与灵动岛"]
        Player["共享确定性 60fps 播放器 + 滑窗 FFT"]
        Demo["静态 CC0 演示与 Live 导出 AI 轨迹回放"]
    end

    subgraph API["FastAPI 接口与契约层 (server.py · api/)"]
        Auth["Loopback / LAN 令牌鉴权与流式上传校验"]
        Schema["Pydantic v2 单源契约 -> export_types.py"]
        SSE["Last-Event-ID 断线续传 SSE 与 Revision 乐观锁"]
    end

    subgraph AI["AI 智能编排与音频感知层"]
        Director["Playlist Director Agent (Held-Karp DP + qa_verifier)"]
        Scout["多模态 4x3 导播图寻片 (OpenAI 兼容 API)"]
        MIR["节拍与歌词对齐 (beat_this + 纯 NumPy 兜底 + DTW)"]
    end

    subgraph Media["确定性媒体管线与持久化存储"]
        DSP["48kHz PCM WAV 跨曲混音 (SVF / LR2 / Echo)"]
        Render["Remotion 1080p60 导出 + qa_junctions.py"]
        Store["SQLite WAL 四表状态机 + 原子 IO + 磁盘 LRU"]
    end

    UI --> Auth
    Player <--> DSP
    Demo -.-> Player
    Auth --> Schema --> SSE
    API --> Director
    API --> Scout
    API --> MIR
    MIR --> DSP
    Director --> Render
    API --> Store
    DSP --> Render
```

---

## 压测与验证指标

完整测试环境、原始报告与复现方式详见 **[docs/BENCHMARKS.md](docs/BENCHMARKS.md)**。

| 维度 | 实测结果 | 验证方式 / 来源 |
| --- | --- | --- |
| **自动化测试** | **190 条快速 pytest 全部通过**（含 Playwright E2E 共 280+ 条） | `.venv/bin/pytest -v -m "not slow" --ignore=tests/test_frontend_e2e.py` |
| **静态架构守卫** | **12 条 AST / 正则规则**（分层隔离、`remotion/src/` 全量确定性、CSS `@layer` 级联顺序、UI 规范、只读应用目录隔离） | `.venv/bin/pytest -v tests/test_architecture_rules.py` |
| **并发与任务持久性** *（本机实测）* | **0 丢更新**（OCC `442.3 ops/s`）· **`28.8k jobs/s`** 单进程 SQLite WAL 入队 · **`0.92 ms`** 崩溃恢复 · 20 路 SSE 订阅 **0 丢消息**（P95 `0.138 ms`） | `.venv/bin/python scripts/bench_pipeline.py --markdown` |
| **48 kHz PCM WAV 混音** *（本机实测）* | 3 段交接冷渲染 **`720 ms`** · 内容寻址缓存命中 **`0.71 ms`**（`256 MB` LRU） | `.venv/bin/python scripts/bench_pipeline.py --markdown` |
| **轨道 A：Director 评测** *（Live `deepseek-chat`，18 歌单）* | Pure LLM `5.6%` Schema / `0%` 对拍（P95 `14,241f`）→ **Hybrid `100%` Schema & QA（P95 `1f = 16.7 ms`）**，Camelot **`67.2% → 98.0%`**，`168` 处回吸附，**`$0.00236 / 歌单`** | [docs/BENCHMARKS.md](docs/BENCHMARKS.md#2-track-a--playlist-director-agent-live-api--deepseek-deepseek-chat--18-scenarios) |
| **轨道 B：Scout 消融** *（Live `deepseek-chat`，30 组）* | Heuristic `63.3%` → **+MAD `86.7%`（`+23.4 pp`、静态拦截 `100%`、`$0`、`2 ms`）** → Text-LLM `86.7%`（`30/30` 成功、`100%` Schema/防注入、`$0.00034`）；Live VLM 实测待接通端点（*TBD*，公式推导 `85` vs `12×85` Token） | [docs/BENCHMARKS.md](docs/BENCHMARKS.md#3-track-b--mv-scout-candidate-ranking-ablation-live-deepseek-chat--30-cases--120-candidates) |
| **跨端类型同步** | 单一 Pydantic Schema → `web/` & `remotion/` TypeScript 类型 | `.venv/bin/python scripts/export_types.py --check` |

---

## 快速开始

需要 **Python 3.10+**、**Node.js 22+** 和 **FFmpeg**。

```bash
git clone https://github.com/MUUQ7ING/mrv-02-studio.git
cd mrv-02-studio

# 1. 创建 Python 虚拟环境并安装依赖
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt

# 2. 安装前端与 Remotion 依赖并构建工作台
npm --prefix remotion ci
npm --prefix web ci
npm --prefix web run build

# 3. 可选：使用内置示例歌单初始化
cp playlist.example.json playlist.json

# 4. 启动本地工作台（浏览器访问 http://127.0.0.1:8022）
.venv/bin/python server.py
```

### 本地启动纯静态 CC0 演示版（无需后端）

```bash
VITE_MRV_PUBLIC_DEMO=1 MRV_BASE_PATH=/ npm --prefix web run dev
```

### 运行测试、压测与真实模型评测

```bash
# 校验前后端类型是否同步
.venv/bin/python scripts/export_types.py --check

# 运行快速测试套件
.venv/bin/pytest -v -m "not slow" --ignore=tests/test_frontend_e2e.py

# 运行后端并发、SQLite WAL、DSP 缓存与 SSE 压测
.venv/bin/python scripts/bench_pipeline.py --markdown

# 运行真实模型评测（自带 API Key；也可传 --mode offline 跑零成本 CI 管线检查）
DEEPSEEK_API_KEY="sk-..." .venv/bin/python scripts/run_evals.py --mode live --track director --markdown -
OPENAI_API_KEY="sk-..."   .venv/bin/python scripts/run_evals.py --mode live --track mv_scout --markdown -
```

---

## 协议与素材说明

本项目基于 [MIT License](LICENSE) 开源。内置的演示音频、封面、歌词与回放轨迹均为原创 CC0 素材；使用本地媒体文件或接入第三方 API 时，请自行确认素材授权并遵守对应平台的服务条款。
