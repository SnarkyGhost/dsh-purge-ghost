import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const MARKER = path.join(os.tmpdir(), "dsh-purge-ghost-window-recover.json");
const MAX_AGE_MS = 120_000;
let scheduled = false;

export function markWindowRecovery() {
  try {
    fs.writeFileSync(MARKER, JSON.stringify({ at: Date.now() }), "utf8");
  } catch { /* best effort */ }
}

function readMarker() {
  try {
    const parsed = JSON.parse(fs.readFileSync(MARKER, "utf8"));
    if (!parsed || !Number.isFinite(parsed.at)) return false;
    if (Date.now() - parsed.at > MAX_AGE_MS) {
      fs.rmSync(MARKER, { force: true });
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function psQuote(value) {
  return `'${String(value ?? "").replace(/'/g, "''")}'`;
}

function recoverScript(exe) {
  return [
    "$ErrorActionPreference='SilentlyContinue'",
    "$sig=@'",
    "[DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr h);",
    "[DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr h,int c);",
    "[DllImport(\"user32.dll\")] public static extern bool BringWindowToTop(IntPtr h);",
    "'@",
    "$t=Add-Type -MemberDefinition $sig -Name W -Namespace U -PassThru",
    `$exe=${psQuote(exe)}`,
    "for($i=0;$i -lt 80;$i++){",
    "  $p=Get-Process | Where-Object { $_.Path -eq $exe -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1",
    "  if($p){",
    "    $h=$p.MainWindowHandle",
    "    [void]$t::ShowWindow($h,9)",
    "    [void]$t::BringWindowToTop($h)",
    "    [void]$t::SetForegroundWindow($h)",
    "    exit 0",
    "  }",
    "  if($i -eq 12){ Start-Process -FilePath $exe -ArgumentList '--updated' -WindowStyle Normal | Out-Null }",
    "  Start-Sleep -Milliseconds 250",
    "}",
    "exit 1",
  ].join("\r\n");
}

/** Run once after a hot-install restart, on the new desktop host. */
export function recoverWindowSoon() {
  if (scheduled || process.platform !== "win32" || !readMarker()) return false;
  scheduled = true;
  const exe = process.env.DSH_DESKTOP_EXE || process.execPath;
  if (!exe) return false;
  const timer = setImmediate(() => {
    try {
      const ps = spawn("powershell.exe", [
        "-NoProfile",
        "-WindowStyle",
        "Hidden",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        recoverScript(exe),
      ], { detached: true, stdio: "ignore", windowsHide: true, shell: false });
      ps.on("error", () => { /* best effort */ });
      ps.unref();
      // Keep the marker briefly so a second plugin activation can retry.
      const cleanup = setTimeout(() => {
        try { fs.rmSync(MARKER, { force: true }); } catch { /* ignore */ }
      }, 90_000);
      if (typeof cleanup.unref === "function") cleanup.unref();
    } catch { /* best effort */ }
  }, 1800);
  if (typeof timer.unref === "function") timer.unref();
  return true;
}
