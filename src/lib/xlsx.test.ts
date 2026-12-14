import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { buildXlsx } from "./xlsx";

describe("buildXlsx", () => {
  it("writes a valid multi-sheet workbook with escaped text and literal formula-like strings", () => {
    const files = unzipSync(buildXlsx([
      { name: "Résultats", rows: [{ Candidat: "A & B", Note: 42, Commentaire: "=1+1" }] },
      { name: "Audit", rows: [{ Motif: "<corrigé>", Référence: null }] },
    ]));
    const workbook = strFromU8(files["xl/workbook.xml"]);
    const results = strFromU8(files["xl/worksheets/sheet1.xml"]);
    const audit = strFromU8(files["xl/worksheets/sheet2.xml"]);

    expect(workbook).toContain('name="Résultats"');
    expect(workbook).toContain('name="Audit"');
    expect(results).toContain("A &amp; B");
    expect(results).toContain("<t xml:space=\"preserve\">=1+1</t>");
    expect(results).not.toContain("<f>");
    expect(audit).toContain("&lt;corrigé&gt;");
    expect(audit).toContain('t="inlineStr"');
  });

  it("rejects a workbook without sheets", () => {
    expect(() => buildXlsx([])).toThrow("au moins une feuille");
  });
});
