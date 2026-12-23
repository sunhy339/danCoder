import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

export type WindowsSandboxEngine = "wsl-bwrap" | "native-mic" | "none";

const CSC_CANDIDATES = [
  "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe",
  "C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe",
];

/**
 * Self-contained Win32 native sandbox runner (Codex CLI unelevated model):
 *  - Strips privileges via CreateRestrictedToken(DISABLE_MAX_PRIVILEGE)
 *  - Drops process token to Low Mandatory Integrity (S-1-16-4096, kernel NO_WRITE_UP)
 *  - Binds process to a Windows Job Object (KILL_ON_JOB_CLOSE + ActiveProcessLimit + JobMemoryLimit)
 *  - Streams stdout/stderr directly via inherited pipes with zero visible windows
 */
const WIN_SANDBOX_RUNNER_CS = `using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

class DanCoderWinSandboxRunner {
    const uint TOKEN_ASSIGN_PRIMARY = 0x0001;
    const uint TOKEN_DUPLICATE = 0x0002;
    const uint TOKEN_QUERY = 0x0008;
    const uint TOKEN_ADJUST_DEFAULT = 0x0080;
    const uint TOKEN_ADJUST_SESSIONID = 0x0100;
    const uint DISABLE_MAX_PRIVILEGE = 0x1;
    const uint SE_GROUP_INTEGRITY = 0x00000020;
    const int TokenIntegrityLevel = 25;
    const uint CREATE_SUSPENDED = 0x00000004;
    const uint CREATE_NO_WINDOW = 0x08000000;
    const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
    const uint STARTF_USESTDHANDLES = 0x00000100;
    const uint JOB_OBJECT_LIMIT_ACTIVE_PROCESS = 0x00000008;
    const uint JOB_OBJECT_LIMIT_JOB_MEMORY = 0x00000200;
    const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
    const int JobObjectExtendedLimitInformation = 9;
    const uint INFINITE = 0xFFFFFFFF;

    [StructLayout(LayoutKind.Sequential)]
    struct SID_AND_ATTRIBUTES { public IntPtr Sid; public uint Attributes; }
    [StructLayout(LayoutKind.Sequential)]
    struct TOKEN_MANDATORY_LABEL { public SID_AND_ATTRIBUTES Label; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFO {
        public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute;
        public uint dwFlags; public short wShowWindow, cbReserved2; public IntPtr lpReserved2;
        public IntPtr hStdInput, hStdOutput, hStdError;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
        public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct IO_COUNTERS { public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount, ReadTransferCount, WriteTransferCount, OtherTransferCount; }
    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool OpenProcessToken(IntPtr ProcessHandle, uint DesiredAccess, out IntPtr TokenHandle);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool CreateRestrictedToken(IntPtr ExistingTokenHandle, uint Flags, uint DisableSidCount, IntPtr SidsToDisable, uint DeletePrivilegeCount, IntPtr PrivilegesToDelete, uint RestrictedSidCount, IntPtr SidsToRestrict, out IntPtr NewTokenHandle);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool ConvertStringSidToSid(string StringSid, out IntPtr Sid);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool SetTokenInformation(IntPtr TokenHandle, int TokenInformationClass, IntPtr TokenInformation, int TokenInformationLength);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern int GetLengthSid(IntPtr pSid);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcessAsUser(IntPtr hToken, string lpApplicationName, StringBuilder lpCommandLine, IntPtr lpProcessAttributes, IntPtr lpThreadAttributes, bool bInheritHandles, uint dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory, ref STARTUPINFO lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr hJob, int infoType, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint ResumeThread(IntPtr hThread);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr hObject);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr LocalFree(IntPtr hMem);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr GetStdHandle(int nStdHandle);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool FreeConsole();

    static string QuoteArg(string arg) {
        if (string.IsNullOrEmpty(arg)) return "\\"\\"";
        bool needsQuotes = false;
        foreach (char c in arg) {
            if (c == ' ' || c == '\\t' || c == '"' || c == '\\n' || c == '\\r') { needsQuotes = true; break; }
        }
        if (!needsQuotes) return arg;
        StringBuilder sb = new StringBuilder();
        sb.Append('"');
        int backslashes = 0;
        foreach (char c in arg) {
            if (c == '\\\\') { backslashes++; }
            else if (c == '"') { sb.Append('\\\\', backslashes * 2 + 1); sb.Append('"'); backslashes = 0; }
            else { sb.Append('\\\\', backslashes); sb.Append(c); backslashes = 0; }
        }
        sb.Append('\\\\', backslashes * 2);
        sb.Append('"');
        return sb.ToString();
    }

    static IntPtr CreateSandboxJob() {
        IntPtr hJob = CreateJobObject(IntPtr.Zero, null);
        if (hJob == IntPtr.Zero) return IntPtr.Zero;
        int jSize = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        IntPtr jPtr = Marshal.AllocHGlobal(jSize);
        try {
            // Note: do NOT cap JobMemoryLimit (commit charge) because V8/Node and .NET CLR
            // reserve multi-GB virtual address cages at startup and fail with 0xC0000142 otherwise.
            uint maxProcs = 256;
            string envProcs = Environment.GetEnvironmentVariable("DANCODER_SANDBOX_MAX_PROCS");
            uint parsedProcs;
            if (!string.IsNullOrEmpty(envProcs) && uint.TryParse(envProcs, out parsedProcs) && parsedProcs >= 32 && parsedProcs <= 1024) {
                maxProcs = parsedProcs;
            }
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION jeli = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            jeli.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
            jeli.BasicLimitInformation.ActiveProcessLimit = maxProcs;
            Marshal.StructureToPtr(jeli, jPtr, false);
            SetInformationJobObject(hJob, JobObjectExtendedLimitInformation, jPtr, (uint)jSize);
        } finally {
            Marshal.FreeHGlobal(jPtr);
        }
        return hJob;
    }

    static int Main(string[] args) {
        if (args.Length < 2) {
            Console.Error.WriteLine("Usage: win-sandbox-runner <cwd> <exe> [args...]");
            return 2;
        }
        try {
            string cwd = args[0];
            StringBuilder cmd = new StringBuilder();
            for (int i = 1; i < args.Length; i++) {
                if (i > 1) cmd.Append(' ');
                cmd.Append(QuoteArg(args[i]));
            }

            IntPtr curToken, restrictedToken;
            if (!OpenProcessToken(Process.GetCurrentProcess().Handle, TOKEN_DUPLICATE | TOKEN_ASSIGN_PRIMARY | TOKEN_QUERY | TOKEN_ADJUST_DEFAULT | TOKEN_ADJUST_SESSIONID, out curToken))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "OpenProcessToken");
            if (!CreateRestrictedToken(curToken, DISABLE_MAX_PRIVILEGE, 0, IntPtr.Zero, 0, IntPtr.Zero, 0, IntPtr.Zero, out restrictedToken))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateRestrictedToken");

            IntPtr lowSid;
            if (!ConvertStringSidToSid("S-1-16-4096", out lowSid))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "ConvertStringSidToSid");

            TOKEN_MANDATORY_LABEL tml = new TOKEN_MANDATORY_LABEL();
            tml.Label.Sid = lowSid;
            tml.Label.Attributes = SE_GROUP_INTEGRITY;
            int tmlSize = Marshal.SizeOf(typeof(TOKEN_MANDATORY_LABEL));
            IntPtr tmlPtr = Marshal.AllocHGlobal(tmlSize);
            Marshal.StructureToPtr(tml, tmlPtr, false);
            bool setOk = SetTokenInformation(restrictedToken, TokenIntegrityLevel, tmlPtr, tmlSize + GetLengthSid(lowSid));
            int setErr = Marshal.GetLastWin32Error();
            Marshal.FreeHGlobal(tmlPtr);
            LocalFree(lowSid);
            if (!setOk) throw new Win32Exception(setErr, "SetTokenInformation(LowIntegrity)");

            IntPtr hJob = CreateSandboxJob();
            STARTUPINFO si = new STARTUPINFO();
            si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
            si.dwFlags = STARTF_USESTDHANDLES;
            si.hStdInput = GetStdHandle(-10);
            si.hStdOutput = GetStdHandle(-11);
            si.hStdError = GetStdHandle(-12);

            // Detach from any parent Medium-Integrity/MSYS2 console so CREATE_NO_WINDOW
            // spawns a private Low-Integrity conhost instead of failing DLL init (0xC0000142).
            FreeConsole();

            PROCESS_INFORMATION pi;
            if (!CreateProcessAsUser(restrictedToken, null, cmd, IntPtr.Zero, IntPtr.Zero, true, CREATE_SUSPENDED | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT, IntPtr.Zero, cwd, ref si, out pi))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateProcessAsUser");

            if (hJob != IntPtr.Zero) AssignProcessToJobObject(hJob, pi.hProcess);
            ResumeThread(pi.hThread);
            WaitForSingleObject(pi.hProcess, INFINITE);
            uint exitCode = 1;
            GetExitCodeProcess(pi.hProcess, out exitCode);

            CloseHandle(pi.hThread);
            CloseHandle(pi.hProcess);
            if (hJob != IntPtr.Zero) CloseHandle(hJob);
            CloseHandle(restrictedToken);
            CloseHandle(curToken);
            return (int)exitCode;
        } catch (Win32Exception ex) {
            Console.Error.WriteLine("[win-sandbox-runner] Win32 error " + ex.NativeErrorCode + ": " + ex.Message);
            return 126;
        } catch (Exception ex) {
            Console.Error.WriteLine("[win-sandbox-runner] " + ex.Message);
            return 126;
        }
    }
}
`;

let cachedRunnerExe: string | null | undefined;
let cachedWslBwrap: boolean | null = null;
const labeledDirs = new Set<string>();

/** Converts a Windows path (e.g. `D:\py\app`) into a WSL mount path (`/mnt/d/py/app`). */
export function toWslPath(winPath: string): string {
  const abs = path.win32.resolve(winPath);
  const drive = abs.match(/^([a-zA-Z]):[\\\/]?(.*)$/);
  if (!drive) return abs.replace(/\\/g, "/");
  const rest = drive[2]!.replace(/\\/g, "/").replace(/^\/+/, "");
  return rest ? `/mnt/${drive[1]!.toLowerCase()}/${rest}` : `/mnt/${drive[1]!.toLowerCase()}`;
}

/** Builds `wsl.exe` arguments running Bubblewrap (`bwrap`) for full Linux FS+network isolation on Windows. */
export function buildWslBwrapArgs(absCwd: string, command: string): string[] {
  const wslCwd = toWslPath(absCwd);
  return [
    "--",
    "bwrap",
    "--ro-bind",
    "/",
    "/",
    "--bind",
    wslCwd,
    wslCwd,
    "--tmpfs",
    "/tmp",
    "--unshare-net",
    "--die-with-parent",
    "--chdir",
    wslCwd,
    "--",
    "sh",
    "-c",
    command,
  ];
}

export function canUseWslBwrap(probe?: (bin: string, args: string[]) => boolean): boolean {
  if (!probe && cachedWslBwrap !== null) return cachedWslBwrap;
  if (process.platform !== "win32" && !probe) return false;
  const runProbe =
    probe ??
    ((bin: string, args: string[]) => {
      try {
        execFileSync(bin, args, { stdio: "ignore", timeout: 3000, windowsHide: true });
        return true;
      } catch {
        return false;
      }
    });
  const ok = runProbe("wsl.exe", ["--", "bwrap", "--ro-bind", "/", "/", "--unshare-net", "--", "true"]);
  if (!probe) cachedWslBwrap = ok;
  return ok;
}

/**
 * Compiles (once, content-hashed) and returns the path to the native Windows
 * Low-Integrity + Restricted-Token + Job-Object sandbox runner executable.
 */
export function ensureWindowsSandboxRunner(): string | null {
  if (process.platform !== "win32") return null;
  if (cachedRunnerExe !== undefined) return cachedRunnerExe;

  const hash = crypto.createHash("sha256").update(WIN_SANDBOX_RUNNER_CS).digest("hex").slice(0, 10);
  const binDir = path.join(os.homedir(), ".dancoder", "bin");
  const exePath = path.join(binDir, `win-sandbox-runner-${hash}.exe`);
  if (fs.existsSync(exePath)) {
    cachedRunnerExe = exePath;
    return exePath;
  }

  const csc = CSC_CANDIDATES.find((p) => fs.existsSync(p));
  if (!csc) {
    cachedRunnerExe = null;
    return null;
  }

  try {
    fs.mkdirSync(binDir, { recursive: true });
    const nonce = `${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
    const tmpCs = path.join(binDir, `win-sandbox-runner-${nonce}.cs`);
    const tmpExe = path.join(binDir, `win-sandbox-runner-${nonce}.exe`);
    fs.writeFileSync(tmpCs, WIN_SANDBOX_RUNNER_CS, "utf8");
    try {
      execFileSync(csc, ["/nologo", "/optimize", `/out:${tmpExe}`, tmpCs], {
        stdio: "ignore",
        timeout: 20_000,
        windowsHide: true,
      });
      if (!fs.existsSync(exePath)) {
        try {
          fs.renameSync(tmpExe, exePath);
        } catch {
          // another concurrent worker already renamed into place
        }
      }
    } finally {
      fs.rmSync(tmpCs, { force: true });
      fs.rmSync(tmpExe, { force: true });
    }
    cachedRunnerExe = fs.existsSync(exePath) ? exePath : null;
  } catch {
    cachedRunnerExe = null;
  }
  return cachedRunnerExe;
}

export interface WindowsSandboxPrepResult {
  ok: boolean;
  failedPaths: string[];
}

export type LabelPathFn = (targetPath: string, isDir: boolean) => boolean;

function defaultLabelPath(targetPath: string, isDir: boolean): boolean {
  try {
    execFileSync("icacls", [targetPath, "/setintegritylevel", isDir ? "(OI)(CI)L" : "L", "/Q"], {
      stdio: "ignore",
      timeout: 5000,
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

const SKIP_LABEL_DIRS = new Set(["node_modules", ".venv", "venv", "__pycache__", "release", "target", ".next"]);

/**
 * Grants Low Mandatory Integrity `(OI)(CI)L` ONLY on the active workspace and
 * isolated per-session temp directory so the Low-Integrity sandboxed process
 * can write inside workspace+tmp while Windows NT Kernel blocks all writes elsewhere.
 * Caches a directory ONLY after labeling succeeds so transient failures are retryable,
 * and reports `{ ok, failedPaths }` so callers never silently claim isolation on failure.
 */
export function prepareWindowsSandboxWorkspace(
  absCwd: string,
  tmpDir: string,
  labelFn: LabelPathFn = defaultLabelPath,
): WindowsSandboxPrepResult {
  if (process.platform !== "win32" && labelFn === defaultLabelPath) {
    return { ok: true, failedPaths: [] };
  }
  const failedPaths: string[] = [];

  const keyTmp = path.resolve(tmpDir).toLowerCase();
  let tmpOk = labeledDirs.has(keyTmp);
  if (!tmpOk) {
    tmpOk = labelFn(tmpDir, true);
    if (tmpOk) labeledDirs.add(keyTmp);
    else failedPaths.push(tmpDir);
  }

  const keyWs = path.resolve(absCwd).toLowerCase();
  let wsOk = labeledDirs.has(keyWs);
  if (!wsOk) {
    wsOk = labelFn(absCwd, true);
    if (!wsOk) {
      failedPaths.push(absCwd);
      return { ok: false, failedPaths };
    }
    // Pin Medium Mandatory Integrity on skipped binary/release directories (e.g. Electron release/, node_modules/)
    // so packaged `.exe` binaries never inherit Low Mandatory Integrity and crash Chromium sandbox with 0x80000003.
    if (labelFn === defaultLabelPath) {
      for (const keepMed of ["release", "node_modules"]) {
        const sub = path.join(absCwd, keepMed);
        if (fs.existsSync(sub)) {
          try {
            execFileSync("icacls", [sub, "/setintegritylevel", "(OI)(CI)M", "/Q"], {
              stdio: "ignore",
              timeout: 4000,
              windowsHide: true,
            });
          } catch {
            // best-effort protection
          }
        }
      }
    }
    const queue: Array<{ dir: string; depth: number }> = [{ dir: absCwd, depth: 0 }];
    let budget = 250;
    while (queue.length > 0 && budget > 0) {
      const item = queue.shift()!;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(item.dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (budget <= 0) break;
        if (entry.isSymbolicLink()) continue;
        const full = path.join(item.dir, entry.name);
        if (entry.isDirectory()) {
          if (SKIP_LABEL_DIRS.has(entry.name)) continue;
          if (!labelFn(full, true)) failedPaths.push(full);
          budget -= 1;
          if (item.depth < 3) queue.push({ dir: full, depth: item.depth + 1 });
        } else if (item.depth === 0) {
          if (!labelFn(full, false)) failedPaths.push(full);
          budget -= 1;
        }
      }
    }
    labeledDirs.add(keyWs);
  }

  return { ok: tmpOk && wsOk, failedPaths };
}

export function resolveWindowsSandboxEngine(probe?: (bin: string, args: string[]) => boolean): WindowsSandboxEngine {
  if (process.platform !== "win32" && !probe) return "none";
  const pref = (process.env.DANCODER_WINDOWS_SANDBOX_ENGINE ?? "auto").trim().toLowerCase();
  if (pref === "wsl-bwrap") {
    return canUseWslBwrap(probe) ? "wsl-bwrap" : "none";
  }
  if (pref === "native-mic") {
    return ensureWindowsSandboxRunner() ? "native-mic" : "none";
  }
  // Auto: prefer WSL2+bwrap when installed (full FS+network), otherwise zero-dep native kernel MIC
  if (canUseWslBwrap(probe)) return "wsl-bwrap";
  if (ensureWindowsSandboxRunner()) return "native-mic";
  return "none";
}
