// Results tab "Race replay": a top-down animation of a race drawn from its saved results.
// It isn't telemetry: each car moves from its grid slot to its finishing gap, retirements stop
// where the driver's laps ran out, and incidents flash at made-up (but repeatable) moments.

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
      waveAmp: 0.015 + noise(index * 17 + 1) * 0.03,
      waveFreq: 2 + Math.floor(noise(index * 23 + 2) * 4),
      wavePhase: noise(index * 11 + 5) * Math.PI * 2,
      lanePct: ((grid + 0.5) / Math.max(1, count)) * 100,
      livePos: grid + 1
    };
  });
}

function carProgress(car, t) {
  const localT = Math.min(1, t / car.stopT);
  const base = car.start + (car.end - car.start) * Math.pow(localT, 0.96);
  const wave = Math.sin(localT * Math.PI * car.waveFreq + car.wavePhase) * car.waveAmp * Math.sin(localT * Math.PI);
  return Math.min(1, base + wave);
}

// Mounts a replay into `root` and returns { destroy }. `rows` are saved result rows.
export function mountRaceVisualizer(root, rows, { totalLaps, isMine = () => false } = {}) {
  const laps = totalLaps || Math.max(1, ...rows.map((row) => row.lapsCompleted || 0));
  const cars = buildCars(rows, laps);
  const gridDepth = Math.max(0, cars.length - 1) * GRID_STEP;
  const state = { t: 0, playing: false, speed: 1, last: null, frame: 0, started: false };

  root.innerHTML = `
    <div class="rv-controls">
      <button type="button" class="btn small primary rv-play">Play</button>
      <button type="button" class="btn small ghost rv-reset">Reset</button>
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
      <span><i class="rv-swatch retired"></i>Out</span>
    </div>
    <div class="rv-track">
      <div class="rv-finish-label">FINISH</div>
      <div class="rv-finish"></div>
      <div class="rv-start"></div>
      <div class="rv-start-label">START</div>
    </div>
    <div class="rv-tooltip" hidden></div>`;

  const track = root.querySelector(".rv-track");
  const playBtn = root.querySelector(".rv-play");
  const scrubber = root.querySelector('input[type="range"]');
  const lapReadout = root.querySelector(".rv-lap");
  const tooltip = root.querySelector(".rv-tooltip");

  const toBottom = (p) => 6 + ((p + gridDepth) / (1 + gridDepth)) * 86;

  // Lap lines, thinned out so long races don't turn into a wall of labels.
  const every = Math.max(1, Math.ceil(laps / 10));
  for (let lap = every; lap < laps; lap += every) {
    const marker = document.createElement("div");
    marker.className = "rv-lap-marker";
    marker.style.bottom = `${toBottom(lap / laps)}%`;
    marker.innerHTML = `<span>LAP ${lap}</span>`;
    track.appendChild(marker);
  }
  cars.forEach((_, i) => {
    const lane = document.createElement("div");
    lane.className = "rv-lane";
    lane.style.left = `${(i / cars.length) * 100}%`;
    lane.style.width = `${100 / cars.length}%`;
    track.appendChild(lane);
  });

  cars.forEach((car) => {
    const el = document.createElement("button");
    el.type = "button";
    el.className = `rv-car${isMine(car.name) ? " mine" : ""}`;
    el.style.background = car.color;
    el.style.left = `${car.lanePct}%`;
    el.setAttribute("aria-label", car.name);
    el.innerHTML = `<span class="rv-pill">P${car.startPos}</span>
      ${car.badge ? `<span class="rv-badge" hidden>${car.badge}</span>` : ""}
      <span class="rv-tag">${escapeHtml(car.tag)}</span>`;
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
    track.appendChild(el);
  });

  // Narrow lanes (phones, big fields) get slimmer cars and drop the name tags.
  const sizeObserver = typeof ResizeObserver === "function"
    ? new ResizeObserver(() => {
      const lane = track.clientWidth / Math.max(1, cars.length);
      track.style.setProperty("--rv-car-w", `${Math.max(12, Math.min(24, lane - 4))}px`);
      track.classList.toggle("compact", lane < 38);
    })
    : null;
  sizeObserver?.observe(track);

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

  function render() {
    const t = state.t;
    const standings = cars.map((car) => ({ car, p: carProgress(car, t), out: car.retired && t >= car.stopT }));
    standings.sort((a, b) => b.p - a.p || (t < 0.5 ? a.car.grid - b.car.grid : a.car.finishPos - b.car.finishPos));
    standings.forEach(({ car, p, out }, rank) => {
      car.livePos = rank + 1;
      car.el.style.bottom = `${toBottom(p)}%`;
      car.pill.textContent = `P${car.livePos}`;
      car.el.classList.toggle("leader", car.livePos === 1 && !out);
      car.el.classList.toggle("retired", out);
      if (car.badgeEl) car.badgeEl.hidden = !out;
      car.el.classList.toggle("incident", !out && car.incidentTimes.some((it) => Math.abs(t - it) < 0.014));
    });
    scrubber.value = Math.round(t * 1000);
    lapReadout.textContent = `Lap ${(t * laps).toFixed(1)} / ${laps}`;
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
    render();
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
    }
  };
}
