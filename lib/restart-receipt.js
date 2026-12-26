import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Mark this host as the successfully relaunched instance. */
export function writeRestartReceipt() {
  const id = process.env.DSH_PURGE_RESTART_ID;
  if (!id) return false;
  const explicit = process.env.DSH_PURGE_RESTART_READY;
  const fp = explicit || path.join(os.tmpdir(), `dsh-purge-restart-${id}.ready`);
  try {
    fs.writeFileSync(fp, JSON.stringify({
      id,
      pid: process.pid,
      at: Date.now(),
      host: true,
    }), "utf8");
    return true;
  } catch {
    return false;
  }
}
