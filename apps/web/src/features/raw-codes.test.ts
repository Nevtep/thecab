import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import test from "node:test";

const FEATURES = resolve(process.cwd(), "src/features");

function components(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return components(path);
    return path.endsWith(".tsx") ? [path] : [];
  });
}

/**
 * A JSX child that prints a stored code field as is (`{item.reasonCode}`, `{link.kind}`), outside an
 * attribute or a template literal. Those fields hold internal keys, which the screens must translate.
 */
const RAW_CODE_CHILD = /(?<![=$])\{[\w?.]+\.(?:reasonCode|kind)\}/g;

test("no screen prints a reason code or a kind key as is", () => {
  const offenders = components(FEATURES).flatMap((path) =>
    [...readFileSync(path, "utf8").matchAll(RAW_CODE_CHILD)].map((match) => `${relative(FEATURES, path)}: ${match[0]}`));

  assert.deepEqual(offenders, []);
});
