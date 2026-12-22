using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

// Keep owner calls in the installed program. Only a short-lived browser link leaves it.
public static class LocalEngine
{
    public static readonly string Home = Environment.GetEnvironmentVariable("SPACEMONKEY_BASE_HOME")
        ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".spacemonkey-base");
    static readonly string Program = AppDomain.CurrentDomain.BaseDirectory;
    const string Address = @"https://[a-z0-9-]+(?:\.[a-z0-9-]+)+\.ts\.net(?::8443|:10000)?";

    public static bool IsAddress(string value)
    {
        return Regex.IsMatch(value, "^" + Address + @"\z");
    }

    static Process Start(string command, bool host)
    {
        var start = new ProcessStartInfo(Path.Combine(Program, "bun.exe"),
            "--no-install \"" + Path.Combine(Program, @"base\src\main.ts") + "\" " + command);
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        start.WorkingDirectory = host ? Home : Program;
        start.RedirectStandardOutput = !host;
        start.RedirectStandardError = !host;
        return Process.Start(start);
    }

    static string Run(string command)
    {
        using (var child = Start(command, false))
        {
            var output = child.StandardOutput.ReadToEndAsync();
            var errors = child.StandardError.ReadToEndAsync();
            if (!child.WaitForExit(15000))
            {
                child.Kill();
                throw new TimeoutException("Base did not respond. Check the engine and try again.");
            }
            Task.WaitAll(output, errors);
            return child.ExitCode == 0 ? output.Result.Trim() : null;
        }
    }

    public static string Check()
    {
        var json = Run("base info --json");
        if (json == null) return null;
        var info = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(json);
        var address = (string)info["address"];
        if (!IsAddress(address) || (string)info["mode"] != "tailscale")
            throw new InvalidOperationException("Base is already running without Tailscale. Check its network settings.");
        return address;
    }

    public static string EnsureRunning()
    {
        var running = Check();
        if (running != null) return running;
        if (Run("setup") == null) throw new InvalidOperationException("Cannot prepare the private Base home for this account.");
        using (var host = Start("host tailscale --scheduled", true))
        {
            for (int i = 0; i < 40; i++)
            {
                var exited = host.WaitForExit(500);
                running = Check();
                if (running != null) return running;
                if (exited) break;
            }
        }
        throw new InvalidOperationException("Check Tailscale sign-in, Serve availability and Base ports. Then choose Start.");
    }

    public static string Link(string site, string local)
    {
        if (!IsAddress(site) || !IsAddress(local)) throw new InvalidOperationException("Use the private Tailscale HTTPS address of Base.");
        if (site == local)
        {
            var link = Run("station link");
            if (link != null && Regex.IsMatch(link, "^" + Regex.Escape(site) + @"/#[a-f0-9]{64}\z"))
                return link.Replace("/#", "/?here#");
        }
        else
        {
            var invite = Run("computer invite --confirm --resume");
            if (invite != null && Regex.IsMatch(invite, "^" + Regex.Escape(local) + @"(?:/#pair=[a-f0-9]{64})?\z"))
                return site + "/#engine=" + invite;
        }
        throw new InvalidOperationException("Could not open a private link. Check that the engine is running and up to date.");
    }
}

class Engine : Form
{
    const string Title = "Space Monkey Base Engine";
    readonly string preference = Path.Combine(LocalEngine.Home, "base-address.txt");
    readonly NotifyIcon tray = new NotifyIcon { Icon = SystemIcons.Application, Text = Title };
    readonly Label state = new Label { AutoSize = true, Padding = new Padding(9, 4, 9, 4) };
    readonly Label detail = new Label { AutoSize = true, MaximumSize = new Size(410, 0) };
    readonly TextBox site = new TextBox { Width = 400 };
    readonly Button open = new Button { Text = "Open Base", AutoSize = true };
    readonly Button start = new Button { Text = "Start", AutoSize = true };
    bool busy;

    Engine(bool background)
    {
        Text = Title;
        Font = SystemFonts.MessageBoxFont;
        AutoScaleMode = AutoScaleMode.Dpi;
        AutoSize = true;
        AutoSizeMode = AutoSizeMode.GrowAndShrink;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        var panel = new FlowLayoutPanel { AutoSize = true, FlowDirection = FlowDirection.TopDown, WrapContents = false, Padding = new Padding(16) };
        var buttons = new FlowLayoutPanel { AutoSize = true };
        var useLocal = new Button { Text = "This PC hosts Base", AutoSize = true };
        useLocal.Click += (s, e) => { if (address != null) site.Text = address; };
        buttons.Controls.AddRange(new Control[] { open, start, useLocal });
        panel.Controls.AddRange(new Control[] {
            new Label { Text = Environment.MachineName, AutoSize = true, Font = new Font(Font, FontStyle.Bold) },
            state, detail, new Label { Text = "Base address", AutoSize = true, Margin = new Padding(3, 14, 3, 3) },
            site, new Label { Text = "Use the same private HTTPS address on every PC.", AutoSize = true }, buttons
        });
        Controls.Add(panel);
        open.Click += (s, e) => Run(false, true);
        start.Click += (s, e) => Run(true, false);
        tray.DoubleClick += (s, e) => ShowStatus();
        tray.ContextMenuStrip = new ContextMenuStrip();
        tray.ContextMenuStrip.Items.Add("Engine status", null, (s, e) => ShowStatus());
        tray.ContextMenuStrip.Items.Add("Open Base", null, (s, e) => Run(false, true));
        tray.ContextMenuStrip.Items.Add("Exit tray (keep engine running)", null, (s, e) => Application.Exit());
        tray.Visible = true;
        FormClosing += (s, e) => {
            if (e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; Hide(); }
        };
        FormClosed += (s, e) => tray.Dispose();
        Shown += (s, e) => { if (background) Hide(); Run(true, false); };
    }

    void ShowStatus()
    {
        Show();
        WindowState = FormWindowState.Normal;
        Activate();
        Run(false, false);
    }

    void Status(string label, Color color)
    {
        state.Text = label;
        state.BackColor = color;
        state.ForeColor = Color.Black;
        state.PerformLayout();
        int h = state.Height;
        using (var path = new System.Drawing.Drawing2D.GraphicsPath())
        {
            path.AddArc(0, 0, h, h, 90, 180);
            path.AddArc(state.Width - h, 0, h, h, 270, 180);
            path.CloseFigure();
            state.Region = new Region(path);
        }
        tray.Text = Title + " - " + label;
    }

    string address;

    async void Run(bool launch, bool browse)
    {
        if (busy) return;
        busy = true;
        start.Enabled = open.Enabled = site.Enabled = false;
        Status(launch ? "Starting" : "Checking", Color.LightGray);
        address = null;
        try
        {
            address = await Task.Run(() => launch ? LocalEngine.EnsureRunning() : LocalEngine.Check());
            if (address == null) throw new InvalidOperationException("The engine isn't running. Choose Start to try again.");
            Status("Running", Color.PaleGreen);
            detail.Text = "This PC: " + address;
            var saved = File.Exists(preference) ? File.ReadAllText(preference) : "";
            if (site.Text.Length == 0) site.Text = saved;
            if (!browse) return;
            var target = site.Text.Trim().TrimEnd('/').ToLowerInvariant();
            if (!LocalEngine.IsAddress(target)) throw new InvalidOperationException("Enter your Base HTTPS address. If this PC hosts Base, use the address shown above.");
            if (saved != target && target != address && MessageBox.Show(this,
                "Allow " + target + " to install and run apps on this PC? Only continue if you trust this Base.",
                Title, MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
            var link = await Task.Run(() => LocalEngine.Link(target, address));
            File.WriteAllText(preference, target);
            Process.Start(new ProcessStartInfo(link) { UseShellExecute = true });
            Hide();
        }
        catch (Exception error)
        {
            if (address == null) Status("Not running", Color.Moccasin);
            detail.Text = error is InvalidOperationException || error is TimeoutException ? error.Message :
                "Could not run the engine or open your browser. Check the installation and your account permissions.";
            Show();
        }
        finally
        {
            start.Enabled = site.Enabled = true;
            start.Visible = address == null;
            open.Enabled = address != null;
            busy = false;
        }
    }

    [STAThread]
    static void Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        if (args.Length == 1 && args[0] == "--pick-source")
        {
            using (var dialog = new FolderBrowserDialog())
            {
                dialog.RootFolder = Environment.SpecialFolder.UserProfile;
                dialog.Description = "Choose a source folder directly under your user folder. Existing projects will not move.";
                if (dialog.ShowDialog() == DialogResult.OK)
                {
                    var path = System.Text.Encoding.UTF8.GetBytes(dialog.SelectedPath);
                    using (var output = Console.OpenStandardOutput()) output.Write(path, 0, path.Length);
                }
            }
            return;
        }
        bool first;
        using (var show = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\SpaceMonkeyBaseEngine", out first))
        {
            if (!first) { show.Set(); return; }
            var engine = new Engine(args.Length == 1 && args[0] == "--background");
            var timer = new System.Windows.Forms.Timer { Interval = 500 };
            timer.Tick += (s, e) => { if (show.WaitOne(0)) engine.ShowStatus(); };
            timer.Start();
            Application.Run(engine);
            timer.Dispose();
        }
    }
}
