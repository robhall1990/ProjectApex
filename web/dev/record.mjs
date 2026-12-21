/**
 * Saves a real OpenF1 session as a test recording, so the tests run against what
 * the feed really sends (its wording, its gaps, its odd rows), not our idea of it.
 *
 *   node web/dev/record.mjs 11299        → web/dev/recordings/11299.json.gz
 *
 * Kept small: intervals are thinned to one per car every 20 s, and columns the
 * app doesn't read are dropped. mock-openf1.js serves every recording it finds.
 */
import { gzipSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const KEEP = {
  sessions: null,
  drivers: ["driver_number", "name_acronym", "full_name", "team_name", "team_colour"],
  laps: ["driver_number", "lap_number", "date_start", "lap_duration", "is_pit_out_lap", "duration_sector_1", "duration_sector_2"],
  stints: ["driver_number", "stint_number", "compound", "lap_start", "lap_end", "tyre_age_at_start"],
  pit: ["driver_number", "lap_number", "date", "pit_duration", "lane_duration", "stop_duration"],
  position: ["driver_number", "position", "date"],
  intervals: ["driver_number", "gap_to_leader", "interval", "date"],
  race_control: ["driver_number", "lap_number", "date", "category", "flag", "scope", "sector", "message"],
  session_result: ["driver_number", "position", "gap_to_leader", "number_of_laps", "dnf", "dns", "dsq"],
};
const dir = join(dirname(fileURLToPath(import.meta.url)), "recordings");
mkdirSync(dir, { recursive: true });
for (const key of process.argv.slice(2)) {
  const out = {};
  for (const [ep, cols] of Object.entries(KEEP)) {
    const res = await fetch(`https://api.openf1.org/v1/${ep}?session_key=${key}`);
    if (!res.ok && res.status !== 404) throw new Error(`${ep}: HTTP ${res.status}`);
    let rows = res.ok ? await res.json() : [];
    if (ep === "intervals") {
      const last = new Map();
      rows = rows.filter(r => { const t = Date.parse(r.date); if (t - (last.get(r.driver_number) ?? 0) < 20000) return false; last.set(r.driver_number, t); return true; });
    }
    out[ep] = cols ? rows.map(r => Object.fromEntries(cols.filter(c => c in r).map(c => [c, r[c]]))) : rows;
    await new Promise(r => setTimeout(r, 400));        // the free tier's pace
  }
  const gz = gzipSync(JSON.stringify(out), { level: 9 });
  writeFileSync(join(dir, `${key}.json.gz`), gz);
  console.log(`${key}: ${out.sessions[0]?.circuit_short_name} ${out.sessions[0]?.session_name}, ${Math.round(gz.length / 1024)} KB`);
}
