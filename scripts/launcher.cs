// Window-less launcher for the dsh-approval: toast protocol.
//
// Windows starts protocol handlers as console applications, so pointing the
// scheme at powershell.exe flashes a console window. This launcher is a
// /target:winexe process: it starts the real handler with CreateNoWindow, so
// nothing appears on screen. It replaces the earlier VBScript launcher, because
// Windows 11 deprecates VBScript and warns when it is used.
using System;
using System.Diagnostics;
using System.IO;

internal static class ApprovalLauncher
{
    private static int Main(string[] args)
    {
        try
        {
            if (args == null || args.Length == 0) return 0;
            string here = Path.GetDirectoryName(typeof(ApprovalLauncher).Assembly.Location);
            string windows = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
            string shell = Path.Combine(windows, @"System32\WindowsPowerShell\v1.0\powershell.exe");
            string script = Path.Combine(here, "decide.ps1");
            var info = new ProcessStartInfo(shell);
            info.Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"" + script + "\" \"" + args[0] + "\"";
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            info.WindowStyle = ProcessWindowStyle.Hidden;
            // Detach from the activating process's console and pipes: inheriting
            // them would make a console-app child hold the parent's handles.
            info.RedirectStandardInput = true;
            info.RedirectStandardOutput = true;
            info.RedirectStandardError = true;
            Process.Start(info);
        }
        catch
        {
            // The toast action is best-effort; never block or show an error dialog.
        }
        return 0;
    }
}