# Project Apex — the zero-faff F1 gaps & insights app

**Live now: <https://robhall1990.github.io/ProjectApex/>** — open it on your phone,
Chrome menu → *Add to Home screen* installs it like a native app.

One self-contained web page: **`index.html`** (plus its bundled timing font in `fonts/`).
No build step, no install, no Android Studio.
Open it on Windows, your phone, anywhere with a browser.

It shows live/replayed F1 timing in a broadcast-style tower — proper gaps, intervals, tyres, pit stops, a pit-wall strategy view, a lap ring showing every car on track,
the classic race trace, a **key moments** list — plus rule-based live signals (battles, undercut/tyre-offset
threats, tyre cliffs) and optional **Claude insights**: conclusions drawn from the numbers, with scored predictions.

Timing data comes from the community [OpenF1 API](https://openf1.org). This is an unofficial
hobby project, not affiliated with Formula 1.

## Quick start

**Fastest:** double-click `web/index.html` (or open it in any browser). That's it —
it fetches straight from `api.openf1.org`.

Slightly nicer (avoids any browser `file://` quirks):

```bash
cd web
python -m http.server 8000     # then open http://localhost:8000
```

On your Android phone: open the live URL above in Chrome → menu → **Add to Home
screen**. It ships a PWA manifest and a service worker, so it installs fullscreen with
its own icon, starts instantly, and still opens with no signal (Demo mode works
fully offline).

## What you get

The app is five views. On a phone they're a bottom tab bar (Timing, Track, Strategy,
Radio, Race) and the session picker hides behind the session name in the header; each
view is one column. On a wide screen (1100 px and up) the tabs sit under the header and
each view lays its panels out side by side. Panels are separated by space and a rule,
not boxed, and nothing scrolls inside the page.

| View | Phone | Wide screen |
|---|---|---|
| **Timing** | Track position, the story right now, timing tower | The whole tower down the left (all 22 cars fit a 1440×900 screen); beside it the story, track position, Claude insights, the latest key moments and team radio |
| **Track** | Track position, race trace, head to head | Track position beside the race trace; head to head underneath |
| **Strategy** | Pit wall: one car's numbers, gap chart, pit-now rejoin, stints, pit windows | Gap chart, rejoin and pit windows beside every car's stints |
| **Radio** | Team radio | Team radio |
| **Race** | Claude insights (with live signals underneath) and key moments | Claude insights beside every key moment |

**Design.** A pit-wall monitor: the interface is monochrome, white on asphalt, so
colour only ever means something about the race. That covers team colours, tyre
compounds, purple and green lap times, flags, and red for LIVE. Type is one family:
Barlow Condensed for data and headings, Barlow for reading. Cars within a second of the
car ahead are chained in the tower's gutter. When positions change, the cars that moved
slide to their new rows (off with reduced motion). The
race trace treats safety-car and VSC laps as neutral, shaded in faint yellow, so the lines
show the pack closing up rather than a 40-second cliff.

| Panel | What it shows |
|---|---|
| **Timing tower** | Broadcast-style: position (with ▲▼ places gained/lost), team colour, interval (amber inside a second — Overtake Mode range) and gap to leader, last lap (purple = session best, green = personal best), round tyre badge + age, pit count. On a phone an *Interval / To leader* toggle picks which gap shows. In practice/quali: best lap + delta ordering. Tap any driver to follow them across every view. |
| **The story right now** | One line saying what matters this moment: a safety car or red flag, the closest fight near the front (with how the gap has moved over the last few laps), whoever is closing fastest, or who leads. In qualifying, the drop zone; in practice, the fastest time; after the flag, the winner. |
| **Pit wall** | One car's strategy at a glance (follows your focused driver, else P2): position, pace difference to the car ahead over the last three laps, the lap they'd reach Overtake Mode range at that rate (or, for the leader, when the car behind would); the gap over the last ten laps with the <1s zone marked; where they'd rejoin if they pitted this lap; and every car's tyre stints across the race. |
| **Track position** | The lap as a ring — start/finish at 12 o'clock, cars running clockwise — with every car where it is right now, placed from timing (the leader's time since the line, everyone else their gap behind), so it works without GPS data. The middle shows the lap, the leader's last lap and your followed car's gap. Cars glide between updates; lapped cars show hollow. On a wide screen every car that fits is labelled and a side panel lists who's within a second of whom; on a phone only the leader, the car you follow and its neighbours are labelled. Tap a car to follow it. |
| **Weather** | Track/air temperature and rain in the header, straight from the circuit. |
| **Pit windows** | Live pit-stop model: observed tyre degradation (s/lap), projected pit windows, and undercut reads — "NOR jumps VER in ~2 laps if he pits now". |
| **Qualifying mode** | Q1/Q2/Q3 detection, per-segment ordering, the drop zone highlighted with each driver's gap to the cutoff. |
| **Head to head** | Pick any two drivers (auto-follows your focused driver): gap-over-time chart, tyre/pit comparison, last-five-laps delta table. |
| **Key moments** | The race so far, newest first: the start, passes and lead changes on track (not places swapped through the stops), pit stops with tyres and where the car rejoined, undercuts and overcuts as they settle, safety cars, red flags, penalties, retirements, fastest lap and the finish. *Key* shows the headlines, *All* the lot. Built from the data, so it's right wherever you scrub; in a replay, click one to jump there. |
| **Live signals** | Rule-based, under Claude insights: battles, drivers closing in, tyre-offset threats, tyre cliffs, undercut windows. They appear in replays too, as the race reaches them, and stay quiet behind a safety car. Each has a ✦ *explain this* button. |
| **Team radio** | Every radio clip OpenF1 publishes, playable in place and tagged with driver + lap — hear the calls the broadcast never plays. Click a driver on the timing board to spotlight their messages. |
| **✦ Claude insights** | Conclusions, not commentary. Claude gets the timing snapshot plus numbers the app works out — clean pace with pit and safety-car laps stripped, closing rates and the lap a car reaches Overtake range, degradation and whether the tyres reach the flag, where each car rejoins if it pits now, who still owes a stop, and the net order once those stops are paid. It returns at most three insights, each a claim with its evidence and why it matters, with a confidence level — or nothing, if nothing clears the bar. When an insight implies something checkable ("NOR ahead of VER at the end of lap 23", "HAM pits by lap 20"), Claude makes a prediction; the app scores it from the timing data and keeps a running record. With auto-ask on, Claude weighs in when something changes the race (a flag, a lead change, a retirement, a stop near the front) and every six laps otherwise, and at the flag it writes a race report on *why* it went the way it did. Needs your own Anthropic API key (Settings ⚙︎). |
| **Race trace** | Every driver's gap to the leader's average pace, lap by lap — the chart that shows the *whole* race shape. Built from line-crossing times, so it starts from whichever lap you joined on and copes with OpenF1's missing lap-1 times. Hover for per-lap gaps. |
| **Replay** | Any completed session back to 2023: scrub, play at 1×–120×. Starts a minute before lights out and ends on the official result, including penalties added after the flag. If part of it fails to load, the app says which part and offers another try. Great for testing before a race weekend. |
| **Demo** | Fully synthetic 30-lap race through the real pipeline — works offline. Scripted to exercise everything: one- and two-stop strategies, a retirement that brings out a safety car mid pit window (cars due to stop take the cheap one), a VSC, a yellow, a penalty, backmarkers getting lapped, team radio and a cooling track. |

## Live data: what's free and what isn't

- **Completed sessions** (replay) are free on OpenF1 — no account needed.
- **Real-time data during a session** requires a paid OpenF1 account. Open Settings ⚙︎ and
  **sign in with your OpenF1 email and password** — the app exchanges them for an access
  token (via `api.openf1.org/token`, straight from your browser) and refreshes it
  automatically as it nears expiry, so you sign in once and live timing just keeps flowing.
  "Stay signed in" stores your credentials in this browser only; leave it unticked on a
  shared machine. There's also an *Advanced: paste a token manually* option if you'd rather
  manage the token yourself.
- **Without sign-in (the free tier)** everything but live timing works: every session from
  2023 on replays in full, and the demo needs nothing at all. The app is built to sit inside
  the free tier's rate limit — it paces itself to about three requests a second, never asks
  for the same list twice, and retries a 429 with backoff instead of failing the load (a full
  race replay takes ~5 s). If you open a session that's live, or OpenF1 is closed to free
  users while one runs, it says so, checks back once a minute rather than polling, and loads
  the full replay by itself as soon as OpenF1 releases it after the flag.
- Data typically appears on OpenF1 with a few seconds' delay vs. the TV feed.

### Real-time push (MQTT) — the CORS-proof live channel

During a live session OpenF1 locks its REST API to authenticated users **and serves the
locked-down responses without CORS headers**, so browsers can't read them even with a valid
paid token (curl and Python can — CORS only exists in browsers). OpenF1's other real-time
channel, **MQTT**, has no such restriction.

The app ships a dependency-free MQTT-over-WebSocket client. Real-time push is on by default
and pre-filled with OpenF1's broker (`wss://mqtt.openf1.org:8084/mqtt`); with sign-in active,
live timing streams straight in and the header shows **● live push** instead of **● updating**.
Settings ⚙︎ → **Test connection** includes a push probe that connects, subscribes, and reports
the topics it receives.

The connection looks after itself for a whole race:

- **Drops reconnect automatically** (a phone switching apps, a network blip): the header shows
  **↻ reconnecting** and the app retries with backoff, up to every 30 s, with a fresh sign-in
  if the broker refused the old token. The banner offers **Reconnect now**.
- **Returning to the tab** reconnects straight away if the connection died while it was hidden.
- **Token expiry:** OpenF1 tokens last about an hour, so a couple of minutes before expiry the
  app signs in again and reconnects with the new token (needs "Stay signed in").
- Outside push-only mode, if push can't connect after three tries the app falls back to REST
  polling (which works fine outside the live-session lockdown).

## Claude insights

1. Get an API key at [platform.claude.com](https://platform.claude.com).
2. Settings ⚙︎ → paste it, pick a model (Opus 5.6 default; Haiku 5.5 is the cheap option). Opus 5.6 needs an Anthropic account with standard 30-day data retention; if yours has zero retention, pick Sonnet 5.6.
   A model saved from an older version is moved to its current equivalent automatically.
3. Hit **✦ Ask Claude** any time, or turn on auto-ask so Claude weighs in when something changes the race.

The key is stored in your browser's localStorage only and calls go directly
browser → api.anthropic.com. Don't paste it on a shared machine.

Claude's brief includes the team-radio log (who called, on which lap). The audio
itself isn't transcribed — the Claude API doesn't take audio — but radio-traffic
timing is a real strategy signal (bursts cluster around pit calls and strategy
switches), and Claude reads it together with the pit and tyre data.

## Race-weekend drill (e.g. Spa)

1. Sign in to OpenF1 once (Settings ⚙︎) — the token then refreshes itself all weekend.
2. Open the app before the session — the **Latest** button lands on the upcoming session
   with a countdown. Leave it open: polling runs, the driver list and timing appear on
   their own at lights out, and the screen stays awake while live (Wake Lock).
3. Watch the header: **● updating** (green) means data is flowing; **⚠ stalled** means
   the feed has gone quiet — check your connection or the OpenF1 status.
4. After any session: **Latest** → full replay with the race trace and intelligence feed.
5. Dry-run beforehand: pick last week's Grand Prix from the pickers and hit play, or press **Demo**.

## Development

`dev/mock-openf1.js` is a dependency-free Node server that serves this folder statically
*and* fakes the OpenF1 API with a canned 6-car race:

```bash
node web/dev/mock-openf1.js 8123
# open http://localhost:8123/index.html?api=http://localhost:8123/v1
```

The `?api=<base>` query param points the app at any OpenF1-shaped endpoint on your own
machine, on the site serving the page, or at openf1.org. Any other host is ignored (as it
is for `?mqtt=`), because the app sends your saved OpenF1 sign-in to that address.

`dev/verify.mjs` is the end-to-end test suite: it spawns the mock server and drives
the app in headless Chromium, asserting the replay, team-radio, demo, settings and
mobile-layout paths. CI (`.github/workflows/web-tests.yml`) runs it on every PR
touching `web/`.

`dev/verify-real.mjs` replays recordings of real 2026 sessions (the Monaco race, with a
safety car and a red flag; Abu Dhabi, with virtual safety cars; Las Vegas qualifying) and compares what the app shows, lap
by lap, with the raw data: tyres, retirements, flags, race distance, pit windows, signals,
key moments, pit stops, qualifying order and the official result. The recordings in `dev/recordings/` are OpenF1 data
([CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)), trimmed to the
columns the app reads; `node web/dev/record.mjs <session_key>` saves another.

To run both locally:

```bash
npm install --no-save playwright
npx playwright install chromium     # once
node web/dev/verify-real.mjs         # ~10 s
node web/dev/verify.mjs              # ~3 min
```

## Deploying to GitHub Pages

A workflow (`.github/workflows/pages.yml`) publishes this folder to GitHub Pages on every
push to `master` — the live URL at the top of this file updates itself a minute or two
after each merge. (If the repo is renamed, the URL changes to match; old links redirect.)
