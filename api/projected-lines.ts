import { NHL_TEAMS } from '../src/teams';
import { parseNhlProjectedLines } from '../src/nhlProjectedLines';
import { reconstructLastGameLines } from '../src/lastGameLines';

export const config = { runtime: 'edge' };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json', 'Cache-Control': status === 200 ? 'public, s-maxage=300' : 'no-store' },
  });
}

export default async function handler(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const team = NHL_TEAMS.find(team => team.abbrev === params.get('team')?.toUpperCase());
  const date = params.get('date') || '';
  if (!team || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))) {
    return json({ error: 'A supported team and YYYY-MM-DD date are required.' }, 400);
  }
  // September begins the next season. The endpoint deliberately checks the
  // article publication day, since this rolling page does not offer an archive.
  const year = Number(date.slice(0, 4)) - (Number(date.slice(5, 7)) < 9 ? 1 : 0);
  const url = `https://www.nhl.com/news/nhl-lineup-projections-${year}-${String(year + 1).slice(-2)}-season`;
  try {
    const response = await fetch(url, {
      headers: { 'Accept': 'text/html', 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(12000),
    });
    if (response.ok) {
      const lines = parseNhlProjectedLines(await response.text(), team.name, date, url);
      return json({...lines, sourceName: 'NHL.com', sourceKind: 'projected'});
    }
  } catch { /* No matching report yet; use the last completed game. */ }

  const getJson = async (url: string) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(10000), headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error('NHL data unavailable.');
    return response.json();
  };
  try {
    let schedule = await getJson(`https://api-web.nhle.com/v1/club-schedule-season/${team.abbrev}/${year}${year + 1}`);
    let games = schedule.games.filter((game: any) => ['OFF', 'FINAL'].includes(game.gameState) && game.gameDate < date);
    if (!games.length) {
      schedule = await getJson(`https://api-web.nhle.com/v1/club-schedule-season/${team.abbrev}/${year - 1}${year}`);
      games = schedule.games.filter((game: any) => ['OFF', 'FINAL'].includes(game.gameState) && game.gameDate < date);
    }
    games.sort((a: any, b: any) => b.startTimeUTC.localeCompare(a.startTimeUTC));
    for (const game of games.slice(0, 2)) {
      try {
        const [box, shifts] = await Promise.all([
          getJson(`https://api-web.nhle.com/v1/gamecenter/${game.id}/boxscore`),
          getJson(`https://api.nhle.com/stats/rest/en/shiftcharts?cayenneExp=gameId=${game.id}`),
        ]);
        return json(reconstructLastGameLines(box, shifts.data, team.abbrev));
      } catch { /* A just-finished game's shifts may not be published yet. */ }
    }
  } catch { /* Keep the editor usable when upstream data is unavailable. */ }
  return json({ error: 'Lines unavailable. Select or type players.' }, 502);
}
