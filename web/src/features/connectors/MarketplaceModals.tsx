import React from "react";
import { ExternalLink, Loader2, X } from "lucide-react";
import type { McpModalState } from "./types";

export interface MarketplaceModalsProps {
  mcpModal: McpModalState | null;
  setMcpModal: (v: McpModalState | null) => void;
  installedMcpNames: Set<string>;
  savingMcp: boolean;
  onSaveMcp: () => Promise<void>;
  onDeleteMcp: (name: string) => Promise<void>;
  onPrefillInput?: (text: string) => void;
  onQuickCommand: (cmd: string) => void;

  showSkillModal: boolean;
  setShowSkillModal: (v: boolean) => void;
  skillName: string;
  setSkillName: (v: string) => void;
  skillDesc: string;
  setSkillDesc: (v: string) => void;
  skillBody: string;
  setSkillBody: (v: string) => void;
  onCreateCustomSkill: () => Promise<void>;

  showPluginModal: boolean;
  setShowPluginModal: (v: boolean) => void;
  newPluginName: string;
  setNewPluginName: (v: string) => void;
  newPluginDesc: string;
  setNewPluginDesc: (v: string) => void;
  onScaffoldPlugin: () => void;
}

export const MarketplaceModals: React.FC<MarketplaceModalsProps> = ({
  mcpModal,
  setMcpModal,
  installedMcpNames,
  savingMcp,
  onSaveMcp,
  onDeleteMcp,
  onPrefillInput,
  onQuickCommand,
  showSkillModal,
  setShowSkillModal,
  skillName,
  setSkillName,
  skillDesc,
  setSkillDesc,
  skillBody,
  setSkillBody,
  onCreateCustomSkill,
  showPluginModal,
  setShowPluginModal,
  newPluginName,
  setNewPluginName,
  newPluginDesc,
  setNewPluginDesc,
  onScaffoldPlugin,
}) => (
  <>
    {/* Structured Connector Detail / Add MCP Modal */}
    {mcpModal && (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-xs p-4"
        onClick={() => setMcpModal(null)}
      >
        <div
          className="dc-pop w-full max-w-[540px] max-h-[86vh] overflow-y-auto rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] p-6 shadow-2xl space-y-4"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-[19px] font-bold text-[var(--dc-text)]">
                {mcpModal.displayName || mcpModal.name || "添加自定义 MCP 连接器"}
              </h2>
              {mcpModal.desc && <p className="mt-1 text-[13px] text-[var(--dc-muted)]">{mcpModal.desc}</p>}
              <div className="mt-2.5 flex items-center gap-1.5">
                <span
                  className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                    installedMcpNames.has(mcpModal.name.toLowerCase())
                      ? "bg-emerald-50 text-emerald-700"
                      : "bg-[var(--dc-surface-2)] text-[var(--dc-text-2)]"
                  }`}
                >
                  {installedMcpNames.has(mcpModal.name.toLowerCase()) ? "已添加" : "未添加"}
                </span>
                <span className="rounded-md bg-[var(--dc-surface-2)] px-2 py-0.5 font-mono text-[11px] text-[var(--dc-text-2)]">
                  {mcpModal.protocol || "MCP"}
                </span>
              </div>
            </div>
            <button
              onClick={() => setMcpModal(null)}
              className="rounded-lg p-1 text-[var(--dc-subtle)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {mcpModal.authNote && (
            <div className="text-[12.5px] leading-relaxed text-[var(--dc-text-2)]">{mcpModal.authNote}</div>
          )}

          {/* Metadata table */}
          {(mcpModal.platforms || mcpModal.sourceLabel) && (
            <div className="border-y border-[var(--dc-border)] py-3 space-y-2 text-[12.5px]">
              {mcpModal.platforms && (
                <div className="grid grid-cols-[92px_1fr] gap-2">
                  <span className="text-[var(--dc-subtle)]">支持平台</span>
                  <span className="text-[var(--dc-text)]">{mcpModal.platforms}</span>
                </div>
              )}
              {mcpModal.sourceLabel && (
                <div className="grid grid-cols-[92px_1fr] gap-2">
                  <span className="text-[var(--dc-subtle)]">来源</span>
                  <span className="flex items-center gap-2 text-[var(--dc-text)] font-mono text-[12px]">
                    <span>{mcpModal.sourceLabel}</span>
                    {mcpModal.homepage && (
                      <a
                        href={mcpModal.homepage}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-0.5 font-sans text-[var(--dc-muted)] hover:text-[var(--dc-text)] underline underline-offset-2"
                      >
                        项目主页 <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Config inputs */}
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div>
                <label className="mb-1 block text-[11.5px] font-medium text-[var(--dc-muted)]">连接器标识</label>
                <input
                  value={mcpModal.name}
                  onChange={(e) => setMcpModal({ ...mcpModal, name: e.target.value })}
                  placeholder="输入服务名称"
                  className="w-full rounded-xl border border-[var(--dc-border)] px-3 py-1.5 text-[12.5px] font-mono outline-none focus:border-[var(--dc-text-2)]"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11.5px] font-medium text-[var(--dc-muted)]">启动命令或 Remote URL</label>
                <input
                  value={mcpModal.target}
                  onChange={(e) => setMcpModal({ ...mcpModal, target: e.target.value })}
                  placeholder="npx -y ... 或 https://..."
                  className="w-full rounded-xl border border-[var(--dc-border)] px-3 py-1.5 font-mono text-[12px] outline-none focus:border-[var(--dc-text-2)]"
                />
              </div>
            </div>

            {mcpModal.envFields && mcpModal.envFields.length > 0 && (
              <div className="space-y-2 rounded-xl bg-[var(--dc-surface-2)] border border-[var(--dc-border)] p-3">
                <div className="text-[11.5px] font-medium text-[var(--dc-muted)]">环境变量 / API 凭证（仅保存在本地配置）</div>
                {mcpModal.envFields.map((field) => (
                  <div key={field.key}>
                    <label className="mb-1 block text-[11.5px] text-[var(--dc-text-2)]">
                      {field.label} <span className="font-mono text-[var(--dc-subtle)]">({field.key})</span>
                    </label>
                    <input
                      type="password"
                      value={mcpModal.envValues?.[field.key] ?? ""}
                      onChange={(e) =>
                        setMcpModal({
                          ...mcpModal,
                          envValues: { ...(mcpModal.envValues ?? {}), [field.key]: e.target.value },
                        })
                      }
                      placeholder={field.placeholder}
                      className="w-full rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 font-mono text-[12px] outline-none focus:border-[var(--dc-text-2)]"
                    />
                  </div>
                ))}
              </div>
            )}
          </div>

          {mcpModal.examplePrompt && (
            <div className="border-t border-[var(--dc-border)] pt-3 space-y-1.5">
              <div className="text-[12px] font-medium text-[var(--dc-subtle)]">示例</div>
              <div className="flex items-center justify-between gap-2 rounded-xl bg-[var(--dc-surface-2)] px-3 py-2 text-[12.5px] text-[var(--dc-text-2)]">
                <span>{mcpModal.examplePrompt}</span>
                {installedMcpNames.has(mcpModal.name.toLowerCase()) && (
                  <button
                    onClick={() => {
                      const prompt = mcpModal.examplePrompt!;
                      setMcpModal(null);
                      if (onPrefillInput) {
                        onPrefillInput(prompt);
                      } else {
                        onQuickCommand(prompt);
                      }
                    }}
                    className="shrink-0 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer"
                  >
                    去试试
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="flex items-center justify-between pt-2">
            {installedMcpNames.has(mcpModal.name.toLowerCase()) ? (
              <button
                onClick={async () => {
                  await onDeleteMcp(mcpModal.name);
                  setMcpModal(null);
                }}
                className="rounded-xl border border-rose-200 px-3 py-1.5 text-[12.5px] text-rose-600 hover:bg-rose-50 cursor-pointer"
              >
                移除连接器
              </button>
            ) : (
              <span className="text-[11.5px] text-[var(--dc-subtle)]">凭证仅独立保存在本机配置中</span>
            )}
            <div className="flex items-center gap-2">
              <button
                onClick={() => setMcpModal(null)}
                className="rounded-xl border border-[var(--dc-border)] px-3.5 py-1.5 text-[12.5px] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={() => void onSaveMcp()}
                disabled={savingMcp || !mcpModal.name.trim() || !mcpModal.target.trim()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--dc-accent)] px-4 py-1.5 text-[12.5px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                {savingMcp && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{installedMcpNames.has(mcpModal.name.toLowerCase()) ? "保存更新" : "添加"}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    )}

    {/* Create Custom Skill Modal */}
    {showSkillModal && (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 backdrop-blur-xs p-4"
        onClick={() => setShowSkillModal(false)}
      >
        <div
          className="dc-pop w-full max-w-lg rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] p-5 shadow-2xl space-y-4"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between">
            <div className="text-[15px] font-semibold text-[var(--dc-text)]">新建自定义技能 (SKILL.md)</div>
            <button
              onClick={() => setShowSkillModal(false)}
              className="rounded-lg p-1 text-[var(--dc-subtle)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block text-[12px] font-medium text-[var(--dc-text-2)]">技能标识</label>
                <input
                  value={skillName}
                  onChange={(e) => setSkillName(e.target.value)}
                  placeholder="输入技能名称"
                  className="w-full rounded-xl border border-[var(--dc-border)] px-3 py-2 font-mono text-[12.5px] outline-none focus:border-blue-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-[12px] font-medium text-[var(--dc-text-2)]">一句话说明</label>
                <input
                  value={skillDesc}
                  onChange={(e) => setSkillDesc(e.target.value)}
                  placeholder="描述触发场景与目标"
                  className="w-full rounded-xl border border-[var(--dc-border)] px-3 py-2 text-[12.5px] outline-none focus:border-blue-500"
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-[12px] font-medium text-[var(--dc-text-2)]">执行指令 (Markdown)</label>
              <textarea
                rows={6}
                value={skillBody}
                onChange={(e) => setSkillBody(e.target.value)}
                placeholder="# 步骤&#10;1. 检查相关文件...&#10;2. 输出改动并验证..."
                className="w-full resize-none rounded-xl border border-[var(--dc-border)] p-3 font-mono text-[12.5px] outline-none focus:border-blue-500"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              onClick={() => setShowSkillModal(false)}
              className="rounded-xl border border-[var(--dc-border)] px-3.5 py-1.5 text-[12.5px] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer"
            >
              取消
            </button>
            <button
              onClick={() => void onCreateCustomSkill()}
              disabled={!skillName.trim()}
              className="rounded-xl bg-[var(--dc-accent)] px-4 py-1.5 text-[12.5px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              保存技能
            </button>
          </div>
        </div>
      </div>
    )}

    {/* Developer Plugin Scaffold Modal */}
    {showPluginModal && (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 backdrop-blur-xs p-4"
        onClick={() => setShowPluginModal(false)}
      >
        <div
          className="dc-pop w-full max-w-md rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] p-5 shadow-2xl space-y-4"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between">
            <div className="text-[15px] font-semibold text-[var(--dc-text)]">生成运行时插件脚手架</div>
            <button
              onClick={() => setShowPluginModal(false)}
              className="rounded-lg p-1 text-[var(--dc-subtle)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <p className="text-[12.5px] text-[var(--dc-muted)]">
            将在 .dancoder/plugins/&lt;name&gt;/index.mjs 生成可热插拔插件模板并自动加载。
          </p>
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-[12px] font-medium text-[var(--dc-text-2)]">插件名称</label>
              <input
                value={newPluginName}
                onChange={(e) => setNewPluginName(e.target.value)}
                placeholder="输入插件名称"
                className="w-full rounded-xl border border-[var(--dc-border)] px-3 py-2 font-mono text-[12.5px] outline-none focus:border-blue-500"
              />
            </div>
            <div>
              <label className="mb-1 block text-[12px] font-medium text-[var(--dc-text-2)]">用途描述</label>
              <input
                value={newPluginDesc}
                onChange={(e) => setNewPluginDesc(e.target.value)}
                placeholder="一句话描述插件用途..."
                className="w-full rounded-xl border border-[var(--dc-border)] px-3 py-2 text-[13px] outline-none focus:border-blue-500"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              onClick={() => setShowPluginModal(false)}
              className="rounded-xl border border-[var(--dc-border)] px-3.5 py-1.5 text-[12.5px] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer"
            >
              取消
            </button>
            <button
              onClick={onScaffoldPlugin}
              disabled={!newPluginName.trim()}
              className="rounded-xl bg-[var(--dc-accent)] px-4 py-1.5 text-[12.5px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              生成并加载
            </button>
          </div>
        </div>
      </div>
    )}
  </>
);
