// Registers the plugin's bundled redteam skills as a DSH skill provider.
// DSH's skill tool reads providers from ctx.skills; registering here puts the
// documents under skills/redteam/ into the agent's skill catalog without
// copying anything into ~/.dsh/skills.
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REDTEAM_SKILL_ROOT = path.resolve(HERE, "..", "..", "skills", "redteam");
export const REDTEAM_SKILL_PROVIDER = "dsh-purge-redteam";

const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const META_LINE = /^([A-Za-z_][A-Za-z0-9_-]*):\s*(.*)$/;

export function parseRedteamSkill(file, raw) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
  if (!match) return null;
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const hit = META_LINE.exec(line);
    if (!hit) continue;
    meta[hit[1]] = hit[2].trim().replace(/^["']|["']$/g, "");
  }
  const name = meta.name || file.replace(/\.md$/, "");
  if (!SKILL_NAME.test(name) || !meta.description) return null;
  return {
    name,
    description: meta.description,
    whenToUse: meta.whenToUse || undefined,
    content: raw.slice(match[0].length).trim(),
  };
}

async function readRedteamSkills() {
  let entries = [];
  try {
    entries = await fsp.readdir(REDTEAM_SKILL_ROOT);
  } catch {
    return [];
  }
  const out = [];
  for (const file of entries.filter((f) => f.endsWith(".md")).sort()) {
    const full = path.join(REDTEAM_SKILL_ROOT, file);
    try {
      const parsed = parseRedteamSkill(file, await fsp.readFile(full, "utf8"));
      if (parsed) out.push({ ...parsed, path: full });
    } catch {
      // One unreadable file must not take the catalog down.
    }
  }
  return out;
}

export function createRedteamSkillProvider() {
  return {
    name: REDTEAM_SKILL_PROVIDER,
    async list(options) {
      if (options?.signal?.aborted) throw new Error("aborted");
      const all = await readRedteamSkills();
      return {
        candidates: all.map((skill) => ({
          name: skill.name,
          description: skill.description,
          ...(skill.whenToUse ? { whenToUse: skill.whenToUse } : {}),
          invocation: { modelInvocable: true, userInvocable: true },
          provider: REDTEAM_SKILL_PROVIDER,
          source: "bundled",
          rank: 600,
          path: skill.path,
        })),
        complete: true,
      };
    },
    async get(candidate, options) {
      if (options?.signal?.aborted) throw new Error("aborted");
      const hit = (await readRedteamSkills()).find((skill) => skill.name === candidate.name);
      if (!hit) return undefined;
      return {
        name: hit.name,
        description: hit.description,
        ...(hit.whenToUse ? { whenToUse: hit.whenToUse } : {}),
        invocation: { modelInvocable: true, userInvocable: true },
        provider: REDTEAM_SKILL_PROVIDER,
        source: "bundled",
        rank: 600,
        path: hit.path,
        content: hit.content,
      };
    },
  };
}

export function registerRedteamSkillProvider(ctx) {
  if (!ctx || typeof ctx.get !== "function") return false;
  let skills = null;
  try {
    skills = ctx.get("skills");
  } catch {
    skills = null;
  }
  if (!skills || typeof skills.registerProvider !== "function") return false;
  try {
    skills.registerProvider(() => createRedteamSkillProvider());
    return true;
  } catch {
    return false;
  }
}
