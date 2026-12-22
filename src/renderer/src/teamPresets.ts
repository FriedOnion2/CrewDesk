import { TEAM_PRESETS, type TeamPreset } from "../../shared/team-presets.js";

const KEY = "aiwg.team-presets.v1";

export function loadCustomTeamPresets(): TeamPreset[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(value)) return [];
    return value.filter((p): p is TeamPreset => p && typeof p.id === "string" && typeof p.name === "string" && Array.isArray(p.members));
  } catch {
    return [];
  }
}

export function saveCustomTeamPresets(presets: TeamPreset[]): void {
  localStorage.setItem(KEY, JSON.stringify(presets));
}

export function availableTeamPresets(): TeamPreset[] {
  return [...TEAM_PRESETS, ...loadCustomTeamPresets()];
}
