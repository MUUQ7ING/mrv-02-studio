# MRV-02 Studio — 混合智能编排与确定性音视频生产工作台

[English](README.md) · [简体中文](README.zh-CN.md) · [架构文档](docs/ARCHITECTURE.md) · [压测与评测](docs/BENCHMARKS.md) · [使用指南](docs/USER_GUIDE.md)

[![CI](https://img.shields.io/badge/CI-pytest%20%2B%20TS%20%2B%20AST%20Guards-22c55e)](#可验证工程指标)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B-3776ab)](#快速开始)
[![React 19 + Remotion 4](https://img.shields.io/badge/Frontend-React%2019%20%2B%20Remotion%204-ff5e2b)](#系统架构)

**MRV-02 Studio** 是一个 Local-First 的 AI 辅助确定性音视频编排与生产工作台。项目将 **混合多模态 AI 与音乐信息检索（MIR）感知**、**稳健的本地后端工程底座** 以及 **浏览器预览与 1080p 60 fps 导出同源的确定性 Remotion 渲染引擎** 融为一体。

> **免部署 CC0 在线互动演示（零后端依赖 · 0 个 HTTP 501）**
> 内置 3 首原创免版权 CC0 合成器电子乐（`120 / 124 / 128 BPM`，Camelot `8B → 8B → 9B`）、离线生成的真实 MIR 节拍网格与波形、预渲染 48 kHz PCM WAV 交接混音、实时 FFT 音频视效，以及交互式 **AI Director / Contact Sheet 轨迹回放**（支持一键应用 `PlaylistChanges` 补丁并 50 步撤销）。
>
> **顶部灵动岛一键场景切换**：
> `[AI DIRECTOR]` 查看谐波排序、受限 DSL 补丁与 QA 自修复回放（支持应用与撤销） · `[BEAT SYNC]` 体验 Sequence 强拍齐拍与 48 kHz PCM WAV 无缝跨曲混音 · `[3D / FX]` 切换程序化 WebGL2 硬件工作台与 FX 实时参数副机。

---

## 两大核心工程支柱

### 支柱 A — 混合 AI 智能编排、MIR 感知与评测闭环

- **免下载三帧导播总览图（Director Contact Sheet 视觉压缩）**：无需下载完整候选视频，也无需发送 12 张独立图片。`backend/mv_scout.py` 采样 20% / 50% / 80% 时间轴三帧，先通过本地像素 MAD 动态度过滤静态封面，再将候选拼合为单张带编号的 4×3 导播总览图（`detail: "low"`）一次完成 VLM 视觉重排（`0.68 VLM + 0.32 Heuristic` 融合），并具备四级优雅降级（`agent_vlm → agent_llm → heuristic_storyboard → heuristic`）。
- **纯标准 API 接入与 Prompt Injection 隔离**：仅支持标准 OpenAI 兼容 HTTP API（云端 BYOK 或免密本机 Ollama / vLLM；彻底移除本地 CLI 子进程执行面）。所有外部非信任元数据均经 `sanitize_untrusted_text` 清洗截断并由 `<untrusted_data>` XML 边界隔离。
- **神经 + 纯 NumPy 混合 MIR 引擎**：通过独立子进程隔离 `CPJKU/beat_this`（RoPE Transformer）与 `pychorus`，支持 `--batch-stdin` 批量摊销模型冷启动；同时提供零依赖纯 NumPy 兜底（STFT + 低频通量 + Ellis DP 节拍追踪 + Camelot 24 调性检测）。
- **非线性 MV 歌词 DTW 同步**：基于 CENS 特征与 MrMsDTW（`scripts/sync_mv_lyrics_worker.py` 含纯 NumPy 兜底），按残差分布自动决策全局线性 `lyrics_offset` 或逐行非线性时间戳重映射，并保留 `orig_time` 保证重跑幂等。
- **Playlist Director Agent（`backend/director_agent.py` + `backend/qa_verifier.py`）**：有界 ≤4 步状态图编排（`MIR_ROUTE` Held-Karp DP 谐波排序 → Strict JSON Schema 编导生成 → 纯内存 `qa_verifier` 强拍自修复闭环 → `WAITING_APPROVAL` HITL Patch Diff 并直连前端 50 步撤销栈），配套双轨离线/实盘评测框架（`scripts/run_evals.py`）。

### 支柱 B — 稳健本地后端底座与确定性多媒体渲染引擎

- **三端单一真源契约**：`backend/schema.py`（Pydantic v2、禁用 `inf/nan`、确定性 UUID5 `song_id`）通过 `scripts/export_types.py` 向 `web/` 与 `remotion/` 同步生成 TypeScript 类型，并在 CI 中以 `--check` 阻断契约漂移。
- **SQLite WAL 持久化任务状态机与全链路可观测性**：基于 `JobStore` / `WorkerBackend` Protocol 抽象的四表工作区数据库（`jobs`、`job_steps`、`job_events`、`llm_traces`），支持步骤级 `input_hash` Checkpoint、重启孤儿任务恢复（`RUNNING → INTERRUPTED`）、非阻塞 `WAITING_APPROVAL` 一次性令牌审批、`Last-Event-ID` 断线续传 SSE、JSONL 轮转日志（`contextvars` 贯穿链路 ID）以及 `/healthz`、`/readyz`、`/api/metrics`。
- **类数据库级本地并发一致性与崩溃安全**：基于 canonical SHA-256 `revision` 的乐观锁（冲突返 409 + `PlaylistChanges` 细粒度合并）、防异步任务 Lost Update 的业务键重定位回写、`mkstemp → fsync → os.replace` 崩溃安全原子写、跨项目引用计数媒体 GC，以及音频交接与渲染缓存的磁盘 LRU 容量回收。
- **安全边界与资源加固**：默认 fail-closed loopback / LAN 随机令牌鉴权（`HttpOnly` + `SameSite=Strict` + `hmac.compare_digest`）、SSRF DNS 异常 fail-closed 拦截、媒体上传流式大小上限 + 扩展名白名单 + 魔数/`ffprobe` 流校验。
- **无 Priming 48 kHz PCM WAV DSP 与双时钟解耦**：预渲染无压缩 PCM WAV 交接桥段（Cytomic SVF 对数扫频、160 Hz LR2 低频互换、BPM 同步回声）彻底消除 AAC ~21 ms priming 切点爆音；`AudioTransitionLayer.tsx` 提前拉取 Blob URL 并锁定播放源，在回拖重播时保持 Web Audio 时钟稳定。
- **100% 确定性端到端渲染**：浏览器实时 `<Player>` 与离线 1080p 60 fps MP4 导出共享同一套 React/TS 渲染树（`remotion/src/`），内置 30 s 滑窗共享 FFT LRU 缓存、全量 `remotion/src/` 禁 `Math.random`/`Date.now` CI 门禁，以及 `scripts/qa_junctions.py` 逐帧揭开精度核验。
- **创意工程差异化优势（严格控幅 ≤10%）**：Braun / Teenage Engineering 风格硬件感交互工作台，零外部 3D 模型纯程序化 WebGL2 PBR 机箱 + 自定义 OLED 玻璃着色器 + `matrix3d` 逆矩阵 DOM 透视投影，并以 **Design-as-Code** 规范（`docs/UI_WORKSTATION_SPEC.md`）接入 AST/正则 CI 门禁。

---

## 系统架构

```mermaid
flowchart TB
    subgraph Client["Web 工作台 (React 19 + WebGL2 + Remotion Player)"]
        UI["2D / 程序化 3D 硬件工作台与灵动岛"]
        Player["共享确定性 Remotion 渲染器 (60fps + 滑窗 FFT)"]
        Demo["静态 CC0 演示与 AI 轨迹回放层"]
    end

    subgraph API["FastAPI 网关与契约层 (server.py + api/)"]
        Auth["Loopback / LAN 令牌鉴权与流式上传校验"]
        Schema["Pydantic v2 单源契约 -> export_types.py"]
        SSE["背压 SSE 事件流与 Revision 乐观锁"]
    end

    subgraph AI["支柱 A: 混合 AI 与 MIR 感知层"]
        Scout["纯 API 多模态寻片 (4x3 导播图 + XML 边界隔离)"]
        Director["Playlist Director Agent (Held-Karp DP + qa_verifier 自修复)"]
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
    API --> Scout
    API --> Director
    API --> MIR
    MIR --> DSP
    Director --> Render
    API --> Store
    DSP --> Render
```

---

## 60 秒核心 Demo 演示节奏

| 时间窗 | 展示章节 | 核心工程信号 |
| --- | --- | --- |
| `00–08s` | **成片倒叙开场** | 2 首原创 CC0 合成器曲目 1080p 60 fps 强拍丝滑转场成片（逐词歌词 + 实时 FFT 视效） |
| `08–24s` | **AI Director 与 HITL Diff** | MIR 析出 BPM/Camelot → Playlist Director 生成谐波排序 + 受限 DSL + `qa_junctions` 自修复 → 一键应用与 50 步撤销 |
| `24–30s` | **三帧导播图降本亮点** | 单张 4×3 导播总览图一次 VLM 调用排除静态音频封面陷阱 |
| `30–46s` | **全栈后端与 DSP 精度** | Sequence 波形强拍对齐（`±35 ms`）、画面/音乐转场独立控制、预渲染 PCM WAV 交接与实时状态流 |
| `46–54s` | **确定性同帧一致** | FX 副机旋钮实时调参与离线 MP4 导出像素级一致 |
| `54–60s` | **审美护城河与工程验证** | 轻旋 3D 硬件机箱 3 秒 → 定格 `pytest` + AST 门禁全绿与系统架构图 |

---

## 可验证工程指标

| 维度 | 实测指标 | 验证命令 / 来源 |
| --- | --- | --- |
| **自动化测试基线** | **169 条快速 pytest 用例全绿**（含 Playwright E2E 共 250+ 条：WAL 状态机、Director HITL、并发 OCC、MIR/DTW、DSP、Remotion TS） | `.venv/bin/pytest -v -m "not slow" --ignore=tests/test_frontend_e2e.py` |
| **架构与合规自动门禁** | **11 条 AST / 正则守卫**（分层边界、`remotion/src/` 全量确定性、UI 规范、只读应用目录、合规禁词） | `.venv/bin/pytest -v tests/test_architecture_rules.py` |
| **后端并发与持久性压测** *（本机实测）* | **0 丢更新**（OCC `442.3 ops/s`）· **`28.8k jobs/s`** 单进程 SQLite WAL 本机入队 · **`0.92 ms`** 崩溃恢复 · 20 并发 SSE **0 丢消息** | `.venv/bin/python scripts/bench_pipeline.py --markdown` |
| **48 kHz PCM WAV DSP 交接** *（本机实测）* | 3 段交接冷渲染 **`720 ms`** · 内容寻址缓存命中 **`0.71 ms`**（`0 ms` AAC priming 漂移，256 MB LRU） | `.venv/bin/python scripts/bench_pipeline.py --markdown` |
| **AI 管线与系统不变式** | Held-Karp DP 暴力验优（`N ≤ 12`）；纯内存 `qa_verifier` `< 20 ms` + 确定性兜底保证合法输出；4×3 导播图 `85` vs `12 × 85` 视觉 Token *（按定价公式推导）*；真实模型准确率由 `--mode live` 实测 | [docs/BENCHMARKS.md](docs/BENCHMARKS.md) |
| **三端契约一致性** | 单一 Pydantic Schema → Web & Remotion 双端 TS 自动同步 | `.venv/bin/python scripts/export_types.py --check` |
| **免版权静态在线演示** | **`1.35 MB` 总包体**（3 首原创 CC0 曲目、MIR 节拍/波形/歌词、2 段 PCM WAV 交接、AI 回放轨迹；**0 个 HTTP 501**） | `VITE_MRV_PUBLIC_DEMO=1 npm --prefix web run build` |

---

## 快速开始

环境要求：**Python 3.10+**、**Node.js 22+**、**FFmpeg**。

```bash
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

### 测试与工程门禁

```bash
# 检查后端 Schema 与双端 TS 类型是否同步
.venv/bin/python scripts/export_types.py --check

# 运行快速测试套件（API 状态机、MIR、AI、DSP、架构守卫、Remotion TS）
.venv/bin/pytest -v -m "not slow" --ignore=tests/test_frontend_e2e.py

# 运行后端并发、SQLite WAL、DSP 缓存与 SSE 扇出压测
.venv/bin/python scripts/bench_pipeline.py --markdown

# 运行离线 AI 管线集成冒烟检查（oracle-mocked）或填入密钥实测真实模型
.venv/bin/python scripts/run_evals.py --mode offline --markdown -
DEEPSEEK_API_KEY="sk-..." .venv/bin/python scripts/run_evals.py --mode live --track director --markdown -

# 干跑交接揭开帧数学模型 QA 检查
.venv/bin/python scripts/qa_junctions.py --dry-run
```

---

## 已完成里程碑与后续扩展

- [x] **SQLite WAL 四表持久化任务状态机**（`jobs`、`job_steps`、`job_events`、`llm_traces`）：步骤级 Checkpoint 断点续传、分资源细粒度并发锁、崩溃恢复与 `Last-Event-ID` 断线续传 SSE。
- [x] **企业级可观测性**：结构化 JSONL 轮转日志（`contextvars` 贯穿 `request_id / job_id / step_id`）、`/healthz`、`/readyz` 与 `/api/metrics`（含 LLM Token 与成本账本）。
- [x] **Playlist Director Agent 与 Live HITL 交互**：有界 ≤4 步混合编排（Held-Karp DP 谐波排序 → Strict JSON Schema 生成 → `qa_verifier` 强拍自修复 → `WAITING_APPROVAL` 局部勾选审批与 50 步撤销）。
- [x] **后端压测基线与双轨 Eval 框架**：本机后端并发/WAL/DSP/SSE 压测（`scripts/bench_pipeline.py`）与双轨 Eval 框架（`scripts/run_evals.py`，区分 CI 离线管线集成检查与 BYOK `--mode live` 实测）已完整沉淀至 [docs/BENCHMARKS.md](docs/BENCHMARKS.md)。
- [ ] **云端 Worker 扩展实现（可选）**：基于现有 `JobStore` / `WorkerBackend` Protocol 无侵入接入 PostgreSQL 与分布式渲染 Worker。

---

## 合法合规声明

MRV-02 Studio 是一个 **Local-First 的媒体剪辑、MIR 信号分析与确定性视频渲染工作台**。

- 本仓库内置的全部演示音频、封面、歌词与导播拼图均为 **100% 原创 CC0 / 程序化合成素材**。
- 本仓库**不包含任何受版权保护的音视频文件**，**不包含任何第三方平台逆向登录/加密协议**，亦**不内置任何 DRM 规避或灰产音源工具**。
- 可选的公开链接适配器与仓外 `AudioProvider` 扩展接口完全由使用者自行提供与配置；使用者须自行确保拥有对应素材的合法授权，并遵守适用版权法规及第三方平台服务条款。

## 开源协议

基于 [MIT License](LICENSE) 开源。
