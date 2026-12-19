import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MentionSlashPopover } from "./MentionSlashPopover";

describe("MentionSlashPopover direction & clipping guard", () => {
  const ref = { current: null };
  const noop = () => {};

  it("opens downward (top-full) on welcome screen so overflow-y-auto never clips @ or / popovers", () => {
    const atHtml = renderToStaticMarkup(
      <MentionSlashPopover
        activePopoverMode="at"
        direction="down"
        popoverListRef={ref}
        atEntries={[{ kind: "file", key: "file:README.md", path: "README.md", isDir: false }]}
        slashMatches={[]}
        popoverIdx={0}
        setPopoverIdx={noop}
        acceptPopoverItem={noop}
      />,
    );
    expect(atHtml).toContain("top-full");
    expect(atHtml).not.toContain("bottom-full");
    expect(atHtml).toContain("README.md");

    const slashHtml = renderToStaticMarkup(
      <MentionSlashPopover
        activePopoverMode="slash"
        direction="down"
        popoverListRef={ref}
        atEntries={[]}
        slashMatches={[{ cmd: "/plan", desc: "Enter plan mode", kind: "command" }]}
        popoverIdx={0}
        setPopoverIdx={noop}
        acceptPopoverItem={noop}
      />,
    );
    expect(slashHtml).toContain("top-full");
    expect(slashHtml).not.toContain("bottom-full");
    expect(slashHtml).toContain("/plan");
  });

  it("opens upward (bottom-full) in active chat timeline", () => {
    const html = renderToStaticMarkup(
      <MentionSlashPopover
        activePopoverMode="slash"
        direction="up"
        popoverListRef={ref}
        atEntries={[]}
        slashMatches={[{ cmd: "/compact", desc: "Compact context", kind: "command" }]}
        popoverIdx={0}
        setPopoverIdx={noop}
        acceptPopoverItem={noop}
      />,
    );
    expect(html).toContain("bottom-full");
    expect(html).not.toContain("top-full");
  });
});
