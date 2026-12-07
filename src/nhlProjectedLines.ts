import type { DailyFaceoffLines } from "./types";

export function easternDate(timestamp: string): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) throw new Error("NHL.com did not provide a valid publication date.");
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(date);
}

/** Read the article's JSON-LD, rather than scraping presentation-specific HTML. */
export function parseNhlProjectedLines(html: string, teamName: string, date: string, sourceUrl: string): DailyFaceoffLines {
  let article: { articleBody: string; datePublished: string; dateModified?: string } | undefined;
  const findArticle = (value: any): void => {
    if (!value || typeof value !== "object") return;
    if (typeof value.articleBody === "string" && typeof value.datePublished === "string") article = value;
    if (Array.isArray(value)) value.forEach(findArticle);
    if (Array.isArray(value["@graph"])) value["@graph"].forEach(findArticle);
  };
  for (const match of html.matchAll(/<script\b[^>]*type=["']application\/ld(?:\+|&#x2b;|&#43;)json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { findArticle(JSON.parse(match[1])); } catch { /* Try the next metadata block. */ }
  }
  if (!article) throw new Error("NHL.com article metadata is unavailable. Use player selection or paste lines.");
  const publishedDate = easternDate(article.datePublished);

  const rows = article.articleBody.replace(/(#{2,3})\s+/g, "\n$1 ").split(/\r?\n/)
    .map(row => row.replace(/\\([*\-])/g, "$1").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[*_]/g, "").trim())
    .filter(Boolean);
  const start = rows.findIndex(row => {
    const heading = /^(.*?) projected lineup$/i.exec(row.replace(/^#+\s*/, ""));
    return heading && teamName.toLowerCase().endsWith(heading[1].trim().toLowerCase());
  });
  if (start === -1) throw new Error(`NHL.com has not published a ${teamName} lineup for ${date}. Existing selections were kept.`);
  // The rolling article can include tomorrow's games under a weekday heading.
  // Do not mistake those for today's report simply because the article is dated today.
  let reportDate = publishedDate;
  const weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const publishedDay = new Date(`${publishedDate}T12:00:00Z`).getUTCDay();
  for (const row of rows.slice(0, start)) {
    const heading = /^#+\s*(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)$/i.exec(row);
    if (!heading) continue;
    const offset = (weekdays.indexOf(heading[1].toLowerCase()) - publishedDay + 7) % 7;
    if (offset > 1) throw new Error("NHL.com's report date could not be verified. Existing selections were kept.");
    reportDate = new Date(Date.parse(`${publishedDate}T12:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
  }
  if (reportDate !== date) throw new Error(`NHL.com's ${teamName} report is for ${reportDate}, not ${date}. Existing selections were kept.`);
  const body: string[] = [];
  for (const row of rows.slice(start + 1)) {
    if (/projected lineup|^#+|^(?:scratched|injured|status report|scratches)\b/i.test(row)) break;
    body.push(row);
  }
  const groups = body.map(row => row.split(/\s+[-–—]+\s+/).map(name => name.trim()));
  // Fail closed if editorial formatting changes, rather than importing prose or
  // silently treating a short fourth forward line as a defensive pairing.
  const forwards = groups.slice(0, 4);
  const defense = groups.slice(4, 7);
  const remaining = groups.slice(7);
  const validName = (name: string) => name.length < 100 && /^[\p{L}][\p{L}\p{M} .’'\-]+$/u.test(name);
  if (forwards.length !== 4 || forwards.some((line, index) => line.length !== 3 && !(index === 3 && line.length === 2)) ||
      defense.length !== 3 || defense.some(pair => pair.length !== 2) ||
      (remaining.length !== 2 && remaining.length !== 3) || remaining.some(row => row.length !== 1) ||
      groups.some(row => row.some(name => !validName(name)))) {
    throw new Error("NHL.com's lineup format could not be verified. Existing selections were kept; use paste or select players.");
  }
  return {
    teamName, sourceName: "NHL.com projected lineup", sourceUrl,
    updatedAt: article.dateModified || article.datePublished,
    projectedDate: reportDate, forwards: forwards.map(line => [line[0], line[1], line[2] || ""]), defense,
    goalies: remaining.slice(-2).map(row => row[0]),
    extraDefense: remaining.length === 3 ? [remaining[0][0]] : [],
  };
}
