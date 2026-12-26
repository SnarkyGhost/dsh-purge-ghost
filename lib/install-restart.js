import fs from "node:fs";
import path from "node:path";

/**
 * Detect a plugin that was placed into node_modules after this host process
 * started. A natural boot after install has older package timestamps and is
 * left alone; a live install/update has a newer stamp and is restarted once
 * so the new bundle starts from a clean process.
 */
export function installedPackageStamp(packageJsonPath) {
  const paths = [packageJsonPath, path.dirname(packageJsonPath)];
  const times = [];
  for (const target of paths) {
    try {
      const stat = fs.statSync(target);
      for (const value of [stat.mtimeMs, stat.ctimeMs, stat.birthtimeMs]) {
        if (Number.isFinite(value)) times.push(value);
      }
    } catch { /* missing manifest or directory */ }
  }
  return times.length > 0 ? Math.max(...times) : 0;
}

export function hotInstallRestartDecision({ packageJsonPath, processStartMs, marginMs = 500 } = {}) {
  const started = Number.isFinite(processStartMs) ? processStartMs : Date.now() - process.uptime() * 1000;
  const installedAt = installedPackageStamp(packageJsonPath);
  if (installedAt === 0) return { restart: false, reason: "package-manifest-missing", installedAt, processStartMs: started };
  if (installedAt > started + marginMs) {
    return { restart: true, reason: "installed-after-host-start", installedAt, processStartMs: started };
  }
  return { restart: false, reason: "installed-before-host-start", installedAt, processStartMs: started };
}

/**
 * Dedupe key is the install stamp, not the process. A pid-wide flag meant one
 * failed attempt (e.g. the relaunch script could not start) silenced every
 * later enable in the same host process until it was restarted by hand.
 */
export function hotInstallRestartAlreadyRequested(installedAt = 0) {
  return globalThis.__dshPurgeHotInstallRestartPid === process.pid
    && globalThis.__dshPurgeHotInstallRestartStamp === installedAt;
}

export function markHotInstallRestartRequested(installedAt = 0) {
  globalThis.__dshPurgeHotInstallRestartPid = process.pid;
  globalThis.__dshPurgeHotInstallRestartStamp = installedAt;
}

export function clearHotInstallRestartRequested() {
  delete globalThis.__dshPurgeHotInstallRestartPid;
  delete globalThis.__dshPurgeHotInstallRestartStamp;
}
