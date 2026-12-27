import { mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

if (process.platform === "win32") {
  mkdirSync("out/updater", { recursive: true });
  execFileSync(
    join(process.env.SystemRoot, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
    [
      "/nologo",
      "/target:winexe",
      "/optimize+",
      "/reference:System.IO.Compression.FileSystem.dll",
      "/out:" + join("out", "updater", "CrewDeskUpdater.exe"),
      join("build", "CrewDeskUpdater.cs"),
    ],
    { stdio: "inherit" },
  );
}
