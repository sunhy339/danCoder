import React from "react";
import { fmtDate, type SkillDetailPayload } from "./skillDetailTypes";

export const SkillDetailSidebar: React.FC<{ detail: SkillDetailPayload }> = ({ detail }) => (
  <div className="space-y-4">
    <div className="rounded-xl border border-[#EAEAEA] bg-white overflow-hidden">
      <div className="px-4 py-3 border-b border-[#F2F2F2] text-[13px] font-semibold text-[#111]">信息</div>
      <div className="divide-y divide-[#F5F5F5] text-[12.5px]">
        {[
          { k: "作者", v: detail.author },
          { k: "来源", v: detail.sourceLabel },
          { k: "分类", v: detail.category || "—" },
          { k: "版本", v: detail.version || "—" },
          { k: "许可证", v: detail.license || "—" },
          { k: "更新时间", v: fmtDate(detail.updatedAt) },
        ].map((row) => (
          <div key={row.k} className="flex items-start justify-between gap-3 px-4 py-2.5">
            <span className="text-[#888] shrink-0">{row.k}</span>
            <span className="text-[#111] font-medium text-right break-all">{row.v}</span>
          </div>
        ))}
      </div>
    </div>

    {(detail.frontmatter.allowedTools ||
      detail.frontmatter.userInvocable !== undefined ||
      detail.frontmatter.hooksRaw ||
      Object.keys(detail.frontmatter.extra).length > 0) && (
      <div className="rounded-xl border border-[#EAEAEA] bg-white overflow-hidden">
        <div className="px-4 py-3 border-b border-[#F2F2F2] text-[13px] font-semibold text-[#111]">
          元信息
        </div>
        <div className="divide-y divide-[#F5F5F5] text-[12px]">
          {detail.frontmatter.allowedTools && (
            <div className="flex items-start justify-between gap-3 px-4 py-2.5">
              <span className="text-[#888] font-mono shrink-0">allowed-tools</span>
              <span className="text-[#222] font-mono text-right break-words">
                {detail.frontmatter.allowedTools}
              </span>
            </div>
          )}
          {detail.frontmatter.userInvocable !== undefined && (
            <div className="flex items-center justify-between gap-3 px-4 py-2.5">
              <span className="text-[#888] font-mono">user-invocable</span>
              <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[11px] text-emerald-700">
                {String(detail.frontmatter.userInvocable)}
              </span>
            </div>
          )}
          {detail.frontmatter.hooksRaw && (
            <div className="px-4 py-2.5 space-y-1.5">
              <div className="text-[#888] font-mono">hooks</div>
              <pre className="max-h-48 overflow-auto rounded-lg bg-[#F7F7F7] p-2.5 text-[11px] font-mono text-[#333] whitespace-pre-wrap break-all">
                {detail.frontmatter.hooksRaw}
              </pre>
            </div>
          )}
          {Object.entries(detail.frontmatter.extra)
            .slice(0, 6)
            .map(([k, v]) => (
              <div key={k} className="flex items-start justify-between gap-3 px-4 py-2.5">
                <span className="text-[#888] font-mono shrink-0">{k}</span>
                <span className="text-[#222] text-right break-all line-clamp-2">{v}</span>
              </div>
            ))}
        </div>
      </div>
    )}
  </div>
);
