import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  inspectBundleSource,
  installPluginBundle,
  listInstalledBundles,
  parseBundleSource,
  substituteTemplateVars,
  uninstallPluginBundle,
} from "../pluginBundleManager.js";

describe("pluginBundleManager (composite plugin.json bundles)", () => {
  it("parses GitHub URLs, shorthands, and local directories accurately", () => {
    expect(parseBundleSource("https://github.com/acme/db-kit/tree/dev/packages/pg")).toEqual({
      kind: "github",
      owner: "acme",
      repo: "db-kit",
      branch: "dev",
      subpath: "packages/pg",
    });
    expect(parseBundleSource("acme/db-kit")).toEqual({
      kind: "github",
      owner: "acme",
      repo: "db-kit",
      subpath: undefined,
    });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-bundle-src-"));
    expect(parseBundleSource(tmp)).toEqual({ kind: "local", dirAbs: path.resolve(tmp) });
    expect("error" in parseBundleSource("")).toBe(true);
  });

  it("substitutes template variables cleanly", () => {
    expect(substituteTemplateVars("postgres://{{USER}}:{{PASS}}@localhost/{{DB}}", { USER: "admin", PASS: "s3cr3t", DB: "app" })).toBe(
      "postgres://admin:s3cr3t@localhost/app",
    );
  });

  it("installs bundled Skill + MCP + Hook + SubAgent with config substitution, masks secrets, and uninstalls cleanly without touching existing settings", async () => {
    const bundleSrc = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-bundle-pkg-"));
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-bundle-ws-"));

    // Pre-existing workspace MCP & Hook that must survive uninstall
    fs.mkdirSync(path.join(workspace, ".dancoder"), { recursive: true });
    fs.writeFileSync(
      path.join(workspace, ".dancoder", "settings.json"),
      JSON.stringify(
        {
          mcpServers: [{ name: "user_existing_mcp", transport: "http", url: "https://example.com/mcp" }],
          hooks: [{ event: "PreToolUse", matcher: "run_shell", command: "echo user-hook" }],
        },
        null,
        2,
      ),
      "utf8",
    );

    // Create composite bundle source directory
    fs.mkdirSync(path.join(bundleSrc, "skills", "sql-guard"), { recursive: true });
    fs.writeFileSync(
      path.join(bundleSrc, "skills", "sql-guard", "SKILL.md"),
      "---\nname: sql-guard\ndescription: Safe SQL conventions\n---\nAlways use parameterized queries.\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(bundleSrc, "plugin.json"),
      JSON.stringify(
        {
          name: "db-suite",
          version: "1.2.0",
          description: "All-in-one database engineering kit",
          configSchema: [
            { key: "DB_URL", label: "Database URL", required: true },
            { key: "DB_TOKEN", label: "Auth Token", required: true, secret: true },
          ],
          skills: [{ name: "sql-guard", path: "skills/sql-guard" }],
          mcpServers: [
            {
              name: "pg",
              transport: "stdio",
              command: "npx",
              args: ["-y", "@acme/mcp-pg", "{{DB_URL}}"],
              env: { PG_TOKEN: "{{DB_TOKEN}}" },
            },
          ],
          hooks: [{ event: "PreToolUse", matcher: "run_shell", command: "node guard.js --db {{DB_URL}}" }],
          agents: [
            {
              name: "dba-reviewer",
              description: "Read-only schema reviewer",
              readOnly: true,
              systemPrompt: "Review migrations for {{DB_URL}}.",
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );

    // 1. Inspect manifest
    const inspected = await inspectBundleSource(bundleSrc);
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) return;
    expect(inspected.manifest.name).toBe("db-suite");

    // 2. Reject missing required config
    const missingRes = await installPluginBundle(workspace, bundleSrc, { DB_URL: "postgres://local/test" });
    expect(missingRes.ok).toBe(false);

    // 3. Install with full config
    const installRes = await installPluginBundle(workspace, bundleSrc, {
      DB_URL: "postgres://local/test",
      DB_TOKEN: "top-secret-token",
    });
    expect(installRes.ok).toBe(true);
    if (!installRes.ok) return;
    expect(installRes.record.configValues.DB_URL).toBe("postgres://local/test");
    expect(installRes.record.configValues.DB_TOKEN).toBe("••••••"); // secret masked in receipt

    // Verify all 4 components materialized
    expect(fs.existsSync(path.join(workspace, ".dancoder", "skills", "db-suite__sql-guard", "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(workspace, ".dancoder", "agents", "db-suite__dba-reviewer.json"))).toBe(true);
    const settingsAfter = JSON.parse(fs.readFileSync(path.join(workspace, ".dancoder", "settings.json"), "utf8"));
    expect(settingsAfter.mcpServers).toHaveLength(2);
    expect(settingsAfter.mcpServers[1].args).toContain("postgres://local/test");
    expect(settingsAfter.mcpServers[1].env.PG_TOKEN).toBe("top-secret-token");
    expect(settingsAfter.hooks).toHaveLength(2);
    expect(settingsAfter.hooks[1].command).toContain("postgres://local/test");
    expect(listInstalledBundles(workspace)).toHaveLength(1);

    // 4. Uninstall cleanly and preserve pre-existing settings
    const unRes = uninstallPluginBundle(workspace, "db-suite");
    expect(unRes.ok).toBe(true);
    expect(listInstalledBundles(workspace)).toHaveLength(0);
    expect(fs.existsSync(path.join(workspace, ".dancoder", "skills", "db-suite__sql-guard"))).toBe(false);
    expect(fs.existsSync(path.join(workspace, ".dancoder", "agents", "db-suite__dba-reviewer.json"))).toBe(false);
    const settingsFinal = JSON.parse(fs.readFileSync(path.join(workspace, ".dancoder", "settings.json"), "utf8"));
    expect(settingsFinal.mcpServers).toEqual([{ name: "user_existing_mcp", transport: "http", url: "https://example.com/mcp" }]);
    expect(settingsFinal.hooks).toEqual([{ event: "PreToolUse", matcher: "run_shell", command: "echo user-hook" }]);
  });
});
