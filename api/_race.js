// Shared by the race share page (api/race.js) and its preview picture (api/race-image.js).
// Reads the race from Firestore's public REST API: seasons and league settings are public-read.
import { firebaseConfig } from "../firebase-config.js";

const FIRESTORE = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/(default)/documents`;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,120}$/;

function fromFirestore(value) {
  if (!value || typeof value !== "object") return null;
  if ("stringValue" in value) return value.stringValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return Number(value.doubleValue);
  if ("booleanValue" in value) return value.booleanValue;
  if ("nullValue" in value) return null;
  if ("timestampValue" in value) return value.timestampValue;
  if ("arrayValue" in value) return (value.arrayValue.values || []).map(fromFirestore);
  if ("mapValue" in value) return fieldsToObject(value.mapValue.fields);
  return null;
}

function fieldsToObject(fields = {}) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, fromFirestore(value)]));
}

async function readDoc(path) {
  const response = await fetch(`${FIRESTORE}/${path}?key=${firebaseConfig.apiKey}`);
  if (!response.ok) return null;
  const json = await response.json();
  return fieldsToObject(json.fields);
}

export function readShareIds(url) {
  const season = url.searchParams.get("s") || "";
  const race = url.searchParams.get("r") || "";
  return ID_PATTERN.test(season) && ID_PATTERN.test(race) ? { season, race } : null;
}

export async function loadSharedRace(ids) {
  if (!ids) return null;
  const [season, settings] = await Promise.all([
    readDoc(`seasons/${ids.season}`),
    readDoc("league/settings").catch(() => null)
  ]);
  const schedule = Array.isArray(season?.schedule) ? season.schedule : [];
  const race = schedule.find((round) => round?.id === ids.race);
  if (!race) return null;
  const cars = (Array.isArray(season.cars) && season.cars.length ? season.cars : [race.car])
    .filter((car) => typeof car === "string" && car.trim())
    .map((car) => car.trim());
  return {
    leagueName: settings?.leagueName || "Broski Racing League",
    seasonLabel: season.label || "",
    round: Number(race.round) || 0,
    rounds: schedule.length,
    track: race.track || "Track to be announced",
    config: race.config || "",
    cars: [...new Set(cars)],
    status: race.status || "upcoming",
    when: formatRaceTime(race, season.timeZone)
  };
}

// The league's own time zone, with its abbreviation, e.g. "Wed, Dec 23, 2026 · 8:30 PM CST".
function formatRaceTime(race, seasonTimeZone) {
  const timeZone = race.timeZone || seasonTimeZone || "America/Regina";
  const start = new Date(race.startAt || "");
  if (Number.isNaN(start.getTime())) {
    const day = new Date(`${race.date || ""}T12:00:00Z`);
    if (Number.isNaN(day.getTime())) return "Date to be announced";
    return day.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  }
  const format = (options) => {
    try {
      return start.toLocaleString("en-US", { ...options, timeZone });
    } catch {
      return start.toLocaleString("en-US", { ...options, timeZone: "UTC" });
    }
  };
  const date = format({ weekday: "short", month: "short", day: "numeric", year: "numeric" });
  const time = format({ hour: "numeric", minute: "2-digit", hour12: true, timeZoneName: "short" });
  return `${date} · ${time}`;
}

export function describeRace(race) {
  const roundText = race.rounds ? `Round ${race.round} of ${race.rounds}` : `Round ${race.round}`;
  const trackText = race.config ? `${race.track} (${race.config})` : race.track;
  const title = `${race.leagueName}: ${roundText} at ${race.track}`;
  const parts = [
    race.seasonLabel ? `${race.seasonLabel} · ${roundText}` : roundText,
    trackText,
    race.when,
    race.cars.length ? `${race.cars.length > 1 ? "Cars" : "Car"}: ${race.cars.join(", ")}` : ""
  ].filter(Boolean);
  const lead = race.status === "completed"
    ? "Race complete. See the results."
    : race.status === "cancelled"
      ? "This race was cancelled."
      : "Come race with us on iRacing!";
  return { title, roundText, trackText, description: `${parts.join(" · ")}. ${lead}` };
}
