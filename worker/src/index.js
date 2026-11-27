// Santa Circle API. One Durable Object per game, so sign-ups that land at the
// same moment (everyone taps the link in the group chat at once) can never
// overwrite each other. KV is eventually consistent and would lose joins.
//
// Public routes (no key):
//   POST /api/games                      create a game -> { id, adminKey, me? }
//   GET  /api/games/:id                  title, details, names who joined, status
//   POST /api/games/:id/join             { name, wish } -> { pid, token }
// Participant routes (Authorization: Bearer <token>):
//   GET/PUT/DELETE /api/games/:id/me     your entry, and once drawn, your person
// Organizer routes (X-Admin-Key: <adminKey>):
//   GET    /api/games/:id/admin          everyone, exclusions, status
//   PATCH  /api/games/:id/admin          edit title / budget / date / note
//   POST   /api/games/:id/admin/people   add someone by name -> their private link token
//   DELETE /api/games/:id/admin/people/:pid
//   POST   /api/games/:id/admin/relink/:pid   new private link for someone who lost theirs
//   POST   /api/games/:id/admin/exclusions     { a, b, both }
//   DELETE /api/games/:id/admin/exclusions     { a, b }
//   POST   /api/games/:id/admin/draw
//   POST   /api/games/:id/admin/undo
//   GET    /api/games/:id/admin/reveal?start=<pid>&upto=<k>

import { draw, isValidCircle } from "./draw.js";

const MAX_PEOPLE = 80;
const MAX_BODY = 8192;
const LIFETIME_MS = 200 * 24 * 3600 * 1000; // games delete themselves after ~6.5 months

const ALLOWED_ORIGINS = [
  "https://janniksin.github.io",
  "http://localhost:8788",
  "http://127.0.0.1:8788",
];

function cors(req) {
  const o = req.headers.get("Origin");
  const h = {
    "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,Authorization,X-Admin-Key",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
  if (o && ALLOWED_ORIGINS.includes(o)) h["Access-Control-Allow-Origin"] = o;
  return h;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
const err = (status, message, extra = {}) => json({ error: message, ...extra }, status);

const ALPHA = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function randomId(len) {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  let s = "";
  for (const b of bytes) s += ALPHA[b % ALPHA.length];
  return s;
}

async function readBody(req) {
  const text = await req.text();
  if (text.length > MAX_BODY) throw new Error("too_big");
  if (!text) return {};
  const v = JSON.parse(text);
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new SyntaxError("not an object");
  return v;
}

const clean = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "");
const cleanWish = (v) => (typeof v === "string" ? v.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").trim().slice(0, 600) : "");

function sameText(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export default {
  async fetch(req, env) {
    const c = cors(req);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: c });
    let res;
    try {
      res = await route(req, env);
    } catch (e) {
      res = e.message === "too_big" ? err(413, "Too much text.") :
            e instanceof SyntaxError ? err(400, "Bad request.") : err(500, "Something went wrong.");
    }
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(c)) out.headers.set(k, v);
    return out;
  },
};

async function route(req, env) {
  const url = new URL(req.url);
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts[0] !== "api" || parts[1] !== "games") return err(404, "Not found.");

  if (parts.length === 2) {
    if (req.method !== "POST") return err(405, "Method not allowed.");
    const body = await readBody(req);
    const id = randomId(10);
    const stub = env.GAMES.get(env.GAMES.idFromName(id));
    return stub.fetch("https://game/init", {
      method: "POST",
      body: JSON.stringify({ ...body, id }),
    });
  }

  const id = parts[2];
  if (!/^[A-Za-z0-9]{10}$/.test(id)) return err(404, "No such game.");
  const rest = "/" + parts.slice(3).join("/");
  if (rest === "/init") return err(404, "Not found.");
  const stub = env.GAMES.get(env.GAMES.idFromName(id));
  const inner = new Request("https://game" + rest + url.search, req);
  return stub.fetch(inner);
}

export class Game {
  constructor(ctx) {
    this.ctx = ctx;
    this.storage = ctx.storage;
  }

  async load() {
    if (this.g === undefined) this.g = (await this.storage.get("game")) || null;
    return this.g;
  }
  async save() {
    await this.storage.put("game", this.g);
  }

  async alarm() {
    await this.storage.deleteAll();
    this.g = null;
  }

  async fetch(req) {
    try {
      const body = ["POST", "PUT", "PATCH", "DELETE"].includes(req.method) ? await readBody(req) : {};
      return await this.handle(req, body);
    } catch (e) {
      if (e.message === "too_big") return err(413, "Too much text.");
      if (e instanceof SyntaxError) return err(400, "Bad request.");
      throw e;
    }
  }

  publicView(g) {
    return {
      id: g.id,
      title: g.title,
      budget: g.budget,
      date: g.date,
      note: g.note,
      status: g.status,
      names: g.people.map((p) => p.name),
    };
  }

  findByName(name) {
    const k = name.toLocaleLowerCase();
    return this.g.people.find((p) => p.name.toLocaleLowerCase() === k);
  }

  addPerson(name, wish) {
    const p = { pid: randomId(8), name, wish, token: randomId(24), joined: Date.now() };
    this.g.people.push(p);
    return p;
  }

  receiverOf(pid) {
    const o = this.g.order;
    const i = o.indexOf(pid);
    if (i < 0) return null;
    return this.g.people.find((p) => p.pid === o[(i + 1) % o.length]);
  }

  async handle(req, body) {
    const url = new URL(req.url);
    const path = url.pathname;
    const m = req.method;

    if (path === "/init" && m === "POST") {
      if (await this.load()) return err(409, "Game exists.");
      const b = body;
      const title = clean(b.title, 60) || "Secret Santa";
      this.g = {
        id: b.id,
        title,
        budget: clean(b.budget, 30),
        date: clean(b.date, 60),
        note: clean(b.note, 300),
        status: "open",
        adminKey: randomId(24),
        people: [],
        exclusions: [],
        order: null,
        created: Date.now(),
      };
      let me = null;
      const organizerName = clean(b.organizerName, 40);
      if (b.playing && organizerName) {
        const p = this.addPerson(organizerName, cleanWish(b.wish));
        me = { pid: p.pid, token: p.token };
      }
      await this.save();
      await this.storage.setAlarm(Date.now() + LIFETIME_MS);
      return json({ id: this.g.id, adminKey: this.g.adminKey, me }, 201);
    }

    const g = await this.load();
    if (!g) return err(404, "No such game. Check the link.");

    if (path === "/" && m === "GET") return json(this.publicView(g));

    if (path === "/join" && m === "POST") {
      if (g.status !== "open") return err(409, "The names have already been drawn. Ask the organizer to add you.");
      const b = body;
      const name = clean(b.name, 40);
      if (!name) return err(400, "Please enter your name.");
      if (this.findByName(name)) return err(409, `Someone named ${name} already joined. Add a last initial.`);
      if (g.people.length >= MAX_PEOPLE) return err(409, "This game is full.");
      const p = this.addPerson(name, cleanWish(b.wish));
      await this.save();
      return json({ pid: p.pid, token: p.token }, 201);
    }

    if (path === "/me") {
      const auth = req.headers.get("Authorization") || "";
      const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      const me = token && g.people.find((p) => sameText(p.token, token));
      if (!me) return err(403, "This private link is no longer valid. Ask the organizer for a new one.");
      if (m === "GET") {
        const out = { ...this.publicView(g), me: { pid: me.pid, name: me.name, wish: me.wish } };
        if (g.status === "drawn") {
          const r = this.receiverOf(me.pid);
          if (r) out.giftTo = { name: r.name, wish: r.wish };
        }
        return json(out);
      }
      if (m === "PUT") {
        const b = body;
        if (typeof b.wish === "string") me.wish = cleanWish(b.wish);
        if (typeof b.name === "string" && g.status === "open") {
          const name = clean(b.name, 40);
          if (!name) return err(400, "Name cannot be empty.");
          const other = this.findByName(name);
          if (other && other.pid !== me.pid) return err(409, `Someone named ${name} already joined.`);
          me.name = name;
        }
        await this.save();
        return json({ ok: true });
      }
      if (m === "DELETE") {
        if (g.status !== "open") return err(409, "Names are drawn. Ask the organizer to undo the draw first.");
        this.removePerson(me.pid);
        await this.save();
        return json({ ok: true });
      }
      return err(405, "Method not allowed.");
    }

    if (path === "/admin" || path.startsWith("/admin/")) {
      if (!sameText(req.headers.get("X-Admin-Key") || "", g.adminKey)) return err(403, "This organizer link is not valid.");
      return this.admin(req, url, path.slice(6) || "/", body);
    }

    return err(404, "Not found.");
  }

  removePerson(pid) {
    const g = this.g;
    g.people = g.people.filter((p) => p.pid !== pid);
    g.exclusions = g.exclusions.filter(([a, b]) => a !== pid && b !== pid);
  }

  adminView() {
    const g = this.g;
    return {
      ...this.publicView(g),
      people: g.people.map((p) => ({ pid: p.pid, name: p.name, hasWish: !!p.wish })),
      exclusions: g.exclusions,
    };
  }

  async admin(req, url, sub, body) {
    const g = this.g;
    const m = req.method;

    if (sub === "/" && m === "GET") return json(this.adminView());

    if (sub === "/" && m === "PATCH") {
      const b = body;
      if (typeof b.title === "string") g.title = clean(b.title, 60) || g.title;
      if (typeof b.budget === "string") g.budget = clean(b.budget, 30);
      if (typeof b.date === "string") g.date = clean(b.date, 60);
      if (typeof b.note === "string") g.note = clean(b.note, 300);
      await this.save();
      return json(this.adminView());
    }

    if (sub === "/people" && m === "POST") {
      if (g.status !== "open") return err(409, "Undo the draw before adding people.");
      const b = body;
      const name = clean(b.name, 40);
      if (!name) return err(400, "Enter a name.");
      if (this.findByName(name)) return err(409, `${name} is already in.`);
      if (g.people.length >= MAX_PEOPLE) return err(409, "This game is full.");
      const p = this.addPerson(name, "");
      await this.save();
      return json({ ...this.adminView(), added: { pid: p.pid, token: p.token } }, 201);
    }

    let mm = sub.match(/^\/people\/([A-Za-z0-9]{8})$/);
    if (mm && m === "DELETE") {
      if (g.status !== "open") return err(409, "Undo the draw before removing people.");
      this.removePerson(mm[1]);
      await this.save();
      return json(this.adminView());
    }

    mm = sub.match(/^\/relink\/([A-Za-z0-9]{8})$/);
    if (mm && m === "POST") {
      const p = g.people.find((x) => x.pid === mm[1]);
      if (!p) return err(404, "No such person.");
      p.token = randomId(24);
      await this.save();
      return json({ pid: p.pid, token: p.token });
    }

    if (sub === "/exclusions" && (m === "POST" || m === "DELETE")) {
      if (g.status !== "open") return err(409, "Undo the draw before changing who can't get whom.");
      const b = body;
      const pids = new Set(g.people.map((p) => p.pid));
      if (!pids.has(b.a) || !pids.has(b.b) || b.a === b.b) return err(400, "Pick two different people.");
      const pairs = b.both ? [[b.a, b.b], [b.b, b.a]] : [[b.a, b.b]];
      for (const [x, y] of pairs) {
        g.exclusions = g.exclusions.filter(([p, q]) => !(p === x && q === y));
        if (m === "POST") g.exclusions.push([x, y]);
      }
      await this.save();
      return json(this.adminView());
    }

    if (sub === "/draw" && m === "POST") {
      if (g.status === "drawn") return err(409, "Already drawn.");
      const ids = g.people.map((p) => p.pid);
      const r = draw(ids, g.exclusions);
      if (!r.ok) {
        const names = (r.people || []).map((pid) => g.people.find((p) => p.pid === pid)?.name).filter(Boolean);
        return err(422, r.message, { code: r.code, people: names });
      }
      if (!isValidCircle(ids, g.exclusions, r.order)) return err(500, "Draw check failed. Try again.");
      g.order = r.order;
      g.status = "drawn";
      g.drawnAt = Date.now();
      await this.save();
      return json(this.adminView());
    }

    if (sub === "/undo" && m === "POST") {
      g.order = null;
      g.status = "open";
      await this.save();
      return json(this.adminView());
    }

    if (sub === "/reveal" && m === "GET") {
      if (g.status !== "drawn") return err(409, "Draw names first.");
      const o = g.order;
      const n = o.length;
      const startPid = url.searchParams.get("start");
      let i = o.indexOf(startPid);
      if (i < 0) return err(400, "Pick who opens first.");
      const upto = Math.max(0, Math.min(n, parseInt(url.searchParams.get("upto") || "0", 10) || 0));
      // sequence[0] opens first; sequence[k+1] is the one who gave to sequence[k],
      // and is the next to open. sequence[n] is the start again: circle closed.
      const seq = [];
      for (let k = 0; k <= upto; k++) {
        const pid = o[(((i - k) % n) + n) % n];
        seq.push(g.people.find((p) => p.pid === pid).name);
      }
      return json({ total: n, sequence: seq, done: upto >= n });
    }

    return err(404, "Not found.");
  }
}
