using System;
using System.ComponentModel;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

// Waitless Douyin helper. A real WebView2 browser owned by the DSH window,
// with one native HUD strip above the unmodified Douyin page.
internal static class WaitlessDouyin
{
    const string HomeUrl = "https://www.douyin.com/";
    const int GWL_HWNDPARENT = -8;
    const int SW_SHOW = 5;
    const int SW_RESTORE = 9;
    const int SW_HIDE = 0;
    const uint SWP_NOZORDER = 0x0004;
    const uint SWP_NOACTIVATE = 0x0010;
    const uint SWP_SHOWWINDOW = 0x0040;
    const int HUD_HEIGHT = 50;

    const string PauseScript =
        "(function(){var n=0;var vs=document.querySelectorAll('video');var w=window.innerWidth||document.documentElement.clientWidth;" +
        "var h=window.innerHeight||document.documentElement.clientHeight;for(var i=0;i<vs.length;i++){var v=vs[i];var r=v.getBoundingClientRect();" +
        "var visible=r.width>0&&r.height>0&&r.bottom>0&&r.right>0&&r.top<h&&r.left<w;if(visible&&!v.paused&&!v.ended){try{v.pause();n++;}catch(e){}}}" +
        "return n;})()";

    static readonly Color HudBg = Color.FromArgb(14, 21, 38);
    static readonly Color WebBg = Color.FromArgb(5, 8, 15);
    static readonly Color IdleAccent = Color.FromArgb(100, 116, 139);
    static readonly Color IdleText = Color.FromArgb(226, 232, 240);
    static readonly Color IdleDetail = Color.FromArgb(148, 163, 184);
    static readonly Color WorkAccent = Color.FromArgb(96, 165, 250);
    static readonly Color WorkText = Color.FromArgb(219, 234, 254);
    static readonly Color WorkDetail = Color.FromArgb(147, 197, 253);
    static readonly Color WorkBg = Color.FromArgb(13, 25, 46);
    static readonly Color NeedAccent = Color.FromArgb(245, 158, 11);
    static readonly Color NeedText = Color.FromArgb(253, 230, 138);
    static readonly Color NeedDetail = Color.FromArgb(253, 224, 71);
    static readonly Color NeedBg = Color.FromArgb(43, 29, 11);
    static readonly Color DoneAccent = Color.FromArgb(52, 211, 153);
    static readonly Color DoneText = Color.FromArgb(167, 243, 208);
    static readonly Color DoneDetail = Color.FromArgb(134, 239, 172);
    static readonly Color DoneBg = Color.FromArgb(11, 36, 30);

    [StructLayout(LayoutKind.Sequential)]
    struct NativeRect { public int Left; public int Top; public int Right; public int Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    struct NativePoint { public int X; public int Y; }

    delegate bool EnumWindowsProc(IntPtr window, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr FindWindow(string className, string windowTitle);
    [DllImport("user32.dll")]
    static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
    [DllImport("user32.dll")]
    static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")]
    static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowText(IntPtr window, StringBuilder text, int maxCount);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetClassName(IntPtr window, StringBuilder name, int maxCount);
    [DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr window, out int processId);
    [DllImport("user32.dll")]
    static extern bool GetWindowRect(IntPtr window, out NativeRect rect);
    [DllImport("user32.dll")]
    static extern bool GetClientRect(IntPtr window, out NativeRect rect);
    [DllImport("user32.dll")]
    static extern bool ClientToScreen(IntPtr window, ref NativePoint point);
    [DllImport("user32.dll", SetLastError = true)]
    static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr SetWindowLongPtrW(IntPtr window, int index, IntPtr value);
    [DllImport("user32.dll")]
    static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")]
    static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")]
    static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("shcore.dll")]
    static extern int SetProcessDpiAwareness(int value);
    [DllImport("user32.dll")]
    static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")]
    static extern bool IsProcessDPIAware();
    [DllImport("user32.dll")]
    static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")]
    static extern bool IsIconic(IntPtr window);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr OpenProcess(uint access, bool inherit, int processId);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder name, ref int size);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    static Form surface;
    static Panel webPanel;
    static Panel hud;
    static TableLayoutPanel hudTable;
    static FlowLayoutPanel phaseFlow;
    static FlowLayoutPanel actionsFlow;
    static Label dotLabel;
    static Label phaseLabel;
    static Label detailLabel;
    static Label timeLabel;
    static PillButton returnButton;
    static PillButton reloadButton;
    static CoreWebView2Controller controller;
    static System.Windows.Forms.Timer uiTimer;
    static System.Windows.Forms.Timer positionTimer;
    static Rectangle requestedBounds = Rectangle.Empty;
    static Rectangle positionedBounds = Rectangle.Empty;
    static bool haveRequestedBounds;
    static bool shouldShow;
    static bool dpiAware;
    static float uiScale = 1F;
    static bool returnPending;
    static long restoreUntil;
    static long lastRestoreAttempt;

    static IntPtr parent = IntPtr.Zero;
    static string panelId = "";
    static string profileDirectory = "";
    static string logFile = "";
    static bool closing;
    static bool documentReady;
    static bool radarSeen;
    static volatile bool commandsReady;
    static bool localDone;
    static bool lastStale;
    static bool uiStarting = true;
    static int radarRunning;
    static int radarPending;
    static int radarUnread;
    static long radarStartedAt;
    static long radarUpdatedAt;
    static string focusState = "";
    static string focusTitle = "";
    static string focusDetail = "";
    static string loadError = "";
    static string currentPhase = "idle";

    static void SetupConsole()
    {
        try
        {
            StreamWriter stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
            stdout.AutoFlush = true;
            Console.SetOut(stdout);
            StreamReader stdin = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
            Console.SetIn(stdin);
            StreamWriter stderr = new StreamWriter(Console.OpenStandardError(), new UTF8Encoding(false));
            stderr.AutoFlush = true;
            Console.SetError(stderr);
        }
        catch (Exception)
        {
            // With no redirected handles the helper still runs; protocol lines are ASCII.
        }
    }

    static long NowMs()
    {
        return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
    }

    static string Sanitize(string value)
    {
        if (value == null) return "";
        return value.Replace('\r', ' ').Replace('\n', ' ').Trim();
    }

    static string ClipText(string value, int maxLength)
    {
        if (String.IsNullOrEmpty(value) || value.Length <= maxLength) return value ?? "";
        if (maxLength <= 1) return value.Substring(0, maxLength);
        return value.Substring(0, maxLength - 1) + "…";
    }

    static string DecodeRadar(string value)
    {
        try { return Uri.UnescapeDataString(value ?? ""); }
        catch (Exception) { return ""; }
    }

    static bool IsKnownFocusState(string value)
    {
        return value == "working" || value == "needs-you" || value == "done"
            || value == "failed" || value == "cancelled" || value == "idle";
    }

    static bool Site(string address)
    {
        Uri uri;
        return Uri.TryCreate(address, UriKind.Absolute, out uri)
            && uri.Scheme == Uri.UriSchemeHttps
            && (uri.IdnHost == "douyin.com" || uri.IdnHost.EndsWith(".douyin.com", StringComparison.OrdinalIgnoreCase));
    }

    static string ProcessImageName(int processId)
    {
        IntPtr process = OpenProcess(0x1000, false, processId);
        if (process == IntPtr.Zero) return "";
        try
        {
            int size = 32768;
            StringBuilder name = new StringBuilder(size);
            if (!QueryFullProcessImageName(process, 0, name, ref size)) return "";
            return Path.GetFileName(name.ToString());
        }
        finally
        {
            CloseHandle(process);
        }
    }

    static bool IsDshProcess(int processId)
    {
        // Development-only bypass for running the helper from a sandboxed test
        // shell that cannot inspect the DSH process. Normal launches never set it.
        if (Environment.GetEnvironmentVariable("DSH_WAITLESS_DEV_ANY_OWNER") == "1") return true;
        return String.Equals(ProcessImageName(processId), "DeepSeekRuntime.exe", StringComparison.OrdinalIgnoreCase);
    }

    static void Log(string message)
    {
        try
        {
            if (String.IsNullOrEmpty(logFile)) return;
            string directory = Path.GetDirectoryName(logFile);
            if (!String.IsNullOrEmpty(directory)) Directory.CreateDirectory(directory);
            FileInfo info = new FileInfo(logFile);
            if (info.Exists && info.Length > 512 * 1024)
            {
                string rotated = logFile + ".1";
                if (File.Exists(rotated)) File.Delete(rotated);
                File.Move(logFile, rotated);
            }
            string text = Sanitize(message);
            if (text.Length > 2000) text = text.Substring(0, 2000);
            File.AppendAllText(logFile, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff") + " " + text + "\r\n", new UTF8Encoding(false));
        }
        catch (Exception) { }
    }

    static string ReadWindowTitle(IntPtr window)
    {
        StringBuilder text = new StringBuilder(1024);
        GetWindowText(window, text, text.Capacity);
        return text.ToString();
    }

    static string ReadWindowClass(IntPtr window)
    {
        StringBuilder text = new StringBuilder(256);
        GetClassName(window, text, text.Capacity);
        return text.ToString();
    }

    static IntPtr FindOwnerWindow()
    {
        string wanted = "DSH Waitless " + panelId;
        IntPtr exact = FindWindow("Chrome_WidgetWin_1", wanted);
        if (exact != IntPtr.Zero)
        {
            int exactPid;
            GetWindowThreadProcessId(exact, out exactPid);
            Log("owner exact title pid=" + exactPid + " process=" + ProcessImageName(exactPid));
            return exact;
        }

        IntPtr prefix = IntPtr.Zero;
        IntPtr foregroundDsh = IntPtr.Zero;
        IntPtr largestDsh = IntPtr.Zero;
        int prefixPid = 0;
        int largestArea = 0;
        IntPtr foreground = GetForegroundWindow();

        EnumWindowsProc callback = delegate(IntPtr window, IntPtr state)
        {
            if (!IsWindowVisible(window)) return true;
            if (ReadWindowClass(window) != "Chrome_WidgetWin_1") return true;
            string title = ReadWindowTitle(window);
            int pid;
            GetWindowThreadProcessId(window, out pid);
            if (prefix == IntPtr.Zero && title.StartsWith(wanted, StringComparison.Ordinal))
            {
                prefix = window;
                prefixPid = pid;
                return true;
            }
            if (!IsDshProcess(pid)) return true;
            NativeRect rect;
            if (GetWindowRect(window, out rect))
            {
                int area = Math.Max(0, rect.Right - rect.Left) * Math.Max(0, rect.Bottom - rect.Top);
                if (area > largestArea)
                {
                    largestArea = area;
                    largestDsh = window;
                }
            }
            if (window == foreground) foregroundDsh = window;
            return true;
        };
        EnumWindows(callback, IntPtr.Zero);
        GC.KeepAlive(callback);

        if (prefix != IntPtr.Zero)
        {
            Log("owner title prefix pid=" + prefixPid + " process=" + ProcessImageName(prefixPid));
            return prefix;
        }
        if (foregroundDsh != IntPtr.Zero)
        {
            int pid;
            GetWindowThreadProcessId(foregroundDsh, out pid);
            Log("owner foreground DSH pid=" + pid);
            return foregroundDsh;
        }
        if (largestDsh != IntPtr.Zero)
        {
            int pid;
            GetWindowThreadProcessId(largestDsh, out pid);
            Log("owner largest DSH pid=" + pid);
            return largestDsh;
        }
        if (foreground != IntPtr.Zero && ReadWindowClass(foreground) == "Chrome_WidgetWin_1")
        {
            string foregroundTitle = ReadWindowTitle(foreground);
            if (foregroundTitle.StartsWith(wanted, StringComparison.Ordinal)
                || foregroundTitle.IndexOf("DeepSeekRuntime", StringComparison.OrdinalIgnoreCase) >= 0
                || foregroundTitle.IndexOf("DSH", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                int pid;
                GetWindowThreadProcessId(foreground, out pid);
                Log("owner foreground Chrome fallback pid=" + pid + " process=" + ProcessImageName(pid));
                return foreground;
            }
        }
        return IntPtr.Zero;
    }

    static PillButton MakeButton(string text, int width, bool primary)
    {
        PillButton button = new PillButton();
        button.Text = text;
        button.Width = width;
        button.Height = 28;
        button.Font = new Font("Microsoft YaHei UI", 9F, primary ? FontStyle.Bold : FontStyle.Regular);
        button.ForeColor = primary ? Color.White : Color.FromArgb(226, 232, 240);
        button.NormalBackColor = primary ? Color.FromArgb(37, 99, 235) : Color.FromArgb(30, 41, 59);
        button.HoverBackColor = primary ? Color.FromArgb(59, 130, 246) : Color.FromArgb(51, 65, 85);
        button.PressedBackColor = primary ? Color.FromArgb(29, 78, 216) : Color.FromArgb(15, 23, 42);
        button.DisabledBackColor = Color.FromArgb(30, 41, 59);
        button.DisabledForeColor = Color.FromArgb(100, 116, 139);
        button.BorderColor = primary ? Color.FromArgb(96, 165, 250) : Color.FromArgb(71, 85, 105);
        button.FocusColor = Color.FromArgb(191, 219, 254);
        button.Margin = new Padding(6, 11, 0, 0);
        button.TabStop = true;
        button.Cursor = Cursors.Hand;
        return button;
    }

    static void EnableDpiAwareness()
    {
        try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) { dpiAware = true; return; } } catch (Exception) { }
        try { if (SetProcessDpiAwareness(2) == 0) { dpiAware = true; return; } } catch (Exception) { }
        try { if (SetProcessDPIAware()) { dpiAware = true; return; } } catch (Exception) { }
        try { dpiAware = IsProcessDPIAware(); } catch (Exception) { dpiAware = false; }
        Log("dpi awareness unavailable; using scale 1.0");
    }

    static double OwnerDpiScale()
    {
        if (!dpiAware || parent == IntPtr.Zero) return 1.0;
        try
        {
            uint dpi = GetDpiForWindow(parent);
            return dpi > 0 ? dpi / 96.0 : 1.0;
        }
        catch (Exception) { return 1.0; }
    }

    static void ScaleHudForOwner()
    {
        if (!dpiAware || surface == null || surface.IsDisposed || parent == IntPtr.Zero) return;
        float target = (float)OwnerDpiScale();
        if (target <= 0.5F || Math.Abs(target - uiScale) < 0.02F) return;
        float ratio = target / uiScale;
        surface.Scale(new SizeF(ratio, ratio));
        uiScale = target;
        Log("hud scale=" + target.ToString("0.00", System.Globalization.CultureInfo.InvariantCulture));
    }

    static void BuildSurface()
    {
        surface = new Form();
        surface.Text = "等待舱 · 抖音";
        surface.FormBorderStyle = FormBorderStyle.None;
        surface.ShowInTaskbar = false;
        surface.MinimizeBox = false;
        surface.MaximizeBox = false;
        surface.StartPosition = FormStartPosition.Manual;
        surface.Location = new Point(-32000, -32000);
        surface.Size = new Size(1040, 820);
        surface.BackColor = WebBg;
        surface.AutoScaleMode = AutoScaleMode.None;
        surface.FormClosing += delegate(object sender, FormClosingEventArgs e) { closing = true; };
        surface.FormClosed += delegate(object sender, FormClosedEventArgs e) { closing = true; CloseController(); };
        surface.Shown += async delegate(object sender, EventArgs e)
        {
            commandsReady = true;
            await StartAsync();
        };

        TableLayoutPanel root = new TableLayoutPanel();
        root.Dock = DockStyle.Fill;
        root.ColumnCount = 1;
        root.RowCount = 2;
        root.Margin = new Padding(0);
        root.Padding = new Padding(0);
        root.BackColor = WebBg;
        root.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100F));
        root.RowStyles.Add(new RowStyle(SizeType.Absolute, HUD_HEIGHT));
        root.RowStyles.Add(new RowStyle(SizeType.Percent, 100F));

        hud = new Panel();
        hud.Dock = DockStyle.Fill;
        hud.BackColor = HudBg;
        hud.Margin = new Padding(0);
        hud.Padding = new Padding(0);

        hudTable = new TableLayoutPanel();
        hudTable.Dock = DockStyle.Fill;
        hudTable.ColumnCount = 4;
        hudTable.RowCount = 1;
        hudTable.BackColor = HudBg;
        hudTable.Margin = new Padding(0);
        hudTable.Padding = new Padding(0);
        hudTable.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 184F));
        hudTable.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100F));
        hudTable.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 88F));
        hudTable.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 196F));
        hudTable.RowStyles.Add(new RowStyle(SizeType.Percent, 100F));

        phaseFlow = new FlowLayoutPanel();
        phaseFlow.Dock = DockStyle.Fill;
        phaseFlow.FlowDirection = FlowDirection.LeftToRight;
        phaseFlow.WrapContents = false;
        phaseFlow.BackColor = HudBg;
        phaseFlow.Margin = new Padding(0);
        phaseFlow.Padding = new Padding(0);

        dotLabel = new Label();
        dotLabel.AutoSize = true;
        dotLabel.Text = "●";
        dotLabel.ForeColor = IdleAccent;
        dotLabel.BackColor = HudBg;
        dotLabel.Font = new Font("Microsoft YaHei UI", 12F, FontStyle.Bold);
        dotLabel.Margin = new Padding(0, 10, 6, 0);
        dotLabel.UseMnemonic = false;

        phaseLabel = new Label();
        phaseLabel.AutoSize = true;
        phaseLabel.Text = "空闲";
        phaseLabel.ForeColor = IdleText;
        phaseLabel.BackColor = HudBg;
        phaseLabel.Font = new Font("Microsoft YaHei UI", 10F, FontStyle.Bold);
        phaseLabel.Margin = new Padding(0, 12, 0, 0);
        phaseLabel.UseMnemonic = false;

        phaseFlow.Controls.Add(dotLabel);
        phaseFlow.Controls.Add(phaseLabel);

        detailLabel = new Label();
        detailLabel.Dock = DockStyle.Fill;
        detailLabel.Text = "可以继续看，需要你时这里会提醒";
        detailLabel.ForeColor = IdleDetail;
        detailLabel.BackColor = HudBg;
        detailLabel.Font = new Font("Microsoft YaHei UI", 9F, FontStyle.Regular);
        detailLabel.AutoEllipsis = true;
        detailLabel.TextAlign = ContentAlignment.MiddleLeft;
        detailLabel.Margin = new Padding(0, 0, 8, 0);
        detailLabel.UseMnemonic = false;

        timeLabel = new Label();
        timeLabel.Dock = DockStyle.Fill;
        timeLabel.Text = "";
        timeLabel.ForeColor = IdleDetail;
        timeLabel.BackColor = HudBg;
        timeLabel.Font = new Font("Consolas", 10F, FontStyle.Bold);
        timeLabel.TextAlign = ContentAlignment.MiddleRight;
        timeLabel.Margin = new Padding(0, 0, 6, 0);
        timeLabel.UseMnemonic = false;

        actionsFlow = new FlowLayoutPanel();
        actionsFlow.Dock = DockStyle.Fill;
        actionsFlow.FlowDirection = FlowDirection.RightToLeft;
        actionsFlow.WrapContents = false;
        actionsFlow.BackColor = HudBg;
        actionsFlow.Margin = new Padding(0);
        actionsFlow.Padding = new Padding(0);

        returnButton = MakeButton("回 DSH", 80, true);
        returnButton.Click += delegate(object sender, EventArgs e) { RequestReturn(); };
        actionsFlow.Controls.Add(returnButton);

        reloadButton = MakeButton("刷新", 56, false);
        reloadButton.Click += delegate(object sender, EventArgs e) { ReloadPage(); };
        actionsFlow.Controls.Add(reloadButton);

        hudTable.Controls.Add(phaseFlow, 0, 0);
        hudTable.Controls.Add(detailLabel, 1, 0);
        hudTable.Controls.Add(timeLabel, 2, 0);
        hudTable.Controls.Add(actionsFlow, 3, 0);
        hud.Controls.Add(hudTable);

        webPanel = new Panel();
        webPanel.Dock = DockStyle.Fill;
        webPanel.BackColor = WebBg;
        webPanel.Margin = new Padding(0);
        webPanel.Resize += delegate(object sender, EventArgs e) { LayoutWebView(); };

        root.Controls.Add(hud, 0, 0);
        root.Controls.Add(webPanel, 0, 1);
        surface.Controls.Add(root);

        uiTimer = new System.Windows.Forms.Timer();
        uiTimer.Interval = 500;
        uiTimer.Tick += OnUiTick;
        uiTimer.Start();

        positionTimer = new System.Windows.Forms.Timer();
        positionTimer.Interval = 50;
        positionTimer.Tick += delegate(object sender, EventArgs e)
        {
            if (shouldShow) ApplyEmbeddedBounds();
        };
        positionTimer.Start();
    }

    static void ApplyEmbeddedBounds()
    {
        if (closing || surface == null || surface.IsDisposed || !haveRequestedBounds || !shouldShow || parent == IntPtr.Zero) return;
        bool devNoWebView = Environment.GetEnvironmentVariable("DSH_WAITLESS_DEV_NO_WEBVIEW") == "1";
        if (controller == null && !devNoWebView) return;
        if (IsIconic(parent) || !IsWindowVisible(parent))
        {
            ShowWindow(surface.Handle, SW_HIDE);
            return;
        }
        ScaleHudForOwner();
        NativeRect client;
        if (!GetClientRect(parent, out client)) return;
        double dpiScale = OwnerDpiScale();
        int reqLeft = (int)Math.Round(requestedBounds.Left * dpiScale);
        int reqTop = (int)Math.Round(requestedBounds.Top * dpiScale);
        int reqWidth = (int)Math.Round(requestedBounds.Width * dpiScale);
        int reqHeight = (int)Math.Round(requestedBounds.Height * dpiScale);
        int left = Math.Max(0, reqLeft);
        int top = Math.Max(0, reqTop);
        int right = Math.Min(client.Right, reqLeft + reqWidth);
        int bottom = Math.Min(client.Bottom, reqTop + reqHeight);
        int width = right - left;
        int height = bottom - top;
        if (width < 2 || height < 2)
        {
            ShowWindow(surface.Handle, SW_HIDE);
            return;
        }
        NativePoint origin = new NativePoint();
        origin.X = 0;
        origin.Y = 0;
        if (!ClientToScreen(parent, ref origin)) return;
        Rectangle target = new Rectangle(origin.X + left, origin.Y + top, width, height);
        if (IsWindowVisible(surface.Handle) && positionedBounds == target) return;
        if (!SetWindowPos(surface.Handle, IntPtr.Zero, target.X, target.Y, target.Width, target.Height,
            SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW)) return;
        positionedBounds = target;
        if (controller != null)
        {
            controller.NotifyParentWindowPositionChanged();
            LayoutWebView();
        }
    }

    static void ShowSurface(bool focus, bool foreground)
    {
        if (closing || surface == null || surface.IsDisposed) return;
        returnPending = false;
        restoreUntil = 0;
        if (localDone && radarRunning == 0 && radarPending == 0)
        {
            localDone = false;
            UpdateHud();
        }
        shouldShow = true;
        ApplyEmbeddedBounds();
    }

    static void CloseController()
    {
        if (controller != null)
        {
            try { controller.Close(); } catch (Exception) { }
            controller = null;
        }
    }

    static void Finish(string error)
    {
        if (closing) return;
        closing = true;
        if (!String.IsNullOrEmpty(error))
        {
            Console.WriteLine("error " + Sanitize(error));
            Environment.ExitCode = 1;
        }
        CloseController();
        try { if (surface != null && !surface.IsDisposed) surface.Close(); } catch (Exception) { }
        Application.ExitThread();
    }

    static async Task StartAsync()
    {
        string step = "窗口握手";
        try
        {
            bool found = false;
            string devOwner = Environment.GetEnvironmentVariable("DSH_WAITLESS_DEV_OWNER");
            if (!String.IsNullOrEmpty(devOwner))
            {
                long rawOwner;
                if (Int64.TryParse(devOwner, out rawOwner) && rawOwner != 0)
                {
                    parent = new IntPtr(rawOwner);
                    found = true;
                }
            }
            for (int i = 0; i < 60 && !found && !closing; i++)
            {
                IntPtr candidate = FindOwnerWindow();
                if (candidate != IntPtr.Zero)
                {
                    parent = candidate;
                    found = true;
                    Log("owner attached hwnd=" + candidate.ToInt64());
                    break;
                }
                await Task.Delay(100);
            }
            if (closing) return;
            if (!found)
            {
                Log("owner search failed after 60 attempts");
                throw new InvalidOperationException("找不到发起请求的 DSH 窗口（窗口扫描未命中，详见 helper.log）。");
            }

            step = "窗口位置";
            Log("step window position");
            ScaleHudForOwner();
            Log("dpi aware=" + dpiAware + " ownerScale=" + OwnerDpiScale().ToString("0.00", System.Globalization.CultureInfo.InvariantCulture));
            SetWindowLongPtrW(surface.Handle, GWL_HWNDPARENT, parent);
            UpdateHud();

            if (Environment.GetEnvironmentVariable("DSH_WAITLESS_DEV_NO_WEBVIEW") == "1")
            {
                uiStarting = false;
                UpdateHud();
                Console.WriteLine("attached");
                Console.WriteLine("ready");
                return;
            }

            step = "WebView2 profile";
            Log("step webview2 profile " + profileDirectory);
            Directory.CreateDirectory(profileDirectory);
            CoreWebView2Environment environment = await CoreWebView2Environment.CreateAsync(
                null,
                profileDirectory,
                new CoreWebView2EnvironmentOptions("--no-sandbox"));
            Log("webview2 environment ready");
            if (closing) return;

            step = "WebView2 controller";
            CoreWebView2Controller created = null;
            for (int attempt = 0; created == null && !closing; attempt++)
            {
                try
                {
                    created = await environment.CreateCoreWebView2ControllerAsync(webPanel.Handle);
                }
                catch (Exception ex)
                {
                    if (attempt >= 4 || (uint)ex.HResult != 0x800700AA) throw;
                }
                if (created == null) await Task.Delay(400);
            }
            if (closing)
            {
                if (created != null) created.Close();
                return;
            }
            if (created == null) throw new InvalidOperationException("创建 WebView2 控制器超时。");
            controller = created;
            LayoutWebView();
            controller.IsVisible = true;
            try
            {
                System.Reflection.PropertyInfo raster = controller.GetType().GetProperty("RasterizationScale");
                if (raster != null)
                {
                    object rasterValue = raster.GetValue(controller, null);
                    Log("webview2 rasterizationScale=" + Convert.ToString(rasterValue, System.Globalization.CultureInfo.InvariantCulture));
                }
            }
            catch (Exception) { }
            Log("webview2 controller ready");

            step = "WebView2 settings";
            CoreWebView2 view = controller.CoreWebView2;
            view.Settings.AreHostObjectsAllowed = false;
            view.Settings.IsWebMessageEnabled = false;
            view.Settings.AreDevToolsEnabled = false;
            view.Settings.AreDefaultContextMenusEnabled = false;
            view.PermissionRequested += delegate(object sender, CoreWebView2PermissionRequestedEventArgs e)
            {
                e.State = CoreWebView2PermissionState.Deny;
            };
            view.DownloadStarting += delegate(object sender, CoreWebView2DownloadStartingEventArgs e)
            {
                e.Cancel = true;
            };
            view.LaunchingExternalUriScheme += delegate(object sender, CoreWebView2LaunchingExternalUriSchemeEventArgs e)
            {
                e.Cancel = true;
            };
            view.NavigationStarting += delegate(object sender, CoreWebView2NavigationStartingEventArgs e)
            {
                if (!Site(e.Uri)) e.Cancel = true;
            };
            view.NewWindowRequested += delegate(object sender, CoreWebView2NewWindowRequestedEventArgs e)
            {
                e.Handled = true;
                if (Site(e.Uri))
                {
                    try { view.Navigate(e.Uri); } catch (Exception) { }
                }
            };
            view.NavigationCompleted += delegate(object sender, CoreWebView2NavigationCompletedEventArgs e)
            {
                if (closing) return;
                if (e.IsSuccess)
                {
                    documentReady = true;
                    loadError = "";
                    uiStarting = false;
                    Log("navigation ready");
                    Console.WriteLine("ready");
                    UpdateHud();
                }
                else if (e.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled
                    && e.WebErrorStatus != CoreWebView2WebErrorStatus.ConnectionAborted)
                {
                    loadError = e.WebErrorStatus.ToString();
                    Log("navigation failed: " + loadError);
                    uiStarting = false;
                    UpdateHud();
                }
            };
            view.ProcessFailed += delegate(object sender, CoreWebView2ProcessFailedEventArgs e)
            {
                if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited
                    || e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited)
                {
                    try
                    {
                        surface.BeginInvoke(new Action(delegate
                        {
                            Finish("WebView2 进程异常：" + e.ProcessFailedKind);
                        }));
                    }
                    catch (Exception) { }
                }
            };

            Log("attached; navigate");
            Console.WriteLine("attached");
            step = "打开抖音";
            view.Navigate(HomeUrl);
        }
        catch (Exception ex)
        {
            if (closing) return;
            string message = Sanitize(step + "：" + ex.Message);
            Log("start failed at " + step + ": " + ex);
            Console.WriteLine("error " + message);
            Environment.ExitCode = 1;
            if (surface != null && !surface.IsDisposed)
            {
                ShowFatal(message);
                System.Windows.Forms.Timer exitTimer = new System.Windows.Forms.Timer();
                exitTimer.Interval = 1800;
                exitTimer.Tick += delegate(object sender, EventArgs args)
                {
                    exitTimer.Stop();
                    exitTimer.Dispose();
                    Finish(null);
                };
                exitTimer.Start();
            }
            else
            {
                Finish(null);
            }
        }
    }

    static void LayoutWebView()
    {
        if (closing || controller == null || webPanel == null || webPanel.IsDisposed) return;
        Rectangle bounds = webPanel.ClientRectangle;
        if (bounds.Width < 1 || bounds.Height < 1) return;
        controller.Bounds = new Rectangle(0, 0, bounds.Width, bounds.Height);
    }

    static void ShowFatal(string message)
    {
        hud.BackColor = Color.FromArgb(59, 18, 23);
        hudTable.BackColor = hud.BackColor;
        phaseFlow.BackColor = hud.BackColor;
        detailLabel.BackColor = hud.BackColor;
        timeLabel.BackColor = hud.BackColor;
        actionsFlow.BackColor = hud.BackColor;
        dotLabel.BackColor = hud.BackColor;
        phaseLabel.BackColor = hud.BackColor;
        dotLabel.ForeColor = Color.FromArgb(248, 113, 113);
        phaseLabel.ForeColor = Color.FromArgb(254, 202, 202);
        phaseLabel.Text = "启动失败";
        detailLabel.ForeColor = Color.FromArgb(254, 202, 202);
        detailLabel.Text = message;
        timeLabel.Text = "";
    }

    static async void PauseVideoOnce()
    {
        if (closing || controller == null) return;
        try
        {
            await controller.CoreWebView2.ExecuteScriptAsync(PauseScript);
        }
        catch (Exception) { }
    }

    static void RequestReturn()
    {
        if (closing || surface == null) return;
        if (returnPending) return;
        returnPending = true;
        shouldShow = false;
        localDone = false;
        UpdateHud();
        PauseVideoOnce();
        // Keep the helper on top until the Client switches the DSH main panel
        // and sends "hide". Hiding here exposes the DSH titlebar close button
        // under the pointer, so a quick second click closes DSH to the tray.
        restoreUntil = NowMs() + 2500;
        Console.WriteLine("return");
    }

    static void HideCabin()
    {
        if (closing || surface == null) return;
        returnPending = false;
        shouldShow = false;
        haveRequestedBounds = false;
        positionedBounds = Rectangle.Empty;
        localDone = false;
        UpdateHud();
        PauseVideoOnce();
        ShowWindow(surface.Handle, SW_HIDE);
        Console.WriteLine("visibility hidden");
    }

    static void ReloadPage()
    {
        if (closing || controller == null) return;
        try
        {
            loadError = "";
            if (documentReady) controller.CoreWebView2.Reload();
            else controller.CoreWebView2.Navigate(HomeUrl);
            UpdateHud();
        }
        catch (Exception) { }
    }

    static bool TryApplyBounds(string line)
    {
        string[] parts = line.Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length != 4) return false;
        int x, y, width, height;
        if (!Int32.TryParse(parts[0], out x) || !Int32.TryParse(parts[1], out y)
            || !Int32.TryParse(parts[2], out width) || !Int32.TryParse(parts[3], out height)) return false;
        x = Math.Max(0, Math.Min(16000, x));
        y = Math.Max(0, Math.Min(16000, y));
        width = Math.Max(0, Math.Min(16000, width));
        height = Math.Max(0, Math.Min(16000, height));
        requestedBounds = new Rectangle(x, y, width, height);
        haveRequestedBounds = true;
        shouldShow = width > 0 && height > 0;
        if (shouldShow) ApplyEmbeddedBounds();
        else if (surface != null) ShowWindow(surface.Handle, SW_HIDE);
        return true;
    }

    static void Command(string raw)
    {
        if (closing) return;
        string line = raw == null ? "" : raw.Trim();
        if (line.Length == 0) return;
        if (TryApplyBounds(line)) return;
        if (line == "close") { Finish(null); return; }
        if (line == "show") { ShowSurface(true, true); return; }
        if (line == "hide") { HideCabin(); return; }
        if (line == "dev-return" && Environment.GetEnvironmentVariable("DSH_WAITLESS_DEV_NO_WEBVIEW") == "1") { RequestReturn(); return; }
        if (line == "reload") { ReloadPage(); return; }
        if (line.StartsWith("radar ", StringComparison.Ordinal)) { ApplyRadar(line); return; }
    }

    static void StartReader()
    {
        Thread reader = new Thread(delegate()
        {
            try
            {
                while (!commandsReady && !closing) Thread.Sleep(20);
                if (closing) return;
                while (true)
                {
                    string line = Console.ReadLine();
                    if (line == null)
                    {
                        PostFinish();
                        break;
                    }
                    if (closing) break;
                    if (line.Trim() == "close")
                    {
                        PostFinish();
                        break;
                    }
                    try
                    {
                        surface.BeginInvoke(new Action(delegate { Command(line); }));
                    }
                    catch (InvalidOperationException) { break; }
                }
            }
            catch (Exception) { }
        });
        reader.IsBackground = true;
        reader.Start();
    }

    static void PostFinish()
    {
        try
        {
            if (surface != null && !surface.IsDisposed)
                surface.BeginInvoke(new Action(delegate { Finish(null); }));
        }
        catch (Exception) { }
    }

    static void ApplyRadar(string line)
    {
        int running = 0;
        int pending = 0;
        int unread = 0;
        long started = 0;
        long at = 0;
        string nextFocusState = "";
        string nextFocusTitle = "";
        string nextFocusDetail = "";
        string[] parts = line.Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
        for (int i = 0; i < parts.Length; i++)
        {
            string token = parts[i];
            int equals = token.IndexOf('=');
            if (equals <= 0) continue;
            string key = token.Substring(0, equals);
            string value = token.Substring(equals + 1);
            int number;
            long longNumber;
            if (key == "running" && Int32.TryParse(value, out number)) running = Math.Max(0, Math.Min(999, number));
            else if (key == "pending" && Int32.TryParse(value, out number)) pending = Math.Max(0, Math.Min(999, number));
            else if (key == "unread" && Int32.TryParse(value, out number)) unread = Math.Max(0, Math.Min(999, number));
            else if (key == "started" && Int64.TryParse(value, out longNumber)) started = Math.Max(0, longNumber);
            else if (key == "at" && Int64.TryParse(value, out longNumber)) at = longNumber;
            else if (key == "focus_state") nextFocusState = DecodeRadar(value);
            else if (key == "focus_title") nextFocusTitle = ClipText(Sanitize(DecodeRadar(value)), 80);
            else if (key == "focus_detail") nextFocusDetail = ClipText(Sanitize(DecodeRadar(value)), 180);
        }

        focusState = IsKnownFocusState(nextFocusState) ? nextFocusState : "";
        focusTitle = nextFocusTitle;
        focusDetail = nextFocusDetail;
        bool first = !radarSeen;
        int previousRunning = radarRunning;
        int previousPending = radarPending;
        radarRunning = running;
        radarPending = pending;
        radarUnread = unread;
        radarStartedAt = started;
        radarUpdatedAt = at > 0 ? at : NowMs();
        radarSeen = true;

        if (running > 0 || pending > 0) localDone = false;
        else if (!first && previousRunning > 0 && pending == 0) localDone = true;

        bool enteredPending = !first && pending > 0 && previousPending == 0;
        bool enteredDone = !first && previousRunning > 0 && running == 0 && pending == 0;
        if (enteredPending || enteredDone) PauseVideoOnce();
        UpdateHud();
    }

    static string FormatElapsed(long milliseconds)
    {
        if (milliseconds < 0) milliseconds = 0;
        long seconds = milliseconds / 1000;
        long hours = seconds / 3600;
        long minutes = (seconds % 3600) / 60;
        long rest = seconds % 60;
        if (hours > 0) return hours.ToString() + ":" + minutes.ToString("00") + ":" + rest.ToString("00");
        return minutes.ToString("00") + ":" + rest.ToString("00");
    }

    static void UpdateTimeLabel()
    {
        if (timeLabel == null) return;
        if (radarStartedAt > 0 && (radarRunning > 0 || radarPending > 0))
            timeLabel.Text = FormatElapsed(NowMs() - radarStartedAt);
        else
            timeLabel.Text = "";
    }

    static void UpdateHud()
    {
        if (closing || surface == null || surface.IsDisposed || phaseLabel == null) return;
        Color accent = IdleAccent;
        Color text = IdleText;
        Color detailColor = IdleDetail;
        Color background = HudBg;
        string label = "空闲";
        string detail = "可以继续看，需要你时这里会提醒";

        string state = focusState;
        if (state.Length == 0)
        {
            if (radarPending > 0) state = "needs-you";
            else if (radarRunning > 0) state = "working";
            else if (radarUnread > 0 || localDone) state = "done";
            else state = "idle";
        }
        if (state == "idle" && localDone) state = "done";

        if (uiStarting && !radarSeen)
        {
            accent = WorkAccent;
            text = WorkText;
            detailColor = WorkDetail;
            background = WorkBg;
            label = "启动中";
            detail = "正在打开抖音…";
            state = "working";
        }
        else if (state == "needs-you")
        {
            accent = NeedAccent;
            text = NeedText;
            detailColor = NeedDetail;
            background = NeedBg;
            label = "等你处理";
            detail = radarPending == 1 ? "有 1 项请求等你处理" : "有 " + radarPending + " 项请求等你处理";
        }
        else if (state == "working")
        {
            accent = WorkAccent;
            text = WorkText;
            detailColor = WorkDetail;
            background = WorkBg;
            label = "AI 工作中";
            detail = radarRunning <= 1 ? "正在处理当前任务" : "有 " + radarRunning + " 个任务进行中";
        }
        else if (state == "failed")
        {
            accent = Color.FromArgb(248, 113, 113);
            text = Color.FromArgb(254, 202, 202);
            detailColor = Color.FromArgb(252, 165, 165);
            background = Color.FromArgb(59, 18, 23);
            label = "执行失败";
            detail = "回到 DSH 查看错误";
        }
        else if (state == "cancelled")
        {
            accent = IdleAccent;
            text = IdleText;
            detailColor = IdleDetail;
            background = HudBg;
            label = "已取消";
            detail = "回到 DSH 查看会话";
        }
        else if (state == "done")
        {
            accent = DoneAccent;
            text = DoneText;
            detailColor = DoneDetail;
            background = DoneBg;
            label = "已完成";
            detail = "回到 DSH 查看结果";
        }

        if ((!uiStarting || radarSeen) && focusState.Length > 0 && state != "idle")
        {
            if (!String.IsNullOrEmpty(focusDetail)) detail = focusDetail;
            if (!String.IsNullOrEmpty(focusTitle))
                detail = "「" + focusTitle + "」 " + detail;
        }

        if (state != "needs-you" && loadError.Length > 0)
        {
            detail = "页面加载失败：" + loadError + "（点刷新重试）";
            detailColor = Color.FromArgb(252, 165, 165);
            accent = Color.FromArgb(248, 113, 113);
        }
        bool stale = radarSeen && NowMs() - radarUpdatedAt > 12000;
        lastStale = stale;
        if (stale && state != "needs-you" && loadError.Length == 0)
            detail = detail + " · 状态同步中断";

        currentPhase = state;
        hud.BackColor = background;
        hudTable.BackColor = background;
        phaseFlow.BackColor = background;
        actionsFlow.BackColor = background;
        dotLabel.BackColor = background;
        phaseLabel.BackColor = background;
        detailLabel.BackColor = background;
        timeLabel.BackColor = background;
        dotLabel.ForeColor = accent;
        phaseLabel.ForeColor = text;
        phaseLabel.Text = label;
        detailLabel.ForeColor = detailColor;
        detailLabel.Text = detail;
        timeLabel.ForeColor = detailColor;
        returnButton.Text = (state == "needs-you" || state == "failed") ? "去处理" : "回 DSH";
        UpdateTimeLabel();
    }

    static void OnUiTick(object sender, EventArgs e)
    {
        if (closing || surface == null || surface.IsDisposed) return;
        if (restoreUntil > 0)
        {
            long now = NowMs();
            if (now > restoreUntil)
            {
                restoreUntil = 0;
            }
            else if (!returnPending && parent != IntPtr.Zero && IsWindow(parent)
                && (!IsWindowVisible(parent) || IsIconic(parent)) && now - lastRestoreAttempt > 400)
            {
                lastRestoreAttempt = now;
                Log("owner hidden after HUD return; restoring parent window");
                if (IsIconic(parent)) ShowWindow(parent, SW_RESTORE);
                else ShowWindow(parent, SW_SHOW);
                SetForegroundWindow(parent);
            }
        }
        UpdateTimeLabel();
        bool stale = radarSeen && NowMs() - radarUpdatedAt > 12000;
        if (stale != lastStale)
        {
            lastStale = stale;
            UpdateHud();
        }
    }

    [STAThread]
    static int Main(string[] args)
    {
        if (args.Length < 1) return 2;
        Guid parsed;
        if (!Guid.TryParseExact(args[0], "D", out parsed)) return 2;
        panelId = args[0];
        profileDirectory = args.Length > 1 && args[1].Length > 0
            ? args[1]
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "DeepSeekHarness", "waitless", "douyin-profile");
        string profileParent = Path.GetDirectoryName(profileDirectory.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar));
        if (!String.IsNullOrEmpty(profileParent)) logFile = Path.Combine(profileParent, "logs", "helper.log");
        EnableDpiAwareness();
        SetupConsole();
        Log("helper start id=" + panelId + " profile=" + profileDirectory);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        BuildSurface();
        StartReader();
        Application.Run(surface);
        CloseController();
        return Environment.ExitCode;
    }
}

internal sealed class PillButton : Button
{
    public Color NormalBackColor { get; set; }
    public Color HoverBackColor { get; set; }
    public Color PressedBackColor { get; set; }
    public Color DisabledBackColor { get; set; }
    public Color DisabledForeColor { get; set; }
    public Color BorderColor { get; set; }
    public Color FocusColor { get; set; }

    bool hovered;
    bool pressed;

    public PillButton()
    {
        SetStyle(ControlStyles.UserPaint
            | ControlStyles.AllPaintingInWmPaint
            | ControlStyles.OptimizedDoubleBuffer
            | ControlStyles.ResizeRedraw
            | ControlStyles.SupportsTransparentBackColor, true);
        FlatStyle = FlatStyle.Flat;
        FlatAppearance.BorderSize = 0;
        UseVisualStyleBackColor = false;
        BackColor = Color.Transparent;
        NormalBackColor = Color.FromArgb(30, 41, 59);
        HoverBackColor = Color.FromArgb(51, 65, 85);
        PressedBackColor = Color.FromArgb(15, 23, 42);
        DisabledBackColor = Color.FromArgb(30, 41, 59);
        DisabledForeColor = Color.FromArgb(100, 116, 139);
        BorderColor = Color.FromArgb(71, 85, 105);
        FocusColor = Color.FromArgb(191, 219, 254);
    }

    static GraphicsPath RoundedPath(Rectangle bounds, int radius)
    {
        GraphicsPath path = new GraphicsPath();
        int diameter = Math.Min(Math.Max(1, radius * 2), Math.Min(bounds.Width, bounds.Height));
        if (diameter <= 1)
        {
            path.AddRectangle(bounds);
            return path;
        }
        Rectangle arc = new Rectangle(bounds.Location, new Size(diameter, diameter));
        path.AddArc(arc, 180, 90);
        arc.X = bounds.Right - diameter;
        path.AddArc(arc, 270, 90);
        arc.Y = bounds.Bottom - diameter;
        path.AddArc(arc, 0, 90);
        arc.X = bounds.Left;
        path.AddArc(arc, 90, 90);
        path.CloseFigure();
        return path;
    }

    void UpdateRegion()
    {
        if (Width <= 0 || Height <= 0) return;
        using (GraphicsPath path = RoundedPath(new Rectangle(0, 0, Width, Height), Height / 2))
        {
            Region previous = Region;
            Region = new Region(path);
            if (previous != null) previous.Dispose();
        }
    }

    protected override void OnResize(EventArgs e)
    {
        base.OnResize(e);
        UpdateRegion();
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        if (Width <= 0 || Height <= 0) return;
        Graphics g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
        Color background = !Enabled
            ? DisabledBackColor
            : pressed ? PressedBackColor : hovered ? HoverBackColor : NormalBackColor;
        Color foreground = !Enabled ? DisabledForeColor : ForeColor;
        Rectangle bounds = new Rectangle(0, 0, Width - 1, Height - 1);
        using (GraphicsPath path = RoundedPath(bounds, Math.Max(1, (Height - 1) / 2)))
        {
            using (SolidBrush brush = new SolidBrush(background))
                g.FillPath(brush, path);
            Color border = Focused && ShowFocusCues ? FocusColor : BorderColor;
            if (border.A > 0)
            {
                using (Pen pen = new Pen(border, 1F))
                    g.DrawPath(pen, path);
            }
        }
        TextRenderer.DrawText(
            g,
            Text,
            Font,
            new Rectangle(0, 0, Width, Height),
            foreground,
            TextFormatFlags.HorizontalCenter
                | TextFormatFlags.VerticalCenter
                | TextFormatFlags.SingleLine
                | TextFormatFlags.NoPadding
                | TextFormatFlags.NoPrefix);
    }

    protected override void OnMouseEnter(EventArgs e)
    {
        hovered = true;
        Invalidate();
        base.OnMouseEnter(e);
    }

    protected override void OnMouseLeave(EventArgs e)
    {
        hovered = false;
        pressed = false;
        Invalidate();
        base.OnMouseLeave(e);
    }

    protected override void OnMouseDown(MouseEventArgs mevent)
    {
        if (mevent.Button == MouseButtons.Left)
        {
            pressed = true;
            Invalidate();
        }
        base.OnMouseDown(mevent);
    }

    protected override void OnMouseUp(MouseEventArgs mevent)
    {
        pressed = false;
        Invalidate();
        base.OnMouseUp(mevent);
    }

    protected override void OnGotFocus(EventArgs e)
    {
        base.OnGotFocus(e);
        Invalidate();
    }

    protected override void OnLostFocus(EventArgs e)
    {
        base.OnLostFocus(e);
        Invalidate();
    }

    protected override void OnEnabledChanged(EventArgs e)
    {
        base.OnEnabledChanged(e);
        Invalidate();
    }
}
