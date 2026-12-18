// The page a shared race link opens: /race/{seasonId}/{raceId} (see vercel.json).
// Facebook reads its preview tags; people are sent straight on to the race in the app.
import { describeRace, loadSharedRace, readShareIds } from "./_race.js";

export const config = { runtime: "edge" };

const escapeHtml = (value) => String(value ?? "")
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;");

export default async function handler(request) {
  const url = new URL(request.url);
  const ids = readShareIds(url);
  const race = await loadSharedRace(ids).catch(() => null);
  const origin = url.origin;
  const appUrl = ids
    ? `${origin}/?season=${encodeURIComponent(ids.season)}&race=${encodeURIComponent(ids.race)}#schedule`
    : `${origin}/#schedule`;
  const details = race ? describeRace(race) : null;
  const title = details?.title || "Broski Racing League";
  const description = details?.description || "Schedule, standings, and results for the Broski Racing League.";
  const version = url.searchParams.get("v");
  const image = ids && race
    ? `${origin}/api/race-image?s=${encodeURIComponent(ids.season)}&r=${encodeURIComponent(ids.race)}${version ? `&v=${encodeURIComponent(version)}` : ""}`
    : `${origin}/icon-512.png`;
  const shareUrl = ids
    ? `${origin}/race/${encodeURIComponent(ids.season)}/${encodeURIComponent(ids.race)}${version ? `?v=${encodeURIComponent(version)}` : ""}`
    : origin;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="${escapeHtml(race?.leagueName || "Broski Racing League")}" />
  <meta property="og:title" content="${escapeHtml(title)}" />
  <meta property="og:description" content="${escapeHtml(description)}" />
  <meta property="og:url" content="${escapeHtml(shareUrl)}" />
  <meta property="og:image" content="${escapeHtml(image)}" />
  ${race ? `<meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:type" content="image/png" />
  <meta property="og:image:alt" content="${escapeHtml(`${details.roundText}: ${details.trackText}, ${race.when}`)}" />` : ""}
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="theme-color" content="#0b0e14" />
  <link rel="icon" type="image/png" href="/favicon.png" />
  <meta http-equiv="refresh" content="0; url=${escapeHtml(appUrl)}" />
  <style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0e14;color:#e8eef7;font-family:system-ui,sans-serif}a{color:#ff8a3d}</style>
</head>
<body>
  <p>Opening the race… <a href="${escapeHtml(appUrl)}">Continue</a></p>
  <script>location.replace(${JSON.stringify(appUrl).replace(/</g, "\\u003c")});</script>
</body>
</html>`;

  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=0, s-maxage=300, stale-while-revalidate=86400"
    }
  });
}
