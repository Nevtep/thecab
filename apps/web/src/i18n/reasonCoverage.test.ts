import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";

const SERVER = resolve(process.cwd(), "src/server");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "__fixtures__" || entry.name === "fixtures") return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return path.endsWith(".ts") && !path.endsWith(".test.ts") ? [readFileSync(path, "utf8")] : [];
  });
}

/** Reason codes written literally in a reason list, spread into one conditionally, or declared as a `*_REASON` constant. */
function emittedReasonCodes() {
  const codes = new Set<string>();
  for (const source of sources(SERVER)) {
    for (const match of source.matchAll(/(?:reasonCodes|ReasonCodes|reasons)(?:\.push\(|\.add\(|\s*[:=]\s*\[)([^\]\)\n]*)/g)) {
      for (const code of match[1]!.matchAll(/"([a-zA-Z][a-zA-Z0-9_]{5,})"/g)) codes.add(code[1]!);
    }
    for (const match of source.matchAll(/_REASON(?:_CODE)?\s*=\s*"([a-zA-Z0-9_]+)"/g)) codes.add(match[1]!);
    // A conditional spread into a reason list: `...(cond ? ["code"] : [])`.
    for (const match of source.matchAll(/\.\.\.\([^?\n]*\?\s*\[([^\]\n]*)\]\s*:\s*\[\]\)/g)) {
      for (const code of match[1]!.matchAll(/"([a-z][a-z0-9_]{5,})"/g)) codes.add(code[1]!);
    }
  }
  return [...codes].sort();
}

for (const locale of ["en", "es"]) {
  test(`every reason code the server emits has a ${locale} text`, () => {
    const file = resolve(process.cwd(), `src/i18n/locales/${locale}/coverage.json`);
    const translated = new Set(Object.keys(JSON.parse(readFileSync(file, "utf8")).reasons));

    assert.deepEqual(emittedReasonCodes().filter((code) => !translated.has(code)), []);
  });
}
