import React, { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileCode2,
  GitBranch,
  Globe,
  HelpCircle,
  Image as ImageIcon,
  Loader2,
  Puzzle,
  Search,
  ShieldAlert,
  Sparkles,
  Square,
  Terminal,
  X,
  XCircle,
} from "lucide-react";
import type { AppState, ImageChip, TimelineItem } from "../types";
import { DiffView, MarkdownView } from "./MarkdownView";

interface ChatAreaProps {
  state: AppState;
  models: string[];
  timeline: TimelineItem[];
  busy: boolean;
  input: string;
  setInput: React.Dispatch<React.SetStateAction<string>>;
  images: ImageChip[];
  setImages: React.Dispatch<React.SetStateAction<ImageChip[]>>;
  onSend: (text?: string) => void;
  onStop: () => void;
  onQuickCommand: (cmd: string) => void;
  onResolveApproval: (callId: string, decision: string, reason?: string) => void;
  onResolveQuestion: (id: string, selected: string[], customText?: string, cancelled?: boolean) => void;
  onResolvePlan: (id: string, decision: string) => void;
}

const SLASH_HINTS = [
  { cmd: "/plan", desc: "Enter read-only Plan mode & decompose task" },
  { cmd: "/diff", desc: "Inspect colorized workspace git diff" },
  { cmd: "/commit", desc: "Draft commit message & commit changes" },
  { cmd: "/repomap", desc: "Show centrality-ranked structural RepoMap" },
  { cmd: "/compact", desc: "Compact conversation into summary anchor" },
  { cmd: "/cost", desc: "Show token budget, cache hit & USD cost" },
  { cmd: "/config", desc: "View or update runtime settings" },
  { cmd: "/plugins reload", desc: "Hot-reload all Mini-Cordis plugins" },
  { cmd: "/lsp", desc: "Inspect persistent LSP & TS engine status" },
];

function getToolIcon(name: string) {
  if (name.includes("shell") || name.includes("task")) return <Terminal className="h-3.5 w-3.5 text-amber-400" />;
  if (name.includes("web")) return <Globe className="h-3.5 w-3.5 text-sky-400" />;
  if (name.includes("grep") || name.includes("glob") || name.includes("search") || name.includes("lsp"))
    return <Search className="h-3.5 w-3.5 text-purple-400" />;
  if (name.includes("plugin")) return <Puzzle className="h-3.5 w-3.5 text-pink-400" />;
  if (name.includes("subagent")) return <GitBranch className="h-3.5 w-3.5 text-emerald-400" />;
  return <FileCode2 className="h-3.5 w-3.5 text-sky-400" />;
}

const ToolCard: React.FC<{ item: Extract<TimelineItem, { kind: "tool" }> }> = ({ item }) => {
  const [open, setOpen] = useState(Boolean(item.diff));
  useEffect(() => {
    if (item.diff) setOpen(true);
  }, [item.diff]);

  const argPreview = Object.entries(item.args || {})
    .slice(0, 2)
    .map(([k, v]) => `${k}=${typeof v === "string" ? v.slice(0, 48) : JSON.stringify(v).slice(0, 40)}`)
    .join(" ");

  return (
    <div className="overflow-hidden rounded-xl border border-zinc-800/90 bg-zinc-900/60">
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-zinc-800/50 transition-colors cursor-pointer"
      >
        <div className="flex min-w-0 items-center gap-2">
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          )}
          {getToolIcon(item.toolName)}
          <span className="font-mono text-[12.5px] font-semibold text-zinc-100">{item.toolName}</span>
          {argPreview && (
            <span className="truncate font-mono text-[11.5px] text-zinc-500">{argPreview}</span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5 font-mono text-[11px]">
          {item.status === "running" ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 text-sky-300">
              <Loader2 className="h-3 w-3 animate-spin" /> running
            </span>
          ) : item.status === "error" ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2 py-0.5 text-rose-300">
              <XCircle className="h-3 w-3" /> ERR {item.durationMs ?? 0}ms
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-emerald-300">
              <CheckCircle2 className="h-3 w-3" /> {item.durationMs ?? 0}ms
            </span>
          )}
        </div>
      </button>
      {open && (
        <div className="border-t border-zinc-800/80 p-3 space-y-2">
          {item.diff ? (
            <DiffView diff={item.diff} />
          ) : (
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono text-[12px] text-zinc-300">
              {item.output || "(waiting for output...)"}
            </pre>
          )}
        </div>
      )}
    </div>
  );
};

const ApprovalCard: React.FC<{
  item: Extract<TimelineItem, { kind: "approval" }>;
  onResolve: (callId: string, decision: string, reason?: string) => void;
}> = ({ item, onResolve }) => {
  const [reason, setReason] = useState("");
  const done = Boolean(item.resolved);
  return (
    <div
      className={`rounded-xl border border-amber-500/50 bg-amber-500/5 p-3.5 space-y-3 ${
        done ? "opacity-60" : ""
      }`}
    >
      <div className="flex items-center justify-between">
        <div className="inline-flex items-center gap-2 text-[13px] font-semibold text-amber-300">
          <ShieldAlert className="h-4 w-4" />
          Permission Required · {item.request.riskLevel}
        </div>
        {done && <span className="font-mono text-[11px] text-zinc-400">[{item.resolved}]</span>}
      </div>
      <div className="rounded-lg bg-zinc-950/80 px-3 py-2 font-mono text-[12px] text-zinc-200">
        {item.request.summary}
      </div>
      {!done && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => onResolve(item.request.callId, "allow")}
            className="rounded-lg bg-emerald-600 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-emerald-500 cursor-pointer"
          >
            Allow Once
          </button>
          <button
            onClick={() => onResolve(item.request.callId, "allow_session")}
            className="rounded-lg bg-sky-600 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-sky-500 cursor-pointer"
          >
            Allow Session ({item.request.scopeRule})
          </button>
          <button
            onClick={() => onResolve(item.request.callId, "allow_always")}
            className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-[12px] font-medium text-amber-200 hover:bg-amber-500/25 cursor-pointer"
          >
            Always Save
          </button>
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Optional deny reason..."
            className="min-w-[160px] flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-[12px] text-zinc-200 outline-none focus:border-rose-400"
          />
          <button
            onClick={() => onResolve(item.request.callId, "deny", reason.trim() || undefined)}
            className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-[12px] font-medium text-rose-300 hover:bg-rose-500/25 cursor-pointer"
          >
            Deny
          </button>
        </div>
      )}
    </div>
  );
};

const QuestionCard: React.FC<{
  item: Extract<TimelineItem, { kind: "question" }>;
  onResolve: (id: string, selected: string[], customText?: string, cancelled?: boolean) => void;
}> = ({ item, onResolve }) => {
  const [selected, setSelected] = useState<string[]>([]);
  const [custom, setCustom] = useState("");
  const done = Boolean(item.resolved);

  const toggle = (label: string) => {
    if (!item.request.multiSelect) {
      onResolve(item.questionId, [label]);
      return;
    }
    setSelected((prev) => (prev.includes(label) ? prev.filter((x) => x !== label) : [...prev, label]));
  };

  return (
    <div
      className={`rounded-xl border border-sky-500/50 bg-sky-500/5 p-3.5 space-y-2.5 ${
        done ? "opacity-60" : ""
      }`}
    >
      <div className="flex items-center justify-between">
        <div className="inline-flex items-center gap-2 text-[13px] font-semibold text-sky-300">
          <HelpCircle className="h-4 w-4" />
          {item.request.question}
        </div>
        {done && <span className="font-mono text-[11px] text-zinc-400">[{item.resolved}]</span>}
      </div>
      {!done && (
        <>
          <div className="grid gap-1.5">
            {item.request.options.map((o, idx) => {
              const active = selected.includes(o.label);
              return (
                <button
                  key={o.label}
                  onClick={() => toggle(o.label)}
                  className={`rounded-lg border px-3 py-2 text-left transition-colors cursor-pointer ${
                    active
                      ? "border-sky-400 bg-sky-500/20 text-zinc-50"
                      : "border-zinc-800 bg-zinc-900/80 text-zinc-200 hover:border-zinc-700"
                  }`}
                >
                  <div className="text-[12.5px] font-medium">
                    {idx + 1}. {o.label}
                  </div>
                  {o.description && <div className="text-[11.5px] text-zinc-400">{o.description}</div>}
                </button>
              );
            })}
          </div>
          <div className="flex gap-2">
            <input
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              placeholder="Or enter custom answer..."
              className="flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-[12px] text-zinc-200 outline-none focus:border-sky-400"
            />
            <button
              onClick={() => onResolve(item.questionId, selected, custom.trim() || undefined, false)}
              className="rounded-lg bg-sky-600 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-sky-500 cursor-pointer"
            >
              Submit
            </button>
            <button
              onClick={() => onResolve(item.questionId, [], undefined, true)}
              className="rounded-lg border border-zinc-700 px-3 py-1.5 text-[12px] text-zinc-400 hover:text-zinc-200 cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </>
      )}
    </div>
  );
};

export const ChatArea: React.FC<ChatAreaProps> = ({
  state,
  models,
  timeline,
  busy,
  input,
  setInput,
  images,
  setImages,
  onSend,
  onStop,
  onQuickCommand,
  onResolveApproval,
  onResolveQuestion,
  onResolvePlan,
}) => {
  const bottomRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [timeline.length, timeline[timeline.length - 1]]);

  const slashMatches =
    input.startsWith("/") && !input.includes(" ")
      ? SLASH_HINTS.filter((h) => h.cmd.startsWith(input.toLowerCase()))
      : [];

  const handleImageFiles = (files: FileList | null) => {
    if (!files) return;
    Array.from(files).forEach((file) => {
      if (!file.type.startsWith("image/")) return;
      const reader = new FileReader();
      reader.onload = () => {
        setImages((prev) => [
          ...prev,
          { path: file.name || `clip-${Date.now()}.png`, mimeType: file.type, dataUrl: String(reader.result) },
        ]);
      };
      reader.readAsDataURL(file);
    });
  };

  return (
    <main className="flex flex-1 flex-col overflow-hidden bg-zinc-950">
      {/* Scrollable Timeline */}
      <div className="flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-3xl space-y-4">
          {timeline.length === 0 ? (
            <div className="py-16 text-center">
              <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-sky-500/30 bg-sky-500/10">
                <Sparkles className="h-6 w-6 text-sky-400" />
              </div>
              <h1 className="text-xl font-semibold text-zinc-100">DanCoder Desktop Workspace</h1>
              <p className="mt-1.5 text-[13px] text-zinc-400">
                30-node Agent Harness · Persistent LSP · Mini-Cordis Hot Plugins · Time-Machine Rewind
              </p>
              <div className="mt-8 grid grid-cols-2 gap-3 text-left">
                {[
                  { title: "Analyze architecture", prompt: "用 repo_map 梳理当前项目的核心模块与架构关系" },
                  { title: "Run tests & diagnose", prompt: "运行当前项目的测试套件，如果失败请定位原因并修复" },
                  { title: "Review uncommitted diff", prompt: "/diff" },
                  { title: "Scaffold a live plugin", prompt: "用 manage_plugins 帮我创建一个热加载插件脚手架并演示运行" },
                ].map((card) => (
                  <button
                    key={card.title}
                    onClick={() => onSend(card.prompt)}
                    className="rounded-xl border border-zinc-800/90 bg-zinc-900/50 p-3.5 hover:border-sky-500/40 hover:bg-zinc-900 transition-colors cursor-pointer"
                  >
                    <div className="text-[13px] font-medium text-zinc-100">{card.title}</div>
                    <div className="mt-1 truncate text-[12px] text-zinc-500">{card.prompt}</div>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            timeline.map((item) => {
              if (item.kind === "user") {
                return (
                  <div key={item.id} className="flex justify-end">
                    <div className="max-w-[85%] rounded-2xl rounded-tr-sm border border-sky-500/25 bg-sky-500/10 px-4 py-2.5 text-[13.5px] leading-relaxed text-zinc-100 whitespace-pre-wrap">
                      {item.text}
                      {item.imagesCount ? (
                        <div className="mt-1.5 font-mono text-[11px] text-sky-300">
                          [{item.imagesCount} attached image(s)]
                        </div>
                      ) : null}
                    </div>
                  </div>
                );
              }
              if (item.kind === "thinking") {
                return (
                  <details
                    key={item.id}
                    className="rounded-xl border border-purple-500/25 bg-purple-500/5 px-3.5 py-2"
                  >
                    <summary className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] font-medium text-purple-300">
                      <Brain className="h-3.5 w-3.5" />
                      {item.streaming ? "Thinking..." : "Thought process"}
                    </summary>
                    <pre className="mt-2 whitespace-pre-wrap font-mono text-[12px] leading-relaxed text-zinc-400">
                      {item.text}
                    </pre>
                  </details>
                );
              }
              if (item.kind === "assistant") {
                return (
                  <div key={item.id} className="px-1">
                    <MarkdownView content={item.text} />
                  </div>
                );
              }
              if (item.kind === "tool") {
                return <ToolCard key={item.id} item={item} />;
              }
              if (item.kind === "approval") {
                return <ApprovalCard key={item.id} item={item} onResolve={onResolveApproval} />;
              }
              if (item.kind === "question") {
                return <QuestionCard key={item.id} item={item} onResolve={onResolveQuestion} />;
              }
              if (item.kind === "plan_approval") {
                const done = Boolean(item.resolved);
                return (
                  <div
                    key={item.id}
                    className={`rounded-xl border border-purple-500/50 bg-purple-500/5 p-3.5 space-y-2.5 ${
                      done ? "opacity-60" : ""
                    }`}
                  >
                    <div className="text-[13px] font-semibold text-purple-300">
                      Plan Ready: {item.plan.goal}
                    </div>
                    {!done && (
                      <div className="flex flex-wrap gap-2">
                        <button
                          onClick={() => onResolvePlan(item.planId, "approve_auto_edit")}
                          className="rounded-lg bg-emerald-600 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-emerald-500 cursor-pointer"
                        >
                          Approve &amp; Execute (auto-edit)
                        </button>
                        <button
                          onClick={() => onResolvePlan(item.planId, "approve_default")}
                          className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-[12px] text-amber-200 cursor-pointer"
                        >
                          Approve (default)
                        </button>
                        <button
                          onClick={() => onResolvePlan(item.planId, "keep_planning")}
                          className="rounded-lg border border-zinc-700 px-3 py-1.5 text-[12px] text-zinc-300 cursor-pointer"
                        >
                          Keep Planning
                        </button>
                      </div>
                    )}
                  </div>
                );
              }
              // notice
              const isDiff = item.text.includes("diff --git ") || item.text.includes("\n@@ ");
              return (
                <div
                  key={item.id}
                  className={`rounded-xl border px-3.5 py-2.5 text-[12px] ${
                    item.isError
                      ? "border-rose-500/35 bg-rose-500/10 text-rose-300"
                      : "border-zinc-800 bg-zinc-900/70 text-zinc-300"
                  }`}
                >
                  {isDiff ? (
                    <DiffView diff={item.text} />
                  ) : (
                    <pre className="whitespace-pre-wrap break-words font-mono leading-relaxed">{item.text}</pre>
                  )}
                </div>
              );
            })
          )}
          <div ref={bottomRef} />
        </div>
      </div>

      {/* Floating Codex/CC-Haha Composer */}
      <div className="border-t border-zinc-800/80 bg-zinc-950/95 px-6 py-3.5">
        <div className="relative mx-auto max-w-3xl">
          {/* Slash Command Popover */}
          {slashMatches.length > 0 && (
            <div className="absolute bottom-full left-0 right-0 mb-2 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900 shadow-2xl">
              {slashMatches.map((h) => (
                <button
                  key={h.cmd}
                  onClick={() => setInput(h.cmd + " ")}
                  className="flex w-full items-center justify-between px-3.5 py-2 text-left text-[12.5px] hover:bg-zinc-800 cursor-pointer"
                >
                  <span className="font-mono font-semibold text-sky-400">{h.cmd}</span>
                  <span className="text-zinc-400">{h.desc}</span>
                </button>
              ))}
            </div>
          )}

          <div className="rounded-2xl border border-zinc-700/80 bg-zinc-900/90 p-3 shadow-lg focus-within:border-sky-500/60 transition-colors">
            {/* Image preview chips */}
            {images.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-2">
                {images.map((img, i) => (
                  <div
                    key={i}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-1 text-[11.5px] font-mono text-zinc-300"
                  >
                    <img src={img.dataUrl} alt="" className="h-5 w-5 rounded object-cover" />
                    <span className="max-w-[140px] truncate">{img.path}</span>
                    <button
                      onClick={() => setImages((prev) => prev.filter((_, idx) => idx !== i))}
                      className="text-zinc-500 hover:text-rose-400 cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  onSend();
                }
              }}
              onPaste={(e) => {
                const items = e.clipboardData?.items;
                if (!items) return;
                for (const item of Array.from(items)) {
                  if (item.type.startsWith("image/")) {
                    const f = item.getAsFile();
                    if (!f) continue;
                    const reader = new FileReader();
                    reader.onload = () => {
                      setImages((prev) => [
                        ...prev,
                        { path: `clipboard-${Date.now()}.png`, mimeType: f.type, dataUrl: String(reader.result) },
                      ]);
                    };
                    reader.readAsDataURL(f);
                  }
                }
              }}
              rows={2}
              placeholder="Ask DanCoder anything, type /command, !shell, @file, or Ctrl+V screenshot..."
              className="w-full resize-none bg-transparent text-[13.5px] leading-relaxed text-zinc-100 placeholder-zinc-500 outline-none"
            />

            {/* Bottom Controls inside Composer Pill */}
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/80 pt-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => handleImageFiles(e.target.files)}
                />
                <button
                  onClick={() => fileInputRef.current?.click()}
                  title="Attach image"
                  className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-1.5 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200 cursor-pointer"
                >
                  <ImageIcon className="h-3.5 w-3.5" />
                </button>
                <select
                  value={state.model}
                  onChange={(e) => onQuickCommand(`/model ${e.target.value}`)}
                  className="max-w-[165px] truncate rounded-lg border border-zinc-800 bg-zinc-950/80 px-2 py-1 text-[11.5px] text-zinc-300 outline-none hover:border-zinc-700 cursor-pointer"
                >
                  {(models.includes(state.model) ? models : [state.model, ...models]).map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
                <select
                  value={state.reasoningEffort}
                  onChange={(e) => onQuickCommand(`/effort ${e.target.value}`)}
                  className="rounded-lg border border-zinc-800 bg-zinc-950/80 px-2 py-1 text-[11.5px] text-zinc-300 outline-none hover:border-zinc-700 cursor-pointer"
                >
                  <option value="none">effort: none</option>
                  <option value="low">effort: low</option>
                  <option value="medium">effort: medium</option>
                  <option value="high">effort: high</option>
                </select>
                <select
                  value={state.permissionMode}
                  onChange={(e) => onQuickCommand(`/mode ${e.target.value}`)}
                  className="rounded-lg border border-zinc-800 bg-zinc-950/80 px-2 py-1 text-[11.5px] text-zinc-300 outline-none hover:border-zinc-700 cursor-pointer"
                >
                  <option value="default">mode: default</option>
                  <option value="auto-edit">mode: auto-edit</option>
                  <option value="plan">mode: plan</option>
                  <option value="bypass">mode: bypass</option>
                </select>
                <select
                  value={state.sandboxMode}
                  onChange={(e) => onQuickCommand(`/sandbox ${e.target.value}`)}
                  className="rounded-lg border border-zinc-800 bg-zinc-950/80 px-2 py-1 text-[11.5px] text-zinc-300 outline-none hover:border-zinc-700 cursor-pointer"
                >
                  <option value="local">local</option>
                  <option value="os-sandbox">os-sandbox</option>
                  <option value="docker">docker</option>
                </select>
              </div>

              <div className="flex items-center gap-1.5">
                {busy && (
                  <button
                    onClick={onStop}
                    className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1.5 text-[12px] font-medium text-white hover:bg-rose-500 cursor-pointer"
                  >
                    <Square className="h-3 w-3 fill-current" /> Stop
                  </button>
                )}
                <button
                  onClick={() => onSend()}
                  disabled={!input.trim() && images.length === 0}
                  className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-sky-500 disabled:opacity-40 cursor-pointer"
                >
                  <ArrowUp className="h-3.5 w-3.5" /> {busy ? "Steer" : "Send"}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
};
