import type { DailyFaceoffLines } from "./types";

type Skater = { playerId: number; position: string; name: { default: string }; toi: string };
type Shift = { typeCode: number; period: number; startTime: string; endTime: string; playerId: number; teamId: number; firstName: string; lastName: string };
const seconds = (time: string) => { const [m, s] = time.split(":").map(Number); return m * 60 + s; };
const cleanName = (text: string) => {
  if (/[ÃÂ]/.test(text) && [...text].every(char => char.charCodeAt(0) <= 255)) {
    try { return new TextDecoder("utf-8", {fatal: true}).decode(Uint8Array.from(text, char => char.charCodeAt(0))); } catch { /* Keep the source spelling. */ }
  }
  return text;
};
const key = (ids: number[]) => [...ids].sort((a, b) => a - b).join(",");

/** Infer reusable even-strength combinations from actual regulation shifts. */
export function reconstructLastGameLines(box: any, shifts: Shift[], abbrev: string): DailyFaceoffLines {
  const side = box.awayTeam?.abbrev === abbrev ? "awayTeam" : box.homeTeam?.abbrev === abbrev ? "homeTeam" : null;
  if (!side || !["OFF", "FINAL"].includes(box.gameState)) throw new Error("No completed game.");
  const teamId = box[side].id;
  const stats = box.playerByGameStats[side];
  const forwards: Skater[] = stats.forwards.filter((p: Skater) => seconds(p.toi) > 0);
  const defense: Skater[] = stats.defense.filter((p: Skater) => seconds(p.toi) > 0);
  if (forwards.length < 9 || forwards.length > 15 || defense.length < 6 || defense.length > 9) throw new Error("Incomplete game roster.");
  const forwardIds = new Set(forwards.map(p => p.playerId));
  const defenseIds = new Set(defense.map(p => p.playerId));
  const goalieIds = new Set<number>(Object.values(box.playerByGameStats).flatMap((team: any) => team.goalies.map((p: any) => p.playerId)));
  const names = new Map<number, string>();
  const shared = new Map<string, number>();
  let observed = 0;
  for (let period = 1; period <= 3; period++) {
    const events = new Map<number, { player: number; team: number; delta: number }[]>();
    for (const shift of shifts) {
      if (shift.typeCode !== 517 || shift.period !== period) continue;
      const start = seconds(shift.startTime), end = seconds(shift.endTime);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
      names.set(shift.playerId, cleanName(`${shift.firstName} ${shift.lastName}`));
      for (const [time, delta] of [[start, 1], [end, -1]]) {
        const list = events.get(time) || [];
        list.push({player: shift.playerId, team: shift.teamId, delta});
        events.set(time, list);
      }
    }
    const active = new Map<number, { team: number; count: number }>();
    const times = [...events.keys()].sort((a, b) => a - b);
    times.forEach((time, index) => {
      for (const event of events.get(time)!) {
        const count = (active.get(event.player)?.count || 0) + event.delta;
        if (count > 0) active.set(event.player, {team: event.team, count});
        else active.delete(event.player);
      }
      const duration = (times[index + 1] ?? time) - time;
      if (duration <= 0) return;
      const own = [...active].filter(([, p]) => p.team === teamId).map(([id]) => id);
      const other = [...active].filter(([, p]) => p.team !== teamId).map(([id]) => id);
      if (own.length !== 6 || other.length !== 6 || !own.some(id => goalieIds.has(id)) || !other.some(id => goalieIds.has(id))) return;
      const f = own.filter(id => forwardIds.has(id));
      const d = own.filter(id => defenseIds.has(id));
      if (f.length !== 3 || d.length !== 2) return;
      observed += duration;
      for (const group of [f, d]) shared.set(key(group), (shared.get(key(group)) || 0) + duration);
    });
  }
  if (observed < 60) throw new Error("Shift data unavailable.");

  // Find disjoint groups with the greatest total shared ice time. Unlike a
  // greedy top-lines list, this never assigns the same skater to two lines.
  const partition = (players: Skater[], size: number, count: number) => {
    const memo = new Map<string, { score: number; groups: number[][]; extra: number[] }>();
    const solve = (mask: number, left: number): { score: number; groups: number[][]; extra: number[] } => {
      const cacheKey = `${mask}:${left}`;
      if (memo.has(cacheKey)) return memo.get(cacheKey)!;
      const available = players.map((_, i) => i).filter(i => mask & (1 << i));
      if (!left) return {score: 0, groups: [], extra: available};
      if (available.length < left * size) return {score: -Infinity, groups: [], extra: []};
      const first = available[0];
      let best = {score: -Infinity, groups: [] as number[][], extra: [] as number[]};
      if (available.length > left * size) {
        const rest = solve(mask & ~(1 << first), left);
        best = {...rest, extra: [first, ...rest.extra]};
      }
      const choose = (selected: number[], next: number) => {
        if (selected.length === size) {
          const weight = shared.get(key(selected.map(i => players[i].playerId))) || 0;
          if (!weight) return;
          const rest = solve(selected.reduce((m, i) => m & ~(1 << i), mask), left - 1);
          if (weight + rest.score > best.score) best = {score: weight + rest.score, groups: [selected, ...rest.groups], extra: rest.extra};
          return;
        }
        for (let i = next; i < available.length; i++) choose([...selected, available[i]], i + 1);
      };
      choose([first], 1);
      memo.set(cacheKey, best);
      return best;
    };
    const result = solve((1 << players.length) - 1, count);
    if (!Number.isFinite(result.score)) throw new Error("Not enough shared shifts to infer lines.");
    result.groups.sort((a, b) => (shared.get(key(b.map(i => players[i].playerId))) || 0) - (shared.get(key(a.map(i => players[i].playerId))) || 0));
    return {groups: result.groups.map(group => group.map(i => players[i])), extra: result.extra.map(i => players[i])};
  };
  const f = partition(forwards, 3, Math.min(4, Math.floor(forwards.length / 3)));
  const d = partition(defense, 2, 3);
  const name = (p: Skater) => names.get(p.playerId) || p.name.default;
  const forwardLine = (line: Skater[]) => {
    const slots = ["", "", ""];
    const remaining = [...line];
    ["L", "C", "R"].forEach((position, i) => {
      const index = remaining.findIndex(p => p.position === position);
      if (index >= 0) slots[i] = name(remaining.splice(index, 1)[0]);
    });
    for (const player of remaining) slots[slots.indexOf("")] = name(player);
    return slots;
  };
  const lines = f.groups.map(forwardLine);
  if (lines.length < 4 && f.extra.length) { lines.push(forwardLine(f.extra)); f.extra = []; }
  while (lines.length < 4) lines.push(["", "", ""]);
  return {
    teamName: abbrev, sourceName: "Last game", sourceKind: "last-game", lineupDate: box.gameDate,
    sourceUrl: `https://www.nhl.com/gamecenter/${box.id}`, updatedAt: box.startTimeUTC,
    forwards: lines, defense: d.groups.map(pair => pair.map(name)),
    extraForwards: f.extra.map(name), extraDefense: d.extra.map(name),
    goalies: [...stats.goalies].sort((a: any, b: any) => Number(b.starter) - Number(a.starter)).slice(0, 2).map((p: any) => names.get(p.playerId) || p.name.default),
  };
}
