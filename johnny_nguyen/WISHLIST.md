# Wishlist

Designed but not built. Each entry is complete enough to start from cold — the
decisions are already made and the reasoning is written down, so picking one up
is an implementation job, not a second brainstorm.

Remove an entry when it ships.

---

## Insights tab — statistical view of what got done

**Status:** designed 2026-09-19, not started. ~45 minutes.

A fourth career screen. The dashboard answers "am I moving this week" and
achievements answers "what can I show a manager". Neither answers "how much have
I actually done, in numbers, over a year" — that is this screen.

### Decisions already taken

- **Additive.** `CompletionTrend`, `QuarterBurnup` and `CompetencyBalance` stay
  exactly where they are. Insights is a deeper screen, not a new home for the
  charts the other two screens are built around.
- **No time control.** Three fixed stacked sections — this week, this month,
  this year — then the charts. Nothing to configure, you scroll. A period
  switcher was considered and rejected: it shows one scale at a time and adds
  client state to a screen whose whole job is showing you everything at once.
- **Four counts per period:** tasks completed, wins logged, milestones
  completed, goals closed. The goals row will usually read 0 on the week. That
  is fine and is not styled as a miss.

### Routes

`/career/insights` (public, read-only) and `/career/admin/insights` (gated),
mirroring the achievements pair — the admin copy renders the identical tree, so
there is no second copy of the screen to keep in step. One `NAV` entry in
`SideNav.tsx`.

Both routes need a `loading.tsx`. `scripts/check-nav.ts` discovers career routes
from the filesystem and fails the build without one.

### Data

`loadDashboard()` already returns goals, milestones, tasks, wins, competencies
and the server's `today`. No new query, no schema change, nothing to migrate.

### New pure module — `src/lib/career/insights.ts`

No React, no drizzle, no `node:` anything, so `scripts/check-insights.ts` can
assert on it directly the way `check-career-logic.ts` does.

1. `periodCounts(source, today)` — the three rows. Week starts Monday via
   `startOfWeek` from `WeeklyReview/digest`, which is already the one shared
   definition and is what `CompletionTrend` bars off; a second definition here
   would let the chart and the row disagree about which Monday it is. Month and
   year are `date.slice(0, 7)` and `date.slice(0, 4)` string prefixes — the same
   string arithmetic `windowStart` uses, and the reason every date column in this
   app is an ISO string rather than a `Date`.
2. `monthlySeries(source, today, 12)` — twelve buckets of
   `{ month, label, tasks, wins, milestones }`.
3. `yearTotals(source)` — one row per calendar year that has anything in it.

### Components — `src/app/career/_components/Insights/`

| Component | What it is |
| --- | --- |
| `PeriodTotals` | Week / month / year × four counts. Plain HTML grid, no SVG. |
| `MonthlyTrend` | The chart. Hand-written SVG, `preserveAspectRatio="none"` plus `vector-effect="non-scaling-stroke"`, every label HTML beside the marks — the `QuarterBurnup` idiom exactly. |
| `YearTable` | Year-by-year totals. Plain HTML table. |

### The one real design problem: scale

Tasks run 10–40 a month, wins run 0–5. Plotted on one axis the wins line is a
flat smear along the baseline and the chart answers nothing.

**Resolution: two stacked panels sharing one x-axis** — tasks above, wins below,
each with its own scale, months labelled once at the bottom. A dual axis would
fix the picture by lying about the comparison, and this codebase does not have a
chart that decorates.

### Deliberately left out

- **Milestones as a third line.** `QuarterBurnup`'s own header is "two lines,
  and the spec says two lines, no more". Milestones appear in the period counts
  and the year table instead.
- **Streaks, best-month markers, deltas against last period.**
  `CompletionTrend` is explicit that nothing in this app renders a quiet week as
  a debt, and a "best month" marker is exactly that in a nicer font.

### Open question

The 12-month window will be mostly empty for a while — the career tables are
only a few commits old. Fixed at 12 months is the recommendation, on the same
principle as `CompetencyBalance` drawing its zero bars: the empty stretch is the
finding. Starting the axis at the first dated row instead is the alternative,
and is a one-line change to `monthlySeries` if the emptiness reads as broken
rather than as true.

### Verification

`scripts/check-insights.ts` covering the week boundary, the month rollover, the
year edge and empty input, wired into the `check` script in `package.json`. Then
`npm run build` and a look at the real screen.
