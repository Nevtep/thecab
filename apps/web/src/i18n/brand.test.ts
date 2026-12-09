import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

test("interface copy names the current protocol Aero", () => {
  const root = resolve(process.cwd(), "src/i18n/locales");
  const offenders = readdirSync(root).flatMap((language) =>
    readdirSync(resolve(root, language))
      // Keys keep their names; only the texts shown to the user are checked.
      .filter((file) => /: ".*Aerodrome(?! \(legacy\))/.test(readFileSync(resolve(root, language, file), "utf8")))
      .map((file) => `${language}/${file}`));

  assert.deepEqual(offenders, []);
});
