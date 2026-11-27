// The draw: one continuous circle through everyone, honoring exclusions.
//
// Returns { ok: true, order } where order[i] gives to order[i + 1] and the
// last person gives to order[0]. Because it is a single circle, the party
// reveal walks it backwards: a receiver guesses, their giver is revealed, and
// that giver is the next receiver, until it comes back to the start.
//
// Or { ok: false, code, message, people? } when no circle exists.
//
// Method: first, plain rejection sampling (shuffle everyone into a ring and
// check it). A random shuffle read as a ring is a uniformly random circle, so
// when exclusions are light (the normal case) every valid circle is equally
// likely. Only if that keeps failing does it fall back to a complete
// backtracking search, which either finds a circle or proves there is none.

export const SAMPLE_TRIES = 4000;
export const SEARCH_BUDGET = 3_000_000;

function shuffle(a, rand) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// exclusions: array of [giver, receiver] pairs meaning "giver must not get receiver".
export function draw(ids, exclusions = [], rand = Math.random) {
  const n = ids.length;
  if (n < 3) {
    return { ok: false, code: "too_few", message: "You need at least 3 people for a circle." };
  }
  if (new Set(ids).size !== n) {
    return { ok: false, code: "bad_input", message: "Duplicate participant." };
  }
  const idx = new Map(ids.map((id, i) => [id, i]));
  // can[a][b] = a may give to b
  const can = ids.map((_, a) => ids.map((_, b) => a !== b));
  for (const [g, r] of exclusions) {
    if (idx.has(g) && idx.has(r)) can[idx.get(g)][idx.get(r)] = false;
  }

  // Quick necessary checks with a readable reason.
  const noOut = [], noIn = [];
  for (let a = 0; a < n; a++) {
    let out = 0, inn = 0;
    for (let b = 0; b < n; b++) { if (can[a][b]) out++; if (can[b][a]) inn++; }
    if (!out) noOut.push(ids[a]);
    if (!inn) noIn.push(ids[a]);
  }
  if (noOut.length) {
    return { ok: false, code: "impossible", message: "Some people are blocked from giving to everyone.", people: noOut };
  }
  if (noIn.length) {
    return { ok: false, code: "impossible", message: "Some people are blocked from receiving from everyone.", people: noIn };
  }

  // 1. Rejection sampling: uniform over all valid circles.
  const ring = ids.map((_, i) => i);
  for (let t = 0; t < SAMPLE_TRIES; t++) {
    shuffle(ring, rand);
    let good = true;
    for (let i = 0; i < n; i++) {
      if (!can[ring[i]][ring[(i + 1) % n]]) { good = false; break; }
    }
    if (good) return { ok: true, order: ring.map((i) => ids[i]) };
  }

  // 2. Complete backtracking search from a random start.
  const start = Math.floor(rand() * n);
  const path = [start];
  const used = new Array(n).fill(false);
  used[start] = true;
  let steps = 0;
  let outOfBudget = false;

  // Every unplaced person must still be reachable from someone who can come
  // before them and must still be able to hand off to someone after them.
  function feasible(last) {
    for (let v = 0; v < n; v++) {
      if (used[v]) continue;
      let hasIn = can[last][v], hasOut = can[v][start];
      for (let u = 0; u < n && !(hasIn && hasOut); u++) {
        if (used[u] || u === v) continue;
        if (can[u][v]) hasIn = true;
        if (can[v][u]) hasOut = true;
      }
      if (!hasIn || !hasOut) return false;
    }
    return true;
  }

  function dfs() {
    if (++steps > SEARCH_BUDGET) { outOfBudget = true; return false; }
    const last = path[path.length - 1];
    if (path.length === n) return can[last][start];
    const next = [];
    for (let v = 0; v < n; v++) if (!used[v] && can[last][v]) next.push(v);
    shuffle(next, rand);
    for (const v of next) {
      used[v] = true; path.push(v);
      if (feasible(v) && dfs()) return true;
      if (outOfBudget) return false;
      used[v] = false; path.pop();
    }
    return false;
  }

  if (feasible(start) && dfs()) return { ok: true, order: path.map((i) => ids[i]) };
  if (outOfBudget) {
    return { ok: false, code: "too_hard", message: "Could not find a circle with these exclusions. Try removing one." };
  }
  return { ok: false, code: "impossible", message: "These exclusions make one single circle impossible. Remove one and try again." };
}

// Check an order against the rules. Used by the tests and by the worker as a
// last guard before saving a draw.
export function isValidCircle(ids, exclusions, order) {
  if (!Array.isArray(order) || order.length !== ids.length) return false;
  if (new Set(order).size !== ids.length) return false;
  const all = new Set(ids);
  if (!order.every((id) => all.has(id))) return false;
  const bad = new Set(exclusions.map(([g, r]) => g + "\u0000" + r));
  for (let i = 0; i < order.length; i++) {
    const g = order[i], r = order[(i + 1) % order.length];
    if (g === r || bad.has(g + "\u0000" + r)) return false;
  }
  return true;
}
