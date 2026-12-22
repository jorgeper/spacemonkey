using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Windows.Forms;

public static class Setup
{
    const string Title = "Space Monkey Base Engine";
    const string App = "Space Monkey Base Engine.exe";

    public static void Extract(string folder)
    {
        using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("Base.zip"))
        using (var package = new ZipArchive(stream, ZipArchiveMode.Read))
        {
            package.ExtractToDirectory(folder);
        }
    }

    static void Shortcut(string path, string program, string arguments)
    {
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
        dynamic link = shell.CreateShortcut(path);
        link.TargetPath = program;
        link.WorkingDirectory = Path.GetDirectoryName(program);
        link.Arguments = arguments;
        link.Save();
    }

    [STAThread]
    static void Main()
    {
        Application.EnableVisualStyles();
        var root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs");
        var folder = Path.Combine(root, "SpaceMonkeyBaseEngine");
        var menu = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), Title + ".lnk");
        var startup = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup), Title + ".lnk");
        if (Directory.Exists(folder) || File.Exists(menu) || File.Exists(startup))
        {
            MessageBox.Show("Base Engine is already installed or its paths are in use. Open it from Start. Nothing was replaced.", Title);
            return;
        }
        if (MessageBox.Show("Install Base Engine for your Windows account and start it at sign-in?\n\n" +
            "The engine runs in the notification area and uses Tailscale. Your apps and settings stay in place.\n\n" + folder,
            Title, MessageBoxButtons.OKCancel, MessageBoxIcon.Information) != DialogResult.OK) return;
        var staging = Path.Combine(root, "Base-" + Guid.NewGuid().ToString("N"));
        var installed = false;
        var shortcut = false;
        var login = false;
        try
        {
            Extract(staging);
            Directory.Move(staging, folder);
            installed = true;
            var program = Path.Combine(folder, App);
            Shortcut(menu, program, "");
            shortcut = true;
            Shortcut(startup, program, "--background");
            login = true;
            Process.Start(program);
        }
        catch (Exception error)
        {
            if (login) File.Delete(startup);
            if (shortcut) File.Delete(menu);
            if (installed) Directory.Delete(folder, true);
            if (Directory.Exists(staging)) Directory.Delete(staging, true);
            MessageBox.Show("Installation failed. Check disk space and permissions.\n" + error.GetType().Name, Title,
                MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }
}
