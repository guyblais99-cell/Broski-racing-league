// Season awards: works out who won them and draws the certificates.
// The certificate is drawn on a canvas so the one on screen and the saved picture are the same.

const FONTS_URL = "https://fonts.googleapis.com/css2?family=Cinzel:wght@700;800&family=Whisper&family=Mr+De+Haviland&display=swap";
const WIDTH = 816;
const HEIGHT = 1056;
const SCALE = 2;

const SANS = "Inter, system-ui, sans-serif";
const TITLE = "Cinzel, Georgia, serif";

export const AWARD_TYPES = {
  champion: { title: "Season Champion", short: "Champion", color: "#e3b94f", shade: "#a67c22" },
  charger: { title: "Hard Charger", short: "Hard Charger", color: "#ff8a3d", shade: "#b9531a" }
};

const SIGNATURES = [
  { name: "Guy Blais", font: "Whisper", size: 82, x: 190 },
  { name: "Real Blais", font: "Mr De Haviland", size: 74, x: 626 }
];

// Rounds that count, or null until every one of them has results.
export function finishedRounds(season) {
  const rounds = (season?.schedule || []).filter((round) => round.status !== "cancelled");
  if (!rounds.length) return null;
  return rounds.every((round) => Array.isArray(season.results?.[round.id]) && season.results[round.id].length)
    ? rounds
    : null;
}

// Most net positions gained over the season. A tie goes to the biggest gain in a single race;
// drivers still level share the award. Nobody wins it without a net gain.
export function hardChargers(season) {
  const totals = new Map();
  (finishedRounds(season) || []).forEach((round) => {
    season.results[round.id].forEach((row) => {
      if (!row.name || row.positionsGained == null) return;
      const gain = Number(row.positionsGained);
      if (!Number.isFinite(gain)) return;
      const driver = totals.get(row.name) || { name: row.name, gained: 0, best: -Infinity };
      driver.gained += gain;
      driver.best = Math.max(driver.best, gain);
      totals.set(row.name, driver);
    });
  });
  const ranked = [...totals.values()]
    .filter((driver) => driver.gained > 0)
    .sort((a, b) => b.gained - a.gained || b.best - a.best);
  return ranked.filter((driver) => driver.gained === ranked[0].gained && driver.best === ranked[0].best);
}

// Awards for one season; empty until it's finished, or when its awards are switched off.
export function seasonAwards(season, computeStandings) {
  const rounds = season?.awards === false ? null : finishedRounds(season);
  if (!rounds) return [];
  const base = {
    seasonId: season.id,
    seasonLabel: season.label || "Season",
    cars: season.cars || [],
    year: rounds.map((round) => String(round.date || "")).sort().at(-1).slice(0, 4)
  };
  const champion = computeStandings(season)[0];
  const awards = champion ? [{ ...base, type: "champion", name: champion.name }] : [];
  hardChargers(season).forEach((driver) => awards.push({ ...base, type: "charger", name: driver.name, gained: driver.gained }));
  return awards;
}

function awardText(award, leagueName) {
  if (award.type === "champion") {
    const cars = award.cars.length ? ` in the ${award.cars.join(" / ")}` : "";
    return {
      line: `1st place, ${award.seasonLabel}`,
      reason: `For winning the ${leagueName} championship${cars}${award.year ? `, ${award.year}` : ""}.`
    };
  }
  return {
    line: `Most positions gained, ${award.seasonLabel}`,
    reason: `For gaining ${award.gained} ${award.gained === 1 ? "position" : "positions"} from green flag to checkered flag across the season.`
  };
}

let fontsReady = null;
function loadFonts() {
  fontsReady ||= new Promise((resolve) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = FONTS_URL;
    link.onload = () => resolve(Promise.all([
      `800 64px Cinzel`, `700 58px Cinzel`, `400 82px Whisper`, `400 74px "Mr De Haviland"`,
      `400 18px Inter`, `600 22px Inter`
    ].map((font) => document.fonts.load(font))));
    link.onerror = () => {
      link.remove();
      fontsReady = null; // Offline: draw with fallback fonts now, try again next time.
      resolve();
    };
    document.head.append(link);
  }).catch((error) => console.error("Could not load the award fonts", error));
  // A slow connection shouldn't keep the certificate from opening.
  return Promise.race([fontsReady, new Promise((resolve) => setTimeout(resolve, 6000))]);
}

let logoReady = null;
function loadLogo() {
  logoReady ||= new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => {
      logoReady = null;
      resolve(null);
    };
    image.src = "./award-logo.png";
  });
  return logoReady;
}

// Largest size up to `size` at which the text fits the width.
function fitFont(ctx, text, weight, size, family, maxWidth) {
  ctx.font = `${weight} ${size}px ${family}`;
  const width = ctx.measureText(text).width;
  if (width > maxWidth) ctx.font = `${weight} ${Math.floor(size * maxWidth / width)}px ${family}`;
}

function wrapText(ctx, text, maxWidth) {
  const lines = [""];
  text.split(/\s+/).forEach((word) => {
    const next = lines.at(-1) ? `${lines.at(-1)} ${word}` : word;
    if (lines.at(-1) && ctx.measureText(next).width > maxWidth) lines.push(word);
    else lines[lines.length - 1] = next;
  });
  return lines;
}

function drawFrame(ctx, color) {
  ctx.fillStyle = "#131f2c";
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.strokeRect(21.5, 21.5, WIDTH - 43, HEIGHT - 43);
  ctx.lineWidth = 1;
  ctx.strokeRect(29.5, 29.5, WIDTH - 59, HEIGHT - 59);
  ctx.fillStyle = color;
  for (let x = 0; x < 6; x += 1) {
    for (let y = 0; x + y < 6; y += 1) {
      if ((x + y) % 2) continue;
      const left = 34 + x * 9;
      const top = 34 + y * 9;
      [left, WIDTH - left - 9].forEach((cx) => [top, HEIGHT - top - 9].forEach((cy) => ctx.fillRect(cx, cy, 9, 9)));
    }
  }
}

function drawSeal(ctx, type, { color, shade }) {
  ctx.save();
  ctx.translate(WIDTH / 2, 881);
  ctx.fillStyle = shade;
  [-1, 1].forEach((side) => {
    ctx.beginPath();
    [[27, 45], [41, 111], [19, 97], [5, 113], [-3, 51]].forEach(([x, y]) => ctx.lineTo(x * side, y));
    ctx.fill();
  });
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < 56; i += 1) {
    const radius = i % 2 ? 72 : 64;
    ctx.lineTo(radius * Math.cos(Math.PI * i / 28), radius * Math.sin(Math.PI * i / 28));
  }
  ctx.fill();
  ctx.fillStyle = "#0c1520";
  ctx.beginPath();
  ctx.arc(0, 0, 55, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(0, 0, 50, 0, Math.PI * 2);
  ctx.stroke();
  if (type === "champion") {
    ctx.fillStyle = color;
    ctx.font = `800 46px ${TITLE}`;
    ctx.fillText("1st", 0, 9);
    ctx.fillStyle = "#e8eef7";
    ctx.font = `700 14px ${SANS}`;
    ctx.fillText("Place", 0, 31);
  } else {
    ctx.lineWidth = 9;
    [-13, 5, 23].forEach((y) => {
      ctx.beginPath();
      ctx.moveTo(-25, y);
      ctx.lineTo(0, y - 20);
      ctx.lineTo(25, y);
      ctx.stroke();
    });
  }
  ctx.restore();
}

export async function drawAward(canvas, award, leagueName) {
  const [logo] = await Promise.all([loadLogo(), loadFonts()]);
  const type = AWARD_TYPES[award.type];
  const { line, reason } = awardText(award, leagueName);
  const middle = WIDTH / 2;
  canvas.width = WIDTH * SCALE;
  canvas.height = HEIGHT * SCALE;
  const ctx = canvas.getContext("2d");
  ctx.scale(SCALE, SCALE);
  ctx.textAlign = "center";
  drawFrame(ctx, type.color);
  if (logo) ctx.drawImage(logo, middle - 170, 44, 340, 340);

  ctx.fillStyle = type.color;
  fitFont(ctx, type.title, 800, 64, TITLE, 660);
  ctx.fillText(type.title, middle, 470);
  ctx.fillStyle = "#e8eef7";
  fitFont(ctx, line, 600, 22, SANS, 660);
  ctx.fillText(line, middle, 516);

  ctx.fillStyle = "#a9b8cc";
  ctx.font = `400 18px ${SANS}`;
  ctx.fillText("Proudly presented to", middle, 591);
  ctx.fillStyle = "#ffffff";
  fitFont(ctx, award.name, 700, 58, TITLE, 660);
  ctx.fillText(award.name, middle, 652);
  ctx.fillStyle = type.color;
  ctx.fillRect(middle - 210, 681, 420, 1.5);
  ctx.fillStyle = "#d3deeb";
  ctx.font = `400 18px ${SANS}`;
  let lines = wrapText(ctx, reason, 540);
  if (lines.length > 3) {
    // Seasons with a long list of cars.
    ctx.font = `400 14px ${SANS}`;
    lines = wrapText(ctx, reason, 640).slice(0, 4);
  }
  const lineHeight = lines.length > 3 ? 21 : 27;
  lines.forEach((text, i) => ctx.fillText(text, middle, 719 + i * lineHeight));

  SIGNATURES.forEach(({ name, font, size, x }) => {
    ctx.fillStyle = "#f3f7fc";
    fitFont(ctx, name, 400, size, `"${font}", cursive`, 240);
    ctx.fillText(name, x, 921);
    ctx.fillStyle = type.color;
    ctx.fillRect(x - 118, 945, 236, 1.5);
    ctx.fillStyle = "#e8eef7";
    ctx.font = `600 16px ${SANS}`;
    ctx.fillText(name, x, 973);
    ctx.fillStyle = "#a9b8cc";
    ctx.font = `400 14px ${SANS}`;
    ctx.fillText("League owner", x, 993);
  });
  drawSeal(ctx, award.type, type);
}
