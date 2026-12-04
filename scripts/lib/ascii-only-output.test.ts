import * as NodeVM from "node:vm";
import { expect, it } from "vite-plus/test";

import { escapeNonAscii, shiftSourceMapColumns } from "./ascii-only-output.ts";

const evaluate = (code: string) => NodeVM.runInNewContext(code) as unknown;

it("escapes non-ASCII characters without changing what the code does", () => {
  const source = [
    "// café → done",
    "const é = 'x→y\\😀';",
    'const t = `a→${"✓"}b😀`;',
    "const plain = /[→✓]/.test('✓') && /^😀$/.test('😀') && /^.$/.test('😀') === false;",
    "const unicode = /^.$/u.test('😀') && /[😀]/v.test('😀');",
    "const raw = String.raw`→`;",
    "({ é, t, plain, unicode, raw, key: { '→': 1 }['→'] });",
  ].join("\n");

  const result = escapeNonAscii(source, "chunk.js");

  expect(result).not.toBeNull();
  // A tag can read the raw text of its template, so only that arrow is left as it was.
  expect(result!.kept).toBe(1);
  expect(result!.code.replace("String.raw`→`", "")).toMatch(/^[\x00-\x7f]*$/);
  expect(evaluate(result!.code)).toEqual(evaluate(source));
});

it("moves source map columns past the escapes", () => {
  const result = escapeNonAscii("a('→→');\nb('✓'); c();", "chunk.js");

  expect(result!.code).toBe("a('\\u2192\\u2192');\nb('\\u2713'); c();");
  // Generated columns 0, 2, 6 | 0, 8 become 0, 2, 16 | 0, 13; the source fields stay as they were.
  expect(shiftSourceMapColumns("AAAA,EAAE,IAAI;AACA,QAAQ", result!.lineShifts)).toBe(
    "AAAA,EAAE,cAAI;AACA,aAAQ",
  );
});

it("leaves ASCII code alone", () => {
  expect(escapeNonAscii("const a = 'plain';", "chunk.js")).toBeNull();
});
