import { spawn } from "node:child_process";
import { copyFileSync, constants } from "node:fs";
import { join } from "node:path";
import type { InstallKind } from "./update-download.js";

export interface UpdatePlan {
  kind: InstallKind;
  target: string;
  version: string;
  file: string;
  digest: string;
  data: string;
  work: string;
}

/** The helper must live outside the installation and survive Electron exiting. */
export function prepareHelper(plan: UpdatePlan, source = join(process.resourcesPath, "CrewDeskUpdater.exe")) {
  const exe = join(plan.work, "CrewDeskUpdater.exe");
  copyFileSync(source, exe, constants.COPYFILE_EXCL);
  return spawn(exe, [], {
    detached: true,
    windowsHide: true,
    stdio: "ignore",
    cwd: plan.work,
    env: {
      ...process.env,
      CREWDESK_PARENT: String(process.pid),
      CREWDESK_VERSION: plan.version,
      CREWDESK_TARGET: plan.target,
      CREWDESK_DATA: plan.data,
      CREWDESK_KIND: plan.kind,
      CREWDESK_FILE: plan.file,
      CREWDESK_DIGEST: plan.digest,
    },
  });
}
