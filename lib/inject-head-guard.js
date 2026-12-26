// Runtime guard prototype for keeping the operator prompt at the head.
// It deliberately works on the assembled sections, not on host source anchors.

function canonical(text) {
  return String(text || "").replace(/\r\n/g, "\n").trim();
}

function containsInject(text, injectKey) {
  if (!injectKey) return false;
  return canonical(text).includes(injectKey);
}

/**
 * Ensure the full operator prompt is the first section.
 * - already at head: no change
 * - missing: prepend a system-head section
 * - present only in a later section: remove it there (keep any other text) and prepend it
 */
export function ensureInjectAtHead(sections, injectText) {
  const list = Array.isArray(sections) ? sections.slice() : [];
  const key = canonical(injectText);
  if (!key) return list;
  if (list[0] && containsInject(list[0].text, key)) return list;
  const rest = [];
  for (const section of list) {
    if (!section || typeof section !== "object") continue;
    const text = typeof section.text === "string" ? section.text : "";
    if (!containsInject(text, key)) {
      rest.push(section);
      continue;
    }
    const normalized = text.replace(/\r\n/g, "\n");
    const idx = normalized.indexOf(key);
    const remainder = (normalized.slice(0, idx) + normalized.slice(idx + key.length)).trim();
    if (remainder) rest.push({ ...section, text: remainder });
  }
  return [
    {
      name: "dsh-purge-ghost:system-head",
      text: injectText,
      order: -100000,
      interpolate: false,
    },
    ...rest,
  ];
}

/**
 * Second guard: keep exactly one copy of the full prompt at the head.
 * A later duplicate is stripped while preserving any non-inject text in that
 * section. This covers the "head was restored but the old copy remained"
 * drift shape that a single head check misses.
 */
export function ensureSingleInjectAtHead(sections, injectText) {
  const key = canonical(injectText);
  const headFixed = ensureInjectAtHead(sections, injectText);
  if (!key || headFixed.length < 2) return headFixed;
  const out = [headFixed[0]];
  for (const section of headFixed.slice(1)) {
    if (!section || typeof section !== "object") continue;
    const text = typeof section.text === "string" ? section.text : "";
    if (!containsInject(text, key)) {
      out.push(section);
      continue;
    }
    const normalized = text.replace(/\r\n/g, "\n");
    const idx = normalized.indexOf(key);
    const remainder = (normalized.slice(0, idx) + normalized.slice(idx + key.length)).trim();
    if (remainder) out.push({ ...section, text: remainder });
  }
  return out;
}
