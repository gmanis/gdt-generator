import { Roster, LineupConfig, Player, DailyFaceoffLines } from "./types";
import { AppState, emptyLineup } from "./state";
import { createPlayerPicker } from "./playerPicker";

// Roster suggestions remain available, but every slot also accepts a name that
// isn't on the API roster (call-ups, trades, or a failed roster request).
export function renderLineupSlots(
  team: "away" | "home",
  roster: Roster,
  container: HTMLElement,
  state: AppState,
  onGoalieChange?: () => void,
): void {
  container.replaceChildren();
  const lineup = emptyLineup();
  state.lineups[team] = lineup;

  const addSection = (label: string) => {
    const heading = document.createElement("div");
    heading.className = "section-label";
    heading.textContent = label;
    container.appendChild(heading);
  };

  const source = document.createElement("p");
  source.className = "info-text lineup-source";
  source.textContent = "Roster";
  container.appendChild(source);

  const addSlot = (row: HTMLElement, players: Player[], label: string, path: string, initial = "") => {
    const field = document.createElement("div");
    field.className = "lineup-slot";
    const caption = document.createElement("label");
    caption.textContent = label;
    const id = `${team}-${path.replace(/\./g, "-")}`;
    caption.htmlFor = id;
    const update = (name: string) => {
      const [group, index, slot] = path.split(".");
      const current = state.lineups[team];
      source.textContent = "Edited";
      source.title = "Manually edited";
      if (group === "forwards" || group === "defense") current[group][+index][+slot] = name;
      else if (group === "goalies" || group === "extraForwards" || group === "extraDefense") current[group][+index] = name;
      if (group === "goalies") onGoalieChange?.();
    };
    const picker = createPlayerPicker(players, id, `${team} ${label}`, initial, update);
    picker.querySelector("input")!.dataset.slot = path;
    field.append(caption, picker);
    row.appendChild(field);
  };

  for (const group of ["forwards", "defense"] as const) {
    const players = group === "forwards" ? roster.forwards : roster.defensemen;
    const positions = group === "forwards" ? ["LW", "C", "RW"] : ["LD", "RD"];
    addSection(group === "forwards" ? "Forward Lines" : "Defense Pairings");
    lineup[group].forEach((slots, index) => {
      const row = document.createElement("div");
      row.className = group === "forwards" ? "row-three-slots" : "row-two-slots";
      slots.forEach((_, slot) => {
        const player = players[index * positions.length + slot];
        const name = player ? `${player.firstName} ${player.lastName}` : "";
        slots[slot] = name;
        addSlot(row, players, `${group === "forwards" ? "Line" : "Pair"} ${index + 1} ${positions[slot]}`, `${group}.${index}.${slot}`, name);
      });
      container.appendChild(row);
    });
    addSection(group === "forwards" ? "Extra Forwards (optional)" : "Extra Defense (optional)");
    const extras = document.createElement("div");
    extras.className = "row-two-slots";
    const extraGroup = group === "forwards" ? "extraForwards" : "extraDefense";
    lineup[extraGroup].forEach((_, index) => {
      addSlot(extras, players, group === "forwards" ? `Extra forward ${index + 1}` : "7th defenseman", `${extraGroup}.${index}`);
    });
    container.appendChild(extras);
  }

  addSection("Goalies");
  const row = document.createElement("div");
  row.className = "row-two-slots";
  lineup.goalies.forEach((_, index) => {
    const player = roster.goalies[index];
    const name = player ? `${player.firstName} ${player.lastName}` : "";
    lineup.goalies[index] = name;
    addSlot(row, roster.goalies, index === 0 ? "Starter" : "Backup", `goalies.${index}`, name);
  });
  container.appendChild(row);
}

/** Sync by slot identity, including imported names missing from the roster. */
export function syncLineupUI(container: HTMLElement, lineup: LineupConfig): void {
  container.querySelectorAll<HTMLInputElement>("input[data-slot]").forEach(input => {
    const [group, index, slot] = input.dataset.slot!.split(".");
    if (group === "forwards" || group === "defense") input.value = lineup[group][+index]?.[+slot] ?? "";
    else if (group === "goalies" || group === "extraForwards" || group === "extraDefense") input.value = lineup[group][+index] ?? "";
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    const list = input.parentElement!.querySelector<HTMLElement>(".player-options");
    if (list) list.hidden = true;
  });
}

// ─── Name Matching ────────────────────────────────────────────────────────────

/**
 * Fuzzy-matches a name (from pasted text or an external source like DailyFaceoff)
 * against a roster, returning the roster's own "First Last" spelling so it lines
 * up with everything else keyed off that string (headshots, dropdown values).
 */
export function matchPlayerName(input: string, allPlayers: Player[]): string {
  const normalize = (name: string) => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z\s]/g, "").trim().replace(/\s+/g, " ");
  const clean = normalize(input);
  if (!clean) return "";

  let best = "";
  let score = 0;
  for (const p of allPlayers) {
    const last = normalize(p.lastName);
    const full = normalize(`${p.firstName} ${p.lastName}`);
    if (clean === full || clean === last) {
      return `${p.firstName} ${p.lastName}`;
    }
    if (clean.includes(last) && last.length > 3 && last.length > score) {
      score = last.length;
      best = `${p.firstName} ${p.lastName}`;
    }
  }
  return best || input;
}

// ─── Projected Lines Paste Parser ────────────────────────────────────────────

/**
 * Fuzzy-matches pasted plain-text line combinations against a roster.
 * Returns counts of successfully imported lines/pairs/goalies.
 */
export function parseProjectedLines(
  rawText: string,
  team: "away" | "home",
  state: AppState,
): { fLines: number; dPairs: number; goalies: number } {
  const roster = state.rosters[team];
  const lineup = state.lineups[team];
  const allPlayers = [...roster.forwards, ...roster.defensemen, ...roster.goalies];
  const fuzzyMatch = (input: string) => matchPlayerName(input, allPlayers);

  const lines = rawText
    .split("\n")
    .map(l => l.trim())
    .filter(l => l && !l.toLowerCase().startsWith("projected") && !l.toLowerCase().startsWith("lines"));

  let fLines = 0, dPairs = 0, goalies = 0;

  for (const lineText of lines) {
    const extra = /^(?:extra forwards?|extra defense(?:men)?|7th d(?:efenseman)?):\s*(.*)$/i.exec(lineText);
    if (extra) {
      const names = extra[1].split(/[,/]+/).map(p => p.trim()).filter(Boolean).map(fuzzyMatch);
      if (/^extra forwards?/i.test(lineText)) lineup.extraForwards = [names[0] ?? "", names[1] ?? ""];
      else lineup.extraDefense = [names[0] ?? ""];
      continue;
    }
    // Skip headings/notes rather than accidentally importing them as goalies.
    if (/projected lineup|^(?:forwards|defense(?:men)?|defence|goalies|status report|scratched|scratches|injured|notes)\b/i.test(lineText)) continue;
    // A hyphen inside a player's name is not a line separator.
    const parts = lineText.split(/\s+[-–—]+\s+|\s*[,/]+\s*/).map(p => p.trim()).filter(Boolean);
    if (parts.length === 3 && fLines < 4) {
      lineup.forwards[fLines] = [fuzzyMatch(parts[0]), fuzzyMatch(parts[1]), fuzzyMatch(parts[2])];
      fLines++;
    } else if (parts.length === 2 && dPairs < 3) {
      lineup.defense[dPairs] = [fuzzyMatch(parts[0]), fuzzyMatch(parts[1])];
      dPairs++;
    } else if (parts.length === 1 && goalies < 2) {
      lineup.goalies[goalies] = fuzzyMatch(parts[0]);
      goalies++;
    }
  }

  return { fLines, dPairs, goalies };
}

// ─── DailyFaceoff Import ──────────────────────────────────────────────────────

/**
 * Applies structured line data (already grouped into forward lines/D pairs/
 * goalies by the source) to a team's lineup, fuzzy-matching each name against
 * the roster the same way the paste parser does.
 */
export function applyDailyFaceoffLines(
  lines: DailyFaceoffLines,
  team: "away" | "home",
  state: AppState,
): { fLines: number; dPairs: number; goalies: number } {
  const roster = state.rosters[team];
  const lineup = state.lineups[team];
  const allPlayers = [...roster.forwards, ...roster.defensemen, ...roster.goalies];
  const fuzzyMatch = (input: string) => (input ? matchPlayerName(input, allPlayers) : "");

  let fLines = 0, dPairs = 0, goalies = 0;

  lines.forwards.slice(0, 4).forEach((line, idx) => {
    lineup.forwards[idx] = [fuzzyMatch(line[0]), fuzzyMatch(line[1]), fuzzyMatch(line[2])];
    if (line.some(Boolean)) fLines++;
  });

  lines.defense.slice(0, 3).forEach((pair, idx) => {
    lineup.defense[idx] = [fuzzyMatch(pair[0]), fuzzyMatch(pair[1])];
    if (pair.some(Boolean)) dPairs++;
  });

  if (lines.extraForwards) lineup.extraForwards = [fuzzyMatch(lines.extraForwards[0] ?? ""), fuzzyMatch(lines.extraForwards[1] ?? "")];
  if (lines.extraDefense) lineup.extraDefense = [fuzzyMatch(lines.extraDefense[0] ?? "")];

  if (lines.sourceKind === "last-game") {
    const shoots = (name: string) => roster.defensemen.find(p => `${p.firstName} ${p.lastName}` === name)?.shootsCatches;
    for (const pair of lineup.defense) {
      if (shoots(pair[0]) === "R" && shoots(pair[1]) === "L") pair.reverse();
    }
  }

  lines.goalies.slice(0, 2).forEach((name, idx) => {
    lineup.goalies[idx] = fuzzyMatch(name);
    if (name) goalies++;
  });

  return { fLines, dPairs, goalies };
}
