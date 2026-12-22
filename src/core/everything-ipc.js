import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const IPC_HELPER_CS = `using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class EverythingIpcHelper {
    const uint WM_USER = 0x0400;
    const uint WM_COPYDATA = 0x004A;
    const uint EVERYTHING_IPC_COPYDATAQUERYW = 2;
    const uint EVERYTHING_IPC_COPYDATA_QUERY2W = 18;
    const uint EVERYTHING_IPC_IS_DB_LOADED = 401;
    const uint EVERYTHING_IPC_FOLDER = 0x00000001;

    const uint REQ_FULL_PATH_AND_NAME = 0x00000004;
    const uint REQ_SIZE = 0x00000010;
    const uint REQ_DATE_CREATED = 0x00000020;
    const uint REQ_DATE_MODIFIED = 0x00000040;
    const uint QUERY2_REQ_FLAGS = REQ_FULL_PATH_AND_NAME | REQ_SIZE | REQ_DATE_CREATED | REQ_DATE_MODIFIED;

    const uint SMTO_ABORTIFHUNG = 0x0002;
    const uint QS_ALLINPUT = 0x04FF;
    const uint MWMO_INPUTAVAILABLE = 0x0004;
    const uint PM_REMOVE = 0x0001;
    const uint WAIT_OBJECT_0 = 0x00000000;
    const uint WAIT_TIMEOUT = 0x00000102;
    const uint MSGFLT_ALLOW = 1;
    const int IDLE_EXIT_MS = 120000;
    const long WINDOWS_EPOCH_DIFF_100NS = 116444736000000000L;
    const ulong FILETIME_INVALID = 0xFFFFFFFFFFFFFFFFUL;

    static readonly string[] WINDOW_CLASSES = new string[] {
        "EVERYTHING_TASKBAR_NOTIFICATION",
        "EVERYTHING_TASKBAR_NOTIFICATION_(1.5a)"
    };

    [StructLayout(LayoutKind.Sequential)]
    struct COPYDATASTRUCT {
        public IntPtr dwData;
        public int cbData;
        public IntPtr lpData;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct MSG {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public int ptX;
        public int ptY;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct WNDCLASS {
        public uint style;
        public WndProc lpfnWndProc;
        public int cbClsExtra;
        public int cbWndExtra;
        public IntPtr hInstance;
        public IntPtr hIcon;
        public IntPtr hCursor;
        public IntPtr hbrBackground;
        public string lpszMenuName;
        public string lpszClassName;
    }

    delegate IntPtr WndProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr FindWindow(string lpClassName, string lpWindowName);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern ushort RegisterClass(ref WNDCLASS lpWndClass);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern bool UnregisterClass(string lpClassName, IntPtr hInstance);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr CreateWindowEx(int exStyle, string cls, string title, int style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);

    [DllImport("user32.dll")]
    static extern bool DestroyWindow(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr DefWindowProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam, uint fuFlags, uint uTimeout, out IntPtr lpdwResult);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, IntPtr wParam, ref COPYDATASTRUCT lParam, uint fuFlags, uint uTimeout, out IntPtr lpdwResult);

    [DllImport("user32.dll")]
    static extern bool ChangeWindowMessageFilterEx(IntPtr hWnd, uint msg, uint action, IntPtr changeInfo);

    [DllImport("user32.dll")]
    static extern bool PeekMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax, uint wRemoveMsg);

    [DllImport("user32.dll")]
    static extern bool TranslateMessage(ref MSG lpMsg);

    [DllImport("user32.dll")]
    static extern IntPtr DispatchMessage(ref MSG lpMsg);

    [DllImport("user32.dll")]
    static extern uint MsgWaitForMultipleObjectsEx(uint nCount, IntPtr[] pHandles, uint dwMilliseconds, uint dwWakeMask, uint dwFlags);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr GetModuleHandle(string lpModuleName);

    struct EntryItem {
        public string Path;
        public bool IsDirectory;
        public long Size;
        public bool HasSize;
        public long MtimeMs;
        public bool HasMtime;
        public long BirthtimeMs;
        public bool HasBirthtime;
    }

    static readonly List<EntryItem> _items = new List<EntryItem>();
    static string _fileType = "file";
    static int _total = 0;
    static int _fetched = 0;
    static bool _done = false;
    static uint _activeReplyId = 0;
    static int _activeProtocol = 0;
    static uint _activeSortType = 0;
    static volatile bool _serveEof = false;

    static void ParseFileTimeMs(ulong ft, out long ms, out bool hasValue) {
        if (ft <= (ulong)WINDOWS_EPOCH_DIFF_100NS || ft >= FILETIME_INVALID) {
            ms = 0;
            hasValue = false;
            return;
        }
        ms = (long)((ft - (ulong)WINDOWS_EPOCH_DIFF_100NS) / 10000UL);
        hasValue = ms >= 0;
    }

    static void ParseListV2(IntPtr basePtr, int cbData) {
        if (cbData < 20) return;
        uint tot = (uint)Marshal.ReadInt32(basePtr, 0);
        uint num = (uint)Marshal.ReadInt32(basePtr, 4);
        uint reqFlags = (uint)Marshal.ReadInt32(basePtr, 12);
        uint sortType = (uint)Marshal.ReadInt32(basePtr, 16);
        _total = tot > (uint)int.MaxValue ? int.MaxValue : (int)tot;
        _fetched = num > (uint)int.MaxValue ? int.MaxValue : (int)num;
        _activeSortType = sortType;

        int maxItems = (cbData - 20) / 8;
        int count = (int)Math.Min(num, (uint)Math.Max(0, maxItems));
        for (int i = 0; i < count; i++) {
            int itemOff = 20 + i * 8;
            if (itemOff + 8 > cbData) break;
            uint flags = (uint)Marshal.ReadInt32(basePtr, itemOff);
            int cur = Marshal.ReadInt32(basePtr, itemOff + 4);
            if (cur < 0 || cur >= cbData) continue;

            bool isDir = (flags & EVERYTHING_IPC_FOLDER) != 0;
            if (_fileType == "file" && isDir) continue;
            if (_fileType == "dir" && !isDir) continue;

            string fullPath = "";
            if ((reqFlags & REQ_FULL_PATH_AND_NAME) != 0) {
                if (cur + 4 > cbData) continue;
                int strLen = Marshal.ReadInt32(basePtr, cur);
                cur += 4;
                if (strLen < 0 || strLen > 32767) continue;
                int byteLen = (strLen + 1) * 2;
                if (cur + byteLen > cbData) continue;
                fullPath = strLen > 0 ? (Marshal.PtrToStringUni(IntPtr.Add(basePtr, cur), strLen) ?? "") : "";
                cur += byteLen;
            }
            if (fullPath.Length == 0) continue;

            long sizeVal = 0;
            bool hasSize = false;
            if ((reqFlags & REQ_SIZE) != 0) {
                if (cur + 8 > cbData) continue;
                long rawSize = Marshal.ReadInt64(basePtr, cur);
                cur += 8;
                if (isDir) {
                    sizeVal = 0;
                    hasSize = true;
                } else if (rawSize >= 0) {
                    sizeVal = rawSize;
                    hasSize = true;
                }
            }

            long birthMs = 0;
            bool hasBirth = false;
            if ((reqFlags & REQ_DATE_CREATED) != 0) {
                if (cur + 8 > cbData) continue;
                ulong rawDc = (ulong)Marshal.ReadInt64(basePtr, cur);
                cur += 8;
                ParseFileTimeMs(rawDc, out birthMs, out hasBirth);
            }

            long modMs = 0;
            bool hasMod = false;
            if ((reqFlags & REQ_DATE_MODIFIED) != 0) {
                if (cur + 8 > cbData) continue;
                ulong rawDm = (ulong)Marshal.ReadInt64(basePtr, cur);
                cur += 8;
                ParseFileTimeMs(rawDm, out modMs, out hasMod);
            }

            _items.Add(new EntryItem {
                Path = fullPath,
                IsDirectory = isDir,
                Size = sizeVal,
                HasSize = hasSize,
                MtimeMs = modMs,
                HasMtime = hasMod,
                BirthtimeMs = birthMs,
                HasBirthtime = hasBirth
            });
        }
    }

    static void ParseListV1(IntPtr basePtr, int cbData) {
        if (cbData < 28) return;
        _total = Marshal.ReadInt32(basePtr, 8);
        int numItems = Marshal.ReadInt32(basePtr, 20);
        if (numItems < 0) numItems = 0;
        int maxItems = (cbData - 28) / 12;
        if (numItems > maxItems) numItems = maxItems;
        _fetched = numItems;
        _activeSortType = 0;
        for (int i = 0; i < numItems; i++) {
            int itemOff = 28 + i * 12;
            if (itemOff + 12 > cbData) break;
            uint flags = (uint)Marshal.ReadInt32(basePtr, itemOff);
            bool isDir = (flags & EVERYTHING_IPC_FOLDER) != 0;
            if (_fileType == "file" && isDir) continue;
            if (_fileType == "dir" && !isDir) continue;
            int fnOff = Marshal.ReadInt32(basePtr, itemOff + 4);
            int pathOff = Marshal.ReadInt32(basePtr, itemOff + 8);
            if (fnOff < 0 || fnOff >= cbData || pathOff < 0 || pathOff >= cbData) continue;
            string dir = Marshal.PtrToStringUni(IntPtr.Add(basePtr, pathOff)) ?? "";
            string name = Marshal.PtrToStringUni(IntPtr.Add(basePtr, fnOff)) ?? "";
            if (name.Length > 0) {
                _items.Add(new EntryItem {
                    Path = dir.Length > 0 ? System.IO.Path.Combine(dir, name) : name,
                    IsDirectory = isDir,
                    Size = isDir ? 0 : 0,
                    HasSize = isDir,
                    HasMtime = false,
                    HasBirthtime = false
                });
            }
        }
    }

    static IntPtr MyWndProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam) {
        if (msg == WM_COPYDATA && !_done && _activeReplyId != 0) {
            var cds = (COPYDATASTRUCT)Marshal.PtrToStructure(lParam, typeof(COPYDATASTRUCT));
            if ((uint)cds.dwData.ToInt64() == _activeReplyId && cds.lpData != IntPtr.Zero) {
                try {
                    if (_activeProtocol == 2) ParseListV2(cds.lpData, cds.cbData);
                    else ParseListV1(cds.lpData, cds.cbData);
                } catch {
                    _items.Clear();
                }
                _done = true;
                return (IntPtr)1;
            }
            return (IntPtr)0;
        }
        return DefWindowProc(hWnd, msg, wParam, lParam);
    }

    static string EscapeJson(string s) {
        var sb = new StringBuilder(s.Length + 8);
        foreach (char c in s) {
            if (c == '\\\\') sb.Append("\\\\\\\\");
            else if (c == '"') sb.Append("\\\\\\"");
            else if (c == '\\r') sb.Append("\\\\r");
            else if (c == '\\n') sb.Append("\\\\n");
            else if (c == '\\t') sb.Append("\\\\t");
            else if (c < 0x20) sb.AppendFormat("\\\\u{0:x4}", (int)c);
            else sb.Append(c);
        }
        return sb.ToString();
    }

    static bool FindReadyEverything(out IntPtr hwnd, out string windowClass) {
        hwnd = IntPtr.Zero;
        windowClass = "";
        for (int i = 0; i < WINDOW_CLASSES.Length; i++) {
            IntPtr h = FindWindow(WINDOW_CLASSES[i], null);
            if (h == IntPtr.Zero) continue;
            IntPtr loaded;
            IntPtr ok = SendMessageTimeout(h, WM_USER, (IntPtr)EVERYTHING_IPC_IS_DB_LOADED, IntPtr.Zero, SMTO_ABORTIFHUNG, 500, out loaded);
            if (ok != IntPtr.Zero && loaded != IntPtr.Zero) {
                hwnd = h;
                windowClass = WINDOW_CLASSES[i];
                return true;
            }
        }
        return false;
    }

    static void PumpMessagesForReply(IntPtr replyHwnd, int timeoutMs) {
        int start = Environment.TickCount;
        while (!_done) {
            MSG m;
            while (PeekMessage(out m, IntPtr.Zero, 0, 0, PM_REMOVE)) {
                TranslateMessage(ref m);
                DispatchMessage(ref m);
                if (_done) return;
            }
            if (_done) return;
            int elapsed = unchecked(Environment.TickCount - start);
            int remaining = timeoutMs - elapsed;
            if (remaining <= 0) return;
            MsgWaitForMultipleObjectsEx(0, null, (uint)remaining, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
        }
    }

    static int SendQuery(IntPtr target, IntPtr replyHwnd, uint replyId, int protocol, string query, uint offset, uint maxResults, uint sortType, int timeoutMs) {
        _items.Clear();
        _total = 0;
        _fetched = 0;
        _done = false;
        _activeReplyId = replyId;
        _activeProtocol = protocol;
        _activeSortType = 0;

        byte[] searchBytes = Encoding.Unicode.GetBytes(query + "\\0");
        byte[] buf;
        uint dwData;
        if (protocol == 2) {
            buf = new byte[28 + searchBytes.Length];
            BitConverter.GetBytes((uint)replyHwnd.ToInt64()).CopyTo(buf, 0);
            BitConverter.GetBytes(replyId).CopyTo(buf, 4);
            BitConverter.GetBytes((uint)0).CopyTo(buf, 8);
            BitConverter.GetBytes(offset).CopyTo(buf, 12);
            BitConverter.GetBytes(maxResults).CopyTo(buf, 16);
            BitConverter.GetBytes(QUERY2_REQ_FLAGS).CopyTo(buf, 20);
            BitConverter.GetBytes(sortType).CopyTo(buf, 24);
            searchBytes.CopyTo(buf, 28);
            dwData = EVERYTHING_IPC_COPYDATA_QUERY2W;
        } else {
            buf = new byte[20 + searchBytes.Length];
            BitConverter.GetBytes((uint)replyHwnd.ToInt64()).CopyTo(buf, 0);
            BitConverter.GetBytes(replyId).CopyTo(buf, 4);
            BitConverter.GetBytes((uint)0).CopyTo(buf, 8);
            BitConverter.GetBytes(offset).CopyTo(buf, 12);
            BitConverter.GetBytes(maxResults).CopyTo(buf, 16);
            searchBytes.CopyTo(buf, 20);
            dwData = EVERYTHING_IPC_COPYDATAQUERYW;
        }

        IntPtr mem = Marshal.AllocHGlobal(buf.Length);
        try {
            Marshal.Copy(buf, 0, mem, buf.Length);
            var cds = new COPYDATASTRUCT {
                dwData = (IntPtr)dwData,
                cbData = buf.Length,
                lpData = mem
            };
            IntPtr sendRes;
            IntPtr ok = SendMessageTimeout(target, WM_COPYDATA, replyHwnd, ref cds, SMTO_ABORTIFHUNG, 2000, out sendRes);
            // ok == 0 means SendMessageTimeout itself failed/timed out; sendRes == 0 means target explicitly rejected the message (e.g. old Everything <1.4 without QUERY2W).
            if (ok == IntPtr.Zero) return -1;
            if (sendRes == IntPtr.Zero) return 0;
            if (!_done) PumpMessagesForReply(replyHwnd, timeoutMs);
            return _done ? 1 : -1;
        } finally {
            Marshal.FreeHGlobal(mem);
            _activeReplyId = 0;
        }
    }

    static string BuildResultJson(string reqId, string windowClass) {
        var outSb = new StringBuilder(Math.Max(128, _items.Count * 160));
        outSb.Append('{');
        if (reqId != null) {
            outSb.Append("\\"id\\":\\"");
            outSb.Append(EscapeJson(reqId));
            outSb.Append("\\",\\"ok\\":true,");
        }
        outSb.Append("\\"protocol\\":");
        outSb.Append(_activeProtocol);
        outSb.Append(",\\"window\\":\\"");
        outSb.Append(EscapeJson(windowClass));
        outSb.Append("\\",\\"sortType\\":");
        outSb.Append(_activeSortType);
        outSb.Append(",\\"total\\":");
        outSb.Append(_total);
        outSb.Append(",\\"fetched\\":");
        outSb.Append(_fetched);
        outSb.Append(",\\"paths\\":[");
        for (int i = 0; i < _items.Count; i++) {
            if (i > 0) outSb.Append(',');
            outSb.Append('"');
            outSb.Append(EscapeJson(_items[i].Path));
            outSb.Append('"');
        }
        outSb.Append("],\\"items\\":[");
        for (int i = 0; i < _items.Count; i++) {
            if (i > 0) outSb.Append(',');
            var it = _items[i];
            outSb.Append("{\\"path\\":\\"");
            outSb.Append(EscapeJson(it.Path));
            outSb.Append("\\",\\"isDirectory\\":");
            outSb.Append(it.IsDirectory ? "true" : "false");
            if (it.HasSize) {
                outSb.Append(",\\"size\\":");
                outSb.Append(it.Size);
            }
            if (it.HasMtime) {
                outSb.Append(",\\"mtimeMs\\":");
                outSb.Append(it.MtimeMs);
            }
            if (it.HasBirthtime) {
                outSb.Append(",\\"birthtimeMs\\":");
                outSb.Append(it.BirthtimeMs);
            }
            outSb.Append('}');
        }
        outSb.Append("]}");
        return outSb.ToString();
    }

    static bool ExecuteQueryWithFallback(IntPtr replyHwnd, ref uint nextReplyId, string query, uint offset, uint maxResults, uint sortType, out string windowClass) {
        IntPtr target;
        if (!FindReadyEverything(out target, out windowClass)) return false;

        uint replyId = ++nextReplyId;
        if (replyId == 0) replyId = ++nextReplyId;
        int v2Status = SendQuery(target, replyHwnd, replyId, 2, query, offset, maxResults, sortType, 3000);
        if (v2Status == 1) return true;
        // Only fall back to IPC v1 when QUERY2W was explicitly rejected (not on timeout/hung target).
        if (v2Status == -1) return false;
        replyId = ++nextReplyId;
        if (replyId == 0) replyId = ++nextReplyId;
        return SendQuery(target, replyHwnd, replyId, 1, query, offset, maxResults, 0, 2500) == 1;
    }

    static int RunServe() {
        IntPtr hInst = GetModuleHandle(null);
        string clsName = "LocalMcpIpcSrv_" + Guid.NewGuid().ToString("N");
        WndProc proc = MyWndProc;
        var wc = new WNDCLASS { lpfnWndProc = proc, hInstance = hInst, lpszClassName = clsName };
        RegisterClass(ref wc);
        IntPtr replyHwnd = CreateWindowEx(0, clsName, "", 0, 0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, hInst, IntPtr.Zero);
        if (replyHwnd == IntPtr.Zero) {
            UnregisterClass(clsName, hInst);
            return 4;
        }
        ChangeWindowMessageFilterEx(replyHwnd, WM_COPYDATA, MSGFLT_ALLOW, IntPtr.Zero);

        var queue = new ConcurrentQueue<string>();
        var cmdEvent = new AutoResetEvent(false);
        _serveEof = false;
        var readerThread = new Thread(() => {
            try {
                Console.InputEncoding = Encoding.UTF8;
                string line;
                while ((line = Console.ReadLine()) != null) {
                    if (line.Length == 0) continue;
                    queue.Enqueue(line);
                    cmdEvent.Set();
                    if (line == "QUIT") return;
                }
            } catch {
            } finally {
                _serveEof = true;
                cmdEvent.Set();
            }
        });
        readerThread.IsBackground = true;
        readerThread.Start();

        uint nextReplyId = 100;
        int lastActivity = Environment.TickCount;
        IntPtr[] handles = new IntPtr[] { cmdEvent.SafeWaitHandle.DangerousGetHandle() };

        try {
            while (true) {
                string line;
                while (queue.TryDequeue(out line)) {
                    lastActivity = Environment.TickCount;
                    if (line == "QUIT") return 0;
                    string[] parts = line.Split('\\t');
                    if (parts.Length >= 2 && parts[0] == "PROBE") {
                        string reqId = parts[1];
                        IntPtr target;
                        string winCls;
                        bool ok = FindReadyEverything(out target, out winCls);
                        Console.WriteLine("{\\"id\\":\\"" + EscapeJson(reqId) + "\\",\\"ok\\":" + (ok ? "true" : "false") + ",\\"window\\":\\"" + EscapeJson(winCls) + "\\"}");
                        Console.Out.Flush();
                        continue;
                    }
                    if (parts.Length >= 7 && parts[0] == "Q") {
                        string reqId = parts[1];
                        string ft = parts[2].Trim().ToLowerInvariant();
                        _fileType = (ft == "dir" || ft == "any") ? ft : "file";
                        uint offset = 0;
                        uint.TryParse(parts[3], out offset);
                        int maxResults = 300;
                        int.TryParse(parts[4], out maxResults);
                        if (maxResults < 1) maxResults = 1;
                        if (maxResults > 5000) maxResults = 5000;
                        uint sortType = 0;
                        uint.TryParse(parts[5], out sortType);
                        string query = "";
                        try {
                            query = Encoding.UTF8.GetString(Convert.FromBase64String(parts[6]));
                        } catch {
                            Console.WriteLine("{\\"id\\":\\"" + EscapeJson(reqId) + "\\",\\"ok\\":false,\\"error\\":\\"bad_query\\"}");
                            Console.Out.Flush();
                            continue;
                        }
                        string winCls;
                        bool ok = ExecuteQueryWithFallback(replyHwnd, ref nextReplyId, query, offset, (uint)maxResults, sortType, out winCls);
                        if (!ok) {
                            Console.WriteLine("{\\"id\\":\\"" + EscapeJson(reqId) + "\\",\\"ok\\":false,\\"error\\":\\"ipc_failed\\"}");
                        } else {
                            Console.WriteLine(BuildResultJson(reqId, winCls));
                        }
                        Console.Out.Flush();
                        continue;
                    }
                }

                if (_serveEof && queue.IsEmpty) break;
                int idle = unchecked(Environment.TickCount - lastActivity);
                if (idle >= IDLE_EXIT_MS) break;
                uint waitMs = (uint)Math.Max(100, IDLE_EXIT_MS - idle);
                uint w = MsgWaitForMultipleObjectsEx(1, handles, waitMs, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
                if (w == WAIT_OBJECT_0 + 1) {
                    MSG m;
                    while (PeekMessage(out m, IntPtr.Zero, 0, 0, PM_REMOVE)) {
                        TranslateMessage(ref m);
                        DispatchMessage(ref m);
                    }
                } else if (w == WAIT_TIMEOUT && queue.IsEmpty) {
                    break;
                }
            }
        } finally {
            GC.KeepAlive(cmdEvent);
            GC.KeepAlive(proc);
            DestroyWindow(replyHwnd);
            UnregisterClass(clsName, hInst);
            cmdEvent.Dispose();
        }
        return 0;
    }

    public static int Main(string[] args) {
        Console.OutputEncoding = Encoding.UTF8;
        if (args.Length > 0 && args[0] == "--serve") {
            return RunServe();
        }

        IntPtr target;
        string winCls;
        if (!FindReadyEverything(out target, out winCls)) return 2;

        if (args.Length > 0 && args[0] == "--probe") {
            Console.Write("1");
            return 0;
        }

        string query = Environment.GetEnvironmentVariable("__MCP_EV_IPC_QUERY") ?? "";
        _fileType = (Environment.GetEnvironmentVariable("__MCP_EV_IPC_FILE_TYPE") ?? "file").Trim().ToLowerInvariant();
        if (_fileType != "dir" && _fileType != "any") _fileType = "file";
        int maxResults = 300;
        int.TryParse(Environment.GetEnvironmentVariable("__MCP_EV_IPC_MAX") ?? "300", out maxResults);
        if (maxResults < 1) maxResults = 1;
        if (maxResults > 5000) maxResults = 5000;
        uint offset = 0;
        uint.TryParse(Environment.GetEnvironmentVariable("__MCP_EV_IPC_OFFSET") ?? "0", out offset);
        uint sortType = 0;
        uint.TryParse(Environment.GetEnvironmentVariable("__MCP_EV_IPC_SORT") ?? "0", out sortType);

        IntPtr hInst = GetModuleHandle(null);
        string clsName = "LocalMcpIpc_" + Guid.NewGuid().ToString("N");
        WndProc proc = MyWndProc;
        var wc = new WNDCLASS { lpfnWndProc = proc, hInstance = hInst, lpszClassName = clsName };
        RegisterClass(ref wc);
        IntPtr replyHwnd = CreateWindowEx(0, clsName, "", 0, 0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, hInst, IntPtr.Zero);
        if (replyHwnd == IntPtr.Zero) {
            UnregisterClass(clsName, hInst);
            return 4;
        }
        ChangeWindowMessageFilterEx(replyHwnd, WM_COPYDATA, MSGFLT_ALLOW, IntPtr.Zero);

        uint nextReplyId = 1;
        bool ok;
        try {
            ok = ExecuteQueryWithFallback(replyHwnd, ref nextReplyId, query, offset, (uint)maxResults, sortType, out winCls);
        } finally {
            GC.KeepAlive(proc);
            DestroyWindow(replyHwnd);
            UnregisterClass(clsName, hInst);
        }
        if (!ok) return 6;
        Console.Write(BuildResultJson(null, winCls));
        return 0;
    }
}
`;

const HELPER_HASH = createHash("sha256").update(IPC_HELPER_CS).digest("hex").slice(0, 12);
const PROBE_CACHE_TTL_MS = 10_000;
const PROBE_FAIL_TTL_MS = 5_000;
const WORKER_REQ_TIMEOUT_MS = 3_500;
const MAX_WORKER_STDOUT_BUFFER = 16 * 1024 * 1024;

let cachedHelperExe = null;
let cachedProbe = { checkedAt: 0, available: false, window: "" };
let workerState = null;

function mapSortToIpcType(sortBy, sortOrder) {
  const desc = String(sortOrder || "asc").toLowerCase() === "desc";
  if (sortBy === "mtime") return desc ? 14 : 13;
  if (sortBy === "ctime") return desc ? 12 : 11;
  if (sortBy === "size") return desc ? 6 : 5;
  if (sortBy === "name") return desc ? 2 : 1;
  return 0;
}

function mapIpcSortTypeToField(sortType) {
  const t = Number(sortType);
  if (t === 13 || t === 14) return "mtime";
  if (t === 11 || t === 12) return "ctime";
  if (t === 5 || t === 6) return "size";
  if (t === 1 || t === 2) return "name";
  return null;
}

function isIpcDisabledByEnv() {
  if (process.platform !== "win32") return true;
  if (process.env.LOCAL_MCP_DISABLE_EVERYTHING_IPC === "1") return true;
  if (process.env.LOCAL_MCP_FORCE_IPC_SEARCH !== "1" && (process.env.NODE_TEST_CONTEXT || process.env.CI)) {
    return true;
  }
  return false;
}

function findCscExe() {
  const windir = process.env.SystemRoot || process.env.WINDIR || "C:\\Windows";
  const candidates = [
    path.join(windir, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
    path.join(windir, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
  ];
  return candidates.find((p) => existsSync(p)) || "";
}

export function pruneStaleEverythingIpcHelpers(rootDir, activeHash = HELPER_HASH) {
  if (!rootDir || !existsSync(rootDir)) return [];
  const removed = [];
  const keepExe = `everything-ipc-${activeHash}.exe`.toLowerCase();
  const keepCs = `everything-ipc-${activeHash}.cs`.toLowerCase();
  try {
    for (const name of readdirSync(rootDir)) {
      const lower = name.toLowerCase();
      if (!lower.startsWith("everything-ipc-")) continue;
      if (!lower.endsWith(".exe") && !lower.endsWith(".cs") && !lower.endsWith(".pdb")) continue;
      if (lower === keepExe || lower === keepCs) continue;
      const fullPath = path.join(rootDir, name);
      try {
        rmSync(fullPath, { force: true });
        removed.push(fullPath);
      } catch {}
    }
  } catch {}
  return removed;
}

export function ensureEverythingIpcHelper(baseDir = "") {
  if (process.platform !== "win32") return "";
  if (cachedHelperExe !== null && (cachedHelperExe === "" || existsSync(cachedHelperExe))) {
    return cachedHelperExe;
  }
  cachedHelperExe = null;

  const rootDir = baseDir || path.join(process.env.LOCALAPPDATA || os.tmpdir(), "local-mcp", "everything");
  const exePath = path.join(rootDir, `everything-ipc-${HELPER_HASH}.exe`);
  if (existsSync(exePath)) {
    pruneStaleEverythingIpcHelpers(rootDir);
    cachedHelperExe = exePath;
    return exePath;
  }

  const csc = findCscExe();
  if (!csc) {
    cachedHelperExe = "";
    return "";
  }

  try {
    mkdirSync(rootDir, { recursive: true });
    const csPath = path.join(rootDir, `everything-ipc-${HELPER_HASH}.cs`);
    if (!existsSync(csPath) || readFileSync(csPath, "utf8") !== IPC_HELPER_CS) {
      writeFileSync(csPath, IPC_HELPER_CS, "utf8");
    }
    execFileSync(csc, ["/nologo", "/optimize+", "/target:exe", `/out:${exePath}`, csPath], {
      timeout: 10000,
      windowsHide: true,
      stdio: "ignore",
    });
    pruneStaleEverythingIpcHelpers(rootDir);
    cachedHelperExe = existsSync(exePath) ? exePath : "";
  } catch {
    cachedHelperExe = "";
  }
  return cachedHelperExe;
}

function rejectAllPending(state, err) {
  for (const [, entry] of state.pending) {
    clearTimeout(entry.timer);
    entry.reject(err);
  }
  state.pending.clear();
}

export function closeEverythingIpcWorker() {
  const state = workerState;
  workerState = null;
  if (!state) return;
  rejectAllPending(state, new Error("everything-ipc worker closed"));
  try {
    if (state.child.stdin && !state.child.stdin.destroyed) {
      state.child.stdin.end("QUIT\n");
    }
  } catch {}
  try {
    state.child.kill();
  } catch {}
}

function ensureWorker(baseDir = "") {
  if (workerState && !workerState.closed && workerState.child && !workerState.child.killed) {
    return workerState;
  }
  const helper = ensureEverythingIpcHelper(baseDir);
  if (!helper) return null;

  let child;
  try {
    child = spawn(helper, ["--serve"], {
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
  } catch {
    return null;
  }

  const state = {
    child,
    helper,
    closed: false,
    stdoutBuf: "",
    nextId: 1,
    pending: new Map(),
    chain: Promise.resolve(),
  };

  const cleanup = (reason) => {
    if (state.closed) return;
    state.closed = true;
    if (workerState === state) workerState = null;
    rejectAllPending(state, reason instanceof Error ? reason : new Error(String(reason || "worker exited")));
  };

  child.on("error", cleanup);
  child.on("exit", () => cleanup(new Error("everything-ipc worker exited")));
  child.stdin.on("error", cleanup);
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    state.stdoutBuf += chunk;
    if (state.stdoutBuf.length > MAX_WORKER_STDOUT_BUFFER) {
      cleanup(new Error("everything-ipc stdout buffer exceeded"));
      try { child.kill(); } catch {}
      return;
    }
    let nlIdx;
    while ((nlIdx = state.stdoutBuf.indexOf("\n")) >= 0) {
      const line = state.stdoutBuf.slice(0, nlIdx).trim();
      state.stdoutBuf = state.stdoutBuf.slice(nlIdx + 1);
      if (!line) continue;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      const reqId = parsed && typeof parsed.id === "string" ? parsed.id : "";
      if (!reqId) continue;
      const entry = state.pending.get(reqId);
      if (!entry) continue;
      state.pending.delete(reqId);
      clearTimeout(entry.timer);
      if (state.pending.size === 0) state.child.stdout?.unref?.();
      entry.resolve(parsed);
    }
  });

  // Allow Node to exit cleanly even if the lazy worker is still alive
  child.unref?.();
  child.stdin.unref?.();
  child.stdout.unref?.();

  workerState = state;
  return state;
}

function sendWorkerCommand(lineBuilder, { baseDir = "", timeoutMs = WORKER_REQ_TIMEOUT_MS } = {}) {
  const state = ensureWorker(baseDir);
  if (!state) return Promise.resolve(null);

  const run = () => new Promise((resolve, reject) => {
    if (state.closed) {
      reject(new Error("worker closed"));
      return;
    }
    const reqId = String(state.nextId++);
    const line = lineBuilder(reqId);
    const timer = setTimeout(() => {
      state.pending.delete(reqId);
      if (state.pending.size === 0) state.child.stdout?.unref?.();
      reject(new Error("everything-ipc timeout"));
      closeEverythingIpcWorker();
    }, timeoutMs);
    state.pending.set(reqId, { resolve, reject, timer });
    state.child.stdout?.ref?.();
    try {
      state.child.stdin.write(`${line}\n`, "utf8");
    } catch (err) {
      state.pending.delete(reqId);
      if (state.pending.size === 0) state.child.stdout?.unref?.();
      clearTimeout(timer);
      reject(err);
      closeEverythingIpcWorker();
    }
  });

  const result = state.chain.then(run, run);
  state.chain = result.catch(() => {});
  return result.catch(() => null);
}

function normalizeIpcResponse(parsed, fileType = "file") {
  if (!parsed || !Array.isArray(parsed.paths)) return null;
  const protocol = Number(parsed.protocol) === 2 ? 2 : 1;
  const items = Array.isArray(parsed.items)
    ? parsed.items
        .filter((entry) => entry && typeof entry.path === "string" && entry.path.length > 0)
        .map((entry) => {
          const isDirectory = Boolean(entry.isDirectory);
          const rawSize = Number(entry.size);
          const size = isDirectory
            ? 0
            : (entry.size !== undefined && Number.isFinite(rawSize) && rawSize >= 0 ? Math.trunc(rawSize) : null);
          const rawMtime = Number(entry.mtimeMs);
          const mtimeMs = entry.mtimeMs !== undefined && Number.isFinite(rawMtime) && rawMtime >= 0 ? rawMtime : null;
          const rawBirth = Number(entry.birthtimeMs);
          const birthtimeMs = entry.birthtimeMs !== undefined && Number.isFinite(rawBirth) && rawBirth >= 0 ? rawBirth : null;
          return {
            fullPath: entry.path,
            isDirectory,
            mtimeMs,
            birthtimeMs,
            size,
          };
        })
    : parsed.paths.map((fullPath) => ({
        fullPath,
        isDirectory: fileType === "dir",
        mtimeMs: null,
        birthtimeMs: null,
        size: fileType === "dir" ? 0 : null,
      }));
  const parsedTotal = Number(parsed.total);
  return {
    engine: "everything",
    protocol,
    window: typeof parsed.window === "string" ? parsed.window : "",
    paths: parsed.paths,
    items,
    rawTotal: Number.isFinite(parsedTotal) && parsedTotal >= 0 ? parsedTotal : null,
    rawFetchedCount: Number.isFinite(Number(parsed.fetched)) ? Number(parsed.fetched) : items.length,
    authoritativeZero: true,
    engineSortedBy: protocol === 2 ? mapIpcSortTypeToField(parsed.sortType) : null,
  };
}

export async function probeSystemEverythingIpc(baseDir = "", { force = false } = {}) {
  if (isIpcDisabledByEnv()) return false;
  const now = Date.now();
  const ttl = cachedProbe.available ? PROBE_CACHE_TTL_MS : PROBE_FAIL_TTL_MS;
  if (!force && now - cachedProbe.checkedAt < ttl) return cachedProbe.available;

  const helper = ensureEverythingIpcHelper(baseDir);
  if (!helper) {
    cachedProbe = { checkedAt: now, available: false, window: "" };
    return false;
  }

  // Reuse the persistent worker only if it is already alive; avoid leaving a resident helper on machines without Everything.
  if (workerState && !workerState.closed && workerState.child && !workerState.child.killed) {
    const res = await sendWorkerCommand((id) => `PROBE\t${id}`, { baseDir, timeoutMs: 1800 });
    if (res && typeof res.ok === "boolean") {
      cachedProbe = { checkedAt: Date.now(), available: res.ok, window: String(res.window || "") };
      return res.ok;
    }
  }

  // Lightweight one-shot probe (exits immediately, 0 MB resident when Everything is absent/stopped)
  try {
    const { stdout } = await execFileAsync(helper, ["--probe"], {
      timeout: 1500,
      windowsHide: true,
    });
    const ok = String(stdout || "").trim() === "1";
    cachedProbe = { checkedAt: Date.now(), available: ok, window: ok ? "EVERYTHING_TASKBAR_NOTIFICATION" : "" };
    return ok;
  } catch {
    cachedProbe = { checkedAt: Date.now(), available: false, window: "" };
    return false;
  }
}

export async function querySystemEverythingIpc({
  query,
  maxResults = 300,
  offset = 0,
  fileType = "file",
  sortBy = "",
  sortOrder = "asc",
  baseDir = "",
} = {}) {
  if (isIpcDisabledByEnv()) return null;
  const helper = ensureEverythingIpcHelper(baseDir);
  if (!helper) return null;

  const safeOffset = Math.max(0, Math.trunc(Number(offset) || 0));
  const safeMax = Math.max(1, Math.min(5000, Math.trunc(Number(maxResults) || 300)));
  const safeFileType = fileType === "dir" || fileType === "any" ? fileType : "file";
  const sortType = mapSortToIpcType(sortBy, sortOrder);
  const queryB64 = Buffer.from(String(query || ""), "utf8").toString("base64");

  const res = await sendWorkerCommand(
    (id) => `Q\t${id}\t${safeFileType}\t${safeOffset}\t${safeMax}\t${sortType}\t${queryB64}`,
    { baseDir, timeoutMs: WORKER_REQ_TIMEOUT_MS }
  );
  if (res && res.ok === true) {
    const normalized = normalizeIpcResponse(res, safeFileType);
    if (normalized) {
      cachedProbe = { checkedAt: Date.now(), available: true, window: normalized.window };
      return normalized;
    }
  }
  if (res && res.ok === false) {
    cachedProbe = { checkedAt: Date.now(), available: false, window: "" };
    return null;
  }

  // One-shot fallback if persistent worker is unavailable
  try {
    const { stdout } = await execFileAsync(helper, [], {
      timeout: WORKER_REQ_TIMEOUT_MS,
      maxBuffer: MAX_WORKER_STDOUT_BUFFER,
      windowsHide: true,
      env: {
        ...process.env,
        __MCP_EV_IPC_QUERY: String(query || ""),
        __MCP_EV_IPC_MAX: String(safeMax),
        __MCP_EV_IPC_OFFSET: String(safeOffset),
        __MCP_EV_IPC_FILE_TYPE: safeFileType,
        __MCP_EV_IPC_SORT: String(sortType),
      },
    });
    const parsed = JSON.parse(String(stdout || "{}"));
    const normalized = normalizeIpcResponse(parsed, safeFileType);
    if (normalized) {
      cachedProbe = { checkedAt: Date.now(), available: true, window: normalized.window };
      return normalized;
    }
    return null;
  } catch {
    cachedProbe = { checkedAt: Date.now(), available: false, window: "" };
    return null;
  }
}
