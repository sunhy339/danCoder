import React, { useState } from "react";
import { Cpu, Plus, Puzzle, RefreshCw, Search, Shield, Sliders, X } from "lucide-react";
import type { AppState, SessionSummary } from "../types";

export const ConnectorsView: React.FC<{
  state: AppState;
  onQuickCommand: (cmd: string) => void;
}> = ({ state, onQuickCommand }) => {
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");

  const handleScaffold = () => {
    if (!newName.trim()) return;
    onQuickCommand(`/plugins scaffold ${newName.trim()} ${newDesc.trim()}`);
    setNewName("");
    setNewDesc("");
  };

  return (
    <div className="flex-1 overflow-y-auto bg-white px-10 py-8">
      <div className="mx-auto max-w-4xl space-y-8">
        <div>
          <h1 className="text-[20px] font-semibold text-zinc-900">技能 · 连接器 · 插件中心</h1>
          <p className="mt-1 text-[13px] text-zinc-500">
            可视化管理 Mini-Cordis 热插拔插件、常驻 LSP 引擎与 MCP 服务器（无需重启会话）
          </p>
        </div>

        {/* Mini-Cordis Plugins Section */}
        <section className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="inline-flex items-center gap-2 text-[14.5px] font-semibold text-zinc-900">
              <Puzzle className="h-4 w-4 text-blue-600" /> Mini-Cordis 插件 ({state.plugins.length})
            </div>
            <button
              onClick={() => onQuickCommand("/plugins reload")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" /> 全部热重载
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="插件名称（如 sql-guard）"
              className="w-48 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-[12.5px] text-zinc-800 outline-none focus:border-blue-500"
            />
            <input
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder="一句话描述插件用途..."
              className="flex-1 min-w-[200px] rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-[12.5px] text-zinc-800 outline-none focus:border-blue-500"
            />
            <button
              onClick={handleScaffold}
              className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 px-3.5 py-1.5 text-[12.5px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" /> 生成脚手架
            </button>
          </div>

          {state.plugins.length === 0 ? (
            <div className="rounded-xl border border-dashed border-zinc-300 bg-white p-6 text-center text-[13px] text-zinc-400">
              当前暂无插件。上方输入名称即可一键生成 .dancoder/plugins/&lt;name&gt;/index.mjs 并热加载。
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {state.plugins.map((p) => (
                <div key={p.name} className="rounded-xl border border-zinc-200 bg-white p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-[14px] font-semibold text-zinc-900">
                        {p.name}
                        {p.version && (
                          <span className="ml-1.5 font-mono text-[11px] font-normal text-zinc-400">
                            v{p.version}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 text-[12px] text-zinc-500">
                        {p.description || `${p.scope} plugin`}
                      </div>
                    </div>
                    <button
                      onClick={() =>
                        onQuickCommand(p.enabled ? `/plugins disable ${p.name}` : `/plugins enable ${p.name}`)
                      }
                      className={`rounded-full px-3 py-0.5 text-[11px] font-semibold cursor-pointer ${
                        p.enabled
                          ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
                          : "bg-zinc-100 text-zinc-500 ring-1 ring-zinc-200"
                      }`}
                    >
                      {p.enabled ? "已启用" : "已停用"}
                    </button>
                  </div>
                  <div className="mt-3 flex items-center justify-between font-mono text-[11px] text-zinc-400">
                    <span>
                      {p.toolCount} tools · {p.commandCount} cmds
                    </span>
                    <button
                      onClick={() => onQuickCommand(`/plugins reload ${p.name}`)}
                      className="text-blue-600 hover:underline cursor-pointer"
                    >
                      热重载
                    </button>
                  </div>
                  {p.error && (
                    <div className="mt-2 rounded-lg bg-rose-50 px-2.5 py-1.5 font-mono text-[11.5px] text-rose-600">
                      {p.error}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* LSP & MCP Status */}
        <section className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5">
            <div className="mb-2 inline-flex items-center gap-2 text-[14px] font-semibold text-zinc-900">
              <Cpu className="h-4 w-4 text-blue-600" /> 常驻 LSP 语言服务
            </div>
            <pre className="whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed text-zinc-600">
              {state.lspSummary}
            </pre>
          </div>
          <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5">
            <div className="mb-2 inline-flex items-center gap-2 text-[14px] font-semibold text-zinc-900">
              <Shield className="h-4 w-4 text-emerald-600" /> MCP 连接器 (Stdio &amp; HTTP)
            </div>
            <pre className="whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed text-zinc-600">
              {state.mcpSummary}
            </pre>
          </div>
        </section>
      </div>
    </div>
  );
};

export const SettingsView: React.FC<{
  state: AppState;
  models: string[];
  onQuickCommand: (cmd: string) => void;
}> = ({ state, models, onQuickCommand }) => {
  const [maxCtx, setMaxCtx] = useState(String(state.maxContextTokens));
  const [ratio, setRatio] = useState(String(Math.round(state.compactThresholdRatio * 100)));

  return (
    <div className="flex-1 overflow-y-auto bg-white px-10 py-8">
      <div className="mx-auto max-w-3xl space-y-6">
        <div>
          <h1 className="text-[20px] font-semibold text-zinc-900">设置</h1>
          <p className="mt-1 text-[13px] text-zinc-500">
            所有修改实时生效，并自动持久化至 ~/.dancoder/settings.json
          </p>
        </div>

        {/* Model & Execution */}
        <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5 space-y-4">
          <div className="inline-flex items-center gap-2 text-[14px] font-semibold text-zinc-900">
            <Sliders className="h-4 w-4 text-blue-600" /> 模型与执行策略
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[12px] font-medium text-zinc-600">当前模型</label>
              <select
                value={state.model}
                onChange={(e) => onQuickCommand(`/config set model ${e.target.value}`)}
                className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-[13px] text-zinc-800 outline-none"
              >
                {(models.includes(state.model) ? models : [state.model, ...models]).map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[12px] font-medium text-zinc-600">推理强度 (Reasoning Effort)</label>
              <select
                value={state.reasoningEffort}
                onChange={(e) => onQuickCommand(`/config set effort ${e.target.value}`)}
                className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-[13px] text-zinc-800 outline-none"
              >
                <option value="none">none (关闭)</option>
                <option value="low">low (快速)</option>
                <option value="medium">medium (均衡)</option>
                <option value="high">high (深度推理)</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[12px] font-medium text-zinc-600">权限模式</label>
              <select
                value={state.permissionMode}
                onChange={(e) => onQuickCommand(`/config set mode ${e.target.value}`)}
                className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-[13px] text-zinc-800 outline-none"
              >
                <option value="default">default (读写均需确认)</option>
                <option value="auto-edit">auto-edit (自动改文件，Shell 需确认)</option>
                <option value="plan">plan (纯只读规划)</option>
                <option value="bypass">bypass / Turbo (自动放行非高危操作)</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[12px] font-medium text-zinc-600">命令沙箱后端</label>
              <select
                value={state.sandboxMode}
                onChange={(e) => onQuickCommand(`/config set sandbox ${e.target.value}`)}
                className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-[13px] text-zinc-800 outline-none"
              >
                <option value="local">local (本地路径与高危命令护栏)</option>
                <option value="os-sandbox">os-sandbox (无 Docker 环境变量脱敏+整树强杀)</option>
                <option value="docker">docker (会话级持久隔离容器 --network none)</option>
              </select>
            </div>
          </div>
        </div>

        {/* Context & Compaction */}
        <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5 space-y-4">
          <div className="text-[14px] font-semibold text-zinc-900">上下文窗口与自动压缩</div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[12px] font-medium text-zinc-600">
                最大上下文预算 (tokens)
              </label>
              <div className="flex gap-2">
                <input
                  value={maxCtx}
                  onChange={(e) => setMaxCtx(e.target.value)}
                  className="flex-1 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[13px] text-zinc-800 outline-none focus:border-blue-500"
                />
                <button
                  onClick={() => onQuickCommand(`/config set maxContextTokens ${maxCtx}`)}
                  className="rounded-lg bg-zinc-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
                >
                  保存
                </button>
              </div>
            </div>
            <div>
              <label className="mb-1 block text-[12px] font-medium text-zinc-600">
                自动摘要压缩阈值 (%)
              </label>
              <div className="flex gap-2">
                <input
                  value={ratio}
                  onChange={(e) => setRatio(e.target.value)}
                  className="flex-1 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[13px] text-zinc-800 outline-none focus:border-blue-500"
                />
                <button
                  onClick={() => onQuickCommand(`/config set compactThresholdRatio ${ratio}%`)}
                  className="rounded-lg bg-zinc-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
                >
                  保存
                </button>
              </div>
            </div>
          </div>
          <div className="font-mono text-[11.5px] text-zinc-500">
            API Endpoint: {state.baseUrl} · Workspace: {state.workspaceRoot}
          </div>
        </div>
      </div>
    </div>
  );
};

export const CommandPalette: React.FC<{
  sessions: SessionSummary[];
  onClose: () => void;
  onResumeSession: (id: string) => void;
  onQuickCommand: (cmd: string) => void;
  onNavigate: (view: "chat" | "connectors" | "settings") => void;
}> = ({ sessions, onClose, onResumeSession, onQuickCommand, onNavigate }) => {
  const [query, setQuery] = useState("");
  const q = query.toLowerCase();

  const actions = [
    { label: "打开设置中心", sub: "模型、上下文、沙箱与权限", run: () => onNavigate("settings") },
    { label: "打开技能 · 连接器 · 插件中心", sub: "Mini-Cordis 热插拔插件 / LSP / MCP", run: () => onNavigate("connectors") },
    { label: "立即压缩上下文 (/compact)", sub: "写入非破坏性摘要锚点", run: () => onQuickCommand("/compact") },
    { label: "查看工作区 Git Diff (/diff)", sub: "彩色行级改动审查", run: () => onQuickCommand("/diff") },
    { label: "生成代码库 RepoMap (/repomap)", sub: "跨文件引用中心度索引", run: () => onQuickCommand("/repomap") },
  ].filter((a) => !q || a.label.toLowerCase().includes(q) || a.sub.toLowerCase().includes(q));

  const matchedSessions = sessions.filter((s) => !q || s.preview.toLowerCase().includes(q)).slice(0, 8);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/25 pt-[14vh] backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-zinc-200 px-4 py-3">
          <Search className="h-4 w-4 text-zinc-400" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索历史会话、命令或页面..."
            className="flex-1 bg-transparent text-[14px] text-zinc-900 placeholder-zinc-400 outline-none"
          />
          <button onClick={onClose} className="text-zinc-400 hover:text-zinc-700 cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="max-h-80 overflow-y-auto p-2 space-y-2">
          {actions.length > 0 && (
            <div>
              <div className="px-2.5 py-1 text-[11px] font-medium text-zinc-400">快捷操作</div>
              {actions.map((a) => (
                <button
                  key={a.label}
                  onClick={() => {
                    a.run();
                    onClose();
                  }}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-[13px] text-zinc-800 hover:bg-zinc-100 cursor-pointer"
                >
                  <span className="font-medium">{a.label}</span>
                  <span className="text-[11.5px] text-zinc-400">{a.sub}</span>
                </button>
              ))}
            </div>
          )}
          {matchedSessions.length > 0 && (
            <div>
              <div className="px-2.5 py-1 text-[11px] font-medium text-zinc-400">历史会话</div>
              {matchedSessions.map((s) => (
                <button
                  key={s.sessionId}
                  onClick={() => {
                    onResumeSession(s.sessionId);
                    onClose();
                  }}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-[13px] text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                >
                  <span className="truncate">{s.preview}</span>
                  <span className="ml-3 shrink-0 font-mono text-[11px] text-zinc-400">{s.messageCount} msgs</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
