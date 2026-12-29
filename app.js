"use strict";
/* My Cards: scan, sort and deck-check a Magic collection.
   Card data: Scryfall. Sync: a JSON file in the user's private GitHub repo. */

const $ = id => document.getElementById(id);
const SF = "https://api.scryfall.com";
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const norm = s => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- saved data ----------
   cards: { scryfallId: {q, box, name, t} }   q = 0 means removed
   decks: { deckId: {name, list:[{n, q}], del, t} }                     */
let data = { cards: {}, decks: {} };
let info = {};            // scryfallId -> card details (cache, never synced)

const idb = new Promise((res, rej) => {
  const r = indexedDB.open("mycards", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("kv");
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
async function kv(mode, key, value) {
  const db = await idb;
  return new Promise((res, rej) => {
    const tx = db.transaction("kv", mode);
    const st = tx.objectStore("kv");
    const req = mode === "readonly" ? st.get(key) : st.put(value, key);
    tx.oncomplete = () => res(req.result);
    tx.onerror = () => rej(tx.error);
  });
}
async function save() {
  await kv("readwrite", "data", data);
  scheduleSync();
}

/* ---------- Scryfall ---------- */
let queue = Promise.resolve();
function scry(path, body) {
  const run = async () => {
    await sleep(500);
    const r = await fetch(path.startsWith("http") ? path : SF + path, body
      ? { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) }
      : { headers: { Accept: "application/json" } });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error("Scryfall said " + r.status);
    return r.json();
  };
  const p = queue.then(run);
  queue = p.catch(() => {});
  return p;
}
function slim(c) {
  const faces = c.card_faces || [];
  const pick = k => c[k] ?? faces.map(f => f[k]).filter(Boolean).join(" // ");
  return {
    id: c.id, name: c.name, type: c.type_line || pick("type_line"), mana: pick("mana_cost"), cmc: c.cmc || 0,
    colors: c.colors || [...new Set(faces.flatMap(f => f.colors || []))],
    text: pick("oracle_text"), set: (c.set || "").toUpperCase(), setName: c.set_name, num: c.collector_number,
    rarity: c.rarity, price: c.prices?.usd || c.prices?.usd_foil || "",
    img: c.image_uris?.normal || faces[0]?.image_uris?.normal || "",
    prints: c.prints_search_uri
  };
}
async function remember(cards) {
  for (const c of cards) info[c.id] = c;
  await kv("readwrite", "info", info);
}
async function fetchMissingInfo() {
  const ids = Object.keys(data.cards).filter(id => data.cards[id].q > 0 && !info[id]);
  for (let i = 0; i < ids.length; i += 75) {
    const r = await scry("/cards/collection", { identifiers: ids.slice(i, i + 75).map(id => ({ id })) });
    if (r) await remember(r.data.map(slim));
  }
  if (ids.length) render();
}
async function byName(name) {
  const c = await scry("/cards/named?fuzzy=" + encodeURIComponent(name));
  return c ? slim(c) : null;
}
function parseList(text) {
  return text.split("\n").map(line => {
    const m = line.trim().match(/^(?:(\d+)\s*[xX]?\s+)?(.+?)(?:\s+\([A-Za-z0-9]+\)\s*\S*)?$/);
    return m && { q: Number(m[1] || 1), n: m[2].trim() };
  }).filter(x => x && x.n && !/^(deck|sideboard|commander):?$/i.test(x.n));
}

/* ---------- collection helpers ---------- */
function addCard(id, q, box) {
  const old = data.cards[id];
  data.cards[id] = { q: (old?.q || 0) + q, box: box || old?.box || "", name: info[id].name, t: Date.now() };
}
const front = n => norm(n.split("//")[0]);
const owned = () => Object.entries(data.cards).filter(([, e]) => e.q > 0).map(([id, e]) => ({ id, ...e, c: info[id] || { name: e.name, type: "", text: "", colors: [], cmc: 0 } }));
const liveDecks = () => Object.entries(data.decks).filter(([, d]) => !d.del);
function ownedByName() {
  const m = {};
  for (const r of owned()) m[front(r.name)] = (m[front(r.name)] || 0) + r.q;
  return m;
}
function inDecks(name, exceptId) {
  const used = [];
  for (const [id, d] of liveDecks()) {
    if (id === exceptId) continue;
    const q = d.list.filter(x => front(x.n) === front(name)).reduce((a, x) => a + x.q, 0);
    if (q) used.push({ deck: d.name, q });
  }
  return used;
}
const isBasic = name => /^(snow covered )?(plains|island|swamp|mountain|forest|wastes)$/.test(front(name));

/* ---------- name matching for scans ---------- */
let names = null, grams = null;
async function loadNames() {
  if (names) return;
  let list = await kv("readonly", "names");
  if (!list || Date.now() - list.at > 7 * 864e5) {
    const r = await scry("/catalog/card-names");
    list = { at: Date.now(), all: r.data };
    await kv("readwrite", "names", list);
  }
  names = list.all.map(n => ({ name: n, key: front(n) }));
  grams = new Map();
  names.forEach((n, i) => {
    for (const g of trigrams(n.key)) (grams.get(g) || grams.set(g, []).get(g)).push(i);
  });
  $("names").innerHTML = list.all.map(n => `<option value="${esc(n)}">`).join("");
}
function trigrams(s) {
  const p = "  " + s + " ", out = new Set();
  for (let i = 0; i < p.length - 2; i++) out.add(p.slice(i, i + 3));
  return out;
}
function similarity(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = t;
    }
  }
  return 1 - row[b.length] / Math.max(a.length, b.length, 1);
}
function matchLine(text) {
  const words = norm(text).split(" ").filter(Boolean);
  let best = null;
  // Mana symbols and frame edges show up as junk at either end, so try trimming.
  for (let a = 0; a <= Math.min(2, words.length - 1); a++) {
    for (let b = words.length; b > a && b >= words.length - 3; b--) {
      const s = words.slice(a, b).join(" ");
      if (s.length < 3) continue;
      const hits = new Map();
      for (const g of trigrams(s)) for (const i of grams.get(g) || []) hits.set(i, (hits.get(i) || 0) + 1);
      const top = [...hits].sort((x, y) => y[1] - x[1]).slice(0, 25);
      for (const [i] of top) {
        const score = similarity(s, names[i].key);
        // prefer the longer match when scores tie ("Bolt" vs "Lightning Bolt")
        const rank = score + Math.min(names[i].key.length, 30) / 1000 - (a + words.length - b) / 500;
        if (!best || rank > best.rank) best = { name: names[i].name, score, rank, len: s.length };
      }
    }
  }
  const need = best && best.len < 6 ? 0.99 : 0.78;
  return best && best.score >= need ? best : null;
}

/* ---------- photo scanning ---------- */
let worker = null, found = [];
async function loadImage(file) {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.src = url;
  await img.decode();
  URL.revokeObjectURL(url);
  return img;
}
function prepare(img, invert) {
  const s = Math.min(1, 3000 / Math.max(img.width, img.height));
  const cv = document.createElement("canvas");
  cv.width = Math.round(img.width * s);
  cv.height = Math.round(img.height * s);
  const g = cv.getContext("2d");
  g.drawImage(img, 0, 0, cv.width, cv.height);
  const px = g.getImageData(0, 0, cv.width, cv.height), d = px.data;
  for (let i = 0; i < d.length; i += 4) {
    let v = 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2];
    if (invert) v = 255 - v;
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  g.putImageData(px, 0, 0);
  return cv;
}
const overlap = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
async function scanPhoto(file) {
  if (!file) return;
  const say = t => ($("scanStatus").textContent = t);
  try {
    say("Getting ready (the first scan takes longer)…");
    await loadNames();
    if (!worker) worker = await Tesseract.createWorker("eng");
    const img = await loadImage(file);
    const hits = [];
    // Page-layout and scattered-text modes miss different names, and a negative
    // catches white names on dark frames, so combine three passes.
    const passes = [["3", false], ["3", true], ["11", false]];
    for (const [i, [mode, invert]] of passes.entries()) {
      say(`Reading card names (${i + 1} of ${passes.length})…`);
      await worker.setParameters({ tessedit_pageseg_mode: mode });
      const { data: ocr } = await worker.recognize(prepare(img, invert));
      for (const line of ocr.lines) {
        // Skip type lines such as "Instant" or "Creature — Elf".
        if (/^\W*(basic|legendary|creature|instant|sorcery|artifact|enchantment|land|planeswalker)\W*$|[—–]|^(legendary |basic )?(creature|artifact|enchantment|land) -/i.test(line.text.trim())) continue;
        const m = matchLine(line.text);
        if (!m) continue;
        const clash = hits.find(h => overlap(h.bbox, line.bbox));
        if (!clash) hits.push({ ...m, bbox: line.bbox });
        else if (m.rank > clash.rank) Object.assign(clash, m, { bbox: line.bbox });
      }
    }
    if (!hits.length) return say("No card names found. Try fewer cards, closer, in brighter light.");
    say("Looking up " + hits.length + " card(s)…");
    for (const h of hits) {
      const c = await byName(h.name);
      if (!c) continue;
      await remember([c]);
      found.push({ id: c.id, q: 1, sure: h.score >= 0.92 });
    }
    say("Check these before adding. Yellow means the name was hard to read.");
    renderReview();
  } catch (e) {
    say("Scan failed: " + (e.message || e) + ". Check your connection and try again.");
  }
}
function renderReview() {
  $("review").innerHTML = found.map((f, i) => {
    const c = info[f.id];
    return `<div class="card ${f.sure ? "ok" : "warn"}">
      <img src="${esc(c.img)}" alt="${esc(c.name)}"><b>${esc(c.name)}</b>
      <span>${esc(c.setName)} #${esc(c.num)}</span>
      <div class="row"><button data-act="minus" data-i="${i}" aria-label="One fewer">−</button><span>× ${f.q}</span><button data-act="plus" data-i="${i}" aria-label="One more">+</button></div>
      <button data-act="print" data-i="${i}">Change printing</button>
      <button data-act="drop" data-i="${i}" class="danger">Remove</button></div>`;
  }).join("");
  const n = found.reduce((a, f) => a + f.q, 0);
  $("addScanned").hidden = !n;
  $("addScanned").textContent = `Add ${n} to collection`;
}
$("review").addEventListener("click", async e => {
  const b = e.target.closest("button[data-act]");
  if (!b) return;
  const i = Number(b.dataset.i), f = found[i];
  if (b.dataset.act === "plus") f.q++;
  if (b.dataset.act === "minus") f.q = Math.max(1, f.q - 1);
  if (b.dataset.act === "drop") found.splice(i, 1);
  if (b.dataset.act === "print") return choosePrinting(info[f.id], c => { f.id = c.id; f.sure = true; renderReview(); });
  renderReview();
});
async function choosePrinting(card, done) {
  const dlg = $("dlg");
  dlg.innerHTML = `<p>Loading printings…</p><button id="x">Close</button>`;
  if (!dlg.open) dlg.showModal();
  $("x").onclick = () => dlg.close();
  const r = await scry(card.prints).catch(() => null);
  if (!r) { dlg.querySelector("p").textContent = "Could not load printings. Try again."; return; }
  const list = r.data.map(slim);
  dlg.innerHTML = `<button id="x">Close</button><div class="grid">${list.map((c, i) =>
    `<button class="card art" data-p="${i}"><img loading="lazy" src="${esc(c.img)}" alt=""><span>${esc(c.setName)} #${esc(c.num)}</span></button>`).join("")}</div>`;
  $("x").onclick = () => dlg.close();
  dlg.querySelectorAll("[data-p]").forEach(b => (b.onclick = async () => {
    const c = list[Number(b.dataset.p)];
    await remember([c]);
    dlg.close();
    done(c);
  }));
}
$("camera").onchange = $("library").onchange = e => { scanPhoto(e.target.files[0]); e.target.value = ""; };
$("addScanned").onclick = async () => {
  const box = $("box").value.trim();
  for (const f of found) addCard(f.id, f.q, box);
  const n = found.reduce((a, f) => a + f.q, 0);
  found = [];
  renderReview();
  await save();
  $("scanStatus").textContent = `Added ${n} card(s).`;
  render();
};
$("addOne").onclick = async () => {
  const n = $("addName").value.trim();
  if (!n) return;
  const c = await byName(n).catch(() => null);
  if (!c) return ($("scanStatus").textContent = "Couldn't find one card by that name. Type more of it.");
  await remember([c]);
  found.push({ id: c.id, q: 1, sure: true });
  $("addName").value = "";
  $("scanStatus").textContent = "";
  renderReview();
};
$("bulkAdd").onclick = async () => {
  const lines = parseList($("bulk").value);
  if (!lines.length) return;
  const missed = [];
  $("scanStatus").textContent = "Looking up your list…";
  try {
    for (let i = 0; i < lines.length; i += 75) {
      const part = lines.slice(i, i + 75);
      const r = await scry("/cards/collection", { identifiers: part.map(x => ({ name: x.n.split("//")[0].trim() })) });
      const cards = r.data.map(slim);
      await remember(cards);
      for (const x of part) {
        const c = cards.find(c => front(c.name) === front(x.n));
        if (c) found.push({ id: c.id, q: x.q, sure: true });
        else missed.push(x.n);
      }
    }
    $("bulk").value = missed.join("\n");
    $("scanStatus").textContent = missed.length ? "Not found (left in the box): " + missed.join(", ") : "Check these, then add them.";
  } catch (e) {
    $("scanStatus").textContent = "Lookup failed: " + e.message;
  }
  renderReview();
};

/* ---------- Cards tab ---------- */
let view = "art", sortKey = "name", sortDir = 1, shown = 120;
const colorKey = c => /\bLand\b/.test(c.type) ? "L" : c.colors.length > 1 ? "M" : c.colors[0] || "C";
const COLOR = { W: "White", U: "Blue", B: "Black", R: "Red", G: "Green", M: "Multicolor", C: "Colorless", L: "Land" };
function rows() {
  const q = norm($("q").value), fc = $("fColor").value, ft = $("fType").value;
  return owned().map(r => ({ ...r, used: inDecks(r.name) })).filter(r =>
    (!q || norm(`${r.c.name} ${r.c.type} ${r.c.text}`).includes(q)) &&
    (!fc || colorKey(r.c) === fc) && (!ft || r.c.type.includes(ft)));
}
const COLS = [
  ["name", "Name", r => r.c.name], ["type", "Type", r => r.c.type], ["cmc", "Cost", r => r.c.cmc],
  ["color", "Color", r => COLOR[colorKey(r.c)]], ["text", "Effect", r => r.c.text], ["set", "Set", r => r.c.set || ""],
  ["rarity", "Rarity", r => r.c.rarity || ""], ["q", "Owned", r => r.q], ["spare", "Spare", r => r.spare],
  ["decks", "In decks", r => r.used.map(u => `${u.deck} (${u.q})`).join(", ")], ["box", "Location", r => r.box],
  ["price", "Price $", r => Number(r.c.price || 0)]
];
function withSpare(list) {
  // Spare is counted per card name: all printings you own minus copies used in decks.
  const have = ownedByName();
  for (const r of list) r.spare = Math.max(0, Math.min(r.q, have[front(r.name)] - r.used.reduce((a, u) => a + u.q, 0)));
  return list;
}
function render() {
  const list = withSpare(rows());
  const col = COLS.find(c => c[0] === sortKey);
  list.sort((a, b) => {
    const x = col[2](a), y = col[2](b);
    return (typeof x === "number" ? x - y : String(x).localeCompare(String(y))) * sortDir;
  });
  const total = list.reduce((a, r) => a + r.q, 0);
  $("count").textContent = list.length ? `${total} cards, ${list.length} different printings` : owned().length ? "You don't have a card matching that." : "No cards yet. Start on the Scan tab.";
  const page = list.slice(0, shown);
  $("art").hidden = view !== "art";
  $("sheet").hidden = view !== "sheet";
  $("more").hidden = list.length <= shown;
  if (view === "art") {
    $("art").innerHTML = page.map(r => `<button class="card art" data-id="${esc(r.id)}">
      <img loading="lazy" src="${esc(r.c.img || "")}" alt="${esc(r.c.name)}">
      <b>${esc(r.c.name)}</b><span>× ${r.q}${r.used.length ? " · in a deck" : ""}${r.box ? " · " + esc(r.box) : ""}</span></button>`).join("");
  } else {
    $("sheet").innerHTML = `<table><thead><tr>${COLS.map(c => `<th><button data-sort="${c[0]}">${c[1]}${c[0] === sortKey ? (sortDir > 0 ? " ▲" : " ▼") : ""}</button></th>`).join("")}</tr></thead><tbody>${page.map(r =>
      `<tr>${COLS.map(c => c[0] === "name" ? `<td><button data-id="${esc(r.id)}">${esc(c[2](r))}</button></td>` : `<td class="${c[0] === "text" ? "effect" : ""}">${esc(c[0] === "price" ? r.c.price : c[2](r))}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
  }
}
function openCard(id) {
  const e = data.cards[id], c = info[id], dlg = $("dlg");
  if (!e || !c) return;
  const used = inDecks(e.name);
  dlg.innerHTML = `<img src="${esc(c.img)}" alt="${esc(c.name)}">
    <p><b>${esc(c.name)}</b><br>${esc(c.setName)} #${esc(c.num)}<br>${used.length ? "In: " + used.map(u => esc(u.deck) + " (" + u.q + ")").join(", ") : "Not in a deck"}</p>
    <label>How many you own <input id="eq" type="number" min="0" inputmode="numeric" value="${e.q}"></label>
    <label>Location <input id="eb" value="${esc(e.box)}"></label>
    <div class="row"><button id="ok">Save</button><button id="pr">Change printing</button><button id="x">Close</button></div>`;
  dlg.showModal();
  $("x").onclick = () => dlg.close();
  $("ok").onclick = async () => {
    data.cards[id] = { ...e, q: Math.max(0, Math.floor(Number($("eq").value) || 0)), box: $("eb").value.trim(), t: Date.now() };
    dlg.close();
    await save();
    render();
  };
  $("pr").onclick = () => choosePrinting(c, async n => {
    if (n.id === id) return;
    addCard(n.id, e.q, e.box);
    data.cards[id] = { ...e, q: 0, t: Date.now() };
    await save();
    render();
  });
}
$("cards").addEventListener("click", e => {
  const s = e.target.closest("[data-sort]");
  if (s) {
    sortDir = s.dataset.sort === sortKey ? -sortDir : 1;
    sortKey = s.dataset.sort;
    return render();
  }
  const c = e.target.closest("[data-id]");
  if (c) openCard(c.dataset.id);
});
$("q").oninput = $("fColor").onchange = $("fType").onchange = () => { shown = 120; render(); };
$("more").onclick = () => { shown += 120; render(); };
for (const [btn, v] of [["viewArt", "art"], ["viewSheet", "sheet"]]) {
  $(btn).onclick = () => {
    view = v;
    $("viewArt").setAttribute("aria-pressed", v === "art");
    $("viewSheet").setAttribute("aria-pressed", v === "sheet");
    render();
  };
}

/* ---------- Decks ---------- */
let deckId = "";
function renderDecks() {
  const list = liveDecks().sort((a, b) => a[1].name.localeCompare(b[1].name));
  if (!list.some(([id]) => id === deckId)) deckId = list[0]?.[0] || "";
  $("deckPick").innerHTML = list.length ? list.map(([id, d]) => `<option value="${esc(id)}" ${id === deckId ? "selected" : ""}>${esc(d.name)}</option>`).join("") : "<option>No decks yet</option>";
  $("deckEdit").hidden = !deckId;
  if (!deckId) return;
  const d = data.decks[deckId], have = ownedByName(), art = {};
  for (const r of owned()) art[front(r.name)] ||= r.c.img;
  $("deckName").value = d.name;
  // Don't overwrite a list that is being typed (a sync can redraw this screen).
  if ($("deckList").dataset.deck !== deckId || !$("deckList").dataset.dirty) {
    $("deckList").value = d.list.map(x => `${x.q} ${x.n}`).join("\n");
    $("deckList").dataset.deck = deckId;
    delete $("deckList").dataset.dirty;
  }
  let need = 0, got = 0;
  $("deckCards").innerHTML = d.list.map((x, i) => {
    const mine = have[front(x.n)] || 0;
    const elsewhere = inDecks(x.n, deckId);
    const free = Math.max(0, mine - elsewhere.reduce((a, u) => a + u.q, 0));
    // Basic lands are shared between decks, so they aren't reserved.
    const usable = Math.min(x.q, isBasic(x.n) ? mine : free);
    need += x.q; got += usable;
    const cls = usable >= x.q ? "ok" : mine >= x.q ? "warn" : "bad";
    const msg = cls === "ok" ? "You have it" : cls === "warn" ? "Tied up in " + elsewhere.map(u => u.deck).join(", ") : mine ? `You own ${mine} of ${x.q}` : "You don't have it";
    return `<div class="card ${cls}">${art[front(x.n)] ? `<img loading="lazy" src="${esc(art[front(x.n)])}" alt="">` : ""}
      <b>${esc(x.n)}</b><span>${esc(msg)}</span>
      <div class="row"><button data-d="-1" data-i="${i}" aria-label="One fewer">−</button><span>× ${x.q}</span><button data-d="1" data-i="${i}" aria-label="One more">+</button></div></div>`;
  }).join("");
  $("deckSummary").textContent = `${need} cards in deck · ${got} ready · ${need - got} missing or tied up`;
}
async function changeDeck(fn) {
  const d = structuredClone(data.decks[deckId]);
  fn(d);
  d.t = Date.now();
  data.decks[deckId] = d;
  await save();
  renderDecks();
  render();
}
$("newDeck").onclick = async () => {
  deckId = crypto.randomUUID();
  data.decks[deckId] = { name: "New deck " + (liveDecks().length + 1), list: [], t: Date.now() };
  await save();
  renderDecks();
};
$("deckPick").onchange = e => { deckId = e.target.value; renderDecks(); };
$("deckName").onchange = e => changeDeck(d => (d.name = e.target.value.trim() || d.name));
$("deckAdd").onclick = async () => {
  const typed = $("deckCard").value.trim();
  if (!typed) return;
  await loadNames().catch(() => {});
  const exact = names?.find(n => n.key === front(typed));
  const name = exact?.name || (await byName(typed).catch(() => null))?.name;
  if (!name) return ($("deckSummary").textContent = "No single card matches that. Type more of the name.");
  $("deckCard").value = "";
  changeDeck(d => {
    const x = d.list.find(x => front(x.n) === front(name));
    if (x) x.q++;
    else d.list.push({ n: name, q: 1 });
  });
};
$("deckList").oninput = () => ($("deckList").dataset.dirty = "1");
$("deckSave").onclick = () => {
  const list = parseList($("deckList").value);
  delete $("deckList").dataset.dirty;
  changeDeck(d => (d.list = list));
};
$("deckCards").addEventListener("click", e => {
  const b = e.target.closest("button[data-d]");
  if (!b) return;
  changeDeck(d => {
    const i = Number(b.dataset.i);
    d.list[i].q += Number(b.dataset.d);
    if (d.list[i].q < 1) d.list.splice(i, 1);
  });
});
$("deleteDeck").onclick = () => {
  if (confirm("Delete this deck? Your cards stay in the collection.")) changeDeck(d => (d.del = true));
};
$("copyMissing").onclick = async () => {
  const have = ownedByName();
  const text = data.decks[deckId].list.map(x => {
    const used = isBasic(x.n) ? 0 : inDecks(x.n, deckId).reduce((a, u) => a + u.q, 0);
    const short = x.q - Math.max(0, (have[front(x.n)] || 0) - used);
    return short > 0 ? `${Math.min(short, x.q)} ${x.n}` : null;
  }).filter(Boolean).join("\n");
  await navigator.clipboard.writeText(text);
  $("deckSummary").textContent = text ? "Missing cards copied." : "Nothing is missing.";
};

/* ---------- sync ---------- */
let syncTimer = 0, syncing = false, again = false;
const cfg = () => ({ repo: localStorage.getItem("repo") || "", token: localStorage.getItem("token") || "" });
function merge(a, b) {
  const out = { cards: { ...a.cards }, decks: { ...a.decks } };
  for (const k of ["cards", "decks"]) {
    for (const [id, v] of Object.entries(b[k] || {})) if (!out[k][id] || v.t > out[k][id].t) out[k][id] = v;
  }
  return out;
}
const toB64 = s => {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};
const stable = d => JSON.stringify(["cards", "decks"].map(k => Object.keys(d[k] || {}).sort().map(id => [id, d[k][id].t])));
function gh(path, opts = {}, accept = "application/vnd.github.object+json") {
  const { repo, token } = cfg();
  return fetch(`https://api.github.com/repos/${repo}${path}`, { ...opts, cache: "no-store", headers: { Authorization: "Bearer " + token, Accept: accept } });
}
function status(short, long) {
  $("syncBtn").textContent = "Sync: " + short;
  $("syncStatus").textContent = long || "";
}
async function sync() {
  const { repo, token } = cfg();
  if (!repo || !token) return status("off");
  if (syncing) return (again = true);
  syncing = true;
  status("working");
  try {
    for (let attempt = 0; ; attempt++) {
      const meta = await gh("/contents/collection.json");
      let remote = { cards: {}, decks: {} }, sha;
      if (meta.ok) {
        sha = (await meta.json()).sha;
        const blob = await gh("/git/blobs/" + sha, {}, "application/vnd.github.raw+json");
        if (!blob.ok) throw new Error("GitHub said " + blob.status);
        remote = await blob.json();
      } else if (meta.status !== 404) {
        throw new Error(meta.status === 401 ? "the token was rejected" : "GitHub said " + meta.status);
      } else if (!(await gh("", {}, "application/vnd.github+json")).ok) {
        throw new Error("that repository wasn't found, or the token can't see it");
      }
      data = merge(data, remote);
      await kv("readwrite", "data", data);
      if (stable(data) === stable(remote)) break;
      const put = await gh("/contents/collection.json", { method: "PUT", body: JSON.stringify({ message: "Update collection", content: toB64(JSON.stringify(data)), sha }) });
      if (put.ok) break;
      if (![409, 422].includes(put.status) || attempt > 2) throw new Error(put.status === 403 ? "the token needs Contents: Read and write" : "GitHub said " + put.status);
    }
    status("done", "Last synced " + new Date().toLocaleTimeString());
    render();
    if (!$("decks").contains(document.activeElement)) renderDecks();
    await fetchMissingInfo();
  } catch (e) {
    status("failed", "Sync failed: " + e.message + ". Your changes are still saved on this device.");
  }
  syncing = false;
  if (again) { again = false; scheduleSync(); }
}
function scheduleSync() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(sync, 2500);
}
$("saveSync").onclick = () => {
  const repo = $("repo").value.trim().replace(/^https:\/\/github\.com\//, "").replace(/\/$/, "");
  const token = $("token").value.trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || (!token && !cfg().token)) return status("off", "Enter the repository as yourname/mtg-data, and the token.");
  localStorage.setItem("repo", repo);
  if (token) localStorage.setItem("token", token);
  $("token").value = "";
  sync();
};
$("forgetSync").onclick = () => {
  localStorage.removeItem("token");
  localStorage.removeItem("repo");
  status("off", "Sync is off on this device.");
};
$("syncBtn").onclick = () => (cfg().token ? sync() : show("setup"));
document.addEventListener("visibilitychange", () => { if (!document.hidden) sync(); });

/* ---------- backup ---------- */
function download(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
$("exportCsv").onclick = () => {
  const list = withSpare(owned().map(r => ({ ...r, used: inDecks(r.name) })));
  const cell = v => `"${String(v ?? "").replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"`;
  download("my-cards.csv", [COLS.map(c => cell(c[1])).join(","), ...list.map(r => COLS.map(c => cell(c[2](r))).join(","))].join("\n"), "text/csv");
};
$("exportJson").onclick = () => download("my-cards-backup.json", JSON.stringify(data), "application/json");
$("importJson").onchange = async e => {
  try {
    const d = JSON.parse(await e.target.files[0].text());
    if (!d.cards || !d.decks) throw new Error();
    data = merge(data, d);
    await save();
    render();
    renderDecks();
    status("restored", "Backup restored.");
    fetchMissingInfo();
  } catch {
    status("failed", "That file isn't a My Cards backup.");
  }
  e.target.value = "";
};

/* ---------- start ---------- */
function show(tab) {
  for (const s of ["scan", "cards", "decks", "setup"]) $(s).hidden = s !== tab;
  document.querySelectorAll("nav button").forEach(b => b.dataset.tab === tab ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
  if (tab === "cards") render();
  if (tab === "decks") renderDecks();
  if (tab === "scan" || tab === "decks") loadNames().catch(() => {});
}
document.querySelector("nav").onclick = e => { const b = e.target.closest("button"); if (b) show(b.dataset.tab); };
(async () => {
  data = (await kv("readonly", "data")) || data;
  info = (await kv("readonly", "info")) || info;
  $("repo").value = cfg().repo;
  navigator.storage?.persist?.();
  render();
  loadNames().catch(() => {});
  fetchMissingInfo().catch(() => {});
  sync();
})();
