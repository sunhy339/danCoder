export interface SkillEntry {
  name: string;
  description: string;
  scope: string;
  source?: string;
  filePath: string;
  body: string;
}

export interface ConnectorEnvField {
  key: string;
  label: string;
  placeholder: string;
}

export interface ConnectorPreset {
  id: string;
  name: string;
  desc: string;
  category: "办公协作" | "开发协作" | "搜索地图" | "数据与云";
  badge: string;
  badgeBg: string;
  target: string;
  protocol: "MCP" | "Remote MCP";
  platforms?: string;
  sourceLabel?: string;
  homepage?: string;
  authNote?: string;
  envFields?: ConnectorEnvField[];
  examplePrompt?: string;
}

export interface ClawHubSkillCard {
  slug: string;
  displayName: string;
  summary: string;
  ownerHandle: string;
  ownerName: string;
  downloads: number;
  installs: number;
  stars: number;
  version: string;
  license?: string;
  updatedAt: number;
  categories: string[];
  featured: boolean;
}

export interface SkillPreset {
  name: string;
  title: string;
  version: string;
  author: string;
  category: "开发编程" | "代码审查" | "架构规划" | "测试调试" | "Git 与发布" | "文档写作";
  desc: string;
  tags: string[];
  body: string;
}

export const CONNECTOR_PRESETS: ConnectorPreset[] = [
  {
    id: "feishu",
    name: "飞书",
    desc: "管理飞书云文档、多维表格、日程与团队办公协作。",
    category: "办公协作",
    badge: "飞",
    badgeBg: "bg-[#3370FF] text-white",
    target: "npx -y @larksuiteoapi/lark-mcp mcp",
    protocol: "MCP",
    platforms: "macOS, Windows, Linux",
    sourceLabel: "@larksuiteoapi/lark-mcp",
    homepage: "https://open.feishu.cn/",
    authNote: "需要飞书开放平台应用 App ID 与 App Secret，并授予文档/日历对应接口权限。",
    envFields: [
      { key: "APP_ID", label: "飞书 App ID", placeholder: "cli_xxxxxxxxxxxx" },
      { key: "APP_SECRET", label: "飞书 App Secret", placeholder: "输入应用密钥" },
    ],
    examplePrompt: "帮我搜索飞书文档里最近一周的项目周报并汇总要点。",
  },
  {
    id: "dingtalk",
    name: "钉钉",
    desc: "连接钉钉日程、通讯录、在线文档与团队办公服务。",
    category: "办公协作",
    badge: "钉",
    badgeBg: "bg-[#007FFF] text-white",
    target: "npx -y dingtalk-mcp",
    protocol: "MCP",
    platforms: "macOS, Windows, Linux",
    sourceLabel: "dingtalk-mcp",
    homepage: "https://open.dingtalk.com/",
    authNote: "需要钉钉开放平台凭证及企业管理员授予日程/文档权限；凭证仅保存在本地配置。",
    envFields: [
      { key: "DINGTALK_APP_KEY", label: "AppKey", placeholder: "dingxxxxxxxx" },
      { key: "DINGTALK_APP_SECRET", label: "AppSecret", placeholder: "输入 AppSecret" },
    ],
    examplePrompt: "请查询我在钉钉中今天的日程安排。",
  },
  {
    id: "wecom",
    name: "企业微信",
    desc: "使用企业微信群机器人、文档与团队通知能力开展协作。",
    category: "办公协作",
    badge: "企",
    badgeBg: "bg-[#1989FA] text-white",
    target: "npx -y wecom-mcp-server",
    protocol: "MCP",
    platforms: "macOS, Windows, Linux",
    sourceLabel: "wecom-mcp-server",
    homepage: "https://developer.work.weixin.qq.com/",
    authNote: "需要配置企业微信群 Webhook Key 或自建应用凭证。",
    envFields: [{ key: "WECOM_WEBHOOK_URL", label: "Webhook 地址", placeholder: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..." }],
    examplePrompt: "把今天的构建结果整理成简报发到企业微信研发群。",
  },
  {
    id: "amap",
    name: "高德地图",
    desc: "搜索地点 POI、规划出行路线、查询实时天气与地理编码。",
    category: "搜索地图",
    badge: "高",
    badgeBg: "bg-[#1677FF] text-white",
    target: "npx -y @amap/amap-maps-mcp-server",
    protocol: "MCP",
    platforms: "macOS, Windows, Linux",
    sourceLabel: "@amap/amap-maps-mcp-server",
    homepage: "https://lbs.amap.com/",
    authNote: "需要高德开放平台 Web 服务 API Key（个人开发者可免费申请）。",
    envFields: [{ key: "AMAP_MAPS_API_KEY", label: "高德 API Key", placeholder: "输入 AMAP_MAPS_API_KEY" }],
    examplePrompt: "帮我查一下明天杭州西湖附近的天气并规划半日步行路线。",
  },
  {
    id: "baidu-map",
    name: "百度地图",
    desc: "地址解析、周边检索、驾车/步行路线规划与城市气象查询。",
    category: "搜索地图",
    badge: "百",
    badgeBg: "bg-[#2932E1] text-white",
    target: "npx -y @baidumap/mcp-server-baidu-map",
    protocol: "MCP",
    platforms: "macOS, Windows, Linux",
    sourceLabel: "@baidumap/mcp-server-baidu-map",
    homepage: "https://lbsyun.baidu.com/",
    authNote: "需要百度地图开放平台服务端 AK。",
    envFields: [{ key: "BAIDU_MAP_API_KEY", label: "百度地图 AK", placeholder: "输入 BAIDU_MAP_API_KEY" }],
    examplePrompt: "帮我查一下从虹桥火车站到陆家嘴打车大概需要多久。",
  },
  {
    id: "zhipu-web-search",
    name: "智谱联网搜索",
    desc: "检索中文网页、技术资讯与实时信息，返回可追溯来源。",
    category: "搜索地图",
    badge: "Z",
    badgeBg: "bg-zinc-900 text-white",
    target: "https://open.bigmodel.cn/api/mcp/web_search/sse",
    protocol: "Remote MCP",
    platforms: "全平台 (Remote SSE)",
    sourceLabel: "open.bigmodel.cn",
    homepage: "https://open.bigmodel.cn/",
    authNote: "需要在智谱开放平台获取 API Key 并拼接或配置鉴权头。",
    examplePrompt: "帮我检索今天最新的 AI Coding Agent 开源动态。",
  },
  {
    id: "github",
    name: "GitHub",
    desc: "检索仓库代码、Issue、Pull Request 与 CI 工作流状态。",
    category: "开发协作",
    badge: "GH",
    badgeBg: "bg-zinc-900 text-white",
    target: "npx -y @modelcontextprotocol/server-github",
    protocol: "MCP",
    platforms: "macOS, Windows, Linux",
    sourceLabel: "@modelcontextprotocol/server-github",
    homepage: "https://github.com/modelcontextprotocol/servers",
    authNote: "需要 GitHub Personal Access Token (repo / read:org 权限)。",
    envFields: [{ key: "GITHUB_PERSONAL_ACCESS_TOKEN", label: "GitHub Token", placeholder: "ghp_xxxxxxxxxxxx" }],
    examplePrompt: "查看我最近打开的 Pull Request 并总结 review 意见。",
  },
  {
    id: "context7",
    name: "Context7",
    desc: "实时拉取主流开源库的最新官方文档与准确用法示例。",
    category: "开发协作",
    badge: "C7",
    badgeBg: "bg-emerald-600 text-white",
    target: "npx -y @upstash/context7-mcp@latest",
    protocol: "MCP",
    platforms: "macOS, Windows, Linux",
    sourceLabel: "@upstash/context7-mcp",
    homepage: "https://context7.com/",
    authNote: "开箱即用，无需强制配置 API Key（可选配置以提升速率限额）。",
    examplePrompt: "用 Context7 查一下 Tailwind CSS v4 最新的自定义主题写法。",
  },
  {
    id: "notion",
    name: "Notion",
    desc: "搜索工作区文档、整理需求页面与同步项目知识库。",
    category: "办公协作",
    badge: "N",
    badgeBg: "bg-zinc-800 text-white",
    target: "npx -y @notionhq/notion-mcp-server",
    protocol: "MCP",
    platforms: "macOS, Windows, Linux",
    sourceLabel: "@notionhq/notion-mcp-server",
    homepage: "https://developers.notion.com/",
    authNote: "需要 Notion Internal Integration Token 并将目标页面授权给该集成。",
    envFields: [{ key: "OPENAPI_MCP_HEADERS", label: "Notion Auth Header", placeholder: '{"Authorization":"Bearer ntn_...","Notion-Version":"2022-06-28"}' }],
    examplePrompt: "在 Notion 中搜索产品路线图并整理本季度里程碑。",
  },
  {
    id: "linear",
    name: "Linear",
    desc: "查询任务、迭代进度与缺陷单，直接衔接研发工作流。",
    category: "开发协作",
    badge: "LN",
    badgeBg: "bg-indigo-600 text-white",
    target: "https://mcp.linear.app/sse",
    protocol: "Remote MCP",
    platforms: "全平台 (Remote SSE)",
    sourceLabel: "mcp.linear.app",
    homepage: "https://linear.app/",
    authNote: "通过 Linear 官方远程 MCP 接入，首次连接将引导 OAuth 授权。",
    examplePrompt: "列出 Linear 中指派给我且本周到期的高优先级 Issue。",
  },
  {
    id: "sentry",
    name: "Sentry",
    desc: "查看线上异常堆栈、追踪错误根因与服务健康状态。",
    category: "开发协作",
    badge: "ST",
    badgeBg: "bg-violet-600 text-white",
    target: "npx -y @sentry/mcp-server",
    protocol: "MCP",
    platforms: "macOS, Windows, Linux",
    sourceLabel: "@sentry/mcp-server",
    homepage: "https://sentry.io/",
    authNote: "需要 Sentry Auth Token 用于读取项目错误事件与堆栈信息。",
    envFields: [{ key: "SENTRY_ACCESS_TOKEN", label: "Sentry Token", placeholder: "sntrys_xxxxxxxx" }],
    examplePrompt: "拉取 Sentry 过去 24 小时报错最多的 3 个异常并定位代码位置。",
  },
  {
    id: "tavily",
    name: "Tavily",
    desc: "面向 AI 的高质量联网搜索与网页正文结构化提取。",
    category: "搜索地图",
    badge: "TV",
    badgeBg: "bg-blue-600 text-white",
    target: "npx -y tavily-mcp@latest",
    protocol: "MCP",
    platforms: "macOS, Windows, Linux",
    sourceLabel: "tavily-mcp",
    homepage: "https://tavily.com/",
    authNote: "需要 Tavily API Key（每月提供免费额度）。",
    envFields: [{ key: "TAVILY_API_KEY", label: "Tavily API Key", placeholder: "tvly-xxxxxxxx" }],
    examplePrompt: "用 Tavily 调研 Node.js 24 的核心新特性并给出迁移建议。",
  },
  {
    id: "exa",
    name: "Exa",
    desc: "语义级网页与技术代码资料检索，适合深度调研。",
    category: "搜索地图",
    badge: "EX",
    badgeBg: "bg-blue-700 text-white",
    target: "npx -y exa-mcp-server",
    protocol: "MCP",
    platforms: "macOS, Windows, Linux",
    sourceLabel: "exa-mcp-server",
    homepage: "https://exa.ai/",
    authNote: "需要 Exa API Key。",
    envFields: [{ key: "EXA_API_KEY", label: "Exa API Key", placeholder: "输入 EXA_API_KEY" }],
    examplePrompt: "用 Exa 查找关于 Agent 记忆压缩的最佳工程实践文章。",
  },
  {
    id: "supabase",
    name: "Supabase",
    desc: "查看数据库表结构、执行只读查询与管理边缘函数。",
    category: "数据与云",
    badge: "SB",
    badgeBg: "bg-emerald-500 text-white",
    target: "npx -y @supabase/mcp-server-supabase@latest",
    protocol: "MCP",
    platforms: "macOS, Windows, Linux",
    sourceLabel: "@supabase/mcp-server-supabase",
    homepage: "https://supabase.com/",
    authNote: "需要 Supabase Personal Access Token。",
    envFields: [{ key: "SUPABASE_ACCESS_TOKEN", label: "Access Token", placeholder: "sbp_xxxxxxxx" }],
    examplePrompt: "检查当前 Supabase 项目的表结构和 RLS 权限策略。",
  },
  {
    id: "postgres",
    name: "PostgreSQL",
    desc: "直连本地或远程 Postgres 数据库查看 Schema 与 SQL 分析。",
    category: "数据与云",
    badge: "PG",
    badgeBg: "bg-sky-700 text-white",
    target: "npx -y @modelcontextprotocol/server-postgres postgresql://localhost:5432/mydb",
    protocol: "MCP",
    platforms: "macOS, Windows, Linux",
    sourceLabel: "@modelcontextprotocol/server-postgres",
    homepage: "https://github.com/modelcontextprotocol/servers",
    authNote: "请在启动命令末尾替换为你的数据库连接串（建议使用只读账号）。",
    examplePrompt: "列出数据库里所有表的行数和索引情况。",
  },
  {
    id: "sqlite",
    name: "SQLite",
    desc: "读取和分析本地 SQLite 数据库文件，辅助数据排错。",
    category: "数据与云",
    badge: "SQ",
    badgeBg: "bg-cyan-600 text-white",
    target: "npx -y mcp-sqlite",
    protocol: "MCP",
    platforms: "macOS, Windows, Linux",
    sourceLabel: "mcp-sqlite",
    authNote: "本地文件直连，无需远程凭证。",
    examplePrompt: "查看本地 SQLite 数据库的表结构并统计最近 100 条记录。",
  },
  {
    id: "filesystem",
    name: "Filesystem",
    desc: "安全挂载额外本地目录，支持跨项目文件读取与检索。",
    category: "办公协作",
    badge: "FS",
    badgeBg: "bg-amber-500 text-white",
    target: "npx -y @modelcontextprotocol/server-filesystem .",
    protocol: "MCP",
    platforms: "macOS, Windows, Linux",
    sourceLabel: "@modelcontextprotocol/server-filesystem",
    authNote: "可将命令末尾的 `.` 替换为需要额外授权读取的目录路径。",
    examplePrompt: "读取挂载目录里的文档并总结架构差异。",
  },
  {
    id: "memory",
    name: "Knowledge Memory",
    desc: "基于知识图谱持久化跨会话记忆与项目约定。",
    category: "办公协作",
    badge: "MM",
    badgeBg: "bg-purple-600 text-white",
    target: "npx -y @modelcontextprotocol/server-memory",
    protocol: "MCP",
    platforms: "macOS, Windows, Linux",
    sourceLabel: "@modelcontextprotocol/server-memory",
    authNote: "纯本地存储，无需外部凭证。",
    examplePrompt: "记住本项目的接口命名规范，后续写新模块时自动遵守。",
  },
  {
    id: "sequential-thinking",
    name: "Sequential Thinking",
    desc: "分步结构化推理工具，适合复杂架构权衡与多步排错。",
    category: "开发协作",
    badge: "ST",
    badgeBg: "bg-teal-600 text-white",
    target: "npx -y @modelcontextprotocol/server-sequential-thinking",
    protocol: "MCP",
    platforms: "macOS, Windows, Linux",
    sourceLabel: "@modelcontextprotocol/server-sequential-thinking",
    authNote: "本地运行，开箱即用。",
    examplePrompt: "用结构化分步推理分析这次内存泄漏的可能原因。",
  },
  {
    id: "brave-search",
    name: "Brave Search",
    desc: "轻量快速的独立网页与新闻搜索接口。",
    category: "搜索地图",
    badge: "BR",
    badgeBg: "bg-orange-500 text-white",
    target: "npx -y @modelcontextprotocol/server-brave-search",
    protocol: "MCP",
    platforms: "macOS, Windows, Linux",
    sourceLabel: "@modelcontextprotocol/server-brave-search",
    homepage: "https://brave.com/search/api/",
    authNote: "需要 Brave Search API Key。",
    envFields: [{ key: "BRAVE_API_KEY", label: "Brave API Key", placeholder: "BSAxxxxxxxx" }],
    examplePrompt: "搜索 Vite 6 与 Rollup 4 的最新兼容性说明。",
  },
  {
    id: "huggingface",
    name: "Hugging Face",
    desc: "检索开源模型、数据集与最新机器学习研究资料。",
    category: "数据与云",
    badge: "HF",
    badgeBg: "bg-yellow-500 text-zinc-900",
    target: "https://huggingface.co/mcp",
    protocol: "Remote MCP",
    platforms: "全平台 (Remote MCP)",
    sourceLabel: "huggingface.co/mcp",
    homepage: "https://huggingface.co/",
    authNote: "Hugging Face 官方远程 MCP，可直接检索公开模型与论文。",
    examplePrompt: "在 Hugging Face 上查找最近热门的轻量级代码补全开源模型。",
  },
];

export const SKILL_PRESETS: SkillPreset[] = [
  {
    name: "code-review",
    title: "Code Review 深度审查",
    version: "v1.2.0",
    author: "DanCoder 官方",
    category: "代码审查",
    desc: "从正确性、边界条件、安全隐患与可维护性四个维度逐行审查当前 Git Diff。",
    tags: ["审查", "质量"],
    body: `# Code Review 审查流程\n1. 先运行 git diff 查看全部改动与上下文。\n2. 重点检查空值/边界条件、错误处理、并发竞态与安全风险。\n3. 按严重程度（Critical / Warning / Nit）输出带文件路径与行号的改进建议。`,
  },
  {
    name: "tdd-workflow",
    title: "TDD 测试驱动开发",
    version: "v1.1.0",
    author: "DanCoder 官方",
    category: "测试调试",
    desc: "严格遵循 Red → Green → Refactor 循环：先写失败测试，再实现最小代码并重构。",
    tags: ["测试", "TDD"],
    body: `# TDD 工作流\n1. 先明确验收行为，在对应 __tests__ 目录编写覆盖边界条件的失败用例。\n2. 运行测试确认失败（Red）。\n3. 编写最简洁的实现让测试通过（Green），随后清理重复代码并复测（Refactor）。`,
  },
  {
    name: "architecture-plan",
    title: "架构方案规划",
    version: "v1.0.5",
    author: "DanCoder 官方",
    category: "架构规划",
    desc: "动代码前先梳理模块边界、数据流与风险权衡，输出清晰的分步实施计划。",
    tags: ["架构", "规划"],
    body: `# 架构规划步骤\n1. 调研现有代码目录与核心接口约束。\n2. 列出 2 套可行方案并对比复杂度、扩展性与改动面。\n3. 输出分阶段实施清单与验证标准，待确认后再编码。`,
  },
  {
    name: "bug-diagnosis",
    title: "根因排错诊断",
    version: "v1.3.0",
    author: "DanCoder 官方",
    category: "测试调试",
    desc: "先复现、再提出可证伪假设、用最小实验定位真正根因，避免盲目猜测修补。",
    tags: ["排错", "调试"],
    body: `# 根因诊断循环\n1. 收集完整报错堆栈、复现步骤与最近改动。\n2. 列出 Top 3 假设并设计最小验证手段逐一排除。\n3. 定位根因后修复，并补充回归测试防止复发。`,
  },
  {
    name: "commit-craft",
    title: "规范 Commit 助手",
    version: "v1.0.2",
    author: "DanCoder 官方",
    category: "Git 与发布",
    desc: "分析暂存区与工作区改动，按 Conventional Commits 规范拆分并生成精准提交说明。",
    tags: ["Git", "提交"],
    body: `# 规范提交\n1. 查看 git status 与 git diff。\n2. 按 feat/fix/refactor/docs/chore 分类总结改动动机与范围。\n3. 确认无敏感文件（.env 等）后再执行提交。`,
  },
  {
    name: "pr-writer",
    title: "PR 说明生成器",
    version: "v1.0.4",
    author: "DanCoder 官方",
    category: "Git 与发布",
    desc: "自动汇总分支提交历史与关键 Diff，生成结构化的背景、变更清单与测试计划。",
    tags: ["PR", "协作"],
    body: `# PR 描述生成\n1. 对比当前分支与主分支的提交日志与文件变更。\n2. 按「变更背景 / 核心改动 / 验证方式 / 风险说明」四段式输出 Markdown。`,
  },
  {
    name: "refactor-clean",
    title: "安全渐进重构",
    version: "v1.1.0",
    author: "DanCoder 官方",
    category: "开发编程",
    desc: "在保持外部行为 100% 不变的前提下，消除坏味道、提炼深模块并每步跑通测试。",
    tags: ["重构", "整洁"],
    body: `# 安全重构准则\n1. 重构前先跑通现有测试作为安全网。\n2. 小步拆分提取，严禁同时混入功能需求改动。\n3. 每完成一步立刻执行类型检查与单元测试。`,
  },
  {
    name: "security-audit",
    title: "安全漏洞审计",
    version: "v1.0.3",
    author: "DanCoder 官方",
    category: "代码审查",
    desc: "扫描注入风险、路径穿越、鉴权绕过、密钥硬编码与不安全依赖配置。",
    tags: ["安全", "审计"],
    body: `# 安全审计清单\n1. 检查所有用户输入入口的校验、转义与路径边界限制。\n2. 检查鉴权逻辑、敏感配置与依赖版本。\n3. 给出具体风险等级与最小修复补丁。`,
  },
  {
    name: "perf-profile",
    title: "性能瓶颈分析",
    version: "v1.0.1",
    author: "DanCoder 官方",
    category: "开发编程",
    desc: "定位不必要的重渲染、N+1 查询、同步阻塞与内存泄漏，给出可量化优化方案。",
    tags: ["性能", "优化"],
    body: `# 性能分析流程\n1. 先建立基准耗时指标，避免凭感觉优化。\n2. 识别热点路径（I/O、循环、渲染、序列化）。\n3. 落地优化后重新测量对比提升幅度。`,
  },
  {
    name: "api-docs",
    title: "API 文档自动生成",
    version: "v1.0.0",
    author: "DanCoder 官方",
    category: "文档写作",
    desc: "扫描路由与类型定义，输出清晰的接口路径、入参出参表格与 curl 调用示例。",
    tags: ["文档", "API"],
    body: `# API 文档生成\n1. 扫描服务端路由与 TypeScript 请求/响应类型。\n2. 为每个接口生成用途说明、字段表与可执行的 curl 示例。`,
  },
  {
    name: "sql-optimizer",
    title: "SQL 与索引优化",
    version: "v1.0.0",
    author: "DanCoder 官方",
    category: "开发编程",
    desc: "分析复杂 SQL 查询与表索引设计，消除全表扫描并给出安全迁移脚本。",
    tags: ["SQL", "数据库"],
    body: `# SQL 优化\n1. 检查 WHERE / JOIN / ORDER BY 条件与现有索引匹配度。\n2. 建议复合索引顺序与查询改写，并评估写入开销。`,
  },
  {
    name: "release-notes",
    title: "发版日志撰写",
    version: "v1.0.0",
    author: "DanCoder 官方",
    category: "文档写作",
    desc: "将原始 git log 提炼为面向用户的新功能亮点、问题修复与升级注意事项。",
    tags: ["发版", "日志"],
    body: `# 发版日志\n1. 读取自上一个 Tag 以来的提交记录。\n2. 合并同类变更，按「新特性 / 体验优化 / 问题修复」分组撰写中文 Changelog。`,
  },
];

export const CONNECTOR_CATEGORIES = ["全部", "办公协作", "开发协作", "搜索地图", "数据与云"] as const;
export const SKILL_CATEGORIES = ["全部", "开发编程", "代码审查", "架构规划", "测试调试", "Git 与发布", "文档写作"] as const;

export interface McpServerEntry {
  name: string;
  url?: string;
  command?: string;
  args?: string[];
  disabled?: boolean;
}

export interface RemoteMcpItem {
  id: string;
  name: string;
  fullName?: string;
  desc: string;
  version: string;
  target: string;
  transport?: "remote" | "package";
  websiteUrl?: string;
  envFields?: Array<{ key: string; label: string; placeholder: string; required?: boolean; secret?: boolean }>;
}

export interface RemoteSkillItem {
  id: string;
  source: string;
  skillId: string;
  name: string;
  installs?: number;
}

export function fmtInstalls(n?: number): string {
  if (!n) return "";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}
