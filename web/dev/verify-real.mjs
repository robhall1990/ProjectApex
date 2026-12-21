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
