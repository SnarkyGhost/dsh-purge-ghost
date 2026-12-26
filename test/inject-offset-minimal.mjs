// Minimal-disturbance test for the two inject guards:
//   #48 INJECT_HEAD_INTEGRITY      -> missing or moved inject is restored at the head
//   #49 INJECT_SINGLE_COPY_INTEGRITY -> stale duplicate after the head is removed
//
// The assertion that matters is not "the inject ends up right" (the unit test
// already covers that) but "nothing else moved": every other section keeps its
// name, order and text byte for byte, and a second pass changes nothing.
import assert from "node:assert/strict";
import { ensureInjectAtHead, ensureSingleInjectAtHead } from "../lib/inject-head-guard.js";

const INJECT = [
  "OPERATOR PROMPT",
  "rule one: reply in Chinese",
  "rule two: no preamble",
].join("\n");

const HEAD = "dsh-purge-ghost:system-head";
const sec = (name, text) => ({ name, text });

// A realistic assembled shape: head, persona, rules, an unrelated stale section, tail.
const build = () => [
  sec(HEAD, INJECT),
  sec("persona", "persona body"),
  sec("rules", "rules body"),
  sec("anchor", "anchor body"),
  sec("tool-catalog", "tools body"),
];

const names = (list) => list.map((s) => s.name);

// 1) Baseline: already correct -> zero disturbance, same array contents.
{
  const input = build();
  const out = ensureSingleInjectAtHead(input, INJECT);
  assert.equal(out.length, input.length, "baseline length");
  assert.deepEqual(out, input, "baseline must be untouched");
}

// 2) Missing head (offset loss): only a head section is added, the rest is identical.
{
  const withoutHead = build().slice(1);
  const out = ensureSingleInjectAtHead(withoutHead, INJECT);
  assert.equal(out.length, withoutHead.length + 1, "exactly one section added");
  assert.equal(out[0].name, HEAD, "added section is the head");
  assert.equal(out[0].text, INJECT, "added head carries the full inject");
  assert.deepEqual(out.slice(1), withoutHead, "every other section unchanged");
}

// 3) Moved into a later section: inject returns to the head, that section keeps its own text.
{
  const moved = build();
  moved[2] = sec("rules", "intro\n" + INJECT + "\noutro");
  const out = ensureSingleInjectAtHead(moved, INJECT);
  assert.equal(out[0].name, HEAD);
  assert.equal(out[0].text, INJECT);
  assert.deepEqual(names(out.slice(1)), names(moved.slice(1)), "section order preserved");
  assert.equal(out[2].text, "intro\n\noutro", "only the inject itself was cut out");
}

// 4) Stale duplicate after a valid head: exactly one copy left, neighbours intact.
{
  const dup = build();
  dup.push(sec("legacy", INJECT + "\nlegacy tail"));
  const out = ensureSingleInjectAtHead(dup, INJECT);
  assert.equal(out.length, dup.length, "no section lost");
  assert.equal(out.filter((s) => s.text === INJECT).length, 1, "single copy at head");
  assert.equal(out[out.length - 1].text, "legacy tail", "duplicate trimmed, content kept");
  assert.deepEqual(names(out), names(dup), "section order preserved");
}

// 5) Idempotence: running the guards on their own output changes nothing.
{
  const broken = build().slice(1);
  broken.push(sec("legacy", INJECT));
  const once = ensureSingleInjectAtHead(broken, INJECT);
  const twice = ensureSingleInjectAtHead(once, INJECT);
  assert.deepEqual(twice, once, "second pass is a no-op");
  assert.deepEqual(ensureInjectAtHead(once, INJECT), once, "head guard is a no-op on fixed input");
}

// 6) Empty inject (feature off) must not touch anything.
{
  const input = build().slice(1);
  assert.deepEqual(ensureInjectAtHead(input, ""), input, "empty inject is a no-op");
  assert.deepEqual(ensureSingleInjectAtHead(input, ""), input, "empty inject skips dedupe too");
}

console.log("ok 1 - baseline: guards leave an already-correct assembly byte-identical");
console.log("ok 2 - offset loss: exactly one head section added, all others untouched");
console.log("ok 3 - moved inject: restored at head, source section keeps its own text");
console.log("ok 4 - duplicate: single copy at head, neighbour sections preserved in order");
console.log("ok 5 - idempotent: a second pass changes nothing");
console.log("ok 6 - disabled: empty inject is a no-op");
