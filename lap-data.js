// Lap data for the Results tab race replay: when each car crossed the line on every lap.
// Reads iRacing's lap chart data (the Data API's results/lap_chart_data chunk files, or results/lap_data)
// and simpler arrays of { name, lap, time }. Stored per round as:
//   { laps, drivers: [{ name, carNumber, t: [seconds from the start at the end of lap 0..n, or null],
//                       inc: [lap numbers with an incident], pit: [lap numbers with a pit stop] }] }

const MAX_DRIVERS = 80;
const MAX_LAPS = 500;

const pick = (row, keys) => {
  for (const key of keys) if (row[key] != null && row[key] !== "") return row[key];
  return null;
};
const num = (value) => {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

// Lap rows can be one array, chunk files pasted one after another as an array of arrays, wrapped in
// an object, or keyed by lap inside each driver ({ lapData: [{ lap_0: {...}, lap_1: {...} }] }).
// Any object with a lap number and a driver name counts as a lap row, wherever it sits.
function isLapRow(value) {
  return pick(value, ["lap_number", "lapNumber", "lap"]) != null
    && pick(value, ["display_name", "displayName", "name", "driver_name", "driverName", "driver"]) != null;
}

function findLapRows(raw, depth = 0, out = []) {
  if (!raw || typeof raw !== "object" || depth > 6) return out;
  if (!Array.isArray(raw) && isLapRow(raw)) {
    out.push(raw);
    return out;
  }
  for (const value of Array.isArray(raw) ? raw : Object.values(raw)) {
    if (value && typeof value === "object") findLapRows(value, depth + 1, out);
  }
  return out;
}

function describeWrongFile(raw) {
  const body = raw?.data && typeof raw.data === "object" ? raw.data : raw;
  if (body?.chunk_info || body?.chunkInfo) {
    return "That's iRacing's index file. Upload the chunk files it lists (chunk_file_names) instead.";
  }
  if (body?.session_results || body?.sessionResults) {
    return "That's the results file. Upload it above; lap data is a separate file.";
  }
  return "No laps found in that JSON.";
}

// Multiple files (iRacing splits lap data into chunks) are merged into one list of rows.
// `resultRows` are the round's saved results, used to warn about names that don't match.
export function parseLapData(raws, resultRows = []) {
  const rows = raws.flatMap((raw) => findLapRows(raw));
  if (!rows.length) return { error: describeWrongFile(raws[0]) };

  const byDriver = new Map();
  rows.forEach((row) => {
    const name = String(pick(row, ["display_name", "displayName", "name", "driver_name", "driverName", "driver"]) || "").trim();
    const lap = num(pick(row, ["lap_number", "lapNumber", "lap"]));
    if (!name || lap == null || lap < 0 || lap > MAX_LAPS || !Number.isInteger(lap)) return;
    const key = name.toLowerCase();
    if (!byDriver.has(key)) {
      byDriver.set(key, { name, carNumber: String(pick(row, ["car_number", "carNumber"]) || "").trim(), laps: new Map() });
    }
    const events = Array.isArray(row.lap_events ?? row.lapEvents) ? (row.lap_events ?? row.lapEvents).map((e) => String(e).toLowerCase()) : [];
    byDriver.get(key).laps.set(lap, {
      sessionTime: num(pick(row, ["session_time", "sessionTime"])),
      lapTime: num(pick(row, ["lap_time", "lapTime", "time"])),
      incident: row.incident === true || events.some((e) => /contact|off track|lost control|spin|tow/.test(e)),
      pit: events.some((e) => e.includes("pit"))
    });
  });
  if (!byDriver.size) return { error: "No laps found in that JSON. Each lap needs a driver name and lap number." };
  if (byDriver.size > MAX_DRIVERS) return { error: `That's ${byDriver.size} drivers; the replay handles up to ${MAX_DRIVERS}.` };

  // iRacing times are in 1/10000 s. Plain seconds are told apart by size: no lap takes over 2000 s.
  const lapTimes = [...byDriver.values()].flatMap((d) => [...d.laps.values()].map((l) => l.lapTime)).filter((v) => v > 0);
  const sessionTimes = [...byDriver.values()].flatMap((d) => [...d.laps.values()].map((l) => l.sessionTime)).filter((v) => v > 0);
  const median = (values) => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const lapScale = lapTimes.length && median(lapTimes) > 2000 ? 10000 : 1;
  const sessionScale = sessionTimes.length && median(sessionTimes) > 20000 ? 10000 : lapScale;

  const drivers = [...byDriver.values()].map((driver) => {
    const lastLap = Math.max(...driver.laps.keys());
    const useSession = [...driver.laps.entries()].every(([lap, l]) => lap === 0 || l.sessionTime > 0);
    const t = [];
    let running = 0;
    for (let lap = 0; lap <= lastLap; lap++) {
      const entry = driver.laps.get(lap);
      if (useSession) {
        t.push(entry?.sessionTime > 0 ? entry.sessionTime / sessionScale : null);
      } else if (lap === 0) {
        t.push(0);
      } else if (entry?.lapTime > 0 && running != null) {
        running += entry.lapTime / lapScale;
        t.push(running);
      } else {
        // A lap with no time breaks the running total; later laps can't be placed.
        running = null;
        t.push(null);
      }
    }
    const inc = [];
    const pit = [];
    driver.laps.forEach((l, lap) => {
      if (l.incident && lap > 0) inc.push(lap);
      if (l.pit && lap > 0) pit.push(lap);
    });
    return { name: driver.name, carNumber: driver.carNumber, t, inc: inc.sort((a, b) => a - b), pit: pit.sort((a, b) => a - b), useSession };
  }).filter((driver) => driver.t.filter((v) => v != null).length >= 2);
  if (!drivers.length) return { error: "Those laps have no times, so the replay can't place the cars." };

  // Times from session_time are relative to the session; start the race at 0. Drivers with only lap
  // times are already relative to their own start.
  const sessionDrivers = drivers.filter((d) => d.useSession);
  const zero = sessionDrivers.length ? Math.min(...sessionDrivers.map((d) => d.t.find((v) => v != null))) : 0;
  drivers.forEach((d) => {
    if (d.useSession) d.t = d.t.map((v) => (v == null ? null : Math.round((v - zero) * 1000) / 1000));
    else d.t = d.t.map((v) => (v == null ? null : Math.round(v * 1000) / 1000));
    delete d.useSession;
  });

  const laps = Math.max(...drivers.map((d) => d.t.length - 1));
  const resultNames = new Set(resultRows.map((row) => String(row.name || "").trim().toLowerCase()));
  const lapNames = new Set(drivers.map((d) => d.name.toLowerCase()));
  const unmatched = resultRows.map((row) => row.name).filter((name) => !lapNames.has(String(name || "").trim().toLowerCase()));
  const extra = drivers.map((d) => d.name).filter((name) => resultNames.size && !resultNames.has(name.toLowerCase()));
  return { chart: { laps, drivers }, unmatched, extra };
}

// The saved lap data for one result row, matched by name.
export function findLapDriver(chart, name) {
  const key = String(name || "").trim().toLowerCase();
  return chart?.drivers?.find((d) => d.name.toLowerCase() === key) || null;
}
