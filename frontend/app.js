/* Constellation front end: vanilla JS, no build step. */
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch("/api" + path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).detail || msg; } catch {}
    const err = new Error(msg); err.status = res.status; throw err;
  }
  return res.status === 204 ? null : res.json();
}

/* ---------------------------------------------------------------- state */
const state = {
  notes: [], tags: [], tag: "", q: "",
  note: null,            // note currently in the editor (server copy)
  revs: [], previewing: false, saveTimer: null, dirty: false,
};
const el = {
  list: $("#notes"), q: $("#q"), tagBar: $("#tagBar"), heat: $("#heat"), stats: $("#stats"),
  editor: $("#editor"), title: $("#title"), body: $("#body"), status: $("#status"),
  outgoing: $("#outgoing"), backlinks: $("#backlinks"), slider: $("#slider"), revLabel: $("#revLabel"),
  banner: $("#banner"), bannerText: $("#bannerText"), pin: $("#pinBtn"), del: $("#delBtn"),
  toast: $("#toast"), hint: $("#hint"),
};
$("#kbdHint").textContent = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ K" : "Ctrl K";

/* ---------------------------------------------------------------- sky (force graph) */
const Sky = (() => {
  const cv = $("#sky"), ctx = cv.getContext("2d");
  const HUES = [212, 268, 322, 168, 36, 350];
  const hueOf = (tag) => (tag ? HUES[[...tag.toLowerCase()].reduce((a, c) => a + c.charCodeAt(0), 0) % HUES.length] : 205);
  let W = 0, H = 0, dpr = 1;
  let nodes = [], edges = [], byId = new Map();
  let cx = 0, cy = 0, tcx = 0;           // world origin on screen (lerps to the free centre)
  let px = 0, py = 0, k = 1.3;             // user pan and zoom
  let alpha = 1, hover = null, active = null, drag = null, pan = null, matches = null, t0 = performance.now();
  const stars = Array.from({ length: 90 }, () => ({ x: Math.random(), y: Math.random(), r: Math.random() * 1.2 + .3, p: Math.random() * 6.28 }));
  let onSelect = () => {};

  function resize() {
    dpr = Math.min(devicePixelRatio || 1, 2);
    W = innerWidth; H = innerHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    centre();
  }
  function centre() {
    // Use final layout widths (offsetWidth ignores the slide-in transform).
    const wide = innerWidth > 920;
    const left = wide ? 16 + $("#listPanel").offsetWidth : 0;
    const right = wide && el.editor.classList.contains("open") ? W - 16 - el.editor.offsetWidth : W;
    tcx = (left + right) / 2;
    cy = H / 2;
  }
  const toWorld = (sx, sy) => ({ x: (sx - cx - px) / k, y: (sy - cy - py) / k });
  const radius = (n) => (n.ghost ? 5 : 6 + Math.sqrt(n.degree) * 2.6 + (n.pinned ? 2 : 0));

  function setData(data) {
    const old = byId;
    byId = new Map();
    nodes = data.nodes.map((d, i) => {
      const prev = old.get(d.id);
      const n = prev || { x: Math.cos(i * 2.4) * 120 + Math.random() * 20, y: Math.sin(i * 2.4) * 120 + Math.random() * 20, vx: 0, vy: 0, born: performance.now() };
      Object.assign(n, d, { hue: hueOf(d.tag) });
      n.r = radius(n);
      byId.set(d.id, n);
      return n;
    });
    const seen = new Set();
    edges = [];
    for (const e of data.edges) {
      const a = byId.get(e.source), b = byId.get(e.target);
      if (!a || !b) continue;
      const key = a.id < b.id ? a.id + "|" + b.id : b.id + "|" + a.id;
      if (seen.has(key)) continue;
      seen.add(key); edges.push({ a, b });
    }
    for (const n of nodes) if (!old.has(n.id)) {      // spawn new stars next to a neighbour
      const nb = edges.find((e) => e.a === n || e.b === n);
      if (nb) { const o = nb.a === n ? nb.b : nb.a; n.x = o.x + (Math.random() - .5) * 40; n.y = o.y + (Math.random() - .5) * 40; }
    }
    alpha = Math.max(alpha, .55);
  }

  function step() {
    const n = nodes.length;
    for (let i = 0; i < n; i++) {
      const a = nodes[i];
      for (let j = i + 1; j < n; j++) {
        const b = nodes[j];
        let dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy;
        if (d2 > 160000) continue;
        if (d2 < 36) { dx = Math.random() - .5; dy = Math.random() - .5; d2 = 36; }
        const f = (4800 / d2) * alpha, d = Math.sqrt(d2);
        dx = (dx / d) * f; dy = (dy / d) * f;
        a.vx += dx; a.vy += dy; b.vx -= dx; b.vy -= dy;
      }
    }
    for (const { a, b } of edges) {
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.sqrt(dx * dx + dy * dy) || 1;
      const f = (d - 125) * .035 * alpha, fx = (dx / d) * f, fy = (dy / d) * f;
      a.vx += fx; a.vy += fy; b.vx -= fx; b.vy -= fy;
    }
    for (const a of nodes) {
      a.vx -= a.x * .012 * alpha; a.vy -= a.y * .012 * alpha;
      if (a === drag) { a.vx = a.vy = 0; continue; }
      a.vx *= .82; a.vy *= .82; a.x += a.vx; a.y += a.vy;
    }
    alpha *= .985;
    if (alpha < .004) alpha = 0;
  }

  const colour = (n, a = 1, l = 72) => `hsla(${n.hue}, ${n.ghost ? 20 : 90}%, ${l}%, ${a})`;
  function neighbours(n) {
    const s = new Set([n]);
    for (const e of edges) { if (e.a === n) s.add(e.b); if (e.b === n) s.add(e.a); }
    return s;
  }

  function draw(now) {
    ctx.clearRect(0, 0, W, H);
    for (const s of stars) {
      const tw = reduceMotion ? .6 : .45 + .35 * Math.sin(now / 1400 + s.p);
      ctx.fillStyle = `rgba(255,255,255,${tw * .55})`;
      ctx.beginPath(); ctx.arc(s.x * W, s.y * H, s.r, 0, 6.283); ctx.fill();
    }
    ctx.save();
    ctx.translate(cx + px, cy + py); ctx.scale(k, k);
    const focus = active ? byId.get(active) : null;
    const near = focus ? neighbours(focus) : hover ? neighbours(hover) : null;
    const dimmed = (n) => (matches && !matches.has(n.id)) || (near && !near.has(n) && !matches);

    for (const { a, b } of edges) {
      const lit = near && near.has(a) && near.has(b) && (a === (focus || hover) || b === (focus || hover));
      const faded = dimmed(a) && dimmed(b);
      const g = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
      const al = faded ? .05 : lit ? .85 : .26;
      g.addColorStop(0, colour(a, al)); g.addColorStop(1, colour(b, al));
      ctx.strokeStyle = g; ctx.lineWidth = (lit ? 1.8 : 1) / Math.sqrt(k);
      if (a.ghost || b.ghost) ctx.setLineDash([4, 5]); else ctx.setLineDash([]);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    ctx.setLineDash([]);

    for (const n of nodes) {
      const dim = dimmed(n) ? .35 : 1;
      const appear = Math.min(1, (now - (n.born || 0)) / 500);
      const r = n.r * (reduceMotion ? 1 : .4 + .6 * appear) * (n === hover ? 1.18 : 1);
      ctx.globalAlpha = dim;
      const glow = ctx.createRadialGradient(n.x, n.y, r * .3, n.x, n.y, r * 4);
      glow.addColorStop(0, colour(n, n.ghost ? .12 : .5)); glow.addColorStop(1, colour(n, 0));
      ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(n.x, n.y, r * 4, 0, 6.283); ctx.fill();
      if (n.ghost) {
        ctx.strokeStyle = "rgba(255,255,255,.55)"; ctx.setLineDash([3, 3]); ctx.lineWidth = 1.3;
        ctx.beginPath(); ctx.arc(n.x, n.y, r, 0, 6.283); ctx.stroke(); ctx.setLineDash([]);
      } else {
        const body = ctx.createRadialGradient(n.x - r * .35, n.y - r * .4, r * .1, n.x, n.y, r);
        body.addColorStop(0, "rgba(255,255,255,.98)"); body.addColorStop(.45, colour(n, 1, 78)); body.addColorStop(1, colour(n, 1, 55));
        ctx.fillStyle = body; ctx.beginPath(); ctx.arc(n.x, n.y, r, 0, 6.283); ctx.fill();
      }
      if (n.id === active) {
        ctx.strokeStyle = "rgba(255,255,255,.9)"; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.arc(n.x, n.y, r + 6 + (reduceMotion ? 0 : Math.sin(now / 500) * 1.2), 0, 6.283); ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    ctx.font = `${12.5 / Math.sqrt(Math.max(k, .8))}px ${getComputedStyle(document.body).fontFamily}`;
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    for (const n of nodes) {
      const show = n === hover || n.id === active || (near && near.has(n)) || (matches && matches.has(n.id)) || nodes.length <= 40 || k > 1.4;
      if (!show) continue;
      const strong = n === hover || n.id === active;
      ctx.globalAlpha = dimmed(n) ? .2 : strong ? 1 : .72;
      ctx.fillStyle = "rgba(0,0,30,.55)"; ctx.fillText(n.title, n.x + .8, n.y + n.r + 7.8);
      ctx.fillStyle = n.ghost ? "rgba(255,255,255,.7)" : "#fff"; ctx.fillText(n.title, n.x, n.y + n.r + 7);
    }
    ctx.globalAlpha = 1;
    ctx.restore();
  }

  function frame(now) {
    cx += (tcx - cx) * (reduceMotion ? 1 : .09);
    if (alpha > 0) step();
    draw(now);
    requestAnimationFrame(frame);
  }

  function hit(sx, sy) {
    const p = toWorld(sx, sy);
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i], dx = n.x - p.x, dy = n.y - p.y, r = n.r + 5 / k;
      if (dx * dx + dy * dy <= r * r) return n;
    }
    return null;
  }

  let moved = 0, downNode = null;
  cv.addEventListener("pointerdown", (e) => {
    cv.setPointerCapture(e.pointerId);
    moved = 0; downNode = hit(e.clientX, e.clientY);
    if (downNode) drag = downNode; else pan = { x: e.clientX - px, y: e.clientY - py };
    cv.classList.add("dragging");
    el.hint.classList.add("gone");
  });
  cv.addEventListener("pointermove", (e) => {
    if (drag) {
      const p = toWorld(e.clientX, e.clientY); moved += 1;
      drag.x = p.x; drag.y = p.y; alpha = Math.max(alpha, .25);
    } else if (pan) {
      moved += 1; px = e.clientX - pan.x; py = e.clientY - pan.y;
    } else {
      hover = hit(e.clientX, e.clientY);
      cv.classList.toggle("pointer", !!hover);
    }
  });
  const up = () => {
    if (downNode && moved < 4) onSelect(downNode);
    drag = null; pan = null; downNode = null; cv.classList.remove("dragging");
  };
  cv.addEventListener("pointerup", up);
  cv.addEventListener("pointercancel", up);
  cv.addEventListener("pointerleave", () => { if (!drag) hover = null; });
  cv.addEventListener("wheel", (e) => {
    e.preventDefault();
    const before = toWorld(e.clientX, e.clientY);
    k = Math.min(3, Math.max(.35, k * Math.exp(-e.deltaY * .0013)));
    px = e.clientX - cx - before.x * k; py = e.clientY - cy - before.y * k;
  }, { passive: false });

  addEventListener("resize", resize);
  resize(); cx = tcx;
  requestAnimationFrame(frame);

  return {
    setData, recentre: centre,
    setActive: (id) => { active = id; },
    setMatches: (ids) => { matches = ids ? new Set(ids) : null; },
    onSelect: (fn) => { onSelect = fn; },
    reheat: () => { alpha = Math.max(alpha, .4); },
  };
})();

/* ---------------------------------------------------------------- list, tags, activity */
function when(iso) {
  const d = new Date(iso), days = Math.floor((Date.now() - d) / 864e5);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function renderList() {
  if (!state.notes.length) {
    el.list.innerHTML = `<li class="empty">${state.q || state.tag ? "Nothing matches. Try fewer words, or clear the tag filter." : "No notes yet. Choose New note to place your first star."}</li>`;
    return;
  }
  el.list.innerHTML = state.notes.map((n) => {
    const snip = esc(n.snippet).replaceAll("‹", "<mark>").replaceAll("›", "</mark>");
    return `<li><button class="note ${state.note && state.note.id === n.id ? "active" : ""}" data-id="${n.id}" type="button">
      <div class="t">${n.pinned ? '<span class="pin">Pinned</span>' : ""}${esc(n.title)}</div>
      <div class="s">${snip || "Empty note"}</div>
      <div class="tg"><span>${when(n.updated_at)}</span>${n.tags.map((t) => `<span>#${esc(t)}</span>`).join("")}</div>
    </button></li>`;
  }).join("");
}

function renderTags() {
  el.tagBar.innerHTML = state.tags.map((t) =>
    `<button class="chip ${state.tag === t.name ? "on" : ""}" data-tag="${esc(t.name)}" type="button" aria-pressed="${state.tag === t.name}">#${esc(t.name)} ${t.count}</button>`).join("");
}

function renderActivity(a) {
  const weeks = 14, today = new Date(); today.setHours(0, 0, 0, 0);
  const first = new Date(today); first.setDate(first.getDate() - today.getDay() - (weeks - 1) * 7);  // Sunday columns
  const cells = [];
  for (let i = 0; i < weeks * 7; i++) {
    const d = new Date(first); d.setDate(first.getDate() + i);
    if (d > today) { cells.push('<i style="visibility:hidden"></i>'); continue; }
    const key = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
    const c = a.days[key] || 0, lvl = c === 0 ? 0 : c === 1 ? 1 : c <= 3 ? 2 : 3;
    cells.push(`<i data-l="${lvl}" title="${c} ${c === 1 ? "snapshot" : "snapshots"} on ${d.toLocaleDateString(undefined, { day: "numeric", month: "short" })}"></i>`);
  }
  el.heat.style.gridTemplateColumns = `repeat(${weeks}, 1fr)`;
  el.heat.innerHTML = cells.join("");
  const s = a.stats;
  el.stats.textContent = `${s.notes} ${s.notes === 1 ? "note" : "notes"}, ${s.links} ${s.links === 1 ? "link" : "links"}, ${s.ghosts} unwritten`;
}

async function refresh({ graph = true } = {}) {
  const qs = new URLSearchParams();
  if (state.q) qs.set("q", state.q);
  if (state.tag) qs.set("tag", state.tag);
  const [notes, tags, act, g] = await Promise.all([
    api("/notes?" + qs), api("/tags"), api("/activity"), graph ? api("/graph") : null,
  ]);
  state.notes = notes; state.tags = tags;
  renderList(); renderTags(); renderActivity(act);
  if (g) Sky.setData(g);
  Sky.setMatches(state.q || state.tag ? notes.map((n) => n.id) : null);
}

/* ---------------------------------------------------------------- editor */
function say(text, err = false) { el.status.textContent = text; el.status.classList.toggle("err", err); }
let toastTimer;
function toast(text) {
  el.toast.textContent = text; el.toast.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (el.toast.hidden = true), 3200);
}

function renderLinks(n) {
  el.outgoing.innerHTML = n.outgoing.length
    ? n.outgoing.map((o) => o.id
        ? `<button class="chip" data-open="${o.id}" type="button">${esc(o.title)}</button>`
        : `<button class="chip ghost" data-create="${esc(o.title)}" type="button" title="Not written yet. Click to create it.">${esc(o.title)}</button>`).join("")
    : '<span class="none">Type [[Another note]] in the text to link it.</span>';
  el.backlinks.innerHTML = n.backlinks.length
    ? n.backlinks.map((b) => `<button class="chip" data-open="${b.id}" type="button">${esc(b.title)}</button>`).join("")
    : '<span class="none">No note links here yet.</span>';
  el.pin.setAttribute("aria-pressed", String(n.pinned));
  el.pin.textContent = n.pinned ? "Unpin" : "Pin";
}

async function loadRevisions() {
  if (!state.note) return;
  state.revs = await api(`/notes/${state.note.id}/revisions`);
  el.slider.max = Math.max(0, state.revs.length - 1);
  if (!state.previewing) el.slider.value = el.slider.max;
  el.revLabel.textContent = `${state.revs.length} ${state.revs.length === 1 ? "version" : "versions"}`;
  el.slider.disabled = state.revs.length < 2;
}

function setReadonly(on) { el.title.readOnly = on; el.body.readOnly = on; }

function leavePreview() {
  state.previewing = false; setReadonly(false); el.banner.hidden = true;
  if (state.note) { el.title.value = state.note.title; el.body.value = state.note.body; }
}

async function openNote(id) {
  await flush();
  const n = await api(`/notes/${id}`);
  state.note = n; state.previewing = false; setReadonly(false); el.banner.hidden = true;
  el.title.value = n.title; el.body.value = n.body;
  renderLinks(n); say("Saved");
  el.editor.classList.add("open"); Sky.recentre(); Sky.setActive(n.id);
  renderList(); await loadRevisions();
}

function closeEditor() {
  flush();
  el.editor.classList.remove("open"); state.note = null; Sky.setActive(null); Sky.recentre(); renderList();
}

async function createNote(title) {
  try {
    await flush();
    const n = await api("/notes", { method: "POST", body: { title: title || null, body: "" } });
    await refresh(); await openNote(n.id);
    if (!title) { el.title.focus(); el.title.select(); } else el.body.focus();
  } catch (e) { toast(e.message); }
}

function scheduleSave() {
  if (state.previewing) return;
  state.dirty = true; say("Saving…");
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(save, 600);
}

async function flush() { if (state.dirty) { clearTimeout(state.saveTimer); await save(); } }

async function save() {
  if (!state.note || !state.dirty) return;
  const id = state.note.id, title = el.title.value, body = el.body.value;
  state.dirty = false;
  try {
    if (!title.trim()) { say("A note needs a title", true); state.dirty = true; return; }
    const n = await api(`/notes/${id}`, { method: "PUT", body: { title, body } });
    if (!state.note || state.note.id !== id) return;
    const renamed = n.title !== state.note.title;
    state.note = n; renderLinks(n); say("Saved");
    await refresh({ graph: true });
    if (renamed && document.activeElement !== el.body) el.body.value = n.body;
    await loadRevisions();
  } catch (e) {
    state.dirty = true;
    say(e.status === 409 ? e.message : "Could not save. Is the server running?", true);
  }
}

/* ---------------------------------------------------------------- events */
el.title.addEventListener("input", scheduleSave);
el.body.addEventListener("input", scheduleSave);
el.title.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); el.body.focus(); } });

el.list.addEventListener("click", (e) => { const b = e.target.closest("[data-id]"); if (b) openNote(+b.dataset.id); });
el.tagBar.addEventListener("click", (e) => {
  const b = e.target.closest("[data-tag]"); if (!b) return;
  state.tag = state.tag === b.dataset.tag ? "" : b.dataset.tag; refresh({ graph: false });
});
el.editor.addEventListener("click", (e) => {
  const o = e.target.closest("[data-open]"), c = e.target.closest("[data-create]");
  if (o) openNote(+o.dataset.open);
  if (c) createNote(c.dataset.create);
});

let searchTimer;
el.q.addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.q = el.q.value.trim(); refresh({ graph: false }); }, 140);
});
el.q.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { el.q.value = ""; state.q = ""; refresh({ graph: false }); el.q.blur(); }
  if (e.key === "Enter" && state.notes[0]) openNote(state.notes[0].id);
});

$("#newBtn").addEventListener("click", () => createNote());
$("#closeBtn").addEventListener("click", closeEditor);

el.pin.addEventListener("click", async () => {
  if (!state.note) return;
  const n = await api(`/notes/${state.note.id}/pin`, { method: "PATCH", body: { pinned: !state.note.pinned } });
  state.note = n; renderLinks(n); refresh();
});

let armTimer;
el.del.addEventListener("click", async () => {
  if (!state.note) return;
  if (!el.del.classList.contains("armed")) {
    el.del.classList.add("armed"); el.del.textContent = "Delete for good?";
    clearTimeout(armTimer); armTimer = setTimeout(() => { el.del.classList.remove("armed"); el.del.textContent = "Delete"; }, 3000);
    return;
  }
  clearTimeout(armTimer); el.del.classList.remove("armed"); el.del.textContent = "Delete";
  const id = state.note.id, title = state.note.title;
  clearTimeout(state.saveTimer); state.dirty = false;
  await api(`/notes/${id}`, { method: "DELETE" });
  state.note = null; el.editor.classList.remove("open"); Sky.setActive(null); Sky.recentre();
  await refresh(); toast(`Deleted “${title}”`);
});

el.slider.addEventListener("input", async () => {
  if (!state.note) return;
  await flush();
  const i = +el.slider.value, last = state.revs.length - 1;
  if (i === last) { leavePreview(); say("Saved"); return; }
  const rev = await api(`/notes/${state.note.id}/revisions/${state.revs[i].id}`);
  state.previewing = true; setReadonly(true);
  el.title.value = rev.title; el.body.value = rev.body;
  el.bannerText.textContent = `Version from ${new Date(rev.created_at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`;
  el.banner.dataset.rev = rev.id; el.banner.hidden = false;
});

$("#restoreBtn").addEventListener("click", async () => {
  try {
    const n = await api(`/notes/${state.note.id}/revisions/${el.banner.dataset.rev}/restore`, { method: "POST" });
    state.previewing = false; setReadonly(false); el.banner.hidden = true;
    await refresh(); await openNote(n.id); toast("Version restored");
  } catch (e) { toast(e.message); }
});

addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); el.q.focus(); el.q.select(); }
  if (e.key === "Escape" && document.activeElement !== el.q && el.editor.classList.contains("open")) closeEditor();
});
addEventListener("beforeunload", () => { if (state.dirty) save(); });

// pointer-following specular highlight on every glass surface
document.addEventListener("pointermove", (e) => {
  for (const g of document.querySelectorAll(".glass")) {
    const r = g.getBoundingClientRect();
    g.style.setProperty("--mx", e.clientX - r.left + "px");
    g.style.setProperty("--my", e.clientY - r.top + "px");
  }
}, { passive: true });

Sky.onSelect((n) => (n.ghost ? createNote(n.title) : openNote(n.id)));
refresh().then(() => setTimeout(() => el.hint.classList.add("gone"), 9000)).catch(() => toast("Cannot reach the server. Start it with the run steps in the README."));
