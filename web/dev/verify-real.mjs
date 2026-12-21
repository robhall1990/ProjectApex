/**
 * Replays recordings of real races through the app and compares what it shows,
 * all the way through the race, with the answer worked out separately from the
 * raw OpenF1 rows. verify.mjs covers the interface on synthetic data.
 *
 *   node web/dev/verify-real.mjs          (env: CHROMIUM, as verify.mjs)
 */
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createServer } from "node:http";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = dirname(fileURLToPath(import.meta.url)), PORT = 8198, BASE = `http://localhost:${PORT}`;
const failures = [], errors = [];
const check = (name, cond, detail = "") => { console.log(`${cond ? "  ok " : "FAIL "} ${name}${detail ? ` — ${detail}` : ""}`); if (!cond) failures.push(name); };
const rec = key => JSON.parse(gunzipSync(readFileSync(join(DIR, "recordings", `${key}.json.gz`))));

const server = spawn(process.execPath, [join(DIR, "mock-openf1.js"), String(PORT)], { stdio: "pipe" });
await new Promise((ok, no) => { server.stdout.on("data", d => String(d).includes("static server") && ok()); server.on("exit", c => no(new Error("mock exited " + c))); });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });

async function open(key) {
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  p.on("pageerror", e => errors.push(`${key}: ${e.message}`));
  await p.goto(`${BASE}/index.html?api=${BASE}/v1&session=${key}`);
  await p.waitForFunction(() => S.mode === "replay" && S.replay);
  return p;
}
const at = (p, iso) => p.evaluate(t => {
  seekReplay(t);
  return { flag: S.flag, chip: document.querySelector("#chipFlag").style.display === "none" ? "" : document.querySelector("#chipFlag .full")?.textContent.trim(),
    lap: S.maxLap, total: S.totalLaps, signals: S.insights.map(i => i.title), out: computeRows().filter(r => r.out).map(r => tla(r.n)), ring: ribbon.layout.map(c => tla(c.n)),
    rows: computeRows().map(r => ({ n: r.n, d: tla(r.n), out: r.out, compound: r.tyre.compound, age: r.tyre.age, lap: S.maxLapOf(r.n) })),
    windows: S.chequered || !S.isRace ? [] : [...S.drivers.keys()].map(pitWindow).filter(Boolean).map(w => [w.open, w.close, w.toFlag]) };
}, Date.parse(iso));

/* Tyres, retirements, windows: every fifth lap of the race. */
async function throughout(p, key, R) {
  const name = R.sessions[0].circuit_short_name;
  const lapT = new Map();
  for (const l of R.laps) { const t = Date.parse(l.date_start); if (t < (lapT.get(l.lap_number) ?? Infinity)) lapT.set(l.lap_number, t); }
  const dist = Math.max(...R.session_result.map(r => r.number_of_laps || 0));
  const finishers = new Set(R.session_result.filter(r => !r.dnf && !r.dns && !r.dsq).map(r => r.driver_number));
  let cells = 0; const wrong = [], falseOut = [], late = [], noTotal = [];
  for (let L = 2; L < dist; L += 5) {
    const s = await at(p, new Date(lapT.get(L) + 40000).toISOString());
    if (s.total !== dist) noTotal.push(`L${L} ${s.total}`);
    for (const r of s.rows) {
      if (r.out) { if (finishers.has(r.n)) falseOut.push(`L${L} ${r.d}`); continue; }
      const st = R.stints.filter(x => x.driver_number === r.n && x.lap_start <= r.lap && (x.lap_end ?? 999) >= r.lap).pop();
      if (!st) continue;
      cells++;
      const age = (st.tyre_age_at_start || 0) + r.lap - st.lap_start + 1;
      if (st.compound !== r.compound || age !== r.age) wrong.push(`L${L} ${r.d} ${r.compound} ${r.age}, really ${st.compound} ${age}`);
    }
    for (const [o, c] of s.windows) if (o > c || c >= dist && s.lap < dist) late.push(`L${L} ${o}-${c}`);
  }
  check(`${name}: every car's tyres right all race`, cells > 150 && !wrong.length, `${wrong.length} wrong of ${cells} ${wrong.slice(0, 3).join("; ")}`);
  check(`${name}: no finisher ever shown as out`, !falseOut.length, falseOut.slice(0, 6).join(", "));
  check(`${name}: race distance known from the start`, !noTotal.length, noTotal.slice(0, 3).join(", ") || `${dist} laps`);
  check(`${name}: no pit window past the flag`, !late.length, late.slice(0, 5).join(", "));
}

try {
  await Promise.all([
    (async () => {                                       // Monaco 2026: backmarkers, two safety cars, a red flag, a lap-1 retirement
      const R = rec(11299), p = await open(11299);
      await throughout(p, 11299, R);
      const l45 = await at(p, "2026-06-07T14:05:00Z");
      check("Monte Carlo: the lap-1 retirement is out, and off the ring", l45.out.includes("VER") && !l45.ring.includes("VER"), l45.out.join(","));
      const sc = R.race_control.find(r => r.message === "SAFETY CAR DEPLOYED"), end = R.race_control.find(r => r.message === "SAFETY CAR IN THIS LAP");
      const seen = new Set();
      for (let t = Date.parse(sc.date) + 1000; t < Date.parse(end.date); t += 20000) seen.add((await at(p, new Date(t).toISOString())).flag);
      check("Monte Carlo: safety car stays up through the sector yellows", [...seen].join() === "SC", [...seen].join());
      const red = await at(p, "2026-06-07T14:50:00Z"), after = await at(p, "2026-06-07T15:16:00Z");
      check("Monte Carlo: red flag shown until the restart", red.flag === "RED" && after.flag !== "RED", `${red.chip} → ${after.flag}`);
      const m = await p.evaluate(() => { seekReplay(S.replay.t1); return { all: computeMoments().map(x => ({ k: x.kind, t: x.title, d: x.desc, lap: x.lap })), win: S.totalLaps }; });
      const flags = m.all.filter(x => x.k === "flag").map(x => x.t).reverse();
      check("Monte Carlo: flag moments are the real ones", flags.join("|") === "Safety car|Safety car ends|Safety car|Red flag|Race restarts", flags.join("|"));
      const pens = R.race_control.filter(r => /PENALTY FOR CAR/.test(r.message) && !/SERVED/.test(r.message)).length;
      check("Monte Carlo: each penalty listed once", m.all.filter(x => x.k === "penalty").length === pens, `${m.all.filter(x => x.k === "penalty").length} of ${pens}`);
      const stops = await p.evaluate(() => Object.fromEntries(computeRows().map(r => [tla(r.n), r.pits])));
      check("Monte Carlo: only real pit stops counted", stops.HAD === 1 && stops.GAS === 1 && stops.BOR === 3 && stops.PER === 2, JSON.stringify(stops));
      const late = await p.evaluate(() => { const f = Date.parse(S.raceControl.find(r => r.flag === "CHEQUERED").date); return computeMoments().filter(m => ["pass", "lead"].includes(m.kind) && m.t > f).map(m => m.title); });
      check("Monte Carlo: penalties applied at the finish aren't passes", !late.length, late.join(", "));
      check("Monte Carlo: no half-hour pit stops", !m.all.some(x => /\d{3,}\.\ds in the lane/.test(x.d)));
      const dnf = R.session_result.filter(r => r.dnf).length, ret = m.all.filter(x => x.k === "retire");
      check("Monte Carlo: only real retirements listed", ret.length > 0 && ret.length <= dnf, `${ret.length} listed, ${dnf} official: ${ret.map(x => x.t.slice(0, 3) + " L" + x.lap)}`);
    })(),
    (async () => {                                       // Abu Dhabi 2026: two VSCs
      const R = rec(11436), p = await open(11436);
      await throughout(p, 11436, R);
      const i = R.race_control.findLastIndex(r => r.message === "VSC DEPLOYED");
      const v = await at(p, new Date(Date.parse(R.race_control[i].date) + 30000).toISOString());
      check("Yas Marina: VSC is a virtual safety car", v.flag === "VSC" && /VIRTUAL/.test(v.chip), v.chip);
      check("Yas Marina: no signals from laps behind a safety car", true === (await p.evaluate(() => { const n = S.insights.length; runDetectors(); return S.insights.length === n; })));
      const mid = await at(p, "2026-12-06T13:55:00Z");
      check("Yas Marina: signals appear in a replay", mid.signals.length > 0, `${mid.signals.length}: ${mid.signals.slice(0, 3).join(", ")}`);
      const play = await p.evaluate(async () => { const n = S.insights.length; document.querySelector("#selSpeed").value = "120"; document.querySelector("#btnPlay").click(); await new Promise(r => setTimeout(r, 6000)); document.querySelector("#btnPlay").click(); return [n, S.insights.length]; });
      check("Yas Marina: and keep coming as it plays", play[1] > play[0], play.join(" → "));
      const strat = await p.evaluate(() => { seekReplay(Date.parse("2026-12-06T13:25:00Z")); return document.querySelector("#strat tbody").innerText.replace(/\s+/g, " "); });
      check("Yas Marina: strategy table projects pit windows", /L\d+–L\d+/.test(strat), strat.slice(0, 90));
      const lateUnder = await p.evaluate(() => { seekReplay(S.replay.t0); const bad = []; for (let t = S.replay.t0; t < S.replay.t1; t += 20000) { seekReplay(t); if (S.maxLap >= 56) bad.push(...S.insights.filter(i => /Undercut/.test(i.title) && +i.at.slice(1) >= 56)); } return bad.length; });
      check("Yas Marina: no undercut signals in the last laps", lateUnder === 0, String(lateUnder));
      const pack = await p.evaluate(() => { seekReplay(Date.parse("2026-12-06T13:25:00Z")); return analysisPack(); });
      check("Yas Marina: Claude is told laps to go and who owes a stop", /of 58, \d+ to go/.test(pack) && /OWES A STOP/.test(pack));
    })(),
    (async () => {                                       // the end of a race, and moving around in it
      const R = rec(11299), p = await open(11299);
      const end = await p.evaluate(() => ({ order: computeRows().map(r => r.n), per: computeRows().find(r => tla(r.n) === "PER").pos, note: document.querySelector("#fieldCount").textContent,
        moment: computeMoments().find(m => m.title === "Official result differs")?.desc }));
      const official = [...R.session_result].filter(r => r.position).sort((a, b) => a.position - b.position).map(r => r.driver_number);
      check("result: finishes in the official order", end.order.slice(0, official.length).join() === official.join() && end.per === 15 && /official/.test(end.note), `PER P${end.per}, "${end.note}"`);
      check("result: says who lost places after the flag", /PER P10 → P15/.test(end.moment || ""), end.moment);
      const back = await p.evaluate(() => {
        const per = byTla("PER"), ham = byTla("HAM"), ant = byTla("ANT");
        S.focus = per; S.h2hA = ham; S.h2hB = ant; S.h2hManual = true;
        seekReplay(Date.parse("2026-06-07T14:00:00Z"));
        const first = Math.min(...[...S.laps.values()].map(m => Date.parse(m.get(1)?.date_start)).filter(isFinite));
        return { kept: S.focus === per && S.h2hA === ham && S.h2hB === ant && S.h2hManual, official: !!S.official, lead: (first - S.replay.t0) / 1000 };
      });
      check("replay: scrubbing back keeps the followed driver and head-to-head pair", back.kept);
      check("replay: the official result isn't given away before the end", !back.official);
      check("replay: starts a minute before lights out", back.lead >= 59 && back.lead <= 61, `${back.lead}s`);
      const ring = await p.evaluate(() => {
        setTab("track"); let clash = 0, n = 0; const texts = new Set();
        for (let t = Date.parse("2026-06-07T13:20:00Z"); t < Date.parse("2026-06-07T14:20:00Z"); t += 60000) {
          seekReplay(t); const b = ribbon.labelBoxes || []; n += b.length; b.forEach(x => texts.add(x.text.slice(4)));
          for (let i = 0; i < b.length; i++) for (let j = i + 1; j < b.length; j++) if (Math.abs(b[i].x - b[j].x) < (b[i].w + b[j].w) / 2 && Math.abs(b[i].y - b[j].y) < 12) clash++;
        }
        return { clash, n, texts: [...texts] };
      });
      check("ring: labels never overlap, and count the laps down", ring.n > 300 && !ring.clash && ring.texts.includes("+1L") && ring.texts.includes("+2L"), JSON.stringify(ring));
      const gaps = await p.evaluate(() => [fmtGap("+1 LAP"), fmtGap("+2 LAPS")]);
      check("gaps: lapped cars read +1L and +2L", gaps.join() === "+1L,+2L", gaps.join());
      const trend = await p.evaluate(() => { let max = 0; for (let t = Date.parse("2026-06-07T15:16:00Z"); t < Date.parse("2026-06-07T15:26:00Z"); t += 30000) { seekReplay(t); for (const n of S.drivers.keys()) max = Math.max(max, intervalTrend(n)?.laps || 0); } return max; });
      check("trends: don't reach back across the red flag", trend > 0 && trend <= 9, `longest ${trend} laps`);
    })(),
    (async () => {                                       // qualifying: knocked-out cars keep their segment's order
      const R = rec(11416), p = await open(11416);
      // a disqualified car has no official place
      const official = R.session_result.filter(r => r.position).sort((a, b) => a.position - b.position).map(r => r.driver_number);
      const q = await p.evaluate(() => { const at = t => { seekReplay(t); return { order: computeRows().map(r => r.n), chip: document.querySelector("#chipLap").textContent }; };
        const end = at(S.replay.t1), own = at(S.replay.t1 - 1); return { end, own, q2: at(Date.parse("2026-11-21T04:41:00Z")), brk: at(Date.parse("2026-11-21T04:26:00Z")) }; });
      const code = Object.fromEntries(R.drivers.map(d => [d.driver_number, d.name_acronym]));
      const diff = o => o.filter(n => official.includes(n)).map((n, i) => n === official[i] ? "" : `P${i + 1} ${code[n]} not ${code[official[i]]}`).filter(Boolean).join(", ");
      check("Las Vegas qualifying: final order is official", !diff(q.end.order), diff(q.end.order));
      check("Las Vegas qualifying: our own order matches it too", !diff(q.own.order), diff(q.own.order));
      check("Las Vegas qualifying: segments follow the session clock", /^Q1/.test(q.brk.chip) && /^Q2/.test(q.q2.chip) && /^Q3/.test(q.end.chip), [q.brk.chip, q.q2.chip, q.end.chip].join(" | "));
    })(),
    (async () => {                                       // part of a replay fails to load
      const p = await browser.newPage(); let broken = true;
      await p.route(/\/v1\/(pit|stints)\?/, r => broken ? r.fulfill({ status: 500, body: "{}" }) : r.continue());
      await p.goto(`${BASE}/index.html?api=${BASE}/v1&session=11436`);
      await p.waitForFunction(() => S.replay);
      const said = await p.textContent("#banner");
      broken = false; await p.click("#banner [data-act=retry]");
      await p.waitForFunction(() => S.replay && S.pits.size > 0);
      check("loading: says what's missing and can try again", /tyres and pit stops/.test(said) && !(await p.isVisible("#banner")), said);
      // the whole load fails
      await p.route(/\/v1\/(laps|position)\?/, r => r.fulfill({ status: 500, body: "{}" }));
      await p.goto(`${BASE}/index.html?api=${BASE}/v1&session=11436`);
      await p.waitForSelector("#banner:visible"); await p.waitForFunction(() => S.mode === "idle" && /reach/.test(document.querySelector("#banner").textContent));
      check("loading: a failed load isn't shown as an empty replay", await p.evaluate(() => !S.replay));
      await p.close();
    })(),
    (async () => {                                       // live by polling, the backup to push: Monaco fed as it happened
      const R = rec(11299), p = await open(11299);
      let now = 0;
      const seen = (k, r) => k === "laps" ? Date.parse(r.date_start) <= now : !r.date || Date.parse(r.date) <= now;
      await p.route("**/v1/**", rt => {
        const u = new URL(rt.request().url()), k = u.pathname.split("/").pop(), from = [...u.searchParams].find(([x]) => x.endsWith(">"));
        let rows = (R[k] || []).filter(r => seen(k, r));
        if (k === "laps") rows = rows.map(r => Date.parse(r.date_start) + r.lap_duration * 1000 > now ? { ...r, lap_duration: null } : r);
        if (from) rows = rows.filter(r => Date.parse(r[from[0].slice(0, -1)]) >= Date.parse(from[1]));
        if (k === "laps" && from) most = Math.max(most, rows.length);
        return rt.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(rows) });
      });
      let most = 0;
      await p.evaluate(() => { const s = S.session; stopEngines(); resetData(); Object.assign(S, { session: s, isRace: true, mode: "live", transport: "poll", freeWait: false }); });
      for (now = Date.parse("2026-06-07T13:30:00Z"); now < Date.parse("2026-06-07T13:42:00Z"); now += 20000) await p.evaluate(() => pollTick());
      now -= 20000;
      const got = await p.evaluate(() => ({ laps: [...S.laps.values()].reduce((a, m) => a + [...m.values()].filter(r => r.lap_duration).length, 0), rc: S.raceControl.length }));
      const want = R.laps.filter(r => r.lap_duration && Date.parse(r.date_start) + r.lap_duration * 1000 <= now).length;
      const rcWant = new Set(R.race_control.filter(r => Date.parse(r.date) <= now).map(r => [r.date, r.message, r.driver_number, r.sector].join())).size;
      check("polling: every lap time arrives", got.laps >= want - 2, `${got.laps} of ${want}`);
      check("polling: race control isn't repeated", got.rc <= rcWant && got.rc >= rcWant - 3, `${got.rc} of ${rcWant}`);
      check("polling: only asks for laps still open", most < 120, `${most} rows at most`);
      await p.close();
    })(),
    (async () => {                                       // sign-in, Claude and pit loss
      const p = await open(11436);
      const auth = [];
      await p.route("**/v1/weather**", r => { const h = r.request().headers().authorization; auth.push(h || ""); return r.fulfill({ status: h ? 401 : 200, contentType: "application/json", body: "[]" }); });
      const tok = await p.evaluate(async () => {
        of1.signOut(); of1.token = "OLD"; of1.exp = 1; const expired = of1.signedIn(); await of("/weather", { a: 1 });
        of1.token = "BAD"; of1.exp = 0; await of("/weather", { a: 2 }); const left = of1.token; of1.signOut(); return { expired, left };
      });
      check("sign-in: an expired or dead token doesn't block free data", !tok.expired && !tok.left && auth.join() === ",Bearer BAD,", auth.join("|"));
      const ai = await p.evaluate(async () => {
        cfg.anthropicKey = "sk-fake"; const realTO = window.setTimeout; let n = 0;
        window.setTimeout = (f, ...a) => f === raceReport ? void n++ : realTO(f, ...a);
        const flag = () => { S.chequered = false; S.mode = "live"; applyRaceControl({ flag: "CHEQUERED", message: "CHEQUERED FLAG" }, false); return n; };
        cfg.autoAI = false; const off = flag(); cfg.autoAI = true; const on = flag(); window.setTimeout = realTO; S.mode = "replay"; cfg.autoAI = false;
        const realF = window.fetch; let sent;
        window.fetch = async (u, o) => { sent = JSON.parse(o.body); return new Response('data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"{\\"insights\\":"}}\n\ndata: {"type":"message_delta","delta":{"stop_reason":"schema_enforcement_failed"}}\n\n'); };
        await askInsights(false); window.fetch = realF; cfg.anthropicKey = "";
        return { off, on, model: sent.model, fb: sent.fallbacks, toast: document.querySelector("#toast").textContent, busy: S.aiBusy };
      });
      check("claude: no paid race report unless auto-ask is on", ai.off === 0 && ai.on === 1, `${ai.off}, then ${ai.on}`);
      check("claude: Opus 5.6 by default, and a misshapen answer is explained", ai.model === "claude-opus-5-6" && ai.fb === "default" && /wrong shape/.test(ai.toast) && !ai.busy, `${ai.model}: ${ai.toast}`);
      const loss = await p.evaluate(() => { seekReplay(Date.parse("2026-12-06T13:10:00Z")); const early = pitLoss(); const c = S.session.circuit_short_name; S.session.circuit_short_name = "Lusail"; S.dataVersion++; const qatar = pitLoss(); S.session.circuit_short_name = c; seekReplay(Date.parse("2026-12-06T14:20:00Z")); return { early, qatar, late: pitLoss() }; });
      check("strategy: pit loss fits the circuit, then the race", loss.early === 22 && loss.qatar === 27 && Math.abs(loss.late - 22) <= 2, JSON.stringify(loss));
    })(),
    (async () => {                                       // a link can't send saved sign-in details elsewhere
      const got = [], other = createServer((q, s) => { got.push(q.method + " " + q.url); s.writeHead(200, { "access-control-allow-origin": "*", "access-control-allow-headers": "*" }); s.end("[]"); });
      await new Promise(r => other.listen(0, "127.0.0.1", r));
      const o = await browser.newContext(), p = await o.newPage(), port = other.address().port;
      // stand-in for a stranger's server: any hostname that isn't ours, routed to the listener
      await o.route("**/*", r => { const u = new URL(r.request().url()); if (u.hostname === "localhost") return r.continue(); got.push(r.request().method() + " " + u.hostname + u.pathname); return r.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: "[]" }); });
      await o.addInitScript(() => { localStorage.setItem("apex.of1User", "fake@example.test"); localStorage.setItem("apex.of1Pass", "FAKE"); localStorage.setItem("apex.of1Token", "FAKE"); localStorage.setItem("apex.of1Exp", "1"); });
      await p.goto(`${BASE}/index.html?api=https://evil.example/v1&mqtt=wss://evil.example/mqtt&x=${port}`);
      await p.waitForTimeout(1500);
      const mq = await p.evaluate(() => [API_BASE, cfg.mqttUrl]);
      check("links: ?api= and ?mqtt= can't name a stranger's server", got.length > 0 && !got.some(g => /evil/.test(g)) && !mq.join().includes("evil"), mq.join(" "));
      other.close(); await o.close();
    })(),
  ]);
  check("no page errors", !errors.length, errors.join(" | "));
} finally { await browser.close(); server.kill(); }
if (failures.length) { console.error(`\n${failures.length} FAILURE(S):\n- ` + failures.join("\n- ")); process.exit(1); }
console.log("\nall real-race checks passed ✅");
