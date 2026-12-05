# DanCoder — Local-First Coding Agent Harness (CLI · Desktop · Mobile H5)

DanCoder 是一个开源、本地优先、三端协同（**Ink TUI + Electron 桌面端 + Mobile H5 远程伴侣**）的现代 Coding Agent。它采用 **Core Harness 引擎与 UI 彻底解耦的事件驱动架构**，融合 2025–2026 前沿 Agent Harness 工程实践，原生兼容 Windows / macOS / Linux，支持 OpenAI / Anthropic / Gemini / Azure / DeepSeek / Ollama 等多协议模型。

### 核心亮点（Harness v4）
- **KV-Cache 极致优化**：冻结观察掩码（Frozen Observation Masking）+ Append-Only 工具表 + 精简核心工具集（其余延迟加载）+ 重复读取去重，实测 KV-Cache 命中率 **72%–96%**。
- **确定性速度与容错跃迁**：
  - **Pre-flight 零成本预加载**：自动识别提问中提到的工作区文件，跳过首轮发现往返。
  - **3 级模糊编辑 + 事务性语法回滚**：支持精确 / 空白 / 缩进不敏感匹配，写错 JS/JSON/Python 语法自动回滚不脏盘；支持多文件并发 `edit_file` / `write_file`。
  - **全栈自动验证传感器**：修改 JS/TS/Python/Go/Rust 后自动定向跑单测或 `tsc --noEmit`，通过则 **0 额外 LLM 步数**，失败则精准回传报错。
  - **`read_file` 智能大纲 + 本地 BM25 语义代码搜索（`codebase_search`）**：大文件截断自动附带函数/类行号索引；中大型仓库支持本地磁盘缓存的增量语义检索与 Top-12 核心模块架构自动注入。
- **长任务耐久度与分层加速**：
  - **Fast / Strong 分层模型路由（`fastModel`）**：上下文压缩摘要与只读探索子代理自动走低延迟快模型。
  - **结构化进度锚点 + Failure Ledger + 自动压缩里程碑 `/rewind`**：跨多轮压缩绝不遗忘未完成计划与踩坑记录。
  - **工程可靠性护栏**：90s SSE 流式空闲看门狗、Subagent 并发闸门、自定义 Shell / Git Bash 路径、单个 MCP 连接器启停开关。

### 客观基准实测成绩（Live Model）
| 基准套件 | 覆盖范围 | 通过率 (`pass@1`) | 平均步数 | KV-Cache 命中率 | 工具错误率 |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **6-Dim Diagnostic Radar** (`--suite=diagnostic`) | 定位 / 编辑 / 绿地 / 恢复 / Plan安全 / 快路径 | **6 / 6 (100%)** | 4.2 | 71% | — |
| **Polyglot Multi-Lang** (`--suite=polyglot`) | Python 表达式解析 & TTL-LRU / Strict TS / 450行大文件导航 / 并发池 | **5 / 5 (100%)** | 4.6 | 84% | 21% |
| **SWE-bench Multi-File** (`--suite=swe`) | 60文件语义定位修Bug / 缓存击穿 / 原型污染 / 异步队列死锁 / RFC4180 CSV / 路由优先级 | **6 / 6 (100%)** | 5.0 | 72% | **2%** |

---

## 1. 全景架构

```text
[ entry_input ]  全双工输入路由、分层配置、/命令、!Shell、@文件/目录、Steer 队列
       │  InputEnvelope
       ▼
╔════════════════════════════════════════════════════════════════════════╗
║ core_transform [ring 环形子系统]                                        ║
║   perceive : Cache-First 稳定前缀 + 两级压缩(Micro/Full) + Token 校准    ║
║   decide   : OpenAI 兼容 / 原生 Anthropic 双协议 SSE 流 + 缓存断点 + 重试 ║
║   act      : JSONL 持久化 + 软 Doom-Loop 熔断 + 中断合成 tool_result     ║
╚════════════════════════════════════════════════════════════════════════╝
       │  ToolCallBatch                         ▲  ToolResultBatch (feedback)
       ▼                                        │
╔════════════════════════════════════════════════════════════════════════╗
║ tool_pipeline [pipeline 流水线子系统]                                   ║
║   in   : Schema 校验 + 双轨 Pre-Hook + 细粒度前缀 Permission Gate       ║
║   core : 核心工具(含多段 edit_file / 多模态读图) + 本地/持久 Docker 沙箱 ║
║   out  : 双轨 Post-Hook(含实时诊断) + 头尾截断落盘防爆                   ║
╚════════════════════════════════════════════════════════════════════════╝
       │  AgentEventStream                      ▲  ApprovalDecision (feedback)
       ▼                                        │
[ final_output ] Inline Ink <Static> TUI + 多行输入 + 内联选择器 + Headless

扩展模块 (21 个已验证节点):
  skill_loader (SKILL.md) · memory_store (MEMORY.md)
  mcp_client + multi_protocol_remote_mcp (Stdio + Streamable HTTP MCP)
  plan_tracker (plan.md + exit_plan_mode) · checkpoint_rewind (/rewind)
  subagent_runner + subagent_async_mailbox + subagent_git_worktree
  deferred_tool_search (tool_search) · plugin_loader (.dancoder/plugins/*.mjs)
  lsp_diagnostics · repomap_persistent_lsp (repo_map / find_symbol)
  persistent_lsp_client (Stdio LSP 2.0 + 内置 TS LanguageService)
  multi_source_web_search (Tavily / Brave / SearXNG / DuckDuckGo 降级链)
  headless_schema_watch (--output-schema + --watch 监听自愈)
  native_os_light_sandbox (无 Docker 跨平台 os-sandbox 沙箱)
  multimodal_vision (@image / read_image / Ctrl+V 贴图) · background_pty_tasks (/tasks)
  native_os_sandbox_tui_pro (持久 Docker + /cost USD + 多行 TUI) · eval_harness
```

---

## 2. 快速开始

### 环境要求
- Node.js >= 20（推荐 Node 22/24）
- 任意兼容 OpenAI Chat Completions 协议（OpenAI / DeepSeek / OpenRouter / 本地 Ollama / 自定义中转站）或原生 **Anthropic Messages API**（Claude）的接口

### 安装与全局启动

```bash
npm install
npm run build

# 注册全局命令 `dancoder`（之后可在任意项目目录直接敲 dancoder 启动）
npm link

# 在任意工作目录直接启动交互式 Inline Ink TUI
cd /path/to/your-project
dancoder

# 也可在本仓库开发模式下启动
npm run dev

# Headless 单次模式与 CI 自动化
dancoder -p "帮我检查 src/ 目录结构"
dancoder -p "列出所有 ts 文件" --json
dancoder -p "审计当前项目风险" --output-schema schema.json

# Watch 监听自愈模式（文件变更自动跑测试，失败自动交给 Agent 修复）
dancoder --watch "npm test" --watch-dir src --max-fixes 3

# 一键续接当前目录最近一次会话
dancoder -c
```

> **全局配置**：推荐将个人 API Key 与默认模型保存在 `~/.dancoder/settings.json`（或在 TUI 内用 `/provider` 向导一键保存），这样在任意文件夹运行 `dancoder` 都无需重复配置 `.env`。

---

## 3. TUI 交互与快捷键

| 操作 | 作用 |
| :--- | :--- |
| **`Shift + Tab`** | 一键循环切换权限模式：`default` → `auto-edit`（绿）→ `plan`（洋红） |
| **`/`** | 实时弹出斜杠命令与已发现 Skill 候选菜单（`↑/↓` + `Tab` 补全） |
| **`@`** | 实时模糊搜索工作区**文件、文件夹与图片**（如 `@src/core/`、`@screenshot.png`），提交时自动展开内容、目录树或转为多模态图像块 |
| **`Ctrl+J` 或 `\` + `Enter`** | 在输入框内插入换行，支持多行 Prompt 编辑与多行光标定位 |
| **`!命令`** | 本地直通 Shell 模式，直接在沙箱执行命令而不消耗 LLM Token（如 `!git status`） |
| **运行中继续打字回车** | **Steer 步间转向**：消息入队并在下一个 ReAct Step 自动注入，不打断当前工具 |
| **`Esc` / `Ctrl+C`** | 中断当前流式生成或子进程，并自动补写合成 `tool_result` 保持会话历史合法 |
| **`←` / `→` / `Ctrl+A` / `Ctrl+E`** | 输入框左右移动光标编辑、跳行首/行尾；`↑/↓` 翻阅历史输入 |
| **内联选择器** | 直接敲 `/model`、`/provider`、`/mode`、`/effort`、`/sandbox`、`/rewind` 回车打开可滚动、可打字过滤的选择面板 |

---

## 4. 斜杠命令速查

| 命令 | 说明 |
| :--- | :--- |
| `/plan [task]` | 进入只读规划模式；模型用 `update_plan` 拆解步骤写入 `plan.md`，完成后自动调用 `exit_plan_mode` 弹出审批卡片（选 `1/Enter` 当场切 `auto-edit` 无缝执行） |
| `/execute` | 手动批准当前 `plan.md` 并切出只读模式逐步执行 |
| `/rewind [id]` | 打开 Turn 检查点选择器，一键同步回退**工作区文件修改/新建**与 **`session.jsonl` 对话历史**（零污染 `.git`） |
| `/model [name]` | 拉取 `${baseUrl}/models` 并打开可滚动模型选择器 |
| `/provider [use\|set\|save]` | 打开 Provider 预设选择器（含 `anthropic` 原生协议预设），支持 **`+ custom`** 4 步内联向导热切换并保存到 `~/.dancoder/settings.json` |
| `/effort [none\|low\|medium\|high]` | 切换推理强度（透传 `reasoning_effort`） |
| `/mode [default\|auto-edit\|plan\|bypass]` | 切换权限门控策略 |
| `/sandbox [local\|os-sandbox\|docker]` | 切换本地护栏、**无 Docker 跨平台 `os-sandbox`**（环境变量脱敏 + 进程树强杀 + bwrap/seatbelt）或**会话级持久 Docker 隔离容器** |
| `/config [set <k> <v>]` | 查看或持久化运行参数（`maxContextTokens`、`compactThresholdRatio`、`maxStepsPerTurn`、`toolTimeoutMs`、`dockerImage` 等） |
| `/permissions [remove\|clear]` | 查看或撤销永久放行（`.dancoder/settings.json`）与会话级放行规则 |
| `/lsp` | 查看常驻外部 LSP 服务器与内置 TypeScript LanguageService 状态 |
| `/diff [staged\|path]` / `/commit [hint]` | 彩色行级 Diff 审查，或让 Agent 基于 Diff 拟定规范提交信息并审批提交 |
| `/repomap [dir]` | 生成按跨文件引用中心度排序的结构化代码库地图（顶层符号索引） |
| `/tasks [stop <id>]` | 查看或停止后台守护进程任务（dev server / 监听任务等） |
| `/subagents [cleanup]` | 查看异步/Worktree 子代理状态与 Trace，或清理临时 Git Worktree |
| `/compact [focus]` | 手动触发上下文摘要压缩（写入非破坏性 `summary_anchor`） |
| `/context` / `/cost` | 查看当前上下文估算占比、累计 Token、Prompt Cache 命中率及**估算美元花费（含缓存折扣）** |
| `/resume [sessionId]` | 列出并恢复历史 `session.jsonl` 会话（连同 `plan.md` 与 `checkpoints`） |
| `/skills` / `/<skill-name>` | 列出或直接唤醒已发现的 `SKILL.md` 技能 |
| `/memory [add <topic> <note>]` | 查看或写入跨会话长期记忆（`.dancoder/memory/MEMORY.md`） |
| `/mcp` | 查看已连接的 Stdio / 远程 Streamable HTTP MCP Server 与注册的延迟工具 |
| `/plugins` | 查看已加载的 `.dancoder/plugins/*.mjs` 插件 |
| `/tools` / `/hooks` / `/clear` / `/help` | 查看工具、Hook、清空会话与帮助 |

---

## 5. 配置文件（`.dancoder/settings.json`）

配置按 `CLI 参数 > .env > 项目 .dancoder/settings.json > 用户 ~/.dancoder/settings.json > 默认值` 分层合并：

```json
{
  "model": "gpt-4o",
  "reasoningEffort": "medium",
  "permissionMode": "default",
  "sandboxMode": "local",
  "permissions": {
    "allow": ["run_shell:git status", "run_shell:npm test"],
    "deny": ["run_shell:git push", "run_shell:rm"]
  },
  "hooks": [
    {
      "event": "PreToolUse",
      "matcher": "run_shell",
      "command": "node scripts/check-cmd.mjs"
    }
  ],
  "mcpServers": [
    {
      "name": "fs",
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "."]
    },
    {
      "name": "remote-docs",
      "url": "https://mcp.example.com/mcp",
      "headers": { "Authorization": "Bearer YOUR_TOKEN" }
    }
  ]
}
```

> **外部命令 Hook 协议（兼容 Claude Code）**：通过 `stdin` 接收 JSON 上下文；`exit 0` 放行（stdout 返回 `{"modifiedArgs": ...}` 可改写参数），`exit 2` 拦截并将 `stderr` 反馈给模型自纠。

---

## 6. 扩展开发指南

### 6.1 编写 Skill（`.dancoder/skills/<name>/SKILL.md`）
```markdown
---
name: code-review
description: Review recent diffs for bugs and type safety
---

# Steps
1. Run `git diff` or read modified files.
2. Report concrete issues with file paths and line numbers.
```
启动时自动注入技能目录到稳定前缀，既可由用户敲 `/code-review` 唤醒，也可由模型调用 `load_skill` 按需读取。

### 6.2 编写轻量插件（`.dancoder/plugins/my-plugin.mjs`）
```js
export function setup(api) {
  api.registerTool({
    name: "hello_world",
    description: "Sample plugin tool",
    readOnly: true,
    deferred: false, // 设为 true 时走 tool_search 按需加载
    parameters: {
      type: "object",
      properties: { name: { type: "string" } },
      required: ["name"],
    },
    async execute(args) {
      return `Hello, ${args.name}!`;
    },
  });

  api.registerCommand("hello", "Run sample plugin command", (arg) => {
    return `Plugin says hi to ${arg || "world"}!`;
  });
}
```

### 6.3 委派隔离 Subagent
直接对 Agent 说：
> “用 `delegate_subagent` 并行派 2 个只读子代理，分别分析 `src/core/` 和 `src/tools/` 的设计并汇总。”

子代理在独立上下文窗口和独立 `subagents/<id>/session.jsonl` 中运行，不暴露 `delegate_subagent` 防止递归套娃，仅将精炼报告回传主对话。

---

## 7. 核心工程设计要点（学习索引）

| 机制 | 源码位置 | 关键思路 |
| :--- | :--- | :--- |
| **共享契约** | `src/contracts/types.ts` | 全链路强类型事件、消息、工具与权限契约 |
| **Cache-First + 两级压缩** | `src/core/contextManager.ts` | 不可变前缀 + `prompt_cache_key`；65% 触发零成本 Micro-Compaction，80% 触发 LLM 摘要锚点，并用真实 `promptTokens` EMA 校准 |
| **双协议流式 Provider** | `src/core/llmProvider.ts`, `src/core/anthropicProvider.ts` | 原生 `fetch` SSE 解析；支持 OpenAI 兼容协议与原生 Anthropic `/v1/messages`（含 `cache_control: ephemeral` 断点）、退避重试与 400 溢出紧急压缩 |
| **ReAct 软熔断与中断修复** | `src/core/reactLoop.ts` | `(tool, args_hash)` 死循环纠偏、Steer 落盘、中断自动补写合成 `tool_result` |
| **细粒度前缀权限** | `src/tools/permissionGate.ts` | 剥离 `cd`/`Set-Location` 提取真实命令前缀（如 `run_shell:python`），绝不因放行一次 Shell 放开高危命令 |
| **原子多段编辑 & 持久沙箱** | `src/tools/builtinTools.ts`, `src/tools/sandbox.ts` | `edit_file` 支持 `edits[]` 原子校验回滚；`DockerSandbox` 懒启动会话级持久容器并支持退出销毁；Windows PowerShell UTF-8 封装 |
| **延迟加载 & 远程 HTTP MCP** | `src/tools/toolPipeline.ts`, `src/extensions/mcpClient.ts` | MCP/插件工具默认 `deferred: true` 走 `tool_search` 按需激活；同时支持本地 Stdio 与远程 Streamable HTTP MCP |
| **异步 Subagent & Worktree** | `src/extensions/subagentRunner.ts` | 支持后台异步派生、`check_subagent`/`send_to_subagent` 邮箱追问，以及写任务自动创建独立 `git worktree` 隔离改动 |
| **结构化 RepoMap & 符号查找** | `src/extensions/repoMap.ts` | 零依赖提取 TS/JS/Py/Go/Rust 顶层符号，按跨文件引用中心度排序，提供 `repo_map` / `find_symbol` 工具与 `/repomap` |
| **多模态读图 & 后台任务** | `src/input/vision.ts`, `src/extensions/backgroundTaskManager.ts` | `@image` 与 `read_image` 原生多模态输入；`start/read/stop_background_task` 管理长驻守护进程 |
| **增量快照 `/rewind` & 成本估算** | `src/extensions/checkpointManager.ts`, `src/core/costEstimator.ts` | `PreToolUse` Copy-On-Write 备份联动 `session.jsonl` 回退；按模型定价与缓存折扣实时估算美元花费 |
| **实时诊断** | `src/extensions/lspDiagnostics.ts` | 挂在 `PostToolUse` 上，改完 JSON/Python/TS 即时返回语法与类型错误 |

---

## 8. 开发、测试、基准评测与桌面打包

```bash
npm run typecheck                             # TypeScript 严格类型检查
npm run build                                 # 编译后端 + Electron 桌面端 Web UI
npm test                                      # 运行全量 Vitest 单测（8 files, 52 tests）

# 启动桌面端 / 打包 Windows NSIS 安装包
npm run desktop                               # 启动 Electron 桌面端 + Mobile H5 伴侣网关
npx electron-builder --win nsis               # 生成 release/DanCoder-Setup-0.1.0-x64.exe

# 轨迹与能力诊断评测
npm run eval -- --mock                        # 离线确定性回归评测
node dist/eval/evalRunner.js --suite=diagnostic --report=health.md
node dist/eval/evalRunner.js --suite=polyglot   # Python / TypeScript / JS 多语言真题
node dist/eval/evalRunner.js --suite=swe        # 60 文件语义定位与多文件 SWE-bench 修 Bug 集
```
