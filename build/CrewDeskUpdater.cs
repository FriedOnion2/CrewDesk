// Windows handoff. Runs outside the Electron tree so all application files can be replaced.
using System;
using System.IO;
using System.IO.Compression;
using System.Diagnostics;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Threading;

internal static class CrewDeskUpdater {
    static string Take(string field) {
        string name = "CREWDESK_" + field;
        string value = Environment.GetEnvironmentVariable(name);
        Environment.SetEnvironmentVariable(name, null);
        if (String.IsNullOrEmpty(value)) throw new InvalidDataException(name);
        return value;
    }
    static string Hash(string file) {
        using (var sha = SHA256.Create())
        using (var stream = File.OpenRead(file))
            return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
    }
    static void Verify(string file, string digest) {
        if (Hash(file) != digest) throw new InvalidDataException("SHA256 mismatch");
    }
    static void CheckVersion(string path, string version) {
        var v = FileVersionInfo.GetVersionInfo(path);
        if (v.FileMajorPart + "." + v.FileMinorPart + "." + v.FileBuildPart != version)
            throw new InvalidDataException("Unexpected executable version");
    }
    static void Launch(string exe) {
        Process.Start(new ProcessStartInfo(exe) { UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(exe) });
    }
    static int Main() {
        string work = AppDomain.CurrentDomain.BaseDirectory;
        string failure = Path.Combine(work, "failure");
        bool committed = false;
        var undo = new Stack<Action>();
        string data = null, target = null;
        try {
            var parent = Process.GetProcessById(Int32.Parse(Take("PARENT")));
            var handle = parent.Handle;
            target = Take("TARGET");
            data = Take("DATA");
            string root = Path.GetDirectoryName(target), version = Take("VERSION"), kind = Take("KIND");
            string file = Take("FILE"), digest = Take("DIGEST");
            // Windows may expand the 8.3 TEMP path when launching this process.
            // Only use the adjacent package, never a directory supplied by the caller.
            file = Path.Combine(work, Path.GetFileName(file));
            string stage = Path.Combine(work, "app");
            string id = Guid.NewGuid().ToString("N");
            string rollback = Path.Combine(root, ".crew-backup-" + id);
            var files = new Dictionary<string,string>();
            Environment.SetEnvironmentVariable("PORTABLE_EXECUTABLE_FILE", null);
            Environment.SetEnvironmentVariable("PORTABLE_EXECUTABLE_DIR", null);
            Environment.SetEnvironmentVariable("PORTABLE_EXECUTABLE_APP_FILENAME", null);
            Verify(file, digest);
            if (kind == "unpacked") {
                if (Directory.Exists(stage)) throw new InvalidDataException("Unexpected staging directory");
                ZipFile.ExtractToDirectory(file, stage);
                CheckVersion(Path.Combine(stage, Path.GetFileName(target)), version);
                if (!File.Exists(Path.Combine(stage, "resources", "app.asar"))) throw new InvalidDataException("Missing app.asar");
                foreach (var path in Directory.GetFiles(stage, "*", SearchOption.AllDirectories))
                    files.Add(path.Substring(stage.Length + 1), Hash(path));
            }
            File.WriteAllText(Path.Combine(work, "ready"), "ok");
            parent.WaitForExit();
            if (!File.Exists(Path.Combine(work, "commit"))) return 0;
            committed = true;
            string backup = Directory.CreateDirectory(Path.Combine(data, "update-backups", id)).FullName;
            foreach (string name in new [] {"hub.db", "hub.db-wal", "ui.json"}) {
                string source = Path.Combine(data, name);
                if (File.Exists(source)) File.Copy(source, Path.Combine(backup, name));
            }
            Verify(file, digest);
            if (kind == "portable") {
                string next = target + "." + id + ".new", old = target + "." + id + ".bak";
                File.Copy(file, next);
                Verify(next, digest);
                for (int i = 0; ; i++) {
                    try { File.Replace(next, target, old); break; }
                    catch (IOException) { if (i == 39) throw; Thread.Sleep(500); }
                }
                undo.Push(delegate { File.Replace(old, target, null); });
            } else if (kind == "setup") {
                using (var p = Process.Start(new ProcessStartInfo(file, "/S --updated /D=" + root) { UseShellExecute = true })) {
                    p.WaitForExit();
                    if (p.ExitCode != 0) throw new IOException("Installer exited " + p.ExitCode);
                    CheckVersion(target, version);
                }
            } else if (kind == "unpacked") {
                // Only files distributed in the ZIP are replaced. Extra local runtimes remain untouched.
                foreach (var entry in files) {
                    string dest = Path.Combine(root, entry.Key), old = Path.Combine(rollback, entry.Key);
                    Directory.CreateDirectory(Path.GetDirectoryName(dest));
                    if (File.Exists(dest)) {
                        Directory.CreateDirectory(Path.GetDirectoryName(old));
                        File.Move(dest, old);
                    }
                    undo.Push(delegate {
                        if (File.Exists(dest)) File.Delete(dest);
                        if (File.Exists(old)) File.Move(old, dest);
                    });
                    File.Copy(Path.Combine(stage, entry.Key), dest);
                    Verify(dest, entry.Value);
                }
            } else throw new InvalidDataException(kind);
            Launch(target);
            try {
                File.Delete(file);
                if (kind == "unpacked" && Directory.Exists(stage) && (File.GetAttributes(stage) & FileAttributes.ReparsePoint) == 0)
                    Directory.Delete(stage, true);
            } catch (IOException) {} catch (UnauthorizedAccessException) {}
            return 0;
        } catch (Exception ex) {
            try { File.WriteAllText(failure, ex.Message); } catch {}
            if (committed) {
                try { File.WriteAllText(Path.Combine(data, "update-error.txt"), ex.Message); } catch {}
                bool recovered = true;
                while (undo.Count != 0) {
                    try { undo.Pop()(); } catch { recovered = false; }
                }
                if (recovered && File.Exists(target)) try { Launch(target); } catch {}
            }
            return 1;
        }
    }
}
