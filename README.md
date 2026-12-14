# DanCoder — Local-First Multi-Agent Coding Workspace (Desktop · CLI · Mobile H5)

DanCoder 是一个开源、本地优先、三端协同（**Electron 桌面端 + Ink TUI + Mobile H5 远程伴侣**）的现代多 Agent 工程工作台。它采用 **Core Harness 引擎与 UI 彻底解耦的事件驱动架构**，融合 **TermCanvas（空间无限画布活窗口）+ Orca（Git Worktree 隔离与 Diff 审阅闭环）+ 经典 DAG 自动化流水线**，原生兼容 Windows / macOS / Linux。

---

## 核心特性（v0.2.0）

### 1. Agent 空间工作台（Spatial Workspace — TermCanvas + Orca 融合）
- **无限缩放空间画布**：告别低代码填表与繁琐模板变量，在暖中性灰画布上直接摆放一个个**独立可交互的 Agent / 终端 / 需求便签窗口**，支持拖拽、缩放、小地图导航与本地布局持久化。
- **单窗口三视图闭环**：每个 Agent 窗口内置 **`对话`（直接人话发任务）| `终端`（按需挂载 `xterm.js` PTY，离开自动释放保 60fps）| `Diff`（行级代码批注一键发回本窗口修复 + 一键合并分支）**。
- **Lead 自动拆解编排**：输入一句总需求，AI 自动在画布上生成「需求便签 → 2–4 个独立 Git Worktree 并行窗口 + 自动连线」并并发开跑。
- **多 Agent 并行赛马（Racing）**：同一份需求同时派给不同底座（如 Codex vs Antigravity）在独立 Git Worktree 分支并行实现，跑完并排对比 Diff、一键合并胜出分支。
- **经典 DAG 自动化流水线**：保留一键切换入口，支持 Start / Agent / Shell / Condition / Loop 自愈 / Merge / Approval / HTTP / Tool / ImageGen / Subworkflow 全套确定性节点与断点续跑。

### 2. 官方账号免 API Key 登录 & 多 ACP 本地运行时
- **官方 OAuth 直连 DanCoder 底座**：内置统一 `OAuthCredentialStore`（PKCE / RFC 8628 Device Flow + 自动刷新令牌），开箱支持 **ChatGPT 官方**、**GitHub Copilot**、**Qwen 官方账号（国内直连）** 与 **OpenRouter 官方**，登录后一键设为当前主力模型。
- **本地 CLI Agent 运行时（ACP）**：自动探测本机 **Antigravity (`agy`) / Codex CLI / Gemini CLI / Claude Code** 版本与登录态，支持一键拉起官方登录、主聊天栏快捷引擎切换，以及 BYOK（用已配置模型驱动外部 CLI）。

### 3. Harness v4 极致速度、容错与性能工程
- **KV-Cache 极致优化**：冻结观察掩码 + Append-Only 工具表 + 延迟工具加载（`tool_search`），实测 KV-Cache 命中率 **72%–96%**。
- **确定性速度与容错**：Pre-flight 文件预加载、3 级模糊编辑 + JS/JSON/Python 事务性语法回滚、全栈自动验证传感器、本地 BM25 语义代码搜索（`codebase_search`）与跨文件符号地图（`repo_map`）。
- **高并发与流畅 UI 治理**：会话磁盘指纹索引 + Worker 线程扫描 + 串行原子写入、SSE 2MB 背压与按会话订阅、前端按帧流式合并与 400 条首屏分页、跨供应商/工具/子代理三层并发限流。
- **桌面宠物微助手**：全局热键 `Alt+Space` 呼出橘猫桌宠，支持极速微问答、实时剪贴板/截屏识别（兼容 Electron 45 Web Clipboard API）与拖放文件一键派发。

### 4. 4 层自动化工程门禁（`AGENTS.md`）
- `pre-commit` → `pre-push` → GitHub Actions CI → `AGENTS.md` 契约四层联动，自动校验 **6 层单向架构 DAG**、**新文件 `<= 600` 行 / 存量文件棘轮**、**零原生 `<select>`** 与前后端全量 TypeScript + Vitest 回归（**69 个测试文件，364+ 用例**）。

---

## 客观基准实测成绩（Live Model）

| 基准套件 | 覆盖范围 | 通过率 (`pass@1`) | 平均步数 | KV-Cache 命中率 | 工具错误率 |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **6-Dim Diagnostic Radar** (`--suite=diagnostic`) | 定位 / 编辑 / 绿地 / 恢复 / Plan安全 / 快路径 | **6 / 6 (100%)** | 4.2 | 71% | — |
| **Polyglot Multi-Lang** (`--suite=polyglot`) | Python 表达式解析 & TTL-LRU / Strict TS / 大文件导航 / 并发池 | **5 / 5 (100%)** | 4.6 | 84% | 21% |
| **SWE-bench Multi-File** (`--suite=swe`) | 60 文件语义定位修 Bug / 缓存击穿 / 原型污染 / 异步队列死锁 / CSV / 路由 | **6 / 6 (100%)** | 5.0 | 72% | **2%** |

---

## 快速开始

### 方式一：下载桌面端安装包（推荐）
前往 [GitHub Releases](https://github.com/sunhy339/danCoder/releases) 下载最新版 `DanCoder-Setup-x.y.z-x64.exe` 安装即可。
打开后进入 **设置 → 模型配置**：
- 可直接通过 **ChatGPT / GitHub Copilot / Qwen / OpenRouter 官方登录** 免 Key 使用；
- 或直接复用本机已登录的 **Antigravity / Codex / Gemini** CLI 运行时；
- 也支持在「自定义 API Key 与中转」中配置 OpenAI / Anthropic / Gemini / DeepSeek / Ollama / Azure。

### 方式二：源码运行（Desktop + CLI + Mobile H5）
```bash
# 环境要求：Node.js >= 20（推荐 Node 22/24）
npm install
npm --prefix web install
npm run build

# 启动 Electron 桌面端（内置工作台、空间画布、桌宠与 Mobile H5 网关）
npm run desktop

# 注册全局 CLI 命令 `dancoder`（支持 Ink TUI 与 Headless / ACP 模式）
npm link
cd /path/to/your-project
dancoder
```

### CLI 与 Headless 自动化常用命令
```bash
dancoder -c                                            # 续接当前目录最近一次会话
dancoder -p "审计 src/ 架构边界" --json                 # Headless JSON 输出
dancoder -p "输出安全风险" --output-schema schema.json  # 强 Schema 校验 + 自动自愈
dancoder --watch "npm test" --watch-dir src            # 监听文件变更自动跑测并修复
dancoder --acp                                         # 作为标准 ACP Server 接入外部客户端
```

---

## 核心目录结构（6 层单向 DAG）

```text
src/
  contracts/   # 纯共享类型与 Schema（零向下依赖）
  core/        # ReAct 循环、多协议流式 Provider、OAuth 认证层 (auth/)、会话索引与并发限流
  tools/       # 原子编辑、沙箱 (local / os-sandbox / docker)、权限门控、浏览器/截屏工具
  workflow/    # DAG 校验、NodeExecutorRegistry、Git Worktree 隔离、Hydra 结果契约
  extensions/  # ACP 多底座管理、本地运行时探测、Subagent、LSP、RepoMap、MCP、Skill、Memory
  input/       # AgentController 与模块化斜杠命令 (commands/)
  desktop/     # HTTP/SSE Bridge、模块化路由 (routes/)、PTY、Mobile H5 网关、IM Bot
  ui/          # Inline Ink TUI
web/src/
  features/    # Feature-Sliced 前端：spatial/、workflow/、settings/、chat/、pet/、connectors/、app/
electron/      # Electron 主进程、Preload 与桌宠窗口控制
scripts/       # 自动化架构门禁 (check-arch.mjs + arch.config.json)
```

---

## 开发、验证与打包

```bash
npm run check:arch       # 架构分层 DAG + 文件行数棘轮 + UX 门禁
npm run typecheck        # 后端 + 前端 TypeScript 严格类型检查
npm run build            # 编译后端与桌面端 Web UI
npm test                 # 运行全量 Vitest 单测（69 files, 364+ tests）
npm run dist:win         # 打包 Windows NSIS 安装包（release/DanCoder-Setup-0.2.0-x64.exe）

# 离线/实盘评测套件
npm run eval -- --mock
node dist/eval/evalRunner.js --suite=swe
```

## License

MIT
