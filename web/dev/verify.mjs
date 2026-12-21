/**
 * End-to-end verification of the Project Apex web app.
 * Spawns the mock OpenF1 server, drives the app in headless Chromium via
 * Playwright, and asserts the replay, team-radio, demo, settings and mobile
 * paths all work. Exits non-zero on any failure.
 *
 *   npm install playwright && npx playwright install chromium   (once)
 *   node web/dev/verify.mjs
 *
 * Env:
 *   CHROMIUM  path to a Chromium binary (skips Playwright's managed browser)
 *   SHOT_DIR  where to write screenshots (default: OS temp dir)
 */
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const PORT = 8199;
const BASE = `http://localhost:${PORT}`;
const SHOT = process.env.SHOT_DIR || mkdtempSync(join(tmpdir(), "apex-verify-"));
const failures = [];
const pageErrors = [];
const mock = async path => (await fetch(BASE + path)).json();   // mock broker state + failure injection
let page;
const tab = async name => { await page.click(`#tabs [data-tab="${name}"]`); await page.waitForTimeout(250); };
const check = (name, cond, detail = "") => {
  console.log(`${cond ? "  ok " : "FAIL "} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failures.push(name);
};

/* ---- mock server ---- */
const server = spawn(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), "mock-openf1.js"), String(PORT)], { stdio: "pipe" });
await new Promise((resolve, reject) => {
  server.stdout.on("data", d => { if (String(d).includes("static server")) resolve(); });
  server.on("exit", c => reject(new Error("mock server exited " + c)));
  setTimeout(() => reject(new Error("mock server didn't start")), 8000);
});

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM || undefined,
  args: ["--autoplay-policy=no-user-gesture-required"],
});

try {
  page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  page.on("console", m => { if (m.type() === "error") pageErrors.push("console: " + m.text()); });
  page.on("pageerror", e => pageErrors.push("pageerror: " + e.message));

  // Seed a fake key (so Claude features activate) and a legacy velocity.* value
  // (so we can assert the one-time key migration). Stub the Anthropic API with
  // a canned SSE stream — CI exercises the real streaming render path, no key needed.
  await page.addInitScript(() => {
    localStorage.setItem("apex.anthropicKey", "sk-test-not-real");
    localStorage.setItem("apex.pollSec", "3");   // fast polls so the live-mode section stays quick
    if (!localStorage.getItem("apex.model")) localStorage.setItem("velocity.model", "claude-test-model");
  });
  const sse = [
    `data: {"type":"message_start","message":{"model":"claude-test-model"}}`,
    `data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"- **Undercut watch**: NOR is inside "}}`,
    `data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"the pit-loss window behind VER."}}`,
    `data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}`,
    `data: {"type":"message_stop"}`,
    "",
  ].join("\n\n");
  // structured (insight) requests get JSON back, streamed in two pieces like the real API
  const stub = { insights: null };
  const jsonSSE = obj => {
    const txt = JSON.stringify(obj), cut = Math.floor(txt.length / 2);
    return [
      `data: {"type":"message_start","message":{"model":"claude-test-model"}}`,
      ...[txt.slice(0, cut), txt.slice(cut)].map(t => `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: t } })}`),
      `data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}`, `data: {"type":"message_stop"}`, "",
    ].join("\n\n");
  };
  const none = { kind: "none", driver: "", other: "", lap: 0 };
  const defaultInsights = () => ({ insights: [
    { claim: "NOR's real race is against the clock, not VER", evidence: "0.5s/lap quicker over 3 clean laps; 1.8s gap → inside 1s by L9",
      so_what: "Expect the lead to change before the stops", confidence: "high", drivers: ["NOR", "VER"],
      prediction: { kind: "ahead_by_lap", driver: "NOR", other: "VER", lap: 9 } },
    { claim: "VER keeps track position through the stops", evidence: "pit now rejoins P2, 3.1s clear of LEC", so_what: "A wrong call on purpose",
      confidence: "low", drivers: ["VER"], prediction: { kind: "ahead_by_lap", driver: "VER", other: "NOR", lap: 11 } },
  ] });
  const claudeCalls = [];   // every request the app sends to the (stubbed) Anthropic API
  const claudeStub = async (route, calls = claudeCalls) => {
    const req = route.request();
    let body = {};
    try { body = JSON.parse(req.postData() || "{}"); } catch {}
    calls.push({ headers: req.headers(), body });
    if (body.output_config?.format) return route.fulfill({ status: 200, contentType: "text/event-stream", body: jsonSSE(stub.insights || defaultInsights()) });
    return route.fulfill({ status: 200, contentType: "text/event-stream", body: sse });
  };
  await page.route("**/api.anthropic.com/**", route => claudeStub(route));

  /* ---- 1. replay path against the mock OpenF1 API ---- */
  await page.goto(`${BASE}/index.html?api=${BASE}/v1`);
  await page.waitForTimeout(3000);

  check("replay: mode chip = REPLAY", (await page.textContent("#chipMode")).trim() === "REPLAY");
  check("replay: 6 drivers on the board", await page.locator("#board tbody tr").count() === 6);
  check("replay: replay bar shown", await page.isVisible("#replaybar"));
  check("tabs: Timing is the default view", await page.getAttribute('#tabs [data-tab="timing"]', "aria-selected") === "true"
    && await page.isVisible("#boardCard") && !(await page.isVisible("#traceCard")));
  check("story: finished race names the winner", /wins/.test(await page.textContent("#storyTitle")), await page.textContent("#storyTitle"));
  await tab("track");
  check("replay: race trace shown", await page.isVisible("#traceCard"));
  check("tabs: Track hides the tower", !(await page.isVisible("#boardCard")));
  check("tabs: story line stays on Timing", !(await page.isVisible("#storyCard")));
  check("ribbon: hidden after the chequered flag", !(await page.isVisible("#ribbonCard")));
  await tab("strategy");
  check("pit wall: closed after the flag", /chequered/.test(await page.textContent("#pwEmpty")) && !(await page.isVisible("#pwBody")));
  await tab("timing");
  const wx = await page.isVisible("#chipWx") ? await page.textContent("#chipWx") : "";
  check("replay: weather chip populated", /Track \d+°/.test(wx), wx.trim());

  /* team radio: rows render, playback toggles, resets when the clip ends */
  check("radio: card visible", await page.isVisible("#radioCard"));
  const radioRows = await page.locator("#radioList .radio-row").count();
  check("radio: rows rendered", radioRows > 0, `${radioRows} rows`);
  await page.locator("#radioList .radio-play[data-url]").first().click();
  await page.waitForTimeout(400);
  check("radio: clip playing after click", await page.locator("#radioList .radio-row.playing").count() === 1);
  await page.waitForTimeout(900);              // beep is 0.7 s
  check("radio: playback resets when clip ends", await page.locator("#radioList .radio-row.playing").count() === 0);

  /* driver focus */
  await page.locator("#board tbody tr").nth(1).click();
  await page.waitForTimeout(300);
  check("focus: row selected on click", await page.locator("#board tbody tr.sel").count() === 1);
  await page.screenshot({ path: `${SHOT}/replay-focus.png`, fullPage: true });
  await page.locator("#board tbody tr").nth(1).click();

  /* head to head: default pair, chart, lap table, manual pick */
  await tab("track");
  check("h2h: card visible", await page.isVisible("#h2hCard"));
  const pairA = await page.inputValue("#h2hA"), pairB = await page.inputValue("#h2hB");
  check("h2h: default pair populated", pairA !== "" && pairB !== "" && pairA !== pairB, `${pairA} vs ${pairB}`);
  check("h2h: lap-delta rows", await page.locator("#h2hLaps tbody tr").count() >= 3);
  const lit = await page.evaluate(() => {
    const cv = document.querySelector("#h2h");
    const d = cv.getContext("2d").getImageData(0, 0, cv.width, cv.height).data;
    let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
    return n;
  });
  check("h2h: chart painted", lit > 1000, `${lit} px`);
  await page.selectOption("#h2hB", { index: 5 });
  await page.waitForTimeout(300);
  check("h2h: manual pick sticks", await page.inputValue("#h2hB") !== pairB);

  await tab("timing");
  /* rendering: nothing rebuilt when nothing changed; rows updated in place when it did */
  const churn = await page.evaluate(async () => {
    const tbody = document.querySelector("#board tbody");
    const second = tbody.children[1];
    let mutations = 0;
    const mo = new MutationObserver(list => { mutations += list.length; });
    mo.observe(tbody, { childList: true, subtree: true, characterData: true, attributes: true });
    const draws0 = trace.draws;
    for (let i = 0; i < 5; i++) render();
    await new Promise(r => setTimeout(r, 0));
    const idle = mutations, idleDraws = trace.draws - draws0;
    // fresh data for P2: its row element must survive (a tap landing mid-update still counts)
    const n = +second.dataset.n;
    ingest({ intervals: [{ driver_number: n, gap_to_leader: 9.999, interval: 0.123, date: new Date().toISOString() }] });
    render();
    await new Promise(r => setTimeout(r, 0));
    mo.disconnect();
    return { idle, idleDraws, kept: second.isConnected && tbody.children[1] === second, updated: second.textContent.includes("+0.123") };
  });
  check("render: no DOM changes when nothing changed", churn.idle === 0, `${churn.idle} mutations`);
  check("render: race trace not redrawn when nothing changed", churn.idleDraws === 0, `${churn.idleDraws} redraws`);
  check("render: rows updated in place, not replaced", churn.kept && churn.updated);

  /* scrubbing */
  const lapBefore = await page.textContent("#chipLap").catch(() => "");
  await page.locator("#scrub").evaluate(el => { el.value = 600; el.dispatchEvent(new Event("input")); });
  await page.waitForTimeout(600);
  const lapAfter = await page.textContent("#chipLap").catch(() => "");
  check("replay: scrub changes lap chip", lapAfter !== lapBefore, `${lapBefore.trim()} → ${lapAfter.trim()}`);

  /* unwrapped lap: every car placed around the lap, in race order behind the leader */
  const rib = await page.evaluate(() => ribbon.layout.map(d => ({ pos: d.pos, frac: d.frac })));
  check("ribbon: shown mid-race with the whole field", await page.isVisible("#ribbonCard") && rib.length === 6, `${rib.length} cars`);
  const lead = rib.find(d => d.pos === 1)?.frac ?? 0;
  const back = rib.sort((a, b) => a.pos - b.pos).map(d => (((lead - d.frac) % 1) + 1) % 1);
  check("ribbon: field laid out in race order behind the leader",
    back.every((v, i) => i === 0 || v >= back[i - 1] - 1e-9), back.map(v => v.toFixed(3)).join(" "));
  const still = await page.evaluate(async () => {
    const a = ribbon.layout.map(d => d.frac).join();
    await new Promise(r => setTimeout(r, 400)); render();
    return a === ribbon.layout.map(d => d.frac).join();
  });
  check("ribbon: still while replay is paused", still);
  const ring = await page.evaluate(() => {
    const { cx, cy, R } = ribbon.geo;
    const ds = ribbon.hits.map(h => Math.hypot(h.x - cx, h.y - cy) - R);
    const lead = ribbon.layout.find(d => d.pos === 1), hit = ribbon.hits.find(h => h.n === lead.n);
    // clockwise from 12 o'clock: the angle measured from the top, going right, is frac × 360°
    const a = ((Math.atan2(hit.x - cx, -(hit.y - cy)) / (Math.PI * 2)) + 1) % 1;
    return { off: Math.max(...ds.map(Math.abs)), a, frac: lead.frac, labels: ribbon.labels.length, n: ribbon.hits.length };
  });
  check("lap ring: every car sits on the circle", ring.off < 0.5, ring.off.toFixed(2));
  check("lap ring: clockwise from start/finish at the top", Math.abs(ring.a - ring.frac) < 0.002, `${ring.a.toFixed(3)} vs ${ring.frac.toFixed(3)}`);
  check("lap ring: wide screen labels the whole small field", ring.labels === ring.n, `${ring.labels}/${ring.n}`);
  const side = (await page.textContent("#lapSide")).replace(/\s+/g, " ");
  check("lap ring: side panel says who's racing whom", await page.isVisible("#lapSide") && /leads by \d+\.\ds/.test(side), side.slice(0, 100));

  /* race trace: plotted from line-crossing times — lap 1 included even though
     it has no lap time (as in real OpenF1 data); replay never shows a lap time
     before the lap is finished */
  const tr = await page.evaluate(() => ({ lapMin: trace.data?.lapMin, lapMax: trace.data?.lapMax }));
  check("trace: lap 1 plotted despite no lap-1 time", tr.lapMin === 1, `laps ${tr.lapMin}–${tr.lapMax}`);
  const leaks = await page.evaluate(() => {
    let n = 0;
    for (const m of S.laps.values()) for (const r of m.values())
      if (num(r.lap_duration) && Date.parse(r.date_start) + r.lap_duration * 1000 > S.replay.t + 1) n++;
    return n;
  });
  check("replay: no lap time shown before the lap ends", leaks === 0, `${leaks} early`);

  /* the story right now: one line under the ribbon */
  const story = (await page.textContent("#storyTitle")) + " — " + (await page.textContent("#storyDesc"));
  check("story: mid-race headline shown", await page.isVisible("#storyCard") && /Battle|closing|leads/.test(story), story);

  /* tower: round tyre badges, interval highlighted inside a second */
  check("tower: round tyre badge per car", await page.locator("#board tbody .tyre").count() === 6);
  check("tower: field count shown", (await page.textContent("#fieldCount")).trim() === "6 cars");

  /* strategy panel appears mid-race (hidden after the chequered flag) */
  await tab("strategy");
  check("strategy: card visible mid-race", await page.isVisible("#stratCard"));

  /* pit wall: one car's numbers, gap chart, pit-now rejoin, every car's stints */
  check("pit wall: shown mid-race", await page.isVisible("#pwBody"));
  check("pit wall: three numbers", await page.locator("#pwKpis .kpi").count() === 3);
  check("pit wall: watches P2 by default", (await page.locator("#pwCar option:checked").textContent()).startsWith("P2"));
  const rejoin = (await page.textContent("#pwPit")).replace(/\s+/g, " ");
  check("pit wall: pit-now rejoin projected", /P2 P\d+/.test(rejoin) && /assumes a \d+ s stop/.test(rejoin), rejoin.slice(0, 90));
  check("pit wall: a stint bar row per car", await page.locator("#pwStints .stint-row").count() === 6);
  check("pit wall: stint bars drawn", await page.locator("#pwStints .stint-track i").count() >= 6);
  check("pit wall: gap chart drawn", await page.locator("#pwChart polyline").count() === 1);
  await page.selectOption("#pwCar", { index: 3 });
  await page.waitForTimeout(250);
  const picked = await page.evaluate(() => ({ focus: S.focus, sel: document.querySelector("#pwCar").value, row: document.querySelector("#pwStints .stint-row.sel")?.dataset.n }));
  check("pit wall: picking a car focuses it everywhere", String(picked.focus) === picked.sel && picked.row === picked.sel, JSON.stringify(picked));
  await page.screenshot({ path: `${SHOT}/pitwall.png`, fullPage: true });
  await page.evaluate(() => { S.focus = null; render(); });
  check("strategy: one row per driver", await page.locator("#strat tbody tr").count() === 6);
  const stratRow = await page.locator("#strat tbody tr").first().innerText();
  // 12 laps in all, so fresh mediums run to the end; verify-real.mjs checks a real window
  check("strategy: tyres that last the race run to the flag", /To the flag/.test(stratRow), stratRow.replace(/\s+/g, " "));
  await page.screenshot({ path: `${SHOT}/replay.png`, fullPage: true });

  /* trace tooltip */
  await tab("track");
  await page.locator("#trace").scrollIntoViewIfNeeded();
  const box = await page.locator("#trace").boundingBox();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5);
  await page.waitForTimeout(300);
  check("trace: tooltip on hover", await page.isVisible("#traceTip"));

  /* Key moments: on the Race tab, computed from the data so they survive a scrub */
  await page.locator("#scrub").evaluate(el => { el.value = el.max; el.dispatchEvent(new Event("input")); });
  await page.waitForTimeout(700);
  await tab("race");
  check("moments: card on the Race tab", await page.isVisible("#momentsCard") && await page.isVisible("#aiCard"));
  const keyTxt = (await page.textContent("#momentsList")).replace(/\s+/g, " ");
  check("moments: winner listed", /NOR wins/.test(keyTxt), keyTxt.slice(0, 120));
  check("moments: lead change listed", /takes the lead/.test(keyTxt));
  check("moments: start summarised", /leads after lap 1/.test(keyTxt));
  const keyN = await page.locator("#momentsList .moment").count();
  await page.click('#momentFilter [data-v="all"]');
  await page.waitForTimeout(200);
  const allN = await page.locator("#momentsList .moment").count();
  const allTxt = (await page.textContent("#momentsList")).replace(/\s+/g, " ");
  check("moments: All adds the minor ones", allN > keyN && /VER pits from P2/.test(allTxt), `${keyN} → ${allN}`);
  check("moments: pit stop names the tyres", /soft → medium/.test(allTxt), allTxt.slice(0, 160));
  check("moments: newest first", (await page.locator("#momentsList .moment").first().innerText()).includes("wins"));
  const scrubEnd = +(await page.inputValue("#scrub"));
  await page.locator("#momentsList .moment", { hasText: "takes the lead" }).click();
  await page.waitForTimeout(700);
  const scrubTo = +(await page.inputValue("#scrub"));
  check("moments: clicking one seeks the replay there", scrubTo < scrubEnd - 100, `${scrubEnd} → ${scrubTo}`);
  check("moments: later ones gone after seeking back", !/wins/.test(await page.textContent("#momentsList")));
  await page.click('#momentFilter [data-v="key"]');
  await page.evaluate(() => localStorage.setItem("apex.momentFilter", "key"));
  await page.screenshot({ path: `${SHOT}/race-tab.png`, fullPage: true });
  await page.locator("#scrub").evaluate(el => { el.value = 600; el.dispatchEvent(new Event("input")); });
  await page.waitForTimeout(500);

  /* Claude brief carries radio + strategy */
  const brief = await page.evaluate(() => buildBrief());
  check("brief: includes team radio section", brief.includes("Team radio traffic"));
  check("brief: includes strategy model", brief.includes("Strategy model"));

  /* ---- 1a. Claude integration (stubbed SSE endpoint) ---- */
  check("brand: page title is Project Apex", (await page.title()).includes("Project Apex"));
  check("config: velocity.* key migrated to apex.*",
    await page.evaluate(() => localStorage.getItem("apex.model")) === "claude-test-model");

  await tab("race");
  check("ai: empty state invites a question", /Ask Claude/.test(await page.textContent("#aiEmpty")));
  await page.click("#btnAsk");
  await page.waitForTimeout(1200);
  const ask = claudeCalls[0]?.body || {};
  const askText = ask.messages?.[0]?.content || "";
  check("ai: insights asked for as structured JSON", ask.output_config?.format?.type === "json_schema"
    && ask.output_config.format.schema?.properties?.insights?.items?.required?.includes("so_what"), JSON.stringify(ask.output_config).slice(0, 100));
  check("ai: insights ask at medium effort", ask.output_config?.effort === "medium", ask.output_config?.effort);
  check("ai: strategist prompt bars restating the tower", /Never repeat/.test(ask.system || "") && /silence beats filler/.test(ask.system || ""));
  check("ai: derived numbers sent with the brief", /DERIVED NUMBERS/.test(askText) && /pit now → P\d+/.test(askText) && /Pace by compound/.test(askText), askText.slice(askText.indexOf("DERIVED"), askText.indexOf("DERIVED") + 80));
  const ci = page.locator("#aiList .ci");
  check("ai: one card per insight", await ci.count() === 2, String(await ci.count()));
  const ci0 = (await ci.first().innerText()).replace(/\s+/g, " ");
  check("ai: card shows claim, evidence and so-what", /real race is against the clock/.test(ci0) && /inside 1s by L9/.test(ci0) && /lead to change/.test(ci0), ci0.slice(0, 120));
  check("ai: confidence shown", /high confidence/i.test(ci0));
  check("ai: prediction pending until its lap", await page.locator("#aiList .ci-pred").count() === 2 && !(await page.locator("#aiList .ci-pred.right, #aiList .ci-pred.wrong").count()));
  // play the race on: predictions are scored from the data
  await page.locator("#scrub").evaluate(el => { el.value = el.max; el.dispatchEvent(new Event("input")); });
  await page.waitForTimeout(700);
  check("ai: predictions scored from the data", await page.locator("#aiList .ci-pred.right").count() === 1 && await page.locator("#aiList .ci-pred.wrong").count() === 1);
  check("ai: track record shown", /Predictions 1\/2/.test(await page.textContent("#aiMeta")), await page.textContent("#aiMeta"));
  await page.locator("#scrub").evaluate(el => { el.value = 300; el.dispatchEvent(new Event("input")); });
  await page.waitForTimeout(700);
  check("ai: insights survive scrubbing back", await page.locator("#aiList .ci").count() === 2);
  await page.locator("#scrub").evaluate(el => { el.value = 600; el.dispatchEvent(new Event("input")); });
  await page.waitForTimeout(500);
  // nothing worth saying: no card, and the header says it checked
  stub.insights = { insights: [] };
  await page.click("#btnAsk");
  await page.waitForTimeout(1000);
  check("ai: an empty answer adds no card", await page.locator("#aiList .ci").count() === 2);
  check("ai: header notes the empty check", /nothing new/.test(await page.textContent("#aiMeta")), await page.textContent("#aiMeta"));
  check("ai: earlier insights fed back to avoid repeats", /Your earlier insights/.test(claudeCalls[1]?.body?.messages?.[0]?.content || ""));
  claudeCalls.splice(1, 1);   // keep the indices below as they were
  stub.insights = null;
  check("ai: token cap leaves room for thinking", ask.max_tokens >= 8000, String(ask.max_tokens));
  check("ai: no fallbacks for a model without them", !("fallbacks" in ask) && !claudeCalls[0]?.headers["anthropic-beta"]);

  // Opus 5.5 gets server-side refusal fallbacks (beta header + fallbacks: "default")
  await page.evaluate(() => localStorage.setItem("apex.model", "claude-opus-5-5"));
  await page.evaluate(() => addInsight({ icon: "⚔️", prio: 2, title: "Battle for P1", desc: "Verification battle event." }));
  await page.click("#signals summary");
  check("signals: rule-based feed sits under Live signals", await page.isVisible("#feed .insight"));
  await page.locator("#feed .explain").first().click();
  await page.waitForTimeout(1200);
  const explainHdr = await page.locator("#aiFeed .ai-card .hdr b").first().textContent();
  check("ai: explain-this card streams in", explainHdr.includes("Claude explains"), explainHdr);
  const ex = claudeCalls[1] || { headers: {}, body: {} };
  check("ai: Opus 5.5 requests server-side fallbacks",
    ex.body.model === "claude-opus-5-5" && ex.body.fallbacks === "default" &&
    ex.headers["anthropic-beta"] === "server-side-fallback-2026-07-01", `${ex.body.model} ${ex.body.fallbacks} ${ex.headers["anthropic-beta"]}`);
  check("ai: explain-this not starved of tokens", ex.body.max_tokens >= 8000, String(ex.body.max_tokens));

  // Haiku 5.5 has no server-side fallback, so none is requested
  await page.evaluate(() => localStorage.setItem("apex.model", "claude-haiku-5-5"));
  await page.evaluate(() => { S.chequered = true; raceReport(); });
  await page.waitForTimeout(1200);
  const reportHdr = await page.locator("#aiFeed .ai-card .hdr b").first().textContent();
  check("ai: race report card streams in", reportHdr.includes("Race report"), reportHdr);
  const rep = claudeCalls[2] || { headers: {}, body: {} };
  check("ai: Haiku 5.5 sends no fallbacks", rep.body.model === "claude-haiku-5-5" && !("fallbacks" in rep.body) && !rep.headers["anthropic-beta"]);
  await page.evaluate(() => { S.chequered = false; });

  /* ---- 1a2. correct for the 2026+ rules and grid ---- */
  const rules = await page.evaluate(() => ({
    q22: [qualiCut(22, 0), qualiCut(22, 1), qualiCut(22, 2)],
    q20: qualiCut(20, 0),
    sprintQuali: isRaceSession({ session_type: "Qualifying", session_name: "Sprint Qualifying" }),
    sprint: isRaceSession({ session_type: "Race", session_name: "Sprint" }),
    shootoutByName: isRaceSession({ session_name: "Sprint Shootout" }),
    raceByName: isRaceSession({ session_name: "Race" }),
  }));
  check("rules: 22-car qualifying cuts at P16 then P10", rules.q22.join(",") === "16,10,", rules.q22.join(","));
  check("rules: 20-car qualifying still cuts at P15", rules.q20 === 15, String(rules.q20));
  check("rules: Sprint Qualifying is not a race", rules.sprintQuali === false && rules.shootoutByName === false);
  check("rules: Sprint and Race are races", rules.sprint === true && rules.raceByName === true);
  check("rules: no DRS wording left in the app", !(await page.content()).includes("DRS range"));

  const grid = await page.evaluate(() => {
    const cache = readGridCache();
    // an older session's driver list must not overwrite a newer grid
    rememberGrid([{ driver_number: 99, name_acronym: "OLD" }, { driver_number: 98, name_acronym: "OLE" }], { date_start: "2023-03-05T15:00:00Z" });
    const afterOld = readGridCache();
    // with no cache at all, identity falls back to the built-in 2026 grid
    localStorage.removeItem("apex.gridCache"); KNOWN_DRIVERS = null;
    const fallback = [1, 3, 41, 77].map(n => knownDriver(n)?.name_acronym);
    localStorage.setItem("apex.gridCache", JSON.stringify(cache)); KNOWN_DRIVERS = null;
    return { n: cache?.drivers?.length, three: cache?.drivers?.find(d => d.driver_number === 3)?.name_acronym,
             keptNewer: !afterOld.drivers.some(d => d.driver_number === 99), fallback };
  });
  check("grid: driver list cached from OpenF1", grid.n === 6 && grid.three === "VER", `${grid.n} drivers, #3=${grid.three}`);
  check("grid: older session never overwrites newer grid", grid.keptNewer);
  check("grid: built-in fallback is the 2026 grid", grid.fallback.join(",") === "NOR,VER,LIN,BOT", grid.fallback.join(","));

  // a saved pre-2026 model ID is upgraded to its successor on the next load
  await page.evaluate(() => localStorage.setItem("apex.model", "claude-opus-4-8"));

  /* ---- 1b. qualifying: segment inference, drop zone, cutoff gaps ---- */
  await tab("timing");
  await page.goto(`${BASE}/index.html?api=${BASE}/v1&session=77003`);
  await page.waitForTimeout(2500);
  check("config: saved Opus 4.8 upgraded to Opus 5.5",
    await page.evaluate(() => localStorage.getItem("apex.model")) === "claude-opus-5-5");
  check("quali: Q3 chip at end of replay", (await page.textContent("#chipLap")).trim().startsWith("Q3"));
  check("quali: no drop zone in Q3", await page.locator("#board tbody tr.drop").count() === 0);
  await page.locator("#scrub").evaluate(el => { el.value = 550; el.dispatchEvent(new Event("input")); });
  await page.waitForTimeout(600);
  const qChip = (await page.textContent("#chipLap")).trim();
  check("quali: Q2 chip with cutoff after scrub", /^Q2/.test(qChip) && /cut/.test(qChip), qChip);
  check("quali: drop-zone rows highlighted", await page.locator("#board tbody tr.drop").count() === 4);
  const cutCells = await page.locator("#board .cut-out").count();
  check("quali: cutoff deltas shown", cutCells >= 2, `${cutCells} cells`);
  const qStory = await page.textContent("#storyTitle");
  check("story: qualifying names the drop zone", /Q2 drop zone from P\d+/.test(qStory), qStory);
  const qBrief = await page.evaluate(() => buildBrief());
  check("quali: brief carries segment + cutoff", qBrief.includes("Qualifying segment") && qBrief.includes("OUT"));
  await page.screenshot({ path: `${SHOT}/quali.png`, fullPage: true });

  /* ---- 1c. live mode: late driver list, streaming data, freshness chip ----
     The mock withholds /drivers for ~5s after first touch, exactly like OpenF1
     does before a session goes live — the board must fill in on its own. */
  await page.goto(`${BASE}/index.html?api=${BASE}/v1&session=77004`);
  await page.waitForTimeout(2000);
  check("live: mode chip = LIVE", (await page.textContent("#chipMode")).trim() === "LIVE");
  // the field is derived from timing rows, so the board works even while OpenF1
  // is still withholding driver metadata (the mock holds it back for ~5s)
  const earlyRows = await page.locator("#board tbody tr").count();
  check("live: board fills before driver metadata arrives", earlyRows === 6, `${earlyRows} rows`);
  const earlyName = earlyRows ? await page.locator("#board tbody tr").first().innerText() : "";
  check("live: driver identity resolved from known grid", /[A-Z]{3}/.test(earlyName), earlyName.replace(/\s+/g, " "));
  check("live: freshness chip visible", await page.isVisible("#chipSync"));
  await page.waitForTimeout(10000);
  const liveCount = await page.locator("#board tbody tr").count();
  check("live: board fills once drivers publish", liveCount === 6, `${liveCount} rows`);
  const liveP2 = liveCount >= 2 ? await page.locator("#board tbody tr").nth(1).innerText() : "";
  check("live: gaps populated", /\+\d/.test(liveP2), liveP2.replace(/\s+/g, " "));
  check("live: freshness chip green", ((await page.textContent("#chipSync")) || "").includes("updating"));
  await page.screenshot({ path: `${SHOT}/live.png`, fullPage: true });

  /* ---- 1c-free. the free (unauthenticated) OpenF1 tier ----
     No sign-in anywhere here. Polls run every 100ms and the one-minute
     retry is 300ms, so the minute-long waits play out in a second. */
  {
    await page.evaluate(() => stopEngines());   // quiet the main page so its live polling doesn't eat the injected 429s
    const fp = await browser.newPage({ viewport: { width: 1300, height: 900 } });
    fp.on("pageerror", e => check("free tier: no page errors", false, String(e)));
    await fp.addInitScript(() => {
      const si = window.setInterval, st = window.setTimeout;
      window.setInterval = (f, ms, ...a) => si(f, ms === 5000 ? 100 : ms, ...a);
      window.setTimeout = (f, ms, ...a) => st(f, ms === 60000 ? 300 : ms, ...a);
    });
    const v1 = async (reset = true) => mock("/__mock/v1-log" + (reset ? "?reset=1" : ""));
    const freeBanner = async () => fp.evaluate(() => { const b = document.querySelector("#banner"); return b.style.display === "none" ? "" : b.textContent; });

    // boot asks for each list once (it used to ask twice in a row, which the
    // free tier answers with 429s)
    await v1();
    await fp.goto(`${BASE}/index.html?api=${BASE}/v1`);
    await fp.waitForTimeout(2000);
    let log = await v1();
    const meetingCalls = log.filter(x => x.startsWith("meetings?")).length;
    const listCalls = log.filter(x => x.startsWith("sessions?meeting_key")).length;
    check("free tier: boot fetches meetings and the session list once each", meetingCalls === 1 && listCalls === 1, `${meetingCalls} / ${listCalls}`);
    check("free tier: session pickers filled", (await fp.textContent("#selMeeting")).includes("Mockshire"));

    // a 429 is retried, so a replay still loads under rate limiting
    await mock("/__mock/throttle?n=3");
    await fp.goto(`${BASE}/index.html?api=${BASE}/v1&session=77003`);
    const replayed = await fp.waitForSelector("#replaybar", { state: "visible", timeout: 12000 }).then(() => true, () => false);
    const left = (await mock("/__mock/state")).throttle;
    check("free tier: replay loads through 429s", replayed && left === 0 && (await fp.locator("#board tbody tr").count()) > 0, `${3 - left} × 429 served`);
    check("free tier: no rate-limit banner after retrying", !/rate limit/i.test(await freeBanner()), await freeBanner());

    // live session, OpenF1 closed to free users: one cheap probe a minute, no polling
    await mock("/__mock/lock?on=0");
    await fp.goto(`${BASE}/index.html?api=${BASE}/v1&session=77004`);
    await fp.waitForTimeout(800);
    await mock("/__mock/lock?on=1");
    await fp.waitForTimeout(1000);       // let the round already in flight fail
    await v1();
    await fp.waitForTimeout(3000);
    log = await v1();
    const banner1 = await freeBanner();
    check("free tier: live session says free data covers finished sessions", /Free OpenF1 data covers finished sessions/.test(banner1), banner1.slice(0, 80));
    check("free tier: banner offers the demo", await fp.locator("#banner [data-act=demo]").count() === 1);
    const heavy = log.filter(x => /^(intervals|position|race_control|pit|stints|weather|team_radio)\?/.test(x)).length;
    const probes = log.filter(x => x.startsWith("laps?")).length;
    check("free tier: locked live session isn't hammered", heavy === 0 && probes >= 1 && probes <= 5, `${heavy} heavy, ${probes} probes in 3s (≈ 2.5 probe-minutes)`);
    await mock("/__mock/lock?on=0");
    await fp.waitForTimeout(2500);
    const opened = await fp.locator("#board tbody tr").count();
    check("free tier: board fills once OpenF1 opens up", opened === 6 && !(await freeBanner()), `${opened} rows, banner "${(await freeBanner()).slice(0, 40)}"`);
    // a null gap_to_leader (OpenF1 publishes these now and then) is rebuilt from the car ahead
    const filled = await fp.evaluate(() => {
      const rows0 = computeRows(), third = rows0[2];
      S.latestInterval.set(third.n, { ...S.latestInterval.get(third.n), gap_to_leader: null });
      const rows1 = computeRows();
      return { want: +(rows1[1].gap + rows1[2].interval).toFixed(3), got: rows1[2].gap };
    });
    check("free tier: null gap rebuilt from the car ahead", typeof filled.got === "number" && filled.got === filled.want, JSON.stringify(filled));

    // just after the flag, even the session lookup is refused: wait, retry,
    // then load the full replay by itself
    await mock("/__mock/lock?on=1");
    await fp.goto(`${BASE}/index.html?api=${BASE}/v1&session=77005`);
    await fp.waitForTimeout(1200);
    const banner2 = await freeBanner();
    check("free tier: fully locked API explains the wait", /closed to free users/.test(banner2) && /loads the replay by itself/.test(banner2), banner2.slice(0, 80));
    await mock("/__mock/lock?on=0");
    const handoff = await fp.waitForSelector("#replaybar", { state: "visible", timeout: 8000 }).then(() => true, () => false);
    check("free tier: replay loads by itself once the session's data is free", handoff && (await fp.textContent("#chipMode")).trim() === "REPLAY",
      (await fp.textContent("#chipMode")).trim());
    await fp.screenshot({ path: `${SHOT}/free-tier.png` });
    await mock("/__mock/lock?on=0");
    await fp.close();
  }

  /* ---- 1d. live via MQTT push: the CORS-proof real-time channel ----
     Point the app at the mock broker with ?mqtt= and a pre-seeded token; the
     board must fill from streamed PUBLISH messages, no REST polling involved. */
  await page.addInitScript(() => localStorage.setItem("apex.of1Token", "mqtt-test-token"));
  await page.goto(`${BASE}/index.html?api=${BASE}/v1&session=77004&mqtt=${encodeURIComponent(BASE.replace("http", "ws") + "/mqtt")}`);
  await page.waitForTimeout(1500);
  check("mqtt: transport is push", await page.evaluate(() => S.transport) === "mqtt");
  await page.waitForTimeout(6000);
  const mqttRows = await page.locator("#board tbody tr").count();
  check("mqtt: board fills from pushed data", mqttRows === 6, `${mqttRows} rows`);
  const mqttP2 = mqttRows >= 2 ? await page.locator("#board tbody tr").nth(1).innerText() : "";
  check("mqtt: gaps arrive via push", /\+\d/.test(mqttP2), mqttP2.replace(/\s+/g, " "));
  check("mqtt: freshness chip shows live push", ((await page.textContent("#chipSync")) || "").includes("push"));
  check("mqtt: no REST poll fallback used", await page.evaluate(() => S.pollTimer === null));
  // the broker never publishes position (mid-race join), so order must come from gaps
  const order = (await page.locator("#board tbody tr").allInnerTexts()).map(t => (t.match(/[A-Z]{3}/) || [""])[0]);
  check("mqtt: field ordered correctly without position data",
    order.join(",") === "VER,NOR,LEC,HAM,RUS,ALO", order.join(","));
  const posCol = (await page.locator("#board tbody tr").allInnerTexts()).map(t => t.trim().split(/\s+/)[0]);
  check("mqtt: positions numbered 1..6", posCol.join(",") === "1,2,3,4,5,6", posCol.join(","));
  await page.screenshot({ path: `${SHOT}/mqtt.png`, fullPage: true });

  /* push-only start: no session key, learn the session from v1/sessions and stream */
  await page.evaluate(() => goLivePush());
  await page.waitForTimeout(5000);
  check("mqtt: push-only start fills board", await page.locator("#board tbody tr").count() === 6);
  check("mqtt: session learned from stream", /Race/.test(await page.textContent("#boardTitle")), await page.textContent("#boardTitle"));

  /* ---- 1e. live push robustness: split frames, drops, refused logins, token rotation ---- */
  let st = await mock("/__mock/state");
  check("push: stream decoded through split WebSocket frames",
    st.framesSplit > 0 && await page.locator("#board tbody tr").count() === 6, `${st.framesSplit} split sends`);

  // network blip: the broker drops every connection; the app must recover on its own
  const connectsBefore = st.connects;
  await mock("/__mock/drop-mqtt");
  await page.waitForTimeout(250);
  check("push: drop shows reconnecting", ((await page.textContent("#chipSync")) || "").includes("reconnecting"),
    (await page.textContent("#chipSync")) || "");
  await page.waitForTimeout(3500);
  st = await mock("/__mock/state");
  const health = await page.evaluate(() => ({ state: S.push?.state, transport: S.transport, age: Date.now() - S.lastDataAt }));
  check("push: reconnects by itself after a drop",
    st.connects > connectsBefore && health.state === "live" && health.transport === "mqtt", JSON.stringify(health));
  check("push: data flowing again after reconnect", health.age < 3000, `${health.age}ms since last data`);

  // the broker refuses the token (expired or revoked): drop it, sign in afresh, reconnect
  await page.evaluate(() => { of1.user = "test@example.com"; of1.pass = "correct-horse"; });
  const signinsBefore = (await mock("/__mock/state")).tokenRequests;
  await mock("/__mock/refuse-next?n=1");
  await mock("/__mock/drop-mqtt");
  await page.waitForTimeout(5000);
  st = await mock("/__mock/state");
  const afterRefusal = await page.evaluate(() => ({ state: S.push?.state, tok: of1.token }));
  check("push: refused token triggers a fresh sign-in and reconnect",
    st.tokenRequests > signinsBefore && afterRefusal.state === "live" && st.lastPassword === afterRefusal.tok,
    `${st.tokenRequests - signinsBefore} sign-in(s), state ${afterRefusal.state}`);

  // token rotation: shortly before the token expires, reconnect with a fresh one
  await mock("/__mock/token-ttl?s=125");                // expires 2m05s out -> rotation due in ~5s
  await page.evaluate(() => { of1.token = ""; of1.exp = 0; reconnectPushNow(true); });
  await page.waitForTimeout(1500);
  const r1 = await mock("/__mock/state");
  await page.waitForTimeout(6500);
  await mock("/__mock/token-ttl?s=1800");
  const r2 = await mock("/__mock/state");
  check("push: rotates to a fresh token before expiry",
    r2.tokenRequests > r1.tokenRequests && r2.connects > r1.connects && r2.lastPassword !== r1.lastPassword,
    `${r2.tokenRequests - r1.tokenRequests} new token(s), ${r2.connects - r1.connects} reconnect(s)`);
  check("push: still live after rotation", await page.evaluate(() => S.push?.state === "live"));

  // the mock broker's race is ~10 laps old when we join: laps 1–9 never arrive
  await page.waitForFunction(() => trace.data && trace.data.series.length >= 2, null, { timeout: 30000 }).catch(() => {});
  const midTrace = await page.evaluate(() => ({ min: trace.data?.lapMin, max: trace.data?.lapMax, n: trace.data?.series.length }));
  await tab("track");
  check("trace: draws from a mid-race join", midTrace.n >= 2 && midTrace.min >= 9 && await page.isVisible("#traceCard"),
    `${midTrace.n} series, laps ${midTrace.min}–${midTrace.max}`);
  check("ribbon: live push places the whole field", await page.evaluate(() => ribbon.layout.length) === 6);
  await page.screenshot({ path: `${SHOT}/push-midrace.png`, fullPage: true });

  await tab("timing");
  /* ---- 2. demo mode (full synthetic pipeline) ---- */
  await page.click("#btnDemo");
  await page.waitForTimeout(20000);
  check("demo: mode chip = DEMO", (await page.textContent("#chipMode")).trim() === "DEMO");
  check("demo: full 22-car grid on the board", await page.locator("#board tbody tr").count() === 22);
  const moving = await page.evaluate(async () => {
    const a = ribbon.layout.find(d => d.pos === 1)?.frac;
    await new Promise(r => setTimeout(r, 700));
    return { a, b: ribbon.layout.find(d => d.pos === 1)?.frac, cars: ribbon.layout.length };
  });
  check("ribbon: cars move between data updates", moving.a != null && moving.b != null && moving.a !== moving.b,
    `${moving.a?.toFixed(4)} → ${moving.b?.toFixed(4)}`);
  check("ribbon: demo places the full grid", moving.cars >= 20, `${moving.cars} cars`);
  const demoRadio = await page.locator("#radioList .radio-row").count();
  check("demo: scripted radio appears", demoRadio > 0, `${demoRadio} rows`);
  if (demoRadio) {
    const txt = await page.locator("#radioList .radio-text").first().textContent();
    check("demo: radio has transcript text", /Tyres|Box|Gap|DRS|position/i.test(txt), txt);
  }
  await page.screenshot({ path: `${SHOT}/demo.png`, fullPage: true });

  /* ---- 2a. the whole demo race, fast-forwarded: it should exercise every feature ---- */
  {
    const ff = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    ff.on("pageerror", e => pageErrors.push("pageerror (demo ff): " + e.message));
    const ffCalls = [];
    stub.insights = { insights: [] };
    await ff.route("**/api.anthropic.com/**", route => claudeStub(route, ffCalls));
    await ff.addInitScript(() => {
      localStorage.setItem("apex.anthropicKey", "sk-test-not-real");
      localStorage.setItem("apex.autoAI", "1");
      const si = window.setInterval;
      window.setInterval = (f, ms, ...a) => si(f, ms === 1000 ? 15 : ms === 10000 ? 150 : ms, ...a);
    });
    await ff.goto(`${BASE}/index.html?api=${BASE}/v1`);
    await ff.waitForTimeout(800);
    await ff.click("#btnDemo");
    const flags = new Set();
    for (let i = 0; i < 160 && !(await ff.evaluate(() => S.chequered)); i++) {
      await ff.waitForTimeout(200);
      flags.add(String(await ff.evaluate(() => S.flag)));
    }
    await ff.waitForTimeout(1000);
    const d = await ff.evaluate(() => ({
      done: S.chequered, lap: S.maxLap,
      kinds: [...new Set(computeMoments().map(m => m.kind))],
      titles: computeMoments().map(m => m.title).join(" | "),
      stints: [...S.stints.values()].map(a => a.length),
      rows: computeRows().map(r => String(r.gap)),
      wx: S.weather?.track_temperature, insights: S.insights.length,
      lap1Timed: [...S.laps.values()].filter(m => m.get(1)?.lap_duration != null).length,
      laps: [...S.laps.values()].flatMap(m => [...m.values()]).map(r => r.lap_duration).filter(Boolean),
      scPasses: (() => {
        const ms = computeMoments();
        const on = ms.find(m => m.title === "Safety car")?.t, off = ms.find(m => m.title === "Safety car ends")?.t;
        return ms.filter(m => (m.kind === "pass" || m.kind === "lead") && m.t > on && m.t < off).map(m => m.title);
      })(),
    }));
    check("demo: lap times aren't quantised to whole ticks", d.laps.length > 100 && d.laps.some(x => !Number.isInteger(x * 10)), d.laps.slice(0, 3).join(" "));
    check("demo: lap 1 has no time, like OpenF1", d.lap1Timed === 0, String(d.lap1Timed));
    check("demo ff: runs to the chequered flag", d.done && d.lap >= 30, `lap ${d.lap}`);
    check("demo ff: yellow, safety car and VSC all shown", ["YELLOW", "SC", "VSC"].every(f => flags.has(f)), [...flags].join(","));
    for (const k of ["start", "pass", "lead", "pit", "undercut", "flag", "penalty", "retire", "fastest", "finish"])
      check(`demo ff: key moment of kind "${k}"`, d.kinds.includes(k), d.kinds.join(","));
    check("demo ff: two-stoppers and one-stoppers", d.stints.includes(3) && d.stints.includes(2), d.stints.join(""));
    check("demo ff: retired car shown OUT", d.rows.includes("OUT"));
    check("demo ff: backmarkers lapped", d.rows.some(g => /LAP/.test(g)), d.rows.slice(-4).join(" "));
    check("demo ff: track cools as the race goes on", d.wx < 41, String(d.wx));
    check("demo ff: no passes behind the safety car", d.scPasses.length === 0, d.scPasses.join(", "));
    check("demo ff: race signals raised", d.insights > 5, String(d.insights));
    const asks = ffCalls.filter(c => c.body.output_config?.format).map(c => {
      const txt = c.body.messages?.[0]?.content || "";
      return { lap: +(txt.match(/\nLap (\d+)/) || [])[1], why: (txt.match(/Why you're being asked now: (.*)/) || [])[1] || "" };
    });
    check("auto-ask: Claude weighs in through the race", asks.length >= 3 && asks.length <= 15, asks.map(a => `L${a.lap}`).join(" "));
    check("auto-ask: triggered by the safety car", asks.some(a => /Safety car/.test(a.why)), asks.map(a => a.why).join(" | ").slice(0, 160));
    check("auto-ask: at most once a lap", new Set(asks.map(a => a.lap)).size === asks.length);
    for (let i = 0; i < 40 && !ffCalls.some(c => /race just finished/.test(c.body.messages?.[0]?.content || "")); i++) await ff.waitForTimeout(250);
    check("auto-ask: race report at the flag", ffCalls.some(c => /race just finished/.test(c.body.messages?.[0]?.content || "")));
    stub.insights = null;
    await ff.close();
  }

  /* ---- 3. settings persistence ---- */
  await page.click("#btnSettings");
  await page.fill("#inPoll", "7");
  await page.click("#btnSaveSettings");
  check("settings: pollSec persisted", await page.evaluate(() => localStorage.getItem("apex.pollSec")) === "7");

  /* ---- 3a. OpenF1 sign-in against the mock /token endpoint ---- */
  await page.click("#btnSettings");
  await page.fill("#inOF1User", "test@example.com");
  await page.fill("#inOF1Pass", "wrong");
  await page.click("#btnOF1Login");
  await page.waitForTimeout(400);
  check("signin: wrong password shows error", (await page.locator("#of1Status").getAttribute("class")).includes("err"));
  await page.fill("#inOF1Pass", "correct-horse");
  await page.check("#inOF1Stay");
  await page.click("#btnOF1Login");
  await page.waitForTimeout(500);
  check("signin: success status shown", (await page.locator("#of1Status").getAttribute("class")).includes("in"));
  check("signin: token stored", (await page.evaluate(() => localStorage.getItem("apex.of1Token")) || "").startsWith("mock-token-"));
  check("signin: expiry stored in the future", await page.evaluate(() => parseInt(localStorage.getItem("apex.of1Exp") || "0", 10)) > Date.now());
  check("signin: credentials stored for auto-refresh", await page.evaluate(() => localStorage.getItem("apex.of1Pass")) === "correct-horse");
  // token is sent as a bearer on the next OpenF1 request
  const auth = await page.evaluate(async () => {
    let seen = null;
    const orig = window.fetch;
    window.fetch = (u, o) => { if (String(u).includes("/v1/")) seen = (o?.headers?.Authorization) || null; return orig(u, o); };
    await of("/sessions", { session_key: "latest" });
    window.fetch = orig;
    return seen;
  });
  check("signin: bearer sent on OpenF1 calls", (auth || "").startsWith("Bearer mock-token-"), auth || "(none)");
  // connection tester: three probes, all against the mock
  await page.click("#btnOF1Test");
  await page.waitForTimeout(800);
  const testOut = await page.textContent("#of1TestOut");
  check("signin: connection test runs all probes",
    testOut.includes("1· data, no auth") && testOut.includes("access_token ✓") && testOut.includes("3· data, with bearer"),
    testOut.split("\n")[1]);
  check("signin: probes reach the API", (testOut.match(/HTTP 200/g) || []).length >= 3);

  // sign out clears everything (dialog is still open from the sign-in above)
  await page.click("#btnOF1Logout");
  await page.waitForTimeout(200);
  check("signin: sign-out clears token + creds", await page.evaluate(() =>
    !localStorage.getItem("apex.of1Token") && !localStorage.getItem("apex.of1Pass")));
  await page.click("#btnCloseSettings");

  /* ---- 4. mobile layout sanity ---- */
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(800);
  const hScroll = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2);
  check("mobile: no horizontal overflow", !hScroll);
  const bar = await page.locator("#tabs").boundingBox();
  check("mobile: tab bar pinned to the bottom", !!bar && Math.abs(bar.y + bar.height - 844) < 2 && bar.width >= 389, JSON.stringify(bar));
  check("mobile: Claude feed lives on its own tab", !(await page.isVisible("#aiCard")));
  check("mobile: session picker tucked away", !(await page.isVisible("#selMeeting")));
  await page.click("#btnSession");
  check("mobile: session chip opens the picker", await page.isVisible("#selMeeting"));
  await page.keyboard.press("Escape");
  check("mobile: Escape closes the picker", !(await page.isVisible("#selMeeting")));
  check("mobile: tower shows interval, not gap", await page.isVisible("#board thead .c-int") && !(await page.isVisible("#board thead .c-gap")));
  await page.click('#gapMode [data-v="gap"]');
  await page.waitForTimeout(200);
  check("mobile: toggle swaps to gap to leader", await page.isVisible("#board thead .c-gap") && !(await page.isVisible("#board thead .c-int")));
  await page.click('#gapMode [data-v="int"]');
  const towerFits = await page.evaluate(() => { const w = document.querySelector("#boardCard .tbl-wrap"); return w.scrollWidth <= w.clientWidth + 1; });
  check("mobile: 22-car tower fits without sideways scroll", towerFits);
  if (await page.isVisible("#ribbonCard")) {
    const ph = await page.evaluate(() => { render(); const lab = ribbon.labels, lead = ribbon.layout.find(d => d.pos === 1)?.n;
      return { n: lab.length, lead: lab.includes(lead), side: !!document.querySelector("#lapSide").offsetParent, w: document.querySelector("#ribbon").clientWidth }; });
    check("mobile: lap ring labels only the key cars", ph.n >= 2 && ph.n <= 4 && ph.lead, JSON.stringify(ph));
    check("mobile: ring fills the width, side panel hidden", !ph.side && ph.w >= 340, JSON.stringify(ph));
  } else check("mobile: lap ring shown during the demo", false);
  await page.screenshot({ path: `${SHOT}/mobile.png` });
  for (const w of [390, 360]) {
    await page.setViewportSize({ width: w, height: 800 });
    await page.waitForTimeout(300);
    const gear = await page.locator("#btnSettings").boundingBox();
    check(`mobile: header fits at ${w}px`, !!gear && gear.x + gear.width <= w, JSON.stringify(gear));
    // a flag chip mustn't squeeze the session name down to a few letters
    const worst = await page.evaluate(async () => {
      const keep = S.flag; let min = 1e9;
      for (const f of ["SC", "VSC", "YELLOW", "RED"]) { S.flag = f; render(); min = Math.min(min, document.querySelector("#boardTitle").getBoundingClientRect().width); }
      S.flag = keep; render(); return min;
    });
    const gear2 = await page.locator("#btnSettings").boundingBox();
    check(`mobile: session name readable with a flag out at ${w}px`, worst >= 100 && gear2.x + gear2.width <= w, `${worst.toFixed(0)}px`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await tab("strategy");
  await page.screenshot({ path: `${SHOT}/mobile-strategy.png`, fullPage: true });
  await tab("timing");

  /* ---- desktop layout: each view arranges the same panels its own way ---- */
  {
    const lp = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    lp.on("pageerror", e => pageErrors.push("pageerror (layout): " + e.message));
    await lp.addInitScript(() => {
      const si = window.setInterval;
      window.setInterval = (f, ms, ...a) => si(f, ms === 1000 ? 20 : ms === 10000 ? 200 : ms, ...a);
      localStorage.setItem("apex.tab", "timing");
    });
    await lp.goto(`${BASE}/index.html?api=${BASE}/v1`);
    await lp.waitForTimeout(800);
    await lp.click("#btnDemo");
    for (let i = 0; i < 150 && (await lp.evaluate(() => S.maxLap)) < 22; i++) await lp.waitForTimeout(100);
    await lp.waitForTimeout(600);                                     // a few detector rounds for live signals
    await lp.evaluate(() => { clearInterval(S.demo.timer); render(); });   // freeze mid-race so every view sees the same race
    const box = async sel => lp.locator(sel).boundingBox();
    const board = await box("#boardCard"), story = await box("#storyCard"), ring = await box("#ribbonCard");
    check("layout: tower leads the Timing view, top left", board && board.x < 40 && board.y < 140, JSON.stringify(board && { x: board.x, y: board.y }));
    check("layout: the story and the ring sit beside the tower", story && ring && story.x > board.x + board.width && ring.x > board.x + board.width && story.y < ring.y);
    const rowsInView = await lp.$$eval("#board tbody tr", rs => rs.filter(r => r.getBoundingClientRect().bottom <= innerHeight).length);
    check("layout: the whole 22-car tower is above the fold at 1440×900", rowsInView === 22, `${rowsInView} rows`);
    const scrollers = await lp.$$eval("main *", els => els.filter(e => { const s = getComputedStyle(e); return /(auto|scroll)/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 2; }).map(e => e.id || e.className));
    check("layout: no panel scrolls inside the page", scrollers.length === 0, scrollers.join(", "));
    const sideMoments = await lp.locator("#momentsList .moment").count();
    const moreBtn = lp.locator("#momentsMore [data-go=race]");
    check("layout: beside the tower, the latest 8 moments and a way to the rest", sideMoments <= 8 && (await moreBtn.count()) === 1, `${sideMoments} shown`);
    const feedN = await lp.locator("#feed .insight").count();
    check("layout: live signals show the latest 6", feedN <= 6 && feedN > 0, `${feedN}`);
    await moreBtn.click();
    await lp.waitForTimeout(300);
    const ai = await box("#aiCard"), mo = await box("#momentsCard");
    check("layout: the moments link opens the Race tab with every moment",
      (await lp.getAttribute('#tabs [data-tab="race"]', "aria-selected")) === "true" && (await lp.locator("#momentsList .moment").count()) > sideMoments);
    check("layout: Race puts insights beside moments", ai && mo && mo.x > ai.x + ai.width - 1 && Math.abs(mo.y - ai.y) < 10);
    await lp.locator('#tabs [data-tab="track"]').click();
    await lp.waitForTimeout(300);
    const r2 = await box("#ribbonCard"), tr = await box("#traceCard");
    check("layout: Track puts the ring beside the race trace", r2 && tr && tr.x > r2.x + r2.width - 1 && Math.abs(tr.y - r2.y) < 10);
    await lp.locator('#tabs [data-tab="strategy"]').click();
    await lp.waitForTimeout(300);
    const st = await box(".pw-stints"), win = await box("#stratCard");
    check("layout: pit windows share the pit wall with the stints", st && win && st.x > win.x + win.width - 1);
    check("layout: Latest isn't the call to action once a race is on", !(await lp.getAttribute("#btnLatest", "class")).includes("primary"));
    await lp.screenshot({ path: `${SHOT}/desktop-strategy.png` });

    /* visual identity */
    await lp.locator('#tabs [data-tab="timing"]').click();
    await lp.waitForTimeout(300);
    const chain = await lp.evaluate(() => {
      const rows = computeRows();
      const want = rows.filter((r, i) => i > 0 && !r.out && !rows[i - 1].out && typeof r.interval === "number" && r.interval < 1).length;
      return { want, got: document.querySelectorAll("#board tbody tr.bt-p").length };
    });
    check("identity: cars within a second are chained in the tower", chain.want > 0 && chain.got === chain.want, JSON.stringify(chain));
    const slid = await lp.evaluate(() => {
      const t = document.querySelector("#board tbody"), trs = [...t.children];
      const items = trs.map(tr => ({ key: tr.dataset.key, html: tr._html, cls: tr.className, n: +tr.dataset.n }));
      [items[3], items[4]] = [items[4], items[3]];
      syncRows(t, items, { slide: true });
      return trs[3].classList.contains("moving") && trs[4].classList.contains("moving");
    });
    check("identity: a pass slides the two rows into place", slid);
    const fonts = await lp.evaluate(() => [...document.querySelectorAll("main *")].filter(e => e.offsetParent && e.childNodes.length && [...e.childNodes].some(c => c.nodeType === 3 && c.textContent.trim()))
      .map(e => getComputedStyle(e).fontFamily).filter(f => /monospace|Menlo|Consolas/i.test(f)).length);
    check("identity: no monospace in the interface", fonts === 0, `${fonts} elements`);
    const tabCol = await lp.$eval('#tabs [aria-selected="true"]', e => getComputedStyle(e).color);
    check("identity: selection is white, not a hue", tabCol === "rgb(244, 244, 240)", tabCol);
    const trc = await lp.evaluate(() => { const d = traceSeries(); const last = d.lapMax;
      const running = d.series.filter(s => s.pts[s.pts.length - 1].lap >= last - 2);
      return { neutral: [...d.neutral].sort((a, b) => a - b), low: Math.min(...running.flatMap(s => s.pts.filter(p => d.neutral.has(p.lap)).map(p => p.v))) }; });
    check("identity: race trace treats safety-car laps as neutral", trc.neutral.includes(14) && trc.low > -130, JSON.stringify(trc));
    await lp.close();
  }

  // the wrong-password sign-in test deliberately provokes one 401 — expected, not a bug
  const realErrors = pageErrors.filter(e => !/401 \(Unauthorized\)/.test(e));
  check("no page errors", realErrors.length === 0, realErrors.join(" | "));
} finally {
  await browser.close();
  server.kill();
}

console.log(`\nscreenshots: ${SHOT}`);
if (failures.length) {
  console.error(`\n${failures.length} FAILURE(S):\n- ` + failures.join("\n- "));
  process.exit(1);
}
console.log("\nall checks passed ✅");
