// Standalone Windows metadata report. No WeChat data, application profiles, user logs, or network calls.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.Serialization.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;
[assembly: AssemblyTitle("微信版本对照")]
[assembly: AssemblyVersion("1.2.0.0")]
[assembly: AssemblyFileVersion("1.2.0.0")]

internal static class VersionReport {
    const string baseline = "26340.10280";
    const string client = "4.2.1.53";
    const string launcher = "1072276185dfdc7e32de867080868a25d468cb8becbca9e68761749f9a662505";
    const string core = "76b8e1aa5ec07842a5a7462fe188e7b56e9e8cbe78c3f46cacd769225e16a7f2";

    static object[][] Manifest() {
        using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("portable.json")) {
            var items = (object[][])new DataContractJsonSerializer(typeof(object[][])).ReadObject(s);
            if (items.Length != 47) throw new InvalidDataException();
            foreach (var item in items) {
                string name = (string)item[0];
                if (Path.IsPathRooted(name) || name.Contains("..") || name.Contains(":") ||
                    Convert.ToInt64(item[1]) < 0 || !Regex.IsMatch((string)item[2], @"\A[a-f0-9]{64}\z"))
                    throw new InvalidDataException();
            }
            return items;
        }
    }

    static bool RegularLocalFile(string path) {
        try {
            if (String.IsNullOrEmpty(path) || !Regex.IsMatch(path, @"\A[A-Za-z]:\\")) return false;
            var drive = new DriveInfo(Path.GetPathRoot(path));
            if (drive.DriveType != DriveType.Fixed && drive.DriveType != DriveType.Removable) return false;
            for (string name = path; !String.IsNullOrEmpty(name); name = Path.GetDirectoryName(name))
                if ((File.GetAttributes(name) & FileAttributes.ReparsePoint) != 0) return false;
            return File.Exists(path);
        } catch { return false; }
    }

    static string Find(string app, string fallback, out bool running) {
        running = false;
        var found = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var p in Process.GetProcessesByName(app)) {
            using (p) {
                running = true;
                try {
                    string file = p.MainModule.FileName;
                    if (String.Equals(Path.GetFileName(file), app + ".exe", StringComparison.OrdinalIgnoreCase)
                        && RegularLocalFile(file)) found.Add(file);
                } catch { /* An unavailable executable is reported without any exception details. */ }
            }
        }
        if (found.Count == 1) foreach (var path in found) return path;
        if (running) return null;
        return RegularLocalFile(fallback) ? fallback : null;
    }

    static string Digest(string file) {
        using (var hash = SHA256.Create())
        using (var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete,
                                          1024 * 1024, FileOptions.SequentialScan))
            return BitConverter.ToString(hash.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
    }

    static string VersionOf(string file) {
        if (!RegularLocalFile(file)) return "";
        try {
            var v = FileVersionInfo.GetVersionInfo(file);
            return String.Format("{0}.{1}.{2}.{3}", v.FileMajorPart, v.FileMinorPart, v.FileBuildPart, v.FilePrivatePart);
        } catch { return ""; }
    }

    static string Build() {
        try {
            using (var reg = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion", false)) {
                string value = reg.GetValue("CurrentBuildNumber") + "." + reg.GetValue("UBR");
                if (Regex.IsMatch(value, @"\A\d{4,6}\.\d{1,6}\z")) return value;
            }
        } catch { }
        return "";
    }

    static string Compare(string value, string reference) {
        if (String.IsNullOrEmpty(value)) return "未识别";
        return value + (value == reference ? "  （相同）" : "  （不同）");
    }

    static void ClientFile(StringBuilder text, string name, string path, string hash) {
        text.AppendLine(name + "    " + Compare(VersionOf(path), client));
        if (!RegularLocalFile(path)) return;
        try {
            string actual = Digest(path);
            text.AppendLine(new FileInfo(path).Length + " 字节    文件内容" + (actual == hash ? "相同" : "不同"));
            text.AppendLine("SHA-256    " + actual);
        } catch { text.AppendLine("文件摘要不可用"); }
    }

    static string Inspect() {
        bool wxRunning, wfRunning;
        var wx = Find("Weixin", Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            @"Tencent\Weixin\Weixin.exe"), out wxRunning);
        var wf = Find("WeFlow-Lite", Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            @"WeFlowArchive\WeFlow-1.2.1\WeFlow-Lite.exe"), out wfRunning);
        var report = new StringBuilder();
        report.AppendLine("微信版本对照    Windows x64");
        report.AppendLine("参照机器    Windows " + baseline + "    微信 " + client + "    WeFlow-Lite 1.2.1.0");
        report.AppendLine("当前 Windows    " + Compare(Build(), baseline));
        report.AppendLine();
        report.AppendLine("微信    " + (wxRunning ? "运行中" : "未运行"));
        string ver = VersionOf(wx);
        ClientFile(report, "Weixin.exe", wx, launcher);
        ClientFile(report, "Weixin.dll", ver == "" ? null : Path.Combine(Path.GetDirectoryName(wx), ver, "Weixin.dll"), core);
        report.AppendLine();
        report.AppendLine("WeFlow-Lite    " + (wfRunning ? "运行中" : "未运行"));
        report.AppendLine("WeFlow-Lite.exe    " + Compare(VersionOf(wf), "1.2.1.0"));
        if (wf != null) {
            var files = Manifest();
            int same = 0, missing = 0, other = 0;
            foreach (var row in files) {
                string file = Path.Combine(Path.GetDirectoryName(wf), (string)row[0]);
                try {
                    if (!RegularLocalFile(file)) missing++;
                    else if (new FileInfo(file).Length == Convert.ToInt64(row[1]) && Digest(file) == (string)row[2]) same++;
                    else other++;
                } catch { missing++; }
            }
            report.AppendLine(String.Format("与 1.2.1 原包一致    {0}/47    差异 {1}    缺失或无法读取 {2}", same, other, missing));
        } else report.AppendLine("没有定位到唯一的 WeFlow 程序目录，请打开要对照的版本后重新检测。");
        report.AppendLine();
        report.AppendLine("版本差异仅用于对照，无法单独判定启动失败原因。未读取聊天、账号或个人文件。");
        return report.ToString();
    }

    static void Save(Form parent, string text) {
        using (var dialog = new SaveFileDialog()) {
            dialog.Filter = "对照摘要 (*.txt)|*.txt";
            dialog.FileName = "微信版本对照-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".txt";
            dialog.OverwritePrompt = false;
            if (dialog.ShowDialog(parent) != DialogResult.OK) return;
            try {
                if (!dialog.FileName.EndsWith(".txt", StringComparison.OrdinalIgnoreCase)) throw new IOException();
                using (var file = new FileStream(dialog.FileName, FileMode.CreateNew, FileAccess.Write))
                using (var writer = new StreamWriter(file, new UTF8Encoding(true))) writer.Write(text);
            } catch { MessageBox.Show(parent, "保存失败，请选择可写目录和新的 .txt 文件名。", "微信版本对照"); }
        }
    }

    static void Show() {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        var form = new Form { Text = "微信版本对照", StartPosition = FormStartPosition.CenterScreen,
            Font = new Font("Microsoft YaHei UI", 10F), BackColor = Color.FromArgb(239, 245, 248),
            ForeColor = Color.FromArgb(35, 51, 67), AutoScaleMode = AutoScaleMode.Dpi,
            AutoScaleDimensions = new SizeF(96, 96), ClientSize = new Size(824, 590), MinimumSize = new Size(520, 430),
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath), Padding = new Padding(20) };
        var layout = new TableLayoutPanel { Dock = DockStyle.Fill, RowCount = 3, ColumnCount = 1 };
        layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.Controls.Add(new Label { Text = "只核对程序文件和系统版本。报告保留在本机，不会自动上传。",
            AutoSize = true, Dock = DockStyle.Fill, Padding = new Padding(0, 0, 0, 12) }, 0, 0);
        var text = new TextBox { Multiline = true, ReadOnly = true, BackColor = Color.White, ForeColor = form.ForeColor,
            ScrollBars = ScrollBars.Vertical, Dock = DockStyle.Fill, BorderStyle = BorderStyle.FixedSingle };
        layout.Controls.Add(text, 0, 1);
        var controls = new FlowLayoutPanel { FlowDirection = FlowDirection.RightToLeft, AutoSize = true, Dock = DockStyle.Fill, Padding = new Padding(0, 10, 0, 0) };
        var save = new Button { Text = "保存对照报告", BackColor = Color.FromArgb(145, 232, 198), FlatStyle = FlatStyle.Flat, Size = new Size(148, 42) };
        var refresh = new Button { Text = "重新检测", BackColor = Color.White, FlatStyle = FlatStyle.Flat, Size = new Size(118, 42) };
        refresh.FlatAppearance.BorderSize = save.FlatAppearance.BorderSize = 0;
        controls.Controls.Add(save);
        controls.Controls.Add(refresh);
        layout.Controls.Add(controls, 0, 2);
        form.Controls.Add(layout);
        EventHandler read = async delegate {
            save.Enabled = refresh.Enabled = false;
            text.Text = "正在核对系统版本和应用程序文件…";
            try {
                string report = await Task.Run(new Func<string>(Inspect));
                if (form.IsDisposed) return;
                text.Text = report;
                text.Select(0,0);
                save.Enabled = true;
            } catch { if (!form.IsDisposed) text.Text = "无法核对程序文件。请确认两个程序可以正常打开后重试。"; }
            finally { if (!form.IsDisposed) refresh.Enabled = true; }
        };
        refresh.Click += read;
        form.Shown += read;
        save.Click += delegate { Save(form, text.Text); };
        Application.Run(form);
    }

    [STAThread]
    static int Main(string[] args) {
        try {
            if (args.Length == 0) { Show(); return 0; }
            if (args.Length != 1 || (args[0] != "--self-test" && args[0] != "--report")) return 1;
            Manifest();
            string report = Inspect();
            if (report.Contains(@":\") || report.Contains("wxid_") || report.Contains("wfi_") ||
                !report.Contains("Weixin.dll") || Compare("4.2.1.11", client).IndexOf("不同") < 0 ||
                !Compare(client, client).Contains("相同")) return 2;
            if (args[0] == "--report") {
                using (var writer = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false))) writer.Write(report);
            }
            return 0;
        } catch { return 3; }
    }
}
