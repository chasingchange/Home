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
- and report what changed.
