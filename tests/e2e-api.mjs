// End-to-end API run with 5 fake people. Usage:
//   node tests/e2e-api.mjs http://127.0.0.1:8787
//   node tests/e2e-api.mjs https://santa-circle.janniksin.workers.dev
import assert from "node:assert/strict";

const API = process.argv[2] || "http://127.0.0.1:8787";
const ORIGIN = "https://janniksin.github.io";

async function call(path, { method = "GET", body, token, admin } = {}) {
  const headers = { Origin: ORIGIN };
  if (body) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = "Bearer " + token;
  if (admin) headers["X-Admin-Key"] = admin;
  const res = await fetch(API + path, { method, headers, body: body && JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, cors: res.headers.get("access-control-allow-origin") };
}
const ok = (r, s = 200) => { assert.equal(r.status, s, JSON.stringify(r.data)); return r.data; };
const log = (m) => console.log("  ok  " + m);

// 1. Organizer creates the game and plays.
const created = ok(await call("/api/games", { method: "POST", body: { title: "Test Exchange", budget: "$20", date: "Dec 24", organizerName: "Alder", playing: true, wish: "socks" } }), 201);
const { id, adminKey } = created;
const tokens = { Alder: created.me.token };
log(`created game ${id}, organizer playing`);
const cors = await call(`/api/games/${id}`);
assert.equal(cors.cors, ORIGIN);
log("CORS header present for the Pages origin");

// 2. Four more join at the same instant (race test for the Durable Object).
const joiners = ["Birch", "Cedar", "Dogwood", "Elm"];
const joins = await Promise.all(joiners.map((name) => call(`/api/games/${id}/join`, { method: "POST", body: { name, wish: name + " wants a book" } })));
joins.forEach((r, i) => { tokens[joiners[i]] = ok(r, 201).token; });
const pub = ok(await call(`/api/games/${id}`));
assert.equal(pub.names.length, 5, "a simultaneous join was lost");
log("4 simultaneous joins, all 5 present");

// 3. Duplicate name and bad keys refused.
assert.equal((await call(`/api/games/${id}/join`, { method: "POST", body: { name: "birch" } })).status, 409);
assert.equal((await call(`/api/games/${id}/admin`, { admin: "wrong" })).status, 403);
assert.equal((await call(`/api/games/${id}/me`, { token: "wrong" })).status, 403);
assert.equal((await call(`/api/games/${id}/init`, { method: "POST", body: {} })).status, 404);
log("duplicate name, wrong admin key, wrong token, /init all refused");

// 4. Before the draw, nobody has a person.
assert.equal(ok(await call(`/api/games/${id}/me`, { token: tokens.Birch })).giftTo, undefined);

// 5. Exclusions: Alder and Birch a couple (both ways), Cedar can't get Dogwood.
let adm = ok(await call(`/api/games/${id}/admin`, { admin: adminKey }));
const pid = Object.fromEntries(adm.people.map((p) => [p.name, p.pid]));
ok(await call(`/api/games/${id}/admin/exclusions`, { method: "POST", admin: adminKey, body: { a: pid.Alder, b: pid.Birch, both: true } }));
adm = ok(await call(`/api/games/${id}/admin/exclusions`, { method: "POST", admin: adminKey, body: { a: pid.Cedar, b: pid.Dogwood, both: false } }));
assert.equal(adm.exclusions.length, 3);
log("3 exclusion rules saved");

// 6. Draw.
adm = ok(await call(`/api/games/${id}/admin/draw`, { method: "POST", admin: adminKey }));
assert.equal(adm.status, "drawn");
assert.equal(adm.order, undefined, "admin view must not leak the circle");
assert.equal((await call(`/api/games/${id}/join`, { method: "POST", body: { name: "Late" } })).status, 409);
log("drawn; late join refused; admin view does not leak who has whom");

// 7. Each person sees only their own person; together they form one circle.
const giftTo = {};
for (const [name, token] of Object.entries(tokens)) {
  const me = ok(await call(`/api/games/${id}/me`, { token }));
  assert.equal(me.me.name, name);
  giftTo[name] = me.giftTo.name;
  assert.ok(me.giftTo.wish.length > 0);
}
const bad = [["Alder", "Birch"], ["Birch", "Alder"], ["Cedar", "Dogwood"]];
for (const [a, b] of bad) assert.notEqual(giftTo[a], b, `${a} got excluded ${b}`);
for (const n of Object.keys(giftTo)) assert.notEqual(giftTo[n], n);
let cur = "Alder", steps = 0;
do { cur = giftTo[cur]; steps++; } while (cur !== "Alder" && steps < 10);
assert.equal(steps, 5, "not one single circle");
log("circle: " + (() => { let c = "Alder", s = ["Alder"]; for (let i = 0; i < 5; i++) { c = giftTo[c]; s.push(c); } return s.join(" -> "); })());

// 8. Party reveal walks the circle backwards and closes on the start.
const rev = ok(await call(`/api/games/${id}/admin/reveal?start=${pid.Cedar}&upto=5`, { admin: adminKey }));
assert.equal(rev.sequence.length, 6);
assert.equal(rev.sequence[0], "Cedar");
assert.equal(rev.sequence[5], "Cedar");
assert.ok(rev.done);
for (let k = 0; k < 5; k++) assert.equal(giftTo[rev.sequence[k + 1]], rev.sequence[k], "reveal step is not the real giver");
const partial = ok(await call(`/api/games/${id}/admin/reveal?start=${pid.Cedar}&upto=1`, { admin: adminKey }));
assert.equal(partial.sequence.length, 2);
log("reveal order: " + rev.sequence.join(" <- opened, Santa was ").replace(/^/, "") );
log("reveal only returns the steps asked for");

// 9. Relink: old link dies, new one works.
const re = ok(await call(`/api/games/${id}/admin/relink/${pid.Elm}`, { method: "POST", admin: adminKey }));
assert.equal((await call(`/api/games/${id}/me`, { token: tokens.Elm })).status, 403);
assert.equal(ok(await call(`/api/games/${id}/me`, { token: re.token })).giftTo.name, giftTo.Elm);
log("relink replaces a lost link, same person");

// 10. Undo, make it impossible, see the refusal.
ok(await call(`/api/games/${id}/admin/undo`, { method: "POST", admin: adminKey }));
for (const other of ["Birch", "Cedar", "Dogwood", "Elm"]) {
  await call(`/api/games/${id}/admin/exclusions`, { method: "POST", admin: adminKey, body: { a: pid.Alder, b: pid[other], both: false } });
}
const imp = await call(`/api/games/${id}/admin/draw`, { method: "POST", admin: adminKey });
assert.equal(imp.status, 422);
assert.deepEqual(imp.data.people, ["Alder"]);
log("impossible exclusions refused, names the blocked person: " + imp.data.error);

// 11. Leave + wishlist edit.
ok(await call(`/api/games/${id}/me`, { method: "PUT", token: tokens.Dogwood, body: { wish: "new wish" } }));
ok(await call(`/api/games/${id}/me`, { method: "DELETE", token: tokens.Dogwood }));
assert.equal(ok(await call(`/api/games/${id}`)).names.length, 4);
log("wishlist edit and leave work before a draw");

console.log(`\nALL PASSED against ${API} (game ${id})`);
