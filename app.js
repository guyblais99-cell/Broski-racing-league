import { firebaseConfig, FIREBASE_ENABLED } from "./firebase-config.js";

import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js";
import {
  getAuth,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js";
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  collection,
  getDocs,
  addDoc,
  onSnapshot,
  query,
  orderBy,
  limit,
  deleteDoc,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js";

const LOCAL_KEY = "broski_league_data_v1";

const defaultData = {
  leagueName: "Broski Racing League",
  seasonLabel: "2025–26 Season",
  pointsScale: [25, 18, 15, 12, 10, 8, 6, 4, 2, 1],
  drops: 1,
  schedule: [
    { id: "r1", round: 1, date: "2025-11-12", track: "Road America", config: "Full Course", status: "completed" },
    { id: "r2", round: 2, date: "2025-11-19", track: "Watkins Glen", config: "Boot", status: "completed" },
    { id: "r3", round: 3, date: "2025-11-26", track: "Sebring", config: "International", status: "completed" },
    { id: "r4", round: 4, date: "2025-12-03", track: "Spa-Francorchamps", config: "Grand Prix", status: "upcoming" },
    { id: "r5", round: 5, date: "2025-12-10", track: "Suzuka", config: "Grand Prix", status: "upcoming" },
    { id: "r6", round: 6, date: "2025-12-17", track: "Nürburgring", config: "GP", status: "upcoming" },
    { id: "r7", round: 7, date: "2026-01-07", track: "Laguna Seca", config: "Full Course", status: "upcoming" },
    { id: "r8", round: 8, date: "2026-01-14", track: "Bathurst", config: "Mount Panorama", status: "upcoming" }
  ],
  results: {
    r1: [
      { name: "Alex Rivera", position: 1, points: 25, incidents: 2 },
      { name: "Jordan Lee", position: 2, points: 18, incidents: 0 },
      { name: "Sam Okonkwo", position: 3, points: 15, incidents: 4 },
      { name: "Casey Nguyen", position: 4, points: 12, incidents: 1 },
      { name: "Morgan Blake", position: 5, points: 10, incidents: 3 },
      { name: "Riley Chen", position: 6, points: 8, incidents: 2 },
      { name: "Taylor Brooks", position: 7, points: 6, incidents: 0 },
      { name: "Jamie Torres", position: 8, points: 4, incidents: 5 }
    ],
    r2: [
      { name: "Jordan Lee", position: 1, points: 25, incidents: 1 },
      { name: "Alex Rivera", position: 2, points: 18, incidents: 2 },
      { name: "Casey Nguyen", position: 3, points: 15, incidents: 0 },
      { name: "Sam Okonkwo", position: 4, points: 12, incidents: 3 },
      { name: "Riley Chen", position: 5, points: 10, incidents: 1 },
      { name: "Morgan Blake", position: 6, points: 8, incidents: 4 },
      { name: "Jamie Torres", position: 7, points: 6, incidents: 2 },
      { name: "Taylor Brooks", position: 8, points: 4, incidents: 0 }
    ],
    r3: [
      { name: "Sam Okonkwo", position: 1, points: 25, incidents: 0 },
      { name: "Alex Rivera", position: 2, points: 18, incidents: 1 },
      { name: "Jordan Lee", position: 3, points: 15, incidents: 2 },
      { name: "Riley Chen", position: 4, points: 12, incidents: 1 },
      { name: "Casey Nguyen", position: 5, points: 10, incidents: 3 },
      { name: "Taylor Brooks", position: 6, points: 8, incidents: 0 },
      { name: "Morgan Blake", position: 7, points: 6, incidents: 5 },
      { name: "Jamie Torres", position: 8, points: 4, incidents: 2 }
    ]
  },
  messages: [
    {
      id: "m1",
      name: "League Admin",
      text: "Welcome to Broski Racing. Results are uploaded by admin after each round.",
      ts: Date.now() - 1000 * 60 * 60 * 48
    }
  ]
};

let auth = null;
let db = null;
let useFirebase = false;
let adminUser = null;
let data = structuredClone(defaultData);
let unsubMessages = null;

async function initFirebase() {
  if (!FIREBASE_ENABLED || !firebaseConfig.apiKey || firebaseConfig.apiKey === "YOUR_API_KEY") {
    console.info("Firebase disabled — local mode. Edit firebase-config.js to enable.");
    useFirebase = false;
    loadLocal();
    return;
  }
  try {
    const app = initializeApp(firebaseConfig);
    auth = getAuth(app);
    db = getFirestore(app);
    useFirebase = true;
    onAuthStateChanged(auth, (user) => {
      adminUser = user;
      renderAdmin();
    });
    await loadFromFirestore();
    listenMessages();
  } catch (err) {
    console.error("Firebase init failed", err);
    useFirebase = false;
    loadLocal();
    setStatusBanner("Firebase failed — local data. Check config / console.");
  }
}

function setStatusBanner(msg) {
  let el = document.getElementById("fbStatus");
  if (!el) {
    el = document.createElement("div");
    el.id = "fbStatus";
    el.style.cssText =
      "position:fixed;bottom:12px;left:12px;z-index:99;background:#1a2230;border:1px solid #243044;padding:0.55rem 0.9rem;border-radius:10px;font-size:0.82rem;color:#8b9bb4;max-width:420px";
    document.body.appendChild(el);
  }
  el.textContent = msg;
}

function loadLocal() {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    if (raw) data = { ...structuredClone(defaultData), ...JSON.parse(raw) };
    else {
      data = structuredClone(defaultData);
      localStorage.setItem(LOCAL_KEY, JSON.stringify(data));
    }
  } catch {
    data = structuredClone(defaultData);
  }
}

function saveLocal() {
  localStorage.setItem(LOCAL_KEY, JSON.stringify(data));
}

async function loadFromFirestore() {
  const settingsRef = doc(db, "league", "settings");
  const settingsSnap = await getDoc(settingsRef);
  if (!settingsSnap.exists()) await seedFirestore();

  const settings = (await getDoc(settingsRef)).data() || {};
  data.leagueName = settings.leagueName || defaultData.leagueName;
  data.seasonLabel = settings.seasonLabel || defaultData.seasonLabel;
  data.pointsScale = settings.pointsScale || defaultData.pointsScale;
  data.drops = settings.drops ?? defaultData.drops;

  const schedSnap = await getDocs(collection(db, "schedule"));
  data.schedule = [];
  schedSnap.forEach((d) => data.schedule.push({ id: d.id, ...d.data() }));
  data.schedule.sort((a, b) => a.round - b.round);
  if (!data.schedule.length) data.schedule = structuredClone(defaultData.schedule);

  const resSnap = await getDocs(collection(db, "results"));
  data.results = {};
  resSnap.forEach((d) => {
    data.results[d.id] = d.data().entries || [];
  });

  refreshAll();
}

async function seedFirestore() {
  await setDoc(doc(db, "league", "settings"), {
    leagueName: defaultData.leagueName,
    seasonLabel: defaultData.seasonLabel,
    pointsScale: defaultData.pointsScale,
    drops: defaultData.drops,
    seededAt: serverTimestamp()
  });
  for (const s of defaultData.schedule) {
    const { id, ...rest } = s;
    await setDoc(doc(db, "schedule", id), rest);
  }
  for (const [rid, entries] of Object.entries(defaultData.results)) {
    await setDoc(doc(db, "results", rid), { entries });
  }
  for (const m of defaultData.messages) {
    await addDoc(collection(db, "messages"), { name: m.name, text: m.text, ts: m.ts });
  }
}

function listenMessages() {
  if (unsubMessages) unsubMessages();
  const q = query(collection(db, "messages"), orderBy("ts", "desc"), limit(100));
  unsubMessages = onSnapshot(q, (snap) => {
    data.messages = [];
    snap.forEach((d) => {
      const v = d.data();
      data.messages.push({
        id: d.id,
        name: v.name,
        text: v.text,
        ts: v.ts?.toMillis?.() || v.ts || Date.now()
      });
    });
    renderHub();
  });
}

async function saveSettings() {
  if (useFirebase) {
    await setDoc(
      doc(db, "league", "settings"),
      {
        leagueName: data.leagueName,
        seasonLabel: data.seasonLabel,
        pointsScale: data.pointsScale,
        drops: data.drops
      },
      { merge: true }
    );
  } else saveLocal();
}

async function saveScheduleItem(item) {
  if (useFirebase) {
    const { id, ...rest } = item;
    await setDoc(doc(db, "schedule", id), rest, { merge: true });
  } else saveLocal();
}

async function saveResults(roundId, entries) {
  if (useFirebase) await setDoc(doc(db, "results", roundId), { entries });
  else {
    data.results = data.results || {};
    data.results[roundId] = entries;
    saveLocal();
  }
}

async function postMessage(name, text) {
  if (useFirebase) {
    await addDoc(collection(db, "messages"), { name, text, ts: Date.now() });
  } else {
    data.messages = data.messages || [];
    data.messages.push({ id: "m" + Date.now(), name, text, ts: Date.now() });
    saveLocal();
    renderHub();
  }
}

function computeStandings() {
  const scale = data.pointsScale || defaultData.pointsScale;
  const drops = Number(data.drops) || 0;
  const map = new Map();
  Object.values(data.results || {}).forEach((rows) => {
    rows.forEach((r) => {
      if (!map.has(r.name)) {
        map.set(r.name, { name: r.name, pointsList: [], wins: 0, podiums: 0, starts: 0, best: 99 });
      }
      const d = map.get(r.name);
      const pts = r.points != null ? r.points : scale[r.position - 1] || 0;
      d.pointsList.push(pts);
      d.starts += 1;
      if (r.position === 1) d.wins += 1;
      if (r.position <= 3) d.podiums += 1;
      if (r.position < d.best) d.best = r.position;
    });
  });
  return Array.from(map.values())
    .map((d) => {
      const sorted = [...d.pointsList].sort((a, b) => a - b);
      const counted = drops > 0 ? sorted.slice(drops) : sorted;
      return {
        name: d.name,
        points: counted.reduce((s, v) => s + v, 0),
        wins: d.wins,
        podiums: d.podiums,
        starts: d.starts,
        best: d.best === 99 ? "–" : d.best
      };
    })
    .sort((a, b) => b.points - a.points || b.wins - a.wins || a.best - b.best);
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatDate(iso) {
  if (!iso) return "–";
  return new Date(iso + "T12:00:00").toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric"
  });
}

function showSection(id) {
  document.querySelectorAll(".section").forEach((s) => s.classList.toggle("active", s.id === id));
  document.querySelectorAll(".nav-link").forEach((a) => a.classList.toggle("active", a.dataset.section === id));
  document.getElementById("mainNav").classList.remove("open");
  if (id === "admin") renderAdmin();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function renderHome() {
  const upcoming = data.schedule
    .filter((s) => s.status === "upcoming")
    .sort((a, b) => a.date.localeCompare(b.date))[0];
  const card = document.getElementById("nextRaceCard");
  if (upcoming) {
    card.innerHTML = `<h3>R${upcoming.round} · ${escapeHtml(upcoming.track)}</h3>
      <div class="meta">${escapeHtml(upcoming.config || "")}</div>
      <div class="meta">${formatDate(upcoming.date)}</div>
      <div style="margin-top:0.75rem"><span class="badge upcoming">Upcoming</span></div>`;
  } else {
    card.innerHTML = `<h3>Season complete</h3><div class="meta">No upcoming rounds</div>`;
  }
  const standings = computeStandings();
  const completed = data.schedule.filter((s) => s.status === "completed").length;
  const leader = standings[0];
  document.getElementById("quickStats").innerHTML = `
    <div class="stat-card"><div class="label">Rounds done</div><div class="value">${completed}/${data.schedule.length}</div></div>
    <div class="stat-card"><div class="label">Drivers</div><div class="value">${standings.length}</div></div>
    <div class="stat-card"><div class="label">Leader</div><div class="value" style="font-size:1.1rem">${leader ? escapeHtml(leader.name.split(" ")[0]) : "–"}</div></div>
    <div class="stat-card"><div class="label">Data</div><div class="value" style="font-size:0.95rem">${useFirebase ? "Live" : "Local"}</div></div>`;
  document.querySelector(".logo-title").textContent = (data.leagueName || "Broski Racing League")
    .split(" ")
    .slice(0, 2)
    .join(" ");
}

function renderSchedule() {
  document.querySelector("#scheduleTable tbody").innerHTML = data.schedule
    .slice()
    .sort((a, b) => a.round - b.round)
    .map(
      (s) => `<tr>
      <td>R${s.round}</td><td>${formatDate(s.date)}</td><td>${escapeHtml(s.track)}</td>
      <td>${escapeHtml(s.config || "")}</td><td><span class="badge ${s.status}">${s.status}</span></td>
    </tr>`
    )
    .join("");
}

function renderStandings() {
  document.querySelector("#standingsTable tbody").innerHTML = computeStandings()
    .map(
      (d, i) => `<tr>
      <td class="pos-${i + 1 <= 3 ? i + 1 : ""}">${i + 1}</td>
      <td>${escapeHtml(d.name)}</td><td><strong>${d.points}</strong></td>
      <td>${d.wins}</td><td>${d.podiums}</td><td>${d.starts}</td><td>${d.best}</td>
    </tr>`
    )
    .join("");
}

let selectedRoundId = null;

function renderResults() {
  const list = document.getElementById("roundList");
  const rounds = data.schedule.slice().sort((a, b) => a.round - b.round);
  list.innerHTML = rounds
    .map((s) => {
      const has = !!(data.results && data.results[s.id]?.length);
      return `<li><button type="button" data-rid="${s.id}" class="${selectedRoundId === s.id ? "active" : ""}">
        R${s.round} · ${escapeHtml(s.track)} ${has ? "✓" : ""}</button></li>`;
    })
    .join("");
  list.querySelectorAll("button").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedRoundId = btn.dataset.rid;
      renderResults();
    });
  });
  if (!selectedRoundId && rounds.length) {
    selectedRoundId = (rounds.find((r) => data.results?.[r.id]?.length) || rounds[0]).id;
  }
  renderResultDetail();
}

function renderResultDetail() {
  const el = document.getElementById("resultDetail");
  const s = data.schedule.find((x) => x.id === selectedRoundId);
  if (!s) {
    el.innerHTML = `<p class="muted">Select a race.</p>`;
    return;
  }
  const rows = data.results?.[s.id] || [];
  if (!rows.length) {
    el.innerHTML = `<h3>R${s.round} · ${escapeHtml(s.track)}</h3>
      <p class="muted">${formatDate(s.date)} · ${escapeHtml(s.config || "")}</p>
      <p class="muted" style="margin-top:1rem">No results uploaded yet.</p>`;
    return;
  }
  el.innerHTML = `<h3>R${s.round} · ${escapeHtml(s.track)}</h3>
    <p class="muted">${formatDate(s.date)} · ${escapeHtml(s.config || "")}</p>
    <div class="table-wrap" style="margin-top:1rem"><table class="data-table">
      <thead><tr><th>Pos</th><th>Driver</th><th>Pts</th><th>Inc</th></tr></thead>
      <tbody>${rows
        .slice()
        .sort((a, b) => a.position - b.position)
        .map(
          (r) => `<tr>
          <td class="pos-${r.position <= 3 ? r.position : ""}">${r.position}</td>
          <td>${escapeHtml(r.name)}</td>
          <td>${r.points != null ? r.points : "–"}</td>
          <td>${r.incidents != null ? r.incidents : "–"}</td>
        </tr>`
        )
        .join("")}</tbody></table></div>`;
}

function renderDrivers() {
  const standings = computeStandings();
  const grid = document.getElementById("driversGrid");
  if (!standings.length) {
    grid.innerHTML = `<p class="muted">No drivers yet.</p>`;
    return;
  }
  grid.innerHTML = standings
    .map(
      (d, i) => `<div class="driver-card">
      <div class="name">${i + 1}. ${escapeHtml(d.name)}</div>
      <div class="stat-line"><span>Points</span><strong>${d.points}</strong></div>
      <div class="stat-line"><span>Wins</span><span>${d.wins}</span></div>
      <div class="stat-line"><span>Podiums</span><span>${d.podiums}</span></div>
      <div class="stat-line"><span>Starts</span><span>${d.starts}</span></div>
      <div class="stat-line"><span>Best finish</span><span>${d.best}</span></div>
    </div>`
    )
    .join("");
}

function renderHub() {
  const feed = document.getElementById("hubFeed");
  const msgs = (data.messages || []).slice().sort((a, b) => b.ts - a.ts);
  if (!msgs.length) {
    feed.innerHTML = `<p class="muted">No messages yet.</p>`;
    return;
  }
  feed.innerHTML = msgs
    .map(
      (m) => `<div class="hub-message">
      <div class="meta"><strong>${escapeHtml(m.name)}</strong><span>${new Date(m.ts).toLocaleString()}</span></div>
      <div class="body">${escapeHtml(m.text)}</div>
    </div>`
    )
    .join("");
}

function renderAdmin() {
  const login = document.getElementById("adminLogin");
  const panel = document.getElementById("adminPanel");
  const mode = document.getElementById("adminModeHint");
  if (useFirebase) {
    mode.textContent = "Firebase Auth — use the admin email/password from Firebase Console → Authentication.";
    document.getElementById("loginEmailRow").classList.remove("hidden");
    document.getElementById("adminEmail").required = true;
    if (adminUser) {
      login.classList.add("hidden");
      panel.classList.remove("hidden");
      fillAdminForms();
    } else {
      login.classList.remove("hidden");
      panel.classList.add("hidden");
    }
  } else {
    mode.textContent = "Local mode — password thunder2026. Data stays on this browser only.";
    document.getElementById("loginEmailRow").classList.add("hidden");
    document.getElementById("adminEmail").required = false;
    if (sessionStorage.getItem("broski_admin") === "1") {
      login.classList.add("hidden");
      panel.classList.remove("hidden");
      fillAdminForms();
    } else {
      login.classList.remove("hidden");
      panel.classList.add("hidden");
    }
  }
}

function fillAdminForms() {
  const opts = data.schedule
    .slice()
    .sort((a, b) => a.round - b.round)
    .map((s) => `<option value="${s.id}">R${s.round} · ${escapeHtml(s.track)} (${s.status})</option>`)
    .join("");
  document.getElementById("uploadRound").innerHTML = opts;
  document.getElementById("editRoundSelect").innerHTML = opts;
  document.getElementById("pointsScale").value = (data.pointsScale || []).join(",");
  document.getElementById("drops").value = data.drops ?? 1;
  document.getElementById("leagueName").value = data.leagueName || "";
  document.getElementById("seasonLabel").value = data.seasonLabel || "";
  const editSel = document.getElementById("editRoundSelect");
  const loadEdit = () => {
    const s = data.schedule.find((x) => x.id === editSel.value);
    if (!s) return;
    document.getElementById("editTrack").value = s.track || "";
    document.getElementById("editConfig").value = s.config || "";
    document.getElementById("editDate").value = s.date || "";
    document.getElementById("editStatus").value = s.status || "upcoming";
  };
  editSel.onchange = loadEdit;
  loadEdit();
}

function normalizeResults(raw) {
  let rows = [];
  if (Array.isArray(raw)) rows = raw;
  else if (raw?.results && Array.isArray(raw.results)) rows = raw.results;
  else if (raw?.session_results && Array.isArray(raw.session_results)) {
    const race =
      raw.session_results.find((s) => s.simsession_type === 3 || /race/i.test(s.simsession_name || "")) ||
      raw.session_results[raw.session_results.length - 1];
    if (race?.results) rows = race.results;
  } else if (raw?.sessionResults) rows = raw.sessionResults;

  const scale = data.pointsScale || defaultData.pointsScale;
  const positions = rows.map((x) => x.finish_position ?? x.finishPosition ?? x.position).filter((v) => v != null);
  const hasZero = positions.some((p) => p === 0);

  return rows
    .map((r, idx) => {
      const name = r.name || r.display_name || r.displayName || r.driver_name || r.driverName || null;
      let position = r.position ?? r.finish_position ?? r.finishPosition ?? r.finish_pos ?? idx + 1;
      if (hasZero && typeof position === "number") position = position + 1;
      const incidents = r.incidents ?? r.inc ?? null;
      let points = r.points ?? r.champ_points ?? null;
      if (points == null) points = scale[position - 1] || 0;
      if (!name) return null;
      return {
        name: String(name).trim(),
        position: Number(position),
        points: Number(points),
        incidents: incidents != null ? Number(incidents) : null
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.position - b.position);
}

function renderPodiumAndHomeStandings() {
  const list = computeStandings();
  for (let i = 1; i <= 3; i++) {
    const d = list[i - 1];
    const nameEl = document.querySelector(`.podium-driver[data-slot="${i}"]`);
    const ptsEl = document.querySelector(`.podium-pts[data-pts="${i}"]`);
    if (nameEl) nameEl.textContent = d ? d.name : "—";
    if (ptsEl) ptsEl.textContent = d ? d.points + " pts" : "";
  }
  const tbody = document.querySelector("#homeStandingsTable tbody");
  if (tbody) {
    if (!list.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="muted">No results yet this season.</td></tr>`;
    } else {
      tbody.innerHTML = list
        .map(
          (d, i) => `<tr>
          <td class="pos-${i + 1 <= 3 ? i + 1 : ""}">${i + 1}</td>
          <td>${escapeHtml(d.name)}</td>
          <td><strong>${d.points}</strong></td>
          <td>${d.wins}</td>
          <td>${d.podiums}</td>
          <td>${d.starts}</td>
          <td>${d.best}</td>
        </tr>`
        )
        .join("");
    }
  }
}

function refreshAll() {
  renderHome();
  renderPodiumAndHomeStandings();
  renderSchedule();
  renderStandings();
  renderResults();
  renderDrivers();
  renderHub();
}

document.querySelectorAll(".nav-link").forEach((a) => {
  a.addEventListener("click", (e) => {
    e.preventDefault();
    showSection(a.dataset.section);
  });
});
document.querySelectorAll("[data-section]").forEach((el) => {
  if (el.classList.contains("nav-link")) return;
  el.addEventListener("click", (e) => {
    e.preventDefault();
    const id = el.getAttribute("data-section");
    if (id) showSection(id);
  });
});
document.getElementById("mobileToggle").addEventListener("click", () => {
  document.getElementById("mainNav").classList.toggle("open");
});

document.getElementById("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = document.getElementById("loginError");
  err.classList.add("hidden");
  const password = document.getElementById("adminPassword").value;
  if (useFirebase) {
    const email = document.getElementById("adminEmail").value.trim();
    try {
      await signInWithEmailAndPassword(auth, email, password);
      document.getElementById("adminPassword").value = "";
    } catch (ex) {
      err.textContent = ex.message || "Login failed";
      err.classList.remove("hidden");
    }
  } else {
    const localPw = localStorage.getItem("broski_local_pw") || "thunder2026";
    if (password === localPw) {
      sessionStorage.setItem("broski_admin", "1");
      document.getElementById("adminPassword").value = "";
      renderAdmin();
    } else {
      err.textContent = "Incorrect password.";
      err.classList.remove("hidden");
    }
  }
});

document.getElementById("logoutBtn").addEventListener("click", async () => {
  if (useFirebase && auth) await signOut(auth);
  sessionStorage.removeItem("broski_admin");
  renderAdmin();
});

document.getElementById("changePwBtn").addEventListener("click", () => {
  if (useFirebase) {
    alert("Change the password in Firebase Console → Authentication → Users.");
    return;
  }
  const next = prompt("New local admin password (min 6 chars):");
  if (!next || next.length < 6) return;
  localStorage.setItem("broski_local_pw", next);
  alert("Local password updated.");
});

document.getElementById("resetDataBtn").addEventListener("click", async () => {
  if (!confirm("Reset league data to demo defaults?")) return;
  if (useFirebase) {
    if (!adminUser) return alert("Login required.");
    for (const s of defaultData.schedule) {
      const { id, ...rest } = s;
      await setDoc(doc(db, "schedule", id), rest);
    }
    const resSnap = await getDocs(collection(db, "results"));
    for (const d of resSnap.docs) await deleteDoc(d.ref);
    for (const [rid, entries] of Object.entries(defaultData.results)) {
      await setDoc(doc(db, "results", rid), { entries });
    }
    await setDoc(doc(db, "league", "settings"), {
      leagueName: defaultData.leagueName,
      seasonLabel: defaultData.seasonLabel,
      pointsScale: defaultData.pointsScale,
      drops: defaultData.drops
    });
    await loadFromFirestore();
    alert("Firestore demo data restored.");
  } else {
    data = structuredClone(defaultData);
    saveLocal();
    refreshAll();
    alert("Local demo data restored.");
  }
  fillAdminForms();
});

document.getElementById("processUpload").addEventListener("click", async () => {
  if (useFirebase && !adminUser) return alert("Login required.");
  const status = document.getElementById("uploadStatus");
  status.textContent = "Processing…";
  let rawText = document.getElementById("jsonPaste").value.trim();
  const fileInput = document.getElementById("jsonFile");
  if (fileInput.files?.[0]) rawText = await fileInput.files[0].text();
  if (!rawText) {
    status.textContent = "Provide JSON file or paste.";
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (ex) {
    status.textContent = "Invalid JSON: " + ex.message;
    return;
  }
  const normalized = normalizeResults(parsed);
  if (!normalized.length) {
    status.textContent = "No driver results found in that JSON.";
    return;
  }
  const roundId = document.getElementById("uploadRound").value;
  await saveResults(roundId, normalized);
  data.results = data.results || {};
  data.results[roundId] = normalized;
  const sched = data.schedule.find((s) => s.id === roundId);
  if (sched) {
    sched.status = "completed";
    await saveScheduleItem(sched);
  }
  status.textContent = `Saved ${normalized.length} drivers.`;
  document.getElementById("jsonPaste").value = "";
  fileInput.value = "";
  if (useFirebase) await loadFromFirestore();
  else {
    saveLocal();
    refreshAll();
  }
  fillAdminForms();
});

document.getElementById("saveScheduleBtn").addEventListener("click", async () => {
  if (useFirebase && !adminUser) return alert("Login required.");
  const id = document.getElementById("editRoundSelect").value;
  const s = data.schedule.find((x) => x.id === id);
  if (!s) return;
  s.track = document.getElementById("editTrack").value.trim();
  s.config = document.getElementById("editConfig").value.trim();
  s.date = document.getElementById("editDate").value;
  s.status = document.getElementById("editStatus").value;
  await saveScheduleItem(s);
  if (!useFirebase) saveLocal();
  refreshAll();
  fillAdminForms();
  alert("Schedule updated.");
});

document.getElementById("savePointsBtn").addEventListener("click", async () => {
  if (useFirebase && !adminUser) return alert("Login required.");
  const scale = document
    .getElementById("pointsScale")
    .value.split(",")
    .map((x) => Number(x.trim()))
    .filter((n) => !Number.isNaN(n));
  data.pointsScale = scale.length ? scale : defaultData.pointsScale;
  data.drops = Math.max(0, Number(document.getElementById("drops").value) || 0);
  await saveSettings();
  if (!useFirebase) saveLocal();
  refreshAll();
  alert("Points rules saved.");
});

document.getElementById("saveLeagueBtn").addEventListener("click", async () => {
  if (useFirebase && !adminUser) return alert("Login required.");
  data.leagueName = document.getElementById("leagueName").value.trim() || data.leagueName;
  data.seasonLabel = document.getElementById("seasonLabel").value.trim() || data.seasonLabel;
  await saveSettings();
  if (!useFirebase) saveLocal();
  refreshAll();
  alert("League info saved.");
});

document.getElementById("exportDataBtn").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `broski-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
});

document.getElementById("importDataFile").addEventListener("change", async (e) => {
  if (useFirebase && !adminUser) return alert("Login required.");
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const imported = JSON.parse(await file.text());
    if (!imported.schedule) throw new Error("Missing schedule");
    if (useFirebase) {
      for (const s of imported.schedule) {
        const { id, ...rest } = s;
        await setDoc(doc(db, "schedule", id), rest);
      }
      if (imported.results) {
        for (const [rid, entries] of Object.entries(imported.results)) {
          await setDoc(doc(db, "results", rid), { entries });
        }
      }
      data.leagueName = imported.leagueName || data.leagueName;
      data.seasonLabel = imported.seasonLabel || data.seasonLabel;
      data.pointsScale = imported.pointsScale || data.pointsScale;
      data.drops = imported.drops ?? data.drops;
      await saveSettings();
      await loadFromFirestore();
    } else {
      data = { ...data, ...imported };
      saveLocal();
      refreshAll();
    }
    fillAdminForms();
    alert("Import complete.");
  } catch (ex) {
    alert("Import failed: " + ex.message);
  }
  e.target.value = "";
});

document.getElementById("hubForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = document.getElementById("hubName").value.trim();
  const text = document.getElementById("hubMessage").value.trim();
  if (!name || !text) return;
  await postMessage(name, text);
  document.getElementById("hubMessage").value = "";
  if (!useFirebase) renderHub();
});

document.getElementById("refreshHub").addEventListener("click", async () => {
  if (useFirebase) await loadFromFirestore();
  else {
    loadLocal();
    renderHub();
  }
});

window.addEventListener("hashchange", () => {
  const id = location.hash.replace("#", "") || "home";
  if (document.getElementById(id)) showSection(id);
});

initFirebase().then(() => {
  const initial = location.hash.replace("#", "") || "home";
  if (document.getElementById(initial)) showSection(initial);
  else showSection("home");
  if (useFirebase) setStatusBanner("Connected to Firebase · live shared data");
});
