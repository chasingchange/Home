# Chasing Change — notes for Claude

## Portal tour (keep it current)

The client portal has a short guided tour (`client-portal/tour.js`), started
from the "Portal Tour" card at the top of the Start Line. A bouncing arrow and a
spotlight point at each stop while a bubble explains it.

**Whenever you add, rename, move or remove anything a client sees in the portal**
(a new tab, a new card on the Start Line, a new core page, a new Body tool…):

1. Update `STEPS` in `client-portal/tour.js`: add the stop in the order a client
   would meet it, fix its selector, or remove it. Keep each stop to one or two
   short sentences, in plain words.
2. Bump `TOUR_VERSION` when a stop is added, so clients who already took the
   tour see "New stops added" on the card.
3. Bump the `tour.js?v=` cache-buster in `client-portal/index.html`.
4. Mention the tour change in the PR description.

Keep the whole tour around 2 minutes: roughly 15 stops at most. If it grows past
that, fold related stops together rather than adding more.

A stop whose target isn't on the page is skipped automatically, so stops for
tabs a client doesn't have (or coach-only things) never show. Don't point the
tour at coach-only UI.

### Tour audit

When asked for a "tour audit" (or about once a month when working on the
portal), compare `STEPS` against the client-facing tabs and Start Line cards in
`client-portal/index.html` and the core pages (`client-portal/body/`, `mind/`,
`life/`), then:

- add stops for anything clients use that the tour misses,
- remove or fix stops whose selectors no longer match,
- reword any stop whose description is out of date,
- check each tool tour in `shared-tool-tour.js` against its tool page the
  same way (see "Tool tours" below),
- and report what changed.

## Tool tours (keep them current)

Every tool in the Body / Art / Mind / Soul / Career / Life menus has a
**"Take a tour"** button in the same spot on its page: bottom-left corner. It
runs a 30–60 second walk-through of that tool (spotlight + bouncing arrow +
a bubble per stop). All tours live in one file, `shared-tool-tour.js`, which
`shared-global-nav.js` loads on every page; the button only shows on pages
that have a tour.

**Whenever you add, remove, rename or move a tool, or add, remove or change a
feature a user sees in one** (a new input, mode, button, section, export…):

1. Update that tool's entry in `TOURS` in `shared-tool-tour.js`: add the stop
   in the order a user meets it, fix its selector, reword it, or remove it.
   Keep each stop to one or two short sentences, in plain words.
2. New tool: add a tour with the same id and `path` as in `shared-tools.js`.
   Retired tool: delete its tour.
3. Bump that tour's `v` when stops are added or meaningfully changed, so
   people who already took it see the red "New" dot on the button again.
4. Bump the `shared-tool-tour.js?v=` cache-buster in `shared-global-nav.js`.
5. Run `node scripts/check-tool-links.js`: it fails if a tool has no tour, a
   tour's path doesn't match, or a tour is left over for a removed tool.
6. Mention the tour change in the PR description.

Keep each tour short: about 4–9 stops. A stop whose target isn't on the page
(or is hidden right now, e.g. another mode or a coach-only control) is
skipped automatically. A stop with no `target` shows in the middle of the
screen (use one to open and, if useful, one to close). Use `area` to
spotlight a whole card around a small input. Don't move the button to a
different spot on one tool: the point is it's always in the same place.

The client portal's own tour is separate: see "Portal tour" above.
