import { describe, expect, it } from "vitest";
import { parseDelimitedText } from "./csvParser";

describe("parseDelimitedText", () => {
  it("parses standard CSV with quoted commas, escaped quotes, and multiline values", () => {
    const csv = [
      'name,role,note',
      'Alice,"Staff, Eng","Said ""hi"""',
      'Bob,Designer,"Line 1',
      'Line 2"',
    ].join("\n");

    const table = parseDelimitedText(csv);
    expect(table.headers).toEqual(["name", "role", "note"]);
    expect(table.rows).toEqual([
      ["Alice", "Staff, Eng", 'Said "hi"'],
      ["Bob", "Designer", "Line 1\nLine 2"],
    ]);
    expect(table.truncated).toBe(false);
    expect(table.totalRows).toBe(2);
  });

  it("parses TSV with tab delimiter and strips UTF-8 BOM", () => {
    const tsv = "\uFEFFid\tvalue\r\n1\tfoo\r\n2\tbar\r\n";
    const table = parseDelimitedText(tsv, { delimiter: "\t" });
    expect(table.headers).toEqual(["id", "value"]);
    expect(table.rows).toEqual([
      ["1", "foo"],
      ["2", "bar"],
    ]);
  });

  it("respects maxRows truncation and normalizes ragged rows", () => {
    const csv = "a,b\n1,2,3\n4\n5,6\n";
    const table = parseDelimitedText(csv, { maxRows: 2 });
    expect(table.headers).toEqual(["a", "b", "Col 3"]);
    expect(table.rows).toEqual([
      ["1", "2", "3"],
      ["4", "", ""],
    ]);
    expect(table.truncated).toBe(true);
    expect(table.totalRows).toBe(3);
  });
});
