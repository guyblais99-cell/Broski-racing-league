// Results tab "Race replay": a top-down animation of a race.
// With uploaded lap data (lap-data.js), each car crosses every lap line when it really did, so passes,
// gaps, pit stops and incidents happen on the lap they happened. Without it, the replay is drawn from
// the saved results only: each car moves steadily from its grid slot to its finishing gap,
// retirements stop where the driver's laps ran out, and incidents flash at made-up (but repeatable) moments.

import { findLapDriver } from "./lap-data.js";

const PALETTE = ["#ff3b3b", "#3b82f6", "#f5c542", "#2dd4a8", "#c77dff", "#ff8a3d", "#3dd9d6", "#e8eef7",
  "#ff5fa2", "#4cd37a", "#8fb4f0", "#b45309", "#a3e635", "#6366f1", "#f43f5e", "#14b8a6"];
const DURATION_SEC = 24;
const GRID_STEP = 0.0045;

function noise(seed) {
  const x = Math.sin(seed * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

// iRacing adds digits to repeated names ("Kevin Mitchell5"); the tag shows the plain last name.
function shortName(fullName) {
  const parts = String(fullName || "Driver").trim().replace(/([A-Za-z.'’)])\d+$/, "$1").split(/\s+/);
  const last = parts[parts.length - 1] || parts[0];
  return last.length > 9 ? last.slice(0, 8) + "…" : last;
}

function statusBadge(reason) {
  const r = String(reason || "").toLowerCase();
  if (!r || r === "running") return "";
  if (r.includes("disqual")) return "DQ";
  if (r.includes("disconnect")) return "DISC";
  return "DNF";
}

function carColor(row, index) {
  const hex = String(row.carColor || "").replace("#", "").trim();
  return /^[0-9a-f]{6}$/i.test(hex) ? `#${hex}` : PALETTE[index % PALETTE.length];
}

function buildCars(rows, totalLaps) {
  const byFinish = rows.slice().sort((a, b) => a.position - b.position);
  // Grid order: saved starting positions, with anyone missing one placed after the rest.
  const byStart = byFinish.slice().sort((a, b) =>
    (a.startingPosition ?? 999) - (b.startingPosition ?? 999) || a.position - b.position);
  const gridSlot = new Map(byStart.map((row, i) => [row, i]));
  const count = byFinish.length;

  let previousEnd = Infinity;
  return byFinish.map((row, index) => {
    const grid = gridSlot.get(row);
    const laps = Math.max(0, row.lapsCompleted ?? totalLaps);
    const lapRatio = totalLaps > 0 ? Math.min(1, laps / totalLaps) : 1;
    const badge = statusBadge(row.finishReason);
    const retired = !!badge && lapRatio < 1;
    const gap = row.gapToWinner > 0 ? Math.min(0.18, row.gapToWinner / 4500000) : 0;
    // Where the car sits when the flag falls (or when it retires). Kept in finishing order so
    // the last frame always matches the results table.
    let end = Math.max(0, lapRatio - (lapRatio >= 1 ? gap : 0.01));
    end = Math.min(end, previousEnd - 0.002);
    previousEnd = end;

    const stopT = retired ? Math.max(0.02, lapRatio) : 1;
    const incidentTimes = [];
    for (let i = 0; i < Math.min(row.incidents || 0, 12); i++) {
      incidentTimes.push(0.05 + noise(index * 31 + i * 7 + 3) * Math.max(0.08, stopT - 0.08));
    }
    return {
      progress: (t) => Math.min(1, -grid * GRID_STEP + (end + grid * GRID_STEP) * Math.min(1, t / stopT)),
      pitTimes: [],
      name: row.name,
      tag: shortName(row.name),
      carNumber: row.carNumber || "",
      color: carColor(row, index),
      startPos: row.startingPosition ?? grid + 1,
      finishPos: row.position,
      grid,
      laps,
      incidents: row.incidents ?? 0,
      reason: row.finishReason || "Running",
      badge,
      retired,
      stopT,
      start: -grid * GRID_STEP,
      end,
      incidentTimes,
      lanePct: ((grid + 0.5) / Math.max(1, count)) * 100,
      livePos: grid + 1
    };
  });
}

// Without lap data, cars take straight lines from grid slot to finishing gap: two cars swap places
// at most once, and only when the results say one finished ahead of a car that started ahead of it.
// No made-up passes.

// With lap data: the race clock runs from just before the green flag to the last car taking the flag,
// and each car's distance is interpolated between its real line crossings. Returns null when the lap
// data can't place every car, so the replay falls back to the results-only one.
function buildLapCars(rows, chart) {
  const cars = buildCars(rows, chart.laps);
  const totalLaps = Math.max(1, ...cars.map((car) => car.laps), chart.laps);
  const timelines = [];
  for (const car of cars) {
    const row = rows.find((r) => r.name === car.name);
    const driver = findLapDriver(chart, car.name);
    let points = driver ? driver.t.map((time, lap) => [lap, time]).filter(([, time]) => time != null) : [];
    // A driver missing from the lap data runs their average lap from the start.
    if (points.length < 2) {
      const avg = row?.averageLapTime > 0 ? row.averageLapTime / 10000 : null;
      if (!avg || !car.laps) return null;
      points = Array.from({ length: car.laps + 1 }, (_, lap) => [lap, lap * avg]);
    }
    timelines.push({ car, driver, points });
  }
  const firstCross = Math.min(...timelines.map(({ points }) => points[0][1]));
  const lastCross = Math.max(...timelines.map(({ points }) => points[points.length - 1][1]));
  const begin = firstCross - Math.max(2, (lastCross - firstCross) * 0.03);
  const span = Math.max(1, lastCross - begin);
  const toT = (time) => (time - begin) / span;

  timelines.forEach(({ car, driver, points }) => {
    const [firstLap, firstTime] = points[0];
    const [lastLap, lastTime] = points[points.length - 1];
    const avgLap = (lastTime - firstTime) / Math.max(1, lastLap - firstLap);
    // iRacing's lap 0 isn't a crossing: every car gets (nearly) the same time, the green flag. So at
    // lap 0 a car is still in its grid slot, and the whole field sets off together from there.
    const lapToP = (lap) => (lap === 0 ? car.start : lap / totalLaps);
    car.progress = (t) => {
      const time = begin + t * span;
      if (time <= firstTime) {
        if (firstLap === 0) return car.start;
        // No lap 0 in the data: roll from the grid slot to the first crossing.
        const share = Math.max(0, (time - begin) / Math.max(0.001, firstTime - begin));
        return car.start + (firstLap / totalLaps - car.start) * share;
      }
      if (time >= lastTime) return lapToP(lastLap);
      let i = 1;
      while (points[i][1] < time) i++;
      const [lapA, timeA] = points[i - 1];
      const [lapB, timeB] = points[i];
      const pA = lapToP(lapA);
      return pA + (lapToP(lapB) - pA) * ((time - timeA) / Math.max(0.001, timeB - timeA));
    };
    car.stopT = car.retired ? Math.min(1, toT(lastTime + avgLap * 1.2)) : 1;
    const lapMid = (lap) => {
      const a = points.find(([l]) => l === lap - 1)?.[1];
      const b = points.find(([l]) => l === lap)?.[1];
      return a != null && b != null ? toT((a + b) / 2) : null;
    };
    car.crossings = new Map(points);
    // The last lap line this car crossed by race time `time`.
    car.lastLapBy = (time) => {
      let lap = null;
      for (const [l, crossed] of points) if (crossed <= time) lap = l;
      return lap;
    };
    if (driver) {
      car.incidentTimes = driver.inc.map(lapMid).filter((v) => v != null);
      car.pitTimes = driver.pit.map((lap) => toT(points.find(([l]) => l === lap)?.[1] ?? NaN)).filter(Number.isFinite);
    }
  });
  return { cars, totalLaps, clock: (t) => begin + t * span };
}

// "+0.8s" to the car ahead, from when each crossed the last line this car crossed.
function intervalText(car, ahead, time) {
  const lap = car.lastLapBy?.(time);
  if (!lap || !ahead?.crossings) return { text: "", close: false };
  const mine = car.crossings.get(lap);
  const theirs = ahead.crossings.get(lap);
  if (mine == null || theirs == null) return { text: "", close: false };
  const gap = mine - theirs;
  const lapsDown = (ahead.lastLapBy(time) ?? lap) - lap;
  if (lapsDown >= 1 && gap > 0) {
    const lapTime = (mine - (car.crossings.get(lap - 1) ?? mine)) || 1;
    if (gap >= lapTime) return { text: `+${lapsDown}L`, close: false };
  }
  return { text: `+${gap.toFixed(1)}s`, close: gap < 1 };
}

// Mounts a replay into `root` and returns { destroy }. `rows` are saved result rows.
// `lapChart` is the round's uploaded lap data, if any.
export function mountRaceVisualizer(root, rows, { totalLaps, isMine = () => false, lapChart = null } = {}) {
  const fromLaps = lapChart?.drivers?.length ? buildLapCars(rows, lapChart) : null;
  const laps = fromLaps?.totalLaps || totalLaps || Math.max(1, ...rows.map((row) => row.lapsCompleted || 0));
  const cars = fromLaps?.cars || buildCars(rows, laps);
  const clock = fromLaps?.clock;
  const gridDepth = Math.max(0, cars.length - 1) * GRID_STEP;
  const state = { t: 0, playing: false, speed: 1, last: null, frame: 0, started: false };
  // The camera follows the pack (zoomed to the running cars) unless "Whole race" is picked.
  const view = { follow: true, lo: -gridDepth, hi: 1, dLo: 0, dHi: 0, tLo: null, tHi: null, running: 0 };
  // Wide screens get a left-to-right track; phones keep the tall one.
  const wideQuery = typeof window.matchMedia === "function" ? window.matchMedia("(min-width: 900px)") : null;
  let horizontal = !!wideQuery?.matches;

  root.innerHTML = `
    <div class="rv-controls">
      <button type="button" class="btn small primary rv-play">Play</button>
      <button type="button" class="btn small ghost rv-reset">Reset</button>
      <button type="button" class="btn small ghost rv-view" aria-pressed="false">Whole race</button>
      <div class="rv-scrub">
        <input type="range" min="0" max="1000" value="0" aria-label="Race progress" />
        <span class="rv-lap"></span>
      </div>
      <div class="rv-speeds" role="group" aria-label="Playback speed">
        ${[0.5, 1, 2, 4].map((s) => `<button type="button" data-speed="${s}" class="${s === 1 ? "active" : ""}">${s}x</button>`).join("")}
      </div>
    </div>
    <div class="rv-legend">
      <span><i class="rv-swatch leader"></i>Leader</span>
      <span><i class="rv-swatch incident"></i>Incident</span>
      ${fromLaps ? `<span><i class="rv-swatch pit"></i>Pit</span>` : ""}
      <span><i class="rv-swatch retired"></i>Out</span>
    </div>
    <div class="rv-track">
      <div class="rv-finish"><span class="rv-line-label">FINISH</span></div>
      <div class="rv-start"><span class="rv-line-label">START</span></div>
    </div>
    <div class="rv-tooltip" hidden></div>
    <p class="muted small rv-source">${fromLaps ? "From lap data: every car crosses each lap line when it really did." : "Drawn from the results only, so it shows where cars started and finished, not when passes happened."}</p>`;

  const track = root.querySelector(".rv-track");
  const playBtn = root.querySelector(".rv-play");
  const scrubber = root.querySelector('input[type="range"]');
  const lapReadout = root.querySelector(".rv-lap");
  const tooltip = root.querySelector(".rv-tooltip");

  const finishLine = track.querySelector(".rv-finish");
  const startLine = track.querySelector(".rv-start");

  // Where p (share of the race distance) sits along the track, in % from the start end.
  const along = (p) => {
    const lo = view.follow ? view.lo : -gridDepth;
    const hi = view.follow ? view.hi : 1;
    return 6 + ((p - lo) / Math.max(1e-6, hi - lo)) * 86;
  };
  const placeAlong = (el, pct) => {
    el.style[horizontal ? "left" : "bottom"] = `${pct}%`;
  };

  // A line for every lap; the whole-race view thins them so long races don't turn into a wall of labels.
  const every = Math.max(1, Math.ceil(laps / 10));
  const markers = [];
  for (let lap = 1; lap < laps && markers.length < 300; lap++) {
    const marker = document.createElement("div");
    marker.className = "rv-lap-marker";
    marker.innerHTML = `<span>LAP ${lap}</span>`;
    track.appendChild(marker);
    markers.push({ lap, el: marker });
  }
  const lanes = cars.map(() => {
    const lane = document.createElement("div");
    lane.className = "rv-lane";
    track.appendChild(lane);
    return lane;
  });

  function layout() {
    track.classList.toggle("horizontal", horizontal);
    track.style.height = horizontal ? `${Math.max(240, Math.min(560, cars.length * 40 + 70))}px` : "";
    lanes.forEach((lane, i) => {
      lane.style.left = horizontal ? "" : `${(i / cars.length) * 100}%`;
      lane.style.width = horizontal ? "" : `${100 / cars.length}%`;
      lane.style.top = horizontal ? `${(i / cars.length) * 100}%` : "";
      lane.style.height = horizontal ? `${100 / cars.length}%` : "";
    });
    // Clear the other layout's distance before render() places things again.
    [finishLine, startLine, ...markers.map((m) => m.el)].forEach((el) => {
      el.style.left = "";
      el.style.bottom = "";
    });
    cars.forEach((car) => {
      if (!car.el) return;
      car.el.style.bottom = "";
      car.el.style.left = horizontal ? "" : `${car.lanePct}%`;
      car.el.style.top = horizontal ? `${car.lanePct}%` : "";
    });
    resize();
  }

  cars.forEach((car) => {
    const el = document.createElement("button");
    el.type = "button";
    el.className = `rv-car${isMine(car.name) ? " mine" : ""}`;
    el.style.background = car.color;
    el.setAttribute("aria-label", car.name);
    el.innerHTML = `<span class="rv-pill">P${car.startPos}</span>
      ${car.badge ? `<span class="rv-badge" hidden>${car.badge}</span>` : ""}
      <span class="rv-tag">${escapeHtml(car.tag)}</span>
      <span class="rv-gap"></span>`;
    el.addEventListener("mouseenter", (e) => showTooltip(e, car));
    el.addEventListener("mousemove", moveTooltip);
    el.addEventListener("mouseleave", hideTooltip);
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      showTooltip(e, car);
    });
    car.el = el;
    car.pill = el.querySelector(".rv-pill");
    car.badgeEl = el.querySelector(".rv-badge");
    car.gapEl = el.querySelector(".rv-gap");
    track.appendChild(el);
  });

  // Narrow lanes (phones, big fields) get slimmer cars and drop the name tags.
  function resize() {
    const lane = (horizontal ? track.clientHeight : track.clientWidth) / Math.max(1, cars.length);
    track.style.setProperty("--rv-car-w", `${Math.max(12, Math.min(24, lane - (horizontal ? 10 : 4)))}px`);
    track.classList.toggle("compact", lane < (horizontal ? 26 : 38));
  }
  const sizeObserver = typeof ResizeObserver === "function" ? new ResizeObserver(resize) : null;
  sizeObserver?.observe(track);
  layout();
  const onWideChange = () => {
    horizontal = !!wideQuery?.matches;
    layout();
    render();
  };
  wideQuery?.addEventListener?.("change", onWideChange);

  // Zooms to the running cars with a little room around them, but never closer than a fifth of a lap.
  // When a car drops out (or comes back while scrubbing) the zoom eases over instead of jumping.
  function updateCamera(standings, dt) {
    const running = standings.filter((s) => !s.out).map((s) => s.p);
    const ps = running.length ? running : standings.map((s) => s.p);
    let lo = Math.min(...ps);
    let hi = Math.max(...ps);
    const pad = Math.max((hi - lo) * 0.12, 0.04 / laps);
    lo -= pad;
    hi += pad;
    const minSpan = 0.2 / laps;
    if (hi - lo < minSpan) {
      const mid = (lo + hi) / 2;
      lo = mid - minSpan / 2;
      hi = mid + minSpan / 2;
    }
    if (dt == null || view.tLo == null) {
      view.dLo = 0;
      view.dHi = 0;
    } else {
      if (running.length !== view.running) {
        view.dLo += view.tLo - lo;
        view.dHi += view.tHi - hi;
      }
      const decay = Math.exp(-dt * 3);
      view.dLo *= decay;
      view.dHi *= decay;
    }
    view.running = running.length;
    view.tLo = lo;
    view.tHi = hi;
    view.lo = lo + view.dLo;
    view.hi = hi + view.dHi;
  }

  function showTooltip(e, car) {
    const status = car.badge ? `${car.reason} (${car.badge})` : "Running";
    tooltip.innerHTML =
      `<div class="rv-tt-name">${escapeHtml(car.name)}${car.carNumber ? ` (#${escapeHtml(car.carNumber)})` : ""}</div>` +
      `<div>Live: <b>P${car.livePos}</b> · Start: P${car.startPos} · Finish: P${car.finishPos}</div>` +
      `<div>Laps: ${car.laps}/${laps} · Incidents: ${car.incidents}x</div>` +
      `<div>Status: ${escapeHtml(status)}</div>`;
    tooltip.hidden = false;
    moveTooltip(e);
  }
  function moveTooltip(e) {
    const x = Math.min(window.innerWidth - 230, e.clientX + 12);
    const y = Math.min(window.innerHeight - 100, e.clientY + 12);
    tooltip.style.left = `${Math.max(8, x)}px`;
    tooltip.style.top = `${Math.max(8, y)}px`;
  }
  function hideTooltip() {
    tooltip.hidden = true;
  }

  function render(dt) {
    const t = state.t;
    const standings = cars.map((car) => ({ car, p: car.progress(t), out: car.retired && t >= car.stopT }));
    standings.sort((a, b) => b.p - a.p || (t < 0.5 ? a.car.grid - b.car.grid : a.car.finishPos - b.car.finishPos));
    updateCamera(standings, dt);
    const inView = (pct) => pct >= 0 && pct <= 100;
    [[finishLine, 1], [startLine, 0]].forEach(([line, p]) => {
      const pct = along(p);
      line.hidden = !inView(pct);
      placeAlong(line, pct);
    });
    markers.forEach(({ lap, el }) => {
      const pct = along(lap / laps);
      el.hidden = !inView(pct) || (!view.follow && lap % every !== 0);
      placeAlong(el, pct);
    });
    const time = clock?.(t);
    standings.forEach(({ car, p, out }, rank) => {
      car.livePos = rank + 1;
      placeAlong(car.el, Math.max(1, Math.min(99, along(p))));
      const ahead = rank > 0 && !out ? standings[rank - 1] : null;
      const gap = ahead && !ahead.out && time != null ? intervalText(car, ahead.car, time) : { text: "", close: false };
      car.gapEl.textContent = gap.text;
      car.el.classList.toggle("battle", gap.close);
      car.pill.textContent = `P${car.livePos}`;
      car.el.classList.toggle("leader", car.livePos === 1 && !out);
      car.el.classList.toggle("retired", out);
      if (car.badgeEl) car.badgeEl.hidden = !out;
      car.el.classList.toggle("incident", !out && car.incidentTimes.some((it) => Math.abs(t - it) < 0.014));
      car.el.classList.toggle("pitting", !out && car.pitTimes.some((it) => Math.abs(t - it) < 0.014));
    });
    scrubber.value = Math.round(t * 1000);
    const leaderLap = fromLaps ? Math.max(0, standings[0].p * laps) : t * laps;
    lapReadout.textContent = `Lap ${Math.min(laps, leaderLap).toFixed(1)} / ${laps}`;
  }

  function setPlaying(playing) {
    state.playing = playing;
    state.started = true;
    playBtn.textContent = playing ? "Pause" : "Play";
    state.last = null;
    cancelAnimationFrame(state.frame);
    if (playing) state.frame = requestAnimationFrame(tick);
  }

  function tick(ts) {
    if (!state.playing) return;
    if (state.last == null) state.last = ts;
    // Cap the step so returning to a background tab doesn't jump to the finish.
    const dt = Math.min(0.1, (ts - state.last) / 1000);
    state.last = ts;
    state.t = Math.min(1, state.t + (dt / DURATION_SEC) * state.speed);
    render(dt);
    if (state.t >= 1) setPlaying(false);
    else state.frame = requestAnimationFrame(tick);
  }

  playBtn.addEventListener("click", () => {
    if (!state.playing && state.t >= 1) state.t = 0;
    setPlaying(!state.playing);
  });
  root.querySelector(".rv-reset").addEventListener("click", () => {
    state.t = 0;
    render();
    setPlaying(true);
  });
  scrubber.addEventListener("input", () => {
    state.t = Number(scrubber.value) / 1000;
    render();
  });
  root.querySelector(".rv-speeds").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-speed]");
    if (!btn) return;
    root.querySelectorAll(".rv-speeds button").forEach((b) => b.classList.toggle("active", b === btn));
    state.speed = Number(btn.dataset.speed) || 1;
  });
  const viewBtn = root.querySelector(".rv-view");
  viewBtn.addEventListener("click", () => {
    view.follow = !view.follow;
    viewBtn.textContent = view.follow ? "Whole race" : "Follow pack";
    viewBtn.setAttribute("aria-pressed", String(!view.follow));
    render();
  });
  document.addEventListener("click", hideTooltip);

  // Starts on its own the first time it scrolls into view, and pauses while off screen.
  let pausedOffscreen = false;
  const viewObserver = typeof IntersectionObserver === "function"
    ? new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        if (!state.started || pausedOffscreen) setPlaying(true);
        pausedOffscreen = false;
      } else if (state.playing) {
        pausedOffscreen = true;
        setPlaying(false);
      }
    }, { threshold: 0.35 })
    : null;
  viewObserver?.observe(track);

  render();

  return {
    destroy() {
      cancelAnimationFrame(state.frame);
      state.playing = false;
      sizeObserver?.disconnect();
      viewObserver?.disconnect();
      document.removeEventListener("click", hideTooltip);
      wideQuery?.removeEventListener?.("change", onWideChange);
    }
  };
}
