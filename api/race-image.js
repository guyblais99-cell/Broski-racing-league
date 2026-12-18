// The 1200×630 picture Facebook shows on a shared race: league banner, round, track, time, and cars.
import { ImageResponse } from "@vercel/og";
import { describeRace, loadSharedRace, readShareIds } from "./_race.js";
import { findTrack } from "../track-maps.js";
import { firebaseConfig } from "../firebase-config.js";

// A Node.js function, not Edge: the image library is larger than the Edge size limit on the free plan.

const WIDTH = 1200;
const HEIGHT = 630;
const STATUS_STYLES = {
  upcoming: { label: "Upcoming", color: "#f5c542" },
  completed: { label: "Completed", color: "#2dd4a8" },
  cancelled: { label: "Cancelled", color: "#ff5c5c" }
};

// Element tree in the shape ImageResponse expects, without JSX.
const h = (type, style, children, extra = {}) => ({ type, props: { style, children, ...extra } });

// Orbitron and Inter, as the site uses. Falls back to the built-in font if Google Fonts can't be reached.
let fontsPromise = null;
function loadFonts() {
  fontsPromise ||= (async () => {
    const css = await fetch("https://fonts.googleapis.com/css2?family=Orbitron:wght@800&family=Inter:wght@500;700")
      .then((response) => (response.ok ? response.text() : ""));
    const faces = [...css.matchAll(/font-family:\s*'([^']+)';[^}]*?font-weight:\s*(\d+);[^}]*?src:\s*url\(([^)]+)\)\s*format\('truetype'\)/g)];
    return Promise.all(faces.map(async ([, name, weight, url]) => ({
      name,
      weight: Number(weight),
      style: "normal",
      data: await fetch(url).then((response) => response.arrayBuffer())
    })));
  })().catch(() => {
    fontsPromise = null;
    return [];
  });
  return fontsPromise;
}

function trackMapDataUrl(track, config) {
  const found = findTrack(track);
  const path = found?.configMaps?.[config] || found?.map;
  if (!path) return "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 125" width="400" height="250">
    <path d="${path}" fill="none" stroke="#0b0e14" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="${path}" fill="none" stroke="#ffffff" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="${path}" fill="none" stroke="#ff3b3b" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
  return `data:image/svg+xml;base64,${btoa(svg)}`;
}

// The admin's home banner when it's a PNG or JPEG (what the image renderer reads), otherwise the default.
async function bannerSource(origin) {
  try {
    const response = await fetch(`https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/(default)/documents/league/homeBanner?key=${firebaseConfig.apiKey}`);
    if (response.ok) {
      const dataUrl = (await response.json()).fields?.dataUrl?.stringValue || "";
      if (/^data:image\/(png|jpeg);base64,/.test(dataUrl)) return dataUrl;
    }
  } catch {
    // Use the default banner.
  }
  return `${origin}/banner-default.jpg`;
}

function fitTrackSize(text) {
  if (text.length > 34) return 44;
  if (text.length > 24) return 52;
  return 62;
}

export async function GET(request) {
  const url = new URL(request.url);
  const origin = url.origin;
  const [race, fonts, banner] = await Promise.all([
    loadSharedRace(readShareIds(url)).catch(() => null),
    loadFonts(),
    bannerSource(origin)
  ]);
  const display = fonts.some((font) => font.name === "Orbitron") ? "Orbitron" : undefined;
  const body = fonts.some((font) => font.name === "Inter") ? "Inter" : undefined;

  const background = [
    h("img", { position: "absolute", top: 0, left: 0, width: WIDTH, height: HEIGHT, objectFit: "cover", objectPosition: "left top" }, undefined, { src: banner }),
    h("div", {
      position: "absolute", top: 0, left: 0, width: WIDTH, height: HEIGHT, display: "flex",
      backgroundImage: "linear-gradient(180deg, rgba(11,14,20,0) 22%, rgba(11,14,20,0.82) 50%, rgba(11,14,20,0.97) 72%, #0b0e14 100%)"
    })
  ];

  let content;
  if (!race) {
    content = h("div", { position: "absolute", left: 56, bottom: 56, display: "flex", fontSize: 52, fontFamily: display, color: "#fff" },
      "Broski Racing League");
  } else {
    const details = describeRace(race);
    const status = STATUS_STYLES[race.status] || STATUS_STYLES.upcoming;
    const map = trackMapDataUrl(race.track, race.config);
    const carText = race.cars.length
      ? race.cars.slice(0, 3).join(" · ") + (race.cars.length > 3 ? ` +${race.cars.length - 3} more` : "")
      : "Cars to be announced";
    content = h("div", { position: "absolute", left: 56, right: 56, bottom: 46, display: "flex", alignItems: "flex-end", gap: 32 }, [
      h("div", { display: "flex", flexDirection: "column", flex: 1, minWidth: 0 }, [
        h("div", { display: "flex", alignItems: "center", gap: 16, marginBottom: 14 }, [
          h("div", {
            display: "flex", padding: "8px 18px", borderRadius: 999, color: "#fff", fontSize: 24, fontWeight: 700, fontFamily: body,
            backgroundImage: "linear-gradient(135deg, #ff3b3b, #ff8a3d)", letterSpacing: 1
          }, details.roundText.toUpperCase()),
          race.seasonLabel
            ? h("div", { display: "flex", color: "#e8eef7", fontSize: 26, fontWeight: 500, fontFamily: body }, race.seasonLabel)
            : null
        ].filter(Boolean)),
        h("div", { display: "flex", color: "#ffffff", fontSize: fitTrackSize(race.track), fontFamily: display, fontWeight: 800, lineHeight: 1.08 }, race.track),
        race.config
          ? h("div", { display: "flex", color: "#c9d4e5", fontSize: 30, fontWeight: 500, fontFamily: body, marginTop: 6 }, race.config)
          : null,
        h("div", { display: "flex", flexDirection: "column", gap: 4, marginTop: 18, fontFamily: body, fontSize: 27 }, [
          h("div", { display: "flex", color: "#ff8a3d", fontWeight: 700 }, race.when),
          h("div", { display: "flex", color: "#e8eef7", fontWeight: 500 }, `${race.cars.length > 1 ? "Cars" : "Car"}: ${carText}`)
        ])
      ].filter(Boolean)),
      map
        ? h("div", {
          display: "flex", alignItems: "center", justifyContent: "center", width: 300, height: 200, flexShrink: 0,
          borderRadius: 22, background: "rgba(18,23,31,0.78)", border: "2px solid rgba(255,255,255,0.12)"
        }, [h("img", { width: 270, height: 169 }, undefined, { src: map })])
        : null
    ].filter(Boolean));
    background.push(h("div", {
      position: "absolute", top: 34, right: 40, display: "flex", padding: "8px 20px", borderRadius: 999,
      fontSize: 24, fontWeight: 700, fontFamily: body, color: status.color, background: "rgba(11,14,20,0.88)",
      border: `2px solid ${status.color}`
    }, status.label));
  }

  return new ImageResponse(
    h("div", { width: WIDTH, height: HEIGHT, display: "flex", position: "relative", background: "#0b0e14" }, [...background, content]),
    {
      width: WIDTH,
      height: HEIGHT,
      fonts: fonts.length ? fonts : undefined,
      headers: { "cache-control": "public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400" }
    }
  );
}
