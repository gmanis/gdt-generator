import { NhlLeagueProvider } from "./leagues";
import { collectRefs, AppRefs } from "./refs";
import { state, emptyRoster } from "./state";
import { renderLineupSlots, parseProjectedLines, applyDailyFaceoffLines, syncLineupUI } from "./lineup";
import { generateThread, saveCurrentTemplate, DEFAULT_TEMPLATES } from "./generate";
import { CacheManager } from "./cache";
import { MOCK_QUOTES } from "./mockData";
import { Quote, NewsItem, LastFiveGamesStats } from "./types";
import { showToast, showLoading, hideLoading, openModal, closeModal } from "./ui";
import { NHL_TEAMS } from "./teams";
import { fetchTweetEmbed, isTweetUrl } from "./tweets";
import { TEMPLATE_PLACEHOLDERS } from "./templates";
import { fetchProjectedLines } from "./projectedLines";
import { resolveStartingGoalie, StartingGoalieInfo } from "./goalieCompare";
import { CITY_TIMEZONES, cityOptionLabel, resolveTimeZoneInput, gameTimesForCities } from "./timezones";

const provider = new NhlLeagueProvider();

// Demo mode always browses this fixed date so the mock schedule resolves.
const DEMO_DATE = "2026-03-10";

function dateForMode(demoMode: boolean): string {
  return demoMode ? DEMO_DATE : new Date().toISOString().split("T")[0];
}

/** ESPN news remains unavailable on this host; lineup import now uses NHL.com. */
function updateFeatureAvailability(refs: AppRefs): void {
  refs.newsFeedCard.style.display = state.demoMode ? "" : "none";
  refs.fetchLinesBtn.disabled = false;
  refs.fetchLinesBtn.textContent = state.demoMode ? "Fetch Demo Lines" : "Refresh Lines";
  refs.fetchLinesBtn.title = "NHL.com projections, or last-game combinations.";
}

// ─── Settings ─────────────────────────────────────────────────────────────────

function loadSettings(refs: AppRefs): void {
  const savedProxy = localStorage.getItem("gtg_settings_cors_proxy");
  refs.corsProxyInput.value = savedProxy ?? "/api/nhl-proxy?url=";

  if (!localStorage.getItem("gtg_settings_templates")) {
    localStorage.setItem("gtg_settings_templates", JSON.stringify(DEFAULT_TEMPLATES));
  }

  const savedStyle = localStorage.getItem("gtg_settings_current_template") ?? "bbcode";
  refs.templateStyleSelect.value = savedStyle;
  loadTemplateForStyle(refs);

  // Demo mode — persisted, off by default
  const savedDemoMode = localStorage.getItem("gtg_settings_demo_mode") === "true";
  refs.demoModeToggle.checked = savedDemoMode;
  state.demoMode = savedDemoMode;

  // Favorite team
  NHL_TEAMS.forEach(t => {
    const opt = document.createElement("option");
    opt.value = t.abbrev;
    opt.textContent = t.name;
    refs.favoriteTeamSelect.appendChild(opt);
  });
  const savedFavorite = localStorage.getItem("gtg_settings_favorite_team") ?? "NYR";
  refs.favoriteTeamSelect.value = savedFavorite;
  state.favoriteTeam = savedFavorite;
}

function loadTemplateForStyle(refs: AppRefs): void {
  const style = refs.templateStyleSelect.value;
  localStorage.setItem("gtg_settings_current_template", style);
  const saved = localStorage.getItem("gtg_settings_templates");
  refs.templateBodyEditor.value = saved
    ? (JSON.parse(saved)[style] ?? DEFAULT_TEMPLATES[style])
    : DEFAULT_TEMPLATES[style];
}

function saveSettings(refs: AppRefs): void {
  localStorage.setItem("gtg_settings_cors_proxy", refs.corsProxyInput.value.trim());
  showToast(refs, "Settings saved!");
  closeModal(refs.settingsModal);
}

function resetTemplate(refs: AppRefs): void {
  const style = refs.templateStyleSelect.value;
  if (!confirm(`Reset the ${style} template to default?`)) return;
  refs.templateBodyEditor.value = DEFAULT_TEMPLATES[style];
  const saved = localStorage.getItem("gtg_settings_templates");
  const templates = saved ? JSON.parse(saved) : {};
  templates[style] = DEFAULT_TEMPLATES[style];
  localStorage.setItem("gtg_settings_templates", JSON.stringify(templates));
  showToast(refs, "Template reset!");
}

/** Renders the {{placeholder}} reference chips; clicking one inserts it at the cursor. */
function renderPlaceholderList(refs: AppRefs): void {
  refs.placeholderList.innerHTML = "";
  TEMPLATE_PLACEHOLDERS.forEach(p => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "placeholder-chip";
    chip.textContent = `{{${p.key}}}`;
    chip.title = p.description;
    chip.addEventListener("click", () => insertPlaceholder(refs, p.key));
    refs.placeholderList.appendChild(chip);
  });
}

function insertPlaceholder(refs: AppRefs, key: string): void {
  const editor = refs.templateBodyEditor;
  const token  = `{{${key}}}`;
  const start  = editor.selectionStart ?? editor.value.length;
  const end    = editor.selectionEnd ?? editor.value.length;

  editor.value = editor.value.slice(0, start) + token + editor.value.slice(end);
  editor.focus();
  editor.selectionStart = editor.selectionEnd = start + token.length;
}

function refreshCacheStats(refs: AppRefs): void {
  const { count, bytes } = CacheManager.getCacheStats();
  refs.cacheStatsText.textContent = `${count} items cached (${(bytes / 1024).toFixed(1)} KB)`;
}

function clearCache(refs: AppRefs): void {
  CacheManager.clear();
  refreshCacheStats(refs);
  showToast(refs, "Cache cleared!");
}

// ─── Team display helpers ─────────────────────────────────────────────────────

function clearGameDetails(refs: AppRefs): void {
  refs.awayTeamName.textContent = "Away Team";
  refs.homeTeamName.textContent = "Home Team";
  refs.awayTeamLogo.style.display = "none";
  refs.homeTeamLogo.style.display = "none";
  refs.awayNewsContainer.innerHTML = `<p class="no-data">No news loaded</p>`;
  refs.homeNewsContainer.innerHTML = `<p class="no-data">No news loaded</p>`;
  refs.awayLastFiveContainer.innerHTML = `<p class="no-data">No stats loaded</p>`;
  refs.homeLastFiveContainer.innerHTML = `<p class="no-data">No stats loaded</p>`;
  refs.startingGoaliesContainer.innerHTML = `<p class="no-data">No stats loaded</p>`;
  refs.awayLineupSlots.innerHTML = "";
  refs.homeLineupSlots.innerHTML = "";
  refs.timezoneTableContainer.innerHTML = `<p class="no-data">Select a game and add cities to compare times</p>`;
}

// ─── Data loading ─────────────────────────────────────────────────────────────

async function loadGamesList(refs: AppRefs): Promise<void> {
  showLoading(refs, "Loading schedule…");
  try {
    state.games = await provider.fetchGames(state.currentDate, state.demoMode);
    refs.gameSelect.innerHTML = "";

    if (state.games.length === 0) {
      const opt = document.createElement("option");
      opt.textContent = "-- No games scheduled --";
      refs.gameSelect.appendChild(opt);
      state.selectedGame = null;
      refs.openImportModalBtn.style.display = "none";
      clearGameDetails(refs);
    } else {
      const favoriteIdx = state.favoriteTeam
        ? state.games.findIndex(g => g.awayTeam.abbrev === state.favoriteTeam || g.homeTeam.abbrev === state.favoriteTeam)
        : -1;
      const selectedIdx = favoriteIdx >= 0 ? favoriteIdx : 0;

      state.games.forEach((game, idx) => {
        const opt = document.createElement("option");
        opt.value = String(game.id);
        opt.textContent = `${game.awayTeam.abbrev} @ ${game.homeTeam.abbrev} (${game.venue})`;
        if (idx === selectedIdx) opt.selected = true;
        refs.gameSelect.appendChild(opt);
      });
      state.selectedGame = state.games[selectedIdx];
      refs.openImportModalBtn.style.display = "block";
      await loadSelectedGameDetails(refs);
    }
  } catch (e) {
    console.error(e);
    showToast(refs, "Error loading schedule!");
  } finally {
    hideLoading(refs);
    refreshCacheStats(refs);
  }
}

/** Apply a date-checked source report without replacing edits made in flight. */
async function fetchAndApplyProjectedLines(
  refs: AppRefs,
  team: "away" | "home",
  teamAbbrev: string,
): Promise<{ fLines: number; dPairs: number; goalies: number }> {
  const gameId = state.selectedGame?.id;
  const lineup = state.lineups[team];
  const before = JSON.stringify(lineup);
  const lines = await fetchProjectedLines(teamAbbrev, state.currentDate, state.demoMode);
  if (state.selectedGame?.id !== gameId || state.lineups[team] !== lineup || JSON.stringify(lineup) !== before) {
    throw new Error("Selections changed while fetching. Existing selections were kept; fetch again to apply the report.");
  }
  const counts = applyDailyFaceoffLines(lines, team, state);
  const container = team === "away" ? refs.awayLineupSlots : refs.homeLineupSlots;
  syncLineupUI(container, state.lineups[team]);
  renderStartingGoalies(refs);
  const reportDate = lines.lineupDate || lines.projectedDate;
  const dateLabel = reportDate ? new Date(`${reportDate}T12:00:00Z`).toLocaleDateString(undefined, {month: "short", day: "numeric"}) : "";
  const message = `${lines.sourceName}${dateLabel ? ` · ${dateLabel}` : ""}`;
  refs.lineupImportStatus.textContent = message;
  const source = container.querySelector<HTMLElement>(".lineup-source");
  if (source) {
    source.replaceChildren();
    source.title = lines.sourceKind === "last-game" ? "Inferred from last game's 5-on-5 shifts. Goalies are from that game." : "Projected lines";
    if (lines.sourceUrl) {
      const link = document.createElement("a");
      link.href = lines.sourceUrl;
      link.textContent = message;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      source.appendChild(link);
    } else source.textContent = message;
  }
  return counts;
}

async function autoFetchProjectedLines(refs: AppRefs, team: "away" | "home", teamAbbrev: string): Promise<void> {
  const lineup = state.lineups[team];
  const before = JSON.stringify(lineup);
  try {
    await fetchAndApplyProjectedLines(refs, team, teamAbbrev);
  } catch (error) {
    if (state.lineups[team] !== lineup || JSON.stringify(lineup) !== before) return;
    const container = team === "away" ? refs.awayLineupSlots : refs.homeLineupSlots;
    const source = container.querySelector<HTMLElement>(".lineup-source");
    if (source) { source.textContent = "Roster"; source.title = "No lines available yet."; }
    console.warn(`Projected lines unavailable for ${teamAbbrev}:`, error);
  }
}

async function loadSelectedGameDetails(refs: AppRefs): Promise<void> {
  if (!state.selectedGame) return;
  const game = state.selectedGame;

  refs.awayTeamName.textContent = `${game.awayTeam.placeName} ${game.awayTeam.commonName}`;
  refs.homeTeamName.textContent = `${game.homeTeam.placeName} ${game.homeTeam.commonName}`;
  refs.awayNewsTitle.textContent = `${game.awayTeam.abbrev} News`;
  refs.homeNewsTitle.textContent = `${game.homeTeam.abbrev} News`;
  refs.awayLastFiveTitle.textContent = game.awayTeam.abbrev;
  refs.homeLastFiveTitle.textContent = game.homeTeam.abbrev;

  const setLogo = (el: HTMLImageElement, url?: string) => {
    el.style.display = url ? "block" : "none";
    if (url) el.src = url;
  };
  setLogo(refs.awayTeamLogo, game.awayTeam.logo);
  setLogo(refs.homeTeamLogo, game.homeTeam.logo);

  renderTimezoneTable(refs);

  try {
    const loadRoster = async (abbrev: string) => {
      try {
        return await provider.fetchTeamRoster(abbrev, state.demoMode);
      } catch (error) {
        console.warn(`Roster unavailable for ${abbrev}:`, error);
        showToast(refs, `${abbrev} roster unavailable. Enter player names manually.`);
        return emptyRoster();
      }
    };
    const [rosterAway, rosterHome] = await Promise.all([
      loadRoster(game.awayTeam.abbrev),
      loadRoster(game.homeTeam.abbrev),
    ]);
    state.rosters.away = rosterAway;
    state.rosters.home = rosterHome;
    renderLineupSlots("away", rosterAway, refs.awayLineupSlots, state, () => renderStartingGoalies(refs));
    renderLineupSlots("home", rosterHome, refs.homeLineupSlots, state, () => renderStartingGoalies(refs));
    renderStartingGoalies(refs);

    // Prefer dated projections, with last-game combinations as a baseline.
    await Promise.all([
      autoFetchProjectedLines(refs, "away", game.awayTeam.abbrev),
      autoFetchProjectedLines(refs, "home", game.homeTeam.abbrev),
    ]);

    state.standings = await provider.fetchStandings(state.demoMode);

    const [statsAway, statsHome] = await Promise.all([
      provider.fetchTeamStats(game.awayTeam.abbrev, state.standings, state.demoMode),
      provider.fetchTeamStats(game.homeTeam.abbrev, state.standings, state.demoMode),
    ]);
    state.stats.away = statsAway;
    state.stats.home = statsHome;

    // Best-effort: pulls each roster player's landing page, so this is the
    // slowest fetch in this flow. A failure here shouldn't block the rest of
    // game setup, so it gets its own try/catch rather than joining the block above.
    try {
      showLoading(refs, "Loading last 5 game stats…");
      const [lastFiveAway, lastFiveHome] = await Promise.all([
        provider.fetchLastFiveGamesStats(game.awayTeam.abbrev, rosterAway, state.demoMode),
        provider.fetchLastFiveGamesStats(game.homeTeam.abbrev, rosterHome, state.demoMode),
      ]);
      state.lastFive.away = lastFiveAway;
      state.lastFive.home = lastFiveHome;
      renderLastFive(refs, "away", lastFiveAway);
      renderLastFive(refs, "home", lastFiveHome);
      renderStartingGoalies(refs);
    } catch (e) {
      console.warn("fetchLastFiveGamesStats failed:", e);
    }

    // Same story as DailyFaceoff above — ESPN blocks this deployment's
    // requests, and the News Feed card is hidden outside demo mode anyway.
    if (state.demoMode) {
      const [newsAway, newsHome] = await Promise.all([
        provider.fetchTeamNews(game.awayTeam.abbrev, state.demoMode),
        provider.fetchTeamNews(game.homeTeam.abbrev, state.demoMode),
      ]);
      renderNews(refs, "away", newsAway);
      renderNews(refs, "home", newsHome);
    }
  } catch (e) {
    console.error("Error loading game details:", e);
    showToast(refs, "Failed loading rosters or standings!");
  }
}

// ─── News ─────────────────────────────────────────────────────────────────────

function renderNews(refs: AppRefs, team: "away" | "home", news: NewsItem[]): void {
  const container = team === "away" ? refs.awayNewsContainer : refs.homeNewsContainer;
  container.innerHTML = "";

  if (news.length === 0) {
    container.innerHTML = `<p class="no-data">No news found</p>`;
    return;
  }

  news.forEach(item => {
    const card = document.createElement("div");
    card.className = "news-item";

    const h4 = document.createElement("h4");
    h4.textContent = item.headline;
    card.appendChild(h4);

    const p = document.createElement("p");
    p.textContent = item.description ?? "No summary available.";
    card.appendChild(p);

    card.addEventListener("click", () => {
      refs.quoteAuthorInput.value = item.byline ?? "ESPN News";
      refs.quoteTextInput.value   = item.description ?? item.headline;
      showToast(refs, "Copied to Quote Creator!");
      refs.quoteAuthorInput.scrollIntoView({ behavior: "smooth" });
    });

    container.appendChild(card);
  });
}

// ─── Last 5 games stats ───────────────────────────────────────────────────────

function buildStatTable(caption: string, headers: string[], rows: string[][]): HTMLTableElement {
  const table = document.createElement("table");
  table.className = "stat-table";

  const cap = document.createElement("caption");
  cap.textContent = caption;
  table.appendChild(cap);

  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  headers.forEach(h => {
    const th = document.createElement("th");
    th.textContent = h;
    headRow.appendChild(th);
  });
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");
  rows.forEach(row => {
    const tr = document.createElement("tr");
    row.forEach(cell => {
      const td = document.createElement("td");
      td.textContent = cell;
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);

  return table;
}

function renderLastFive(refs: AppRefs, team: "away" | "home", data: LastFiveGamesStats): void {
  const container = team === "away" ? refs.awayLastFiveContainer : refs.homeLastFiveContainer;
  container.innerHTML = "";

  if (data.skaters.length === 0) {
    container.innerHTML = `<p class="no-data">No stats found</p>`;
    return;
  }

  container.appendChild(buildStatTable(
    "Top Skaters (Last 5 Games)",
    ["Player", "GP", "G", "A", "PTS"],
    data.skaters.map(p => [p.name, String(p.gamesPlayed), String(p.goals), String(p.assists), String(p.points)]),
  ));
}

// ─── Starting goalie comparison ───────────────────────────────────────────────

function buildGoalieProfile(g: StartingGoalieInfo): HTMLDivElement {
  const box = document.createElement("div");
  box.className = "goalie-profile";

  if (g.headshot) {
    const img = document.createElement("img");
    img.className = "goalie-photo";
    img.src = g.headshot;
    img.alt = g.name;
    box.appendChild(img);
  } else {
    const placeholder = document.createElement("div");
    placeholder.className = "goalie-photo goalie-photo-placeholder";
    box.appendChild(placeholder);
  }

  const name = document.createElement("div");
  name.className = "goalie-name";
  name.textContent = g.name || "TBD";
  box.appendChild(name);

  const statLine = document.createElement("div");
  statLine.className = "goalie-stat-line";
  statLine.textContent = g.stats
    ? `${g.stats.gamesPlayed} GP, ${g.stats.wins}-${g.stats.losses}-${g.stats.otLosses}, ${g.stats.goalsAgainstAvg.toFixed(2)} GAA, ${g.stats.savePct.toFixed(3).replace(/^0/, "")} SV%`
    : "No season stats available";
  box.appendChild(statLine);

  const backup = document.createElement("div");
  backup.className = "goalie-backup";
  backup.textContent = `Backup: ${g.backupName || "TBD"}`;
  box.appendChild(backup);

  return box;
}

/** Re-renders the starter-vs-starter comparison from whatever's currently in state — called on initial load, on every goalie dropdown change, and once last-5 stats resolve. */
function renderStartingGoalies(refs: AppRefs): void {
  if (!state.selectedGame) return;

  const awayGoalie = resolveStartingGoalie(state.lineups.away.goalies, state.rosters.away, state.lastFive.away?.goalies ?? []);
  const homeGoalie = resolveStartingGoalie(state.lineups.home.goalies, state.rosters.home, state.lastFive.home?.goalies ?? []);

  refs.startingGoaliesContainer.innerHTML = "";
  refs.startingGoaliesContainer.appendChild(buildGoalieProfile(awayGoalie));

  const vs = document.createElement("div");
  vs.className = "goalie-vs";
  vs.textContent = "VS";
  refs.startingGoaliesContainer.appendChild(vs);

  refs.startingGoaliesContainer.appendChild(buildGoalieProfile(homeGoalie));
}

// ─── Timezone translator ──────────────────────────────────────────────────────

/** Refills the searchable datalist with whatever hasn't already been selected. */
function populateTimezoneCityOptions(refs: AppRefs): void {
  refs.timezoneCityOptions.innerHTML = "";
  CITY_TIMEZONES
    .filter(c => !state.timezoneCities.includes(c.timeZone))
    .forEach(c => {
      const opt = document.createElement("option");
      opt.value = cityOptionLabel(c);
      refs.timezoneCityOptions.appendChild(opt);
    });
}

/** Loads persisted city selections, migrating any pre-tz-database saves (which stored a plain city name) to zone ids. */
function loadTimezoneCities(): void {
  const saved: string[] = JSON.parse(localStorage.getItem("gtg_timezone_cities") ?? "[]");
  state.timezoneCities = saved
    .map(v => CITY_TIMEZONES.find(c => c.timeZone === v || c.name === v)?.timeZone)
    .filter((id): id is string => !!id);
}

function saveTimezoneCities(): void {
  localStorage.setItem("gtg_timezone_cities", JSON.stringify(state.timezoneCities));
}

function addTimezoneCity(refs: AppRefs): void {
  const zoneId = resolveTimeZoneInput(refs.timezoneCitySearch.value);
  if (!zoneId) { showToast(refs, "Type a city or timezone and pick a match from the list."); return; }
  if (state.timezoneCities.includes(zoneId)) { showToast(refs, "Already added!"); return; }

  state.timezoneCities.push(zoneId);
  saveTimezoneCities();
  refs.timezoneCitySearch.value = "";
  populateTimezoneCityOptions(refs);
  renderTimezoneCities(refs);
  renderTimezoneTable(refs);
}

function removeTimezoneCity(refs: AppRefs, zoneId: string): void {
  state.timezoneCities = state.timezoneCities.filter(c => c !== zoneId);
  saveTimezoneCities();
  populateTimezoneCityOptions(refs);
  renderTimezoneCities(refs);
  renderTimezoneTable(refs);
}

function renderTimezoneCities(refs: AppRefs): void {
  refs.timezoneCitiesContainer.innerHTML = "";

  if (state.timezoneCities.length === 0) {
    refs.timezoneCitiesContainer.innerHTML = `<p class="no-data" style="text-align:center">No cities added</p>`;
    return;
  }

  state.timezoneCities.forEach(zoneId => {
    const city = CITY_TIMEZONES.find(c => c.timeZone === zoneId);

    const item = document.createElement("div");
    item.className = "quote-item";

    const body = document.createElement("div");
    body.className = "quote-content";
    body.textContent = city?.name ?? zoneId;

    const del = document.createElement("button");
    del.className = "delete-quote-btn";
    del.innerHTML = "&times;";
    del.title = "Remove City";
    del.addEventListener("click", () => removeTimezoneCity(refs, zoneId));

    item.appendChild(body);
    item.appendChild(del);
    refs.timezoneCitiesContainer.appendChild(item);
  });
}

/** Rebuilds the horizontal "game time by city" table from the selected game and cities. */
function renderTimezoneTable(refs: AppRefs): void {
  const game = state.selectedGame;
  refs.timezoneTableContainer.innerHTML = "";

  if (!game) {
    refs.timezoneTableContainer.innerHTML = `<p class="no-data">Select a game and add cities to compare times</p>`;
    return;
  }
  if (state.timezoneCities.length === 0) {
    refs.timezoneTableContainer.innerHTML = `<p class="no-data">Add a city above to compare game times</p>`;
    return;
  }

  const entries = gameTimesForCities(game.startTimeUTC, state.timezoneCities);
  refs.timezoneTableContainer.appendChild(buildStatTable(
    "Game Time by City",
    entries.map(e => e.name),
    [entries.map(e => e.time)],
  ));
}

// ─── Quotes ───────────────────────────────────────────────────────────────────

function loadQuotes(refs: AppRefs): void {
  state.quotes = state.demoMode
    ? [...MOCK_QUOTES]
    : JSON.parse(localStorage.getItem("gtg_quotes") ?? "[]");
  renderQuotesList(refs);
}

function saveQuotes(): void {
  localStorage.setItem("gtg_quotes", JSON.stringify(state.quotes));
}

function addQuote(refs: AppRefs): void {
  const author = refs.quoteAuthorInput.value.trim();
  const text   = refs.quoteTextInput.value.trim();
  if (!author || !text) { showToast(refs, "Fill in both Author and Quote fields!"); return; }

  const quote: Quote = {
    id:         crypto.randomUUID(),
    author,
    role:       "",
    text,
    teamAbbrev: state.selectedGame?.awayTeam.abbrev ?? "",
  };
  state.quotes.push(quote);
  saveQuotes();
  renderQuotesList(refs);
  refs.quoteTextInput.value = "";
  showToast(refs, "Quote added!");
}

function deleteQuote(refs: AppRefs, id: string): void {
  state.quotes = state.quotes.filter(q => q.id !== id);
  saveQuotes();
  renderQuotesList(refs);
  showToast(refs, "Quote deleted!");
}

function renderQuotesList(refs: AppRefs): void {
  refs.quotesListContainer.innerHTML = "";

  if (state.quotes.length === 0) {
    refs.quotesListContainer.innerHTML = `<p class="no-data" style="text-align:center">No quotes yet</p>`;
    return;
  }

  state.quotes.forEach(q => {
    const item = document.createElement("div");
    item.className = "quote-item";

    const body = document.createElement("div");
    body.className = "quote-content";
    body.textContent = `"${q.text}"`;

    const cite = document.createElement("cite");
    cite.textContent = `— ${q.author}${q.teamAbbrev ? ` (${q.teamAbbrev})` : ""}`;
    body.appendChild(cite);

    const del = document.createElement("button");
    del.className = "delete-quote-btn";
    del.innerHTML = "&times;";
    del.title = "Delete Quote";
    del.addEventListener("click", () => deleteQuote(refs, q.id));

    item.appendChild(body);
    item.appendChild(del);
    refs.quotesListContainer.appendChild(item);
  });
}

// ─── Media Tweets ─────────────────────────────────────────────────────────────

function loadTweets(): void {
  state.selectedTweets = JSON.parse(localStorage.getItem("gtg_tweets") ?? "[]");
}

function saveTweets(): void {
  localStorage.setItem("gtg_tweets", JSON.stringify(state.selectedTweets));
}

async function addTweet(refs: AppRefs, url: string): Promise<void> {
  if (state.selectedTweets.some(t => t.url === url)) { showToast(refs, "Already added!"); return; }

  showLoading(refs, "Fetching tweet…");
  try {
    const embed = await fetchTweetEmbed(url, state.demoMode);
    state.selectedTweets.push(embed);
    saveTweets();
    renderSelectedTweets(refs);
    showToast(refs, "Tweet added!");
  } catch (e) {
    console.error("fetchTweetEmbed error:", e);
    showToast(refs, "Couldn't fetch that tweet — check the URL.");
  } finally {
    hideLoading(refs);
  }
}

function removeTweet(refs: AppRefs, url: string): void {
  state.selectedTweets = state.selectedTweets.filter(t => t.url !== url);
  saveTweets();
  renderSelectedTweets(refs);
  showToast(refs, "Tweet removed!");
}

function renderSelectedTweets(refs: AppRefs): void {
  refs.selectedTweetsContainer.innerHTML = "";

  if (state.selectedTweets.length === 0) {
    refs.selectedTweetsContainer.innerHTML = `<p class="no-data" style="text-align:center">No tweets selected</p>`;
    return;
  }

  state.selectedTweets.forEach(t => {
    const item = document.createElement("div");
    item.className = "quote-item";

    const body = document.createElement("div");
    body.className = "quote-content";
    body.textContent = `"${t.text}"`;

    const cite = document.createElement("cite");
    cite.textContent = `— ${t.authorName}`;
    body.appendChild(cite);

    const del = document.createElement("button");
    del.className = "delete-quote-btn";
    del.innerHTML = "&times;";
    del.title = "Remove Tweet";
    del.addEventListener("click", () => removeTweet(refs, t.url));

    item.appendChild(body);
    item.appendChild(del);
    refs.selectedTweetsContainer.appendChild(item);
  });
}

// ─── App bootstrap ────────────────────────────────────────────────────────────

function init(): void {
  const refs = collectRefs();

  // Settings (loadSettings sets state.demoMode/state.favoriteTeam from localStorage)
  loadSettings(refs);
  refreshCacheStats(refs);
  renderPlaceholderList(refs);
  updateFeatureAvailability(refs);

  // Initial date depends on the persisted demo-mode setting
  const initialDate = dateForMode(state.demoMode);
  refs.datePicker.value = initialDate;
  state.currentDate     = initialDate;

  // Load quotes and previously-selected tweets
  loadQuotes(refs);
  loadTweets();
  renderSelectedTweets(refs);

  // Timezone translator
  loadTimezoneCities();
  populateTimezoneCityOptions(refs);
  renderTimezoneCities(refs);

  // ── Event listeners ──────────────────────────────────────────────────────

  // Demo mode (in Settings)
  refs.demoModeToggle.addEventListener("change", async () => {
    state.demoMode = refs.demoModeToggle.checked;
    localStorage.setItem("gtg_settings_demo_mode", String(state.demoMode));
    updateFeatureAvailability(refs);
    const date = dateForMode(state.demoMode);
    refs.datePicker.value = date;
    state.currentDate     = date;
    loadQuotes(refs);
    await loadGamesList(refs);
  });

  // Favorite team (in Settings)
  refs.favoriteTeamSelect.addEventListener("change", () => {
    state.favoriteTeam = refs.favoriteTeamSelect.value;
    localStorage.setItem("gtg_settings_favorite_team", state.favoriteTeam);
  });

  // Date picker
  refs.datePicker.addEventListener("change", async () => {
    state.currentDate = refs.datePicker.value;
    await loadGamesList(refs);
  });

  // Game selector
  refs.gameSelect.addEventListener("change", async () => {
    const id   = parseInt(refs.gameSelect.value, 10);
    const game = state.games.find(g => g.id === id);
    if (!game) return;
    state.selectedGame = game;
    showLoading(refs, "Loading game data…");
    try { await loadSelectedGameDetails(refs); }
    finally { hideLoading(refs); }
  });

  // Modals
  refs.openSettingsBtn.addEventListener("click",   () => openModal(refs.settingsModal));
  refs.closeSettingsModal.addEventListener("click",() => closeModal(refs.settingsModal));
  refs.openImportModalBtn.addEventListener("click",() => {
    refs.lineupImportStatus.textContent = "";
    openModal(refs.importModal);
  });
  refs.closeImportModal.addEventListener("click",  () => closeModal(refs.importModal));

  // Settings actions
  refs.saveSettingsBtn.addEventListener("click", () => saveSettings(refs));
  refs.clearCacheBtn.addEventListener("click",   () => clearCache(refs));

  // Template
  refs.templateStyleSelect.addEventListener("change", () => loadTemplateForStyle(refs));
  refs.resetTemplateBtn.addEventListener("click",     () => resetTemplate(refs));
  refs.saveTemplateBtn.addEventListener("click",      () => {
    saveCurrentTemplate(refs);
    showToast(refs, "Template saved!");
  });

  // Scratches
  refs.awayScratchesInput.addEventListener("input", e => {
    state.lineups.away.scratches = (e.target as HTMLInputElement).value
      .split(",").map(s => s.trim()).filter(Boolean);
  });
  refs.homeScratchesInput.addEventListener("input", e => {
    state.lineups.home.scratches = (e.target as HTMLInputElement).value
      .split(",").map(s => s.trim()).filter(Boolean);
  });

  // Quotes
  refs.addQuoteBtn.addEventListener("click", () => addQuote(refs));

  // Timezone translator
  refs.addTimezoneCityBtn.addEventListener("click", () => addTimezoneCity(refs));
  refs.timezoneCitySearch.addEventListener("keydown", e => {
    if (e.key === "Enter") addTimezoneCity(refs);
  });

  // Media tweets
  refs.addTweetUrlBtn.addEventListener("click", () => {
    const url = refs.tweetUrlInput.value.trim();
    if (!url) { showToast(refs, "Paste a tweet URL first!"); return; }
    if (!isTweetUrl(url)) { showToast(refs, "That doesn't look like a tweet URL."); return; }
    addTweet(refs, url);
    refs.tweetUrlInput.value = "";
  });

  // Lineup paste import
  refs.parseLineupBtn.addEventListener("click", () => {
    const rawText = refs.quickPasteTextarea.value.trim();
    const team    = refs.importTeamSelect.value as "away" | "home";
    if (!rawText) { showToast(refs, "Paste projected lines first!"); return; }

    const { fLines, dPairs, goalies } = parseProjectedLines(rawText, team, state);
    const container = team === "away" ? refs.awayLineupSlots : refs.homeLineupSlots;
    syncLineupUI(container, state.lineups[team]);
    renderStartingGoalies(refs);
    showToast(refs, `Imported ${fLines} F lines, ${dPairs} D pairs, ${goalies} goalies!`);
    closeModal(refs.importModal);
  });

  // Lineup fetch from NHL.com (demo data in Demo Mode)
  refs.fetchLinesBtn.addEventListener("click", async () => {
    const team = refs.importTeamSelect.value as "away" | "home";
    const teamAbbrev = team === "away" ? state.selectedGame?.awayTeam.abbrev : state.selectedGame?.homeTeam.abbrev;
    if (!teamAbbrev) { showToast(refs, "Select a game first!"); return; }

    refs.lineupImportStatus.textContent = "Fetching…";
    try {
      const { fLines, dPairs, goalies } = await fetchAndApplyProjectedLines(refs, team, teamAbbrev);
      showToast(refs, `Fetched ${fLines} F lines, ${dPairs} D pairs, ${goalies} goalies!`);
      closeModal(refs.importModal);
    } catch (e) {
      console.error("fetchProjectedLines error:", e);
      refs.lineupImportStatus.textContent = "Lines unavailable.";
      refs.lineupImportStatus.title = (e as Error).message;
    }
  });

  // Generate + copy
  refs.generateThreadBtn.addEventListener("click",  () => generateThread(refs, state));
  refs.copyToClipboardBtn.addEventListener("click", () => {
    const text = refs.outputContainer.textContent ?? "";
    if (!text) { showToast(refs, "Generate a thread first!"); return; }
    navigator.clipboard.writeText(text)
      .then(() => showToast(refs, "Copied to clipboard!"))
      .catch(() => showToast(refs, "Copy failed — copy manually from the box."));
  });

  // Tab switcher
  document.querySelectorAll<HTMLButtonElement>(".tab-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      const tab = btn.getAttribute("data-tab") ?? "editor";
      document.querySelectorAll<HTMLElement>(".tab-content").forEach(el => {
        el.style.display = "none";
      });
      const panel = document.getElementById(`tabContent_${tab}`);
      if (panel) panel.style.display = tab === "editor" ? "flex" : "block";
    });
  });

  // Kick off initial data load
  loadGamesList(refs);
}

window.addEventListener("DOMContentLoaded", init);
