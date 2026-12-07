import type { DailyFaceoffLines } from "./types";
import { fetchDailyFaceoffLines } from "./dailyfaceoff";
import { fetchOwnApiJson } from "./ownApi";

export async function fetchProjectedLines(team: string, date: string, demoMode: boolean): Promise<DailyFaceoffLines> {
  if (demoMode) return fetchDailyFaceoffLines(team, true);
  return fetchOwnApiJson<DailyFaceoffLines>(`/api/projected-lines?team=${encodeURIComponent(team)}&date=${encodeURIComponent(date)}`);
}
