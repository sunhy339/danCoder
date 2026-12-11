import React from "react";
import { BookOpen, Plug, Plus, Puzzle, RefreshCw, Search, Trash2 } from "lucide-react";
import type { AppState } from "../../types";
import type { McpServerEntry, SkillEntry } from "../../data/connectorsCatalog";
import { PluginBundleSection } from "../../components/PluginBundleSection";
import type { McpModalState } from "./types";

export interface InstalledHubTabProps {
  state: AppState;
  skills: SkillEntry[];
  mcpServers: McpServerEntry[];
  mineSubTab: "skills" | "mcp" | "plugins";
  setMineSubTab: (t: "skills" | "mcp" | "plugins") => void;
  mineSkillScope: "all" | "user" | "project";
  setMineSkillScope: (s: "all" | "user" | "project") => void;
  mineSkillQuery: string;
  setMineSkillQuery: (q: string) => void;
  setTab: (t: "connectors" | "skills" | "mine" | "evolve") => void;
  setShowSkillModal: (v: boolean) => void;
  setMcpModal: (v: McpModalState | null) => void;
  setShowPluginModal: (v: boolean) => void;
  openLocalSkillDetail: (name: string) => Promise<void>;
  handleToggleMcp: (name: string, disabled: boolean) => Promise<void>;
  handleDeleteMcp: (name: string) => Promise<void>;
  loadSkills: () => Promise<void>;
  loadMcpList: () => Promise<void>;
  onQuickCommand: (cmd: string) => void;
}

export const InstalledHubTab: React.FC<InstalledHubTabProps> = ({
  state,
  skills,
  mcpServers,
  mineSubTab,
  setMineSubTab,
  mineSkillScope,
  setMineSkillScope,
  mineSkillQuery,
  setMineSkillQuery,
  setTab,
  setShowSkillModal,
  setMcpModal,
  setShowPluginModal,
  openLocalSkillDetail,
  handleToggleMcp,
  handleDeleteMcp,
  loadSkills,
  loadMcpList,
  onQuickCommand,
}) => (
  <div className="space-y-4">
    {/* 3 Summary Stat Cards */}
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <button
        type="button"
        onClick={() => setMineSubTab("skills")}
        className={`rounded-2xl border p-4 text-left transition-all cursor-pointer ${
          mineSubTab === "skills"
            ? "border-zinc-900 bg-white shadow-2xs"
            : "border-zinc-200/90 bg-[#FAFAFA] hover:bg-white"
        }`}
      >
        <div className="text-[11.5px] font-medium text-zinc-500">已安装技能 (Skills)</div>
        <div className="mt-1 flex items-baseline gap-2">
          <span className="font-mono text-[22px] font-semibold text-zinc-900">{skills.length}</span>
          <span className="text-[11.5px] text-zinc-400">按需注入专业工作流</span>
        </div>
      </button>
      <button
        type="button"
        onClick={() => setMineSubTab("mcp")}
        className={`rounded-2xl border p-4 text-left transition-all cursor-pointer ${
          mineSubTab === "mcp"
            ? "border-zinc-900 bg-white shadow-2xs"
            : "border-zinc-200/90 bg-[#FAFAFA] hover:bg-white"
        }`}
      >
        <div className="text-[11.5px] font-medium text-zinc-500">MCP 连接器（已启用 / 总计）</div>
        <div className="mt-1 flex items-baseline gap-2">
          <span className="font-mono text-[22px] font-semibold text-zinc-900">
            {mcpServers.filter((m) => !m.disabled).length}
            <span className="text-[14px] font-normal text-zinc-400"> / {mcpServers.length}</span>
          </span>
          <span className="text-[11.5px] text-zinc-400">支持单个启停</span>
        </div>
      </button>
      <button
        type="button"
        onClick={() => setMineSubTab("plugins")}
        className={`rounded-2xl border p-4 text-left transition-all cursor-pointer ${
          mineSubTab === "plugins"
            ? "border-zinc-900 bg-white shadow-2xs"
            : "border-zinc-200/90 bg-[#FAFAFA] hover:bg-white"
        }`}
      >
        <div className="text-[11.5px] font-medium text-zinc-500">运行时插件 (Mini-Cordis)</div>
        <div className="mt-1 flex items-baseline gap-2">
          <span className="font-mono text-[22px] font-semibold text-zinc-900">{state.plugins.length}</span>
          <span className="text-[11.5px] text-zinc-400">热加载自定义工具与命令</span>
        </div>
      </button>
    </div>

    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="inline-flex items-center gap-1 rounded-xl border border-zinc-200/90 bg-[#F4F4F5] p-0.5 text-[12.5px]">
        <button
          onClick={() => setMineSubTab("skills")}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition-all cursor-pointer ${
            mineSubTab === "skills"
              ? "bg-white font-medium text-zinc-900 shadow-2xs"
              : "text-zinc-500 hover:text-zinc-800"
          }`}
        >
          <BookOpen className="h-3.5 w-3.5" />
          <span>技能</span>
          <span className="font-mono text-[11px] text-zinc-400">{skills.length}</span>
        </button>
        <button
          onClick={() => setMineSubTab("mcp")}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition-all cursor-pointer ${
            mineSubTab === "mcp"
              ? "bg-white font-medium text-zinc-900 shadow-2xs"
              : "text-zinc-500 hover:text-zinc-800"
          }`}
        >
          <Plug className="h-3.5 w-3.5" />
          <span>连接器</span>
          <span className="font-mono text-[11px] text-zinc-400">{mcpServers.length}</span>
        </button>
        <button
          onClick={() => setMineSubTab("plugins")}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition-all cursor-pointer ${
            mineSubTab === "plugins"
              ? "bg-white font-medium text-zinc-900 shadow-2xs"
              : "text-zinc-500 hover:text-zinc-800"
          }`}
        >
          <Puzzle className="h-3.5 w-3.5" />
          <span>运行时插件</span>
          <span className="font-mono text-[11px] text-zinc-400">{state.plugins.length}</span>
        </button>
      </div>

      <div className="flex items-center gap-2">
        {mineSubTab === "skills" && (
          <>
            <div className="inline-flex rounded-lg border border-zinc-200 bg-white p-0.5 text-[11.5px]">
              {(["all", "user", "project"] as const).map((sc) => (
                <button
                  key={sc}
                  onClick={() => setMineSkillScope(sc)}
                  className={`rounded-md px-2.5 py-0.5 cursor-pointer ${
                    mineSkillScope === sc ? "bg-zinc-900 text-white font-medium" : "text-zinc-500 hover:text-zinc-800"
                  }`}
                >
                  {sc === "all" ? "全部" : sc === "user" ? "全局" : "项目"}
                </button>
              ))}
            </div>
            <button
              onClick={() => setShowSkillModal(true)}
              className="inline-flex items-center gap-1 rounded-xl bg-zinc-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" /> 新建技能
            </button>
          </>
        )}
        {mineSubTab === "mcp" && (
          <button
            onClick={() => setMcpModal({ name: "", target: "" })}
            className="inline-flex items-center gap-1 rounded-xl bg-zinc-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" /> 添加连接器
          </button>
        )}
        {mineSubTab === "plugins" && (
          <>
            <button
              onClick={() => onQuickCommand("/plugins reload")}
              className="inline-flex items-center gap-1 rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" /> 热重载
            </button>
            <button
              onClick={() => setShowPluginModal(true)}
              className="inline-flex items-center gap-1 rounded-xl bg-zinc-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" /> 开发者脚手架
            </button>
          </>
        )}
      </div>
    </div>

    {/* Sub-tab 1: Installed Skills */}
    {mineSubTab === "skills" && (
      <div className="space-y-3.5">
        {skills.length > 0 && (
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex min-w-[240px] flex-1 items-center gap-2 rounded-xl border border-zinc-200/90 bg-white px-3.5 py-2 focus-within:border-zinc-400">
              <Search className="h-4 w-4 text-zinc-400" />
              <input
                value={mineSkillQuery}
                onChange={(e) => setMineSkillQuery(e.target.value)}
                placeholder="搜索已发现的全局或项目技能..."
                className="w-full bg-transparent text-[13px] text-zinc-800 outline-none placeholder-zinc-400"
              />
            </div>
            <div className="shrink-0 rounded-xl border border-zinc-200/80 bg-[#FAFAFA] px-3.5 py-2 text-[12px] text-zinc-500">
              共 <span className="font-mono font-semibold text-zinc-900">{skills.length}</span> 个技能 · 索引约{" "}
              <span className="font-mono font-semibold text-zinc-900">
                {Math.ceil(
                  skills.reduce((sum, s) => sum + (s.name.length + (s.description || "").length + 24) / 3.5, 0),
                ).toLocaleString()}
              </span>{" "}
              tokens
            </div>
          </div>
        )}

        {skills.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-zinc-200 bg-[#FAFAFA] py-14 text-center space-y-2.5">
            <div className="text-[13.5px] font-medium text-zinc-600">暂未发现本地或全局技能</div>
            <div className="text-[12px] text-zinc-400">
              可前往「技能」市场一键安装，或将 SKILL.md 放入 ~/.agents/skills / ~/.dancoder/skills
            </div>
            <button
              onClick={() => setTab("skills")}
              className="mt-1 rounded-xl border border-zinc-200 bg-white px-3.5 py-1.5 text-[12.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
            >
              浏览技能市场
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
            {skills
              .filter((s) => {
                if (mineSkillScope !== "all" && s.scope !== mineSkillScope) return false;
                const q = mineSkillQuery.trim().toLowerCase();
                if (!q) return true;
                return (
                  s.name.toLowerCase().includes(q) ||
                  s.description.toLowerCase().includes(q) ||
                  (s.source || "").toLowerCase().includes(q)
                );
              })
              .map((s) => (
                <div
                  key={s.name}
                  onClick={() => void openLocalSkillDetail(s.name)}
                  className="rounded-2xl border border-zinc-200/90 bg-white p-4 transition-all hover:border-zinc-300 hover:shadow-[0_4px_16px_rgba(0,0,0,0.04)] cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-[13.5px] font-semibold text-zinc-900">/{s.name}</span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span
                        className={`rounded-md px-1.5 py-0.5 text-[10.5px] font-medium ${
                          s.scope === "project" ? "bg-blue-50 text-blue-700" : "bg-zinc-100 text-zinc-600"
                        }`}
                      >
                        {s.scope === "project" ? "项目" : "全局"}
                      </span>
                      <span className="text-[11.5px] text-zinc-400">详情 →</span>
                    </div>
                  </div>
                  <p className="mt-1.5 line-clamp-2 text-[12.5px] leading-relaxed text-zinc-500">{s.description}</p>
                  <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-zinc-400">
                    <span className="truncate font-mono">{s.source || ""}</span>
                    <span className="shrink-0 font-mono">
                      约 {Math.max(12, Math.ceil((s.name.length + (s.description || "").length + 24) / 3.5))} tokens
                    </span>
                  </div>
                </div>
              ))}
          </div>
        )}
      </div>
    )}

    {/* Sub-tab 2: Configured MCP Connectors */}
    {mineSubTab === "mcp" &&
      (mcpServers.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-200 bg-[#FAFAFA] py-14 text-center space-y-2.5">
          <div className="text-[13.5px] font-medium text-zinc-600">尚未连接外部服务</div>
          <div className="text-[12px] text-zinc-400">
            在连接器市场添加 GitHub、Context7、Notion、Supabase 等 MCP 服务后，助手会在对话中自动按需调用
          </div>
          <button
            onClick={() => setTab("connectors")}
            className="mt-1 rounded-xl border border-zinc-200 bg-white px-3.5 py-1.5 text-[12.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
          >
            浏览连接器市场
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {mcpServers.map((m) => (
            <div
              key={m.name}
              className="flex flex-col justify-between rounded-2xl border border-zinc-200/90 bg-white p-4"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl font-mono text-[11px] font-bold text-white ${
                      m.disabled ? "bg-zinc-400" : "bg-zinc-900"
                    }`}
                  >
                    {m.name.slice(0, 2).toUpperCase()}
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-[14px] font-semibold text-zinc-900">{m.name}</div>
                    <div className={`text-[11px] ${m.disabled ? "text-zinc-400" : "text-emerald-600"}`}>
                      {m.disabled ? "已停用" : "已启用"} · {m.url ? "HTTP/SSE" : "Stdio"}
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleToggleMcp(m.name, !m.disabled)}
                    title={m.disabled ? "启用此 MCP 连接器" : "停用此 MCP 连接器"}
                    className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors cursor-pointer ${
                      m.disabled ? "bg-zinc-200" : "bg-emerald-500"
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                        m.disabled ? "translate-x-1" : "translate-x-4.5"
                      }`}
                    />
                  </button>
                  <button
                    onClick={() => void handleDeleteMcp(m.name)}
                    title="移除连接器"
                    className="rounded-lg p-1.5 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <div className="mt-3 truncate rounded-lg bg-[#FAFAFA] px-2.5 py-1.5 font-mono text-[11.5px] text-zinc-500">
                {m.url || [m.command, ...(m.args || [])].filter(Boolean).join(" ")}
              </div>
            </div>
          ))}
        </div>
      ))}

    {/* Sub-tab 3: Composite Plugin Bundles + Runtime Plugins (Mini-Cordis) */}
    {mineSubTab === "plugins" && (
      <>
        <PluginBundleSection
          workspaceRoot={state.workspaceRoot}
          onRefreshAll={() => {
            void loadSkills();
            void loadMcpList();
          }}
        />
        {state.plugins.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-zinc-200 bg-[#FAFAFA] py-14 text-center space-y-2.5">
            <div className="text-[13.5px] font-medium text-zinc-600">暂无自定义运行时插件</div>
            <div className="text-[12px] text-zinc-400">
              运行时插件支持自动挂载工具、拦截工具调用（Pre/Post Hook）与服务注入，无需在提示词中手动提及
            </div>
            <button
              onClick={() => setShowPluginModal(true)}
              className="mt-1 rounded-xl border border-zinc-200 bg-white px-3.5 py-1.5 text-[12.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
            >
              + 生成插件脚手架
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
            {state.plugins.map((p) => (
              <div key={p.name} className="rounded-2xl border border-zinc-200/90 bg-white p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-[14px] font-semibold text-zinc-900">{p.name}</div>
                    <div className="mt-0.5 text-[12px] text-zinc-500">{p.description || `${p.scope} plugin`}</div>
                  </div>
                  <button
                    onClick={() =>
                      onQuickCommand(p.enabled ? `/plugins disable ${p.name}` : `/plugins enable ${p.name}`)
                    }
                    title={p.enabled ? "停用插件" : "启用插件"}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                      p.enabled ? "bg-blue-600" : "bg-zinc-200"
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                        p.enabled ? "translate-x-4.5" : "translate-x-0.5"
                      }`}
                    />
                  </button>
                </div>
                <div className="flex items-center justify-between border-t border-zinc-100 pt-2.5 font-mono text-[11px] text-zinc-400">
                  <span>
                    {p.toolCount} 工具 · {p.commandCount} 命令
                  </span>
                  <button
                    onClick={() => onQuickCommand(`/plugins reload ${p.name}`)}
                    className="text-zinc-500 hover:text-zinc-900 cursor-pointer"
                  >
                    热重载
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </>
    )}
  </div>
);
