// Santa Circle front end. Hash routes:
//   #/                     home: start a game, your saved games
//   #/g/ID                 join page (the link you share)
//   #/g/ID/me/TOKEN        your private page: who you give to
//   #/g/ID/admin/KEY       organizer page
//   #/g/ID/reveal/KEY      party reveal, steps around the circle

const DEFAULT_API = "https://santa-circle.janniksin.workers.dev";
// ?api= override is for local development only. Anywhere else it is ignored
// and wiped, so a crafted link can never point someone's keys at another server.
const IS_LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);
if (IS_LOCAL) {
  const qsApi = new URLSearchParams(location.search).get("api");
  if (qsApi) localStorage.setItem("santa.api", qsApi);
} else {
  localStorage.removeItem("santa.api");
}
const API = (IS_LOCAL && localStorage.getItem("santa.api")) || DEFAULT_API;

const app = document.getElementById("app");
let pollTimer = null;
let currentAdmin = null;

// ---------- small helpers ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const $ = (sel, root = app) => root.querySelector(sel);
const $$ = (sel, root = app) => [...root.querySelectorAll(sel)];
const base = () => location.origin + location.pathname;
const joinLink = (id) => `${base()}#/g/${id}`;
const meLink = (id, token) => `${base()}#/g/${id}/me/${token}`;
const adminLink = (id, key) => `${base()}#/g/${id}/admin/${key}`;

function saved() {
  try { return JSON.parse(localStorage.getItem("santa.games") || "{}"); } catch { return {}; }
}
function remember(id, patch) {
  const all = saved();
  all[id] = { ...(all[id] || {}), ...patch, seen: Date.now() };
  localStorage.setItem("santa.games", JSON.stringify(all));
}
function forget(id, field) {
  const all = saved();
  if (!all[id]) return;
  delete all[id][field];
  if (!all[id].admin && !all[id].token) delete all[id];
  localStorage.setItem("santa.games", JSON.stringify(all));
}

async function api(path, { method = "GET", body, token, admin } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = "Bearer " + token;
  if (admin) headers["X-Admin-Key"] = admin;
  let res;
  try {
    res = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw Object.assign(new Error("Can't reach the server. Check your connection and try again."), { status: 0 });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || "Something went wrong."), { status: res.status, data });
  return data;
}

function flash(el, msg, kind = "err") {
  el.textContent = msg;
  el.className = "msg " + kind;
  el.hidden = !msg;
}

async function copy(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const t = document.createElement("textarea");
    t.value = text; document.body.appendChild(t); t.select();
    document.execCommand("copy"); t.remove();
  }
  const old = btn.textContent;
  btn.textContent = "Copied";
  setTimeout(() => (btn.textContent = old), 1400);
}

// Two-tap confirm instead of a browser dialog.
function confirmTap(btn, label, action) {
  btn.addEventListener("click", async () => {
    if (btn.dataset.armed) {
      delete btn.dataset.armed;
      clearTimeout(btn._t);
      await action();
      return;
    }
    btn.dataset.armed = "1";
    const old = btn.textContent;
    btn.textContent = label;
    btn._t = setTimeout(() => { delete btn.dataset.armed; btn.textContent = old; }, 3500);
  });
}

function busy(btn, on) {
  btn.disabled = on;
  btn.classList.toggle("busy", on);
}

function details(g) {
  const bits = [];
  if (g.budget) bits.push(`<span>Budget <b>${esc(g.budget)}</b></span>`);
  if (g.date) bits.push(`<span>When <b>${esc(g.date)}</b></span>`);
  return (bits.length ? `<p class="meta">${bits.join("")}</p>` : "") + (g.note ? `<p class="note">${esc(g.note)}</p>` : "");
}

function errorPage(msg) {
  app.innerHTML = `<section class="card"><h1>Hmm.</h1><p>${esc(msg)}</p><a class="btn ghost" href="#/">Home</a></section>`;
}

// ---------- router ----------
function router() {
  clearInterval(pollTimer);
  window.scrollTo(0, 0);
  const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  if (parts[0] === "g" && parts[1]) {
    const id = parts[1];
    if (parts[2] === "me" && parts[3]) return mePage(id, parts[3]);
    if (parts[2] === "admin" && parts[3]) return adminPage(id, parts[3]);
    if (parts[2] === "reveal" && parts[3]) return revealPage(id, parts[3]);
    return joinPage(id);
  }
  homePage();
}
window.addEventListener("hashchange", router);

// ---------- home ----------
function homePage() {
  const games = Object.entries(saved()).sort((a, b) => (b[1].seen || 0) - (a[1].seen || 0));
  app.innerHTML = `
    <section class="hero">
      <h1>Secret Santa,<br>in one unbroken circle.</h1>
      <p>Share one link. Everyone signs up. Draw names, and every gift leads to the next: whoever opens a gift guesses, the Santa is revealed, and that Santa opens next, all the way around.</p>
    </section>
    ${games.length ? `<section class="card"><h2>Your games</h2><ul class="list">${games.map(([id, s]) => `
      <li><span>${esc(s.title || "Secret Santa")}</span><span class="row-actions">
        ${s.admin ? `<a class="chip" href="#/g/${id}/admin/${s.admin}">Organize</a>` : ""}
        ${s.token ? `<a class="chip" href="#/g/${id}/me/${s.token}">My person</a>` : ""}
      </span></li>`).join("")}</ul></section>` : ""}
    <section class="card">
      <h2>Start a game</h2>
      <form id="create" autocomplete="off">
        <label>Name of the exchange<input name="title" maxlength="60" placeholder="Family Christmas" required></label>
        <div class="two">
          <label>Budget <small>(optional)</small><input name="budget" maxlength="30" placeholder="$25"></label>
          <label>When <small>(optional)</small><input name="date" maxlength="60" placeholder="Dec 24, 6:00 pm"></label>
        </div>
        <label>Note for everyone <small>(optional)</small><textarea name="note" maxlength="300" rows="2" placeholder="Wrap it, no gift cards"></textarea></label>
        <label class="check"><input type="checkbox" name="playing" checked> I'm playing too</label>
        <div id="orgFields">
          <label>Your name<input name="organizerName" maxlength="40" placeholder="First name"></label>
          <label>Your wishlist <small>(optional)</small><textarea name="wish" maxlength="600" rows="2" placeholder="Ideas, sizes, things you don't want"></textarea></label>
        </div>
        <p class="msg" hidden></p>
        <button class="btn" type="submit">Create the game</button>
      </form>
    </section>
    <p class="fine center">No accounts, no ads. Games delete themselves after six months.</p>`;
  const f = $("#create");
  const sync = () => ($("#orgFields").hidden = !f.playing.checked);
  f.playing.addEventListener("change", sync);
  sync();
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $(".msg", f);
    const fd = Object.fromEntries(new FormData(f));
    const playing = f.playing.checked;
    if (playing && !fd.organizerName.trim()) return flash(msg, "Enter your name, or untick \"I'm playing too\".");
    const btn = $("button[type=submit]", f);
    busy(btn, true);
    try {
      const r = await api("/api/games", { method: "POST", body: { ...fd, playing } });
      remember(r.id, { admin: r.adminKey, title: fd.title, ...(r.me ? { token: r.me.token } : {}) });
      location.hash = `#/g/${r.id}/admin/${r.adminKey}`;
    } catch (err) {
      flash(msg, err.message);
      busy(btn, false);
    }
  });
}

// ---------- join ----------
async function joinPage(id) {
  const mine = saved()[id];
  if (mine?.token) { location.replace(`#/g/${id}/me/${mine.token}`); return; }
  let g;
  try { g = await api(`/api/games/${id}`); } catch (e) { return errorPage(e.message); }
  const open = g.status === "open";
  app.innerHTML = `
    <section class="card">
      <p class="kicker">You're invited</p>
      <h1>${esc(g.title)}</h1>
      ${details(g)}
      ${open ? `
      <form id="join" autocomplete="off">
        <label>Your name<input name="name" maxlength="40" placeholder="First name" required autofocus></label>
        <label>Your wishlist <small>(optional, your Santa sees this)</small><textarea name="wish" maxlength="600" rows="3" placeholder="Ideas, sizes, things you don't want"></textarea></label>
        <p class="msg" hidden></p>
        <button class="btn" type="submit">Join</button>
      </form>` : `<p class="msg warn">Names have already been drawn. If you should be in this game, ask the organizer to add you.</p>`}
    </section>
    <section class="card">
      <h2>In so far <span class="count">${g.names.length}</span></h2>
      ${g.names.length ? `<p class="names">${g.names.map((n) => `<span>${esc(n)}</span>`).join("")}</p>` : `<p class="muted">Nobody yet. Be the first.</p>`}
    </section>`;
  if (!open) return;
  const f = $("#join");
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("button", f);
    busy(btn, true);
    try {
      const r = await api(`/api/games/${id}/join`, { method: "POST", body: Object.fromEntries(new FormData(f)) });
      remember(id, { token: r.token, title: g.title });
      location.hash = `#/g/${id}/me/${r.token}`;
    } catch (err) {
      flash($(".msg", f), err.message);
      busy(btn, false);
    }
  });
}

// ---------- my page ----------
async function mePage(id, token) {
  let g;
  try { g = await api(`/api/games/${id}/me`, { token }); } catch (e) {
    if (e.status === 403) forget(id, "token");
    return errorPage(e.message);
  }
  remember(id, { token, title: g.title });
  const drawn = g.status === "drawn" && !!g.giftTo;
  app.innerHTML = `
    <section class="card">
      <p class="kicker">${esc(g.title)}</p>
      <h1>Hi, ${esc(g.me.name)}.</h1>
      ${details(g)}
      ${drawn ? `
        <button class="reveal-card" id="flip" aria-label="Tap to see who you give to">
          <span class="front"><span class="big">Tap to see your person</span><span class="fine">Make sure nobody's looking</span></span>
          <span class="back" hidden><span class="fine">You're giving to</span><span class="big">${esc(g.giftTo.name)}</span></span>
        </button>
        <div id="theirWish" hidden>
          <h2>${esc(g.giftTo.name)}'s wishlist</h2>
          ${g.giftTo.wish ? `<p class="wish">${esc(g.giftTo.wish)}</p>` : `<p class="muted">No wishlist yet. Check back later.</p>`}
        </div>
        <details class="how"><summary>How the reveal works</summary>
          <p>Everyone sits in a circle. One person closes their eyes and their Santa puts the gift in their hands. They open it and guess who it's from. Then the Santa is revealed, and that Santa is the next to close their eyes. It goes all the way around until it's back to the first person.</p>
          <p>So: when <b>${esc(g.giftTo.name)}</b> closes their eyes, that's your cue.</p>
        </details>`
      : `
        <div class="waiting"><span class="ring big-ring" aria-hidden="true"></span>
          <p><b>You're in.</b> Names haven't been drawn yet. This page updates by itself when they are, or come back to this link later.</p>
        </div>
        <p class="muted">${g.names.length} in so far: ${g.names.map(esc).join(", ")}</p>`}
    </section>
    <section class="card">
      <h2>Your wishlist</h2>
      <form id="wish">
        <textarea name="wish" maxlength="600" rows="3" placeholder="Ideas, sizes, things you don't want">${esc(g.me.wish)}</textarea>
        <p class="msg" hidden></p>
        <button class="btn ghost" type="submit">Save wishlist</button>
      </form>
    </section>
    <section class="card">
      <h2>Keep this link</h2>
      <p class="muted">This is your private page. Bookmark it, or copy the link to open it on another device. Don't share it.</p>
      <div class="linkrow"><input readonly value="${esc(meLink(id, token))}"><button class="btn small" id="copyMe">Copy</button></div>
      ${drawn ? "" : `<button class="link-danger" id="leave">Leave this game</button>`}
    </section>`;

  if (drawn) {
    $("#flip").addEventListener("click", () => {
      const back = $("#flip .back"), front = $("#flip .front");
      const showing = !back.hidden;
      back.hidden = showing; front.hidden = !showing;
      $("#flip").classList.toggle("open", !showing);
      $("#theirWish").hidden = showing;
    });
  } else {
    pollTimer = setInterval(async () => {
      try {
        const n = await api(`/api/games/${id}/me`, { token });
        if (n.status === "drawn") router();
      } catch {}
    }, 15000);
    confirmTap($("#leave"), "Tap again to leave", async () => {
      try {
        await api(`/api/games/${id}/me`, { method: "DELETE", token });
        forget(id, "token");
        location.hash = `#/g/${id}`;
      } catch (e) { errorPage(e.message); }
    });
  }
  $("#copyMe").addEventListener("click", (e) => copy(meLink(id, token), e.target));
  const wf = $("#wish");
  wf.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("button", wf);
    busy(btn, true);
    try {
      await api(`/api/games/${id}/me`, { method: "PUT", token, body: { wish: wf.wish.value } });
      flash($(".msg", wf), "Saved.", "ok");
    } catch (err) { flash($(".msg", wf), err.message); }
    busy(btn, false);
  });
}

// ---------- organizer ----------
async function adminPage(id, key) {
  let g;
  try { g = await api(`/api/games/${id}/admin`, { admin: key }); } catch (e) { return errorPage(e.message); }
  remember(id, { admin: key, title: g.title });
  renderAdmin(id, key, g);
  // Keep the sign-up list fresh while the organizer waits.
  pollTimer = setInterval(async () => {
    if (document.hidden || document.activeElement?.matches("input,textarea,select")) return;
    try {
      const n = await api(`/api/games/${id}/admin`, { admin: key });
      if (JSON.stringify(n) !== JSON.stringify(currentAdmin)) renderAdmin(id, key, n);
    } catch {}
  }, 10000);
}

function exclusionGroups(g) {
  const name = (pid) => g.people.find((p) => p.pid === pid)?.name || "?";
  const set = new Set(g.exclusions.map(([a, b]) => a + ">" + b));
  const out = [], done = new Set();
  for (const [a, b] of g.exclusions) {
    if (done.has(a + ">" + b)) continue;
    if (set.has(b + ">" + a)) {
      done.add(b + ">" + a);
      out.push({ a, b, both: true, text: `<b>${esc(name(a))}</b> and <b>${esc(name(b))}</b> can't get each other` });
    } else {
      out.push({ a, b, both: false, text: `<b>${esc(name(a))}</b> can't get <b>${esc(name(b))}</b>` });
    }
    done.add(a + ">" + b);
  }
  return out;
}

function renderAdmin(id, key, g, notice = "") {
  currentAdmin = g;
  const drawn = g.status === "drawn";
  const mine = saved()[id] || {};
  const opts = g.people.map((p) => `<option value="${p.pid}">${esc(p.name)}</option>`).join("");
  const groups = exclusionGroups(g);
  app.innerHTML = `
    <section class="card">
      <p class="kicker">Organizer <span class="pill ${drawn ? "pill-done" : ""}">${drawn ? "Names drawn" : "Sign-up open"}</span></p>
      <h1>${esc(g.title)}</h1>
      ${details(g)}
      <p class="fine">Bookmark this page. It's your organizer link and the only way back in.</p>
      <div class="linkrow"><input readonly value="${esc(adminLink(id, key))}"><button class="btn small ghost" id="copyAdmin">Copy</button></div>
    </section>

    ${drawn ? `
    <section class="card done">
      <h2>Names are drawn</h2>
      <p>Everyone can open their own link now to see who they give to. The circle runs through all ${g.people.length} of you.</p>
      <a class="btn" href="#/g/${id}/reveal/${key}">Party reveal mode</a>
      ${mine.token ? `<a class="btn ghost" href="#/g/${id}/me/${mine.token}">See my person</a>` : ""}
      <button class="link-danger" id="undo">Undo the draw</button>
      <p class="fine">Undo only if you need to change people or exclusions. Everyone gets a new person when you draw again.</p>
    </section>` : `
    <section class="card">
      <h2>Share this link</h2>
      <p class="muted">Send it to everyone. They sign up with their name and a wishlist.</p>
      <div class="linkrow"><input readonly value="${esc(joinLink(id))}"><button class="btn small" id="copyJoin">Copy</button></div>
      ${navigator.share ? `<button class="btn ghost" id="share">Share link</button>` : ""}
    </section>`}

    <section class="card">
      <h2>People <span class="count">${g.people.length}</span></h2>
      ${g.people.length ? `<ul class="list">${g.people.map((p) => `
        <li><span>${esc(p.name)}${p.hasWish ? ` <small class="muted">wishlist</small>` : ""}</span><span class="row-actions">
          ${drawn ? `<button class="chip" data-relink="${p.pid}">New link</button>` : `<button class="chip danger" data-remove="${p.pid}">Remove</button>`}
        </span></li>`).join("")}</ul>` : `<p class="muted">Nobody yet. Share the link above.</p>`}
      ${drawn ? `<p class="fine">"New link" is for someone who lost theirs. Opening it shows who they have, so send it without looking.</p>` : `
      <form id="addPerson" class="inline" autocomplete="off">
        <input name="name" maxlength="40" placeholder="Add someone without a phone">
        <button class="btn small ghost" type="submit">Add</button>
      </form>`}
      <div id="linkOut"></div>
      <p class="msg" id="peopleMsg" hidden></p>
    </section>

    <section class="card">
      <h2>Who can't get whom</h2>
      <p class="muted">Couples, siblings, last year's pair. The circle will route around these.</p>
      ${groups.length ? `<ul class="list">${groups.map((x, i) => `
        <li><span>${x.text}</span>${drawn ? "" : `<button class="chip danger" data-unex="${i}">Remove</button>`}</li>`).join("")}</ul>` : `<p class="muted">None yet.</p>`}
      ${!drawn && g.people.length >= 2 ? `
      <form id="exclude" class="exform">
        <select name="a" aria-label="Person">${opts}</select>
        <span>can't get</span>
        <select name="b" aria-label="Can't get">${opts}</select>
        <label class="check"><input type="checkbox" name="both" checked> Both ways</label>
        <button class="btn small ghost" type="submit">Add</button>
      </form>` : ""}
      <p class="msg" id="exMsg" hidden></p>
    </section>

    ${drawn ? "" : `
    <section class="card">
      <h2>Draw names</h2>
      <p class="muted">When everyone's in, draw. It makes one single circle through all ${g.people.length} people, never two separate loops, and respects every exclusion. Sign-up closes once you draw.</p>
      <p class="msg ${notice ? "err" : ""}" id="drawMsg" ${notice ? "" : "hidden"}>${esc(notice)}</p>
      <button class="btn" id="draw" ${g.people.length < 3 ? "disabled" : ""}>${g.people.length < 3 ? "Need at least 3 people" : `Draw names for ${g.people.length} people`}</button>
    </section>`}

    <details class="card">
      <summary><h2 class="inline-h">Edit details</h2></summary>
      <form id="edit" autocomplete="off">
        <label>Name<input name="title" maxlength="60" value="${esc(g.title)}"></label>
        <div class="two">
          <label>Budget<input name="budget" maxlength="30" value="${esc(g.budget)}"></label>
          <label>When<input name="date" maxlength="60" value="${esc(g.date)}"></label>
        </div>
        <label>Note<textarea name="note" maxlength="300" rows="2">${esc(g.note)}</textarea></label>
        <button class="btn small ghost" type="submit">Save</button>
      </form>
    </details>`;

  const reload = (n, note) => { g = n; renderAdmin(id, key, n, note); };
  const call = (path, opts = {}) => api(`/api/games/${id}/admin${path}`, { admin: key, ...opts });

  $("#copyAdmin").addEventListener("click", (e) => copy(adminLink(id, key), e.target));
  $("#copyJoin")?.addEventListener("click", (e) => copy(joinLink(id), e.target));
  $("#share")?.addEventListener("click", () =>
    navigator.share({ title: g.title, text: `Join "${g.title}" Secret Santa:`, url: joinLink(id) }).catch(() => {}));

  $$("[data-remove]").forEach((b) => confirmTap(b, "Sure?", async () => {
    try { reload(await call(`/people/${b.dataset.remove}`, { method: "DELETE" })); }
    catch (e) { flash($("#peopleMsg"), e.message); }
  }));

  $$("[data-relink]").forEach((b) => confirmTap(b, "Sure?", async () => {
    try {
      const r = await call(`/relink/${b.dataset.relink}`, { method: "POST" });
      const who = g.people.find((p) => p.pid === r.pid)?.name;
      showLink(`New private link for ${who}. Their old link stops working.`, meLink(id, r.token));
    } catch (e) { flash($("#peopleMsg"), e.message); }
  }));

  function showLink(text, link) {
    $("#linkOut").innerHTML = `<p class="msg ok">${esc(text)}</p><div class="linkrow"><input readonly value="${esc(link)}"><button class="btn small" id="copyOut">Copy</button></div>`;
    $("#copyOut").addEventListener("click", (e) => copy(link, e.target));
  }

  $("#addPerson")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = e.target.name.value.trim();
    if (!name) return;
    try {
      const r = await call("/people", { method: "POST", body: { name } });
      reload(r);
      showLink(`${name} is in. Send them this private link (it will show who they have once names are drawn).`, meLink(id, r.added.token));
    } catch (err) { flash($("#peopleMsg"), err.message); }
  });

  $$("[data-unex]").forEach((b) => b.addEventListener("click", async () => {
    const x = groups[+b.dataset.unex];
    try { reload(await call("/exclusions", { method: "DELETE", body: { a: x.a, b: x.b, both: x.both } })); }
    catch (e) { flash($("#exMsg"), e.message); }
  }));

  const ex = $("#exclude");
  if (ex) {
    if (g.people.length > 1) ex.b.selectedIndex = 1;
    ex.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (ex.a.value === ex.b.value) return flash($("#exMsg"), "Pick two different people.");
      try { reload(await call("/exclusions", { method: "POST", body: { a: ex.a.value, b: ex.b.value, both: ex.both.checked } })); }
      catch (err) { flash($("#exMsg"), err.message); }
    });
  }

  const drawBtn = $("#draw");
  drawBtn?.addEventListener("click", async () => {
    busy(drawBtn, true);
    try { reload(await call("/draw", { method: "POST" })); window.scrollTo(0, 0); }
    catch (e) {
      const who = e.data?.people?.length ? ` (${e.data.people.join(", ")})` : "";
      flash($("#drawMsg"), e.message + who);
      busy(drawBtn, false);
    }
  });

  const undo = $("#undo");
  if (undo) confirmTap(undo, "Tap again to undo the draw", async () => {
    try { reload(await call("/undo", { method: "POST" })); } catch (e) { errorPage(e.message); }
  });

  $("#edit").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const n = await call("", { method: "PATCH", body: Object.fromEntries(new FormData(e.target)) });
      remember(id, { title: n.title });
      reload(n);
    } catch (err) { errorPage(err.message); }
  });
}

// ---------- party reveal ----------
async function revealPage(id, key) {
  let g;
  try { g = await api(`/api/games/${id}/admin`, { admin: key }); } catch (e) { return errorPage(e.message); }
  if (g.status !== "drawn") return errorPage("Draw names first, then come back here.");
  const opts = g.people.map((p) => `<option value="${p.pid}">${esc(p.name)}</option>`).join("");
  app.innerHTML = `
    <section class="card">
      <p class="kicker">Party reveal</p>
      <h1>${esc(g.title)}</h1>
      <p class="muted">Pick who opens first. It works from anyone because it's one circle. You only see each Santa when you tap, so you can run this even if you're playing.</p>
      <form id="start" class="inline">
        <select name="start">${opts}</select>
        <button class="btn small ghost" type="button" id="rand">Random</button>
      </form>
      <button class="btn" id="go">Start</button>
    </section>`;
  const f = $("#start");
  f.start.selectedIndex = Math.floor(Math.random() * g.people.length);
  $("#rand").addEventListener("click", () => { f.start.selectedIndex = Math.floor(Math.random() * g.people.length); });
  $("#go").addEventListener("click", () => runReveal(id, key, f.start.value, g));
}

async function runReveal(id, key, start, g) {
  let k = 0;
  let seq = [];
  const total = g.people.length;
  const fetchUpto = async (upto) => {
    const r = await api(`/api/games/${id}/admin/reveal?start=${encodeURIComponent(start)}&upto=${upto}`, { admin: key });
    seq = r.sequence;
    return r;
  };
  try { await fetchUpto(0); } catch (e) { return errorPage(e.message); }

  const stepOpen = () => {
    app.innerHTML = `
      <section class="stage">
        <p class="progress">Gift ${k + 1} of ${total}</p>
        <div class="dots">${Array.from({ length: total }, (_, i) => `<i class="${i < k ? "on" : i === k ? "now" : ""}"></i>`).join("")}</div>
        <p class="stage-name">${esc(seq[k])}</p>
        <p class="stage-line">close your eyes.</p>
        <p class="stage-sub">Santa, put the gift in their hands. Open it, then guess who it's from.</p>
        <button class="btn big" id="who">Reveal the Santa</button>
      </section>`;
    $("#who").addEventListener("click", async (e) => {
      busy(e.target, true);
      try { await fetchUpto(k + 1); } catch (err) { busy(e.target, false); return; }
      stepReveal();
    });
  };

  const stepReveal = () => {
    const giver = seq[k + 1];
    const closed = k + 1 >= total;
    app.innerHTML = `
      <section class="stage revealed">
        <p class="progress">Gift ${k + 1} of ${total}</p>
        <p class="stage-sub">${esc(seq[k])}'s Santa was</p>
        <p class="stage-name pop">${esc(giver)}</p>
        ${closed
          ? `<p class="stage-line">and that closes the circle.</p><p class="stage-sub">Every gift given, every Santa found. Merry Christmas.</p>
             <a class="btn big" href="#/g/${id}/admin/${key}">Done</a>`
          : `<p class="stage-sub">${esc(giver)}, you're next.</p><button class="btn big" id="next">${esc(giver)} opens next</button>`}
      </section>`;
    $("#next")?.addEventListener("click", () => { k++; stepOpen(); });
  };

  stepOpen();
}

// ---------- boot ----------
if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
router();
