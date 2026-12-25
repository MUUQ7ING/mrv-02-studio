# MRV-02 Studio — 混合智能编排与确定性音视频生产工作台

[English](README.md) · [简体中文](README.zh-CN.md) · [架构文档](docs/ARCHITECTURE.md) · [压测与评测](docs/BENCHMARKS.md) · [使用指南](docs/USER_GUIDE.md)

[![CI](https://img.shields.io/badge/CI-169%20pytest%20%2B%2011%20AST%20Guards-22c55e)](#可验证工程指标)
[![Live Demo](https://img.shields.io/badge/Live%20CC0%20Demo-GitHub%20Pages-ff5e2b)](https://muuq7ing.github.io/mrv-02-studio/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B-3776ab)](#快速开始)

**MRV-02 Studio** 是一个 Local-First 的 AI 辅助确定性音视频编排与生产工作台。项目将 **混合多模态 AI 与音乐信息检索（MIR）感知**、**SQLite WAL 持久化本地后端底座** 以及 **浏览器预览与 1080p 60 fps 导出同源的确定性 Remotion 渲染引擎** 融为一体。

<p align="center">
  <img src="docs/assets/hero-preview.png" alt="MRV-02 Studio 硬件感工作台实时 60fps 音频反应舞台、强拍波形与顶部灵动岛" width="100%" />
</p>

> **[立即体验免部署 CC0 在线互动工作台 →](https://muuq7ing.github.io/mrv-02-studio/)** *（零后端依赖 · 0 个 HTTP 501 · 1.35 MB 静态包）*
> 内置 3 首原创免版权 CC0 合成器电子乐（`120 / 124 / 128 BPM`，Camelot `8B → 8B → 9B`）、离线生成的真实 MIR 节拍网格与波形、预渲染 48 kHz PCM WAV 交接混音、实时 FFT 音频视效，以及基于 **DeepSeek 真实 Live 评测导出** 的 **AI Director / Scout 轨迹回放**（支持一键应用 `PlaylistChanges` 补丁并 50 步撤销）。
>
> **顶部灵动岛一键场景切换**：`[AI DIRECTOR]` 查看谐波排序、受限 DSL 补丁与 QA 自修复（支持应用与撤销） · `[BEAT SYNC]` 体验 Sequence 强拍齐拍与 48 kHz PCM WAV 跨曲混音 · `[3D / FX]` 切换程序化 WebGL2 硬件工作台与 FX 实时参数副机。

---

## 核心界面与功能演示

| AI Director 智能编导与 HITL Patch Diff | 免下载 4×3 三帧导播监看总览图 |
| :---: | :---: |
| ![AI Director HITL Diff 与审批动图](docs/assets/demo-01-director.gif) | ![4x3 多候选三帧导播总览图](docs/assets/demo-02-contact-sheet.png) |
| 有界 ≤4 步编排（Held-Karp DP 谐波排序 → 受限 DSL → `qa_verifier` 强拍自修复 → 非阻塞 `WAITING_APPROVAL` 局部勾选审批 + 50 步撤销）。 | 采样 4 候选 × 3 帧（20% / 50% / 80%）+ 本地像素 MAD 静态封面预滤（按视觉定价公式推导 `85` vs `12 × 85` Token）。 |

| Sequence 强拍对齐与 48 kHz PCM WAV 混音 | 创意工程差异化优势（严格控幅 ≤10%） |
| :---: | :---: |
| ![Sequence 强拍对齐与 WAV 交接动图](docs/assets/demo-03-beat-sync.gif) | ![程序化 WebGL2 3D Braun 机箱旋转动图](docs/assets/demo-04-3d-fx.gif) |
| 画面转场揭开帧与 48 kHz PCM WAV 预渲染混音（`bass_swap` / `filter_sweep` / `echo_out`）完全解耦，彻底消除 ~21 ms AAC priming 爆音。 | 零外部 3D 模型资产：WebGL2 程序化哑光机箱、自定义 OLED 玻璃着色器与逆矩阵 `matrix3d` 活体 DOM 透视投影。 |

---

## 两大核心工程支柱

### 支柱 A — 混合 AI 智能编排、MIR 感知与真实 Live 评测

- **Playlist Director Agent（`backend/director_agent.py` + `backend/qa_verifier.py`）**：有界 ≤4 步状态图编排（`MIR_ROUTE` Held-Karp DP 谐波排序 → Strict JSON Schema 编导生成 → 纯内存 `qa_verifier` 强拍自修复闭环 → `WAITING_APPROVAL` HITL Patch Diff 并直连前端 50 步撤销栈）。在 18 组多曲风 **Live DeepSeek (`deepseek-chat`)** 实测中，纯 LLM 基线仅达到 **Schema 5.6% / 对拍 0.0%（P95 偏差 `14,241f`）**，而混合架构达到 **Schema & QA 100.0%（P95 偏差 `1f = 16.7 ms`）**、Camelot 兼容率 **`67.2% → 98.0%`**、确定性回吸附 **`168`** 处交接点，均摊成本仅 **`$0.00236 / 歌单`**。
- **免下载三帧导播总览图（`backend/mv_scout.py`）**：采样 20% / 50% / 80% 三帧快照并先执行本地像素 MAD 动态度过滤——在 30 组脱敏候选实测中，零 LLM 成本（`~2 ms`）即将 `Precision@1` 从 **`63.3% → 86.7% (+23.4 pp)`**、静态封面拦截率从 **`57.1% → 100.0%`**；再通过单张 4×3 导播拼图与四级优雅降级（`agent_vlm → agent_llm → heuristic_storyboard → heuristic`）完成多模态重排。
- **纯标准 API 接入与 Prompt Injection 隔离（`backend/ai_runtime.py`）**：仅支持标准 OpenAI 兼容 HTTP API（DeepSeek / OpenAI / Gemini / 免密本机 Ollama；零本地 CLI 子进程执行面）。外部非信任元数据均经 `sanitize_untrusted_text` 清洗并由 `<untrusted_data>` XML 边界隔离（Track B 实测注入拦截率 `100%`）。
- **神经 + 纯 NumPy 混合 MIR 引擎**：独立子进程隔离 `CPJKU/beat_this` + `pychorus`（支持 `--batch-stdin` 摊销冷启动），配套零依赖纯 NumPy 兜底（STFT + Ellis DP 节拍追踪 + Camelot 24 调性）及 CENS + MrMsDTW 非线性歌词对齐（`scripts/sync_mv_lyrics_worker.py`）。

### 支柱 B — 稳健本地后端底座与确定性多媒体渲染引擎

- **SQLite WAL 四表持久化任务状态机与全链路可观测性**：`backend/job_store.py` + `backend/job_runner.py`（`jobs`、`job_steps`、`job_events`、`llm_traces`）基于 `JobStore` / `WorkerBackend` Protocol 抽象，支持步骤级 `input_hash` Checkpoint、重启孤儿任务恢复（`RUNNING → INTERRUPTED`）、非阻塞 `WAITING_APPROVAL` 一次性审批令牌、`Last-Event-ID` 断线续传 SSE、JSONL 轮转日志（`contextvars` 贯穿链路 ID）以及 `/healthz`、`/readyz`、`/api/metrics`。
- **三端单一真源契约**：`backend/schema.py`（Pydantic v2、禁用 `inf/nan`、确定性 UUID5 `song_id`）通过 `scripts/export_types.py` 向 `web/` 与 `remotion/` 同步生成 TypeScript 类型，并在 CI 中以 `--check` 阻断契约漂移。
- **类数据库级本地并发一致性与安全加固**：基于 canonical SHA-256 `revision` 的乐观锁（冲突返 409 + `PlaylistChanges` 细粒度合并）、业务键防异步 Lost Update 回写、`mkstemp → fsync → os.replace` 原子写、跨项目引用计数媒体 GC、磁盘 LRU 容量回收、fail-closed loopback/LAN 令牌鉴权、SSRF DNS fail-closed 拦截及流式上传大小/扩展名/魔数/`ffprobe` 校验。
- **无 Priming 48 kHz PCM WAV DSP 与 100% 确定性渲染**：预渲染无压缩 PCM WAV 交接桥段（`backend/audio_transitions.py`）彻底消除 ~21 ms AAC priming 漂移；浏览器 `<Player>` 与离线 1080p 60 fps MP4 导出共享同源 `remotion/src/` 渲染树（AST 门禁覆盖全量 `remotion/src/` 禁 `Math.random`/`Date.now`，并内置 30 s 滑窗共享 FFT LRU 缓存）。
- **系统约束驱动的创意工程（严格控幅 ≤10%）**：Braun / Teenage Engineering 工业设计风硬件工作台（`docs/UI_WORKSTATION_SPEC.md`），通过 AST/正则 CI 门禁实现 **Design-as-Code**。

---

## 系统架构

```mermaid
flowchart TB
    subgraph Client["Web 工作台 (React 19 + WebGL2 + Remotion Player)"]
        UI["2D / 程序化 3D 硬件工作台与灵动岛"]
        Player["共享确定性 Remotion 渲染器 (60fps + 滑窗 FFT)"]
        Demo["静态 CC0 演示与 Live 导出 AI 轨迹回放"]
    end

    subgraph API["FastAPI 网关与契约层 (server.py + api/)"]
        Auth["Loopback / LAN 令牌鉴权与流式上传校验"]
        Schema["Pydantic v2 单源契约 -> export_types.py"]
        SSE["Last-Event-ID 断线续传 SSE 与 Revision 乐观锁"]
    end

    subgraph AI["支柱 A: 混合 AI 与 MIR 感知层"]
        Director["Playlist Director Agent (Held-Karp DP + qa_verifier 自修复)"]
        Scout["纯 API 多模态寻片 (4x3 导播图 + XML 边界隔离)"]
        MIR["节拍与对齐引擎 (beat_this --batch-stdin + 纯 NumPy DP + DTW)"]
    end

    subgraph Media["支柱 B: 确定性媒体与存储底座"]
        DSP["48kHz PCM WAV 交接混音 (SVF 扫频 / LR2 低频互换 / 回声)"]
        Render["Remotion 1080p60 导出引擎 + qa_junctions.py 审片验证"]
        Store["SQLite WAL 四表状态机 + 原子 fsync/replace + 磁盘 LRU"]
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

## 可验证工程指标

| 维度 | 实测指标 | 验证命令 / 来源 |
| --- | --- | --- |
| **自动化测试基线** | **169 条快速 pytest 用例全绿**（含 Playwright E2E 共 250+ 条：WAL 状态机、Director HITL、并发 OCC、MIR/DTW、DSP、Remotion TS） | `.venv/bin/pytest -v -m "not slow" --ignore=tests/test_frontend_e2e.py` |
| **架构与合规自动门禁** | **11 条 AST / 正则守卫**（分层边界、`remotion/src/` 全量确定性、UI 规范、只读应用目录、合规禁词） | `.venv/bin/pytest -v tests/test_architecture_rules.py` |
| **后端并发与持久性压测** *（本机实测）* | **0 丢更新**（OCC `442.3 ops/s`）· **`28.8k jobs/s`** 单进程 SQLite WAL 本机入队 · **`0.92 ms`** 崩溃恢复 · 20 并发 SSE **0 丢消息**（P95 `0.138 ms`） | `.venv/bin/python scripts/bench_pipeline.py --markdown` |
| **48 kHz PCM WAV DSP 交接** *（本机实测）* | 3 段交接冷渲染 **`720 ms`** · 内容寻址缓存命中 **`0.71 ms`**（`0 ms` AAC priming 漂移，256 MB LRU） | `.venv/bin/python scripts/bench_pipeline.py --markdown` |
| **轨道 A：Live Director 实测** *（`deepseek-chat`，18 场景）* | Pure LLM `5.6%` Schema / `0%` 对拍（P95 `14,241f`）→ **Hybrid `100%` Schema & QA（P95 `1f = 16.7 ms`）**、Camelot **`67.2% → 98.0%`**、`168` 处回吸附、**`$0.00236 / 歌单`** | [docs/BENCHMARKS.md](docs/BENCHMARKS.md#2-track-a--playlist-director-agent-live-api--deepseek-deepseek-chat--18-scenarios) |
| **轨道 B：Live Scout 消融** *（`deepseek-chat`，30 组）* | Heuristic `63.3%` → **+MAD `86.7%`（`+23.4 pp`、静态拦截 `100%`、`$0`、`2 ms`）** → Live Text-LLM `86.7%`（`30/30` 成功、`100%` Schema/抗注入、`$0.00034`）；第 4 行 Live VLM 待接通端点（*TBD*，视觉 Token 按公式推导 `85` vs `12×85`） | [docs/BENCHMARKS.md](docs/BENCHMARKS.md#3-track-b--mv-scout-candidate-ranking-ablation-live-deepseek-chat--30-cases--120-candidates) |
| **三端契约一致性** | 单一 Pydantic Schema → Web & Remotion 双端 TS 自动同步 | `.venv/bin/python scripts/export_types.py --check` |
| **免版权静态在线演示** | **`1.35 MB` 总包体**（3 首原创 CC0 曲目、MIR 节拍/波形/歌词、2 段 PCM WAV 交接、Live DeepSeek 导出轨迹；**0 个 HTTP 501**） | [在线体验](https://muuq7ing.github.io/mrv-02-studio/) |

---

## 快速开始

环境要求：**Python 3.10+**、**Node.js 22+**、**FFmpeg**。

```bash
git clone https://github.com/MUUQ7ING/mrv-02-studio.git
cd mrv-02-studio

# 1. 创建 Python 虚拟环境并安装核心依赖
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt

# 2. 安装 Remotion 与前端依赖并构建 Web 工作台
npm --prefix remotion ci
npm --prefix web ci
npm --prefix web run build

# 3. 复制内置免版权 CC0 示例工程（可选；空目录亦可直接启动）
cp playlist.example.json playlist.json

# 4. 启动本地工作台（浏览器打开 http://127.0.0.1:8022）
.venv/bin/python server.py
```

### 本地直接预览静态 CC0 互动演示（无需后端）

```bash
VITE_MRV_PUBLIC_DEMO=1 MRV_BASE_PATH=/ npm --prefix web run dev
```

### 测试、压测与真实 Live 评测

```bash
# 检查后端 Schema 与双端 TS 类型是否同步
.venv/bin/python scripts/export_types.py --check

# 运行快速测试套件（API、WAL 状态机、Director、MIR、DSP、架构守卫、Remotion TS）
.venv/bin/pytest -v -m "not slow" --ignore=tests/test_frontend_e2e.py

# 运行后端并发、SQLite WAL、DSP 缓存与 SSE 扇出压测
.venv/bin/python scripts/bench_pipeline.py --markdown

# 运行真实 Live 模型评测（或 --mode offline 跑零成本 CI 管线冒烟检查）
DEEPSEEK_API_KEY="sk-..." .venv/bin/python scripts/run_evals.py --mode live --track director --markdown -
OPENAI_API_KEY="sk-..."   .venv/bin/python scripts/run_evals.py --mode live --track mv_scout --markdown -
```

---

## 合法合规声明

MRV-02 Studio 是一个 **Local-First 的媒体剪辑、MIR 信号分析与确定性视频渲染工作台**。

- 本仓库内置的全部演示音频、封面、歌词与导播拼图均为 **100% 原创 CC0 / 程序化合成素材**。
- 本仓库**不包含任何受版权保护的音视频文件**，**不包含任何第三方平台逆向登录/加密协议**，亦**不内置任何 DRM 规避或灰产音源工具**。
- 可选的公开链接适配器与仓外 `AudioProvider` 扩展接口完全由使用者自行提供与配置；使用者须自行确保拥有对应素材的合法授权，并遵守适用版权法规及第三方平台服务条款。

## 开源协议

基于 [MIT License](LICENSE) 开源。
