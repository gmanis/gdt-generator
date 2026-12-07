import { NHL_TEAMS } from '../src/teams';
import { parseNhlProjectedLines } from '../src/nhlProjectedLines';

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
    if (!response.ok) return json({ error: `NHL.com returned ${response.status}. Existing selections were kept.` }, 502);
    return json(parseNhlProjectedLines(await response.text(), team.name, date, url));
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : 'NHL.com lineup import failed.' }, 502);
  }
}
