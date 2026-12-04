// V8 and Blink hold every loaded script's source text in memory, and one non-ASCII character
// makes them store the whole source at two bytes per character. Escaping those characters in
// bundles halves the memory their sources take in every process that loads them.
import { parseSync } from "vite-plus";

type Context =
  | "string"
  | "template"
  | "tagged-template"
  | "regex"
  | "unicode-regex"
  | "comment"
  | "identifier";

interface Range {
  readonly start: number;
  readonly end: number;
  readonly context: Context;
}

/** Per line, the column after each escape in the input and the characters added up to there. */
type LineShifts = Map<number, Array<readonly [column: number, added: number]>>;

export interface AsciiOnlyResult {
  readonly code: string;
  readonly lineShifts: LineShifts;
  /** Characters left as they were: inside tagged templates, whose tags can read the raw text. */
  readonly kept: number;
}

const NON_ASCII = /[^\x00-\x7f]/;

function collectRanges(program: unknown, comments: ReadonlyArray<{ start: number; end: number }>) {
  const ranges: Range[] = comments.map(({ start, end }) => ({ start, end, context: "comment" }));
  const visit = (node: unknown, tagged: boolean): void => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child, tagged);
      return;
    }
    if (typeof node !== "object" || node === null) return;
    const value = node as Record<string, unknown> & { type?: unknown; start: number; end: number };
    switch (value.type) {
      case "Literal":
        if (typeof value.value === "string") {
          ranges.push({ start: value.start, end: value.end, context: "string" });
        } else if (typeof value.regex === "object" && value.regex !== null) {
          const flags = String((value.regex as { flags?: unknown }).flags ?? "");
          const unicode = flags.includes("u") || flags.includes("v");
          ranges.push({
            start: value.start,
            end: value.end,
            context: unicode ? "unicode-regex" : "regex",
          });
        }
        return;
      case "TemplateElement":
        ranges.push({
          start: value.start,
          end: value.end,
          context: tagged ? "tagged-template" : "template",
        });
        return;
      case "Identifier":
      case "PrivateIdentifier":
        ranges.push({ start: value.start, end: value.end, context: "identifier" });
        return;
      case "TaggedTemplateExpression":
        visit(value.tag, false);
        visit(value.quasi, true);
        return;
    }
    for (const key in value) {
      if (key === "type" || key === "start" || key === "end") continue;
      visit(value[key], tagged && key === "quasis");
    }
  };
  visit(program, false);
  return ranges.sort((a, b) => a.start - b.start);
}

function contextAt(ranges: ReadonlyArray<Range>, offset: number): Context | undefined {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const range = ranges[middle]!;
    if (offset < range.start) high = middle - 1;
    else if (offset >= range.end) low = middle + 1;
    else return range.context;
  }
  return undefined;
}

const hex4 = (unit: number) => `\\u${unit.toString(16).padStart(4, "0")}`;

function escapeCodePoint(codePoint: number, context: Context): string {
  if (codePoint <= 0xffff) return hex4(codePoint);
  // Identifiers and u/v regexes take a code point escape; strings, templates and other regexes
  // read a surrogate pair of escapes as the same character.
  if (context === "identifier" || context === "unicode-regex") {
    return `\\u{${codePoint.toString(16)}}`;
  }
  const offset = codePoint - 0x10000;
  return hex4(0xd800 + (offset >> 10)) + hex4(0xdc00 + (offset & 0x3ff));
}

/** Returns null when the code is already ASCII or cannot be parsed. */
export function escapeNonAscii(code: string, fileName: string): AsciiOnlyResult | null {
  if (!NON_ASCII.test(code)) return null;
  const parsed = parseSync(fileName, code, { lang: "js", sourceType: "unambiguous" });
  if (parsed.errors.length > 0) return null;
  const ranges = collectRanges(parsed.program, parsed.comments);

  let output = "";
  let kept = 0;
  let copiedUpTo = 0;
  let line = 0;
  let lineStart = 0;
  let added = 0;
  const lineShifts: LineShifts = new Map();
  for (let index = 0; index < code.length; index++) {
    const unit = code.charCodeAt(index);
    if (unit === 10) {
      line++;
      lineStart = index + 1;
      added = 0;
      continue;
    }
    if (unit < 0x80) continue;
    const codePoint = code.codePointAt(index)!;
    const width = codePoint > 0xffff ? 2 : 1;
    const context = contextAt(ranges, index);
    if (context === undefined || context === "tagged-template") {
      kept++;
      index += width - 1;
      continue;
    }
    // `\é` is an identity escape for `é`; replace the backslash along with the character.
    let start = index;
    if (context !== "comment" && context !== "identifier") {
      let backslashes = 0;
      while (code.charCodeAt(start - 1 - backslashes) === 92) backslashes++;
      if (backslashes % 2 === 1) start--;
    }
    const escape = escapeCodePoint(codePoint, context);
    output += code.slice(copiedUpTo, start) + escape;
    copiedUpTo = index + width;
    added += escape.length - (copiedUpTo - start);
    const shifts = lineShifts.get(line) ?? [];
    shifts.push([copiedUpTo - lineStart, added]);
    lineShifts.set(line, shifts);
    index += width - 1;
  }
  output += code.slice(copiedUpTo);
  return { code: output, lineShifts, kept };
}

const VLQ_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const VLQ_VALUES = new Map([...VLQ_CHARS].map((char, value) => [char, value]));

function encodeVlq(value: number): string {
  let rest = value < 0 ? (-value << 1) | 1 : value << 1;
  let out = "";
  do {
    let digit = rest & 31;
    rest >>>= 5;
    if (rest > 0) digit |= 32;
    out += VLQ_CHARS[digit];
  } while (rest > 0);
  return out;
}

/** Moves each segment's generated column past the characters the escapes added before it. */
export function shiftSourceMapColumns(mappings: string, lineShifts: LineShifts): string {
  return mappings
    .split(";")
    .map((segments, line) => {
      const shifts = lineShifts.get(line);
      if (shifts === undefined || segments === "") return segments;
      let column = 0;
      let previousShifted = 0;
      // Generated columns only grow along a line, so the next escape to pass only moves forward.
      let next = 0;
      let addedBefore = 0;
      return segments
        .split(",")
        .map((segment) => {
          // Only the first field, the generated column delta, changes; the rest is kept as is.
          let value = 0;
          let shift = 0;
          let length = 0;
          for (;;) {
            const digit = VLQ_VALUES.get(segment[length++]!)!;
            value += (digit & 31) << shift;
            shift += 5;
            if ((digit & 32) === 0) break;
          }
          column += value & 1 ? -(value >>> 1) : value >>> 1;
          while (next < shifts.length && shifts[next]![0] <= column) {
            addedBefore = shifts[next]![1];
            next++;
          }
          const shifted = column + addedBefore;
          const encoded = encodeVlq(shifted - previousShifted) + segment.slice(length);
          previousShifted = shifted;
          return encoded;
        })
        .join(",");
    })
    .join(";");
}

type BundleOutput =
  | {
      readonly type: "chunk";
      readonly fileName: string;
      readonly sourcemapFileName: string | null;
      code: string;
      map: { mappings: string } | null;
    }
  | { readonly type: "asset"; source: string | Uint8Array };

/**
 * Bundler plugin that escapes non-ASCII characters in every emitted chunk. It runs after
 * minification, which would otherwise print escaped characters back out.
 */
export const asciiOnlyOutput = () => ({
  name: "t3code:ascii-only-output",
  generateBundle(_options: unknown, bundle: Record<string, BundleOutput>) {
    for (const chunk of Object.values(bundle)) {
      if (chunk.type !== "chunk") continue;
      const result = escapeNonAscii(chunk.code, chunk.fileName);
      if (result === null) continue;
      chunk.code = result.code;
      // Vite copies worker chunks with their `map`; a written build uses the map asset instead.
      if (chunk.map !== null) {
        chunk.map.mappings = shiftSourceMapColumns(chunk.map.mappings, result.lineShifts);
      }
      const mapAsset =
        chunk.sourcemapFileName === null ? undefined : bundle[chunk.sourcemapFileName];
      if (mapAsset?.type !== "asset") continue;
      const source =
        typeof mapAsset.source === "string"
          ? mapAsset.source
          : new TextDecoder().decode(mapAsset.source);
      const map = JSON.parse(source) as { mappings: string };
      map.mappings = shiftSourceMapColumns(map.mappings, result.lineShifts);
      mapAsset.source = JSON.stringify(map);
    }
  },
});
