import { test } from "node:test";
import assert from "node:assert/strict";
import { draw, isValidCircle } from "../worker/src/draw.js";

// Small seeded PRNG so failures reproduce.
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const people = (n) => Array.from({ length: n }, (_, i) => "p" + i);

function randomExclusions(ids, density, rand) {
  const ex = [];
  for (const a of ids) for (const b of ids) if (a !== b && rand() < density) ex.push([a, b]);
  return ex;
}

// Does any single circle exist? Brute force over orders with ids[0] fixed.
function bruteHasCircle(ids, ex) {
  const bad = new Set(ex.map(([g, r]) => g + ">" + r));
  const rest = ids.slice(1);
  const perm = (arr, k) => {
    if (k === arr.length) {
      const o = [ids[0], ...arr];
      for (let i = 0; i < o.length; i++) if (bad.has(o[i] + ">" + o[(i + 1) % o.length])) return false;
      return true;
    }
    for (let i = k; i < arr.length; i++) {
      [arr[k], arr[i]] = [arr[i], arr[k]];
      if (perm(arr, k + 1)) return true;
      [arr[k], arr[i]] = [arr[i], arr[k]];
    }
    return false;
  };
  return perm(rest, 0);
}

test("10,000 random draws: always one circle, never self, never excluded", () => {
  const rand = mulberry32(1);
  let found = 0;
  for (let t = 0; t < 10000; t++) {
    const n = 3 + Math.floor(rand() * 28); // 3..30 people
    const ids = people(n);
    const ex = randomExclusions(ids, rand() * 0.3, rand);
    const r = draw(ids, ex, rand);
    if (r.ok) {
      found++;
      assert.ok(isValidCircle(ids, ex, r.order), `bad circle n=${n} t=${t}`);
      // Single circle: following "gives to" from anyone visits all n before returning.
      const next = new Map(r.order.map((id, i) => [id, r.order[(i + 1) % n]]));
      let cur = ids[0], steps = 0;
      do { cur = next.get(cur); steps++; } while (cur !== ids[0] && steps <= n);
      assert.equal(steps, n, "split into more than one loop");
    } else {
      assert.ok(["impossible", "too_hard"].includes(r.code));
    }
  }
  assert.ok(found > 9000, `found only ${found}`);
});

test("small groups: draw says impossible exactly when brute force finds no circle", () => {
  const rand = mulberry32(7);
  let impossible = 0;
  for (let t = 0; t < 3000; t++) {
    const n = 3 + Math.floor(rand() * 5); // 3..7
    const ids = people(n);
    const ex = randomExclusions(ids, rand() * 0.7, rand);
    const r = draw(ids, ex, rand);
    const truth = bruteHasCircle(ids, ex);
    assert.equal(r.ok, truth, `n=${n} t=${t} ex=${JSON.stringify(ex)}`);
    if (!r.ok) { impossible++; assert.equal(r.code, "impossible"); }
  }
  assert.ok(impossible > 100, "test never exercised the impossible path");
});

test("heavy exclusions that defeat sampling still resolve through the search", () => {
  // 12 people forced into one specific ring: each may only give to the next.
  const ids = people(12);
  const ex = [];
  for (let a = 0; a < 12; a++) for (let b = 0; b < 12; b++) if (a !== b && b !== (a + 1) % 12) ex.push([ids[a], ids[b]]);
  const r = draw(ids, ex, mulberry32(3));
  assert.ok(r.ok);
  assert.ok(isValidCircle(ids, ex, r.order));
});

test("couples excluded both ways, 20 people in 10 couples", () => {
  const ids = people(20);
  const ex = [];
  for (let i = 0; i < 20; i += 2) ex.push([ids[i], ids[i + 1]], [ids[i + 1], ids[i]]);
  const rand = mulberry32(11);
  for (let t = 0; t < 2000; t++) {
    const r = draw(ids, ex, rand);
    assert.ok(r.ok && isValidCircle(ids, ex, r.order));
  }
});

test("names who is blocked when someone can give to nobody", () => {
  const ids = ["a", "b", "c", "d"];
  const r = draw(ids, [["a", "b"], ["a", "c"], ["a", "d"]]);
  assert.equal(r.ok, false);
  assert.equal(r.code, "impossible");
  assert.deepEqual(r.people, ["a"]);
});

test("fewer than 3 people is refused", () => {
  assert.equal(draw(["a", "b"]).code, "too_few");
});

test("no exclusions: every circle equally likely (4 people, 6 circles)", () => {
  const ids = people(4);
  const rand = mulberry32(5);
  const counts = new Map();
  const N = 60000;
  for (let t = 0; t < N; t++) {
    const o = draw(ids, [], rand).order;
    const k = o.indexOf("p0");
    const key = [...o.slice(k), ...o.slice(0, k)].join(",");
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  assert.equal(counts.size, 6);
  for (const c of counts.values()) assert.ok(Math.abs(c / N - 1 / 6) < 0.01, `skewed: ${c}`);
});
