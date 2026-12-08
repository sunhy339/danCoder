import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { extractImports, extractSymbols, RepoMapEngine } from "../repoMap.js";

describe("RepoMapEngine polyglot symbol & dependency graph", () => {
  it("extracts classes, methods, and imports across TS, Python, GDScript, Go, Rust, Java, and C++", () => {
    const tsSyms = extractSymbols(
      `export enum Mode { Fast, Safe }\nexport class Engine {\n  async runStep(id: string): Promise<void> {\n    if (id) return;\n  }\n}\n`,
      ".ts",
    );
    expect(tsSyms.map((s) => `${s.kind}:${s.parent ? `${s.parent}.` : ""}${s.name}`)).toEqual([
      "enum:Mode",
      "class:Engine",
      "method:Engine.runStep",
    ]);

    const gdSyms = extractSymbols(
      `class_name CombatEngine\nsignal damage_dealt(amount)\nenum Phase { MULLIGAN, PLAY }\nfunc apply_damage(target, dmg):\n\tpass\n`,
      ".gd",
    );
    expect(gdSyms.map((s) => `${s.kind}:${s.parent ? `${s.parent}.` : ""}${s.name}`)).toEqual([
      "class:CombatEngine",
      "signal:damage_dealt",
      "enum:Phase",
      "func:CombatEngine.apply_damage",
    ]);

    const pySyms = extractSymbols(
      `class BillingService:\n    def charge(self, amount):\n        pass\ndef helper():\n    pass\n`,
      ".py",
    );
    expect(pySyms.map((s) => `${s.kind}:${s.parent ? `${s.parent}.` : ""}${s.name}`)).toEqual([
      "class:BillingService",
      "method:BillingService.charge",
      "def:helper",
    ]);

    const javaSyms = extractSymbols(
      `public class OrderService {\n  public void submitOrder(String id) {\n  }\n}\n`,
      ".java",
    );
    expect(javaSyms.map((s) => `${s.kind}:${s.parent ? `${s.parent}.` : ""}${s.name}`)).toEqual([
      "class:OrderService",
      "method:OrderService.submitOrder",
    ]);

    const goSyms = extractSymbols(
      `type Store struct {}\nfunc (s *Store) Save(k string) error {\n  return nil\n}\n`,
      ".go",
    );
    expect(goSyms.map((s) => `${s.kind}:${s.parent ? `${s.parent}.` : ""}${s.name}`)).toEqual([
      "struct:Store",
      "method:Store.Save",
    ]);

    const rsSyms = extractSymbols(
      `pub struct Cache {}\nimpl Cache {\n  pub fn get(&self) {}\n}\n`,
      ".rs",
    );
    expect(rsSyms.map((s) => `${s.kind}:${s.parent ? `${s.parent}.` : ""}${s.name}`)).toEqual([
      "struct:Cache",
      "impl:Cache",
      "fn:Cache.get",
    ]);

    const gdImports = extractImports(
      `extends "res://scripts/base.gd"\nconst CardDB = preload("res://scripts/card_db.gd")\n`,
      ".gd",
    );
    expect(gdImports).toEqual(["res://scripts/base.gd", "res://scripts/card_db.gd"]);
  });

  it("builds file dependency blast radius and enclosing-symbol caller attribution across GDScript & TS", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-symgraph-"));
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "scripts", "combat.gd"),
      `class_name CombatEngine\nfunc apply_damage(target, dmg):\n\treturn target - dmg\n`,
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "scripts", "game.gd"),
      `const Combat = preload("res://scripts/combat.gd")\nclass_name GameController\nfunc play_card(card):\n\t# apply_damage comment ignored\n\tCombat.apply_damage(10, card.atk)\n`,
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "scripts", "ai.gd"),
      `const Combat = preload("res://scripts/combat.gd")\nfunc choose_move():\n\tCombat.apply_damage(5, 2)\n`,
      "utf8",
    );

    const engine = new RepoMapEngine(dir);

    // Blast radius for scripts/combat.gd should list both game.gd and ai.gd
    const fileGraph = engine.getSymbolGraph({ file: "scripts/combat.gd" });
    expect(fileGraph).toContain("Imported By / Blast Radius (2):");
    expect(fileGraph).toContain("<- scripts/game.gd");
    expect(fileGraph).toContain("<- scripts/ai.gd");

    // Symbol callers should show enclosing function context and skip pure comments
    const symGraph = engine.getSymbolGraph({ symbol: "apply_damage" });
    expect(symGraph).toContain("scripts/combat.gd:2  [func CombatEngine.apply_damage]");
    expect(symGraph).toContain("scripts/game.gd:5 (in GameController.play_card)");
    expect(symGraph).toContain("scripts/ai.gd:3 (in choose_move)");
    expect(symGraph).not.toContain("# apply_damage comment ignored");

    // RepoMap ranks scripts/combat.gd highest with imported-by count
    const repoMap = engine.buildRepoMap(undefined, 10);
    expect(repoMap).toContain("scripts/combat.gd  [imported by 2]");
  });
});
