// Admin "Intro video": an animated season roadmap built from the league's schedule
// and uploaded race results, exportable as an MP4 (or WebM where MP4 isn't available).

const STORE_KEY = "broski_intro_video_v1";
const W = 1920;
const H = 1080;
const FPS = 30;
const HIGHLIGHT_COLOR = "#ffcf3d";
const INCIDENT_COLOR = "#ff4b4b";
const ROUND_COLORS = ["#5b8cff", "#4cd37a", "#ffcf3d", "#ff8a3d", "#ff4b4b", "#c77dff", "#3dd9d6"];
const CHAMP_COLOR = "#ffcf3d";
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
const MEDALS = ["🥇", "🥈", "🥉"];
const EMOJI_FONT = "'Apple Color Emoji','Segoe UI Emoji','Noto Color Emoji',sans-serif";
const F = (size) => `italic 800 ${size}px Inter, 'Arial Black', sans-serif`;
const DISPLAY = (size) => `700 ${size}px Orbitron, Inter, 'Arial Black', sans-serif`;

export function createIntroVideo(api) {
  const $ = (id) => document.getElementById(id);
  const canvas = $("introCanvas");
  const x = canvas.getContext("2d");

  // ---------- settings (kept on this device) ----------
  let S = { title: "", season: "", fin: true, podium: 3, prog: {}, off: {}, cur: "", tm: { ...DEFAULT_TIMING } };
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

  // ---------- league data → video model ----------
  const shortDate = (race) => {
    const parsed = new Date(race.startAt || `${race.date}T12:00:00`);
    return Number.isNaN(parsed.getTime())
      ? ""
      : parsed.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  };

  const joinNames = (rows) => {
    const names = rows.map((row) => row.name);
    return names.length > 3 ? `${names.slice(0, 2).join(", ")} +${names.length - 2} more` : names.join(", ");
  };

  function raceFacts(rows) {
    const leaders = api.getRaceLeaders;
    const highlights = [];
    const incidents = [];
    const push = (list, key, icon, label, found, detail) => {
      if (found) list.push({ key, icon, label, name: joinNames(found.rows), detail: detail(found.score) });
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

  let ITEMS = [];
  let SECTIONS = [];
  let SEASON = null;

  const hasResults = (season) => Object.values(season.results || {}).some((rows) => rows?.length);

  // The chosen season, else the active one if it has raced, else the newest season with results.
  function pickSeason() {
    const seasons = api.getSeasons();
    return seasons.find((season) => season.id === S.season)
      || seasons.find((season) => season.isActive && hasResults(season))
      || seasons.find(hasResults)
      || seasons.find((season) => season.isActive)
      || seasons[0]
      || null;
  }

  function buildModel() {
    SEASON = pickSeason();
    const data = SEASON || { schedule: [], results: {} };
    const rounds = (data.schedule || []).slice().sort((a, b) => Number(a.round) - Number(b.round));
    ITEMS = rounds.map((round) => {
      const rows = (data.results?.[round.id] || []).slice().sort((a, b) => a.position - b.position);
      const winner = rows.find((row) => row.position === 1);
      return {
        id: round.id,
        round,
        rows,
        big: `R${round.round}`,
        name: round.track || `Round ${round.round}`,
        lines: [round.config, shortDate(round), winner ? `Winner: ${winner.name}` : ""].filter(Boolean),
        done: rows.length > 0,
        facts: rows.length ? raceFacts(rows) : { highlights: [], incidents: [] }
      };
    });
    if (ITEMS.length) {
      const leader = api.computeStandings(SEASON)[0];
      ITEMS.push({
        id: "__champion",
        champ: true,
        big: "🏆",
        name: "Champion",
        lines: leader ? [leader.name, `${leader.points} pts`] : ["To be decided"],
        done: false,
        rows: [],
        facts: { highlights: [], incidents: [] }
      });
    }
    SECTIONS = ITEMS.map((item, index) => (item.done ? index : -1)).filter((index) => index >= 0);
  }

  const sectionIndex = () => {
    const found = ITEMS.findIndex((item) => item.id === S.cur && item.done);
    return found >= 0 ? found : SECTIONS[SECTIONS.length - 1] ?? -1;
  };
  const progressFor = (c) => (ITEMS[c] ? S.prog[ITEMS[c].id] ?? 100 : 0);
  const enabledFacts = (c) => {
    const item = ITEMS[c];
    if (!item) return { highlights: [], incidents: [] };
    const off = S.off[item.id] || {};
    return {
      highlights: item.facts.highlights.filter((f) => !off[`h:${f.key}`]),
      incidents: item.facts.incidents.filter((f) => !off[`i:${f.key}`])
    };
  };
  const podium = (c) => {
    const rows = ITEMS[c]?.rows || [];
    return rows.slice(0, Math.max(1, Math.min(5, Number(S.podium) || 3))).reverse();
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
  const V = { on: {}, pop: {}, m: {}, vc: 0, tw: { f: 100, t: 100, t0: 0, d: 1 }, dk: { f: 1, t: 1, t0: 0, d: 1 } };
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

  // Overview layout: every round (plus the champion card) in one row.
  function overviewRect(i) {
    const n = Math.max(1, ITEMS.length);
    const gap = n <= 6 ? 38 : n <= 10 ? 24 : 14;
    const w = Math.min(330, (1810 - (n - 1) * gap) / n);
    const h = Math.min(600, w * 1.82);
    const total = n * w + (n - 1) * gap;
    return [960 - total / 2 + i * (w + gap), 520 - h / 2, w, h, gap];
  }

  function geo(c) {
    const n = podium(c).length;
    const W0 = Math.min(100, (1840 - (n + 1) * 24) / (n + 2.6));
    const H0 = W0 * 2.73;
    const WE = W0 * 1.3;
    return { n, W0, H0, WE, HE: H0, Y0: 254 - H0 / 2, YE: 254 - H0 / 2, gap: (1840 - 2 * WE - n * W0) / (n + 1) };
  }

  function zoomRect(i, c) {
    const gm = geo(c);
    if (i === c) return [40, gm.YE, gm.WE, gm.HE];
    if (i === c + 1) return [1880 - gm.WE, gm.YE, gm.WE, gm.HE];
    return i < c ? [0, 180, 8, 100] : [1912, 180, 8, 100];
  }

  function roundCard(item, i, rect, alpha) {
    const [X, Y, w, h] = rect;
    if (w < 14) return;
    const col = item.champ ? CHAMP_COLOR : ROUND_COLORS[i % ROUND_COLORS.length];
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
    x.stroke();
    x.clip();
    x.fillStyle = `${col}33`;
    x.fillRect(X, Y, w, h);
    x.textAlign = "center";
    x.textBaseline = "middle";
    x.fillStyle = col;
    x.font = item.champ ? `${Math.min(w * 0.55, h * 0.3)}px ${EMOJI_FONT}` : DISPLAY(Math.min(w * 0.42, h * 0.28));
    x.fillText(item.big, X + w / 2, Y + h * 0.3, w * 0.86);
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
    const nameLines = wrap(fact.name, w - 28, F(34)).slice(0, 2);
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

    if (!ITEMS.length || V.vc < 0) {
      x.font = F(48);
      x.fillStyle = "#8fb4f0";
      x.fillText("Add the season schedule and upload race results to build the video.", 960, 540, 1700);
      if (!EXP && active) rafId = requestAnimationFrame(draw);
      return;
    }

    const c = Math.min(V.vc, ITEMS.length - 2);
    const k = val(V.dk);
    const e = ease(k);
    CE = e;
    const gm = geo(c);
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
      podium(c).forEach((row, i) => {
        const X = 40 + gm.WE + gm.gap + i * (gm.W0 + gm.gap);
        const hit = hx >= X + gm.W0 / 2;
        const col = hit ? "#ffcf3d" : "#2d6fd0";
        x.save();
        x.beginPath();
        x.roundRect(X, gm.Y0, gm.W0, gm.H0, 24);
        x.fillStyle = hit ? "rgba(255,207,61,.14)" : "rgba(11,22,48,.4)";
        x.fill();
        x.strokeStyle = col;
        x.lineWidth = hit ? 7 : 5;
        x.shadowColor = col;
        x.shadowBlur = hit ? 26 : 0;
        x.stroke();
        x.shadowBlur = 0;
        x.textAlign = "center";
        x.textBaseline = "middle";
        if (MEDALS[row.position - 1]) {
          x.font = `${gm.W0 * 0.6}px ${EMOJI_FONT}`;
          x.fillText(MEDALS[row.position - 1], X + gm.W0 / 2, gm.Y0 + gm.H0 * 0.3);
        }
        x.fillStyle = hit ? "#ffcf3d" : "#cfe0ff";
        x.font = F(gm.W0 * 0.42);
        x.fillText(`P${row.position}`, X + gm.W0 / 2, gm.Y0 + gm.H0 * 0.66, gm.W0 - 8);
        x.restore();
        x.save();
        x.fillStyle = hit ? "#ffcf3d" : "#cfe0ff";
        x.font = F(22);
        x.textAlign = "center";
        x.textBaseline = "middle";
        wrap(row.name, gm.W0 + gm.gap - 12, F(22))
          .slice(0, 2)
          .forEach((line, j) => x.fillText(line, X + gm.W0 / 2, gm.Y0 + gm.H0 + 22 + j * 26));
        x.restore();
      });
      const item = ITEMS[c];
      factGroup(item.facts.highlights.filter((f) => !(S.off[item.id] || {})[`h:${f.key}`]),
        "h", 62, 1180, HIGHLIGHT_COLOR, "✓", "RACE HIGHLIGHTS", "No highlights selected");
      factGroup(item.facts.incidents.filter((f) => !(S.off[item.id] || {})[`i:${f.key}`]),
        "i", 1264, 1858, INCIDENT_COLOR, "!", "INCIDENTS", "Clean race: no incident awards");
      x.restore();
    }

    const next = ITEMS[c + 1];
    const footer = next?.round
      ? `NEXT RACE · R${next.round.round} ${String(next.round.track || "").toUpperCase()} · ${api.formatRaceDateTime(next.round)}`
      : next?.champ ? "SEASON COMPLETE · CHAMPIONSHIP DECIDED" : "";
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

  function snapPoints(c) {
    const gm = geo(c);
    const points = [0, 100];
    for (let i = 0; i < gm.n; i++) {
      const X = 40 + gm.WE + gm.gap + i * (gm.W0 + gm.gap);
      const p = ((X + gm.W0 / 2 - 40) * 100) / 1840;
      if (p > 0 && p < 100) points.push(p);
    }
    return points;
  }

  function renderControls() {
    buildModel();
    const select = $("introRace");
    const c = sectionIndex();
    const hasRaces = c >= 0;
    $("introNoData").classList.toggle("hidden", hasRaces);
    ["introPreview", "introExportRace", "introExportAll"].forEach((id) => { $(id).disabled = !hasRaces || busy; });
    select.innerHTML = SECTIONS.map((i) => {
      const item = ITEMS[i];
      const next = ITEMS[i + 1];
      const label = `R${item.round.round} ${item.name} → ${next?.champ ? "Champion" : `R${next.round.round} ${next.name}`}`;
      return `<option value="${api.escapeHtml(item.id)}">${api.escapeHtml(label)}</option>`;
    }).join("");
    if (hasRaces) select.value = ITEMS[c].id;
    const seasons = api.getSeasons();
    $("introSeason").innerHTML = seasons
      .map((season) => `<option value="${api.escapeHtml(season.id)}">${api.escapeHtml(season.label || "Season")}${season.isActive ? " (current)" : ""}${hasResults(season) ? "" : " · no results yet"}</option>`)
      .join("");
    if (SEASON) $("introSeason").value = SEASON.id;
    $("introTitle").placeholder = SEASON?.label || api.getData().leagueName || "Video title";
    $("introTitle").value = S.title;
    $("introFinale").checked = S.fin;
    $("introPodium").value = String(S.podium);
    const progress = hasRaces ? progressFor(c) : 100;
    $("introProgress").value = progress;
    $("introProgressValue").textContent = Math.round(progress);

    const chipList = (list, prefix, box, cls) => {
      const item = ITEMS[c];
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
        button.textContent = `${fact.icon} ${fact.label}: ${fact.name}`;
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
    chipList(hasRaces ? ITEMS[c].facts.highlights : [], "h", "introHighlights", "hi");
    chipList(hasRaces ? ITEMS[c].facts.incidents : [], "i", "introIncidents", "inc");

    if (!busy) {
      V.vc = c;
      V.on = hasRaces ? allOn(c) : {};
      go(V.tw, progress, 500);
      go(V.dk, 1, 400);
    }
  }

  function initControls() {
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
    $("introPodium").addEventListener("change", (event) => {
      S.podium = Number(event.target.value) || 3;
      save();
      renderControls();
    });
    let before = 100;
    $("introProgress").addEventListener("pointerdown", () => { before = Number($("introProgress").value); });
    $("introProgress").addEventListener("input", (event) => {
      const c = sectionIndex();
      if (c < 0) return;
      const v = Number(event.target.value);
      S.prog[ITEMS[c].id] = v;
      $("introProgressValue").textContent = Math.round(v);
      if (!busy) go(V.tw, v, 200);
      save();
    });
    $("introProgress").addEventListener("change", (event) => {
      const c = sectionIndex();
      if (c < 0) return;
      let v = Number(event.target.value);
      if (Math.abs(v - before) > 1.5) {
        const nearest = snapPoints(c).reduce((best, p) => (Math.abs(p - v) < Math.abs(best - v) ? p : best), 0);
        if (Math.abs(nearest - v) <= 4) {
          v = nearest;
          event.target.value = v;
          S.prog[ITEMS[c].id] = v;
          $("introProgressValue").textContent = Math.round(v);
          if (!busy) go(V.tw, v, 300);
          save();
        }
      }
      before = v;
    });
    $("introPreview").addEventListener("click", () => runSequence(false, false));
    $("introExportRace").addEventListener("click", () => runSequence(true, false));
    $("introExportAll").addEventListener("click", () => runSequence(true, true));
    $("introOut").addEventListener("error", () => msg("This device can't preview the video. Use Download anyway."));
  }

  // ---------- recording ----------
  let encoder = null;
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
    link.download = `broski-intro-${(ITEMS[sectionIndex()]?.big || "season").toLowerCase()}.${ext}`;
    $("introResult").classList.remove("hidden");
    return ext;
  }

  async function runSequence(record, all) {
    if (busy && record) return;
    buildModel();
    const start = sectionIndex();
    if (start < 0) return;
    const id = ++seq;
    busy = true;
    ["introExportRace", "introExportAll"].forEach((b) => { $(b).disabled = true; });
    $("introResult").classList.add("hidden");
    const list = all ? SECTIONS.slice() : [start];
    let realtime = null;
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
      for (const c of list) {
        const facts = enabledFacts(c);
        V.vc = c;
        V.on = {};
        FZ.t0 = 0;
        go(V.tw, 0, 1);
        go(V.dk, 0, 1);
        if (EXP) VT += 2;
        if (c === list[0]) {
          IN.t0 = now();
          await wait(2600);
          IN.t0 = 0;
        }
        await wait(sec(T.ov));
        go(V.dk, 1, sec(T.dr));
        await wait(sec(T.dr) + 300);
        go(V.tw, progressFor(c), sec(T.pb));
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
      // A newer preview replaced this one.
    }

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
