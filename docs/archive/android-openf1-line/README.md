# Archive: the Android OpenF1 line (PR #1)

**Status:** archived December 2026. Not maintained, not built in CI.
The web app in [`web/`](../../../web/) is the product; it already installs on
Android as a PWA.

In July 2026 a separate session took the native Android app further than
`master` has it. That work lived in
[PR #1](https://github.com/robhall1990/ProjectApex/pull/1) on branch
`claude/project-apex-review-7c9s4g`. It was never merged, and by December it
conflicted with `master`. This folder keeps its planning documents and records
what the code did, so nothing is lost by closing the PR.

## What's here

| File | What it is |
|---|---|
| [Roadmap.md](Roadmap.md) | Strategic view: the five gaps between prototype and a product people pay for, and a four-phase route (Don't ship broken → Credible beta → Commercial product → Moat and scale). |
| [ExecutionPlan.md](ExecutionPlan.md) | Ticket-level plan for Phases 0–1 (Android APX-014 to APX-029), with acceptance criteria. |
| [Desktop.md](Desktop.md) | The Compose Desktop developer tool that exercised the shared engine without an Android device. |

## What the code did

Seven commits on top of `2d98351` (APX-012), 59 files, +2,847 lines:

| Commit | Change |
|---|---|
| `f4de73e` | Live F1 data via OpenF1 (Retrofit client, DTOs, defensive `RaceState` mapper, track status, Live Session card in Settings) |
| `241f8b3` | Added `Roadmap.md` and `ExecutionPlan.md` |
| `4d87225` | Gitignore for local worktree state |
| `b6c18b5` | Release build integrity: proguard keep rules, debug-gated HTTP logging |
| `b18c19c` | Incremental polling for `/position`, `/intervals`, `/laps` |
| `7509815` | Lifecycle-aware polling (pauses when backgrounded) |
| `6b6de01` | Extracted the engine into a plain Kotlin/JVM `:core` module and added a `:desktop` Compose Desktop target |

None of it was ever built or run on a device: that session's sandbox couldn't
download the Android toolchain, so the release build and live-feed mapping were
implemented but unverified.

## Recovering the code

Closing a pull request keeps its commits. Either of these restores it:

```bash
git fetch origin claude/project-apex-review-7c9s4g     # the branch, while it exists
git fetch origin pull/1/head:android-openf1-line       # GitHub keeps this ref permanently
```

The tip commit is `6b6de01`.

## Ticket numbering

This line and the web app both used APX-013 onward for different work, so the
numbers collide. When citing archived tickets, say "Android APX-0xx". Web work
on `master` continues from APX-033.

## Ideas that still apply to the web app

| From the roadmap | Status in `web/` |
|---|---|
| Incremental, lifecycle-aware polling | Done: cursor-based polling, tab-visibility handling, wake lock |
| Team colours and driver identity | In progress: self-updating driver grid (APX-033) |
| Per-car progress around the lap ("ribbon") | Planned: the unwrapped-lap ribbon |
| Golden replay fixtures recorded from real sessions | Open: the test mock is synthetic and has drifted from real MQTT data |
| Provider abstraction (don't hard-wire OpenF1) | Open |
| Race alerts via notifications | Open |
| **Legal footing:** F1 data and trademark rights need real advice before any money changes hands | Open, and applies to the web app exactly as it did to Android |
