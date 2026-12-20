// Admin "Intro video": an animated season roadmap built from the league's schedule
// and uploaded race results, exportable as an MP4 (or WebM where MP4 isn't available).

import { trackMapPath } from "./track-maps.js";

const STORE_KEY = "broski_intro_video_v1";
const W = 1920;
const H = 1080;
const FPS = 30;
const HIGHLIGHT_COLOR = "#ffcf3d";
const INCIDENT_COLOR = "#ff4b4b";
const ROUND_COLORS = ["#5b8cff", "#4cd37a", "#ffcf3d", "#ff8a3d", "#ff4b4b", "#c77dff", "#3dd9d6"];
const PLACEHOLDER_COLOR = "#8fb4f0";
const DEFAULT_TIMING = { ov: 2.8, dr: 1.3, pb: 2.6, it: 0.9, gp: 0.5, pf: 1.5, fh: 4.5 };
const TIMING_LABELS = [
  ["ov", "Full season view"],
  ["dr", "Zoom into the race"],
  ["pb", "Progress bar fill"],
  ["it", "Between each highlight / incident"],
  ["gp", "Pause between the two groups"],
  ["pf", "Pause before finale"],
  ["fh", "Finale hold"]
];
const IMAGE_DB = "broski_intro_images";
const IMAGE_MAX = 900;
const EMOJI_FONT = "'Apple Color Emoji','Segoe UI Emoji','Noto Color Emoji',sans-serif";
const F = (size) => `italic 800 ${size}px Inter, 'Arial Black', sans-serif`;
const DISPLAY = (size) => `700 ${size}px Orbitron, Inter, 'Arial Black', sans-serif`;

export function createIntroVideo(api) {
  const $ = (id) => document.getElementById(id);
  const canvas = $("introCanvas");
  const x = canvas.getContext("2d");

  // ---------- settings (kept on this device) ----------
  let S = { title: "", season: "", fin: true, prog: {}, off: {}, cur: "", tm: { ...DEFAULT_TIMING } };
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || "{}");
    S = { ...S, ...saved, tm: { ...DEFAULT_TIMING, ...(saved.tm || {}) } };
  } catch {
    // Use defaults.
  }
  const save = () => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(S));
    } catch {
      // Settings just won't persist.
    }
  };

  // ---------- card images (kept on this device, in IndexedDB) ----------
  // Keys: "s:<seasonId>" for season blocks ("s:__next" for the placeholder), "r:<seasonId>:<raceId>" for races.
  const IMAGES = new Map();
  let dbPromise = null;
  const openDb = () => {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(IMAGE_DB, 1);
        req.onupgradeneeded = () => req.result.createObjectStore("images");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbPromise;
  };
  const dbRun = async (mode, fn) => {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("images", mode);
      const req = fn(tx.objectStore("images"));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
    });
  };
  async function rememberImage(key, blob) {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.src = url;
    await img.decode();
    if (IMAGES.has(key)) URL.revokeObjectURL(IMAGES.get(key).url);
    IMAGES.set(key, { url, img });
  }
  function forgetImage(key) {
    if (IMAGES.has(key)) URL.revokeObjectURL(IMAGES.get(key).url);
    IMAGES.delete(key);
  }
  async function loadImages() {
    try {
      const keys = await dbRun("readonly", (store) => store.getAllKeys());
      const blobs = await dbRun("readonly", (store) => store.getAll());
      await Promise.all(keys.map((key, i) => rememberImage(String(key), blobs[i]).catch(() => {})));
    } catch {
      // No stored images on this device.
    }
    if (active && !busy) renderControls();
  }
  // Shrink to fit IMAGE_MAX px so the stored copy stays small.
  async function shrink(file) {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, IMAGE_MAX / Math.max(bitmap.width, bitmap.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bitmap.width * scale);
    c.height = Math.round(bitmap.height * scale);
    c.getContext("2d").drawImage(bitmap, 0, 0, c.width, c.height);
    bitmap.close?.();
    return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error("could not read the image"))), "image/jpeg", 0.88));
  }
  async function setImage(key, file) {
    const blob = await shrink(file);
    await dbRun("readwrite", (store) => store.put(blob, key));
    await rememberImage(key, blob);
  }
  async function removeImage(key) {
    await dbRun("readwrite", (store) => store.delete(key));
    forgetImage(key);
  }
  const seasonImageKey = (item) => `s:${item.id}`;
  const raceImageKey = (race) => `r:${SEASON?.id}:${race.id}`;
  const imageFor = (key) => IMAGES.get(key)?.img || null;

  // ---------- default race art: the track outline on a dark, glowing backdrop ----------
  // Drawn with Path2D (not an SVG image) so the canvas stays exportable.
  const ART_W = 300;
  const ART_H = 660;
  const RACE_ART = new Map();
  function raceArt(race) {
    const track = race.round.track || "";
    const config = race.round.config || "";
    const key = `${track}|${config}`;
    if (RACE_ART.has(key)) return RACE_ART.get(key);
    const c = document.createElement("canvas");
    c.width = ART_W;
    c.height = ART_H;
    const g = c.getContext("2d");
    const bg = g.createLinearGradient(0, 0, 0, ART_H);
    bg.addColorStop(0, "#14306a");
    bg.addColorStop(0.5, "#0a1733");
    bg.addColorStop(1, "#04080f");
    g.fillStyle = bg;
    g.fillRect(0, 0, ART_W, ART_H);
    // The map sits in the lower part of the card, under the round number and date.
    const cy = ART_H * 0.64;
    const glow = g.createRadialGradient(ART_W / 2, cy, 10, ART_W / 2, cy, ART_W * 0.95);
    glow.addColorStop(0, "rgba(70,140,255,.55)");
    glow.addColorStop(1, "rgba(70,140,255,0)");
    g.fillStyle = glow;
    g.fillRect(0, 0, ART_W, ART_H);
    // Diagonal speed stripes.
    g.save();
    g.strokeStyle = "rgba(255,255,255,.045)";
    g.lineWidth = 9;
    for (let d = -ART_H; d < ART_W + ART_H; d += 26) {
      g.beginPath();
      g.moveTo(d, 0);
      g.lineTo(d - ART_H * 0.6, ART_H);
      g.stroke();
    }
    g.restore();
    // A faint chequered strip along the bottom.
    const sq = 15;
    g.fillStyle = "rgba(255,255,255,.14)";
    for (let row = 0; row < 2; row++) {
      for (let col = 0; col * sq < ART_W; col++) {
        if ((row + col) % 2 === 0) g.fillRect(col * sq, ART_H - (2 - row) * sq, sq, sq);
      }
    }
    const map = trackMapPath(track, config);
    if (map) {
      try {
        const path = new Path2D(map);
        const scale = (ART_W - 16) / 200;
        g.save();
        g.translate(8, cy - (125 * scale) / 2);
        g.scale(scale, scale);
        g.lineJoin = "round";
        g.lineCap = "round";
        g.shadowColor = "rgba(150,195,255,.9)";
        g.shadowBlur = 18;
        g.strokeStyle = "rgba(255,255,255,.95)";
        g.lineWidth = 7;
        g.stroke(path);
        g.shadowBlur = 0;
        g.strokeStyle = "#161d29";
        g.lineWidth = 2;
        g.stroke(path);
        g.restore();
      } catch {
        // Unreadable outline: keep the plain backdrop.
      }
    }
    const art = { img: c, url: c.toDataURL("image/jpeg", 0.85), hasMap: !!map };
    RACE_ART.set(key, art);
    return art;
  }

  // ---------- league data → video model ----------
  const shortDate = (race) => {
    const parsed = new Date(race.startAt || `${race.date}T12:00:00`);
    return Number.isNaN(parsed.getTime())
      ? ""
      : parsed.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  };


  function raceFacts(rows) {
    const leaders = api.getRaceLeaders;
    const highlights = [];
    const incidents = [];
    const push = (list, key, icon, label, found, detail) => {
      if (!found) return;
      // Ties: name the first driver and count the rest on the detail line.
      const tied = found.rows.length - 1;
      list.push({
        key,
        icon,
        label,
        name: found.rows[0]?.name || "",
        allNames: found.rows.map((row) => row.name).join(", "),
        detail: `${detail(found.score)}${tied ? ` · +${tied} tied` : ""}`
      });
    };
    push(highlights, "winner", "🏆", "Race winner", leaders(rows, (r) => r.position, "min"), () => "1st place");
    const gained = leaders(rows, (r) => r.positionsGained);
    if (gained?.score > 0) push(highlights, "gained", "🚀", "Most positions gained", gained, (s) => `+${s} places`);
    push(highlights, "fastest", "⏱️", "Fastest lap", leaders(rows, (r) => r.bestLapTime, "min"), api.formatLapTime);
    push(highlights, "clean", "😇", "Fewest incidents", leaders(rows, (r) => r.incidents, "min"), (s) => `${s} incidents`);
    const most = leaders(rows, (r) => r.incidents);
    if (most?.score > 0) push(incidents, "most", "💥", "Most incidents", most, (s) => `${s} incidents`);
    const lost = leaders(rows, (r) => r.positionsGained, "min");
    if (lost?.score < 0) push(incidents, "lost", "📉", "Most positions lost", lost, (s) => `${Math.abs(s)} places`);
    return { highlights, incidents };
  }

  // ITEMS: the big blocks, one per season (oldest first) plus a "next season" placeholder.
  // RACES: the chosen season's scheduled races, shown in order between its block and the next.
  let ITEMS = [];
  let RACES = [];
  let SEASON = null;
  let SEASON_INDEX = -1;

  const hasResults = (season) => Object.values(season.results || {}).some((rows) => rows?.length);
  const sortedRounds = (season) => (season?.schedule || []).slice().sort((a, b) => Number(a.round) - Number(b.round));
  const roundRows = (season, round) => (season?.results?.[round.id] || []).slice().sort((a, b) => a.position - b.position);

  // The chosen season, else the active one, else the newest season with results.
  function pickSeason() {
    const seasons = api.getSeasons();
    return seasons.find((season) => season.id === S.season)
      || seasons.find((season) => season.isActive)
      || seasons.find(hasResults)
      || seasons[0]
      || null;
  }

  function buildModel() {
    SEASON = pickSeason();
    const seasons = api.getSeasons().slice().reverse();
    ITEMS = seasons.map((season, i) => {
      const rounds = sortedRounds(season);
      const raced = rounds.filter((round) => roundRows(season, round).length).length;
      const complete = rounds.length > 0 && raced === rounds.length;
      const leader = raced ? api.computeStandings(season)[0] : null;
      return {
        id: season.id,
        big: `S${i + 1}`,
        name: season.label || `Season ${i + 1}`,
        lines: [
          `${rounds.length} race${rounds.length === 1 ? "" : "s"}`,
          leader ? `${complete ? "Champion" : "Leader"}: ${leader.name}` : "",
          raced && !complete ? `${raced} of ${rounds.length} raced` : ""
        ].filter(Boolean),
        done: complete,
        leader
      };
    });
    ITEMS.push({
      id: "__next",
      placeholder: true,
      big: `S${ITEMS.length + 1}`,
      name: "Next season",
      lines: ["Coming soon"],
      done: false
    });
    SEASON_INDEX = ITEMS.findIndex((item) => item.id === SEASON?.id);
    RACES = sortedRounds(SEASON).map((round) => {
      const rows = roundRows(SEASON, round);
      return {
        id: round.id,
        round,
        rows,
        winner: rows.find((row) => row.position === 1)?.name || "",
        done: rows.length > 0,
        facts: rows.length ? raceFacts(rows) : { highlights: [], incidents: [] }
      };
    });
  }

  const racedIndexes = () => RACES.map((race, i) => (race.done ? i : -1)).filter((i) => i >= 0);
  // The race the video features: the chosen one, else the latest with results (-1 before any race).
  const featuredIndex = () => {
    const chosen = RACES.findIndex((race) => race.id === S.cur && race.done);
    return chosen >= 0 ? chosen : racedIndexes().pop() ?? -1;
  };
  const progressKey = (r) => `${SEASON?.id}:${RACES[r]?.id || "none"}`;
  // By default the bar stops on the featured race, or reaches the next season once the last race is done.
  const autoProgress = (r) => {
    if (r < 0) return 0;
    if (r === RACES.length - 1) return 100;
    return snapPoints()[r] ?? 0;
  };
  const progressFor = (r) => S.prog[progressKey(r)] ?? autoProgress(r);
  const enabledFacts = (r) => {
    const race = RACES[r];
    if (!race) return { highlights: [], incidents: [] };
    const off = S.off[race.id] || {};
    return {
      highlights: race.facts.highlights.filter((f) => !off[`h:${f.key}`]),
      incidents: race.facts.incidents.filter((f) => !off[`i:${f.key}`])
    };
  };

  // ---------- animation state ----------
  let EXP = 0;
  let VT = null;
  let VT0 = 0;
  let CE = 0;
  let busy = false;
  let active = false;
  let rafId = 0;
  let seq = 0;
  const now = () => (VT === null ? performance.now() : VT);
  const FZ = { t0: 0 };
  const IN = { t0: 0 };
  const ease = (k) => (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);
  const val = (w) => {
    const k = Math.min(1, (now() - w.t0) / w.d);
    return w.f + (w.t - w.f) * ease(k);
  };
  const go = (w, v, d) => {
    w.f = val(w);
    w.t = v;
    w.t0 = now();
    w.d = d;
  };
  const V = { on: {}, pop: {}, m: {}, vc: 0, race: -1, tw: { f: 100, t: 100, t0: 0, d: 1 }, dk: { f: 1, t: 1, t0: 0, d: 1 } };
  const setOn = (key, on) => {
    V.on[key] = on;
    if (on) V.pop[key] = now();
  };
  const allOn = (c) => {
    const facts = enabledFacts(c);
    const on = {};
    facts.highlights.forEach((f) => { on[`h:${f.key}`] = true; });
    facts.incidents.forEach((f) => { on[`i:${f.key}`] = true; });
    return on;
  };

  // ---------- drawing ----------
  const logoImg = new Image();
  let logo = null;
  logoImg.onload = () => {
    logo = document.createElement("canvas");
    logo.width = 512;
    logo.height = 512;
    const c = logo.getContext("2d");
    c.beginPath();
    c.roundRect(0, 0, 512, 512, 90);
    c.clip();
    c.drawImage(logoImg, 0, 0, 512, 512);
  };
  logoImg.src = "./icon-512.png";

  const particles = [...Array(70)].map(() => ({
    x: Math.random() * W,
    y: Math.random() * H,
    l: 60 + Math.random() * 240,
    s: 0.5 + Math.random(),
    a: 0.05 + Math.random() * 0.15
  }));

  function wrap(text, maxWidth, font) {
    x.font = font;
    const words = String(text || "").split(" ");
    const lines = [];
    let line = "";
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (x.measureText(next).width > maxWidth && line) {
        lines.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    lines.push(line);
    return lines;
  }

  // Overview layout: every season block in one row.
  function overviewRect(i) {
    const n = Math.max(1, ITEMS.length);
    const gap = n <= 6 ? 38 : n <= 10 ? 24 : 14;
    const w = Math.min(330, (1810 - (n - 1) * gap) / n);
    const h = Math.min(600, w * 1.82);
    const total = n * w + (n - 1) * gap;
    return [960 - total / 2 + i * (w + gap), 520 - h / 2, w, h, gap];
  }

  function geo() {
    const n = RACES.length;
    const W0 = Math.min(110, (1840 - (n + 1) * 24) / (n + 2.6));
    const H0 = W0 * 2.2;
    const WE = W0 * 1.3;
    return { n, W0, H0, WE, HE: H0, Y0: 254 - H0 / 2, YE: 254 - H0 / 2, gap: (1840 - 2 * WE - n * W0) / (n + 1) };
  }

  function zoomRect(i, c) {
    const gm = geo();
    if (i === c) return [40, gm.YE, gm.WE, gm.HE];
    if (i === c + 1) return [1880 - gm.WE, gm.YE, gm.WE, gm.HE];
    return i < c ? [0, 180, 8, 100] : [1912, 180, 8, 100];
  }

  // Draw an image to cover the rect (cropping the overflow); the caller clips.
  function drawCover(img, X, Y, w, h) {
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    const s = Math.max(w / iw, h / ih);
    const dw = iw * s;
    const dh = ih * s;
    x.drawImage(img, X + (w - dw) / 2, Y + (h - dh) / 2, dw, dh);
  }

  function roundCard(item, i, rect, alpha) {
    const [X, Y, w, h] = rect;
    if (w < 14) return;
    const col = item.placeholder ? PLACEHOLDER_COLOR : ROUND_COLORS[i % ROUND_COLORS.length];
    x.save();
    x.globalAlpha = alpha;
    x.shadowColor = col;
    x.shadowBlur = 26;
    x.fillStyle = `rgba(11,22,48,${1 - 0.6 * CE})`;
    x.strokeStyle = col;
    x.lineWidth = 5;
    x.beginPath();
    x.roundRect(X, Y, w, h, 24);
    x.fill();
    x.shadowBlur = 0;
    if (item.placeholder) x.setLineDash([18, 12]);
    x.stroke();
    x.setLineDash([]);
    x.clip();
    const img = imageFor(seasonImageKey(item));
    if (img) {
      drawCover(img, X, Y, w, h);
      x.fillStyle = "rgba(3,8,18,.35)";
      x.fillRect(X, Y, w, h);
    }
    x.fillStyle = `${col}${img ? "1a" : "33"}`;
    x.fillRect(X, Y, w, h);
    x.textAlign = "center";
    x.textBaseline = "middle";
    x.fillStyle = col;
    x.font = DISPLAY(Math.min(w * 0.42, h * 0.28));
    if (img) {
      x.shadowColor = "rgba(0,0,0,.9)";
      x.shadowBlur = 18;
    }
    x.fillText(item.big, X + w / 2, Y + h * 0.3, w * 0.86);
    x.shadowBlur = 0;
    const ta = Math.max(0, Math.min(1, (h - 250) / 200));
    if (ta > 0) {
      x.globalAlpha = alpha * ta;
      const nameSize = Math.max(18, Math.min(44, w * 0.13));
      const lineSize = Math.max(13, Math.min(26, w * 0.075));
      const lines = item.lines.flatMap((line) => wrap(line, w - 30, F(lineSize))).slice(0, 6);
      const blockH = nameSize * 1.6 + lines.length * lineSize * 1.25 + 24;
      const gy = Y + h - blockH;
      const shade = x.createLinearGradient(0, gy - 30, 0, Y + h);
      shade.addColorStop(0, "rgba(3,8,18,0)");
      shade.addColorStop(0.35, "rgba(3,8,18,.85)");
      shade.addColorStop(1, "rgba(3,8,18,.92)");
      x.fillStyle = shade;
      x.fillRect(X, gy - 30, w, blockH + 30);
      x.fillStyle = col;
      x.font = F(nameSize);
      x.fillText(item.name.toUpperCase(), X + w / 2, gy + nameSize * 0.7, w - 20);
      x.fillStyle = "#cfe0ff";
      x.font = F(lineSize);
      lines.forEach((line, j) => x.fillText(line, X + w / 2, gy + nameSize * 1.6 + j * lineSize * 1.25 + lineSize / 2, w - 20));
      x.globalAlpha = alpha;
    }
    if (item.done) {
      const r = Math.max(12, Math.min(22, w * 0.08));
      x.fillStyle = col;
      x.beginPath();
      x.arc(X + w - r - 12, Y + r + 12, r, 0, 7);
      x.fill();
      x.fillStyle = "#10131f";
      x.font = F(r * 1.2);
      x.fillText("✓", X + w - r - 12, Y + r + 14);
    }
    x.restore();
  }

  function factCard(cx, cy, w, h, fact, key, col, sym) {
    const m = (V.m[key] = (V.m[key] || 0) + ((V.on[key] ? 1 : 0) - (V.m[key] || 0)) * 0.2);
    const age = V.pop[key] ? (now() - V.pop[key]) / 1000 : 9;
    const s = V.on[key] ? 1 + 0.17 * Math.exp(-age * 6) * Math.cos(age * 16) : 1;
    x.save();
    x.translate(cx + w / 2, cy + h / 2);
    x.scale(s, s);
    x.translate(-w / 2, -h / 2);
    x.globalAlpha = 0.55 + 0.45 * m;
    x.shadowColor = col;
    x.shadowBlur = 45 * m;
    x.fillStyle = m > 0.02 ? col + Math.round(40 * m + 12).toString(16).padStart(2, "0") : "rgba(255,255,255,.05)";
    x.strokeStyle = m > 0.02 ? col : "rgba(120,160,230,.35)";
    x.lineWidth = 3 + 3 * m;
    x.beginPath();
    x.roundRect(0, 0, w, h, 26);
    x.fill();
    x.shadowBlur = 0;
    x.stroke();
    x.textAlign = "center";
    x.textBaseline = "middle";
    x.filter = `grayscale(${1 - m})`;
    x.font = `${Math.min(96, h * 0.26)}px ${EMOJI_FONT}`;
    x.fillStyle = "#fff";
    x.fillText(fact.icon, w / 2, h * 0.2);
    x.filter = "none";
    x.font = F(24);
    x.fillStyle = m > 0.5 ? col : "#8fb4f0";
    x.fillText(fact.label.toUpperCase(), w / 2, h * 0.42, w - 24);
    const allLines = wrap(fact.name, w - 28, F(34));
    const nameLines = allLines.slice(0, 2);
    if (allLines.length > 2) nameLines[1] = `${nameLines[1].replace(/[,\s]+$/, "")}…`;
    x.font = F(34);
    x.fillStyle = m > 0.5 ? "#fff" : "#a9bddf";
    nameLines.forEach((line, i) => x.fillText(line, w / 2, h * 0.58 + i * 40, w - 24));
    x.font = F(26);
    x.fillStyle = "#cfe0ff";
    x.fillText(fact.detail, w / 2, h - 34, w - 24);
    if (m > 0.4) {
      x.globalAlpha = m;
      x.fillStyle = col;
      x.beginPath();
      x.arc(w - 36, 36, 24, 0, 7);
      x.fill();
      x.fillStyle = "#10131f";
      x.font = F(28);
      x.fillText(sym, w - 36, 38);
    }
    x.restore();
    if (age < 0.7) {
      x.save();
      x.globalAlpha = 1 - age / 0.7;
      x.strokeStyle = col;
      x.lineWidth = 7;
      x.beginPath();
      x.arc(cx + w / 2, cy + h / 2, Math.max(0, (age / 0.7) * w * 0.85), 0, 7);
      x.stroke();
      x.restore();
    }
  }

  function factGroup(list, prefix, left, right, col, sym, heading, emptyText) {
    x.textAlign = "left";
    x.textBaseline = "middle";
    x.font = F(44);
    x.fillStyle = col;
    x.fillText(heading, left, 488);
    if (!list.length) {
      x.font = F(28);
      x.fillStyle = "#8fb4f0";
      x.fillText(emptyText, left, 600);
      return;
    }
    const gap = 24;
    const w = Math.min(300, (right - left - (list.length - 1) * gap) / list.length);
    list.forEach((fact, i) => factCard(left + i * (w + gap), 518, w, 340, fact, `${prefix}:${fact.key}`, col, sym));
  }

  function draw() {
    const bg = x.createRadialGradient(960, 430, 50, 960, 540, 1200);
    bg.addColorStop(0, "#0c2350");
    bg.addColorStop(0.5, "#06122a");
    bg.addColorStop(1, "#030812");
    x.fillStyle = bg;
    x.fillRect(0, 0, W, H);
    for (const p of particles) {
      p.x -= p.s * 3 * (EXP ? 2 : 1);
      if (p.x + p.l < 0) {
        p.x = W + Math.random() * 200;
        p.y = Math.random() * H;
      }
      x.fillStyle = `rgba(110,180,255,${p.a})`;
      x.fillRect(p.x, p.y, p.l, 2);
    }
    if (logo && !FZ.t0 && !IN.t0) x.drawImage(logo, 20, 14, 112, 112);

    const title = (S.title || SEASON?.label || api.getData().leagueName || "").toUpperCase();
    x.textAlign = "center";
    x.textBaseline = "middle";
    x.shadowColor = "#2d8cff";
    x.shadowBlur = 30;
    x.fillStyle = "#fff";
    x.font = DISPLAY(56);
    x.fillText(title, 960, 70, 1560);
    x.shadowBlur = 0;

    if (V.vc < 0 || !RACES.length) {
      x.font = F(48);
      x.fillStyle = "#8fb4f0";
      x.fillText("Add races to the season schedule to build the video.", 960, 540, 1700);
      if (!EXP && active) rafId = requestAnimationFrame(draw);
      return;
    }

    const c = Math.min(V.vc, ITEMS.length - 2);
    const k = val(V.dk);
    const e = ease(k);
    CE = e;
    const gm = geo();
    const pp = val(V.tw);
    const hx = 40 + (1840 * pp) / 100;

    if (k > 0.02 && pp > 0.2) {
      x.save();
      x.globalAlpha = k;
      const bar = x.createLinearGradient(40, 0, hx, 0);
      bar.addColorStop(0, "rgba(45,140,255,.12)");
      bar.addColorStop(1, "rgba(76,210,255,.8)");
      x.fillStyle = bar;
      x.shadowColor = "#2d8cff";
      x.shadowBlur = 30;
      x.beginPath();
      x.roundRect(30, gm.Y0 - 14, Math.max(0, hx - 30), gm.H0 + 28, 26);
      x.fill();
      x.restore();
    }

    ITEMS.forEach((item, i) => {
      const o = overviewRect(i);
      const z = zoomRect(i, c);
      roundCard(item, i, [0, 1, 2, 3].map((j) => o[j] + (z[j] - o[j]) * e), i === c || i === c + 1 ? 1 : 1 - k);
    });

    if (k < 0.98) {
      x.save();
      x.globalAlpha = 1 - k;
      x.fillStyle = "#8fb4f0";
      x.textAlign = "center";
      x.textBaseline = "middle";
      for (let i = 0; i < ITEMS.length - 1; i++) {
        const [ox, oy, ow, oh, gap] = overviewRect(i);
        x.font = F(Math.max(18, Math.min(60, gap * 1.4)));
        x.fillText("▶", ox + ow + gap / 2, oy + oh / 2);
      }
      x.restore();
    }

    if (k > 0.02) {
      x.save();
      x.globalAlpha = k;
      RACES.forEach((race, i) => {
        const X = 40 + gm.WE + gm.gap + i * (gm.W0 + gm.gap);
        const hit = hx >= X + gm.W0 / 2;
        const col = hit ? "#ffcf3d" : "#2d6fd0";
        const textCol = hit ? "#ffcf3d" : "#cfe0ff";
        x.save();
        x.beginPath();
        x.roundRect(X, gm.Y0, gm.W0, gm.H0, 24);
        x.fillStyle = hit ? "rgba(255,207,61,.14)" : "rgba(11,22,48,.55)";
        x.fill();
        // An uploaded picture, else the track map.
        const uploaded = imageFor(raceImageKey(race));
        const img = uploaded || raceArt(race).img;
        if (img) {
          // The path survives save/restore, so the outline below still strokes this tile.
          x.save();
          x.clip();
          drawCover(img, X, gm.Y0, gm.W0, gm.H0);
          x.fillStyle = hit
            ? (uploaded ? "rgba(40,30,0,.35)" : "rgba(60,45,0,.25)")
            : (uploaded ? "rgba(3,8,18,.5)" : "rgba(3,8,18,.3)");
          x.fillRect(X, gm.Y0, gm.W0, gm.H0);
          x.restore();
        }
        x.strokeStyle = col;
        x.lineWidth = hit ? 7 : 5;
        x.shadowColor = col;
        x.shadowBlur = hit ? 26 : 0;
        x.stroke();
        x.shadowBlur = 0;
        x.textAlign = "center";
        x.textBaseline = "middle";
        if (img) {
          x.shadowColor = "rgba(0,0,0,.9)";
          x.shadowBlur = 10;
        }
        x.fillStyle = textCol;
        x.font = DISPLAY(gm.W0 * 0.36);
        x.fillText(`R${race.round.round}`, X + gm.W0 / 2, gm.Y0 + gm.H0 * 0.2, gm.W0 - 10);
        x.font = F(Math.min(20, gm.W0 * 0.2));
        x.fillStyle = hit ? "#fff" : "#8fb4f0";
        x.fillText(shortDate(race.round), X + gm.W0 / 2, gm.Y0 + gm.H0 * 0.37, gm.W0 - 10);
        if (race.done) x.fillText("✓", X + gm.W0 / 2, gm.Y0 + gm.H0 * 0.89);
        x.restore();
        x.save();
        x.textAlign = "center";
        x.textBaseline = "middle";
        const labelWidth = gm.W0 + gm.gap - 12;
        const lines = wrap(race.round.track || `Round ${race.round.round}`, labelWidth, F(22)).slice(0, 2);
        x.fillStyle = textCol;
        x.font = F(22);
        lines.forEach((line, j) => x.fillText(line, X + gm.W0 / 2, gm.Y0 + gm.H0 + 22 + j * 26, labelWidth));
        if (race.winner) {
          x.fillStyle = "#fff";
          x.font = F(19);
          x.fillText(`🏆 ${race.winner}`, X + gm.W0 / 2, gm.Y0 + gm.H0 + 22 + lines.length * 26, labelWidth);
        }
        x.restore();
      });
      const facts = enabledFacts(V.race);
      const anyRace = V.race >= 0;
      factGroup(facts.highlights, "h", 62, 1180, HIGHLIGHT_COLOR, "✓", "RACE HIGHLIGHTS",
        anyRace ? "No highlights selected" : "Season starts soon: no results yet");
      factGroup(facts.incidents, "i", 1264, 1858, INCIDENT_COLOR, "!", "INCIDENTS",
        anyRace ? "Clean race: no incident awards" : "");
      x.restore();
    }

    const featured = RACES[V.race];
    const next = RACES[V.race + 1];
    const champion = ITEMS[c]?.leader?.name;
    const footer = next
      ? `NEXT RACE · R${next.round.round} ${String(next.round.track || "").toUpperCase()} · ${api.formatRaceDateTime(next.round)}`
      : featured ? `SEASON COMPLETE${champion ? ` · CHAMPION ${champion.toUpperCase()}` : ""}` : "";
    if (footer) {
      x.save();
      x.textAlign = "center";
      x.textBaseline = "middle";
      x.shadowColor = "#2d8cff";
      x.shadowBlur = 14;
      x.fillStyle = "#fff";
      x.font = F(40);
      x.fillText(footer, 960, 1004, 1700);
      x.restore();
    }

    if (IN.t0) {
      const t = now() - IN.t0;
      const u = Math.min(1, Math.max(0, (t - 1200) / 1300));
      const ei = 1 - ease(u);
      x.fillStyle = `rgba(3,8,18,${0.97 * ei})`;
      x.fillRect(0, 0, W, H);
      if (logo) {
        const size = 112 + (680 - 112) * ei;
        x.drawImage(logo, 20 + (960 - 340 - 20) * ei, 14 + (200 - 14) * ei, size, size);
      }
    }

    if (FZ.t0) {
      const t = now() - FZ.t0;
      const kf = Math.min(1, t / 1300);
      const back = (q) => 1 + 2.70158 * Math.pow(q - 1, 3) + 1.70158 * Math.pow(q - 1, 2);
      const ef = back(kf);
      x.fillStyle = `rgba(3,8,18,${0.84 * kf})`;
      x.fillRect(0, 0, W, H);
      if (logo) {
        const size = 112 + (560 - 112) * ef;
        x.drawImage(logo, 20 + (960 - 280 - 20) * ef, 14 + (110 - 14) * ef, size, size);
      }
      const u = (t - 500) / 1000;
      if (u > 0) {
        const sc = back(Math.min(1, u / 0.6));
        x.save();
        x.translate(960, 850);
        x.scale(sc, sc);
        x.font = F(170);
        x.textAlign = "center";
        x.textBaseline = "middle";
        x.shadowColor = "#2d8cff";
        x.shadowBlur = 60;
        const text = x.createLinearGradient(0, -80, 0, 80);
        text.addColorStop(0, "#fff");
        text.addColorStop(1, "#8fcbff");
        x.fillStyle = text;
        x.fillText("LET'S RACE!!", 0, 0);
        x.restore();
      }
      if (t < 450) {
        x.fillStyle = `rgba(255,255,255,${0.55 * (1 - t / 450)})`;
        x.fillRect(0, 0, W, H);
      }
    }
    if (!EXP && active) rafId = requestAnimationFrame(draw);
  }

  // ---------- controls ----------
  const msg = (text) => {
    $("introMsg").textContent = text || "";
  };

  // Progress-bar percentages at the centre of each race tile, in race order.
  function snapPoints() {
    const gm = geo();
    const points = [];
    for (let i = 0; i < gm.n; i++) {
      const X = 40 + gm.WE + gm.gap + i * (gm.W0 + gm.gap);
      points.push(((X + gm.W0 / 2 - 40) * 100) / 1840);
    }
    return points;
  }

  function renderControls() {
    buildModel();
    const select = $("introRace");
    const r = featuredIndex();
    const ready = SEASON_INDEX >= 0 && RACES.length > 0;
    $("introNoData").classList.toggle("hidden", ready);
    ["introPreview", "introExportRace", "introExportAll"].forEach((id) => { $(id).disabled = !ready || recording; });
    const raced = racedIndexes();
    select.innerHTML = raced.length
      ? raced.map((i) => {
        const race = RACES[i];
        return `<option value="${api.escapeHtml(race.id)}">${api.escapeHtml(`R${race.round.round} · ${race.round.track || ""}`)}</option>`;
      }).join("")
      : '<option value="">No results yet: season preview</option>';
    select.disabled = !raced.length;
    if (r >= 0) select.value = RACES[r].id;
    const seasons = api.getSeasons();
    $("introSeason").innerHTML = seasons
      .map((season) => `<option value="${api.escapeHtml(season.id)}">${api.escapeHtml(season.label || "Season")}${season.isActive ? " (current)" : ""}</option>`)
      .join("");
    if (SEASON) $("introSeason").value = SEASON.id;
    $("introTitle").placeholder = SEASON?.label || api.getData().leagueName || "Video title";
    $("introTitle").value = S.title;
    $("introFinale").checked = S.fin;
    const progress = progressFor(r);
    $("introProgress").value = progress;
    $("introProgressValue").textContent = Math.round(progress);

    const chipList = (list, prefix, box, cls) => {
      const item = RACES[r];
      $(box).innerHTML = "";
      if (!item || !list.length) {
        $(box).innerHTML = `<span class="muted small">${prefix === "h" ? "No highlights in this race's results." : "No incidents to call out in this race."}</span>`;
        return;
      }
      list.forEach((fact) => {
        const key = `${prefix}:${fact.key}`;
        const button = document.createElement("button");
        button.type = "button";
        button.className = `intro-chip ${cls}`;
        const isOff = !!(S.off[item.id] || {})[key];
        button.classList.toggle("on", !isOff);
        button.textContent = `${fact.icon} ${fact.label}: ${fact.allNames}`;
        button.addEventListener("click", () => {
          const off = (S.off[item.id] = S.off[item.id] || {});
          off[key] = !off[key];
          button.classList.toggle("on", !off[key]);
          save();
          if (!busy) setOn(key, !off[key]);
        });
        $(box).append(button);
      });
    };
    renderImageRows();
    chipList(RACES[r]?.facts.highlights || [], "h", "introHighlights", "hi");
    chipList(RACES[r]?.facts.incidents || [], "i", "introIncidents", "inc");

    if (!busy) {
      V.vc = SEASON_INDEX;
      V.race = r;
      V.on = allOn(r);
      go(V.tw, progress, 500);
      go(V.dk, 1, 400);
    }
  }

  function renderImageRows() {
    // fallback: the default art shown until a picture is uploaded.
    const row = (key, label, fallback = "") => {
      const entry = IMAGES.get(key);
      const k = api.escapeHtml(key);
      const thumb = entry?.url || fallback;
      return `<div class="intro-image-row">
        <span class="intro-image-thumb">${thumb ? `<img src="${thumb}" alt="" />` : ""}</span>
        <span class="intro-image-label">${api.escapeHtml(label)}</span>
        <label class="btn small ghost">${entry ? "Replace" : "Upload"}<input type="file" accept="image/*" hidden data-image-key="${k}" /></label>
        ${entry ? `<button type="button" class="btn small ghost" data-image-remove="${k}">Remove</button>` : ""}
      </div>`;
    };
    $("introSeasonImages").innerHTML = ITEMS.map((item) => row(seasonImageKey(item), `${item.big} · ${item.name}`)).join("");
    $("introRaceImages").innerHTML = RACES.length
      ? RACES.map((race) => row(raceImageKey(race), `R${race.round.round} · ${race.round.track || ""}`, raceArt(race).url)).join("")
      : '<span class="muted small">No races in this season yet.</span>';
  }

  function initImageControls() {
    const box = $("introImages");
    box.addEventListener("change", async (event) => {
      const input = event.target.closest("input[data-image-key]");
      const file = input?.files?.[0];
      if (!file) return;
      if (!file.type.startsWith("image/")) {
        msg("That file isn't an image.");
        return;
      }
      msg("Adding image…");
      try {
        await setImage(input.dataset.imageKey, file);
        msg("");
      } catch (error) {
        msg(`Could not add the image: ${error.message || error}`);
      }
      if (!busy) renderControls();
    });
    box.addEventListener("click", async (event) => {
      const button = event.target.closest("[data-image-remove]");
      if (!button) return;
      try {
        await removeImage(button.dataset.imageRemove);
      } catch (error) {
        msg(`Could not remove the image: ${error.message || error}`);
      }
      if (!busy) renderControls();
    });
  }

  function initControls() {
    initImageControls();
    const timing = $("introTiming");
    TIMING_LABELS.forEach(([key, label]) => {
      const wrapEl = document.createElement("div");
      wrapEl.className = "form-row";
      const id = `introTm_${key}`;
      wrapEl.innerHTML = `<label for="${id}">${api.escapeHtml(label)}</label><input type="number" id="${id}" min="0" max="60" step="0.1" inputmode="decimal" />`;
      timing.append(wrapEl);
      const input = wrapEl.querySelector("input");
      input.value = S.tm[key];
      input.addEventListener("change", () => {
        const v = parseFloat(input.value);
        if (v >= 0 && v <= 60) S.tm[key] = v;
        input.value = S.tm[key];
        save();
      });
    });
    $("introSeason").addEventListener("change", (event) => {
      S.season = event.target.value;
      S.cur = "";
      save();
      renderControls();
    });
    $("introRace").addEventListener("change", (event) => {
      S.cur = event.target.value;
      save();
      renderControls();
    });
    $("introTitle").addEventListener("input", (event) => {
      S.title = event.target.value;
      save();
    });
    $("introFinale").addEventListener("change", (event) => {
      S.fin = event.target.checked;
      save();
    });
    let before = 100;
    $("introProgress").addEventListener("pointerdown", () => { before = Number($("introProgress").value); });
    $("introProgress").addEventListener("input", (event) => {
      const v = Number(event.target.value);
      S.prog[progressKey(featuredIndex())] = v;
      $("introProgressValue").textContent = Math.round(v);
      if (!busy) go(V.tw, v, 200);
      save();
    });
    $("introProgress").addEventListener("change", (event) => {
      let v = Number(event.target.value);
      if (Math.abs(v - before) > 1.5) {
        const nearest = [0, 100, ...snapPoints()].reduce((best, p) => (Math.abs(p - v) < Math.abs(best - v) ? p : best), 0);
        if (Math.abs(nearest - v) <= 4) {
          v = nearest;
          event.target.value = v;
          S.prog[progressKey(featuredIndex())] = v;
          $("introProgressValue").textContent = Math.round(v);
          if (!busy) go(V.tw, v, 300);
          save();
        }
      }
      before = v;
    });
    $("introProgressAuto").addEventListener("click", () => {
      delete S.prog[progressKey(featuredIndex())];
      save();
      renderControls();
    });
    $("introPreview").addEventListener("click", () => runSequence(false, false));
    $("introExportRace").addEventListener("click", () => runSequence(true, false));
    $("introExportAll").addEventListener("click", () => runSequence(true, true));
    $("introOut").addEventListener("error", () => msg("This device can't preview the video. Use Download anyway."));
  }

  // ---------- recording ----------
  let encoder = null;
  let recording = false;
  let frameIndex = 0;
  let resultUrl = "";

  async function loadMuxer() {
    if (window.Mp4Muxer) return true;
    try {
      window.Mp4Muxer = await import("https://cdn.jsdelivr.net/npm/mp4-muxer@5/+esm");
      return true;
    } catch {
      return false;
    }
  }

  async function initEncoder() {
    if (!window.VideoEncoder || !window.VideoFrame) return null;
    if (!(await loadMuxer())) return null;
    const config = { codec: "avc1.640028", width: W, height: H, bitrate: 12e6, framerate: FPS, avc: { format: "avc" } };
    try {
      if (!(await VideoEncoder.isConfigSupported(config)).supported) return null;
    } catch {
      return null;
    }
    const mux = new window.Mp4Muxer.Muxer({
      target: new window.Mp4Muxer.ArrayBufferTarget(),
      video: { codec: "avc", width: W, height: H },
      fastStart: "in-memory",
      firstTimestampBehavior: "offset"
    });
    const enc = new VideoEncoder({
      output: (chunk, meta) => mux.addVideoChunk(chunk, meta),
      error: (error) => msg(`Encoder error: ${error.message}`)
    });
    enc.configure(config);
    frameIndex = 0;
    return { enc, mux };
  }

  async function encodeFrame() {
    draw();
    const frame = new VideoFrame(canvas, { timestamp: Math.round((VT - VT0) * 1000), duration: 1e6 / FPS });
    encoder.enc.encode(frame, { keyFrame: frameIndex % 90 === 0 });
    frame.close();
    frameIndex++;
    VT += 1000 / FPS;
    while (encoder.enc.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 4));
    if (frameIndex % 10 === 0) {
      msg(`Rendering video… ${Math.round(frameIndex / FPS)}s`);
      await new Promise((r) => setTimeout(r));
    }
  }

  async function virtualWait(ms) {
    const end = VT + ms;
    while (VT < end - 0.01) await encodeFrame();
  }

  // Fallback for browsers without WebCodecs: record the live canvas in real time.
  function startRealtimeRecorder() {
    if (!canvas.captureStream || !window.MediaRecorder) return null;
    const type = ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm"]
      .find((t) => MediaRecorder.isTypeSupported?.(t));
    const chunks = [];
    const recorder = new MediaRecorder(canvas.captureStream(FPS), type ? { mimeType: type, videoBitsPerSecond: 12e6 } : undefined);
    recorder.ondataavailable = (event) => event.data.size && chunks.push(event.data);
    const done = new Promise((resolve) => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: recorder.mimeType || type || "video/webm" }));
    });
    recorder.start(500);
    return { stop: () => { recorder.stop(); return done; } };
  }

  function showResult(blob) {
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    resultUrl = URL.createObjectURL(blob);
    const ext = blob.type.includes("mp4") ? "mp4" : "webm";
    $("introOut").src = resultUrl;
    const link = $("introDownload");
    link.href = resultUrl;
    const race = RACES[featuredIndex()];
    link.download = `broski-intro-${(ITEMS[SEASON_INDEX]?.big || "season").toLowerCase()}${race ? `-r${race.round.round}` : ""}.${ext}`;
    $("introResult").classList.remove("hidden");
    return ext;
  }

  async function runSequence(record, all) {
    if (busy && (EXP || recording)) return;
    // Starting anything else replaces a preview that's still playing.
    if (busy) {
      seq++;
      FZ.t0 = 0;
      IN.t0 = 0;
    }
    buildModel();
    if (SEASON_INDEX < 0 || !RACES.length) return;
    const start = featuredIndex();
    const id = ++seq;
    busy = true;
    if (record) ["introPreview", "introExportRace", "introExportAll"].forEach((b) => { $(b).disabled = true; });
    $("introResult").classList.add("hidden");
    // "Whole season" features each raced round in turn; before any results it's a single preview.
    const raced = racedIndexes();
    const list = all && raced.length ? raced : [start];
    let realtime = null;
    recording = record;
    if (record) {
      msg("Preparing video…");
      encoder = await initEncoder();
      if (encoder) {
        EXP = 1;
        VT = 1e6;
        VT0 = VT;
        V.tw = { f: 0, t: 0, t0: 0, d: 1 };
        V.dk = { f: 1, t: 1, t0: 0, d: 1 };
        V.pop = {};
        V.m = {};
      } else {
        realtime = startRealtimeRecorder();
        if (!realtime) {
          msg("This browser can't record video. Try Chrome or Edge on a computer.");
          busy = false;
          recording = false;
          renderControls();
          return;
        }
        msg("Recording in real time… keep this tab open.");
      }
    } else {
      msg("Previewing…");
    }
    const wait = (ms) => (EXP
      ? virtualWait(ms)
      : new Promise((resolve, reject) => setTimeout(() => (id === seq ? resolve() : reject()), ms)));
    const T = S.tm;
    const sec = (s) => s * 1000;
    try {
      for (const r of list) {
        const facts = enabledFacts(r);
        V.vc = SEASON_INDEX;
        V.race = r;
        V.on = {};
        FZ.t0 = 0;
        go(V.tw, 0, 1);
        go(V.dk, 0, 1);
        if (EXP) VT += 2;
        if (r === list[0]) {
          IN.t0 = now();
          await wait(2600);
          IN.t0 = 0;
        }
        await wait(sec(T.ov));
        go(V.dk, 1, sec(T.dr));
        await wait(sec(T.dr) + 300);
        go(V.tw, progressFor(r), sec(T.pb));
        await wait(sec(T.pb) + 200);
        for (const [prefix, group] of [["h", facts.highlights], ["i", facts.incidents]]) {
          for (const fact of group) {
            setOn(`${prefix}:${fact.key}`, true);
            await wait(sec(T.it));
          }
          await wait(sec(T.gp));
        }
        await wait(sec(T.pf));
        if (S.fin) {
          FZ.t0 = now();
          await wait(sec(T.fh));
        }
      }
      await wait(300);
    } catch {
      // A newer preview or export replaced this one.
    }
    // A replaced preview must not touch the export that replaced it.
    if (!record && id !== seq) return;

    if (EXP) {
      try {
        const seconds = (VT - VT0) / 1000;
        msg("Finishing video…");
        await encoder.enc.flush();
        encoder.enc.close();
        encoder.mux.finalize();
        const blob = new Blob([encoder.mux.target.buffer], { type: "video/mp4" });
        if (blob.size < 20000) throw new Error("the encoder produced no video data");
        showResult(blob);
        msg(`Video ready: MP4, ${(blob.size / 1048576).toFixed(1)} MB, ${Math.round(seconds)} s.`);
      } catch (error) {
        msg(`Export failed: ${error.message}`);
      }
      EXP = 0;
      VT = null;
      encoder = null;
    } else if (realtime) {
      const blob = await realtime.stop();
      const ext = showResult(blob);
      msg(`Video ready: ${ext.toUpperCase()}, ${(blob.size / 1048576).toFixed(1)} MB.`);
    }
    if (record) recording = false;
    if (id === seq) {
      busy = false;
      FZ.t0 = 0;
      IN.t0 = 0;
      if (!record) msg("");
      V.pop = {};
      renderControls();
      if (active) {
        cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(draw);
      }
    }
  }

  initControls();
  loadImages();

  return {
    // Called when the Admin "Intro video" tab is shown or hidden.
    setActive(on) {
      if (on === active) return;
      active = on;
      cancelAnimationFrame(rafId);
      if (on) {
        if (!busy) renderControls();
        document.fonts?.load(F(40)).catch(() => {});
        document.fonts?.load(DISPLAY(40)).catch(() => {});
        rafId = requestAnimationFrame(draw);
      } else if (!EXP) {
        seq++;
        if (busy) {
          busy = false;
          FZ.t0 = 0;
          IN.t0 = 0;
          msg("");
        }
      }
    },
    refresh() {
      if (active && !busy) renderControls();
    }
  };
}
