const MAC_JXA_LIST_WINDOWS = [
  'ObjC.import("CoreGraphics");',
  'ObjC.import("Foundation");',
  "const listRef = $.CGWindowListCopyWindowInfo(16, 0);",
  "let arr = [];",
  "if (listRef) {",
  "  try {",
  "    arr = ObjC.deepUnwrap(listRef) || [];",
  "  } catch (_e) {",
  "    arr = ObjC.deepUnwrap(ObjC.castRefToObject(listRef)) || [];",
  "  }",
  "}",
  "const out = [];",
  "for (let i = 0; i < arr.length; i += 1) {",
  "  const w = arr[i];",
  "  if (!w || Number(w.kCGWindowLayer) !== 0) continue;",
  "  const num = Number(w.kCGWindowNumber || 0);",
  "  if (!(num > 0)) continue;",
  "  const b = w.kCGWindowBounds || {};",
  "  out.push({",
  "    window_id: num,",
  '    app_name: String(w.kCGWindowOwnerName || ""),',
  '    title: String(w.kCGWindowName || ""),',
  "    width: Number(b.Width || 0),",
  "    height: Number(b.Height || 0),",
  "    is_on_screen: w.kCGWindowIsOnscreen !== false && w.kCGWindowIsOnscreen !== 0,",
  "  });",
  "}",
  "JSON.stringify(out);",
].join("\n");

const MAC_SWIFT_LIST_WINDOWS = [
  "import CoreGraphics",
  "import Foundation",
  "let opts = CGWindowListOption(arrayLiteral: .optionAll, .excludeDesktopElements)",
  "let list = (CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]]) ?? []",
  "var out: [[String: Any]] = []",
  "for w in list {",
  "  let layer = (w[kCGWindowLayer as String] as? NSNumber)?.intValue ?? -1",
  "  if layer != 0 { continue }",
  "  let num = (w[kCGWindowNumber as String] as? NSNumber)?.intValue ?? 0",
  "  if num <= 0 { continue }",
  '  let b = (w[kCGWindowBounds as String] as? [String: Any]) ?? [:]',
  '  let width = (b["Width"] as? NSNumber)?.doubleValue ?? 0',
  '  let height = (b["Height"] as? NSNumber)?.doubleValue ?? 0',
  '  let owner = (w[kCGWindowOwnerName as String] as? String) ?? ""',
  '  let title = (w[kCGWindowName as String] as? String) ?? ""',
  "  let onscreen = (w[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue ?? true",
  '  out.append(["window_id": num, "app_name": owner, "title": title, "width": width, "height": height, "is_on_screen": onscreen])',
  "}",
  "let data = try JSONSerialization.data(withJSONObject: out)",
  'print(String(data: data, encoding: .utf8) ?? "[]")',
].join("\n");

const WIN32_COMMON_HELPERS = `
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
      public int Left;
      public int Top;
      public int Right;
      public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT {
      public int X;
      public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct WINDOWPLACEMENT {
      public int length;
      public int flags;
      public int showCmd;
      public POINT ptMinPosition;
      public POINT ptMaxPosition;
      public RECT rcNormalPosition;
    }

    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    private delegate bool EnumChildProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool EnumChildWindows(IntPtr hWndParent, EnumChildProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    private static extern bool GetWindowPlacement(IntPtr hWnd, ref WINDOWPLACEMENT lpwndpl);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    private static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")]
    private static extern IntPtr GetWindowLongPtr64(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")]
    private static extern int GetWindowLong32(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowTextW(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll")]
    private static extern int GetWindowTextLengthW(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassNameW(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [DllImport("dwmapi.dll")]
    private static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out int pvAttribute, int cbAttribute);

    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentThreadId();

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool QueryFullProcessImageNameW(IntPtr hProcess, int dwFlags, StringBuilder lpExeName, ref int lpdwSize);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);

    private const int GWL_EXSTYLE = -20;
    private const long WS_EX_TOPMOST = 0x00000008L;
    private const long WS_EX_TOOLWINDOW = 0x00000080L;
    private const uint GW_OWNER = 4;
    private const int SW_SHOWNOACTIVATE = 4;
    private const int DWMWA_CLOAKED = 14;
    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    private const uint SWP_NOSIZE = 0x0001;
    private const uint SWP_NOMOVE = 0x0002;
    private const uint SWP_NOACTIVATE = 0x0010;
    private static readonly IntPtr HWND_BOTTOM = new IntPtr(1);
    private static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
    private static readonly IntPtr HWND_NOTOPMOST = new IntPtr(-2);

    private static void EnsureDpiAware() {
      try {
        if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) {
          SetProcessDPIAware();
        }
      } catch {
        try { SetProcessDPIAware(); } catch {}
      }
    }

    private static long GetExStyle(IntPtr hwnd) {
      return IntPtr.Size == 8 ? GetWindowLongPtr64(hwnd, GWL_EXSTYLE).ToInt64() : (long)GetWindowLong32(hwnd, GWL_EXSTYLE);
    }

    private static string ReadWindowText(IntPtr hwnd) {
      int len = GetWindowTextLengthW(hwnd);
      if (len <= 0) return "";
      var sb = new StringBuilder(len + 2);
      GetWindowTextW(hwnd, sb, sb.Capacity);
      return sb.ToString().Trim();
    }

    private static string ReadClassName(IntPtr hwnd) {
      var sb = new StringBuilder(256);
      int n = GetClassNameW(hwnd, sb, sb.Capacity);
      return n > 0 ? sb.ToString() : "";
    }

    private static string ReadProcessName(uint pid) {
      if (pid == 0) return "";
      IntPtr hProc = IntPtr.Zero;
      try {
        hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (hProc != IntPtr.Zero) {
          var sb = new StringBuilder(1024);
          int cap = sb.Capacity;
          if (QueryFullProcessImageNameW(hProc, 0, sb, ref cap) && cap > 0) {
            return Path.GetFileNameWithoutExtension(sb.ToString(0, cap));
          }
        }
      } catch {
      } finally {
        if (hProc != IntPtr.Zero) CloseHandle(hProc);
      }
      try {
        return Process.GetProcessById((int)pid).ProcessName;
      } catch {
        return "";
      }
    }

    private static bool IsShellOverlayClass(string cls) {
      if (string.IsNullOrEmpty(cls)) return false;
      return string.Equals(cls, "Shell_TrayWnd", StringComparison.OrdinalIgnoreCase)
        || string.Equals(cls, "Shell_SecondaryTrayWnd", StringComparison.OrdinalIgnoreCase)
        || string.Equals(cls, "Progman", StringComparison.OrdinalIgnoreCase)
        || string.Equals(cls, "WorkerW", StringComparison.OrdinalIgnoreCase)
        || string.Equals(cls, "tooltips_class32", StringComparison.OrdinalIgnoreCase)
        || string.Equals(cls, "IME", StringComparison.OrdinalIgnoreCase)
        || string.Equals(cls, "MSCTFIME UI", StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsWindowCloaked(IntPtr hwnd) {
      int cloaked = 0;
      if (DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, out cloaked, 4) == 0) {
        return cloaked != 0;
      }
      return false;
    }

    private static void ForceRestoreForeground(IntPtr fg) {
      if (fg == IntPtr.Zero || !IsWindow(fg) || !IsWindowVisible(fg) || IsIconic(fg)) return;
      IntPtr curFg = GetForegroundWindow();
      if (curFg == fg) return;
      uint curTid = GetCurrentThreadId();
      uint dummyPid;
      uint fgTid = GetWindowThreadProcessId(fg, out dummyPid);
      uint activeTid = curFg != IntPtr.Zero ? GetWindowThreadProcessId(curFg, out dummyPid) : 0;
      bool attachedFg = false;
      bool attachedActive = false;
      try {
        if (fgTid != 0 && fgTid != curTid) attachedFg = AttachThreadInput(curTid, fgTid, true);
        if (activeTid != 0 && activeTid != curTid && activeTid != fgTid) attachedActive = AttachThreadInput(curTid, activeTid, true);
        SetForegroundWindow(fg);
      } catch {
      } finally {
        if (attachedActive) AttachThreadInput(curTid, activeTid, false);
        if (attachedFg) AttachThreadInput(curTid, fgTid, false);
      }
    }
`;

/**
 * Parse width and height directly from a PNG buffer's IHDR chunk.
 */
export function readPngDimensions(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return { width: 0, height: 0 };
  if (
    buf.readUInt32BE(0) !== 0x89504e47 ||
    buf.readUInt32BE(4) !== 0x0d0a1a0a ||
    buf.toString("ascii", 12, 16) !== "IHDR"
  ) {
    return { width: 0, height: 0 };
  }
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

/**
 * Extract the last valid JSON object line emitted by a helper script on stdout.
 */
export function parseWindowCaptureJson(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].startsWith("{")) continue;
    try {
      const parsed = JSON.parse(lines[i]);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {}
  }
  return null;
}

/**
 * Rank candidate windows case-insensitively by app/process name or title, preferring main windows with valid area.
 */
export function pickBestMatchingWindow(windows = [], query = "") {
  const q = String(query || "").trim().toLowerCase();
  if (!q || !Array.isArray(windows) || windows.length === 0) return null;
  const qBase = q.endsWith(".exe") ? q.slice(0, -4) : q;

  const scored = [];
  for (const w of windows) {
    if (!w || w.visible === false || w.cloaked === true) continue;
    if (w.layer !== undefined && Number(w.layer) !== 0) continue;

    const appName = String(w.app_name || w.ownerName || w.class || "").trim();
    const wmClass = String(w.wm_class || w.wmClass || "").trim();
    const title = String(w.title || w.name || "").trim();
    const appLow = appName.toLowerCase();
    const appBase = appLow.endsWith(".exe") ? appLow.slice(0, -4) : appLow;
    const wmLow = wmClass.toLowerCase();
    const titleLow = title.toLowerCase();

    const exactApp = Boolean(appLow && (appLow === q || (qBase && appBase === qBase)));
    const appSub = Boolean(
      (appLow && appLow.includes(q)) || (qBase && appBase.includes(qBase)) || (wmLow && wmLow.includes(q))
    );
    const titleSub = Boolean(titleLow && titleLow.includes(q));
    if (!exactApp && !appSub && !titleSub) continue;

    const width = Number(w.width ?? w.bounds?.width ?? 0) || 0;
    const height = Number(w.height ?? w.bounds?.height ?? 0) || 0;
    const area = Number.isFinite(Number(w.area)) ? Number(w.area) : width > 0 && height > 0 ? width * height : 0;

    scored.push({
      win: w,
      tuple: [
        width >= 50 && height >= 50 ? 1 : 0,
        width > 0 && height > 0 ? 1 : 0,
        w.is_main === false ? 0 : 1,
        title ? 1 : 0,
        exactApp ? 1 : 0,
        appSub ? 1 : 0,
        w.minimized ? 0 : 1,
        w.is_on_screen === false ? 0 : 1,
        area,
      ],
    });
  }

  if (scored.length === 0) return null;
  scored.sort((a, b) => {
    for (let i = 0; i < a.tuple.length; i += 1) {
      if (b.tuple[i] !== a.tuple[i]) return b.tuple[i] - a.tuple[i];
    }
    return 0;
  });
  return scored[0].win;
}

/**
 * Build the PowerShell + Win32 P/Invoke script for single-window background PrintWindow capture.
 */
export function buildWin32WindowScreenshotScript() {
  return `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$win32Source = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace LocalMcpWin32 {
  public sealed class CaptureSession {
    public long WindowId;
    public IntPtr Hwnd;
    public IntPtr ForegroundHwnd;
    public IntPtr ShieldedFgHwnd;
    public string Title;
    public string AppName;
    public int Width;
    public int Height;
  }

  internal sealed class WindowCandidate {
    public IntPtr Hwnd;
    public string Title;
    public string AppName;
    public int Width;
    public int Height;
    public int[] Score;
  }

  public static class WindowCapture {
${WIN32_COMMON_HELPERS}
    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdcBlt, uint nFlags);

    private const uint PW_RENDERFULLCONTENT = 0x00000002;

    private static string ResolveEffectiveAppName(IntPtr hwnd, uint pid) {
      string baseName = ReadProcessName(pid);
      if (string.Equals(baseName, "ApplicationFrameHost", StringComparison.OrdinalIgnoreCase)) {
        string childName = "";
        EnumChildWindows(hwnd, (child, lp) => {
          uint cpid = 0;
          GetWindowThreadProcessId(child, out cpid);
          if (cpid != 0 && cpid != pid) {
            string candidate = ReadProcessName(cpid);
            if (!string.IsNullOrEmpty(candidate) && !string.Equals(candidate, "ApplicationFrameHost", StringComparison.OrdinalIgnoreCase)) {
              childName = candidate;
              return false;
            }
          }
          return true;
        }, IntPtr.Zero);
        if (!string.IsNullOrEmpty(childName)) return childName;
      }
      return baseName;
    }

    private static WindowCandidate FindBestWindowByApp(string query) {
      string q = (query ?? "").Trim().ToLowerInvariant();
      if (string.IsNullOrEmpty(q)) return null;
      string qBase = q.EndsWith(".exe") ? q.Substring(0, q.Length - 4) : q;
      int selfPid = Process.GetCurrentProcess().Id;
      var matches = new List<WindowCandidate>();

      EnumWindows((h, lp) => {
        if (!IsWindowVisible(h)) return true;
        if (IsWindowCloaked(h)) return true;
        string cls = ReadClassName(h);
        if (IsShellOverlayClass(cls) || string.Equals(cls, "Windows.UI.Core.CoreWindow", StringComparison.OrdinalIgnoreCase)) {
          return true;
        }
        uint pid = 0;
        GetWindowThreadProcessId(h, out pid);
        if (pid == 0 || (int)pid == selfPid) return true;

        string title = ReadWindowText(h);
        string appName = ResolveEffectiveAppName(h, pid);
        string appLow = (appName ?? "").Trim().ToLowerInvariant();
        string appWithExe = string.IsNullOrEmpty(appLow) ? "" : (appLow + ".exe");
        string titleLow = (title ?? "").Trim().ToLowerInvariant();

        bool exactApp = !string.IsNullOrEmpty(appLow) && (appLow == q || appLow == qBase || appWithExe == q);
        bool appSub = !string.IsNullOrEmpty(appLow) && (appLow.Contains(q) || (!string.IsNullOrEmpty(qBase) && appLow.Contains(qBase)) || appWithExe.Contains(q));
        bool titleSub = !string.IsNullOrEmpty(titleLow) && titleLow.Contains(q);
        if (!exactApp && !appSub && !titleSub) return true;

        bool iconic = IsIconic(h);
        int w = 0;
        int ht = 0;
        if (iconic) {
          var wp = new WINDOWPLACEMENT();
          wp.length = Marshal.SizeOf(typeof(WINDOWPLACEMENT));
          if (GetWindowPlacement(h, ref wp)) {
            w = wp.rcNormalPosition.Right - wp.rcNormalPosition.Left;
            ht = wp.rcNormalPosition.Bottom - wp.rcNormalPosition.Top;
          }
        } else {
          RECT rc;
          if (GetWindowRect(h, out rc)) {
            w = rc.Right - rc.Left;
            ht = rc.Bottom - rc.Top;
          }
        }
        if (w <= 0 || ht <= 0) return true;

        bool isMain = GetWindow(h, GW_OWNER) == IntPtr.Zero && (GetExStyle(h) & WS_EX_TOOLWINDOW) == 0;
        long areaLong = (long)w * (long)ht;
        int areaClamped = areaLong > int.MaxValue ? int.MaxValue : (int)areaLong;

        matches.Add(new WindowCandidate {
          Hwnd = h,
          Title = title,
          AppName = appName,
          Width = w,
          Height = ht,
          Score = new int[] {
            (w >= 50 && ht >= 50) ? 1 : 0,
            isMain ? 1 : 0,
            string.IsNullOrEmpty(title) ? 0 : 1,
            exactApp ? 1 : 0,
            appSub ? 1 : 0,
            iconic ? 0 : 1,
            areaClamped
          }
        });
        return true;
      }, IntPtr.Zero);

      if (matches.Count == 0) return null;
      matches.Sort((a, b) => {
        for (int i = 0; i < a.Score.Length; i++) {
          if (b.Score[i] != a.Score[i]) return b.Score[i].CompareTo(a.Score[i]);
        }
        return 0;
      });
      return matches[0];
    }

    public static CaptureSession PrepareCapture(long targetWindowId, string appQuery) {
      EnsureDpiAware();
      IntPtr hwnd = IntPtr.Zero;
      string title = "";
      string appName = "";

      if (targetWindowId > 0) {
        hwnd = new IntPtr(targetWindowId);
        if (!IsWindow(hwnd)) {
          throw new Exception("Window not found for window_id=" + targetWindowId + ". Call desktop_inspect(action=\\"list_windows\\") to inspect available windows.");
        }
        uint pid = 0;
        GetWindowThreadProcessId(hwnd, out pid);
        title = ReadWindowText(hwnd);
        appName = ResolveEffectiveAppName(hwnd, pid);
      } else {
        WindowCandidate best = FindBestWindowByApp(appQuery);
        if (best == null) {
          throw new Exception("No visible top-level window matched app \\"" + appQuery + "\\". Call desktop_inspect(action=\\"list_windows\\") to inspect available windows.");
        }
        hwnd = best.Hwnd;
        title = best.Title;
        appName = best.AppName;
      }

      var session = new CaptureSession {
        WindowId = hwnd.ToInt64(),
        Hwnd = hwnd,
        ForegroundHwnd = IntPtr.Zero,
        ShieldedFgHwnd = IntPtr.Zero,
        Title = title ?? "",
        AppName = appName ?? ""
      };

      try {
        if (IsIconic(hwnd)) {
          IntPtr fg = GetForegroundWindow();
          session.ForegroundHwnd = fg;
          if (fg != IntPtr.Zero && IsWindow(fg) && fg != hwnd) {
            bool fgWasTopMost = (GetExStyle(fg) & WS_EX_TOPMOST) != 0;
            if (!fgWasTopMost) {
              if (SetWindowPos(fg, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE)) {
                session.ShieldedFgHwnd = fg;
              }
            }
          }
          ShowWindow(hwnd, SW_SHOWNOACTIVATE);
          SetWindowPos(hwnd, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
          Thread.Sleep(150);
          SetWindowPos(hwnd, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        }

        RECT rc;
        if (!GetWindowRect(hwnd, out rc)) {
          throw new Exception("Failed to query window bounds for window_id=" + session.WindowId + ".");
        }
        int width = rc.Right - rc.Left;
        int height = rc.Bottom - rc.Top;
        if (width <= 0 || height <= 0 || IsIconic(hwnd)) {
          throw new Exception("Target window (window_id=" + session.WindowId + ") has invalid dimensions (" + width + "x" + height + ") and cannot be captured.");
        }
        session.Width = width;
        session.Height = height;
        return session;
      } catch {
        FinishCapture(session);
        throw;
      }
    }

    public static void FinishCapture(CaptureSession session) {
      if (session == null) return;
      if (session.ShieldedFgHwnd != IntPtr.Zero && IsWindow(session.ShieldedFgHwnd)) {
        SetWindowPos(session.ShieldedFgHwnd, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        if ((GetExStyle(session.ShieldedFgHwnd) & WS_EX_TOPMOST) != 0) {
          SetWindowPos(session.ShieldedFgHwnd, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        }
      }
      if (session.ForegroundHwnd != IntPtr.Zero && session.ForegroundHwnd != session.Hwnd) {
        if (GetForegroundWindow() != session.ForegroundHwnd) {
          ForceRestoreForeground(session.ForegroundHwnd);
          if (session.Hwnd != IntPtr.Zero && IsWindow(session.Hwnd)) {
            SetWindowPos(session.Hwnd, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
          }
        }
      }
    }
  }
}
'@
Add-Type -TypeDefinition $win32Source
$targetId = 0L
if ($env:LOCAL_MCP_TARGET_WINDOW_ID) {
  $targetId = [long]$env:LOCAL_MCP_TARGET_WINDOW_ID
}
$appQuery = [string]$env:LOCAL_MCP_TARGET_APP
$session = $null
try {
  $session = [LocalMcpWin32.WindowCapture]::PrepareCapture($targetId, $appQuery)
  $bmp = New-Object System.Drawing.Bitmap($session.Width, $session.Height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $hdc = [IntPtr]::Zero
  $captured = $false
  try {
    $hdc = $g.GetHdc()
    $captured = [LocalMcpWin32.WindowCapture]::PrintWindow($session.Hwnd, $hdc, 2)
    if (-not $captured) {
      $captured = [LocalMcpWin32.WindowCapture]::PrintWindow($session.Hwnd, $hdc, 0)
    }
  } finally {
    if ($hdc -ne [IntPtr]::Zero) { $g.ReleaseHdc($hdc) }
    $g.Dispose()
  }
  if (-not $captured) {
    $bmp.Dispose()
    throw "PrintWindow failed for window_id=$($session.WindowId)."
  }
  $bmp.Save($env:LOCAL_MCP_SCREENSHOT_PATH, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  $meta = @{
    window_id = [long]$session.WindowId
    title = [string]$session.Title
    app_name = [string]$session.AppName
    width = [int]$session.Width
    height = [int]$session.Height
  }
  Write-Output ($meta | ConvertTo-Json -Compress)
} finally {
  [LocalMcpWin32.WindowCapture]::FinishCapture($session)
}
`;
}

/**
 * Build the PowerShell + Win32 P/Invoke script for zero-flash bottom-most background open_target.
 */
export function buildWin32BackgroundOpenScript() {
  return `
$ErrorActionPreference = 'Stop'
$win32OpenSource = @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace LocalMcpWin32 {
  public static class BackgroundLauncher {
${WIN32_COMMON_HELPERS}
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct SHELLEXECUTEINFOW {
      public int cbSize;
      public uint fMask;
      public IntPtr hwnd;
      [MarshalAs(UnmanagedType.LPWStr)] public string lpVerb;
      [MarshalAs(UnmanagedType.LPWStr)] public string lpFile;
      [MarshalAs(UnmanagedType.LPWStr)] public string lpParameters;
      [MarshalAs(UnmanagedType.LPWStr)] public string lpDirectory;
      public int nShow;
      public IntPtr hInstApp;
      public IntPtr lpIDList;
      [MarshalAs(UnmanagedType.LPWStr)] public string lpClass;
      public IntPtr hkeyClass;
      public uint dwHotKey;
      public IntPtr hIconOrMonitor;
      public IntPtr hProcess;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct PROCESSENTRY32W {
      public uint dwSize;
      public uint cntUsage;
      public uint th32ProcessID;
      public IntPtr th32DefaultHeapID;
      public uint th32ModuleID;
      public uint cntThreads;
      public uint th32ParentProcessID;
      public int pcPriClassBase;
      public uint dwFlags;
      [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
      public string szExeFile;
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool ShellExecuteExW(ref SHELLEXECUTEINFOW lpExecInfo);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint GetProcessId(IntPtr Process);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateToolhelp32Snapshot(uint dwFlags, uint th32ProcessID);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool Process32FirstW(IntPtr hSnapshot, ref PROCESSENTRY32W lppe);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool Process32NextW(IntPtr hSnapshot, ref PROCESSENTRY32W lppe);

    private const uint SEE_MASK_NOCLOSEPROCESS = 0x00000040;
    private const uint SEE_MASK_FLAG_NO_UI = 0x00000400;
    private const uint TH32CS_SNAPPROCESS = 0x00000002;
    private static readonly IntPtr INVALID_HANDLE_VALUE = new IntPtr(-1);

    private static bool IsSystemHostProcess(string procName) {
      if (string.IsNullOrEmpty(procName)) return false;
      return string.Equals(procName, "shellexperiencehost", StringComparison.OrdinalIgnoreCase)
        || string.Equals(procName, "startmenuexperiencehost", StringComparison.OrdinalIgnoreCase)
        || string.Equals(procName, "textinputhost", StringComparison.OrdinalIgnoreCase)
        || string.Equals(procName, "searchhost", StringComparison.OrdinalIgnoreCase)
        || string.Equals(procName, "lockapp", StringComparison.OrdinalIgnoreCase)
        || string.Equals(procName, "powershell", StringComparison.OrdinalIgnoreCase)
        || string.Equals(procName, "pwsh", StringComparison.OrdinalIgnoreCase);
    }

    private static HashSet<IntPtr> SnapshotVisibleTopWindows() {
      var set = new HashSet<IntPtr>();
      EnumWindows((h, lp) => {
        if (IsWindowVisible(h)) set.Add(h);
        return true;
      }, IntPtr.Zero);
      return set;
    }

    private static void ExpandDescendantPids(HashSet<uint> targetPids) {
      if (targetPids.Count == 0) return;
      IntPtr snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
      if (snap == INVALID_HANDLE_VALUE || snap == IntPtr.Zero) return;
      try {
        var pairs = new List<KeyValuePair<uint, uint>>();
        var entry = new PROCESSENTRY32W();
        entry.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32W));
        if (Process32FirstW(snap, ref entry)) {
          do {
            pairs.Add(new KeyValuePair<uint, uint>(entry.th32ProcessID, entry.th32ParentProcessID));
          } while (Process32NextW(snap, ref entry));
        }
        bool added = true;
        while (added) {
          added = false;
          foreach (var pair in pairs) {
            if (targetPids.Contains(pair.Value) && !targetPids.Contains(pair.Key)) {
              targetPids.Add(pair.Key);
              added = true;
            }
          }
        }
      } finally {
        CloseHandle(snap);
      }
    }

    public static void LaunchBottom(string target, bool isUrl) {
      IntPtr fg = GetForegroundWindow();
      IntPtr shieldedFg = IntPtr.Zero;
      uint fgPid = 0;
      if (fg != IntPtr.Zero && IsWindow(fg)) {
        GetWindowThreadProcessId(fg, out fgPid);
      }
      var existingHwnds = SnapshotVisibleTopWindows();
      var pushedHwnds = new HashSet<IntPtr>();
      var targetPids = new HashSet<uint>();
      int selfPid = Process.GetCurrentProcess().Id;
      IntPtr launchedProcess = IntPtr.Zero;

      try {
        if (fg != IntPtr.Zero && IsWindow(fg) && (GetExStyle(fg) & WS_EX_TOPMOST) == 0) {
          if (SetWindowPos(fg, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE)) {
            shieldedFg = fg;
          }
        }

        var sei = new SHELLEXECUTEINFOW();
        sei.cbSize = Marshal.SizeOf(typeof(SHELLEXECUTEINFOW));
        sei.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_FLAG_NO_UI;
        sei.lpFile = target;
        sei.nShow = SW_SHOWNOACTIVATE;

        if (!ShellExecuteExW(ref sei)) {
          int winErr = Marshal.GetLastWin32Error();
          throw new Win32Exception(winErr);
        }

        uint rootPid = 0;
        if (sei.hProcess != IntPtr.Zero) {
          launchedProcess = sei.hProcess;
          rootPid = GetProcessId(sei.hProcess);
          if (rootPid > 0) targetPids.Add(rootPid);
        }

        var sw = Stopwatch.StartNew();
        const long totalBudgetMs = 800;
        const long subWindowGraceMs = 300;
        const long urlNoProcBudgetMs = 350;
        long firstWindowSeenAt = -1;

        while (sw.ElapsedMilliseconds < totalBudgetMs) {
          ExpandDescendantPids(targetPids);
          EnumWindows((h, lp) => {
            if (h == fg || h == shieldedFg) return true;
            if (!IsWindowVisible(h)) return true;
            string cls = ReadClassName(h);
            if (IsShellOverlayClass(cls)) return true;

            uint pid = 0;
            GetWindowThreadProcessId(h, out pid);
            if (pid == 0 || (int)pid == selfPid) return true;

            bool fromTargetPid = targetPids.Contains(pid);
            if (!fromTargetPid) {
              if (existingHwnds.Contains(h)) return true;
              string pname = ReadProcessName(pid);
              if (IsSystemHostProcess(pname)) return true;
            }

            RECT rc;
            if (!GetWindowRect(h, out rc)) return true;
            int w = rc.Right - rc.Left;
            int ht = rc.Bottom - rc.Top;
            if (w <= 0 || ht <= 0) return true;
            if (!fromTargetPid && pid == fgPid && (w < 60 || ht < 40)) return true;

            SetWindowPos(h, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
            pushedHwnds.Add(h);
            if (firstWindowSeenAt < 0) firstWindowSeenAt = sw.ElapsedMilliseconds;
            return true;
          }, IntPtr.Zero);

          if (firstWindowSeenAt >= 0 && (sw.ElapsedMilliseconds - firstWindowSeenAt) >= subWindowGraceMs) {
            break;
          }
          if (isUrl && rootPid == 0 && firstWindowSeenAt < 0 && sw.ElapsedMilliseconds >= urlNoProcBudgetMs) {
            break;
          }
          Thread.Sleep(25);
        }
      } finally {
        if (launchedProcess != IntPtr.Zero) CloseHandle(launchedProcess);
        foreach (IntPtr h in pushedHwnds) {
          if (IsWindow(h) && IsWindowVisible(h)) {
            SetWindowPos(h, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
          }
        }
        if (shieldedFg != IntPtr.Zero && IsWindow(shieldedFg)) {
          SetWindowPos(shieldedFg, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
          if ((GetExStyle(shieldedFg) & WS_EX_TOPMOST) != 0) {
            SetWindowPos(shieldedFg, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
          }
        }
        ForceRestoreForeground(fg);
      }
    }
  }
}
'@
Add-Type -TypeDefinition $win32OpenSource
$isUrlFlag = [string]$env:LOCAL_MCP_OPEN_IS_URL -eq '1'
[LocalMcpWin32.BackgroundLauncher]::LaunchBottom($env:LOCAL_MCP_OPEN_TARGET, $isUrlFlag)
`;
}

async function listMacWindowsCoreGraphics(execFn) {
  let rawStdout = "";
  let jxaError = null;
  try {
    const res = await execFn("/usr/bin/osascript", ["-l", "JavaScript", "-e", MAC_JXA_LIST_WINDOWS], {
      timeout: 10000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    rawStdout = String(res?.stdout || "").trim();
  } catch (err) {
    jxaError = err;
  }

  if (rawStdout) {
    try {
      const parsed = JSON.parse(rawStdout);
      if (Array.isArray(parsed)) return parsed;
    } catch {}
  }

  let hasClt = false;
  try {
    await execFn("xcode-select", ["-p"], { timeout: 3000, windowsHide: true });
    hasClt = true;
  } catch {
    hasClt = false;
  }

  if (hasClt) {
    const swiftRes = await execFn("swift", ["-e", MAC_SWIFT_LIST_WINDOWS], {
      timeout: 15000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    const parsed = JSON.parse(String(swiftRes?.stdout || "[]").trim() || "[]");
    if (Array.isArray(parsed)) return parsed;
  }

  if (jxaError) {
    throw new Error(`Failed to enumerate macOS windows via CoreGraphics: ${jxaError?.message || String(jxaError)}`);
  }
  return [];
}

/**
 * Resolve a macOS kCGWindowLayer == 0 window matching appQuery via CoreGraphics.
 */
export async function findMacWindowByApp(appQuery, { execFn } = {}) {
  const windows = await listMacWindowsCoreGraphics(execFn);
  const matched = pickBestMatchingWindow(windows, appQuery);
  if (!matched) {
    throw new Error(
      `No visible macOS window matched app "${appQuery}". Call desktop_inspect(action="list_windows") to inspect available windows.`
    );
  }
  return matched;
}

/**
 * Capture a single macOS window (by windowId or appQuery) via screencapture -x -o -l.
 */
export async function captureMacWindowScreenshot({ outFile, windowId, appQuery, execFn } = {}) {
  let targetWindowId = Number(windowId || 0);
  let meta = null;
  if (!(targetWindowId > 0)) {
    meta = await findMacWindowByApp(appQuery, { execFn });
    targetWindowId = Number(meta.window_id);
  }
  try {
    await execFn("screencapture", ["-x", "-o", "-l", String(targetWindowId), outFile], {
      timeout: 15000,
      windowsHide: true,
    });
  } catch (err) {
    const detail = String(err?.stderr || err?.message || err || "").trim();
    throw new Error(
      `macOS single-window screenshot failed for window_id=${targetWindowId}${detail ? `: ${detail}` : "."}`
    );
  }
  return {
    window_id: targetWindowId,
    ...(meta?.title ? { title: String(meta.title).trim() } : {}),
    ...(meta?.app_name ? { app_name: String(meta.app_name).trim() } : {}),
    ...(Number(meta?.width) > 0 && Number(meta?.height) > 0
      ? { width: Math.round(Number(meta.width)), height: Math.round(Number(meta.height)) }
      : {}),
  };
}

/**
 * Capture a single Windows HWND (by windowId or appQuery) via PrintWindow in background.
 */
export async function captureWin32WindowScreenshot({ outFile, windowId, appQuery, config, runPowerShellFn } = {}) {
  const capRes = await runPowerShellFn(buildWin32WindowScreenshotScript(), {
    config,
    timeoutMs: 20000,
    sta: true,
    env: {
      LOCAL_MCP_SCREENSHOT_PATH: outFile,
      LOCAL_MCP_TARGET_WINDOW_ID: windowId > 0 ? String(windowId) : "",
      LOCAL_MCP_TARGET_APP: windowId > 0 ? "" : String(appQuery || ""),
    },
  });
  if (capRes.exitCode !== 0) {
    throw new Error(capRes.stderr?.text?.trim() || capRes.stdout?.text?.trim() || "Window screenshot PowerShell script failed.");
  }
  const parsed = parseWindowCaptureJson(capRes.stdout?.text);
  return {
    window_id: Number(parsed?.window_id || windowId || 0),
    ...(parsed?.title ? { title: String(parsed.title).trim() } : {}),
    ...(parsed?.app_name ? { app_name: String(parsed.app_name).trim() } : {}),
    ...(Number(parsed?.width) > 0 && Number(parsed?.height) > 0
      ? { width: Number(parsed.width), height: Number(parsed.height) }
      : {}),
  };
}

/**
 * Open a Windows target in background without stealing foreground focus or keeping minimized.
 */
export async function openWin32TargetBackground({ target, isUrl = false, config, runPowerShellFn } = {}) {
  const openRes = await runPowerShellFn(buildWin32BackgroundOpenScript(), {
    config,
    timeoutMs: 15000,
    sta: true,
    keepBackground: true,
    env: {
      LOCAL_MCP_OPEN_TARGET: String(target || ""),
      LOCAL_MCP_OPEN_IS_URL: isUrl ? "1" : "0",
    },
  });
  if (openRes.exitCode !== 0) {
    throw new Error(openRes.stderr?.text?.trim() || openRes.stdout?.text?.trim() || "Failed to open target in background.");
  }
}
