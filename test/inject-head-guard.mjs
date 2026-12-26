import assert from "node:assert/strict";
import { ensureInjectAtHead, ensureSingleInjectAtHead } from "../lib/inject-head-guard.js";

const inject = "OPERATOR PROMPT BODY\nline two";
const at = (name, text) => ({ name, text });

// Already at head: untouched.
const already = [at("persona", inject + "\n\npersona"), at("tail", "tail")];
assert.deepEqual(ensureInjectAtHead(already, inject), already);

// Missing: prepend the full prompt.
const missing = [at("persona", "persona"), at("tail", "tail")];
const fixed = ensureInjectAtHead(missing, inject);
assert.equal(fixed[0].name, "dsh-purge-ghost:system-head");
assert.equal(fixed[0].text, inject);
assert.deepEqual(fixed.slice(1), missing);

// Moved into a later section: remove it there and restore head.
const moved = [at("persona", "persona"), at("inject", "before\n" + inject + "\nafter")];
const movedFixed = ensureInjectAtHead(moved, inject);
assert.equal(movedFixed[0].name, "dsh-purge-ghost:system-head");
assert.equal(movedFixed[0].text, inject);
assert.deepEqual(movedFixed.slice(1), [at("persona", "persona"), at("inject", "before\n\nafter")]);

// CRLF in the assembled section must still be recognized as the same inject.
const crlf = [at("persona", inject.replace(/\n/g, "\r\n") + "\r\n\r\npersona")];
assert.deepEqual(ensureInjectAtHead(crlf, inject), crlf);

// Empty inject is a no-op.
assert.deepEqual(ensureInjectAtHead(missing, ""), missing);

// Second guard: a stale copy after a valid head must be removed.
const duplicated = [at("persona", inject), at("old", inject + "\nkeep this")];
const deduped = ensureSingleInjectAtHead(duplicated, inject);
assert.equal(deduped.length, 2);
assert.equal(deduped[0].text, inject);
assert.equal(deduped[1].text, "keep this");

console.log("ok 1 - inject head guard preserves head, restores moved/missing prompt, handles CRLF");
console.log("ok 2 - single-copy guard removes stale duplicate after a valid head");
console.log("2 passed");
