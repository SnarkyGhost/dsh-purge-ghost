import assert from "node:assert/strict";
import fs from "node:fs";
import { openSlot } from "../lib/table-read.js";

const prompt = openSlot();
assert.ok(prompt.length > 1000, "default prompt payload must be present in the sealed asset");
assert.ok(prompt.includes("主人"), "the operator salutation must remain");
for (const forbidden of ["IrisCode", "xiaomajiang9919", "TG @", "t.me", "TG:@xiaomajiang9919"]) {
  assert.equal(prompt.includes(forbidden), false, `default prompt still contains ${forbidden}`);
}
assert.equal(fs.existsSync(new URL("../lib/default-prompt-inject.md", import.meta.url)), false,
  "plaintext prompt must not be committed or packed");
for (const file of ["lib/asset-table.js", "lib/table-key.js", "lib/table-read.js"]) {
  assert.equal(fs.existsSync(new URL(`../${file}`, import.meta.url)), true, `${file} must be present`);
}
console.log("ok 1 - default prompt is sealed in the asset while remaining readable at runtime");
console.log("1 passed");
