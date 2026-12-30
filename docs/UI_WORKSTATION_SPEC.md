# MRV-02 Workstation UI Design & Component Spec

本规范是 MRV-02 工作台（`web/src/`）的唯一前端视觉与交互真值源。新增或改动任何面板、栏目、按钮、标签页与提示文案前，必须严格参照本规范，并由 `tests/test_architecture_rules.py` 在 CI / `pytest` 中自动门禁校验。

---

## 1. 信息层级与排版规格（Typography Hierarchy）

所有同层级元素必须使用同一套组件与 CSS 类，严禁混用字号与字体：

| 层级 | 用途 | 必须使用的组件 / 类名 | 视觉特征 | 语言规范 |
|---|---|---|---|---|
| **L1 一级模块 / Bay 标题** | 面板大标题（`MONITOR`、`TAPE`、`LYRICS`、`OFFSET`、`COPY`、`OVERLAYS`、`RHYTHM & HOOK`、`ENTRY & CUE`、`LOOK`、`TRACK DETAILS`、`INPUT SOURCE`、`MEDIA STATUS`） | `<Bay title="...">` 或 `<PanelLegend legend="..." />`（默认自带 `.print-legend`） | `Archivo Print` 丝印宽体、`font-stretch: 125%`、`uppercase`、`letter-spacing: 0.08em` | **纯英文大写** |
| **L2 二级区块 / 控件标题** | Bay 内部的区块或字段标题（`BPM`、`HOOK`、`TRANSITION`、`VISUAL STAGE`、`MODIFIERS`） | `.fx-block-title` | 紧凑加粗无衬线大写、左对齐、与右侧状态标签（`.te-tag`）同行 | **纯英文大写** |
| **L3 三级分组标签** | 控件组小标题（`SURFACE & MOTION`、`AUDIO VISUALIZER`、`ATMOSPHERE & TYPE`、`LAYOUT`、`MATERIAL PRESET`、`FONT FAMILY`、`COPY ALIGN`、`TEXT SHADOW`、`ENTRY MOTION`、`BACKGROUND SOURCE`、`WAVEFORM STYLE`、`GLITCH STYLE`） | `.fx-rack-group-title` / `.fx-companion-matrix-label` | 小号低饱和度大写分组眉标 | **纯英文大写** |
| **L4 数值 / 遥测读数** | 时间码、BPM、调性、百分比、倍率、偏移量 | `.mono`（`tabular-nums`） | 等宽数字对齐，不随数字跳动 | **数字 + 英文单位** |
| **L5 正文 / 悬浮说明 / 提示** | 歌词、推荐文案、选项下拉内容、Toast、悬浮气泡说明 | 默认无衬线正文 / `.control-tooltip` | 清晰易读 | **中文为主** |

> **铁律**：绝不把 `.print-legend`（L1）用在 Bay 内部的子字段标题上，也绝不把裸 `<span>` 代替 `<PanelLegend>` / `<Bay>` 当一级标题。

---

## 2. 按钮、图标与分段开关规范（Buttons, Icons & Segmented）

### 2.1 按钮形态
- **默认纯图标键**：使用 `<IconKey icon="..." label="中文说明" />` 或 `<TactileButton className="icon-key">` + `lucide-react` 图标（常规 `14–16px`，`xs` 键 `11–12px`，`strokeWidth={2}`）。
- **图标 + 英文硬件短标**：当纯图标不足以区分语义时，使用 **图标 + 极简英文大写短标**（不超过 1–2 个词）：
  - 顶栏：`SAVE`、`Studio`、`MP4`、`HUD`、`FX`、`3D` / `2D`、`FRONT`
  - 节拍与对拍：`BPM`、`÷2`、`×2`、`+0.5`、`SYNC IN`、`SYNC OUT`、`SYNC ALL`、`CUE`、`1T`、`2T`
  - 作用域与操作：`TRACK`、`CLIP`、`GLOBAL`、`INHERIT`、`RESET`、`IMPORT`、`EXPORT`、`AUTO`、`MANUAL`、`SEC`、`BEAT`、`ALL`、`BILI`、`YT`、`NETEASE`、`QQ`、`REPLACE`、`1080P COVER`、`AUDIO + LRC`
- **禁止**：工作台主操作区（`modals/` 弹窗和批量抽屉菜单项除外）的小按键和 `<Segmented>` 选项中**禁止出现中文文字标签**。

### 2.2 统一中文悬浮气泡（`.control-tooltip`）
- 全站所有交互按钮、分段选项、图标徽章统一通过 `ControlTooltip`（`popover="manual"`）渲染即时悬浮气泡，**禁止出现纯英文提示文案**。
- **自动接入机制**：
  - `<IconKey label="中文说明" />` 自动绑定 `data-control-tooltip`。
  - `<TactileButton title="中文说明">` 无论内容是纯图标还是英文短标，自动把 `title` 转为 `data-control-tooltip` 并清空原生 `title`（防止双气泡）。
  - `<Segmented options={[{ value, label, icon?, tooltip: '中文说明' }]} />` 无论是否有 `icon`，自动在选项上绑定 `data-control-tooltip`。
  - 原生 `<button>` / `<span>` 徽章直接写 `data-control-tooltip="中文说明"`，不写原生 `title`。
- **跨平台快捷键写法**：提示中涉及修饰键时必须同时标明 Mac / Win（如 `⌥ Option / Alt`、`⌘ / Ctrl + S`）。

---

## 3. 固定工作台栏目与职责（Workstation Layout）

### 3.1 左侧 Track Rack
- 顶部：`TRACK RACK` + 折叠键 + `ALL / MISS (N)` 分段筛选。
- 列表：首项 `INTRO`（开场白、序号正序/倒序方向与全局转场），其余为曲目卡（带 `V / N / L / B` 状态灯、`BPM · 调性` 读数及相对当前选曲的和谐度高亮）。
- 底部：就绪计数 + 新增曲目 `+` 图标键。

### 3.2 中间 Monitor + TAPE
- **顶栏（Topbar）**：左侧品牌铭牌 `MRV-02`；右侧依次为 **单曲 / 序列模式切换开关**（`Track Edit / Sequence Edit`）→ `SAVE` → `Studio` → `MP4`。
- **曲目命令栏（`.deck-command-bar`）**：左侧为曲目编号、歌名、歌手与时长；右侧为 **右侧 Inspector 的 5 个（单曲）/ 3 个（序列）纯图标 Tab 栏** + **撤销 / 重做（↶ ↷）**。
- **Monitor 标题栏**：左侧仅放 `MONITOR`；右侧为片段胶囊区（`clip-list` + `+` / 删除）| `FX` 预览切换 | 全屏键（Sequence 模式右侧为 `SYNC ALL` | 全屏键）。
- **Monitor OLED 屏顶栏（`.screen-bar`）**：
  - 左侧：当前时间 / 总时长。
  - 右侧：未保存预览横幅（`✓ / ×`）→ 缩放复位胶囊（`Nx ↻`）→ **媒体遥测读数（`7.26MB · -14 LUFS` / `N TRACKS · 60 FPS · ≈ XXMB`）** → **OLED 节拍与调性读数（`128.0 BPM · 8B`，`MonitorBeatReadout`）** → 模式与片段编号（`SOURCE / FX / SEQUENCE · Clip i/n`）。
- **TAPE 区域**：
  - 单曲模式与 Sequence 模式统一采用 `60px` NLE 时间轴外框：`16px` 顶部时间标尺（`TC` + 自适应刻度 + 播放头帽 `▼`）+ `44px` 轨道主体 + `18px` 独立轨道头（`M` 或 `A / B`），`Track Edit ↔ Sequence 1T ↔ Sequence 2T` 切换 **0px 跳动**。
  - 单曲模式轨道主体为 `44px` 波形带（兼容视频与纯音频音源）+ 顶部橙色 `▼` 高潮标记（与 HOOK 1-to-1 对应）+ 底部绿色 `▲` 节拍标记（仅缩放后在选中片段内显示，大三角 = 强拍，小三角 = 普通拍）。
  - Sequence 模式：
    - `1T` 模式按 `revealFrame` 切分 `44px` 相邻波形与节拍，绘制转场斜纹带与对拍竖线（绿实线 = 已对齐 ±35ms，琥珀虚线 = 未对齐），交接线两侧提供裁剪手柄（聚焦后方向键 1 帧、`Shift` + 方向键半秒）。
    - `2T` 模式为 `22px + 22px` 无波形 A/B 双轨：点击/拖动标尺移动播放头，点击片段仅选曲；水平拖拽片段调整 `audio_overlap`（拖动时锁定时间比例不漂移，支持 `0s`/播放头/强拍磁吸）；每个片段内置左右边缘 `IN / OUT` 修剪柄与顶部淡入淡出角点；重叠区显示可点击试听标签。
  - 下方将播放控制、对拍衔接、`1T / 2T` 切换（`2T` 附带节拍吸附磁铁键）与片段跳转合并为单行恒定高度 `var(--key-h-s)`（`28px`）的硬件传输栏（`.sequence-unified-transport`），避免缩放跳动并最大化预览画面高度。
  - 单曲传输栏：播放 / 循环 / 片段聚焦 / 强拍吸附（磁铁）+ `IN / OUT` 时间读数与 `I / O` 打点键。

### 3.3 右侧 Inspector（单曲 5 Tab / 序列 3 Tab，Tab 栏已上移至曲目命令栏右侧）
所有 Tab 均采用 `<Segmented>` **纯图标 + 中文悬浮气泡**：
1. **Source（`folder`）**：`TRACK DETAILS`（基础元数据）→ `INPUT SOURCE`（`Video URL / Cover Video / Local File` 纯图标切换 + `ALL / BILI / YT`）→ `MEDIA STATUS`。
2. **Lyrics & Copy（`file-text`）**：`LYRICS`（逐行跳转 + 对齐到播放头）→ `OFFSET`（旋钮 + `− / + / 0` + 魔棒图标 DTW 自动对齐）→ `COPY`（`AUTO / MANUAL`）。
3. **Stage & FX（`sparkles`）**：`LOOK`（`VISUAL STAGE` 编码器 + `MODIFIERS` 三组矩阵）。
4. **Entry & Cue（`arrow-left-right`）**：
   - `RHYTHM & HOOK`：BPM 输入与置信度、`÷2 / ×2 / +0.5 / ↻`、HOOK 下拉选择；
   - `ENTRY & CUE`：`TRANSITION`（画面）与 `AUDIO MIX`（音乐）各用旋钮和 LED 显示。中间放 `SYNC IN` / `SYNC OUT` / `CUE`，音乐编码器右侧保留预渲染图标键；其余控件为 Black Interlude / Cue Warning / Audio Overlap / Audio Fade。
5. **Overlays（`layers`）**：`OVERLAYS`（标题栏右侧同行放置「添加模糊 / 上传素材 / 保存」三个图标键）+ 时间轴 + 属性编辑。

---

## 4. 关键 CSS 防坑约束
1. **立体键帽阴影裁切**：任何包含 `TactileButton` / `.clip-pill` 且需要 `overflow-x: auto` 的横向滚动容器，必须使用「正 padding + 等量负 margin」（如 `padding: 4px 6px 6px 4px; margin: -4px -6px -6px -4px;`），防止立体阴影被裁成直角。
2. **`.print-legend` 点击穿透**：浅色主题 `.print-legend` 仅用于纯展示标题文字（自带 `pointer-events: none`），禁止包裹可点击按钮；`workstation-print.css` 已对 `.print-legend :is(button, a, input, select)` 兜底 `pointer-events: auto`。
3. **固定高度防跳动**：随缩放/筛选显隐的工具条（如 `sequence-junction-bar`、`tape-readout`）必须保持固定高度，不得在渲染中条件卸载导致上方 Monitor 跳动。
4. **全局隐藏原生滚动条**：主工作台（`.shell`）、HUD / FX 两个副机台（`.hud-companion` / `.fx-companion`）、弹窗、抽屉与内部列表一律隐藏原生滚动条（`scrollbar-width: none; -ms-overflow-style: none;` 与 `::-webkit-scrollbar { display: none; }`），禁止再设置 `scrollbar-width: thin` 或 `scrollbar-gutter: stable`，同时保留滚轮与触控板滚动。
5. **工作区按钮统一等高**：三栏工作区（左栏 Track Rack、中栏 Monitor 工具条与传输栏、右栏 Inspector）内所有方形图标键与同行按钮一律统一为 `var(--key-h-s)`（`28px`），仅顶栏（Topbar）主操作键保持 `var(--key-h-m)`（`32px`）。
6. **CSS `@layer` 声明顺序**：`web/index.html` 必须在所有 `<link rel="stylesheet">` 之前内联声明 `<style>@layer base, layout, components, theme;</style>`，防止 Vite 分包拆分导致层级覆盖顺序反转。

---

## 5. 自动化门禁
- `tests/test_architecture_rules.py` 会在每次 `pytest` 与 CI 运行时自动拦截：
  1. `test_web_ui_tooltips_are_chinese_and_segmented_labels_stay_iconic_or_english`：拦截任意 `title=` / `data-control-tooltip=` / `tooltip:` / `IconKey label=` 里的纯英文提示，以及工作台 `<Segmented>` 中的中文 `label:`；
  2. `test_web_html_declares_css_layer_order_before_stylesheets`：确保 `web/index.html` 在样式表之前声明 `@layer` 顺序。
