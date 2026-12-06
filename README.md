> **Retired 2026-12-05.** The group used another service; the site now serves a retired notice and a kill-switch service worker that removes only Santa Circle's own cache. The Worker code is kept below for reference. Repository archived (read-only), not deleted.

# Santa Circle

Secret Santa where the draw is always **one single circle** through everyone, so the
party reveal chains: whoever opens a gift guesses, their Santa is revealed, and that
Santa opens next, all the way around until it is back to the first person.

- Organizer creates a game and shares one link. People sign up with a name and wishlist.
- Organizer sets "who can't get whom" (one way or both ways) and draws.
- Each person's private page shows only who they give to (tap to reveal).
- Party reveal mode steps around the circle one Santa at a time, so the organizer can play too.

## Layout
- `index.html`, `app.js`, `app.css`, `sw.js`: static front end (GitHub Pages).
- `worker/`: Cloudflare Worker API, one Durable Object per game (no lost sign-ups when
  everyone joins at once). Games delete themselves after about 200 days.
- `worker/src/draw.js`: the draw. Rejection sampling first (uniform over valid circles),
  then a complete backtracking search, which finds a circle or proves none exists.

## Tests
- `node --test tests/draw.test.mjs`: 10,000 random draws (one circle, never self, never an
  excluded pair), brute-force cross-check of the "impossible" verdict, uniformity check.
- `node tests/e2e-api.mjs <api-base>`: 5 fake people end to end against a running worker.
- Local: `cd worker && npx wrangler dev --port 8787`, `python -m http.server 8788`, open
  `http://127.0.0.1:8788/?api=http://127.0.0.1:8787` (the `api` override sticks in localStorage).

Test fixtures use tree names only. No real names in this repo.
