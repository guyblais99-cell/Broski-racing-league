import { firebaseConfig, FIREBASE_ADMIN_EMAIL, FIREBASE_ENABLED } from "./firebase-config.js";
import { createIntroVideo } from "./intro-video.js";
import { createNotifications, splitMentions, mentionsName, mentionsAdmins, mentionsEveryone, ADMIN_MENTION, EVERYONE_MENTION } from "./notifications.js";
import { attachMentionAutocomplete } from "./mentions.js";
import { IRACING_TRACKS, trackConfigs, trackMapSvg } from "./track-maps.js";
import { mountRaceVisualizer } from "./race-visualizer.js";
import { parseLapData } from "./lap-data.js";
import { AWARD_TYPES, drawAward, finishedRounds, seasonAwards } from "./awards.js";

let initializeApp, getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged;
let createUserWithEmailAndPassword, sendPasswordResetEmail, updateProfile, sendEmailVerification;
let getFirestore, doc, getDoc, setDoc, collection, getDocs, addDoc, onSnapshot;
let query, orderBy, where, limit, startAfter, deleteDoc, writeBatch, serverTimestamp, runTransaction, updateDoc, increment;
let arrayUnion, arrayRemove;

const LOCAL_KEY = "broski_league_data_v1";
const HUB_READ_STATE_KEY = "broski_group_chat_seen_messages_v1";
const HUB_NAME_KEY = "broski_group_chat_display_name_v1";
const VISITOR_NAME_KEY = "broski_visitor_name_v1";
const DEMO_SEASON_ID = "season-demo-2027-bmw-m2";
// Built by the "Restore original demo season" button: weekly races at 8:30 pm in the admin's time zone.
const DEMO_SEASON = {
  label: "2027 BMW M2 Cup",
  firstRaceDate: "2027-01-06",
  raceTime: "20:30",
  cars: ["BMW M2 Racing (G87)"],
  rounds: [
    { track: "Lime Rock Park", config: "Grand Prix" },
    { track: "Okayama International Circuit", config: "Full Course" },
    { track: "Oulton Park Circuit", config: "International" },
    { track: "Virginia International Raceway", config: "Full Course" },
    { track: "Snetterton Circuit", config: "300" }
  ]
};
const HUB_CHAT_PAGE_SIZE = 50;

// ---------- Home banner ----------
// Stored as small data-URL images in league/{doc} (admin-writable, public-read),
// so no Storage bucket is needed. Firestore caps a doc at 1 MiB.
const BANNER_DOC_ID = "homeBanner";
const BANNER_CACHE_KEY = "broski_home_banner_v1";
const BANNER_NAME_CACHE_KEY = "broski_home_banner_name_v1";
const MEDIA_MAX_CHARS = 760_000;
// Chat pictures: a small preview rides in the message, the full picture sits in
// chatImages/{messageId} and is only read when someone opens it.
const CHAT_IMAGE_MAX_CHARS = 700_000;
const CHAT_THUMB_MAX_CHARS = 60_000;
const FEATURED_LIVERY_LOCAL_KEY = "broski_featured_liveries_v1";
const TRACK_MAP_FALLBACK_SVG = `<svg class="track-map-fallback" viewBox="0 0 200 110" aria-hidden="true">
  <path class="road" d="M34 82 C12 80 10 44 32 38 L118 24 C152 18 182 30 186 54 C190 78 166 92 136 88 L104 84 C88 82 84 68 70 70 C58 72 54 84 34 82 Z"/>
  <path class="lane" d="M34 82 C12 80 10 44 32 38 L118 24 C152 18 182 30 186 54 C190 78 166 92 136 88 L104 84 C88 82 84 68 70 70 C58 72 54 84 34 82 Z"/>
</svg>`;
function isImageDataUrl(value) {
  return typeof value === "string" && /^data:image\/(png|jpeg|webp);base64,[a-z0-9+/=]+$/i.test(value);
}

async function readLeagueMedia(id) {
  if (useFirebase) {
    const snap = await getDoc(doc(db, "league", id));
    return snap.exists() ? snap.data() : null;
  }
  try {
    return JSON.parse(localStorage.getItem(`broski_media_${id}`) || "null");
  } catch {
    return null;
  }
}

async function writeLeagueMedia(id, dataUrl, extra = {}) {
  const value = { dataUrl, ...extra, updatedAt: Date.now() };
  if (useFirebase) await setDoc(doc(db, "league", id), value);
  else localStorage.setItem(`broski_media_${id}`, JSON.stringify(value));
}

function cacheSet(key, value) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // Storage full or blocked; the image still shows from memory.
  }
}

function newCanvas(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

function isHeicFile(file) {
  return /hei[cf]/i.test(file?.type || "") || /\.hei[cf]$/i.test(file?.name || "");
}

// Decodes a picture file. createImageBitmap fails on some phones (big camera photos,
// odd JPEGs), so fall back to an <img>, which uses the browser's fuller decoder.
async function decodeImageFile(file) {
  try {
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch (firstError) {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      if (!img.naturalWidth) throw firstError;
      return img;
    } catch {
      if (isHeicFile(file)) {
        throw new Error("this phone saved it as HEIC, which the browser can't read. Take a screenshot of the picture and add that, or turn off \"High efficiency pictures\" in the camera settings.");
      }
      throw new Error("the browser couldn't read that picture. Try a screenshot of it, or a JPEG/PNG copy.");
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

// Shrinks a decoded picture (longest side at most maxSide) into a JPEG data URL under maxChars.
function encodeDecodedImage(image, maxSide, maxChars) {
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  let scale = Math.min(1, maxSide / Math.max(width, height));
  let quality = 0.82;
  for (let attempt = 0; attempt < 8; attempt++) {
    const canvas = newCanvas(width * scale, height * scale);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#0b0e14"; // transparent PNGs would otherwise turn black-on-black in JPEG
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL("image/jpeg", quality);
    if (url.length <= maxChars) return url;
    scale *= 0.82;
    quality = Math.max(0.6, quality - 0.05);
  }
  throw new Error("That picture is too large even after shrinking it. Try a smaller one.");
}

async function encodeImageFile(file, maxSide, maxChars) {
  const image = await decodeImageFile(file);
  try {
    return encodeDecodedImage(image, maxSide, maxChars);
  } finally {
    image.close?.();
  }
}

function encodeBannerImage(file) {
  return encodeImageFile(file, 1800, MEDIA_MAX_CHARS);
}

async function encodeChatImage(file) {
  // Some Android pickers hand over an empty type, so also accept by extension.
  if (file.type && !file.type.startsWith("image/")) throw new Error("Pick a picture file (JPEG, PNG or WebP).");
  const image = await decodeImageFile(file);
  try {
    return {
      full: encodeDecodedImage(image, 1600, CHAT_IMAGE_MAX_CHARS),
      thumb: encodeDecodedImage(image, 520, CHAT_THUMB_MAX_CHARS),
    };
  } finally {
    image.close?.();
  }
}

function isJpegDataUrl(value) {
  return typeof value === "string" && /^data:image\/jpeg;base64,[a-z0-9+/=]+$/i.test(value);
}

function showHomeBanner(dataUrl, featuredName = "") {
  const hero = document.getElementById("homeHero");
  const img = document.getElementById("homeHeroImg");
  if (!hero || !img) return;
  if (dataUrl) {
    img.src = dataUrl;
    img.hidden = false;
  } else {
    img.removeAttribute("src");
    img.hidden = true;
  }
  hero.classList.toggle("has-image", Boolean(dataUrl));
  const name = dataUrl ? String(featuredName || "").trim() : "";
  hero.classList.toggle("has-feature", Boolean(name));
  const nameEl = document.getElementById("homeHeroFeatureName");
  if (nameEl) nameEl.textContent = name;
  const preview = document.getElementById("bannerPreview");
  if (preview) {
    preview.innerHTML = dataUrl
      ? `<img src="${dataUrl}" alt="Current home page banner" />${name
        ? `<span class="banner-preview-name">Featured livery: <strong>${escapeHtml(name)}</strong></span>`
        : ""}`
      : `<span class="muted small">Using the default banner.</span>`;
  }
}

function cacheHomeBanner(dataUrl, name = "") {
  cacheSet(BANNER_CACHE_KEY, dataUrl);
  cacheSet(BANNER_NAME_CACHE_KEY, dataUrl ? name : "");
}

function showCachedHomeBanner() {
  let cached = "";
  let cachedName = "";
  try {
    cached = localStorage.getItem(BANNER_CACHE_KEY) || "";
    cachedName = localStorage.getItem(BANNER_NAME_CACHE_KEY) || "";
  } catch {
    cached = "";
  }
  showHomeBanner(isImageDataUrl(cached) ? cached : "", cachedName);
}

async function refreshHomeBanner() {
  try {
    const value = await readLeagueMedia(BANNER_DOC_ID);
    const url = isImageDataUrl(value?.dataUrl) ? value.dataUrl : "";
    const name = typeof value?.featuredName === "string" ? value.featuredName.slice(0, 60) : "";
    showHomeBanner(url, name);
    cacheHomeBanner(url, name);
  } catch (error) {
    console.error("Could not load the home banner", error);
  }
}

// Built-in outline for iRacing's included tracks; anything else gets the generic shape.
function renderTrackMap(track, config) {
  return trackMapSvg(track, config) || TRACK_MAP_FALLBACK_SVG;
}

const defaultData = {
  leagueName: "Broski Racing League",
  liveryStudioUrl: "",
  seasonLabel: "2025–26 Season",
  pointsScale: [25, 18, 15, 12, 10, 8, 6, 4, 2, 1],
  drops: 1,
  cars: [],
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
  ],
  hubTopics: ["General", "Race Weekend", "Technical Help", "League Updates"],
  aboutSections: [
    {
      heading: "Clean racing. Hard competition. Good people.",
      body: "Broski Racing League is a structured iRacing league focused on fair racing, clear schedules, and transparent results. No Discord required."
    },
    {
      heading: "How results work",
      body: "After each event the admin uploads the iRacing results JSON (or pastes cleaned data). Standings and race results update automatically. No live API keys required on the public site."
    }
  ],
  protests: [],
  dailyMessage: null,
  dailyVotes: [],
  dailyPosts: [],
  seasons: [],
  activeSeasonId: "season-current"
};

const BASE_IRACING_CARS = [
  "BMW M2 Racing (G87)",
  "FIA Cross Car",
  "Pontiac Solstice Rookie",
  "Mazda MX-5 Roadster (2010)",
  "VW Beetle Lite",
  "Dirt Outlaw Micro Sprint Non-Winged",
  "Dirt Outlaw Micro Sprint",
  "BMW M2 CS Racing",
  "Mini Stock Asphalt",
  "Mini Stock Dirt",
  "Micro Sprint",
  "Micro Sprint Non-Winged",
  "Ray FF1600",
  "Toyota GR86",
  "Formula Vee",
  "Pro 2 Lite",
  "UMP Modified",
  "VW Beetle",
  "Legends Ford '34 Coupe (Dirt)",
  "Dirt Street Stock",
  "Global Mazda MX-5",
  "Dallara DW12",
  "Kia Optima",
  "Chevrolet Silverado 2008 (Legacy)",
  "Cadillac CTS-V",
  "VW Jetta TDI",
  "Mazda MX-5 Cup (2010)",
  "Radical SR8 V8",
  "Legends Ford '34 Coupe (Asphalt)",
  "SCCA Spec Racer Ford",
  "Pontiac Solstice",
  "Street Stock"
];

function populateDatalist(id, values) {
  const datalist = document.getElementById(id);
  values.forEach((value) => {
    const option = document.createElement("option");
    option.value = value;
    datalist.append(option);
  });
}

populateDatalist("baseTrackOptions", IRACING_TRACKS.map((track) => track.name));

// The configuration box suggests the layouts of whichever track is entered.
function fillConfigOptions(id, track) {
  const datalist = document.getElementById(id);
  const configs = trackConfigs(track);
  if (datalist.dataset.track === configs.join("|")) return;
  datalist.dataset.track = configs.join("|");
  datalist.replaceChildren();
  populateDatalist(id, configs);
}
populateDatalist("baseCarOptions", BASE_IRACING_CARS);

function normalizeSeasonCars(cars) {
  const seen = new Set();
  return (Array.isArray(cars) ? cars : [])
    .filter((car) => typeof car === "string")
    .map((car) => car.trim())
    .filter((car) => {
      const key = car.toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function formatSeasonCars(season) {
  return normalizeSeasonCars(season?.cars).join(", ") || "Cars not set";
}

let auth = null;
let db = null;
let useFirebase = false;
let adminUser = null;
// Signed-in Firebase user (member or admin), their league profile, and visitor state.
let authUser = null;
let memberProfile = null;
let memberProfileLoaded = false;
let visitorName = null;
let signupInProgress = false;
let listedAdmin = false;
let data = structuredClone(defaultData);
let unsubMessages = null;
let unsubDailyMessage = null;
// Poll id -> unsubscribe, one vote listener per poll on the home page.
let unsubDailyVotes = new Map();
let selectedSeasonId = null;
// The race a shared link opened, highlighted on the Schedule for a few seconds.
let sharedRaceHighlightId = null;
let adminSeasonId = null;
let hubReadTopic = "";
let hubSeenMessageIds = new Set();
// Signed-in members: per topic, the newest message time they've read on any device (chatReads/{uid}).
let hubSyncedReadUpTo = {};
let unsubChatReads = null;
let chatReadsUid = null;
let hubReadStateInitialized = false;
let hubMessageSourceReady = false;
let hubVisibleMessageCount = HUB_CHAT_PAGE_SIZE;
let hubLoadedMessages = new Map();
let hubOlderCursor = null;
let hubHasMoreMessages = false;
let hubOlderPageLoaded = false;
let hubLoadingOlderMessages = false;
let hubHistoryLoadError = "";
let firebaseLoadComplete = false;
let firebaseSeedPromise = null;
let adminMessages = [];
let adminChatTopicFilter = "";
let notifier = null;
let unsubResults = null;
let memberNames = [];
let memberNamesLoadedAt = 0;
// Driver Hub profiles (driverProfiles/{uid}), shown on the Drivers tab.
let driverProfiles = [];
let driverProfilesLoadedAt = 0;
// Profile pictures (driverPhotos/{uid}), by account id. Kept apart from the profiles so saving one never touches the other.
let driverPhotos = new Map();
// RSVPs for the next race (raceRsvps/{raceKey}_{uid}).
let raceRsvps = [];
let rsvpRaceKey = null;
let unsubRsvps = null;
let rsvpPending = null;
// Poll id -> option index tapped once and waiting for a second tap to confirm.
let pollPending = new Map();
let rsvpWhoOpen = false;
let rsvpSaving = false;

// Answers are picked from these lists; the stats (iRating, points, wins…) come from uploaded results,
// matched by the member's registered iRacing name, so they stay in sync without anyone typing them.
const DRIVER_HUB_OPTIONS = {
  experience: ["Less than 1 year", "1–2 years", "3–5 years", "6–10 years", "10+ years"],
  discipline: ["Road", "Oval", "Dirt road", "Dirt oval", "A bit of everything"],
  rig: ["Desk mount", "Wheel stand", "Full cockpit", "Motion rig"],
  wheel: ["Logitech", "Thrustmaster", "Fanatec", "Moza", "Simagic", "Simucube", "Asetek", "Cammus", "Other"],
  style: ["Clean and consistent", "Hard but fair", "Strategist", "Qualifying specialist", "Late braker", "Here for the fun"],
  series: ["Formula 1", "NASCAR", "IndyCar", "WEC", "IMSA", "GT World Challenge", "Supercars", "WRC", "Other"]
};
// Favourite track is typed, with suggestions: the included tracks plus popular paid ones.
const DRIVER_HUB_TRACK_SUGGESTIONS = [...new Set([
  ...IRACING_TRACKS.map((track) => track.name),
  "Spa-Francorchamps", "Road America", "Watkins Glen International", "Suzuka International Racing Course",
  "Nürburgring Grand-Prix-Strecke", "Nürburgring Nordschleife", "Autodromo Nazionale Monza", "Silverstone Circuit",
  "Mount Panorama Circuit", "WeatherTech Raceway Laguna Seca", "Sebring International Raceway", "Daytona International Speedway",
  "Michelin Raceway Road Atlanta", "Autódromo José Carlos Pace (Interlagos)", "Autodromo Internazionale Enzo e Dino Ferrari (Imola)",
  "Brands Hatch Circuit", "Circuit des 24 Heures du Mans", "Circuit de Barcelona-Catalunya", "Red Bull Ring",
  "Circuit Zandvoort", "Mid-Ohio Sports Car Course", "Circuit of the Americas", "Canadian Tire Motorsport Park",
  "Circuit Gilles Villeneuve", "Talladega Superspeedway", "Bristol Motor Speedway", "Indianapolis Motor Speedway",
  "Long Beach Street Circuit", "Hockenheimring Baden-Württemberg"
])].sort((a, b) => a.localeCompare(b));
const DRIVER_HUB_LABELS = {
  hometown: "Hometown",
  experience: "Experience",
  discipline: "Discipline",
  rig: "Rig",
  wheel: "Wheel base",
  style: "Style",
  series: "Fav series",
  track: "Fav track"
};
const DRIVER_HUB_TEXT_LIMITS = { hometown: 40, track: 60, tagline: 80, about: 500 };

const RSVP_CHOICES = [
  { id: "yes", label: "I'll be there", short: "Going" },
  { id: "maybe", label: "Maybe", short: "Maybe" },
  { id: "no", label: "Won't make it", short: "Out" }
];

function seasonSnapshot(id, label) {
  const schedule = structuredClone(data.schedule || []);
  const firstRound = schedule.slice().sort((a, b) => a.round - b.round)[0];
  return {
    id,
    label,
    schedule,
    results: structuredClone(data.results || {}),
    cars: normalizeSeasonCars(data.cars?.length ? data.cars : schedule.map((round) => round.car)),
    pointsScale: structuredClone(data.pointsScale || defaultData.pointsScale),
    drops: Number(data.drops) || 0,
    firstRaceDate: data.firstRaceDate || firstRound?.date || "",
    raceTime: data.raceTime || "",
    timeZone: data.timeZone || getLocalTimeZone(),
    createdAt: Date.now()
  };
}

function syncActiveSeason() {
  const season = data.seasons?.find((item) => item.id === data.activeSeasonId);
  if (!season) return;
  season.label = season.label || data.seasonLabel || defaultData.seasonLabel;
  data.seasonLabel = season.label;
  season.schedule = structuredClone(data.schedule || []);
  season.results = structuredClone(data.results || {});
  season.cars = normalizeSeasonCars(data.cars);
  season.pointsScale = structuredClone(data.pointsScale || defaultData.pointsScale);
  season.drops = Number(data.drops) || 0;
  season.firstRaceDate = data.firstRaceDate || "";
  season.raceTime = data.raceTime || "";
  season.timeZone = data.timeZone || getLocalTimeZone();
}

function loadSeasonIntoActiveData(season) {
  data.activeSeasonId = season.id;
  data.seasonLabel = season.label;
  data.schedule = structuredClone(season.schedule || []);
  data.results = structuredClone(season.results || {});
  data.cars = normalizeSeasonCars(
    Array.isArray(season.cars) ? season.cars : season.schedule?.map((round) => round.car)
  );
  data.pointsScale = structuredClone(season.pointsScale || defaultData.pointsScale);
  data.drops = Number(season.drops) || 0;
  data.firstRaceDate = season.firstRaceDate || season.schedule[0]?.date || "";
  data.raceTime = season.raceTime || "";
  data.timeZone = season.timeZone || getLocalTimeZone();
}

function clearActiveSeason() {
  data.activeSeasonId = null;
  data.seasonLabel = "";
  data.schedule = [];
  data.results = {};
  data.cars = [];
  data.pointsScale = structuredClone(defaultData.pointsScale);
  data.drops = 0;
  data.firstRaceDate = "";
  data.raceTime = "";
  data.timeZone = getLocalTimeZone();
  selectedSeasonId = null;
}

function activateSeason(season) {
  loadSeasonIntoActiveData(season);
  selectedSeasonId = season.id;
}

function ensureSeasonModel() {
  data.aboutSections = normalizeAboutSections(data.aboutSections);
  data.hubTopics = Array.isArray(data.hubTopics) && data.hubTopics.length
    ? data.hubTopics.filter((topic) => typeof topic === "string" && topic.trim()).map((topic) => topic.trim())
    : structuredClone(defaultData.hubTopics);
  data.protests = Array.isArray(data.protests) ? data.protests : [];
  data.dailyMessage = data.dailyMessage || null;
  data.dailyVotes = Array.isArray(data.dailyVotes) ? data.dailyVotes : [];
  data.dailyPosts = Array.isArray(data.dailyPosts) ? data.dailyPosts.filter((post) => post?.id && post.text) : [];
  data.seasons = Array.isArray(data.seasons) ? data.seasons : [];
  data.seasons = data.seasons.filter((season) => season && typeof season === "object").map((season) => {
    const schedule = Array.isArray(season.schedule) ? season.schedule : [];
    return {
      ...season,
      schedule,
      results: season.results && typeof season.results === "object" ? season.results : {},
      cars: normalizeSeasonCars(Array.isArray(season.cars) ? season.cars : schedule.map((round) => round.car)),
      pointsScale: Array.isArray(season.pointsScale) ? season.pointsScale : defaultData.pointsScale,
      drops: Number(season.drops) || 0,
      firstRaceDate: season.firstRaceDate || schedule.slice().sort((a, b) => a.round - b.round)[0]?.date || "",
      raceTime: season.raceTime || "",
      timeZone: season.timeZone || getLocalTimeZone()
    };
  });
  if (!data.seasons.length) {
    if (data.activeSeasonId === null) {
      clearActiveSeason();
      adminSeasonId = null;
      return;
    }
    const id = data.activeSeasonId || "season-current";
    data.seasons.push(seasonSnapshot(id, data.seasonLabel || defaultData.seasonLabel));
  }
  if (data.activeSeasonId === null) {
    clearActiveSeason();
    if (!data.seasons.some((item) => item.id === adminSeasonId)) adminSeasonId = data.seasons[0]?.id || null;
    return;
  }
  let activeSeason = data.seasons.find((item) => item.id === data.activeSeasonId);
  if (!activeSeason) activeSeason = data.seasons[0];
  activateSeason(activeSeason);
  if (!data.seasons.some((item) => item.id === selectedSeasonId)) selectedSeasonId = data.activeSeasonId;
  if (!data.seasons.some((item) => item.id === adminSeasonId)) adminSeasonId = data.activeSeasonId;
}

function createSeasonId(label) {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "season";
  let id = `season-${base}`;
  let suffix = 2;
  while (data.seasons.some((season) => season.id === id)) id = `season-${base}-${suffix++}`;
  return id;
}

function getSeasonCreatedAt(season) {
  return season.createdAt?.toMillis?.() || Number(season.createdAt) || 0;
}

// Season order (Season 1, 2, …) follows createdAt, oldest first.
function seasonsOldestFirst() {
  return (data.seasons || []).slice().sort((a, b) => getSeasonCreatedAt(a) - getSeasonCreatedAt(b));
}

// Moves a season one slot earlier (-1) or later (+1) by handing out the existing createdAt times
// in the new order. Returns the seasons whose time changed, with their previous values.
function reorderSeason(season, step) {
  const order = seasonsOldestFirst();
  const from = order.indexOf(season);
  const to = from + step;
  if (from < 0 || to < 0 || to >= order.length) return [];
  const times = order.map(getSeasonCreatedAt);
  [order[from], order[to]] = [order[to], order[from]];
  const changed = [];
  order.forEach((item, i) => {
    // Keep times strictly increasing so seasons that shared a time still sort as shown.
    if (i > 0 && times[i] <= times[i - 1]) times[i] = times[i - 1] + 1;
    if (getSeasonCreatedAt(item) !== times[i]) {
      changed.push({ season: item, previous: item.createdAt });
      item.createdAt = times[i];
    }
  });
  return changed;
}

function getSeasonById(id) {
  return data.seasons.find((season) => season.id === id) || data.seasons.find((season) => season.id === data.activeSeasonId);
}

function getAdminSeason() {
  return getSeasonById(adminSeasonId);
}

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function isOwnerAdmin(user) {
  return !!user?.email && normalizeEmail(user.email) === normalizeEmail(FIREBASE_ADMIN_EMAIL);
}

// Owner email, or an email on the Admins list with a verified address.
function isFirebaseAdmin(user = adminUser) {
  if (!user?.email) return false;
  if (isOwnerAdmin(user)) return true;
  return listedAdmin && user.uid === authUser?.uid && user.emailVerified;
}

// Listed on the Admins list but hasn't verified their email yet.
function needsAdminVerification(user = authUser) {
  return !!user && !isOwnerAdmin(user) && listedAdmin && !user.emailVerified;
}

async function loadAdminListing(user) {
  listedAdmin = false;
  if (!user?.email || isOwnerAdmin(user)) return;
  try {
    const snap = await getDoc(doc(db, "admins", normalizeEmail(user.email)));
    listedAdmin = snap.exists();
  } catch (error) {
    console.error("Could not check admin access", error);
  }
}

function updateAdminAccess() {
  adminUser = isFirebaseAdmin(authUser) ? authUser : null;
  renderAdmin();
  refreshIdentity();
  if (adminUser && firebaseLoadComplete) {
    ensureFirestoreSeeded().catch((error) => {
      console.error("Firebase setup failed", error);
      setStatusBanner("Firebase setup failed — check Firestore rules.");
    });
  }
}

async function refreshAdminList() {
  const list = document.getElementById("adminEmailList");
  const status = document.getElementById("adminListStatus");
  if (!list) return;
  if (!useFirebase) {
    document.getElementById("adminListCard").classList.add("hidden");
    return;
  }
  document.getElementById("adminListCard").classList.remove("hidden");
  try {
    const snap = await getDocs(collection(db, "admins"));
    const emails = snap.docs.map((d) => d.id).sort();
    const ownerKey = normalizeEmail(FIREBASE_ADMIN_EMAIL);
    list.innerHTML = [
      `<li><span>${escapeHtml(ownerKey)}</span><span class="muted small">Owner</span></li>`,
      ...emails.filter((email) => email !== ownerKey).map((email) => `<li><span>${escapeHtml(email)}</span>
        <button type="button" class="btn small danger" data-remove-admin="${escapeHtml(email)}">Remove</button></li>`)
    ].join("");
    list.querySelectorAll("[data-remove-admin]").forEach((button) => {
      button.addEventListener("click", async () => {
        const email = button.dataset.removeAdmin;
        const isSelf = email === normalizeEmail(authUser?.email);
        if (!confirm(isSelf ? "Remove yourself as admin? You'll lose access to this page." : `Remove ${email} as admin?`)) return;
        try {
          await deleteDoc(doc(db, "admins", email));
          status.textContent = `${email} removed.`;
          if (isSelf) {
            listedAdmin = false;
            updateAdminAccess();
          } else {
            await refreshAdminList();
          }
        } catch (error) {
          status.textContent = `Could not remove admin: ${friendlyAuthError(error)}`;
        }
      });
    });
  } catch (error) {
    console.error("Could not load admin list", error);
    status.textContent = `Could not load admins: ${friendlyAuthError(error)}`;
  }
}

// ---------- Member accounts, visitors, and the login screen ----------

const IRACING_NAME_PATTERN = /^[^/]{2,40}$/;

function normalizeDriverName(name) {
  return String(name || "").trim().replace(/\s+/g, " ").toLowerCase();
}

function cleanIracingName(name) {
  return String(name || "").trim().replace(/\s+/g, " ");
}

function getIdentityName() {
  if (memberProfile?.iracingName) return memberProfile.iracingName;
  if (visitorName && !authUser) return visitorName;
  return "";
}

function isMemberSignedIn() {
  return !!(authUser && memberProfile?.iracingName);
}

function isMyDriverName(name) {
  return !!memberProfile?.iracingName &&
    normalizeDriverName(name) === normalizeDriverName(memberProfile.iracingName);
}

async function loadMemberProfile(user) {
  try {
    const snap = await getDoc(doc(db, "users", user.uid));
    // Don't overwrite a profile that was just claimed while this read was in flight.
    if (snap.exists()) memberProfile = snap.data();
  } catch (error) {
    console.error("Could not load member profile", error);
  } finally {
    memberProfileLoaded = true;
  }
}

async function claimIracingName(user, rawName) {
  const iracingName = cleanIracingName(rawName);
  if (!IRACING_NAME_PATTERN.test(iracingName)) {
    throw new Error("Enter your iRacing name (2–40 characters, no slashes).");
  }
  const nameKey = normalizeDriverName(iracingName);
  const claimRef = doc(db, "driverNames", nameKey);
  const existing = await getDoc(claimRef);
  if (existing.exists() && existing.data().uid !== user.uid) {
    throw new Error(`"${iracingName}" is already registered. If that's you, contact the league admin.`);
  }
  const batch = writeBatch(db);
  if (!existing.exists()) batch.set(claimRef, { uid: user.uid, name: iracingName });
  batch.set(doc(db, "users", user.uid), { iracingName, createdAt: Date.now() });
  await batch.commit();
  try {
    await updateProfile(user, { displayName: iracingName });
  } catch (error) {
    console.error("Profile saved, but the Firebase display name could not be updated", error);
  }
  memberProfile = { iracingName };
  memberProfileLoaded = true;
}

async function isIracingNameTaken(rawName) {
  const snap = await getDoc(doc(db, "driverNames", normalizeDriverName(rawName)));
  return snap.exists();
}

function loadVisitorName() {
  try {
    visitorName = localStorage.getItem(VISITOR_NAME_KEY);
  } catch {
    visitorName = null;
  }
}

async function startVisitorSession() {
  let name = null;
  try {
    name = localStorage.getItem(VISITOR_NAME_KEY);
  } catch {
    name = null;
  }
  if (!name && useFirebase) {
    try {
      const counterRef = doc(db, "counters", "visitors");
      const next = await runTransaction(db, async (tx) => {
        const snap = await tx.get(counterRef);
        const count = (snap.exists() ? Number(snap.data().count) || 0 : 0) + 1;
        tx.set(counterRef, { count });
        return count;
      });
      name = `Visitor ${next}`;
    } catch (error) {
      console.error("Could not get a visitor number; using a random one", error);
    }
  }
  if (!name) name = `Visitor ${Math.floor(1000 + Math.random() * 9000)}`;
  try {
    localStorage.setItem(VISITOR_NAME_KEY, name);
  } catch (error) {
    console.error("Could not remember visitor name", error);
  }
  visitorName = name;
  refreshIdentity();
}

function endVisitorSession() {
  visitorName = null;
  try {
    localStorage.removeItem(VISITOR_NAME_KEY);
  } catch {
    // Ignore storage errors; the visitor state is already cleared in memory.
  }
}

// ---------- Member activity (visible to admins only) ----------

const MEMBER_STAT_COUNTERS = ["visitCount", "liveryOpens", "chatPosts"];

function describeDevice() {
  const ua = navigator.userAgent || "";
  const os = /iPhone/.test(ua) ? "iPhone"
    : /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? "iPad"
      : /Android/.test(ua) ? "Android"
        : /Windows/.test(ua) ? "Windows"
          : /Macintosh/.test(ua) ? "Mac"
            : /CrOS/.test(ua) ? "Chromebook"
              : /Linux/.test(ua) ? "Linux" : "Other";
  const browser = /Edg\//.test(ua) ? "Edge"
    : /SamsungBrowser/.test(ua) ? "Samsung Internet"
      : /Firefox|FxiOS/.test(ua) ? "Firefox"
        : /Chrome|CriOS/.test(ua) ? "Chrome"
          : /Safari/.test(ua) ? "Safari" : "Browser";
  const installed = window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true;
  return `${os} · ${installed ? "Home screen app" : browser}`;
}

function memberStatsBase(user) {
  return {
    email: user.email || "",
    iracingName: memberProfile?.iracingName || "",
    device: describeDevice()
  };
}

// Counts one visit per browser session for a signed-in account.
async function recordMemberVisit(user) {
  if (!useFirebase || !user?.email) return;
  const sessionKey = `broski_visit_${user.uid}`;
  try {
    if (sessionStorage.getItem(sessionKey)) return;
    sessionStorage.setItem(sessionKey, "1");
  } catch {
    // Without sessionStorage, count the visit anyway.
  }
  const ref = doc(db, "userStats", user.uid);
  const now = Date.now();
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, { ...memberStatsBase(user), visitCount: increment(1), lastVisitAt: now });
    } else {
      await setDoc(ref, {
        ...memberStatsBase(user),
        visitCount: 1,
        liveryOpens: 0,
        chatPosts: 0,
        firstVisitAt: now,
        lastVisitAt: now
      });
    }
  } catch (error) {
    console.error("Could not record visit (are the latest firestore.rules published?)", error);
  }
}

function bumpMemberStat(field) {
  if (!useFirebase || !authUser || !MEMBER_STAT_COUNTERS.includes(field)) return;
  updateDoc(doc(db, "userStats", authUser.uid), {
    ...memberStatsBase(authUser),
    [field]: increment(1)
  }).catch((error) => console.error(`Could not record ${field}`, error));
}

let adminMembers = [];
let introVideo = null;

function formatShortDateTime(ms) {
  if (!ms) return "—";
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function formatTimeAgo(ms) {
  if (!ms) return "Never";
  const minutes = Math.round((Date.now() - ms) / 60000);
  if (minutes < 2) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? "" : "s"} ago`;
  return formatShortDateTime(ms);
}

async function refreshAdminMembers() {
  const status = document.getElementById("adminMemberStatus");
  const list = document.getElementById("adminMemberList");
  status.classList.remove("error");
  if (!useFirebase) {
    status.textContent = "Member accounts need Firebase. This site is running in local mode.";
    list.innerHTML = "";
    document.getElementById("adminMemberSummary").innerHTML = "";
    return;
  }
  status.textContent = "Loading members…";
  const [usersSnap, statsSnap, adminsSnap, visitorSnap] = await Promise.all([
    getDocs(collection(db, "users")),
    getDocs(collection(db, "userStats")).catch((error) => {
      console.error("Could not load member activity", error);
      status.classList.add("error");
      return null;
    }),
    getDocs(collection(db, "admins")).catch(() => null),
    getDoc(doc(db, "counters", "visitors")).catch(() => null)
  ]);
  const byUid = new Map();
  usersSnap.forEach((d) => byUid.set(d.id, { uid: d.id, ...d.data(), hasAccountName: true }));
  statsSnap?.forEach((d) => {
    const stats = d.data();
    const existing = byUid.get(d.id) || { uid: d.id };
    byUid.set(d.id, {
      ...stats,
      ...existing,
      iracingName: existing.iracingName || stats.iracingName || "",
      email: stats.email || "",
      hasStats: true
    });
  });
  const adminEmails = new Set((adminsSnap?.docs || []).map((d) => d.id));
  adminEmails.add(normalizeEmail(FIREBASE_ADMIN_EMAIL));
  const startsByName = new Map(computeStandings().map((d) => [normalizeDriverName(d.name), d.starts]));
  adminMembers = Array.from(byUid.values()).map((m) => ({
    ...m,
    isAdmin: !!m.email && adminEmails.has(normalizeEmail(m.email)),
    // The league's default admin account (firebase-config.js) isn't counted as a member.
    isOwnerAccount: !!m.email && normalizeEmail(m.email) === normalizeEmail(FIREBASE_ADMIN_EMAIL),
    starts: startsByName.get(normalizeDriverName(m.iracingName)) || 0
  }));
  status.textContent = statsSnap
    ? ""
    : "Could not load visit activity. Publish the latest firestore.rules in the Firebase console.";

  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const monthAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
  // The default admin account stays in the list but isn't counted as a member.
  const members = adminMembers.filter((m) => !m.isOwnerAccount);
  const totalVisits = members.reduce((sum, m) => sum + (Number(m.visitCount) || 0), 0);
  const activeWeek = members.filter((m) => (m.lastVisitAt || 0) >= weekAgo).length;
  const newMonth = members.filter((m) => (m.createdAt || m.firstVisitAt || 0) >= monthAgo).length;
  const visitorCount = visitorSnap?.exists() ? Number(visitorSnap.data().count) || 0 : 0;
  const tiles = [
    ["Member accounts", members.length],
    ["Active last 7 days", activeWeek],
    ["New last 30 days", newMonth],
    ["Member visits", totalVisits],
    ["Visitor sessions (all time)", visitorCount]
  ];
  document.getElementById("adminMemberSummary").innerHTML = tiles
    .map(([label, value]) => `<div class="stat-card"><div class="label">${escapeHtml(label)}</div><div class="value">${escapeHtml(value)}</div></div>`)
    .join("");
  renderAdminMembers();
}

function renderAdminMembers() {
  const list = document.getElementById("adminMemberList");
  const search = document.getElementById("adminMemberSearch").value.trim().toLowerCase();
  const sort = document.getElementById("adminMemberSort").value;
  const rows = adminMembers
    .filter((m) => !search
      || String(m.iracingName || "").toLowerCase().includes(search)
      || String(m.email || "").toLowerCase().includes(search))
    .sort((a, b) => {
      if (sort === "visits") return (Number(b.visitCount) || 0) - (Number(a.visitCount) || 0);
      if (sort === "joined") return (b.createdAt || b.firstVisitAt || 0) - (a.createdAt || a.firstVisitAt || 0);
      if (sort === "name") return String(a.iracingName || a.email).localeCompare(String(b.iracingName || b.email));
      return (b.lastVisitAt || 0) - (a.lastVisitAt || 0);
    });
  const memberTotal = adminMembers.filter((m) => !m.isOwnerAccount).length;
  const shownMembers = rows.filter((m) => !m.isOwnerAccount).length;
  document.getElementById("adminMemberCount").textContent =
    `${shownMembers} of ${memberTotal} member${memberTotal === 1 ? "" : "s"}`;
  if (!rows.length) {
    list.innerHTML = `<tr><td colspan="8" class="muted small">${adminMembers.length ? "No members match your search." : "No member accounts yet."}</td></tr>`;
    return;
  }
  const stat = (m, field) => (m.hasStats ? escapeHtml(Number(m[field]) || 0) : "—");
  list.innerHTML = rows.map((m) => `<tr>
      <td>
        <div class="admin-member-name">${escapeHtml(m.iracingName || "(no iRacing name)")}${m.isAdmin ? ' <span class="badge">Admin</span>' : ""}</div>
        <div class="muted small">${escapeHtml(m.email || "Email recorded at next visit")}</div>
      </td>
      <td>${escapeHtml(formatShortDateTime(m.createdAt || m.firstVisitAt))}</td>
      <td>${stat(m, "visitCount")}</td>
      <td title="${escapeHtml(m.lastVisitAt ? new Date(m.lastVisitAt).toLocaleString() : "")}">${escapeHtml(m.hasStats ? formatTimeAgo(m.lastVisitAt) : "Not since tracking began")}</td>
      <td class="small">${escapeHtml(m.device || "—")}</td>
      <td>${stat(m, "liveryOpens")}</td>
      <td>${stat(m, "chatPosts")}</td>
      <td>${escapeHtml(m.starts)}</td>
    </tr>`).join("");
}

function friendlyAuthError(error) {
  const code = error?.code || "";
  if (code === "auth/invalid-credential" || code === "auth/wrong-password" || code === "auth/user-not-found") {
    return "Email or password is incorrect.";
  }
  if (code === "auth/email-already-in-use") return "An account with that email already exists. Try signing in or resetting your password.";
  if (code === "auth/weak-password") return "Password must be at least 6 characters.";
  if (code === "auth/invalid-email") return "Enter a valid email address.";
  if (code === "auth/too-many-requests") return "Too many attempts. Wait a few minutes and try again.";
  if (code === "auth/network-request-failed") return "Network error. Check your connection and try again.";
  if (code === "permission-denied") return "The server refused this change. Make sure the latest firestore.rules are published.";
  return error?.message || String(error);
}

function showAuthView(view) {
  document.querySelectorAll("#authGate [data-auth-view]").forEach((panel) => {
    panel.classList.toggle("hidden", panel.dataset.authView !== view);
  });
  document.querySelectorAll("#authGate .auth-status").forEach((el) => {
    el.textContent = "";
    el.classList.remove("error");
  });
  const focusTarget = document.querySelector(`#authGate [data-auth-view="${view}"] input`);
  if (focusTarget) focusTarget.focus();
}

function setAuthStatus(view, message, isError = false) {
  const el = document.querySelector(`#authGate [data-auth-view="${view}"] .auth-status`);
  if (!el) return;
  el.textContent = message;
  el.classList.toggle("error", isError);
}

function refreshIdentity() {
  const gate = document.getElementById("authGate");
  if (gate) {
    let showGate = false;
    const finishOpen = !gate.querySelector('[data-auth-view="finish"]').classList.contains("hidden");
    if (useFirebase) {
      if (!authUser && !visitorName) {
        showGate = true;
        // Signed out: start at sign-in, but leave signup/forgot alone if the user is on them.
        if (gate.classList.contains("hidden") || finishOpen) showAuthView("signin");
      } else if (authUser && memberProfileLoaded && !memberProfile && !isFirebaseAdmin(authUser)) {
        showGate = true;
        // Signed in without an iRacing name (e.g. an existing account): always ask for it.
        if (!finishOpen && !signupInProgress) showAuthView("finish");
      }
    }
    gate.classList.toggle("hidden", !showGate);
    document.body.classList.toggle("auth-gate-open", showGate);
  }
  renderNavAccount();
  applyIdentityToForms();
  renderProtestButton();
  renderLiveryStudioLink();
  renderSettingsLink();
  if (firebaseLoadComplete || !useFirebase) {
    renderStandings();
    renderPodiumAndHomeStandings();
    renderResultDetail();
    renderDrivers();
  }
  renderRaceRsvp();
}

function renderNavAccount() {
  const el = document.getElementById("navAccount");
  if (!el) return;
  if (!useFirebase) {
    el.innerHTML = "";
    return;
  }
  const name = getIdentityName() || authUser?.email || "";
  if (!name) {
    el.innerHTML = "";
    return;
  }
  const isVisitor = !authUser;
  el.innerHTML = `<span class="nav-account-name" title="${escapeHtml(authUser?.email || "Visitor")}">👤 ${escapeHtml(name)}</span>
    ${isVisitor
      ? `<button type="button" class="btn small primary" id="navCreateAccountBtn">Create account</button>`
      : ""}
    <button type="button" class="btn small ghost" id="navSignOutBtn">${isVisitor ? "Exit" : "Sign out"}</button>`;
  document.getElementById("navSignOutBtn").addEventListener("click", async () => {
    if (authUser) await signOut(auth);
    endVisitorSession();
    sessionStorage.removeItem("broski_admin");
    refreshIdentity();
  });
  document.getElementById("navCreateAccountBtn")?.addEventListener("click", () => {
    endVisitorSession();
    refreshIdentity();
    showAuthView("signup");
  });
}

function applyIdentityToForms() {
  const hubName = document.getElementById("hubName");
  const hubHint = document.getElementById("hubNameHint");
  const protestName = document.getElementById("protestName");
  if (!hubName || !protestName) return;
  const hubRow = document.getElementById("hubNameRow");
  const hubLabel = document.getElementById("hubNameLabel");
  if (!useFirebase) {
    hubName.readOnly = false;
    hubName.hidden = false;
    hubName.required = true;
    if (hubLabel) hubLabel.hidden = false;
    if (hubRow) hubRow.hidden = false;
    protestName.readOnly = false;
    if (hubHint) hubHint.textContent = "";
    return;
  }
  // Everyone's name is locked: members (admins included) use their iRacing name,
  // an admin account with no iRacing name posts as "League Admin", visitors as "Visitor N".
  const isAdmin = isFirebaseAdmin(authUser);
  const identityName = getIdentityName() || (isAdmin ? "League Admin" : "");
  // The name comes from the login, so the box is hidden; only visitors get a note saying who they are.
  hubName.readOnly = true;
  hubName.value = identityName;
  hubName.hidden = true;
  hubName.required = false;
  if (hubLabel) hubLabel.hidden = true;
  const isVisitor = !authUser && Boolean(identityName);
  if (hubRow) hubRow.hidden = !isVisitor;
  protestName.readOnly = true;
  protestName.value = memberProfile?.iracingName || (isAdmin ? "League Admin" : "");
  if (hubHint) {
    hubHint.innerHTML = isVisitor
      ? `Chatting as <strong>${escapeHtml(identityName)}</strong>. Create an account to post under your iRacing name.`
      : "";
  }
}

function initAuthGate() {
  const gate = document.getElementById("authGate");
  if (!gate) return;
  gate.querySelectorAll("[data-auth-go]").forEach((button) => {
    button.addEventListener("click", () => {
      const target = button.dataset.authGo;
      if (target === "forgot") {
        document.getElementById("forgotEmail").value = document.getElementById("signinEmail").value.trim();
      }
      showAuthView(target);
    });
  });

  document.getElementById("signinForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const submit = event.currentTarget.querySelector('[type="submit"]');
    const email = document.getElementById("signinEmail").value.trim();
    const password = document.getElementById("signinPassword").value;
    submit.disabled = true;
    setAuthStatus("signin", "Signing in…");
    try {
      endVisitorSession();
      await signInWithEmailAndPassword(auth, email, password);
      document.getElementById("signinPassword").value = "";
      setAuthStatus("signin", "");
    } catch (error) {
      setAuthStatus("signin", friendlyAuthError(error), true);
    } finally {
      submit.disabled = false;
    }
  });

  document.getElementById("signupForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = form.querySelector('[type="submit"]');
    const iracingName = cleanIracingName(document.getElementById("signupName").value);
    const email = document.getElementById("signupEmail").value.trim();
    const password = document.getElementById("signupPassword").value;
    const confirmPassword = document.getElementById("signupPasswordConfirm").value;
    if (!IRACING_NAME_PATTERN.test(iracingName)) {
      setAuthStatus("signup", "Enter your iRacing name (2–40 characters, no slashes).", true);
      return;
    }
    if (password !== confirmPassword) {
      setAuthStatus("signup", "Passwords don't match.", true);
      return;
    }
    submit.disabled = true;
    setAuthStatus("signup", "Creating your account…");
    try {
      if (await isIracingNameTaken(iracingName)) {
        setAuthStatus("signup", `"${iracingName}" is already registered. If that's you, contact the league admin.`, true);
        return;
      }
      endVisitorSession();
      signupInProgress = true;
      const credential = await createUserWithEmailAndPassword(auth, email, password);
      await claimIracingName(credential.user, iracingName);
      form.reset();
      signupInProgress = false;
      refreshIdentity();
    } catch (error) {
      const message = friendlyAuthError(error);
      signupInProgress = false;
      if (authUser && !memberProfile) {
        // Account was created but the name wasn't saved: ask for it on the finish step.
        showAuthView("finish");
        setAuthStatus("finish", message, true);
      } else {
        setAuthStatus("signup", message, true);
      }
    } finally {
      signupInProgress = false;
      submit.disabled = false;
    }
  });

  document.getElementById("finishForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!authUser) return showAuthView("signin");
    const submit = event.currentTarget.querySelector('[type="submit"]');
    submit.disabled = true;
    setAuthStatus("finish", "Saving…");
    try {
      await claimIracingName(authUser, document.getElementById("finishName").value);
      refreshIdentity();
    } catch (error) {
      setAuthStatus("finish", friendlyAuthError(error), true);
    } finally {
      submit.disabled = false;
    }
  });

  document.getElementById("finishSignOutBtn").addEventListener("click", async () => {
    if (authUser) await signOut(auth);
    showAuthView("signin");
  });

  document.getElementById("forgotForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const submit = event.currentTarget.querySelector('[type="submit"]');
    const email = document.getElementById("forgotEmail").value.trim();
    submit.disabled = true;
    setAuthStatus("forgot", "Sending…");
    try {
      await sendPasswordResetEmail(auth, email);
      setAuthStatus("forgot", `If an account exists for ${email}, a reset link is on its way. Check your spam folder too.`);
    } catch (error) {
      setAuthStatus("forgot", friendlyAuthError(error), true);
    } finally {
      submit.disabled = false;
    }
  });

  const visitorButton = document.getElementById("visitorBtn");
  visitorButton.addEventListener("click", async () => {
    visitorButton.disabled = true;
    try {
      await startVisitorSession();
    } finally {
      visitorButton.disabled = false;
    }
  });
}

async function initFirebase() {
  if (!FIREBASE_ENABLED || !firebaseConfig.apiKey || firebaseConfig.apiKey === "YOUR_API_KEY") {
    console.info("Firebase disabled — local mode. Edit firebase-config.js to enable.");
    useFirebase = false;
    loadLocal();
    return;
  }
  try {
    const [appSdk, authSdk, firestoreSdk] = await Promise.all([
      import("https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js"),
      import("https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js"),
      import("https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js")
    ]);
    ({ initializeApp } = appSdk);
    ({
      getAuth,
      signInWithEmailAndPassword,
      signOut,
      onAuthStateChanged,
      createUserWithEmailAndPassword,
      sendPasswordResetEmail,
      updateProfile,
      sendEmailVerification
    } = authSdk);
    ({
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
      where,
      limit,
      startAfter,
      deleteDoc,
      writeBatch,
      serverTimestamp,
      runTransaction,
      updateDoc,
      increment,
      arrayUnion,
      arrayRemove
    } = firestoreSdk);
    const app = initializeApp(firebaseConfig);
    auth = getAuth(app);
    db = getFirestore(app);
    useFirebase = true;
    onAuthStateChanged(auth, async (user) => {
      authUser = user;
      adminUser = null;
      listedAdmin = false;
      memberProfile = null;
      memberProfileLoaded = false;
      if (user) {
        await Promise.all([loadMemberProfile(user), loadAdminListing(user)]);
      }
      updateAdminAccess();
      // Poll buttons depend on who's signed in.
      renderDailyMessage();
      if (user) recordMemberVisit(user);
      listenChatReads(user);
      rsvpPending = null;
    });
    await auth.authStateReady();
    await loadFromFirestore();
    firebaseLoadComplete = true;
    if (adminUser) await ensureFirestoreSeeded();
    listenMessages();
    listenDailyMessage();
    listenResults();
    loadMemberNames();
    loadDriverProfiles();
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
  ensureSeasonModel();
  resetHubHistory();
  hubMessageSourceReady = true;
}

function resetHubHistory() {
  hubVisibleMessageCount = HUB_CHAT_PAGE_SIZE;
  hubLoadedMessages = new Map();
  hubOlderCursor = null;
  hubHasMoreMessages = false;
  hubOlderPageLoaded = false;
  hubLoadingOlderMessages = false;
  hubHistoryLoadError = "";
}

function saveLocal() {
  syncActiveSeason();
  localStorage.setItem(LOCAL_KEY, JSON.stringify(data));
}

async function loadFromFirestore() {
  const settingsRef = doc(db, "league", "settings");
  const settingsSnap = await getDoc(settingsRef);
  if (!settingsSnap.exists()) {
    data = structuredClone(defaultData);
    ensureSeasonModel();
    refreshAll();
    return;
  }

  const settings = settingsSnap.data() || {};
  data.leagueName = settings.leagueName || defaultData.leagueName;
  data.liveryStudioUrl = settings.liveryStudioUrl || "";
  data.seasonLabel = settings.activeSeasonId === null
    ? ""
    : settings.seasonLabel || defaultData.seasonLabel;
  data.pointsScale = settings.pointsScale || defaultData.pointsScale;
  data.drops = settings.drops ?? defaultData.drops;
  data.hubTopics = Array.isArray(settings.hubTopics) && settings.hubTopics.length
    ? settings.hubTopics
    : structuredClone(defaultData.hubTopics);
  data.aboutSections = normalizeAboutSections(settings.aboutSections);

  const schedSnap = await getDocs(collection(db, "schedule"));
  data.schedule = [];
  schedSnap.forEach((d) => data.schedule.push({ id: d.id, ...d.data() }));
  data.schedule.sort((a, b) => a.round - b.round);

  const resSnap = await getDocs(collection(db, "results"));
  data.results = {};
  resSnap.forEach((d) => {
    data.results[d.id] = d.data().entries || [];
  });

  const seasonsSnap = await getDocs(collection(db, "seasons"));
  data.seasons = seasonsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  if (!data.seasons.length) {
    if (Object.prototype.hasOwnProperty.call(settings, "activeSeasonId") && settings.activeSeasonId === null) {
      data.activeSeasonId = null;
      data.schedule = [];
      data.results = {};
    } else {
      data.activeSeasonId = settings.activeSeasonId || "season-current";
      if (!data.schedule.length) data.schedule = structuredClone(defaultData.schedule);
      data.seasons = [seasonSnapshot(data.activeSeasonId, data.seasonLabel)];
    }
  } else {
    if (Object.prototype.hasOwnProperty.call(settings, "activeSeasonId") && settings.activeSeasonId === null) {
      data.activeSeasonId = null;
      data.schedule = [];
      data.results = {};
    } else {
      data.activeSeasonId = data.seasons.some((season) => season.id === settings.activeSeasonId)
        ? settings.activeSeasonId
        : data.seasons[0].id;
      const active = data.seasons.find((season) => season.id === data.activeSeasonId) || data.seasons[0];
      activateSeason(active);
    }
  }
  const dailySnap = await getDocs(collection(db, "dailyMessages"));
  applyDailyDocs(dailySnap.docs);
  const voteSnaps = await Promise.all(dailyPolls().map((poll) =>
    getDocs(query(collection(db, "dailyPollVotes"), where("pollId", "==", poll.id)))));
  data.dailyVotes = voteSnaps.flatMap((snap) => snap.docs.map((d) => d.data()));
  ensureSeasonModel();
  refreshAll();
}

async function seedFirestore() {
  await setDoc(doc(db, "league", "settings"), {
    leagueName: defaultData.leagueName,
    seasonLabel: defaultData.seasonLabel,
    pointsScale: defaultData.pointsScale,
    drops: defaultData.drops,
    activeSeasonId: defaultData.activeSeasonId,
    seededAt: serverTimestamp()
  });
  for (const s of defaultData.schedule) {
    const { id, ...rest } = s;
    await setDoc(doc(db, "schedule", id), rest);
  }
  for (const [rid, entries] of Object.entries(defaultData.results)) {
    await setDoc(doc(db, "results", rid), { entries });
  }
  await setDoc(doc(db, "seasons", defaultData.activeSeasonId), {
    ...seasonSnapshot(defaultData.activeSeasonId, defaultData.seasonLabel),
    createdAt: serverTimestamp()
  });
  for (const m of defaultData.messages) {
    await addDoc(collection(db, "messages"), { name: m.name, text: m.text, ts: m.ts });
  }
}

async function ensureFirestoreSeeded() {
  if (!isFirebaseAdmin()) return;
  if (!firebaseSeedPromise) {
    firebaseSeedPromise = (async () => {
      const settingsSnap = await getDoc(doc(db, "league", "settings"));
      if (!settingsSnap.exists()) {
        await seedFirestore();
        await loadFromFirestore();
      }
    })();
  }
  try {
    await firebaseSeedPromise;
  } finally {
    firebaseSeedPromise = null;
  }
}

async function saveActiveSeason() {
  syncActiveSeason();
  const activeSeason = data.seasons.find((item) => item.id === data.activeSeasonId);
  if (!activeSeason) {
    if (!useFirebase) saveLocal();
    return;
  }
  if (useFirebase) {
    const { id, ...season } = activeSeason;
    await setDoc(doc(db, "seasons", id), season);
  } else saveLocal();
}

async function saveAdminSeason(season) {
  if (season.id === data.activeSeasonId) {
    loadSeasonIntoActiveData(season);
    await saveSettings();
  } else if (useFirebase) {
    const { id, ...seasonData } = season;
    await setDoc(doc(db, "seasons", id), seasonData);
  } else saveLocal();
}

function listenMessages() {
  if (unsubMessages) unsubMessages();
  resetHubHistory();
  const q = query(collection(db, "messages"), orderBy("ts", "desc"), limit(HUB_CHAT_PAGE_SIZE));
  // Only messages posted after the page opened are announced (older ones can re-enter the window on deletes).
  const notifySince = Date.now() - 60000;
  let firstSnapshot = true;
  unsubMessages = onSnapshot(q, (snap) => {
    if (!firstSnapshot) {
      snap.docChanges().forEach((change) => {
        if (change.type !== "added" || change.doc.metadata.hasPendingWrites || hubLoadedMessages.has(change.doc.id)) return;
        const message = normalizeChatMessage(change.doc.id, change.doc.data());
        if (message.ts >= notifySince) notifier?.onChatMessage(message);
      });
    }
    firstSnapshot = false;
    snap.docs.forEach((messageDoc) => {
      hubLoadedMessages.set(
        messageDoc.id,
        normalizeChatMessage(messageDoc.id, messageDoc.data())
      );
    });
    data.messages = [...hubLoadedMessages.values()].sort((a, b) => b.ts - a.ts);
    if (!hubOlderPageLoaded) {
      hubOlderCursor = snap.docs[snap.docs.length - 1] || null;
      hubHasMoreMessages = snap.docs.length === HUB_CHAT_PAGE_SIZE;
    }
    hubMessageSourceReady = true;
    renderHub();
    const communityPanelOpen = document.querySelector('[data-admin-panel="community"]').classList.contains("active");
    const hasAdminAccess = useFirebase
      ? isFirebaseAdmin()
      : sessionStorage.getItem("broski_admin") === "1";
    if (communityPanelOpen && hasAdminAccess) {
      const adminMessageMap = new Map(adminMessages.map((message) => [message.id, message]));
      data.messages.forEach((message) => adminMessageMap.set(message.id, message));
      adminMessages = [...adminMessageMap.values()];
      renderAdminMessages();
    }
    if (document.getElementById("hub").classList.contains("active")) {
      markHubTopicRead(hubReadTopic);
    }
  }, (error) => {
    console.error("Group Chat listener failed", error);
    const status = document.getElementById("hubPostStatus");
    if (status) status.textContent = "Group Chat could not sync. Check your connection and Firestore read rules.";
  });
}

function normalizeChatMessage(id, message) {
  return {
    id,
    name: message.name || "Unknown",
    text: message.text || "",
    topic: message.topic || "General",
    thumb: isJpegDataUrl(message.thumb) ? message.thumb : "",
    // Only local (no-Firebase) mode keeps the full picture on the message itself.
    image: isJpegDataUrl(message.image) ? message.image : "",
    replyTo: normalizeReplyTo(message.replyTo),
    admin: message.admin === true,
    reactions: normalizeReactions(message.reactions),
    ts: message.ts?.toMillis?.() || message.ts || Date.now()
  };
}

// Reactions under each chat message: who reacted is kept per kind as a list of account ids.
const CHAT_REACTIONS = [
  { key: "up", emoji: "👍", label: "Thumbs up" },
  { key: "funny", emoji: "😂", label: "Funny" }
];

function normalizeReactions(reactions) {
  const result = {};
  CHAT_REACTIONS.forEach(({ key }) => {
    const list = reactions?.[key];
    result[key] = Array.isArray(list) ? list.filter((id) => typeof id === "string") : [];
  });
  return result;
}

// A reply carries a short copy of the message it answers, so it shows even when that one isn't loaded.
const CHAT_REPLY_QUOTE_CHARS = 120;

function normalizeReplyTo(replyTo) {
  if (!replyTo || typeof replyTo.id !== "string" || typeof replyTo.name !== "string") return null;
  return { id: replyTo.id, name: replyTo.name, text: typeof replyTo.text === "string" ? replyTo.text : "" };
}

async function saveSettings() {
  syncActiveSeason();
  if (useFirebase) {
    await setDoc(
      doc(db, "league", "settings"),
      {
        leagueName: data.leagueName,
        liveryStudioUrl: data.liveryStudioUrl || "",
        seasonLabel: data.activeSeasonId ? data.seasonLabel : "",
        pointsScale: data.pointsScale,
        drops: data.drops,
        hubTopics: data.hubTopics,
        aboutSections: normalizeAboutSections(data.aboutSections),
        activeSeasonId: data.activeSeasonId
      },
      { merge: true }
    );
    await saveActiveSeason();
  } else saveLocal();
}

async function saveScheduleItem(item, season) {
  if (useFirebase) {
    const { id, ...rest } = item;
    await setDoc(doc(db, "schedule", id), rest, { merge: true });
  }
  await saveAdminSeason(season);
}

async function saveResults(roundId, entries, season) {
  season.results = season.results || {};
  season.results[roundId] = entries;
  if (useFirebase) await setDoc(doc(db, "results", roundId), { entries });
  await saveAdminSeason(season);
}

// Online, a vote belongs to the signed-in account (members and admins only); null for visitors.
// Offline (local data), a random id kept on this device.
function getVoterId() {
  if (useFirebase) return canUseSettings() ? authUser.uid : null;
  let voterId = localStorage.getItem("broski_poll_voter");
  if (!voterId) {
    const bytes = new Uint8Array(16);
    if (window.crypto?.getRandomValues) window.crypto.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    voterId = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    localStorage.setItem("broski_poll_voter", voterId);
  }
  return voterId;
}

// The daily message lives at dailyMessages/current. The extra messages and polls shown under it
// live in the same collection, each stored under its own id.
function applyDailyDocs(docs) {
  data.dailyMessage = null;
  data.dailyPosts = [];
  docs.forEach((d) => {
    const item = d.data();
    if (d.id === "current") data.dailyMessage = item;
    else if (item?.text) data.dailyPosts.push({ ...item, id: d.id });
  });
  data.dailyPosts.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}

function dailyItems() {
  return [data.dailyMessage, ...(data.dailyPosts || [])].filter((item) => item?.id && item.text);
}

function dailyPolls() {
  return dailyItems().filter((item) => item.isPoll);
}

function setPollVotes(pollId, votes) {
  data.dailyVotes = [...(data.dailyVotes || []).filter((vote) => vote.pollId !== pollId), ...votes];
}

async function loadDailyVotes(pollId) {
  if (!useFirebase) return;
  const snap = await getDocs(query(collection(db, "dailyPollVotes"), where("pollId", "==", pollId)));
  setPollVotes(pollId, snap.docs.map((d) => d.data()));
}

function listenDailyMessage() {
  if (unsubDailyMessage) unsubDailyMessage();
  const knownIds = new Set(dailyItems().map((item) => item.id));
  unsubDailyMessage = onSnapshot(collection(db, "dailyMessages"), (snap) => {
    applyDailyDocs(snap.docs);
    dailyItems().forEach((item) => {
      if (!knownIds.has(item.id) && !snap.metadata.hasPendingWrites) notifier?.onDailyMessage(item);
      knownIds.add(item.id);
    });
    const pollIds = new Set(dailyPolls().map((poll) => poll.id));
    unsubDailyVotes.forEach((unsub, pollId) => {
      if (pollIds.has(pollId)) return;
      unsub();
      unsubDailyVotes.delete(pollId);
    });
    data.dailyVotes = (data.dailyVotes || []).filter((vote) => pollIds.has(vote.pollId));
    pollIds.forEach((pollId) => {
      if (unsubDailyVotes.has(pollId)) return;
      const votesQuery = query(collection(db, "dailyPollVotes"), where("pollId", "==", pollId));
      unsubDailyVotes.set(pollId, onSnapshot(votesQuery, (votesSnap) => {
        setPollVotes(pollId, votesSnap.docs.map((d) => d.data()));
        renderDailyMessage();
        renderAdminDailyPosts();
        renderAdminDailyPollResults();
      }, (error) => {
        console.error("Daily poll listener failed", error);
        setStatusBanner("Daily poll could not be refreshed.");
      }));
    });
    renderDailyMessage();
    renderAdminDailyPosts();
    renderAdminDailyPollResults();
  }, (error) => {
    console.error("Daily message listener failed", error);
    setStatusBanner("Daily message could not be refreshed.");
  });
}

// Announces results the admin posts while the page is open, and pulls them in for everyone else.
function listenResults() {
  if (unsubResults) unsubResults();
  let firstSnapshot = true;
  let reloadTimer = null;
  unsubResults = onSnapshot(collection(db, "results"), (snap) => {
    if (firstSnapshot) {
      firstSnapshot = false;
      return;
    }
    let changed = false;
    snap.docChanges().forEach((change) => {
      if (change.type === "removed" || change.doc.metadata.hasPendingWrites) return;
      const entries = change.doc.data().entries || [];
      if (!entries.length) return;
      changed = true;
      const previous = data.results?.[change.doc.id] || [];
      notifier?.onResults({
        round: (data.schedule || []).find((race) => race.id === change.doc.id),
        winner: entries.find((row) => Number(row.position) === 1)?.name || "",
        updated: previous.length > 0
      });
    });
    // Admins already have their own edits; everyone else reloads to see the new standings.
    if (changed && !adminUser) {
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        loadFromFirestore().catch((error) => console.error("Could not reload results", error));
      }, 1500);
    }
  }, (error) => console.error("Results listener failed", error));
}

// Registered iRacing names, for @mentions. Refreshed at most every 5 minutes.
async function loadMemberNames(force = false) {
  if (!useFirebase || (!force && Date.now() - memberNamesLoadedAt < 300000)) return;
  memberNamesLoadedAt = Date.now();
  try {
    const snap = await getDocs(collection(db, "users"));
    notifier?.onMembers(
      snap.docs.map((d) => ({ uid: d.id, name: cleanIracingName(d.data().iracingName), createdAt: d.data().createdAt })),
      authUser?.uid
    );
    memberNames = snap.docs
      .map((d) => cleanIracingName(d.data().iracingName))
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
    renderHub();
  } catch (error) {
    memberNamesLoadedAt = 0;
    console.error("Could not load member names", error);
  }
}

// ---------- Driver Hub (member profiles) ----------
async function loadDriverProfiles(force = false) {
  if (!useFirebase || (!force && Date.now() - driverProfilesLoadedAt < 300000)) return;
  driverProfilesLoadedAt = Date.now();
  try {
    const [snap, photoSnap] = await Promise.all([
      getDocs(collection(db, "driverProfiles")),
      // Cards still show without the pictures.
      getDocs(collection(db, "driverPhotos")).catch((error) => {
        console.warn("Could not load driver pictures", error);
        return null;
      })
    ]);
    driverProfiles = snap.docs.map((d) => ({ ...d.data(), uid: d.id }));
    if (photoSnap) {
      driverPhotos = new Map(photoSnap.docs
        .filter((d) => isJpegDataUrl(d.data().dataUrl))
        .map((d) => [d.id, d.data().dataUrl]));
    }
    renderDrivers();
    renderDriverHub();
  } catch (error) {
    driverProfilesLoadedAt = 0;
    console.error("Could not load driver profiles", error);
  }
}

function profileForDriver(name) {
  const key = normalizeDriverName(name);
  return driverProfiles.find((profile) => normalizeDriverName(profile.iracingName) === key) || null;
}

function myDriverProfile() {
  return authUser ? driverProfiles.find((profile) => profile.uid === authUser.uid) || null : null;
}

// The driver's latest stats from uploaded results: this season first, then any earlier season.
function syncedDriverStats(name) {
  const key = normalizeDriverName(name);
  const current = computeStandings().find((d) => normalizeDriverName(d.name) === key);
  if (current?.irating != null) return current;
  const seasons = (data.seasons || [])
    .filter((season) => season.id !== data.activeSeasonId)
    .sort((a, b) => String(b.firstRaceDate || "").localeCompare(String(a.firstRaceDate || "")));
  for (const season of seasons) {
    const past = computeStandings(season).find((d) => normalizeDriverName(d.name) === key);
    if (past?.irating != null) return { ...(current || {}), irating: past.irating, iratingFromPast: true };
  }
  return current || null;
}

// ---------- Driver pictures ----------
const DRIVER_PHOTO_SIDE = 320;
const DRIVER_PHOTO_MAX_CHARS = 60_000;
const DRIVER_PHOTO_MAX_ZOOM = 4;
let photoCrop = null;
let photoViewUid = null;

function driverInitials(name) {
  const words = String(name || "").replace(/[^\p{L}\s]/gu, "").trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0][0], words.at(-1)[0]] : [(words[0] || "?")[0]];
  return letters.join("").toUpperCase();
}

function driverPhotoHtml(name, uid, interactive = true) {
  const photo = uid ? driverPhotos.get(uid) : null;
  if (!photo) return `<span class="driver-photo driver-photo-empty" aria-hidden="true">${escapeHtml(driverInitials(name))}</span>`;
  const image = `<img class="driver-photo" src="${photo}" alt="${interactive ? "" : escapeHtml(name)}" />`;
  return interactive
    ? `<button type="button" class="driver-photo-btn" data-photo-uid="${escapeHtml(uid)}" data-photo-name="${escapeHtml(name)}" aria-label="Open ${escapeHtml(name)}’s picture">${image}</button>`
    : image;
}

function renderHubPhoto() {
  if (!memberProfile || !authUser) return;
  const hasPhoto = driverPhotos.has(authUser.uid);
  document.getElementById("hubPhotoPreview").innerHTML = driverPhotoHtml(memberProfile.iracingName, authUser.uid, false);
  document.getElementById("hubPhotoPick").textContent = hasPhoto ? "Change picture" : "Add picture";
  document.getElementById("hubPhotoRemove").classList.toggle("hidden", !hasPhoto);
}

// Keeps the picture covering the whole square, however it's moved or zoomed.
function drawPhotoCrop() {
  if (!photoCrop) return;
  const { image, width, height } = photoCrop;
  const canvas = document.getElementById("photoCropCanvas");
  const side = canvas.width;
  const scale = (side / Math.min(width, height)) * photoCrop.zoom;
  const limitX = Math.max(0, (width * scale - side) / 2);
  const limitY = Math.max(0, (height * scale - side) / 2);
  photoCrop.x = Math.min(limitX, Math.max(-limitX, photoCrop.x));
  photoCrop.y = Math.min(limitY, Math.max(-limitY, photoCrop.y));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#161c27"; // Behind transparent PNGs: the card's own colour.
  ctx.fillRect(0, 0, side, side);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, (side - width * scale) / 2 + photoCrop.x, (side - height * scale) / 2 + photoCrop.y, width * scale, height * scale);
}

function setPhotoZoom(zoom) {
  if (!photoCrop) return;
  const next = Math.min(DRIVER_PHOTO_MAX_ZOOM, Math.max(1, zoom));
  // Zoom around the middle of the circle.
  photoCrop.x *= next / photoCrop.zoom;
  photoCrop.y *= next / photoCrop.zoom;
  photoCrop.zoom = next;
  document.getElementById("photoCropZoom").value = String(next);
  drawPhotoCrop();
}

async function openPhotoCrop(file) {
  const status = document.getElementById("hubPhotoStatus");
  status.textContent = "Opening picture…";
  try {
    // Some Android pickers hand over an empty type; decoding decides then.
    if (file.type && !file.type.startsWith("image/")) throw new Error("pick a picture file (JPEG, PNG or WebP).");
    const image = await decodeImageFile(file);
    photoCrop = {
      image,
      width: image.naturalWidth || image.width,
      height: image.naturalHeight || image.height,
      zoom: 1, x: 0, y: 0, pointers: new Map()
    };
    document.getElementById("photoCropZoom").value = "1";
    document.getElementById("photoCropStatus").textContent = "";
    drawPhotoCrop();
    document.getElementById("photoCropDialog").showModal();
    status.textContent = "";
  } catch (error) {
    console.error("Could not open the picture", error);
    status.textContent = `Could not open that picture: ${error instanceof Error ? error.message : String(error)}`;
  }
}

async function saveDriverPhoto() {
  if (!photoCrop || !useFirebase || !isMemberSignedIn()) return;
  const button = document.getElementById("photoCropSave");
  const status = document.getElementById("photoCropStatus");
  const uid = authUser.uid;
  button.disabled = true;
  status.textContent = "Saving…";
  try {
    const dataUrl = encodeDecodedImage(document.getElementById("photoCropCanvas"), DRIVER_PHOTO_SIDE, DRIVER_PHOTO_MAX_CHARS);
    await setDoc(doc(db, "driverPhotos", uid), { dataUrl, updatedAt: Date.now() });
    // The card finds the picture through the profile, so a member without one gets a blank profile.
    if (!myDriverProfile()) {
      const profile = { iracingName: memberProfile.iracingName, rival: RIVAL_NONE, updatedAt: Date.now() };
      const existing = await getDoc(doc(db, "driverProfiles", uid));
      if (!existing.exists()) await setDoc(doc(db, "driverProfiles", uid), profile);
      driverProfiles = [...driverProfiles, { ...(existing.exists() ? existing.data() : profile), uid }];
    }
    driverPhotos.set(uid, dataUrl);
    document.getElementById("photoCropDialog").close();
    document.getElementById("hubPhotoStatus").textContent = "Saved";
    renderHubPhoto();
    renderDrivers();
  } catch (error) {
    console.error("Could not save the driver picture", error);
    status.textContent = `Could not save your picture: ${friendlyAuthError(error)}`;
  } finally {
    button.disabled = false;
  }
}

async function removeDriverPhoto(uid) {
  await deleteDoc(doc(db, "driverPhotos", uid));
  driverPhotos.delete(uid);
  renderHubPhoto();
  renderDrivers();
}

function initDriverPhotos() {
  const input = document.getElementById("hubPhotoInput");
  const canvas = document.getElementById("photoCropCanvas");
  const cropDialog = document.getElementById("photoCropDialog");
  const viewDialog = document.getElementById("photoViewDialog");
  document.getElementById("hubPhotoPick").addEventListener("click", () => input.click());
  input.addEventListener("change", () => {
    const [file] = input.files;
    input.value = "";
    if (file) openPhotoCrop(file);
  });
  document.getElementById("hubPhotoRemove").addEventListener("click", async (event) => {
    if (!confirm("Remove your picture?")) return;
    const status = document.getElementById("hubPhotoStatus");
    event.target.disabled = true;
    try {
      await removeDriverPhoto(authUser.uid);
      status.textContent = "Removed";
    } catch (error) {
      console.error("Could not remove the driver picture", error);
      status.textContent = `Could not remove your picture: ${friendlyAuthError(error)}`;
    } finally {
      event.target.disabled = false;
    }
  });

  // One finger (or the mouse) moves the picture, two fingers zoom it.
  const spread = () => {
    const [a, b] = [...photoCrop.pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  canvas.addEventListener("pointerdown", (event) => {
    if (!photoCrop) return;
    canvas.setPointerCapture(event.pointerId);
    photoCrop.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  });
  canvas.addEventListener("pointermove", (event) => {
    const last = photoCrop?.pointers.get(event.pointerId);
    if (!last) return;
    const pinching = photoCrop.pointers.size === 2;
    const before = pinching ? spread() : 0;
    const ratio = canvas.width / canvas.getBoundingClientRect().width;
    const share = photoCrop.pointers.size;
    photoCrop.x += (event.clientX - last.x) * ratio / share;
    photoCrop.y += (event.clientY - last.y) * ratio / share;
    photoCrop.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pinching && before > 0) setPhotoZoom(photoCrop.zoom * spread() / before);
    else drawPhotoCrop();
  });
  ["pointerup", "pointercancel"].forEach((type) =>
    canvas.addEventListener(type, (event) => photoCrop?.pointers.delete(event.pointerId)));
  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    if (photoCrop) setPhotoZoom(photoCrop.zoom * Math.exp(-event.deltaY / 500));
  }, { passive: false });
  canvas.addEventListener("keydown", (event) => {
    const step = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] }[event.key];
    if (!step || !photoCrop) return;
    event.preventDefault();
    photoCrop.x += step[0];
    photoCrop.y += step[1];
    drawPhotoCrop();
  });
  document.getElementById("photoCropZoom").addEventListener("input", (event) => setPhotoZoom(Number(event.target.value)));
  document.getElementById("photoCropSave").addEventListener("click", saveDriverPhoto);
  document.getElementById("photoCropCancel").addEventListener("click", () => cropDialog.close());
  cropDialog.addEventListener("close", () => {
    photoCrop?.image.close?.();
    photoCrop = null;
  });

  document.getElementById("driversGrid").addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest(".driver-photo-btn") : null;
    const photo = button && driverPhotos.get(button.dataset.photoUid);
    if (!photo) return;
    photoViewUid = button.dataset.photoUid;
    document.getElementById("photoViewName").textContent = button.dataset.photoName;
    const image = document.getElementById("photoViewImg");
    image.src = photo;
    image.alt = button.dataset.photoName;
    document.getElementById("photoViewStatus").textContent = "";
    document.getElementById("photoViewRemove").classList.toggle("hidden", !(useFirebase && hasAdminAccess()));
    viewDialog.showModal();
  });
  document.getElementById("photoViewClose").addEventListener("click", () => viewDialog.close());
  viewDialog.addEventListener("click", (event) => {
    if (event.target === viewDialog) viewDialog.close();
  });
  document.getElementById("photoViewRemove").addEventListener("click", async (event) => {
    if (!photoViewUid || !confirm(`Remove ${document.getElementById("photoViewName").textContent}’s picture?`)) return;
    event.target.disabled = true;
    try {
      await removeDriverPhoto(photoViewUid);
      viewDialog.close();
    } catch (error) {
      console.error("Could not remove the driver picture", error);
      document.getElementById("photoViewStatus").textContent = `Could not remove it: ${friendlyAuthError(error)}`;
    } finally {
      event.target.disabled = false;
    }
  });
}
initDriverPhotos();

function fillDriverHubSelects() {
  const trackList = document.getElementById("hubTrackOptions");
  if (trackList && !trackList.options.length) {
    trackList.innerHTML = DRIVER_HUB_TRACK_SUGGESTIONS.map((name) => `<option value="${escapeHtml(name)}"></option>`).join("");
  }
  document.querySelectorAll("[data-hub-field]").forEach((select) => {
    if (select.options.length) return;
    const options = DRIVER_HUB_OPTIONS[select.dataset.hubField] || [];
    select.innerHTML = `<option value="">Choose…</option>${options
      .map((option) => `<option value="${escapeHtml(option)}">${escapeHtml(option)}</option>`)
      .join("")}`;
  });
}

function renderDriverHub() {
  const card = document.getElementById("driverHubCard");
  if (!card) return;
  const allowed = useFirebase && isMemberSignedIn();
  card.classList.toggle("hidden", !allowed);
  if (!allowed) return;
  fillDriverHubSelects();
  const name = memberProfile.iracingName;
  const stats = syncedDriverStats(name);
  const statItem = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;
  document.getElementById("driverHubSynced").innerHTML = `<p class="driver-hub-synced-title">Synced from race results · <strong>${escapeHtml(name)}</strong></p>
    <dl class="driver-hub-stats">
      ${statItem("iRating", stats?.irating == null ? "–" : stats.irating.toLocaleString())}
      ${statItem("Points", stats?.points ?? 0)}
      ${statItem("Wins", stats?.wins ?? 0)}
      ${statItem("Starts", stats?.starts ?? 0)}
    </dl>
    ${stats ? "" : `<p class="muted small">No results under this name yet. They'll appear here after your first uploaded race.</p>`}`;
  renderHubPhoto();
  // Don't overwrite what the member is typing.
  const form = document.getElementById("driverHubForm");
  if (form.dataset.dirty === "true") return;
  const profile = myDriverProfile() || {};
  document.getElementById("hubCarNumber").value = profile.carNumber || "";
  document.getElementById("hubHometown").value = profile.hometown || "";
  document.getElementById("hubTrack").value = profile.track || "";
  // Taglines saved while they could be 300 characters move into About you, so the next save fits.
  const { tagline, about } = splitTaglineAndAbout(profile);
  document.getElementById("hubTagline").value = tagline;
  document.getElementById("hubAbout").value = about;
  // Profiles saved before the None option have no rival field and stay on Automatic; new profiles start on None.
  fillRivalSelect(myDriverProfile() ? profile.rival || RIVAL_AUTO : RIVAL_NONE);
  updateAboutCount();
  form.querySelectorAll("[data-hub-field]").forEach((select) => {
    const value = profile[select.dataset.hubField] || "";
    select.value = [...select.options].some((option) => option.value === value) ? value : "";
  });
}

async function saveDriverHub(event) {
  event.preventDefault();
  const status = document.getElementById("driverHubStatus");
  const form = document.getElementById("driverHubForm");
  if (!useFirebase || !isMemberSignedIn()) {
    status.textContent = "Sign in with your member account to save a profile.";
    return;
  }
  const carNumber = document.getElementById("hubCarNumber").value.trim();
  if (carNumber && !/^[0-9]{1,3}$/.test(carNumber)) {
    status.textContent = "Car number must be 1 to 3 digits.";
    return;
  }
  const profile = {
    iracingName: memberProfile.iracingName,
    carNumber,
    hometown: document.getElementById("hubHometown").value.trim().slice(0, DRIVER_HUB_TEXT_LIMITS.hometown),
    track: document.getElementById("hubTrack").value.trim().slice(0, DRIVER_HUB_TEXT_LIMITS.track),
    tagline: document.getElementById("hubTagline").value.trim().slice(0, DRIVER_HUB_TEXT_LIMITS.tagline),
    about: document.getElementById("hubAbout").value.trim().slice(0, DRIVER_HUB_TEXT_LIMITS.about),
    updatedAt: Date.now()
  };
  form.querySelectorAll("[data-hub-field]").forEach((select) => {
    const field = select.dataset.hubField;
    profile[field] = DRIVER_HUB_OPTIONS[field].includes(select.value) ? select.value : "";
  });
  // Always stored, so None and Automatic stay as chosen.
  const rival = cleanIracingName(document.getElementById("hubRival").value).slice(0, 40);
  profile.rival = rival && !sameDriver(rival, memberProfile.iracingName) ? rival : RIVAL_NONE;
  const button = document.getElementById("driverHubSave");
  button.disabled = true;
  status.textContent = "Saving…";
  try {
    await setDoc(doc(db, "driverProfiles", authUser.uid), profile);
    driverProfiles = [...driverProfiles.filter((p) => p.uid !== authUser.uid), { ...profile, uid: authUser.uid }];
    form.dataset.dirty = "false";
    status.textContent = "Saved. Your card in the Drivers tab is updated.";
    renderDrivers();
  } catch (error) {
    console.error("Could not save driver profile", error);
    status.textContent = `Could not save your profile: ${friendlyAuthError(error)}`;
  } finally {
    button.disabled = false;
  }
}

function fillRivalSelect(current = "") {
  const select = document.getElementById("hubRival");
  if (!select) return;
  const me = memberProfile?.iracingName;
  const names = allDriverNames().filter((name) => !sameDriver(name, me));
  const picked = cleanIracingName(current);
  const special = picked === RIVAL_AUTO || picked === RIVAL_NONE;
  if (picked && !special && !names.some((name) => sameDriver(name, picked))) names.push(picked);
  select.innerHTML = `<option value="${RIVAL_NONE}"${picked === RIVAL_AUTO ? "" : " selected"}>None</option><option value="${RIVAL_AUTO}"${picked === RIVAL_AUTO ? " selected" : ""}>Automatic</option>${names
    .map((name) => `<option value="${escapeHtml(name)}"${sameDriver(name, picked) ? " selected" : ""}>${escapeHtml(name)}</option>`)
    .join("")}`;
}

function updateAboutCount() {
  const input = document.getElementById("hubAbout");
  const count = document.getElementById("hubAboutCount");
  if (input && count) count.textContent = `${input.value.length} / ${DRIVER_HUB_TEXT_LIMITS.about}`;
}

// A tagline over the short limit (saved when taglines could be longer) is treated as About you.
function splitTaglineAndAbout(profile) {
  const tagline = String(profile?.tagline || "").trim();
  const about = String(profile?.about || "").trim();
  if (tagline.length <= DRIVER_HUB_TEXT_LIMITS.tagline) return { tagline, about };
  return { tagline: "", about: about || tagline };
}

function renderDriverTagline(profile) {
  const { tagline } = splitTaglineAndAbout(profile);
  return tagline ? `<p class="driver-tagline">“${escapeHtml(tagline)}”</p>` : "";
}

function renderDriverAbout(profile) {
  const { about } = splitTaglineAndAbout(profile);
  if (!about) return "";
  return `<div class="driver-about">
      <span class="driver-about-label">About</span>
      <p>${escapeHtml(about)}</p>
    </div>`;
}

// Profile details and About sit in a closed Bio dropdown, so cards stay short.
function renderDriverBio(profile) {
  const body = renderDriverProfileMarkup(profile) + renderDriverAbout(profile);
  if (!body) return "";
  return `<details class="driver-bio">
      <summary>Bio</summary>
      ${body}
    </details>`;
}

// ---------- Rivalries ----------
// Automatic rival: among drivers still racing (raced in one of the last 2 rounds), the one this
// driver finished closest to across at least 2 shared races this season. Early in a season it
// falls back to last season's rival (if they're racing this season), then the closest in points.
// Members choose in the Driver Hub: None (RIVAL_NONE, the default for new profiles), Automatic
// (RIVAL_AUTO) or a driver (their iRacing name). No rival field (older profiles, or no profile)
// means Automatic. Only the member can set their own rival.
const RIVAL_MIN_SHARED_RACES = 2;
const RIVAL_AUTO = "*auto";
const RIVAL_NONE = "*none";
let rivalStandingsCache = new WeakMap();
let rivalView = null;

function sameDriver(a, b) {
  return !!a && !!b && normalizeDriverName(a) === normalizeDriverName(b);
}

function rivalStandings(season) {
  if (!rivalStandingsCache.has(season)) rivalStandingsCache.set(season, computeStandings(season));
  return rivalStandingsCache.get(season);
}

// The current season is the live data; earlier seasons come newest first.
function pastSeasons() {
  return (data.seasons || [])
    .filter((season) => season.id !== data.activeSeasonId)
    .sort((a, b) => String(b.firstRaceDate || "").localeCompare(String(a.firstRaceDate || "")));
}

// ---------- Season awards ----------
const AWARD_ICONS = {
  champion: `<path d="M8 4h8v5a4 4 0 0 1-8 0zM8 5H5c0 3 1 4.5 3.5 5M16 5h3c0 3-1 4.5-3.5 5M12 13v7M8.5 20h7"/>`,
  charger: `<path d="M5 12l7-6 7 6M5 19l7-6 7 6"/>`
};
const AWARDS_SHOWN = 2;
let openAwardView = null;

// Every award from finished seasons, newest season first. The current season uses its live data.
function allAwards() {
  return seasonsOldestFirst().reverse().flatMap((season) => seasonAwards(
    season.id === data.activeSeasonId
      ? { ...season, schedule: data.schedule, results: data.results, cars: data.cars, pointsScale: data.pointsScale, drops: data.drops }
      : season,
    computeStandings
  ));
}

function awardLineHtml(award, label = award.seasonLabel) {
  return `<button type="button" class="award-line ${award.type}" data-award-season="${escapeHtml(award.seasonId)}" data-award-type="${award.type}" data-award-name="${escapeHtml(award.name)}">
      <svg viewBox="0 0 24 24" aria-hidden="true">${AWARD_ICONS[award.type]}</svg>
      <span class="award-line-text"><strong>${AWARD_TYPES[award.type].short}</strong> · ${escapeHtml(label)}</span>
      <span class="award-line-arrow" aria-hidden="true">›</span>
    </button>`;
}

// The newest awards show on the card; the rest sit in a closed dropdown so cards stay short.
function renderDriverAwards(name, awards) {
  const lines = awards.filter((award) => sameDriver(award.name, name)).map((award) => awardLineHtml(award));
  if (!lines.length) return "";
  const more = lines.slice(AWARDS_SHOWN);
  return `<div class="driver-awards">
      ${lines.slice(0, AWARDS_SHOWN).join("")}
      ${more.length ? `<details class="driver-bio"><summary>${plural(more.length, "more award")}</summary><div class="driver-awards">${more.join("")}</div></details>` : ""}
    </div>`;
}

async function openAward(award) {
  openAwardView = award;
  const title = `${AWARD_TYPES[award.type].title} · ${award.seasonLabel}`;
  const canvas = document.createElement("canvas");
  canvas.className = "award-canvas";
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", `${title}, presented to ${award.name}. Signed by Guy Blais and Real Blais, league owners.`);
  document.getElementById("awardTitle").textContent = title;
  document.getElementById("awardStatus").textContent = "";
  document.getElementById("awardFrame").replaceChildren(canvas);
  const saveButton = document.getElementById("awardSaveBtn");
  saveButton.disabled = true;
  const dialog = document.getElementById("awardDialog");
  if (!dialog.open) dialog.showModal();
  try {
    await drawAward(canvas, award, data.leagueName || defaultData.leagueName);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (openAwardView !== award || !blob) return;
    // Ready before the tap: phones only open the share menu straight from one.
    const fileName = `${award.name} ${title}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    award.file = new File([blob], `${fileName}.png`, { type: "image/png" });
    saveButton.disabled = false;
  } catch (error) {
    console.error("Could not draw the award", error);
    if (openAwardView === award) document.getElementById("awardStatus").textContent = "Couldn’t open this award. Try again.";
  }
}

document.addEventListener("click", (event) => {
  const line = event.target instanceof Element ? event.target.closest(".award-line") : null;
  if (!line) return;
  const award = allAwards().find((item) => item.seasonId === line.dataset.awardSeason
    && item.type === line.dataset.awardType && item.name === line.dataset.awardName);
  if (award) openAward(award);
});
document.getElementById("awardClose").addEventListener("click", () => document.getElementById("awardDialog").close());
document.getElementById("awardDialog").addEventListener("click", (event) => {
  if (event.target === event.currentTarget) event.currentTarget.close();
});
document.getElementById("awardDialog").addEventListener("close", () => {
  openAwardView = null;
  document.getElementById("awardFrame").replaceChildren();
});
document.getElementById("awardSaveBtn").addEventListener("click", async () => {
  const file = openAwardView?.file;
  if (!file) return;
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (error) {
      if (error?.name === "AbortError") return;
      console.error("The share menu didn't open; downloading the award instead", error);
    }
  }
  downloadFile(file);
  document.getElementById("awardStatus").textContent = "Saved";
});

// Each round that has results, in round order, as its rows.
function seasonRaces(season) {
  return (season.schedule || [])
    .slice()
    .sort((a, b) => Number(a.round) - Number(b.round))
    .map((round) => season.results?.[round.id])
    .filter((rows) => Array.isArray(rows) && rows.length);
}

function finishOf(rows, name) {
  const row = rows.find((r) => sameDriver(r.name, name));
  const position = Number(row?.position);
  return row && Number.isFinite(position) && position > 0 ? { row, position } : null;
}

// Drivers who raced in one of the season's last 2 rounds, or null when fewer than 2 rounds have run.
function activeDriverKeys(season) {
  const races = seasonRaces(season);
  if (races.length < 2) return null;
  return new Set(races.slice(-2).flat().map((r) => normalizeDriverName(r.name)));
}

function isDriverActive(name, season = data) {
  const active = activeDriverKeys(season);
  return !active || active.has(normalizeDriverName(name));
}

function headToHead(a, b, seasons) {
  const h2h = { shared: 0, aAhead: 0, bAhead: 0, gapSum: 0, aBestLap: null, bBestLap: null };
  seasons.forEach((season) => seasonRaces(season).forEach((rows) => {
    const fa = finishOf(rows, a);
    const fb = finishOf(rows, b);
    if (!fa || !fb) return;
    h2h.shared += 1;
    if (fa.position < fb.position) h2h.aAhead += 1;
    else if (fb.position < fa.position) h2h.bAhead += 1;
    h2h.gapSum += Math.abs(fa.position - fb.position);
    const lapA = Number(fa.row.bestLapTime);
    const lapB = Number(fb.row.bestLapTime);
    if (lapA > 0 && (h2h.aBestLap == null || lapA < h2h.aBestLap)) h2h.aBestLap = lapA;
    if (lapB > 0 && (h2h.bBestLap == null || lapB < h2h.bBestLap)) h2h.bBestLap = lapB;
  }));
  return h2h;
}

// The driver this one finished closest to over at least 2 shared races in a season.
function closestRacer(name, season, onlyActive) {
  const active = onlyActive ? activeDriverKeys(season) : null;
  const others = new Map();
  seasonRaces(season).forEach((rows) => {
    const mine = finishOf(rows, name);
    if (!mine) return;
    rows.forEach((row) => {
      if (sameDriver(row.name, name)) return;
      const theirs = finishOf(rows, row.name);
      if (!theirs) return;
      const key = normalizeDriverName(row.name);
      const entry = others.get(key) || { name: row.name, shared: 0, gapSum: 0 };
      entry.shared += 1;
      entry.gapSum += Math.abs(mine.position - theirs.position);
      others.set(key, entry);
    });
  });
  const standings = rivalStandings(season);
  const pointsOf = (n) => standings.find((d) => sameDriver(d.name, n))?.points ?? 0;
  const myPoints = pointsOf(name);
  return [...others.entries()]
    .filter(([key, entry]) => entry.shared >= RIVAL_MIN_SHARED_RACES && (!active || active.has(key)))
    .map(([, entry]) => ({ ...entry, avgGap: entry.gapSum / entry.shared, pointsGap: Math.abs(pointsOf(entry.name) - myPoints) }))
    .sort((x, y) => x.avgGap - y.avgGap || x.pointsGap - y.pointsGap || x.name.localeCompare(y.name))[0] || null;
}

function autoRival(name) {
  const close = closestRacer(name, data, true);
  if (close) {
    return {
      name: close.name,
      reason: "race",
      detail: `Finished ${close.avgGap.toFixed(1)} places apart on average over ${close.shared} races this season`
    };
  }
  const standings = rivalStandings(data);
  const racingNow = (n) => standings.some((d) => sameDriver(d.name, n));
  const lastSeason = pastSeasons().find((season) => seasonRaces(season).length);
  const previous = lastSeason ? closestRacer(name, lastSeason, false) : null;
  if (previous && racingNow(previous.name)) {
    return { name: previous.name, reason: "last", detail: "Last season's rival" };
  }
  const me = standings.find((d) => sameDriver(d.name, name));
  if (!me) return null;
  const nearest = standings
    .filter((d) => !sameDriver(d.name, name) && isDriverActive(d.name))
    .map((d) => ({ name: d.name, gap: Math.abs(d.points - me.points) }))
    .sort((x, y) => x.gap - y.gap || x.name.localeCompare(y.name))[0];
  return nearest ? { name: nearest.name, reason: "points", detail: "Closest in points this season" } : null;
}

// A picked rival wins; None hides the rival; anything else gets the automatic one.
function rivalFor(name, profile) {
  const picked = cleanIracingName(profile?.rival);
  if (picked === RIVAL_NONE) return null;
  if (picked && picked !== RIVAL_AUTO && !sameDriver(picked, name)) {
    const inactive = !isDriverActive(picked) || (seasonRaces(data).length >= 2 && !rivalStandings(data).some((d) => sameDriver(d.name, picked)));
    return { name: picked, reason: "picked", detail: `Picked by ${name}`, inactive };
  }
  return autoRival(name);
}

function isMutualRival(name, rivalName) {
  const theirs = profileForDriver(rivalName);
  return !!theirs?.rival && sameDriver(theirs.rival, name);
}

function renderRivalLine(name, profile) {
  const rival = rivalFor(name, profile);
  if (!rival) return "";
  const h2h = headToHead(name, rival.name, [data]);
  const record = h2h.shared ? ` · ${h2h.aAhead}–${h2h.bAhead}` : "";
  const mutual = rival.reason === "picked" && isMutualRival(name, rival.name);
  const tag = mutual
    ? `<span class="rival-tag mutual">Mutual 🔥</span>`
    : rival.reason === "picked" ? `<span class="rival-tag">picked</span>` : "";
  return `<button type="button" class="rival-line" data-rival-a="${escapeHtml(name)}" data-rival-b="${escapeHtml(rival.name)}" title="${escapeHtml(rival.detail)}">
      <span class="rival-line-text">⚔️ Rival: <strong>${escapeHtml(rival.name)}</strong>${record}${rival.inactive ? ` <span class="rival-inactive">(not racing lately)</span>` : ""}</span>
      ${tag}<span class="rival-line-arrow" aria-hidden="true">›</span>
    </button>`;
}

// Every driver name the league knows: results from all seasons plus member profiles.
function allDriverNames() {
  const names = new Map();
  const add = (name) => {
    const clean = cleanIracingName(name);
    if (clean && !names.has(normalizeDriverName(clean))) names.set(normalizeDriverName(clean), clean);
  };
  [data, ...pastSeasons()].forEach((season) => seasonRaces(season).forEach((rows) => rows.forEach((r) => add(r.name))));
  driverProfiles.forEach((p) => add(p.iracingName));
  memberNames.forEach(add);
  return [...names.values()].sort((a, b) => a.localeCompare(b));
}

function driverAggregate(name, seasons) {
  const agg = { starts: 0, wins: 0, podiums: 0, best: null, finishSum: 0, incSum: 0, incCount: 0, gainSum: 0, gainCount: 0, points: 0 };
  seasons.forEach((season) => {
    agg.points += rivalStandings(season).find((d) => sameDriver(d.name, name))?.points ?? 0;
    seasonRaces(season).forEach((rows) => {
      const finish = finishOf(rows, name);
      if (!finish) return;
      agg.starts += 1;
      agg.finishSum += finish.position;
      if (finish.position === 1) agg.wins += 1;
      if (finish.position <= 3) agg.podiums += 1;
      if (agg.best == null || finish.position < agg.best) agg.best = finish.position;
      const inc = Number(finish.row.incidents);
      if (finish.row.incidents != null && Number.isFinite(inc)) { agg.incSum += inc; agg.incCount += 1; }
      const gain = Number(finish.row.positionsGained);
      if (finish.row.positionsGained != null && Number.isFinite(gain)) { agg.gainSum += gain; agg.gainCount += 1; }
    });
  });
  return {
    ...agg,
    avgFinish: agg.starts ? agg.finishSum / agg.starts : null,
    avgInc: agg.incCount ? agg.incSum / agg.incCount : null,
    avgGain: agg.gainCount ? agg.gainSum / agg.gainCount : null,
    irating: syncedDriverStats(name)?.irating ?? null
  };
}

function openRivalry(a, b) {
  rivalView = { a, b, scope: "season" };
  renderRivalry();
  const dialog = document.getElementById("rivalDialog");
  if (!dialog.open) dialog.showModal();
}

function renderRivalry() {
  if (!rivalView) return;
  rivalStandingsCache = new WeakMap();
  const { a, b, scope } = rivalView;
  const seasons = scope === "all" ? [data, ...pastSeasons()] : [data];
  const h2h = b ? headToHead(a, b, seasons) : null;
  const sa = driverAggregate(a, seasons);
  const sb = b ? driverAggregate(b, seasons) : null;
  document.getElementById("rivalTitle").innerHTML = `${escapeHtml(a)} <span class="muted">vs</span> ${b ? escapeHtml(b) : "…"}`;
  document.querySelectorAll("[data-rival-scope]").forEach((button) => {
    button.classList.toggle("active", button.dataset.rivalScope === scope);
    button.setAttribute("aria-pressed", String(button.dataset.rivalScope === scope));
  });
  // Only you can switch who your own card is compared with; others' cards stay on their rival.
  const select = document.getElementById("rivalCompare");
  select.closest(".rival-compare").hidden = !isMyDriverName(a);
  select.innerHTML = allDriverNames()
    .filter((name) => !sameDriver(name, a))
    .map((name) => `<option value="${escapeHtml(name)}"${sameDriver(name, b) ? " selected" : ""}>${escapeHtml(name)}</option>`)
    .join("");
  const rival = rivalFor(a, profileForDriver(a));
  const why = rival && sameDriver(rival.name, b)
    ? `${rival.reason === "picked" && isMutualRival(a, b) ? "Mutual rivals 🔥 · " : ""}${rival.detail}`
    : "";
  document.getElementById("rivalReason").textContent = why;
  const body = document.getElementById("rivalBody");
  if (!b || !sb) {
    body.innerHTML = `<p class="muted">Pick a driver to compare with.</p>`;
    return;
  }
  const fmt = {
    int: (v) => (v == null ? "–" : String(v)),
    pos: (v) => (v == null ? "–" : `P${Number.isInteger(v) ? v : v.toFixed(1)}`),
    dec: (v) => (v == null ? "–" : v.toFixed(1)),
    gain: (v) => (v == null ? "–" : `${v > 0 ? "+" : ""}${v.toFixed(1)}`),
    lap: (v) => (v == null ? "–" : formatLapTime(v)),
    rating: (v) => (v == null ? "–" : v.toLocaleString())
  };
  const rows = [
    ["Points", sa.points, sb.points, "high", fmt.int],
    ["Wins", sa.wins, sb.wins, "high", fmt.int],
    ["Podiums", sa.podiums, sb.podiums, "high", fmt.int],
    ["Starts", sa.starts, sb.starts, "", fmt.int],
    ["Avg finish", sa.avgFinish, sb.avgFinish, "low", fmt.pos],
    ["Best finish", sa.best, sb.best, "low", fmt.pos],
    ["Avg incidents", sa.avgInc, sb.avgInc, "low", fmt.dec],
    ["Avg places gained", sa.avgGain, sb.avgGain, "high", fmt.gain],
    ["Best lap (shared races)", h2h.aBestLap, h2h.bBestLap, "low", fmt.lap],
    ["iRating", sa.irating, sb.irating, "high", fmt.rating]
  ];
  const better = (x, y, dir) => {
    if (!dir || x == null || y == null || x === y) return [false, false];
    return dir === "high" ? [x > y, y > x] : [x < y, y < x];
  };
  const scopeLabel = scope === "all" ? "all time" : "this season";
  body.innerHTML = `<div class="rival-h2h">
      <div class="rival-h2h-side"><span class="rival-h2h-name">${escapeHtml(a)}</span><strong class="${h2h.aAhead > h2h.bAhead ? "lead" : ""}">${h2h.aAhead}</strong></div>
      <span class="rival-h2h-dash">–</span>
      <div class="rival-h2h-side"><strong class="${h2h.bAhead > h2h.aAhead ? "lead" : ""}">${h2h.bAhead}</strong><span class="rival-h2h-name">${escapeHtml(b)}</span></div>
    </div>
    <p class="muted small rival-h2h-note">${h2h.shared ? `Head-to-head over ${h2h.shared} shared race${h2h.shared === 1 ? "" : "s"} ${scopeLabel}` : `No shared races ${scopeLabel} yet`}</p>
    <table class="rival-table">
      <thead><tr><th></th><th>${escapeHtml(a)}</th><th>${escapeHtml(b)}</th></tr></thead>
      <tbody>${rows.map(([label, x, y, dir, f]) => {
        const [bx, by] = better(x, y, dir);
        return `<tr><th scope="row">${label}</th><td class="${bx ? "better" : ""}">${f(x)}</td><td class="${by ? "better" : ""}">${f(y)}</td></tr>`;
      }).join("")}</tbody>
    </table>`;
}

document.addEventListener("click", (event) => {
  const line = event.target instanceof Element ? event.target.closest(".rival-line") : null;
  if (line) openRivalry(line.dataset.rivalA, line.dataset.rivalB);
});

function renderDriverProfileMarkup(profile) {
  if (!profile) return "";
  const lines = Object.entries(DRIVER_HUB_LABELS)
    .filter(([field]) => profile[field])
    .map(([field, label]) => `<div class="stat-line"><span>${label}</span><span>${escapeHtml(profile[field])}</span></div>`)
    .join("");
  if (!lines) return "";
  return `<div class="driver-card-profile">${lines}</div>`;
}

// ---------- Next race RSVP ----------

function getUpcomingRace() {
  return data.schedule
    .filter((s) => s.status === "upcoming")
    .sort((a, b) => (a.startAt || a.date).localeCompare(b.startAt || b.date))[0] || null;
}

function raceRsvpKey(race) {
  if (!race?.id) return null;
  return `${data.activeSeasonId || "season"}__${race.id}`.replace(/[/_]+/g, "-").slice(0, 120);
}

function listenRaceRsvps(race) {
  const key = useFirebase ? raceRsvpKey(race) : null;
  if (key === rsvpRaceKey) return;
  if (unsubRsvps) unsubRsvps();
  unsubRsvps = null;
  rsvpRaceKey = key;
  raceRsvps = [];
  rsvpPending = null;
  if (!key) return;
  unsubRsvps = onSnapshot(query(collection(db, "raceRsvps"), where("raceId", "==", key)), (snap) => {
    if (key !== rsvpRaceKey) return;
    raceRsvps = snap.docs.map((d) => d.data());
    renderRaceRsvp();
  }, (error) => {
    console.error("RSVP listener failed", error);
  });
}

function myRsvpChoice() {
  if (!authUser) return null;
  return raceRsvps.find((rsvp) => rsvp.uid === authUser.uid)?.choice || null;
}

function renderRaceRsvp() {
  const box = document.getElementById("raceRsvp");
  if (!box) return;
  if (!useFirebase || !rsvpRaceKey) {
    box.classList.add("hidden");
    return;
  }
  box.classList.remove("hidden");
  const canRsvp = isMemberSignedIn();
  const mine = canRsvp ? myRsvpChoice() : null;
  if (!canRsvp || rsvpPending === mine) rsvpPending = null;
  const counts = RSVP_CHOICES.map((choice) => ({
    ...choice,
    names: raceRsvps
      .filter((rsvp) => rsvp.choice === choice.id)
      .map((rsvp) => rsvp.name)
      .sort((a, b) => a.localeCompare(b))
  }));
  // Saved choice: full highlight. A first tap on another option: half highlight until tapped again.
  const buttons = counts.map((choice) => {
    const state = mine === choice.id ? " chosen" : rsvpPending === choice.id ? " pending" : "";
    const title = rsvpPending === choice.id ? `${choice.label}: tap again to confirm` : choice.label;
    return `<button type="button" class="rsvp-btn rsvp-${choice.id}${state}" data-rsvp="${choice.id}" aria-pressed="${mine === choice.id}" title="${escapeHtml(title)}" aria-label="${escapeHtml(`${choice.label}, ${choice.names.length}`)}"${!canRsvp || rsvpSaving ? " disabled" : ""}>
        <span class="rsvp-btn-label">${choice.short}</span>
        <span class="rsvp-btn-count">${choice.names.length}</span>
      </button>`;
  }).join("");
  const who = counts.some((choice) => choice.names.length)
    ? `<details class="rsvp-who"${rsvpWhoOpen ? " open" : ""}><summary>See who</summary>${counts
      .filter((choice) => choice.names.length)
      .map((choice) => `<p><span class="rsvp-who-label rsvp-${choice.id}">${choice.short}:</span> ${choice.names.map(escapeHtml).join(", ")}</p>`)
      .join("")}</details>`
    : "";
  box.innerHTML = `<div class="rsvp-buttons">${buttons}</div>
    ${who}
    ${canRsvp ? "" : `<p class="muted small rsvp-signin">Sign in with your member account to RSVP.</p>`}`;
}

async function setRaceRsvp(choice) {
  if (!useFirebase || !isMemberSignedIn() || !rsvpRaceKey || rsvpSaving) return;
  if (!RSVP_CHOICES.some((item) => item.id === choice)) return;
  const mine = myRsvpChoice();
  // Tapping your saved answer cancels a pending change.
  if (mine === choice) {
    rsvpPending = null;
    renderRaceRsvp();
    return;
  }
  // A first answer saves right away. Changing an answer takes two taps: the first only marks it.
  if (mine && rsvpPending !== choice) {
    rsvpPending = choice;
    renderRaceRsvp();
    return;
  }
  const rsvp = { raceId: rsvpRaceKey, uid: authUser.uid, name: memberProfile.iracingName, choice, ts: Date.now() };
  const previous = raceRsvps;
  raceRsvps = [...raceRsvps.filter((item) => item.uid !== authUser.uid), rsvp];
  rsvpPending = null;
  rsvpSaving = true;
  renderRaceRsvp();
  try {
    await setDoc(doc(db, "raceRsvps", `${rsvpRaceKey}_${authUser.uid}`), rsvp);
  } catch (error) {
    console.error("Could not save RSVP", error);
    raceRsvps = previous;
    setStatusBanner(`Could not save your RSVP: ${friendlyAuthError(error)}`);
  } finally {
    rsvpSaving = false;
    renderRaceRsvp();
  }
}

document.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;
  const choiceButton = event.target.closest("[data-rsvp]");
  if (choiceButton) setRaceRsvp(choiceButton.dataset.rsvp);
});

// Keep "See who" open or closed across live updates.
document.addEventListener("toggle", (event) => {
  if (event.target instanceof Element && event.target.matches(".rsvp-who")) rsvpWhoOpen = event.target.open;
}, true);

// @everyone is only highlighted in admins' messages, where it notifies every member.
function mentionableNames(message = null) {
  const names = new Set([ADMIN_MENTION, ...memberNames]);
  if (message?.admin) names.add(EVERYONE_MENTION);
  if (memberProfile?.iracingName) names.add(memberProfile.iracingName);
  return [...names];
}

function isMentionOfMe(name) {
  if (name.toLowerCase() === ADMIN_MENTION) return hasAdminAccess();
  if (name.toLowerCase() === EVERYONE_MENTION) return isMemberSignedIn() || hasAdminAccess();
  return isMyDriverName(name);
}

function mentionsMe(message) {
  const text = message.text || "";
  return mentionsName(text, memberProfile?.iracingName)
    || (hasAdminAccess() && mentionsAdmins(text))
    || ((isMemberSignedIn() || hasAdminAccess()) && mentionsEveryone(message));
}

function renderMessageBody(message) {
  return splitMentions(message.text, mentionableNames(message))
    .map((part) => (part.mention
      ? `<span class="mention${isMentionOfMe(part.mention) ? " mention-me" : ""}">${escapeHtml(part.text)}</span>`
      : escapeHtml(part.text)))
    .join("");
}

async function saveDailyMessage(message) {
  const previousId = data.dailyMessage?.id;
  data.dailyMessage = message;
  data.dailyVotes = data.dailyVotes.filter((vote) => vote.pollId !== previousId);
  if (useFirebase) {
    await setDoc(doc(db, "dailyMessages", "current"), message);
  } else {
    saveLocal();
    renderDailyMessage();
  }
}

async function clearDailyMessage() {
  const previousId = data.dailyMessage?.id;
  data.dailyMessage = null;
  data.dailyVotes = data.dailyVotes.filter((vote) => vote.pollId !== previousId);
  if (useFirebase) {
    await deleteDoc(doc(db, "dailyMessages", "current"));
  } else {
    saveLocal();
    renderDailyMessage();
  }
}

async function addDailyPost(post) {
  if (useFirebase) {
    await setDoc(doc(db, "dailyMessages", post.id), post);
  } else {
    data.dailyPosts.push(post);
    saveLocal();
    renderDailyMessage();
    renderAdminDailyPosts();
  }
}

async function updateDailyPost(postId, changes) {
  const post = data.dailyPosts.find((item) => item.id === postId);
  if (!post) throw new Error("It no longer exists.");
  const updated = { ...post, ...changes, updatedAt: Date.now() };
  if (useFirebase) {
    await setDoc(doc(db, "dailyMessages", postId), updated);
  } else {
    Object.assign(post, updated);
    saveLocal();
    renderDailyMessage();
    renderAdminDailyPosts();
  }
}

// Final counts for a poll: the frozen ones once results are posted, otherwise the live votes.
function pollTally(poll) {
  const options = poll.options || [];
  if (poll.results) {
    const counts = options.map((_, index) => Number(poll.results.counts?.[index]) || 0);
    return { counts, total: counts.reduce((sum, count) => sum + count, 0) };
  }
  const votes = (data.dailyVotes || []).filter((vote) => vote.pollId === poll.id && vote.optionIndex < options.length);
  const counts = options.map((_, index) => votes.filter((vote) => vote.optionIndex === index).length);
  return { counts, total: votes.length };
}

// One line saying how a poll ended, e.g. "Monza won with 60% (6 of 10 votes)."
function pollResultSummary(poll, { counts, total }) {
  if (!total) return "No votes were cast.";
  const top = Math.max(...counts);
  const winners = (poll.options || []).filter((_, index) => counts[index] === top);
  const votesText = `${total} ${total === 1 ? "vote" : "votes"}`;
  const percent = Math.round((top / total) * 100);
  if (winners.length > 1) {
    return `It's a tie between ${winners.join(" and ")} at ${percent}% each (${votesText} in total).`;
  }
  return `${winners[0]} won with ${percent}% (${top} of ${votesText}).`;
}

// Freezes the current counts on the poll and shows them on the home page; null reopens voting.
async function setPollResults(pollId, results) {
  const isCurrent = data.dailyMessage?.id === pollId;
  const poll = isCurrent ? data.dailyMessage : data.dailyPosts.find((item) => item.id === pollId);
  if (!poll?.isPoll) throw new Error("That poll no longer exists.");
  const { results: _old, ...rest } = poll;
  const updated = { ...rest, ...(results ? { results } : {}), updatedAt: Date.now() };
  if (useFirebase) {
    await setDoc(doc(db, "dailyMessages", isCurrent ? "current" : pollId), updated);
  } else {
    if (isCurrent) data.dailyMessage = updated;
    else data.dailyPosts = data.dailyPosts.map((item) => (item.id === pollId ? updated : item));
    saveLocal();
    renderDailyMessage();
    renderAdminDailyPosts();
    renderAdminDailyPollResults();
  }
}

async function confirmAndPostPollResults(poll) {
  const tally = pollTally(poll);
  const lines = (poll.options || []).map((option, index) => `• ${option}: ${tally.counts[index]}`);
  const summary = pollResultSummary(poll, tally);
  if (!confirm(`Post the results of "${poll.text}" on the home page and close voting?\n\n${lines.join("\n")}\n\n${summary}`)) return;
  await setPollResults(poll.id, { counts: tally.counts, postedAt: Date.now() });
}

async function deleteDailyPost(postId) {
  if (useFirebase) {
    await deleteDoc(doc(db, "dailyMessages", postId));
  } else {
    data.dailyPosts = data.dailyPosts.filter((post) => post.id !== postId);
    data.dailyVotes = data.dailyVotes.filter((vote) => vote.pollId !== postId);
    saveLocal();
    renderDailyMessage();
    renderAdminDailyPosts();
  }
}

async function castDailyPollVote(pollId, optionIndex) {
  const poll = dailyPolls().find((item) => item.id === pollId);
  if (!poll?.isPoll || poll.results || !Number.isInteger(optionIndex) || !poll.options?.[optionIndex]) return;
  const voterId = getVoterId();
  if (!voterId) return;
  // Picking the option you already voted for does nothing; picking another one changes your vote.
  if (myPollChoice(poll) === optionIndex) return;
  const vote = { pollId: poll.id, optionIndex, voterId, ts: Date.now() };
  if (useFirebase) {
    // One vote doc per member and poll, so writing it again replaces the old choice.
    await setDoc(doc(db, "dailyPollVotes", `${poll.id}_${voterId}`), vote);
    await loadDailyVotes(poll.id);
  } else {
    data.dailyVotes = data.dailyVotes.filter((v) => !(v.pollId === poll.id && v.voterId === voterId));
    data.dailyVotes.push(vote);
    saveLocal();
  }
  localStorage.setItem(pollChoiceKey(poll.id, voterId), String(optionIndex));
  renderDailyMessage();
  renderAdminDailyPosts();
}

async function postMessage(name, text, topic, picture = null, replyTo = null) {
  const reply = replyTo ? { replyTo } : {};
  // Admins' messages carry the Admin tag (the rules only allow it for admins).
  if (hasAdminAccess()) reply.admin = true;
  if (useFirebase) {
    if (picture) {
      // One batch so the message never shows up without its full-size picture.
      const messageRef = doc(collection(db, "messages"));
      const batch = writeBatch(db);
      batch.set(messageRef, { name, text, topic, thumb: picture.thumb, ...reply, ts: serverTimestamp() });
      batch.set(doc(db, "chatImages", messageRef.id), { dataUrl: picture.full, name, ts: Date.now() });
      await batch.commit();
    } else {
      await addDoc(collection(db, "messages"), { name, text, topic, ...reply, ts: serverTimestamp() });
    }
    bumpMemberStat("chatPosts");
  } else {
    data.messages = data.messages || [];
    const message = { id: "m" + Date.now(), name, text, topic, ...reply, ts: Date.now() };
    if (picture) Object.assign(message, { thumb: picture.thumb, image: picture.full });
    data.messages.push(message);
    saveLocal();
  }
}

// ---------- Chat picture viewer and Featured Liveries ----------
let imageViewerMessage = null;

function hasAdminAccess() {
  return useFirebase ? isFirebaseAdmin() : sessionStorage.getItem("broski_admin") === "1";
}

async function loadChatImage(message) {
  if (message.image) return message.image;
  if (!useFirebase) return message.thumb;
  const snap = await getDoc(doc(db, "chatImages", message.id));
  const url = snap.exists() ? snap.data().dataUrl : "";
  return isJpegDataUrl(url) ? url : message.thumb;
}

async function openChatImage(messageId) {
  const message = hubLoadedMessages.get(messageId)
    || (data.messages || []).find((m) => m.id === messageId);
  if (!message?.thumb) return;
  imageViewerMessage = { ...message, full: "" };
  const dialog = document.getElementById("imageViewer");
  const img = document.getElementById("imageViewerImg");
  const status = document.getElementById("imageViewerStatus");
  const saveBtn = document.getElementById("imageViewerSaveBtn");
  img.src = message.thumb;
  img.alt = `Picture posted by ${message.name}`;
  img.classList.add("loading");
  document.getElementById("imageViewerName").textContent = message.name;
  document.getElementById("imageViewerDate").textContent = new Date(message.ts).toLocaleString();
  status.textContent = "";
  saveBtn.hidden = !hasAdminAccess();
  saveBtn.disabled = true;
  if (!dialog.open) dialog.showModal();
  try {
    const full = await loadChatImage(message);
    if (imageViewerMessage?.id !== messageId) return;
    imageViewerMessage.full = full;
    img.src = full;
  } catch (error) {
    console.error("Could not load the full picture", error);
    status.textContent = "Showing a smaller copy: the full picture could not be loaded.";
    if (imageViewerMessage?.id === messageId) imageViewerMessage.full = message.thumb;
  } finally {
    img.classList.remove("loading");
    saveBtn.disabled = false;
  }
}

function readLocalFeaturedLiveries() {
  try {
    const list = JSON.parse(localStorage.getItem(FEATURED_LIVERY_LOCAL_KEY) || "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

let featuredLiveries = [];
let featuredLiveriesLoaded = false;
let selectedFeaturedLiveryId = "";

async function saveFeaturedLivery(message) {
  const entry = {
    name: message.name,
    dataUrl: message.full || message.thumb,
    thumb: message.thumb,
    sourceMessageId: message.id,
    savedAt: Date.now()
  };
  if (useFirebase) {
    // The public gallery gets a small copy (preview only); the full picture stays in featuredLiveries.
    const batch = writeBatch(db);
    batch.set(doc(db, "featuredLiveries", message.id), entry);
    batch.set(doc(db, "liveryGallery", message.id), galleryEntryFor(entry));
    await batch.commit();
  } else {
    const list = readLocalFeaturedLiveries().filter((item) => item.id !== message.id);
    list.push({ id: message.id, ...entry });
    localStorage.setItem(FEATURED_LIVERY_LOCAL_KEY, JSON.stringify(list));
  }
  featuredLiveries = [{ id: message.id, ...entry }, ...featuredLiveries.filter((item) => item.id !== message.id)];
  renderFeaturedLiveries();
  liveryGallery = [{ id: message.id, ...galleryEntryFor(entry) }, ...liveryGallery.filter((item) => item.id !== message.id)];
  renderLiveryGallery();
}

async function refreshFeaturedLiveries() {
  const status = document.getElementById("featuredLiveryStatus");
  try {
    if (useFirebase) {
      if (!isFirebaseAdmin()) return;
      const snap = await getDocs(collection(db, "featuredLiveries"));
      featuredLiveries = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    } else {
      featuredLiveries = readLocalFeaturedLiveries();
    }
    featuredLiveries = featuredLiveries
      .filter((item) => isJpegDataUrl(item.dataUrl))
      .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
    featuredLiveriesLoaded = true;
    renderFeaturedLiveries();
    await syncLiveryGallery();
  } catch (error) {
    console.error("Could not load featured liveries", error);
    status.textContent = `Could not load featured liveries: ${error.message || String(error)}`;
  }
}

function renderFeaturedLiveries() {
  const list = document.getElementById("featuredLiveryList");
  const count = document.getElementById("featuredLiveryCount");
  if (!list) return;
  count.textContent = featuredLiveriesLoaded || featuredLiveries.length ? `(${featuredLiveries.length})` : "";
  if (!featuredLiveries.some((item) => item.id === selectedFeaturedLiveryId)) selectedFeaturedLiveryId = "";
  list.innerHTML = featuredLiveries.length
    ? featuredLiveries.map((item) => `<label class="featured-livery-item">
        <input type="radio" name="featuredLivery" value="${escapeHtml(item.id)}"${item.id === selectedFeaturedLiveryId ? " checked" : ""} />
        <img src="${isJpegDataUrl(item.thumb) ? item.thumb : item.dataUrl}" alt="" loading="lazy" />
        <span class="featured-livery-name"><strong>${escapeHtml(item.name || "Unknown")}</strong><span class="muted small">${new Date(item.savedAt || Date.now()).toLocaleDateString()}</span></span>
        <button type="button" class="featured-livery-remove" data-remove-livery="${escapeHtml(item.id)}" aria-label="Remove ${escapeHtml(item.name || "livery")}">✕</button>
      </label>`).join("")
    : `<p class="muted small">No liveries yet. Open a picture in Group Chat and press "Save to Featured Liveries".</p>`;
  document.getElementById("postFeaturedLiveryBtn").disabled = !selectedFeaturedLiveryId;
}

async function postFeaturedLivery() {
  const item = featuredLiveries.find((entry) => entry.id === selectedFeaturedLiveryId);
  if (!item) return;
  const status = document.getElementById("featuredLiveryStatus");
  const button = document.getElementById("postFeaturedLiveryBtn");
  button.disabled = true;
  status.textContent = "Posting to the home page banner…";
  try {
    const name = String(item.name || "").slice(0, 60);
    await writeLeagueMedia(BANNER_DOC_ID, item.dataUrl, { featuredName: name });
    showHomeBanner(item.dataUrl, name);
    cacheHomeBanner(item.dataUrl, name);
    status.textContent = `Posted. ${name}'s livery is the home page banner now.`;
  } catch (error) {
    console.error("Could not post the featured livery", error);
    status.textContent = `Could not post: ${error.message || String(error)}`;
  } finally {
    button.disabled = !selectedFeaturedLiveryId;
  }
}

async function removeFeaturedLivery(id) {
  const item = featuredLiveries.find((entry) => entry.id === id);
  if (!item || !confirm(`Remove ${item.name || "this"} livery from Featured Liveries?`)) return;
  const status = document.getElementById("featuredLiveryStatus");
  try {
    if (useFirebase) {
      const batch = writeBatch(db);
      batch.delete(doc(db, "featuredLiveries", id));
      batch.delete(doc(db, "liveryGallery", id));
      await batch.commit();
    } else {
      localStorage.setItem(FEATURED_LIVERY_LOCAL_KEY, JSON.stringify(readLocalFeaturedLiveries().filter((entry) => entry.id !== id)));
    }
    featuredLiveries = featuredLiveries.filter((entry) => entry.id !== id);
    renderFeaturedLiveries();
    liveryGallery = liveryGallery.filter((entry) => entry.id !== id);
    renderLiveryGallery();
    status.textContent = "Removed. The home banner stays as it is until you post another.";
  } catch (error) {
    console.error("Could not remove the featured livery", error);
    status.textContent = `Could not remove: ${error.message || String(error)}`;
  }
}

// ---------- Gallery page (featured liveries) ----------
// Every featured livery shows in a public gallery. liveryGallery/{id} holds the name and a small
// preview; the full picture is read from featuredLiveries/{id} only when someone opens it.
let liveryGallery = [];
let liveryGalleryLoadedAt = 0;
let liveryGalleryLoaded = false;
let liveryGallerySynced = false;
let liveryGalleryError = false;
let galleryViewingId = null;

function galleryEntryFor(item) {
  return {
    name: String(item.name || "").slice(0, 60),
    thumb: isJpegDataUrl(item.thumb) ? item.thumb : item.dataUrl,
    savedAt: Number(item.savedAt) || Date.now()
  };
}

async function loadLiveryGallery(force = false) {
  if (!force && Date.now() - liveryGalleryLoadedAt < 120000) return;
  liveryGalleryLoadedAt = Date.now();
  try {
    if (useFirebase) {
      const snap = await getDocs(collection(db, "liveryGallery"));
      liveryGallery = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    } else {
      liveryGallery = readLocalFeaturedLiveries().map((item) => ({ id: item.id, ...galleryEntryFor(item) }));
    }
    liveryGallery = liveryGallery
      .filter((item) => isJpegDataUrl(item.thumb))
      .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
    liveryGalleryLoaded = true;
    liveryGalleryError = false;
  } catch (error) {
    liveryGalleryLoadedAt = 0;
    liveryGalleryError = true;
    console.error("Could not load the livery gallery", error);
  }
  renderLiveryGallery();
  // Admins bring the gallery in line with Featured liveries once a visit (covers liveries saved before the gallery existed).
  if (useFirebase && isFirebaseAdmin() && !liveryGallerySynced) refreshFeaturedLiveries();
}

// Adds featured liveries missing from the gallery and drops gallery entries no longer featured.
async function syncLiveryGallery() {
  if (!useFirebase || !isFirebaseAdmin() || !featuredLiveriesLoaded) return;
  try {
    const snap = await getDocs(collection(db, "liveryGallery"));
    const galleryIds = new Set(snap.docs.map((d) => d.id));
    const featuredIds = new Set(featuredLiveries.map((item) => item.id));
    const batch = writeBatch(db);
    let changes = 0;
    featuredLiveries.forEach((item) => {
      if (galleryIds.has(item.id)) return;
      batch.set(doc(db, "liveryGallery", item.id), galleryEntryFor(item));
      changes += 1;
    });
    galleryIds.forEach((id) => {
      if (featuredIds.has(id)) return;
      batch.delete(doc(db, "liveryGallery", id));
      changes += 1;
    });
    if (changes) await batch.commit();
    liveryGallerySynced = true;
    if (changes) await loadLiveryGallery(true);
  } catch (error) {
    console.error("Could not update the livery gallery", error);
  }
}

function renderLiveryGallery() {
  const grid = document.getElementById("liveryGallery");
  if (!grid) return;
  if (!liveryGallery.length) {
    const note = liveryGalleryError && !liveryGalleryLoaded
      ? "The gallery couldn't be loaded. Try again in a moment."
      : liveryGalleryLoaded ? "No liveries yet. Check back soon." : "Loading…";
    grid.innerHTML = `<p class="muted small">${note}</p>`;
    return;
  }
  grid.innerHTML = liveryGallery.map((item) => `<button type="button" class="livery-gallery-item" data-gallery-id="${escapeHtml(item.id)}" aria-label="${escapeHtml(`${item.name || "Driver"}'s livery`)}">
      <img src="${item.thumb}" alt="" loading="lazy" />
      <span class="livery-gallery-name">${escapeHtml(item.name || "Unknown")}</span>
    </button>`).join("");
}

async function openGalleryLivery(id) {
  const item = liveryGallery.find((entry) => entry.id === id);
  if (!item) return;
  imageViewerMessage = null;
  galleryViewingId = id;
  const dialog = document.getElementById("imageViewer");
  const img = document.getElementById("imageViewerImg");
  const status = document.getElementById("imageViewerStatus");
  img.src = item.thumb;
  img.alt = `${item.name || "Driver"}'s livery`;
  img.classList.add("loading");
  document.getElementById("imageViewerName").textContent = item.name || "Unknown";
  document.getElementById("imageViewerDate").textContent = item.savedAt ? new Date(item.savedAt).toLocaleDateString() : "";
  document.getElementById("imageViewerSaveBtn").hidden = true;
  status.textContent = "";
  if (!dialog.open) dialog.showModal();
  try {
    let full = "";
    if (useFirebase) {
      const snap = await getDoc(doc(db, "featuredLiveries", id));
      full = snap.exists() ? snap.data().dataUrl : "";
    } else {
      full = readLocalFeaturedLiveries().find((entry) => entry.id === id)?.dataUrl || "";
    }
    if (galleryViewingId !== id) return;
    if (isJpegDataUrl(full)) img.src = full;
  } catch (error) {
    console.error("Could not load the full livery", error);
    if (galleryViewingId === id) status.textContent = "Showing a smaller copy: the full picture could not be loaded.";
  } finally {
    if (galleryViewingId === id) img.classList.remove("loading");
  }
}

document.getElementById("liveryGallery").addEventListener("click", (event) => {
  const button = event.target instanceof Element ? event.target.closest("[data-gallery-id]") : null;
  if (button) openGalleryLivery(button.dataset.galleryId);
});

// iRacing exports 0 points for every driver when a session doesn't award any; such a race
// is scored on the league's points scale instead.
function raceAwardsPoints(rows) {
  return (rows || []).some((row) =>
    [row.iracingChampPoints, row.iracingLeaguePoints, row.points].some((value) => Number(value) > 0));
}

function getResultPoints(result, scale = defaultData.pointsScale, awardsPoints = true) {
  if (!awardsPoints) return Number(scale[result.position - 1]) || 0;
  const officialPoints = result.iracingChampPoints ?? result.iracingLeaguePoints;
  if (officialPoints != null) return officialPoints;
  if (result.points != null) return result.points;
  return scale[result.position - 1] || 0;
}

// iRacing's results JSON spells these "oldi_rating" / "newi_rating"; -1 means no rating yet.
// Stored (normalized) rows use startingIRating / irating.
function firstIRating(row, keys) {
  for (const key of keys) {
    const raw = row[key];
    if (raw == null || raw === "") continue;
    const rating = Number(raw);
    if (Number.isFinite(rating) && rating >= 0) return rating;
  }
  return null;
}

const NEW_IRATING_KEYS = ["irating", "iRating", "newi_rating", "newiRating", "new_irating", "new_i_rating"];
const OLD_IRATING_KEYS = ["startingIRating", "starting_irating", "oldi_rating", "oldiRating", "old_irating", "old_i_rating"];

function getIRatingFromRow(row) {
  return firstIRating(row, [...NEW_IRATING_KEYS, ...OLD_IRATING_KEYS]);
}

function getStartingIRatingFromRow(row) {
  return firstIRating(row, [...OLD_IRATING_KEYS, ...NEW_IRATING_KEYS]);
}

function getSeasonAverageSoF(season) {
  const raceSoFs = (season.schedule || [])
    .filter((round) => round.status === "completed")
    .map((round) => (season.results?.[round.id] || [])
      .map(getStartingIRatingFromRow)
      .filter((rating) => rating != null))
    .filter((ratings) => ratings.length)
    .map((ratings) => ratings.reduce((total, rating) => total + rating, 0) / ratings.length);
  return raceSoFs.length
    ? raceSoFs.reduce((total, sof) => total + sof, 0) / raceSoFs.length
    : null;
}

function computeStandings(season = data) {
  const scale = season.pointsScale || defaultData.pointsScale;
  const drops = Number(season.drops) || 0;
  const results = season.results || {};
  const scheduledRoundIds = (season.schedule || [])
    .slice()
    .sort((a, b) => Number(a.round) - Number(b.round))
    .map((round) => round.id)
    .filter((id) => id != null)
    .map(String);
  const roundIds = scheduledRoundIds.length ? scheduledRoundIds : Object.keys(results);
  const map = new Map();
  roundIds.forEach((roundId) => {
    const rows = results[roundId];
    if (!Array.isArray(rows)) return;
    const awardsPoints = raceAwardsPoints(rows);
    rows.forEach((r) => {
      if (!map.has(r.name)) {
        map.set(r.name, { name: r.name, pointsByRound: new Map(), wins: 0, podiums: 0, starts: 0, best: 99, irating: null });
      }
      const d = map.get(r.name);
      const pts = getResultPoints(r, scale, awardsPoints);
      d.pointsByRound.set(roundId, pts);
      const irating = getIRatingFromRow(r);
      if (irating != null) d.irating = irating;
      if (!d.countryCode && /^[A-Z]{2}$/.test(String(r.countryCode || "").trim().toUpperCase())) {
        d.countryCode = String(r.countryCode).trim().toUpperCase();
      }
      d.starts += 1;
      if (r.position === 1) d.wins += 1;
      if (r.position <= 3) d.podiums += 1;
      if (r.position < d.best) d.best = r.position;
    });
  });
  return Array.from(map.values())
    .map((d) => {
      const sorted = roundIds
        .map((roundId) => d.pointsByRound.get(roundId) ?? 0)
        .sort((a, b) => a - b);
      const dropsToApply = Math.min(drops, Math.max(0, sorted.length - 1));
      const counted = sorted.slice(dropsToApply);
      return {
        name: d.name,
        countryCode: d.countryCode,
        points: counted.reduce((s, v) => s + v, 0),
        wins: d.wins,
        podiums: d.podiums,
        starts: d.starts,
        best: d.best === 99 ? "–" : d.best,
        irating: d.irating
      };
    })
    .sort((a, b) => b.points - a.points || b.wins - a.wins || a.best - b.best);
}

function renderSeasonFinaleMarkup(season = data) {
  const rounds = finishedRounds(season);
  if (!rounds) return "";
  const standings = computeStandings(season);
  if (!standings.length) return "";

  const totals = new Map();
  rounds.forEach((round) => {
    season.results[round.id].forEach((row) => {
      if (!row.name) return;
      if (!totals.has(row.name)) {
        totals.set(row.name, {
          name: row.name,
          wins: 0,
          podiums: 0,
          positionsGained: 0,
          hasPositionData: false,
          incidents: 0,
          hasIncidentData: false
        });
      }
      const driver = totals.get(row.name);
      if (row.position === 1) driver.wins += 1;
      if (row.position >= 1 && row.position <= 3) driver.podiums += 1;
      if (row.positionsGained != null && Number.isFinite(Number(row.positionsGained))) {
        driver.positionsGained += Number(row.positionsGained);
        driver.hasPositionData = true;
      }
      if (row.incidents != null && Number.isFinite(Number(row.incidents))) {
        driver.incidents += Number(row.incidents);
        driver.hasIncidentData = true;
      }
    });
  });

  const seasonHighlight = (label, key, detail, hasData = () => true) => {
    const drivers = [...totals.values()].filter((driver) => hasData(driver));
    if (!drivers.length) return "";
    const score = Math.max(...drivers.map((driver) => driver[key]));
    const names = drivers.filter((driver) => driver[key] === score).map((driver) => escapeHtml(driver.name)).join(", ");
    return `<article class="season-finale-stat">
      <span>${escapeHtml(label)}</span>
      <strong>${names}</strong>
      <small>${escapeHtml(detail(score))}</small>
    </article>`;
  };
  const highlights = [
    seasonHighlight("Most race wins", "wins", (score) => `${score} wins`),
    seasonHighlight("Most podium finishes", "podiums", (score) => `${score} podiums`),
    seasonHighlight("Most positions gained", "positionsGained", (score) => `${score > 0 ? "+" : ""}${score} net places`, (driver) => driver.hasPositionData),
    seasonHighlight("Most incidents", "incidents", (score) => `${score} incidents`, (driver) => driver.hasIncidentData)
  ].filter(Boolean).join("");
  const podium = standings.slice(0, 3).map((driver, index) => {
    const place = ["Champion", "2nd place", "3rd place"][index];
    return `<article class="season-finale-place place-${index + 1}">
      <span>${place}</span>
      <div>${renderDriverName(driver.name, driver.countryCode)}</div>
      <strong>${driver.points.toLocaleString()} points</strong>
    </article>`;
  }).join("");
  const champion = standings[0];
  const awards = allAwards().filter((award) => award.seasonId === data.activeSeasonId)
    .map((award) => awardLineHtml(award, award.name)).join("");
  return `<section class="season-finale-content" aria-labelledby="seasonFinaleTitle">
    <header class="season-finale-heading">
      <p class="eyebrow">Season complete</p>
      <h2 id="seasonFinaleTitle">${escapeHtml(season.label || "Season")} · Final podium</h2>
      <p>Congratulations to ${renderDriverName(champion.name, champion.countryCode)} for winning the championship!</p>
    </header>
    <div class="season-finale-podium">${podium}</div>
    ${awards ? `<div class="season-finale-awards">${awards}</div>` : ""}
    <h3>Season highlights</h3>
    <div class="season-finale-highlights">${highlights}</div>
  </section>`;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getCountryFlag(countryCode) {
  const code = String(countryCode || "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return "";
  return `<img class="driver-flag" src="https://flagcdn.com/w40/${code.toLowerCase()}.png" alt="${escapeHtml(code)} flag" loading="lazy" decoding="async">`;
}

function renderDriverName(name, countryCode) {
  const flag = getCountryFlag(countryCode);
  const flagMarkup = flag
    ? flag
    : "";
  return `<span class="driver-identity">${flagMarkup}<span class="driver-name">${escapeHtml(name)}</span></span>`;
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

function getLocalTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

function getWeeklyRaceDate(firstRaceDate, round) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(firstRaceDate || "");
  if (!match || !Number.isInteger(round) || round < 1) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const firstDate = new Date(Date.UTC(year, month - 1, day));
  if (firstDate.getUTCMonth() !== month - 1 || firstDate.getUTCDate() !== day) return null;
  const date = new Date(firstDate.getTime() + (round - 1) * 7 * 24 * 60 * 60 * 1000);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

function getRaceStartAt(date, time, timeZone) {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || "");
  const timeMatch = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time || "");
  if (!dateMatch || !timeMatch || !timeZone) return null;
  const [year, month, day] = dateMatch.slice(1).map(Number);
  const [hour, minute] = timeMatch.slice(1).map(Number);
  const target = Date.UTC(year, month - 1, day, hour, minute);
  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) return null;

  let formatter;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23"
    });
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
  let timestamp = target;
  for (let attempt = 0; attempt < 4; attempt++) {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(timestamp)).map((part) => [part.type, part.value]));
    const represented = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour),
      Number(parts.minute),
      Number(parts.second)
    );
    const adjustment = target - represented;
    if (!adjustment) break;
    timestamp += adjustment;
  }
  const resolved = Object.fromEntries(formatter.formatToParts(new Date(timestamp)).map((part) => [part.type, part.value]));
  if (
    Number(resolved.year) !== year ||
    Number(resolved.month) !== month ||
    Number(resolved.day) !== day ||
    Number(resolved.hour) !== hour ||
    Number(resolved.minute) !== minute
  ) return null;
  return new Date(timestamp).toISOString();
}

function formatRaceDateTime(race) {
  if (!race.startAt) return formatDate(race.date);
  const start = new Date(race.startAt);
  if (Number.isNaN(start.getTime())) return formatDate(race.date);
  return start.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZoneName: "short"
  });
}

function showSection(id, addHistoryEntry = false) {
  if (addHistoryEntry && location.hash !== `#${id}`) {
    history.pushState({ section: id }, "", `#${id}`);
  }
  document.querySelectorAll(".section").forEach((s) => s.classList.toggle("active", s.id === id));
  document.querySelectorAll(".nav-link, .tab-link[data-section]").forEach((a) => a.classList.toggle("active", a.dataset.section === id));
  setMainNavOpen(false);
  if (id === "admin") renderAdmin();
  introVideo?.setActive(id === "admin" && !!document.querySelector('.admin-tab.active[data-admin-tab="intro"]'));
  if (id === "hub") {
    loadMemberNames();
    renderHub();
    markHubTopicRead(hubReadTopic);
  }
  if (id === "settings") renderSettingsLink();
  if (id === "drivers" || id === "settings") loadDriverProfiles();
  if (id === "gallery") loadLiveryGallery();
  if (id === "results") centerSelectedRound();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function renderHome() {
  const upcoming = getUpcomingRace();
  const card = document.getElementById("nextRaceCard");
  const scheduleLink = `<a href="#schedule" class="btn small ghost next-race-schedule">View Schedule</a>`;
  document.getElementById("nextRaceHeading").textContent = upcoming ? `Next Race · Round ${upcoming.round}` : "Next Race";
  if (upcoming) {
    card.innerHTML = `<div class="next-race-info">
        <h3>R${upcoming.round} · ${escapeHtml(upcoming.track)}</h3>
        ${upcoming.config ? `<div class="meta">${escapeHtml(upcoming.config)}</div>` : ""}
        <div class="meta">${formatRaceDateTime(upcoming)}</div>
        ${normalizeSeasonCars(data.cars).length ? `<div class="meta next-race-car">Car: ${escapeHtml(formatSeasonCars(data))}</div>` : ""}
        ${scheduleLink}
      </div>
      <div class="next-race-side">
        <span class="badge upcoming">Upcoming</span>
        <div class="next-race-map">${renderTrackMap(upcoming.track, upcoming.config)}</div>
      </div>
      <div class="race-rsvp hidden" id="raceRsvp" aria-live="polite"></div>`;
  } else if (data.activeSeasonId === null) {
    card.innerHTML = `<div class="next-race-info"><h3>No current season</h3><div class="meta">Add a season and make it current in Admin</div></div>`;
  } else {
    card.innerHTML = `<div class="next-race-info"><h3>Season complete</h3><div class="meta">No upcoming rounds</div>${scheduleLink}</div>`;
  }
  listenRaceRsvps(upcoming);
  renderRaceRsvp();
  const seasonFinale = renderSeasonFinaleMarkup(data);
  const seasonFinaleCard = document.getElementById("seasonFinale");
  seasonFinaleCard.innerHTML = seasonFinale;
  seasonFinaleCard.classList.toggle("hidden", !seasonFinale);
  document.querySelector(".home-top-grid").classList.toggle("hidden", Boolean(seasonFinale));
  document.getElementById("quickStats").classList.toggle("hidden", Boolean(seasonFinale));
  const standings = computeStandings();
  const completed = data.schedule.filter((s) => s.status === "completed").length;
  const averageSoF = getSeasonAverageSoF(data);
  const latestRace = data.schedule
    .filter((race) => data.results?.[race.id]?.length)
    .slice()
    .sort((a, b) => {
      const timestamp = (race) => {
        const parsed = Date.parse(race.startAt || race.date || "");
        return Number.isFinite(parsed) ? parsed : Number(race.round) || 0;
      };
      return timestamp(b) - timestamp(a);
    })[0];
  const homeRaceHighlights = document.getElementById("homeRaceHighlights");
  if (latestRace) {
    homeRaceHighlights.classList.remove("hidden");
    homeRaceHighlights.innerHTML = renderRaceHighlights(
      data.results[latestRace.id],
      "Latest race highlights",
      `R${latestRace.round} · ${latestRace.track} · ${formatRaceDateTime(latestRace)}`,
      latestRace,
      true
    );
    refreshHighlightCarousels();
  } else {
    homeRaceHighlights.classList.add("hidden");
    homeRaceHighlights.innerHTML = "";
  }
  document.getElementById("quickStats").innerHTML = `
    <div class="stat-card"><div class="label">Rounds done</div><div class="value">${completed}/${data.schedule.length}</div></div>
    <div class="stat-card"><div class="label">Drivers</div><div class="value">${standings.length}</div></div>
    <div class="stat-card" title="Average strength of field across completed races">
      <div class="label">Avg. SoF</div>
      <div class="value">${averageSoF == null ? "–" : Math.round(averageSoF).toLocaleString()}</div>
    </div>`;
  document.querySelector(".logo-title").textContent = (data.leagueName || "Broski Racing League")
    .split(" ")
    .slice(0, 2)
    .join(" ");
  document.getElementById("seasonEyebrow").textContent = data.seasonLabel ? `${data.seasonLabel} · ` : "";
  renderDailyMessage();
}

function renderSchedule() {
  // The current season is read from the live data; past and future seasons from their stored copy.
  const season = selectedSeasonId && selectedSeasonId !== data.activeSeasonId
    ? getSeasonById(selectedSeasonId)
    : data;
  const label = season?.seasonLabel || season?.label || "";
  document.getElementById("scheduleHeading").textContent = label ? `Schedule: ${label}` : "Schedule";
  const rounds = season?.schedule || [];
  if (!rounds.length) {
    document.querySelector("#scheduleTable tbody").innerHTML =
      `<tr><td colspan="5" class="muted">No races are scheduled for this season yet.</td></tr>`;
    return;
  }
  // Share links need the season's stored copy on the server, so only Firebase seasons get a Share button.
  const seasonId = selectedSeasonId || data.activeSeasonId;
  const canShare = useFirebase && Boolean(seasonId);
  document.querySelector("#scheduleTable tbody").innerHTML = rounds
    .slice()
    .sort((a, b) => a.round - b.round)
    .map(
      (s) => `<tr data-race-id="${escapeHtml(s.id)}" class="${s.id === sharedRaceHighlightId ? "shared-race" : ""}">
      <td data-label="Round">R${s.round}</td><td data-label="Date &amp; time">${formatRaceDateTime(s)}</td>
      <td data-label="Track"><div class="schedule-track-details">
        <strong>${escapeHtml(s.track)}</strong><span>${escapeHtml(s.config || "")}</span>
      </div></td>
      <td data-label="Cars">${escapeHtml(formatSeasonCars(season))}</td>
      <td data-label="Status"><div class="schedule-status">
        <span class="badge ${s.status}">${s.status}</span>
        ${canShare ? `<button type="button" class="btn small ghost share-race-btn" data-season-id="${escapeHtml(seasonId)}"
          data-race-id="${escapeHtml(s.id)}" title="Share a link to this race" aria-label="Share round ${s.round}">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/></svg>
          <span class="share-race-label">Share</span>
        </button>
        <button type="button" class="btn small ghost share-race-btn save-race-picture-btn" data-season-id="${escapeHtml(seasonId)}"
          data-race-id="${escapeHtml(s.id)}" title="Save the race picture, for Instagram" aria-label="Save the picture for round ${s.round}">
          <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="15" rx="2.5"/><circle cx="9" cy="10.5" r="1.6"/><path d="M5 18l5-4.5 3.5 3 2.5-2 3 3.5"/></svg>
          <span class="share-race-label"></span>
        </button>` : ""}
      </div></td>
    </tr>`
    )
    .join("");
}

// ---------- Sharing a race ----------
// The link goes to /race/{season}/{race} (api/race.js on Vercel), whose preview tags give Facebook,
// Discord, Messenger, WhatsApp, texts and others the race's title, details, and picture; it then
// sends people to the race here. "v" changes when the details do, so apps fetch a fresh preview.

function raceShareVersion(season, race) {
  const text = JSON.stringify([
    season?.label || season?.seasonLabel, normalizeSeasonCars(season?.cars), season?.schedule?.length,
    race.round, race.track, race.config, race.startAt || race.date, race.status
  ]);
  let hash = 0;
  for (const char of text) hash = (Math.imul(hash, 31) + char.codePointAt(0)) | 0;
  return (hash >>> 0).toString(36);
}

function raceShareUrl(seasonId, raceId) {
  const season = seasonId === data.activeSeasonId ? { ...getSeasonById(seasonId), ...data } : getSeasonById(seasonId);
  const race = season?.schedule?.find((item) => item.id === raceId);
  if (!race) return "";
  const path = `/race/${encodeURIComponent(seasonId)}/${encodeURIComponent(raceId)}`;
  return new URL(`${path}?v=${raceShareVersion(season, race)}`, location.origin).href;
}

function raceShareTitle(seasonId, raceId) {
  const season = seasonId === data.activeSeasonId ? { ...getSeasonById(seasonId), ...data } : getSeasonById(seasonId);
  const race = season?.schedule?.find((item) => item.id === raceId);
  if (!race) return data.leagueName || "Broski Racing League";
  const rounds = season.schedule.length;
  return `${data.leagueName || "Broski Racing League"}: Round ${race.round}${rounds ? ` of ${rounds}` : ""} at ${race.track}`;
}

function flashShareLabel(button, text) {
  const label = button.querySelector(".share-race-label");
  if (!label) return;
  label.textContent = text;
  clearTimeout(button.shareLabelTimer);
  button.shareLabelTimer = setTimeout(() => { label.textContent = "Share"; }, 2000);
}

// Phones (and some computers) open their own share menu, listing every app that can take a link.
// Elsewhere the link is copied, to paste into Discord, Facebook, a text, or anywhere else.
// The race picture (api/race-image.js) as a file, for Instagram, which doesn't turn links into previews.
// Phones get their share menu with the picture (Instagram, Save image…); computers download it.
const racePictureFiles = new Map();

async function loadRacePicture(seasonId, raceId) {
  const link = new URL(raceShareUrl(seasonId, raceId));
  const pictureUrl = `/api/race-image?s=${encodeURIComponent(seasonId)}&r=${encodeURIComponent(raceId)}&v=${link.searchParams.get("v")}`;
  if (!racePictureFiles.has(pictureUrl)) {
    racePictureFiles.set(pictureUrl, (async () => {
      const response = await fetch(pictureUrl);
      if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) {
        throw new Error(`The race picture didn't load (${response.status})`);
      }
      const season = getSeasonById(seasonId);
      const race = (seasonId === data.activeSeasonId ? data : season)?.schedule?.find((item) => item.id === raceId);
      const name = `broski-racing-round-${race?.round || ""}-${(race?.track || "race").toLowerCase().replace(/[^a-z0-9]+/g, "-")}`
        .replace(/-+$/, "");
      return new File([await response.blob()], `${name}.png`, { type: "image/png" });
    })().catch((error) => {
      racePictureFiles.delete(pictureUrl);
      throw error;
    }));
  }
  return racePictureFiles.get(pictureUrl);
}

function downloadFile(file) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

function setPictureLabel(button, text, resetAfter = 0) {
  const label = button.querySelector(".share-race-label");
  label.textContent = text;
  clearTimeout(button.shareLabelTimer);
  if (resetAfter) button.shareLabelTimer = setTimeout(() => { label.textContent = ""; }, resetAfter);
}

document.getElementById("scheduleTable").addEventListener("click", async (event) => {
  const button = event.target instanceof Element ? event.target.closest(".save-race-picture-btn") : null;
  if (!button || button.disabled) return;
  const { seasonId, raceId } = button.dataset;
  button.disabled = true;
  setPictureLabel(button, "…");
  try {
    const file = await loadRacePicture(seasonId, raceId);
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: raceShareTitle(seasonId, raceId) });
        setPictureLabel(button, "");
      } catch (error) {
        if (error?.name === "AbortError") setPictureLabel(button, "");
        // Some phones only open the share menu straight from a tap; the picture is ready for the next one.
        else if (error?.name === "NotAllowedError") setPictureLabel(button, "Ready");
        else throw error;
      }
      return;
    }
    downloadFile(file);
    setPictureLabel(button, "Saved", 2000);
  } catch (error) {
    console.error("Could not save the race picture", error);
    setPictureLabel(button, "Try again", 3000);
  } finally {
    button.disabled = false;
  }
});

document.getElementById("scheduleTable").addEventListener("click", async (event) => {
  const button = event.target instanceof Element ? event.target.closest(".share-race-btn:not(.save-race-picture-btn)") : null;
  if (!button) return;
  const { seasonId, raceId } = button.dataset;
  const url = raceShareUrl(seasonId, raceId);
  if (!url) return;
  const shareData = { title: raceShareTitle(seasonId, raceId), url };
  if (navigator.share && (!navigator.canShare || navigator.canShare(shareData))) {
    try {
      await navigator.share(shareData);
      return;
    } catch (error) {
      if (error?.name === "AbortError") return;
      console.error("The share menu didn't open; copying the link instead", error);
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    flashShareLabel(button, "Link copied");
  } catch (error) {
    console.error("Could not copy the race link", error);
    prompt("Copy this link to share the race:", url);
  }
});

function readSharedRaceLink() {
  const params = new URLSearchParams(location.search);
  const seasonId = params.get("season");
  const raceId = params.get("race");
  return seasonId && raceId ? { seasonId, raceId } : null;
}

// Someone who followed a shared link skips the login screen: members who are signed in stay
// themselves, and everyone else comes in as a visitor.
async function enterFromSharedRaceLink(link) {
  if (link && useFirebase && !authUser && !visitorName) await startVisitorSession();
}

function openSharedRace(link) {
  if (!link) return false;
  history.replaceState({ section: "schedule" }, "", `${location.pathname}#schedule`);
  const season = data.seasons.find((item) => item.id === link.seasonId);
  if (!season) return false;
  selectedSeasonId = season.id;
  selectedRoundId = null;
  sharedRaceHighlightId = link.raceId;
  syncSeasonSelectors();
  renderSchedule();
  renderStandings();
  renderResults();
  showSection("schedule");
  setTimeout(() => {
    const row = document.querySelector(`#scheduleTable tr[data-race-id="${CSS.escape(link.raceId)}"]`);
    row?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, 400);
  setTimeout(() => {
    sharedRaceHighlightId = null;
    document.querySelectorAll("#scheduleTable tr.shared-race").forEach((row) => row.classList.remove("shared-race"));
  }, 8000);
  return true;
}

function renderStandings() {
  const season = getSeasonById(selectedSeasonId);
  const standings = computeStandings(season || {});
  const eventCount = season?.schedule?.length || 0;
  const dropCount = Math.min(Number(season?.drops) || 0, Math.max(0, eventCount - 1));
  document.getElementById("standingsSeasonDescription").textContent =
    season
      ? `${season.label} · counting the best ${eventCount - dropCount} of ${eventCount} scheduled events. Missing events score 0.`
      : data.seasons.length
        ? "Select a season to view its standings."
        : "No seasons are available yet.";
  document.querySelector("#standingsTable tbody").innerHTML = standings
    .map(
      (d, i) => `<tr class="${isMyDriverName(d.name) ? "me-row" : ""}">
      <td class="pos-${i + 1 <= 3 ? i + 1 : ""}" data-label="Position">${i + 1}</td>
      <td data-label="Driver">${renderDriverName(d.name, d.countryCode)}</td><td data-label="Points"><strong>${d.points}</strong></td>
      <td data-label="Wins">${d.wins}</td><td data-label="Podiums">${d.podiums}</td>
      <td data-label="Starts">${d.starts}</td><td data-label="Best finish">${d.best}</td>
    </tr>`
    )
    .join("");
}

let selectedRoundId = null;

document.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;
  const link = event.target.closest(".see-race-results");
  if (!(link instanceof HTMLAnchorElement)) return;
  const season = getSeasonById(link.dataset.seasonId);
  const round = season?.schedule.find((item) => item.id === link.dataset.roundId);
  if (!season || !round) {
    console.error("Could not open the selected race results: the season or round is missing.");
    return;
  }
  selectedSeasonId = season.id;
  selectedRoundId = round.id;
  syncSeasonSelectors();
  renderSchedule();
  renderResults();
});

// "View Schedule" on the home page always opens the current season, whatever was picked before.
document.addEventListener("click", (event) => {
  if (!(event.target instanceof Element) || !event.target.closest(".next-race-schedule")) return;
  if (!data.activeSeasonId || selectedSeasonId === data.activeSeasonId) return;
  selectedSeasonId = data.activeSeasonId;
  selectedRoundId = null;
  syncSeasonSelectors();
  renderSchedule();
  renderStandings();
  renderResults();
});

function formatLapTime(value) {
  const lapTime = Number(value);
  if (!Number.isFinite(lapTime) || lapTime <= 0) return "–";
  const hundredths = Math.round(lapTime / 100);
  const minutes = Math.floor(hundredths / 6000);
  const seconds = ((hundredths % 6000) / 100).toFixed(2).padStart(5, "0");
  return `${minutes}:${seconds}`;
}

function getRaceLeaders(rows, metric, direction = "max") {
  const measured = rows
    .map((row) => ({ row, value: metric(row) }))
    .filter(({ value }) => Number.isFinite(value));
  if (!measured.length) return null;
  const score = direction === "min"
    ? Math.min(...measured.map(({ value }) => value))
    : Math.max(...measured.map(({ value }) => value));
  return { score, rows: measured.filter(({ value }) => value === score).map(({ row }) => row) };
}

function renderRaceHighlights(rows, title = "Race highlights", subtitle = "", videoRound = null, isHome = false) {
  const highlights = [];
  const add = (label, leaders, detail, isWinner = false, tone = "") => {
    if (!leaders) return;
    const winnerNames = leaders.rows.map((row) => escapeHtml(row.name)).join(", ");
    const nameList = leaders.rows.map((row) => `<span>${escapeHtml(row.name)}</span>`).join("");
    const winnerClass = (isWinner ? " race-highlight-winner" : "") + (tone ? ` race-highlight-${tone}` : "");
    const congratulations = isHome && isWinner
      ? `<small class="race-winner-congrats">Congrats ${winnerNames} for the win!</small>`
      : "";
    highlights.push(`<article class="race-highlight${winnerClass}">
      <span>${escapeHtml(label)}</span>
      <strong class="race-highlight-names${leaders.rows.length > 2 ? " is-long" : ""}" tabindex="${leaders.rows.length > 2 ? "0" : "-1"}">${nameList}</strong>
      <small>${escapeHtml(detail(leaders.score))}</small>
      ${congratulations}
    </article>`);
  };
  // Drivers who never completed a lap didn't race; drivers who retired don't get the "good" highlights.
  const raced = (rows || []).filter((row) => row && row.lapsCompleted !== 0);
  const finishers = raced.filter((row) => !row.finishReason || /^running$/i.test(row.finishReason));
  rows = raced;
  add("Race winner", getRaceLeaders(rows, (row) => row.position, "min"), () => "1st place", true);
  // Good highlights (green) first, then the bad ones (red).
  const gainers = getRaceLeaders(finishers, (row) => row.positionsGained, "max");
  if (gainers?.score > 0) add("Most positions gained", gainers, (score) => `+${score} places`, false, "gain");
  add("Fastest lap", getRaceLeaders(rows, (row) => row.bestLapTime, "min"), formatLapTime, false, "gain");
  add("Fewest incidents", getRaceLeaders(finishers, (row) => row.incidents, "min"), (score) => `${score} incidents`, false, "gain");
  const positionsLost = getRaceLeaders(rows, (row) => row.positionsGained, "min");
  if (positionsLost?.score < 0) {
    add("Most positions lost", positionsLost, (score) => `${Math.abs(score)} places`, false, "loss");
  }
  const mostIncidents = getRaceLeaders(rows, (row) => row.incidents);
  if (mostIncidents?.score > 0) add("Most incidents", mostIncidents, (score) => `${score} incidents`, false, "loss");
  const headingActions = isHome
    ? `<div class="race-highlights-actions">${renderSeeResultsLink(videoRound)}${videoRound ? renderRaceVideoLink(videoRound) : ""}</div>`
    : videoRound ? renderRaceVideoLink(videoRound) : "";
  return highlights.length
    ? `<section class="race-highlights" aria-label="${escapeHtml(title)}">
        <div class="race-highlights-heading">
          <div class="race-highlights-title">
            <h4>${escapeHtml(title)}</h4>
          </div>
          ${headingActions}
          ${subtitle ? `<p>${escapeHtml(subtitle)}</p>` : ""}
        </div>
        <div class="race-highlight-carousel">
          <button type="button" class="highlight-nav prev" data-highlight-nav="-1" aria-label="Previous highlights" hidden>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>
          </button>
          <div class="race-highlight-grid">${highlights.join("")}</div>
          <button type="button" class="highlight-nav next" data-highlight-nav="1" aria-label="More highlights" hidden>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>
          </button>
        </div>
      </section>`
    : "";
}

let activeHighlightDrag = null;
const highlightGridObserver = typeof ResizeObserver === "function"
  ? new ResizeObserver((entries) => entries.forEach((entry) => updateHighlightCarousel(entry.target)))
  : null;

// Shows the arrows and edge fades only where there is more to scroll to.
function updateHighlightCarousel(grid) {
  const carousel = grid.closest(".race-highlight-carousel");
  if (!carousel) return;
  const max = grid.scrollWidth - grid.clientWidth;
  const atStart = grid.scrollLeft <= 2;
  const atEnd = grid.scrollLeft >= max - 2;
  carousel.classList.toggle("can-prev", max > 2 && !atStart);
  carousel.classList.toggle("can-next", max > 2 && !atEnd);
  carousel.querySelector(".highlight-nav.prev").hidden = max <= 2 || atStart;
  carousel.querySelector(".highlight-nav.next").hidden = max <= 2 || atEnd;
}

function refreshHighlightCarousels() {
  requestAnimationFrame(() => {
    document.querySelectorAll(".race-highlight-grid").forEach((grid) => {
      if (!grid.dataset.carousel) {
        grid.dataset.carousel = "1";
        grid.addEventListener("scroll", () => updateHighlightCarousel(grid), { passive: true });
        highlightGridObserver?.observe(grid);
      }
      updateHighlightCarousel(grid);
    });
  });
}

// Left edges of each card, relative to the grid's scroll position.
function getHighlightStops(grid) {
  const max = grid.scrollWidth - grid.clientWidth;
  const gridLeft = grid.getBoundingClientRect().left;
  const padding = parseFloat(getComputedStyle(grid).scrollPaddingLeft) || 0;
  const stops = [...grid.children].map((card, index) =>
    index === 0 ? 0 : Math.min(max, Math.max(0, card.getBoundingClientRect().left - gridLeft + grid.scrollLeft - padding))
  );
  return [...new Set(stops.map(Math.round))].sort((a, b) => a - b);
}

function scrollHighlightGrid(grid, direction) {
  const stops = getHighlightStops(grid);
  const current = grid.scrollLeft;
  // Move by about one view's worth of cards, landing on a card edge.
  const target = direction > 0
    ? stops.filter((stop) => stop > current + 4 && stop <= current + grid.clientWidth * 0.9).pop() ??
      stops.find((stop) => stop > current + 4) ?? current
    : stops.find((stop) => stop >= current - grid.clientWidth && stop < current - 4) ??
      stops.filter((stop) => stop < current - 4).pop() ?? 0;
  grid.scrollTo({ left: target, behavior: "smooth" });
}

document.addEventListener("click", (event) => {
  const button = event.target instanceof Element && event.target.closest("[data-highlight-nav]");
  if (!button) return;
  const grid = button.closest(".race-highlight-carousel")?.querySelector(".race-highlight-grid");
  if (grid) scrollHighlightGrid(grid, Number(button.dataset.highlightNav));
});

document.addEventListener("pointerdown", (event) => {
  if (event.pointerType !== "mouse" || event.button !== 0 || !(event.target instanceof Element)) return;
  const grid = event.target.closest(".race-highlight-grid");
  if (!(grid instanceof HTMLElement) || grid.scrollWidth <= grid.clientWidth) return;
  activeHighlightDrag = {
    grid,
    pointerId: event.pointerId,
    startX: event.clientX,
    startScrollLeft: grid.scrollLeft,
    lastX: event.clientX,
    lastTime: event.timeStamp,
    velocity: 0,
    moved: false
  };
  grid.setPointerCapture(event.pointerId);
});

document.addEventListener("pointermove", (event) => {
  const drag = activeHighlightDrag;
  if (!drag || event.pointerId !== drag.pointerId) return;
  const delta = event.clientX - drag.startX;
  if (!drag.moved && Math.abs(delta) < 4) return;
  if (!drag.moved) {
    drag.moved = true;
    // Snapping fights a mouse drag, so turn it off until the drag ends.
    drag.grid.classList.add("is-dragging");
  }
  event.preventDefault();
  const elapsed = Math.max(1, event.timeStamp - drag.lastTime);
  drag.velocity = 0.8 * ((event.clientX - drag.lastX) / elapsed) + 0.2 * drag.velocity;
  drag.lastX = event.clientX;
  drag.lastTime = event.timeStamp;
  drag.grid.scrollLeft = drag.startScrollLeft - delta;
});

function finishHighlightDrag(event) {
  const drag = activeHighlightDrag;
  if (!drag || event.pointerId !== drag.pointerId) return;
  const { grid } = drag;
  if (grid.hasPointerCapture(event.pointerId)) grid.releasePointerCapture(event.pointerId);
  activeHighlightDrag = null;
  if (!drag.moved) return;
  // Glide on a little in the direction of the flick, then settle on the nearest card.
  const recent = event.timeStamp - drag.lastTime < 80 ? drag.velocity : 0;
  const projected = grid.scrollLeft - recent * 220;
  const stops = getHighlightStops(grid);
  const target = stops.reduce((best, stop) =>
    Math.abs(stop - projected) < Math.abs(best - projected) ? stop : best, stops[0] ?? 0);
  grid.scrollTo({ left: target, behavior: "smooth" });
  const restoreSnap = () => grid.classList.remove("is-dragging");
  if ("onscrollend" in window) grid.addEventListener("scrollend", restoreSnap, { once: true });
  else setTimeout(restoreSnap, 500);
  // A drag shouldn't also count as a click on a link inside a card.
  const swallowClick = (clickEvent) => clickEvent.preventDefault();
  grid.addEventListener("click", swallowClick, { capture: true, once: true });
  setTimeout(() => grid.removeEventListener("click", swallowClick, { capture: true }), 0);
}
window.addEventListener("resize", refreshHighlightCarousels);

// A long list of names fades at the bottom until it's scrolled to the end.
document.addEventListener("scroll", (event) => {
  const list = event.target;
  if (!(list instanceof Element) || !list.matches(".race-highlight-names.is-long")) return;
  list.classList.toggle("at-end", list.scrollTop + list.clientHeight >= list.scrollHeight - 2);
}, { capture: true, passive: true });

document.addEventListener("pointerup", finishHighlightDrag);
document.addEventListener("pointercancel", finishHighlightDrag);

// The heights the sticky round bar and table headings sit below (the header changes with the phone's notch).
function updateStickyHeights() {
  const root = document.documentElement;
  const header = document.querySelector(".site-header")?.offsetHeight;
  const bar = document.getElementById("roundBar")?.offsetHeight;
  if (header) root.style.setProperty("--site-header-height", `${header}px`);
  if (bar) root.style.setProperty("--round-bar-height", `${bar}px`);
}
const stickyHeightObserver = new ResizeObserver(updateStickyHeights);
[".site-header", "#roundBar"].forEach((selector) => {
  const el = document.querySelector(selector);
  if (el) stickyHeightObserver.observe(el);
});

function stickyResultsOffset() {
  return (document.querySelector(".site-header")?.offsetHeight || 0) +
    (document.getElementById("roundBar")?.offsetHeight || 0);
}

// Only when the race changes, so live updates don't pull the bar back while someone is swiping it.
let centeredRoundId = null;
function centerSelectedRound() {
  const list = document.getElementById("roundList");
  const btn = list.querySelector("button.active");
  if (!btn || !list.clientWidth) return;
  const offset = btn.getBoundingClientRect().left - list.getBoundingClientRect().left;
  list.scrollTo({ left: list.scrollLeft + offset - (list.clientWidth - btn.offsetWidth) / 2, behavior: "smooth" });
  centeredRoundId = selectedRoundId;
}

// Keeps the reader on the same part (highlights, finishing order, replay) of the next race.
function switchResultRound(roundId) {
  const detail = document.getElementById("resultDetail");
  const parts = [".race-highlights", ".table-wrap", ".race-replay"];
  const line = stickyResultsOffset() + 80;
  const topOf = (selector) => detail.querySelector(selector)?.getBoundingClientRect().top;
  const part = parts.filter((selector) => topOf(selector) <= line).pop();
  const before = part && topOf(part);
  selectedRoundId = roundId;
  renderResults();
  const after = part && topOf(part);
  if (after != null) {
    window.scrollBy({ top: after - before, behavior: "instant" });
    return;
  }
  const cardTop = detail.closest(".card").getBoundingClientRect().top - stickyResultsOffset() - 12;
  if (cardTop < 0) window.scrollBy({ top: cardTop, behavior: "instant" });
}

function renderResults() {
  const list = document.getElementById("roundList");
  const season = getSeasonById(selectedSeasonId);
  const rounds = (season?.schedule || []).slice().sort((a, b) => a.round - b.round);
  if (!selectedRoundId && rounds.length) {
    selectedRoundId = (rounds.find((r) => season.results?.[r.id]?.length) || rounds[0]).id;
  } else if (selectedRoundId && !rounds.some((round) => round.id === selectedRoundId)) {
    selectedRoundId = rounds.length ? rounds[0].id : null;
  }
  document.getElementById("resultsSeasonHeading").textContent = `${season?.label || "Season"} · Rounds`;
  list.innerHTML = rounds
    .map((s) => {
      const has = !!(season.results && season.results[s.id]?.length);
      return `<li><button type="button" data-rid="${s.id}" class="${selectedRoundId === s.id ? "active" : ""}">
        R${s.round} · ${escapeHtml(s.track)} ${has ? "✓" : ""}</button></li>`;
    })
    .join("");
  list.querySelectorAll("button").forEach((btn) => {
    btn.addEventListener("click", () => {
      switchResultRound(btn.dataset.rid);
    });
  });
  if (centeredRoundId !== selectedRoundId) centerSelectedRound();
  renderResultDetail(season);
}

function getYoutubeUrl(value) {
  const rawUrl = String(value || "").trim();
  if (!rawUrl) return "";
  try {
    const url = new URL(rawUrl);
    const allowedHosts = ["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be", "music.youtube.com"];
    return url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      allowedHosts.includes(url.hostname.toLowerCase())
      ? url.href
      : null;
  } catch {
    return null;
  }
}

function renderRaceVideoLink(round, label = "Watch race on YouTube") {
  const url = getYoutubeUrl(round.youtubeUrl);
  return url
    ? `<p class="race-video-link"><a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">▶ ${escapeHtml(label)}</a></p>`
    : "";
}

function renderSeeResultsLink(round) {
  const seasonId = data.activeSeasonId || selectedSeasonId;
  if (!round?.id || !seasonId) return "";
  return `<a class="btn small ghost see-race-results" href="#results" data-section="results"
    data-season-id="${escapeHtml(seasonId)}" data-round-id="${escapeHtml(round.id)}">See race results</a>`;
}

function renderIRatingChange(row) {
  const after = getIRatingFromRow(row);
  const before = getStartingIRatingFromRow(row);
  if (after == null) return "–";
  if (before == null || before === after) return after.toLocaleString();
  const diff = after - before;
  return `${after.toLocaleString()} <span class="${diff > 0 ? "race-gain" : "race-loss"}">(${diff > 0 ? "+" : ""}${diff})</span>`;
}

let raceVisualizer = null;

// ---------- Lap data for the race replay ----------
// Kept out of the season docs (they hold every round's results already): online in lapCharts/{roundId},
// offline in this device's storage. Loaded when a race is opened.
const lapChartCache = new Map();
const lapChartLocalKey = (roundId) => `broski_lapchart_${roundId}`;

async function loadLapChart(roundId) {
  if (lapChartCache.has(roundId)) return lapChartCache.get(roundId);
  let chart = null;
  try {
    if (useFirebase) {
      const snap = await getDoc(doc(db, "lapCharts", roundId));
      chart = snap.exists() ? snap.data() : null;
    } else {
      chart = JSON.parse(localStorage.getItem(lapChartLocalKey(roundId)) || "null");
    }
  } catch (error) {
    console.warn("Could not load lap data", error);
    return null;
  }
  lapChartCache.set(roundId, chart);
  return chart;
}

async function saveLapChart(roundId, chart) {
  if (useFirebase) {
    if (chart) await setDoc(doc(db, "lapCharts", roundId), chart);
    else await deleteDoc(doc(db, "lapCharts", roundId));
  } else if (chart) localStorage.setItem(lapChartLocalKey(roundId), JSON.stringify(chart));
  else localStorage.removeItem(lapChartLocalKey(roundId));
  lapChartCache.set(roundId, chart);
}

function mountResultReplay(el, round, rows) {
  const mount = (lapChart) => {
    raceVisualizer?.destroy();
    raceVisualizer = mountRaceVisualizer(el.querySelector(".race-replay-body"), rows, {
      totalLaps: round.raceMetadata?.lapsComplete,
      isMine: isMyDriverName,
      lapChart
    });
  };
  const cached = lapChartCache.get(round.id);
  mount(cached || null);
  if (lapChartCache.has(round.id)) return;
  loadLapChart(round.id).then((chart) => {
    // Only if this race is still the one on screen.
    if (chart && el.isConnected && el.querySelector(".race-replay-body") && selectedRoundId === round.id) mount(chart);
  });
}

function renderResultDetail(season = getSeasonById(selectedSeasonId)) {
  const el = document.getElementById("resultDetail");
  raceVisualizer?.destroy();
  raceVisualizer = null;
  const s = season?.schedule.find((x) => x.id === selectedRoundId);
  if (!s) {
    const message = season?.schedule?.length
      ? "Select a race."
      : "No rounds are scheduled for this season yet.";
    el.innerHTML = `<p class="muted">${message}</p>`;
    return;
  }
  const rows = season.results?.[s.id] || [];
  if (!rows.length) {
    el.innerHTML = `<h3>R${s.round} · ${escapeHtml(s.track)}</h3>
      <p class="muted">${formatRaceDateTime(s)} · ${escapeHtml(formatSeasonCars(season))} · ${escapeHtml(s.config || "")}</p>
      ${renderRaceVideoLink(s)}
      <p class="muted" style="margin-top:1rem">No results uploaded yet.</p>`;
    return;
  }

  const raceMetadata = s.raceMetadata || {};
  const eventStats = [
    raceMetadata.lapsComplete != null ? `${raceMetadata.lapsComplete} laps` : "",
    raceMetadata.strengthOfField != null ? `SoF ${raceMetadata.strengthOfField}` : "",
    raceMetadata.cautions != null ? `${raceMetadata.cautions} cautions` : "",
    raceMetadata.cautionLaps != null ? `${raceMetadata.cautionLaps} caution laps` : "",
    raceMetadata.leadChanges != null ? `${raceMetadata.leadChanges} lead changes` : "",
    raceMetadata.bestLapTime != null ? `Event best ${formatLapTime(raceMetadata.bestLapTime)}` : "",
    raceMetadata.averageLapTime != null ? `Event average ${formatLapTime(raceMetadata.averageLapTime)}` : ""
  ].filter(Boolean);
  el.innerHTML = `<h3>R${s.round} · ${escapeHtml(s.track)}</h3>
    <p class="muted">${formatRaceDateTime(s)} · ${escapeHtml(s.car || formatSeasonCars(season))} · ${escapeHtml(s.config || "")}</p>
    ${raceMetadata.seriesName ? `<p class="muted small">${escapeHtml(raceMetadata.seriesName)}${raceMetadata.sessionId ? ` · Session ${escapeHtml(raceMetadata.sessionId)}` : ""}</p>` : ""}
    ${eventStats.length ? `<p class="race-event-stats">${eventStats.map(escapeHtml).join(" · ")}</p>` : ""}
    <div class="race-detail-links">
      ${renderRaceVideoLink(s)}
      <p class="race-video-link"><a href="#raceReplay" class="race-replay-jump">🏁 Race replay</a></p>
    </div>
    ${renderRaceSummary(s, rows)}
    ${renderRaceHighlights(rows)}
    <div class="table-wrap" style="margin-top:1rem"><table class="data-table race-results-table">
      <thead><tr><th>Pos</th><th>Start</th><th>+/-</th><th>Driver</th><th>Points</th><th>Inc</th><th>Laps</th><th>Led</th><th>Best lap</th><th>Avg lap</th><th>Qual lap</th><th>iRacing champ pts</th><th>iRacing league pts</th><th>Car</th><th>Result</th></tr></thead>
      <tbody>${rows
        .slice()
        .sort((a, b) => a.position - b.position)
        .map(
          (r) => {
            const gainClass = r.positionsGained > 0 ? "race-gain" : r.positionsGained < 0 ? "race-loss" : "";
            const carName = r.carName || "–";
            return `<tr class="${isMyDriverName(r.name) ? "me-row" : ""}">
          <td data-label="Position" class="pos-${r.position <= 3 ? r.position : ""}">${r.position}</td>
          <td data-label="Start">${r.startingPosition ?? "–"}</td>
          <td data-label="Gained / lost" class="${gainClass}">${r.positionsGained == null ? "–" : r.positionsGained > 0 ? `+${r.positionsGained}` : r.positionsGained}</td>
          <td data-label="Driver">${renderDriverName(r.name, r.countryCode)}
            <details class="result-more-stats">
              <summary>More stats</summary>
              <dl class="result-stats-grid">
                <div><dt>iRating</dt><dd>${renderIRatingChange(r)}</dd></div>
                <div><dt>Laps led</dt><dd>${r.lapsLed ?? "–"}</dd></div>
                <div><dt>Average lap</dt><dd>${formatLapTime(r.averageLapTime)}</dd></div>
                <div><dt>Qualifying lap</dt><dd>${formatLapTime(r.qualifyingLapTime)}</dd></div>
                <div><dt>iRacing champ pts</dt><dd>${r.iracingChampPoints ?? "–"}</dd></div>
                <div><dt>iRacing league pts</dt><dd>${r.iracingLeaguePoints ?? "–"}</dd></div>
                <div><dt>Result</dt><dd>${escapeHtml(r.finishReason || "–")}</dd></div>
              </dl>
            </details>
          </td>
          <td data-label="Points"><strong>${getResultPoints(r, season.pointsScale, raceAwardsPoints(rows))}</strong></td>
          <td data-label="Incidents">${r.incidents != null ? r.incidents : "–"}</td>
          <td data-label="Laps">${r.lapsCompleted ?? "–"}</td>
          <td data-label="Led">${r.lapsLed ?? "–"}</td>
          <td data-label="Best lap">${formatLapTime(r.bestLapTime)}${r.bestLapTime != null && r.bestLapNumber > 0 ? `<small class="race-row-secondary">Lap ${r.bestLapNumber}</small>` : ""}</td>
          <td data-label="Average lap">${formatLapTime(r.averageLapTime)}</td>
          <td data-label="Qualifying lap">${formatLapTime(r.qualifyingLapTime)}</td>
          <td data-label="iRacing champ pts">${r.iracingChampPoints ?? "–"}</td>
          <td data-label="iRacing league pts">${r.iracingLeaguePoints ?? "–"}</td>
          <td data-label="Car">${escapeHtml(carName)}</td>
          <td data-label="Result">${escapeHtml(r.finishReason || "–")}</td>
        </tr>`;
          }
        )
        .join("")}</tbody></table></div>
    <div class="race-replay" id="raceReplay">
      <h3>Race replay</h3>
      <div class="race-replay-body"></div>
    </div>`;
  el.querySelector(".race-replay-jump").addEventListener("click", (event) => {
    event.preventDefault();
    const top = document.getElementById("raceReplay").getBoundingClientRect().top + window.scrollY - stickyResultsOffset() - 12;
    window.scrollTo({ top, behavior: "smooth" });
  });
  mountResultReplay(el, s, rows);
  setupRaceSummaryToggles(el);
  refreshHighlightCarousels();
}

// ---------- Race summaries ----------
// Written from the saved results, so every race gets one without any typing. An admin can replace it
// (round.summary); uploading new results for the round goes back to the written one.
const RACE_SUMMARY_LIMITS = { headline: 120, body: 3000 };

// iRacing adds digits to repeated names ("Kevin Mitchell5"); the story uses the plain name.
function summaryName(name) {
  return String(name || "").trim().replace(/([A-Za-z.'’)])\d+$/, "$1");
}

function ordinal(n) {
  const v = n % 100;
  const suffix = v >= 11 && v <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th");
  return `${n}${suffix}`;
}

// Times are in ten-thousandths of a second.
function formatGapSeconds(value) {
  const seconds = Number(value) / 10000;
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  if (seconds < 10) return `${seconds.toFixed(3)} seconds`;
  if (seconds < 60) return `${seconds.toFixed(1)} seconds`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${(seconds % 60).toFixed(1).padStart(4, "0")}`;
}

function plural(count, word, many = `${word}s`) {
  return `${count} ${count === 1 ? word : many}`;
}

function listNames(names) {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

// The same race always reads the same way; different races get different wording.
function summaryPicker(seed) {
  let hash = 0;
  for (const char of String(seed)) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return (options) => {
    hash = (hash * 1103515245 + 12345) >>> 0;
    return options[hash % options.length];
  };
}

function buildRaceSummary(round, rows) {
  const field = (rows || [])
    .filter((row) => row && row.lapsCompleted !== 0)
    .slice()
    .sort((a, b) => a.position - b.position);
  if (!field.length) return null;
  const meta = round?.raceMetadata || {};
  const pick = summaryPicker(`${round?.id || ""}|${field.map((row) => row.name).join("|")}`);
  const name = (row) => summaryName(row.name);
  const [winner, second, third] = field;
  const track = round?.track || meta.trackName || "the track";
  const config = round?.config || meta.configName || "";
  const trackFull = config && !/full course|grand prix|^gp$/i.test(config) && !track.includes(config)
    ? `${track}’s ${config}`
    : track;
  const totalLaps = meta.lapsComplete || Math.max(0, ...field.map((row) => row.lapsCompleted || 0)) || null;
  const start = winner.startingPosition;
  const led = winner.lapsLed;
  const ledAll = totalLaps && led >= totalLaps;
  const margin = second?.gapToWinner > 0 ? second.gapToWinner : null;
  const lapsUp = second && winner.lapsCompleted != null && second.lapsCompleted != null
    ? winner.lapsCompleted - second.lapsCompleted
    : 0;
  const marginText = lapsUp > 0 ? plural(lapsUp, "lap") : formatGapSeconds(margin);
  const leadChanges = meta.leadChanges;
  const mentioned = new Set([winner.name]);

  let kind = "win";
  if (start >= 4) kind = "charge";
  else if (margin != null && margin < 10000 && lapsUp <= 0) kind = "thriller";
  else if (ledAll && start === 1) kind = "wire";
  else if (lapsUp > 0 || margin >= 100000) kind = "dominant";

  const W = name(winner);
  const P2 = second ? name(second) : "";
  const headline = {
    wire: pick([`${W} goes lights to flag at ${track}`, `${W} leads every lap at ${track}`, `Pole to win for ${W} at ${track}`]),
    charge: pick([`${W} storms from ${ordinal(start)} to win at ${track}`, `${W} charges from ${ordinal(start)} to victory at ${track}`]),
    thriller: pick([`${W} edges ${P2} in a thriller at ${track}`, `${W} holds off ${P2} by ${marginText} at ${track}`]),
    dominant: pick([`${W} cruises to victory at ${track}`, `${W} untouchable at ${track}`]),
    win: pick([`${W} wins at ${track}`, `${W} takes the win at ${track}`, `Victory for ${W} at ${track}`])
  }[kind];

  // The winner.
  const opening = [];
  const lapsText = totalLaps ? `all ${totalLaps} laps` : "every lap";
  if (kind === "wire") {
    opening.push(pick([
      `${W} put on a clinic at ${trackFull}, starting from pole and leading ${lapsText}.`,
      `Nobody could touch ${W} at ${trackFull}. Pole position, then ${lapsText} in the lead.`
    ]));
  } else if (kind === "charge") {
    opening.push(pick([
      `${W} came from ${ordinal(start)} on the grid to win at ${trackFull}.`,
      `Starting ${ordinal(start)} was no problem for ${W}, who carved through the field to win at ${trackFull}.`
    ]));
  } else if (kind === "thriller") {
    opening.push(pick([
      `What a finish at ${trackFull}! ${W} held off ${P2} to take the win by just ${marginText}.`,
      `It came down to the line at ${trackFull}, where ${W} beat ${P2} by only ${marginText}.`
    ]));
    if (second) mentioned.add(second.name);
  } else if (kind === "dominant") {
    opening.push(pick([
      `${W} was untouchable at ${trackFull}, winning by ${marginText}.`,
      `${W} ran away with it at ${trackFull}, taking the win by a massive ${marginText}.`
    ]));
  } else {
    const from = start === 1 ? " from pole" : start ? ` from ${ordinal(start)} on the grid` : "";
    opening.push(pick([`${W} took the win at ${trackFull}${from}.`, `${W} won at ${trackFull}${from}.`]));
  }
  if ((kind === "win" || kind === "charge" || kind === "wire") && marginText && P2) {
    const close = margin != null && margin < 10000 && lapsUp <= 0 ? "just " : "";
    opening.push(pick([`${P2} crossed the line ${close}${marginText} back.`, `The winning margin was ${close}${marginText}.`]));
  }
  if (kind !== "wire" && led > 0) {
    const ledText = ledAll ? `led ${lapsText}` : `led ${led}${totalLaps ? ` of ${totalLaps}` : ""} laps`;
    opening.push(leadChanges > 0
      ? `${W} ${ledText} in a race with ${plural(leadChanges, "lead change")}.`
      : `${W} ${ledText}.`);
  }
  if (winner.incidents === 0) opening.push(pick(["It was a spotless drive, too: zero incidents.", "And not a single incident all race."]));

  const timed = field.filter((row) => row.bestLapTime > 0);
  const fastest = timed.length ? timed.reduce((best, row) => (row.bestLapTime < best.bestLapTime ? row : best)) : null;
  const lapOf = (row) => (row.bestLapNumber > 0 ? ` on lap ${row.bestLapNumber}` : "");
  if (fastest === winner) {
    opening.push(pick([
      `Throw in the fastest lap of the race, a ${formatLapTime(winner.bestLapTime)}${lapOf(winner)}, for good measure.`,
      `The fastest lap of the race went the same way: a ${formatLapTime(winner.bestLapTime)}${lapOf(winner)}.`
    ]));
  }
  const otherAverages = field.filter((row) => row !== winner && row.averageLapTime > 0).map((row) => row.averageLapTime);
  if (winner.averageLapTime > 0 && otherAverages.length) {
    const paceGap = Math.min(...otherAverages) - winner.averageLapTime;
    if (paceGap >= 3000) {
      opening.push(`An average lap of ${formatLapTime(winner.averageLapTime)} was ${formatGapSeconds(paceGap)} quicker than anyone else’s.`);
    }
  }

  // The rest of the podium and the top five.
  const podium = [];
  let scrappyCount = 0;
  const incidentNote = (row) => {
    if (row.incidents >= 10) {
      scrappyCount += 1;
      return scrappyCount === 1
        ? `, though it was a scrappy drive with ${row.incidents} incident points`
        : `, despite a busy race of ${row.incidents} incident points`;
    }
    if (row.incidents === 0) return ", without a single incident";
    return "";
  };
  const placeLine = (row, place, phrases) => {
    const from = row.startingPosition;
    let line;
    if (from && from > row.position) line = phrases.gained(from);
    else if (from && from < row.position) line = phrases.lost(from);
    else line = phrases.same;
    return `${line}${incidentNote(row)}.`;
  };
  if (second) {
    podium.push(placeLine(second, 2, {
      gained: (from) => `${P2} climbed from ${ordinal(from)} on the grid to take 2nd`,
      lost: (from) => `${P2} started ${from === 1 ? "on pole" : ordinal(from)} and came home 2nd`,
      same: kind === "thriller" ? `${P2} had to settle for 2nd` : `${P2} finished 2nd`
    }));
    mentioned.add(second.name);
  }
  if (third) {
    const P3 = name(third);
    podium.push(placeLine(third, 3, {
      gained: (from) => pick([`${P3} moved up from ${ordinal(from)} to complete the podium`, `${P3} climbed from ${ordinal(from)} to take the final podium spot`]),
      lost: (from) => `${P3} started ${from === 1 ? "on pole" : ordinal(from)} and held on for the final podium place`,
      same: pick([`${P3} rounded out the podium`, `${P3} took the final podium spot`])
    }));
    mentioned.add(third.name);
  }
  // A close fight for a place behind the winner.
  let battleForFourth = false;
  for (let i = 1; i < Math.min(field.length, 6) - 1; i += 1) {
    const ahead = field[i];
    const behind = field[i + 1];
    if (ahead.gapToWinner > 0 && behind.gapToWinner > 0 && behind.lapsCompleted === ahead.lapsCompleted) {
      const gap = behind.gapToWinner - ahead.gapToWinner;
      if (gap > 0 && gap < 10000) {
        podium.push(`${name(ahead)} held off ${name(behind)} by ${formatGapSeconds(gap)} for ${ordinal(ahead.position)}.`);
        battleForFourth = ahead.position === 4;
        break;
      }
    }
  }
  const fourth = field[3];
  const fifth = field[4];
  if (fourth && !battleForFourth) {
    const held = (row) => row.startingPosition === row.position;
    const moved = (row) => {
      const gained = row.positionsGained;
      if (gained > 0) return ` (up ${plural(gained, "place")})`;
      if (gained < 0) return ` (down ${plural(-gained, "place")})`;
      return "";
    };
    if (fifth && held(fourth) && held(fifth)) {
      podium.push(`${name(fourth)} and ${name(fifth)} held their starting spots to round out the top five.`);
    } else if (fifth) {
      podium.push(`${name(fourth)} finished 4th${moved(fourth)} and ${name(fifth)} 5th${moved(fifth)}.`);
    } else {
      podium.push(`${name(fourth)} finished 4th${moved(fourth)}.`);
    }
  }
  if (fourth) mentioned.add(fourth.name);
  if (fifth) mentioned.add(fifth.name);

  // Further back: charges, fastest lap, retirements, rough nights, clean drives, then the race itself.
  const extra = [];
  const charger = field
    .filter((row) => !mentioned.has(row.name) && row.positionsGained >= 3)
    .sort((a, b) => b.positionsGained - a.positionsGained)[0];
  if (charger) {
    extra.push(`The drive of the day further back belonged to ${name(charger)}, who climbed ${plural(charger.positionsGained, "place")} from ${ordinal(charger.startingPosition)} to ${ordinal(charger.position)}.`);
    mentioned.add(charger.name);
  }
  if (fastest && fastest !== winner) {
    extra.push(`${name(fastest)} set the fastest lap of the race, a ${formatLapTime(fastest.bestLapTime)}${lapOf(fastest)}.`);
  }
  const retired = field.filter((row) => row.finishReason && !/^running$/i.test(row.finishReason) &&
    totalLaps && row.lapsCompleted != null && row.lapsCompleted < totalLaps);
  if (retired.length) {
    const lines = retired.slice(0, 2).map((row) => {
      return /disconnect/i.test(row.finishReason)
        ? `${name(row)} disconnected after ${plural(row.lapsCompleted, "lap")}`
        : `${name(row)}’s race ended after ${plural(row.lapsCompleted, "lap")}`;
    });
    const others = retired.length - lines.length;
    extra.push(`${listNames(lines)}${others > 0 ? `, and ${plural(others, "other driver")} didn’t finish either` : ""}.`);
  }
  const rough = field
    .filter((row) => row.incidents >= 12 && row.position > 3)
    .sort((a, b) => b.incidents - a.incidents)[0];
  if (rough) extra.push(`${name(rough)} had a rough night with ${rough.incidents} incident points.`);
  const clean = field.filter((row) => row !== winner && row.incidents === 0 && row.position > 3 &&
    (!totalLaps || row.lapsCompleted >= totalLaps));
  if (clean.length && clean.length <= 4) {
    extra.push(`Clean race${clean.length > 1 ? "s" : ""} from ${listNames(clean.map(name))}, with zero incidents.`);
  }
  const cautions = meta.cautions;
  const raceBits = [];
  const cautionLaps = meta.cautionLaps > 0 ? ` for ${plural(meta.cautionLaps, "lap")}` : "";
  if (cautions === 0) raceBits.push("no cautions");
  else if (cautions === 1) raceBits.push(`one caution slowed the field${cautionLaps}`);
  else if (cautions > 1) raceBits.push(`${cautions} cautions slowed the field${cautionLaps}`);
  if (leadChanges === 0 && kind !== "wire") raceBits.push("no lead changes");
  else if (leadChanges > 0 && !(led > 0 && !ledAll)) raceBits.push(plural(leadChanges, "lead change"));
  const sof = meta.strengthOfField ? Number(meta.strengthOfField).toLocaleString("en-US") : "";
  if (raceBits.length) {
    const text = `${raceBits.join(raceBits.length === 2 ? " and " : ", ")}${sof ? `, with a strength of field of ${sof}` : ""}.`;
    extra.push(text.charAt(0).toUpperCase() + text.slice(1));
  } else if (sof) extra.push(`Strength of field: ${sof}.`);

  const paragraphs = [opening, podium, extra].map((lines) => lines.join(" ")).filter(Boolean);
  return { headline, body: paragraphs.join("\n\n") };
}

// The admin's version if there is one, otherwise the written one.
function getRaceSummary(round, rows) {
  const custom = round?.summary;
  if (custom && (String(custom.headline || "").trim() || String(custom.body || "").trim())) {
    return { headline: String(custom.headline || "").trim(), body: String(custom.body || "").trim(), custom: true };
  }
  const built = buildRaceSummary(round, rows);
  return built ? { ...built, custom: false } : null;
}

function renderRaceSummary(round, rows) {
  const summary = getRaceSummary(round, rows);
  if (!summary) return "";
  const paragraphs = summary.body.split(/\n\s*\n/).map((para) => para.trim()).filter(Boolean)
    .map((para) => `<p>${escapeHtml(para).replace(/\n/g, "<br />")}</p>`).join("");
  return `<section class="race-summary">
      ${summary.headline ? `<h4 class="race-summary-headline">${escapeHtml(summary.headline)}</h4>` : ""}
      <div class="race-summary-body is-clamped" id="raceSummaryBody-${escapeHtml(round.id)}">${paragraphs}</div>
      <button type="button" class="race-summary-toggle hidden" aria-expanded="false"
        aria-controls="raceSummaryBody-${escapeHtml(round.id)}">Read more</button>
    </section>`;
}

// Short summaries show in full; longer ones show a couple of lines and a Read more button.
// A summary drawn while its tab is hidden has no size yet, so it stays clamped until it can be measured.
function measureRaceSummary(section) {
  const body = section.querySelector(".race-summary-body");
  const toggle = section.querySelector(".race-summary-toggle");
  if (!body || !toggle || toggle.getAttribute("aria-expanded") === "true") return;
  body.classList.add("is-clamped");
  if (!body.clientWidth) {
    toggle.classList.remove("hidden");
    return;
  }
  const overflows = body.scrollHeight > body.clientHeight + 2;
  body.classList.toggle("is-clamped", overflows);
  toggle.classList.toggle("hidden", !overflows);
}

// Measure again whenever a summary's width changes: when its tab opens, the phone turns, or the window resizes.
const raceSummaryWidths = new WeakMap();
const raceSummaryObserver = typeof ResizeObserver === "function"
  ? new ResizeObserver((entries) => {
    entries.forEach((entry) => {
      const width = Math.round(entry.contentRect.width);
      if (raceSummaryWidths.get(entry.target) === width) return;
      raceSummaryWidths.set(entry.target, width);
      measureRaceSummary(entry.target);
    });
  })
  : null;

function setupRaceSummaryToggles(root) {
  root.querySelectorAll(".race-summary").forEach((section) => {
    const body = section.querySelector(".race-summary-body");
    const toggle = section.querySelector(".race-summary-toggle");
    toggle.addEventListener("click", () => {
      const expand = toggle.getAttribute("aria-expanded") !== "true";
      toggle.setAttribute("aria-expanded", String(expand));
      toggle.textContent = expand ? "Show less" : "Read more";
      body.classList.toggle("is-clamped", !expand);
      if (!expand) measureRaceSummary(section);
    });
    measureRaceSummary(section);
    raceSummaryObserver?.observe(section);
  });
}

if (!raceSummaryObserver) {
  let raceSummaryResizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(raceSummaryResizeTimer);
    raceSummaryResizeTimer = setTimeout(() => document.querySelectorAll(".race-summary").forEach(measureRaceSummary), 150);
  });
}

function getSummaryAdminRound() {
  const season = getAdminSeason();
  const round = season?.schedule.find((item) => item.id === document.getElementById("uploadRound").value);
  return { season, round, rows: round ? season.results?.[round.id] || [] : [] };
}

function fillRaceSummaryEditor() {
  const { round, rows } = getSummaryAdminRound();
  const headline = document.getElementById("raceSummaryHeadline");
  const body = document.getElementById("raceSummaryText");
  const status = document.getElementById("raceSummaryStatus");
  const summary = round ? getRaceSummary(round, rows) : null;
  headline.value = summary?.headline || "";
  body.value = summary?.body || "";
  const ready = Boolean(summary);
  [headline, body, document.getElementById("saveRaceSummaryBtn")].forEach((input) => { input.disabled = !ready; });
  document.getElementById("resetRaceSummaryBtn").disabled = !summary?.custom;
  status.classList.remove("error");
  status.textContent = !round ? "" : !ready ? "Upload results for this round first." : summary.custom ? "Edited summary." : "Written from the results.";
}

document.getElementById("saveRaceSummaryBtn").addEventListener("click", async () => {
  if (useFirebase && !adminUser) return alert("Login required.");
  const { season, round, rows } = getSummaryAdminRound();
  const status = document.getElementById("raceSummaryStatus");
  if (!round) return;
  const headline = document.getElementById("raceSummaryHeadline").value.trim().slice(0, RACE_SUMMARY_LIMITS.headline);
  const body = document.getElementById("raceSummaryText").value.replace(/\r\n?/g, "\n").trim().slice(0, RACE_SUMMARY_LIMITS.body);
  const built = buildRaceSummary(round, rows);
  const unchanged = built && headline === built.headline && body === built.body;
  const previous = round.summary ?? null;
  // Saving the written text unchanged keeps it automatic; clearing both boxes goes back to it too.
  round.summary = unchanged || (!headline && !body) ? null : { headline, body };
  status.classList.remove("error");
  status.textContent = "Saving…";
  try {
    await saveScheduleItem(round, season);
    renderResults();
    fillRaceSummaryEditor();
    status.textContent = round.summary ? "Summary saved." : "Using the summary written from the results.";
  } catch (error) {
    round.summary = previous;
    console.error("Could not save race summary", error);
    status.classList.add("error");
    status.textContent = `Could not save summary: ${error.message || String(error)}`;
  }
});

document.getElementById("resetRaceSummaryBtn").addEventListener("click", async () => {
  if (useFirebase && !adminUser) return alert("Login required.");
  const { season, round } = getSummaryAdminRound();
  if (!round?.summary) return;
  if (!confirm("Replace your edited summary with the one written from the results?")) return;
  const status = document.getElementById("raceSummaryStatus");
  const previous = round.summary;
  round.summary = null;
  status.classList.remove("error");
  status.textContent = "Saving…";
  try {
    await saveScheduleItem(round, season);
    renderResults();
    fillRaceSummaryEditor();
  } catch (error) {
    round.summary = previous;
    console.error("Could not reset race summary", error);
    status.classList.add("error");
    status.textContent = `Could not save summary: ${error.message || String(error)}`;
  }
});

const SEASON_SELECTOR_IDS = ["scheduleSeasonSelect", "standingsSeasonSelect", "resultsSeasonSelect"];

function syncSeasonSelectors() {
  SEASON_SELECTOR_IDS.forEach((id) => {
    const selector = document.getElementById(id);
    if (selector) selector.value = selectedSeasonId || "";
  });
}

function renderSeasonSelector() {
  const selectors = SEASON_SELECTOR_IDS.map((id) => document.getElementById(id)).filter(Boolean);
  if (!selectors.length) return;
  // Same order as the season order set in Admin (Season 1 first).
  const seasons = seasonsOldestFirst();
  if (!seasons.some((season) => season.id === selectedSeasonId)) selectedSeasonId = data.activeSeasonId;
  const options = seasons
    .map((season) => `<option value="${escapeHtml(season.id)}">${escapeHtml(season.label)}</option>`)
    .join("");
  selectors.forEach((selector) => {
    selector.innerHTML = options;
    selector.value = selectedSeasonId || "";
  });
}

function renderDrivers() {
  rivalStandingsCache = new WeakMap();
  const standings = computeStandings();
  const awards = allAwards();
  const grid = document.getElementById("driversGrid");
  // Members who filled in the Driver Hub but haven't raced this season yet still get a card.
  const racedNames = new Set(standings.map((d) => normalizeDriverName(d.name)));
  const newcomers = driverProfiles
    .filter((profile) => profile.iracingName && !racedNames.has(normalizeDriverName(profile.iracingName)))
    .sort((a, b) => a.iracingName.localeCompare(b.iracingName));
  if (!standings.length && !newcomers.length) {
    grid.innerHTML = `<p class="muted">No drivers yet.</p>`;
    return;
  }
  const header = (name, profile, prefix = "") => `<div class="driver-card-top">
      ${driverPhotoHtml(name, profile?.uid)}
      <div class="driver-card-title">
        <div class="driver-card-head">
          <div class="name">${prefix}${escapeHtml(name)}</div>
          ${profile?.carNumber ? `<span class="driver-car-number" title="Car number">#${escapeHtml(profile.carNumber)}</span>` : ""}
        </div>
        ${renderDriverTagline(profile)}
      </div>
    </div>`;
  const racedCards = standings.map((d, i) => {
    const profile = profileForDriver(d.name);
    return `<div class="driver-card${isMyDriverName(d.name) ? " mine" : ""}">
      ${header(d.name, profile, `${i + 1}. `)}
      <div class="stat-line"><span>Points</span><strong>${d.points}</strong></div>
      <div class="stat-line"><span>Wins</span><span>${d.wins}</span></div>
      <div class="stat-line"><span>Podiums</span><span>${d.podiums}</span></div>
      <div class="stat-line"><span>Starts</span><span>${d.starts}</span></div>
      <div class="stat-line"><span>iRating</span><span>${d.irating == null ? "–" : d.irating.toLocaleString()}</span></div>
      <div class="stat-line"><span>Best finish</span><span>${d.best}</span></div>
      ${renderRivalLine(d.name, profile)}
      ${renderDriverBio(profile)}
      ${renderDriverAwards(d.name, awards)}
    </div>`;
  });
  const newcomerCards = newcomers.map((profile) => {
    const stats = syncedDriverStats(profile.iracingName);
    return `<div class="driver-card${isMyDriverName(profile.iracingName) ? " mine" : ""}">
      ${header(profile.iracingName, profile)}
      <div class="stat-line"><span>Starts</span><span>0 this season</span></div>
      <div class="stat-line"><span>iRating</span><span>${stats?.irating == null ? "–" : stats.irating.toLocaleString()}</span></div>
      ${renderRivalLine(profile.iracingName, profile)}
      ${renderDriverBio(profile)}
      ${renderDriverAwards(profile.iracingName, awards)}
    </div>`;
  });
  grid.innerHTML = [...racedCards, ...newcomerCards].join("");
}

function renderHub() {
  const feed = document.getElementById("hubFeed");
  const readTopicSelect = document.getElementById("hubReadTopic");
  const topics = data.hubTopics || defaultData.hubTopics;
  initializeHubReadState();
  const unreadCountsByTopic = new Map();
  if (hubMessageSourceReady) {
    (data.messages || []).forEach((message) => {
      if (isHubMessageRead(message)) return;
      const topic = message.topic || "General";
      unreadCountsByTopic.set(topic, (unreadCountsByTopic.get(topic) || 0) + 1);
    });
  }
  const readTopics = [...new Set([
    ...topics,
    ...(data.messages || []).map((message) => message.topic || "General")
  ])];
  if (readTopicSelect) {
    hubReadTopic = readTopics.includes(hubReadTopic) ? hubReadTopic : readTopics[0];
    readTopicSelect.innerHTML = readTopics
      .map((topic) => {
        const unreadCount = unreadCountsByTopic.get(topic) || 0;
        const current = topic === hubReadTopic;
        const countLabel = unreadCount > 99 ? "99+" : String(unreadCount);
        return `<button type="button" class="hub-topic-chip${current ? " active" : ""}${unreadCount ? " has-unread" : ""}" data-topic="${escapeHtml(topic)}" aria-pressed="${current}">${escapeHtml(topic)}${unreadCount
          ? ` <span class="hub-topic-count" aria-label="${unreadCount} new">${countLabel}</span>`
          : ""}</button>`;
      })
      .join("");
  }
  document.getElementById("hubFeedHeading").textContent = `${hubReadTopic} chat`;
  if (hubReplyTo && hubReplyTo.topic !== hubReadTopic) setHubReply(null);
  const msgs = (data.messages || [])
    .filter((message) => (message.topic || "General") === hubReadTopic)
    .slice()
    .sort((a, b) => b.ts - a.ts);
  const visibleMessages = msgs.slice(0, hubVisibleMessageCount);
  const hasMoreMessages = useFirebase
    ? hubHasMoreMessages
    : hubVisibleMessageCount < msgs.length;
  const historyStatus = hubLoadingOlderMessages
    ? "Loading older messages…"
    : hubHistoryLoadError || (hasMoreMessages
      ? "Scroll down to load older messages."
      : visibleMessages.length
        ? "You’ve reached the oldest message."
        : "");
  feed.innerHTML = `${visibleMessages.length
    ? visibleMessages
    .map(
      (m) => `<div class="hub-message${mentionsMe(m) || isReplyToMe(m) ? " hub-message-mentioned" : ""}" data-message-id="${escapeHtml(m.id)}">
      <div class="meta"><span class="hub-message-author"><strong>${escapeHtml(m.name)}</strong>${m.admin ? '<span class="chat-admin-tag">Admin</span>' : ""}</span><span>${new Date(m.ts).toLocaleString()}</span></div>
      ${m.replyTo ? `<button type="button" class="hub-reply-quote" data-jump-to="${escapeHtml(m.replyTo.id)}" aria-label="Show the message from ${escapeHtml(m.replyTo.name)} this replies to"><span class="hub-reply-quote-name">↩ ${escapeHtml(m.replyTo.name)}</span><span class="hub-reply-quote-text">${escapeHtml(m.replyTo.text)}</span></button>` : ""}
      ${m.text ? `<div class="body">${renderMessageBody(m)}</div>` : ""}
      ${m.thumb ? `<button type="button" class="hub-message-image" data-chat-image="${escapeHtml(m.id)}" aria-label="Open picture from ${escapeHtml(m.name)}"><img src="${m.thumb}" alt="" loading="lazy" /></button>` : ""}
      ${chatMessageActionsHtml(m)}
    </div>`
    )
    .join("")
    : `<p class="muted">No messages in ${escapeHtml(hubReadTopic)} yet. Start the conversation by posting a message.</p>`}
    ${historyStatus
      ? `<p class="hub-history-status muted small" role="status" aria-live="polite">${historyStatus}</p>`
      : ""}`;
  updateHubUnreadIndicators();
  maybeLoadOlderHubMessages();
}

function isReplyToMe(message) {
  return Boolean(message.replyTo) && isMyDriverName(message.replyTo.name);
}

function chatMessageActionsHtml(message) {
  const me = myReactionId();
  const reactions = CHAT_REACTIONS.map(({ key, emoji, label }) => {
    const ids = message.reactions?.[key] || [];
    const mine = Boolean(me) && ids.includes(me);
    return `<button type="button" class="hub-reaction${mine ? " mine" : ""}" data-react="${key}" data-message="${escapeHtml(message.id)}" aria-pressed="${mine}" aria-label="${label}${ids.length ? `, ${ids.length}` : ""}" title="${label}">${emoji}${ids.length ? `<span class="hub-reaction-count">${ids.length}</span>` : ""}</button>`;
  }).join("");
  return `<div class="hub-message-actions">${reactions}<button type="button" class="hub-reply-btn" data-reply="${escapeHtml(message.id)}">↩ Reply</button></div>`;
}

// Signed-in accounts react under their account id; the local (no-Firebase) mode uses one fixed id.
function myReactionId() {
  return useFirebase ? authUser?.uid || "" : "local";
}

function findChatMessage(messageId) {
  return hubLoadedMessages.get(messageId) || (data.messages || []).find((m) => m.id === messageId);
}

async function toggleChatReaction(messageId, kind) {
  const me = myReactionId();
  if (!me) {
    alert("Sign in to react to messages.");
    return;
  }
  const message = findChatMessage(messageId);
  if (!message) return;
  message.reactions = normalizeReactions(message.reactions);
  const had = message.reactions[kind].includes(me);
  const apply = (add) => {
    const list = message.reactions[kind].filter((id) => id !== me);
    message.reactions[kind] = add ? [...list, me] : list;
  };
  apply(!had);
  renderHub();
  if (!useFirebase) {
    saveLocal();
    return;
  }
  try {
    await updateDoc(doc(db, "messages", messageId), {
      [`reactions.${kind}`]: had ? arrayRemove(me) : arrayUnion(me)
    });
  } catch (error) {
    console.error("Could not save the reaction", error);
    apply(had);
    renderHub();
    alert(error?.code === "permission-denied"
      ? "Reaction not saved: Firestore denied the write. Publish the current firestore.rules."
      : `Reaction not saved: ${error.message || String(error)}`);
  }
}

// The message the composer is replying to, or null.
let hubReplyTo = null;

function setHubReply(message) {
  hubReplyTo = message
    ? {
      id: message.id,
      name: message.name,
      topic: message.topic || "General",
      // Cut by characters, not code units, so an emoji is never split in half.
      text: Array.from((message.text || (message.thumb ? "📷 Picture" : "")).replace(/\s+/g, " "))
        .slice(0, CHAT_REPLY_QUOTE_CHARS).join("")
    }
    : null;
  const bar = document.getElementById("hubReplyBar");
  bar.hidden = !hubReplyTo;
  document.getElementById("hubReplyName").textContent = hubReplyTo ? hubReplyTo.name : "";
  document.getElementById("hubReplyText").textContent = hubReplyTo ? hubReplyTo.text : "";
}

function jumpToChatMessage(messageId) {
  const el = [...document.querySelectorAll("#hubFeed [data-message-id]")]
    .find((node) => node.dataset.messageId === messageId);
  if (!el) {
    alert("That message is older than what's loaded. Scroll down to load older messages.");
    return;
  }
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.classList.remove("hub-message-flash");
  void el.offsetWidth;
  el.classList.add("hub-message-flash");
}

function maybeLoadOlderHubMessages() {
  if (!hubMessageSourceReady || hubLoadingOlderMessages || hubHistoryLoadError) return;
  if (!document.getElementById("hub").classList.contains("active")) return;
  const hasMoreMessages = useFirebase
    ? hubHasMoreMessages
    : hubVisibleMessageCount < (data.messages || []).filter(
      (message) => (message.topic || "General") === hubReadTopic
    ).length;
  if (!hasMoreMessages) return;
  const feed = document.getElementById("hubFeed");
  if (feed.getBoundingClientRect().bottom <= window.innerHeight + 200) {
    loadOlderHubMessages();
  }
}

async function loadOlderHubMessages() {
  if (hubLoadingOlderMessages) return;
  hubLoadingOlderMessages = true;
  renderHub();
  try {
    if (useFirebase) {
      if (!hubOlderCursor || !hubHasMoreMessages) {
        hubHasMoreMessages = false;
        return;
      }
      const olderSnapshot = await getDocs(query(
        collection(db, "messages"),
        orderBy("ts", "desc"),
        startAfter(hubOlderCursor),
        limit(HUB_CHAT_PAGE_SIZE)
      ));
      olderSnapshot.docs.forEach((messageDoc) => {
        hubLoadedMessages.set(
          messageDoc.id,
          normalizeChatMessage(messageDoc.id, messageDoc.data())
        );
      });
      data.messages = [...hubLoadedMessages.values()].sort((a, b) => b.ts - a.ts);
      if (olderSnapshot.docs.length) {
        hubOlderCursor = olderSnapshot.docs[olderSnapshot.docs.length - 1];
        hubVisibleMessageCount += olderSnapshot.docs.length;
      }
      hubOlderPageLoaded = true;
      hubHasMoreMessages = olderSnapshot.docs.length === HUB_CHAT_PAGE_SIZE;
    } else {
      hubVisibleMessageCount += HUB_CHAT_PAGE_SIZE;
    }
  } catch (error) {
    console.error("Could not load older Group Chat messages", error);
    hubHistoryLoadError = "Could not load older messages. Scroll to retry.";
  } finally {
    hubLoadingOlderMessages = false;
    renderHub();
  }
}

function loadHubDisplayName() {
  try {
    document.getElementById("hubName").value = localStorage.getItem(HUB_NAME_KEY) || "";
  } catch (error) {
    console.error("Could not load saved Group Chat display name", error);
  }
}

function persistHubDisplayName(name) {
  const displayName = name.trim();
  if (!displayName) return;
  try {
    localStorage.setItem(HUB_NAME_KEY, displayName);
  } catch (error) {
    console.error("Could not save Group Chat display name", error);
  }
}

function isHubMessageRead(message) {
  if (hubSeenMessageIds.has(message.id)) return true;
  const upTo = hubSyncedReadUpTo[message.topic || "General"];
  return typeof upTo === "number" && message.ts <= upTo;
}

// Follows the member's read markers so reading on one device clears the counts on the others.
function listenChatReads(user) {
  if (chatReadsUid === (user?.uid || null)) return;
  unsubChatReads?.();
  unsubChatReads = null;
  chatReadsUid = user?.uid || null;
  hubSyncedReadUpTo = {};
  if (!user || !useFirebase) return;
  unsubChatReads = onSnapshot(doc(db, "chatReads", user.uid), (snap) => {
    const topics = snap.exists() ? snap.data().topics : null;
    hubSyncedReadUpTo = topics && typeof topics === "object" ? { ...topics } : {};
    if (hubMessageSourceReady) {
      // The viewer is reading this topic right now, so anything newer here is read too.
      if (document.getElementById("hub").classList.contains("active") && hubReadTopic) markHubTopicRead(hubReadTopic);
      renderHub();
    }
  }, (error) => console.error("Could not follow chat read markers", error));
}

function saveSyncedTopicRead(topic, upTo) {
  if (!useFirebase || !authUser || chatReadsUid !== authUser.uid) return;
  if (!(upTo > (hubSyncedReadUpTo[topic] || 0))) return;
  hubSyncedReadUpTo[topic] = upTo;
  setDoc(doc(db, "chatReads", authUser.uid), { topics: { [topic]: upTo }, updatedAt: Date.now() }, { merge: true })
    .catch((error) => console.error("Could not sync chat read marker", error));
}

function persistHubReadState() {
  try {
    localStorage.setItem(HUB_READ_STATE_KEY, JSON.stringify([...hubSeenMessageIds]));
  } catch (error) {
    console.error("Could not save Group Chat read state", error);
  }
}

function initializeHubReadState() {
  if (!hubMessageSourceReady || hubReadStateInitialized) return;
  hubReadStateInitialized = true;
  try {
    const stored = localStorage.getItem(HUB_READ_STATE_KEY);
    if (stored === null) {
      hubSeenMessageIds = new Set((data.messages || []).map((message) => message.id));
      persistHubReadState();
      return;
    }
    const ids = JSON.parse(stored);
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) {
      throw new Error("Saved Group Chat read state is invalid.");
    }
    hubSeenMessageIds = new Set(ids);
  } catch (error) {
    console.error("Could not load Group Chat read state", error);
    hubSeenMessageIds = new Set((data.messages || []).map((message) => message.id));
    persistHubReadState();
  }
}

function updateHubUnreadIndicators() {
  const badge = document.getElementById("hubUnreadBadge");
  const status = document.getElementById("hubUnreadStatus");
  if (!hubMessageSourceReady) {
    badge.hidden = true;
    document.getElementById("tabHubUnreadBadge").hidden = true;
    status.hidden = true;
    return;
  }
  initializeHubReadState();
  const unreadCount = (data.messages || []).filter((message) => !isHubMessageRead(message)).length;
  badge.textContent = unreadCount > 99 ? "99+" : String(unreadCount);
  badge.hidden = unreadCount === 0;
  badge.setAttribute("aria-label", `${unreadCount} new chat message${unreadCount === 1 ? "" : "s"}`);
  const tabBadge = document.getElementById("tabHubUnreadBadge");
  tabBadge.textContent = badge.textContent;
  tabBadge.hidden = badge.hidden;
  status.textContent = unreadCount ? `${unreadCount} new message${unreadCount === 1 ? "" : "s"}` : "";
  status.hidden = unreadCount === 0;
}

function markHubTopicRead(topic) {
  if (!topic || !hubMessageSourceReady) return;
  initializeHubReadState();
  let changed = false;
  let newest = 0;
  (data.messages || []).forEach((message) => {
    if ((message.topic || "General") !== topic) return;
    newest = Math.max(newest, message.ts || 0);
    if (!hubSeenMessageIds.has(message.id)) {
      hubSeenMessageIds.add(message.id);
      changed = true;
    }
  });
  if (changed) persistHubReadState();
  saveSyncedTopicRead(topic, newest);
  updateHubUnreadIndicators();
}

function dailyItemHtml(item, heading) {
  if (!item.isPoll) {
    return `<div class="daily-message-heading">${heading}</div>
      <p class="daily-message-text">${escapeHtml(item.text)}</p>`;
  }
  if (item.results) return pollResultsHtml(item);
  // Votes for an option an admin later removed no longer count.
  const pollVotes = (data.dailyVotes || []).filter((vote) => vote.pollId === item.id);
  const votes = pollVotes.filter((vote) => vote.optionIndex < (item.options || []).length);
  const choice = myPollChoice(item);
  const voted = choice !== null;
  const canVote = getVoterId() !== null;
  const total = votes.length;
  return `<div class="daily-message-heading">${heading}</div>
    <p class="daily-message-text">${escapeHtml(item.text)}</p>
    <div class="daily-poll-options">${(item.options || []).map((option, index) => {
      const count = votes.filter((vote) => vote.optionIndex === index).length;
      const percent = total ? Math.round((count / total) * 100) : 0;
      const chosen = index === choice;
      const pending = !chosen && pollPending.get(item.id) === index;
      return `<button type="button" class="daily-poll-option${chosen ? " chosen" : ""}${pending ? " pending" : ""}" data-poll-id="${escapeHtml(item.id)}" data-option-index="${index}" aria-pressed="${chosen}"${pending ? ' title="Tap again to confirm"' : ""}${canVote ? "" : " disabled"}>
        <span>${escapeHtml(option)}</span><strong>${count} · ${percent}%</strong>
      </button>`;
    }).join("")}</div>
    <p class="muted small daily-poll-total">${total} ${total === 1 ? "vote" : "votes"}${voted ? " · Thanks for voting!" : canVote ? "" : " · Members only"}</p>`;
}

function pollResultsHtml(poll) {
  const tally = pollTally(poll);
  const top = Math.max(0, ...tally.counts);
  const breakdown = (poll.options || []).map((option, index) => {
    const count = tally.counts[index];
    const percent = tally.total ? Math.round((count / tally.total) * 100) : 0;
    const winner = tally.total && count === top;
    return `<span class="daily-poll-mini${winner ? " winner" : ""}">${escapeHtml(option)} ${percent}%</span>`;
  }).join("");
  return `<div class="daily-poll-results-compact">
    <div class="daily-message-heading">Poll results</div>
    <p class="daily-poll-question">${escapeHtml(poll.text)}</p>
    <p class="daily-poll-summary">${tally.total ? "🏆 " : ""}${escapeHtml(pollResultSummary(poll, tally))}</p>
    ${tally.total ? `<div class="daily-poll-breakdown">${breakdown}</div>` : ""}
  </div>`;
}

// The option index this member voted for in a poll, or null. Falls back to the choice saved on this
// device while the votes are still loading (older saves only stored "1", which says nothing about the option).
function pollChoiceKey(pollId, voterId) {
  return `broski_poll_vote_${pollId}_${voterId}`;
}

function myPollChoice(poll) {
  const voterId = getVoterId();
  if (!voterId) return null;
  const mine = (data.dailyVotes || []).find((vote) => vote.pollId === poll.id && vote.voterId === voterId);
  const optionCount = (poll.options || []).length;
  if (mine) return mine.optionIndex < optionCount ? mine.optionIndex : null;
  const saved = localStorage.getItem(pollChoiceKey(poll.id, voterId));
  const index = saved === null ? NaN : Number(saved);
  return Number.isInteger(index) && index < optionCount ? index : null;
}

// The daily message first, then the extra messages and polls in the order they were added.
function renderDailyMessage() {
  const card = document.getElementById("dailyMessageCard");
  const message = data.dailyMessage?.text ? data.dailyMessage : null;
  // Posts an admin removed from the home page stay in the admin list until deleted.
  const posts = (data.dailyPosts || []).filter((post) => post.text && !post.hidden);
  if (!message && !posts.length) {
    card.classList.add("hidden");
    card.innerHTML = "";
    return;
  }
  card.classList.remove("hidden");
  const sections = [];
  if (message) sections.push(dailyItemHtml(message, message.isPoll ? "Daily poll" : "Daily message"));
  posts.forEach((post) => sections.push(dailyItemHtml(post, post.isPoll ? "Poll" : "Message")));
  card.innerHTML = sections.map((html) => `<section class="daily-item">${html}</section>`).join("");
  card.querySelectorAll(".daily-poll-option").forEach((button) => {
    button.addEventListener("click", async () => {
      const pollId = button.dataset.pollId;
      const index = Number(button.dataset.optionIndex);
      const poll = dailyPolls().find((item) => item.id === pollId);
      // Like the race RSVP: a first vote counts on one tap. Changing it takes two taps: the first
      // only marks the new option. Tapping your current vote cancels a pending change.
      const current = poll ? myPollChoice(poll) : null;
      if (!poll || current === index) {
        pollPending.delete(pollId);
        renderDailyMessage();
        return;
      }
      if (current !== null && pollPending.get(pollId) !== index) {
        pollPending.set(pollId, index);
        renderDailyMessage();
        return;
      }
      pollPending.delete(pollId);
      try {
        await castDailyPollVote(pollId, index);
      } catch (error) {
        alert(`Could not save your vote: ${error.message}`);
      }
    });
  });
}

// Id of the post whose edit form is open in the admin list, so live updates don't wipe what's being typed.
let editingDailyPostId = null;

function parsePollOptions(value) {
  return value.split("\n").map((option) => option.trim()).filter(Boolean);
}

function adminDailyPostHtml(post) {
  const id = escapeHtml(post.id);
  if (post.id === editingDailyPostId) {
    return `<div class="daily-post-admin-item editing" data-daily-post="${id}">
      <div class="form-row">
        <label for="editDailyPostText">${post.isPoll ? "Poll question" : "Message"}</label>
        <textarea id="editDailyPostText" rows="3" maxlength="500">${escapeHtml(post.text)}</textarea>
      </div>
      ${post.isPoll ? `<div class="form-row">
        <label for="editDailyPostOptions">Poll options (one per line, up to 10)</label>
        <textarea id="editDailyPostOptions" rows="4" maxlength="500">${escapeHtml((post.options || []).join("\n"))}</textarea>
      </div>` : ""}
      <div class="btn-row">
        <button type="button" class="btn small primary" data-save-daily-post="${id}">Save</button>
        <button type="button" class="btn small ghost" data-cancel-daily-post>Cancel</button>
      </div>
    </div>`;
  }
  const tally = post.isPoll ? pollTally(post) : { counts: [], total: 0 };
  const options = post.isPoll ? `<ul class="daily-post-admin-options">${(post.options || []).map((option, index) => {
    const count = tally.counts[index];
    const percent = tally.total ? Math.round((count / tally.total) * 100) : 0;
    return `<li><span>${escapeHtml(option)}</span><strong>${count} · ${percent}%</strong></li>`;
  }).join("")}</ul>` : "";
  const heading = post.isPoll ? `Poll · ${tally.total} ${tally.total === 1 ? "vote" : "votes"}` : "Message";
  const resultsButton = post.isPoll
    ? `<button type="button" class="btn small ${post.results ? "ghost" : "primary"}" data-poll-results="${id}">${post.results ? "Reopen voting" : "Post results"}</button>`
    : "";
  return `<div class="daily-post-admin-item${post.hidden ? " is-hidden" : ""}" data-daily-post="${id}">
    <div class="daily-message-heading">${heading}${post.results ? ` <span class="badge">Results posted</span>` : ""}${post.hidden ? ` <span class="badge">Not on home page</span>` : ""}</div>
    <p class="daily-message-text">${escapeHtml(post.text)}</p>
    ${options}
    <div class="btn-row">
      ${resultsButton}
      <button type="button" class="btn small ghost" data-edit-daily-post="${id}">Edit</button>
      <button type="button" class="btn small ghost" data-toggle-daily-post="${id}">${post.hidden ? "Show on home page" : "Remove from home page"}</button>
      <button type="button" class="btn small danger" data-delete-daily-post="${id}">Delete</button>
    </div>
  </div>`;
}

function renderAdminDailyPosts() {
  const list = document.getElementById("adminDailyPostList");
  if (!list) return;
  const posts = data.dailyPosts || [];
  if (editingDailyPostId && !posts.some((post) => post.id === editingDailyPostId)) editingDailyPostId = null;
  // Keep an open edit form as it is while votes or other posts change underneath it.
  if (editingDailyPostId && list.querySelector("#editDailyPostText")) return;
  if (!posts.length) {
    list.innerHTML = `<p class="muted small">Nothing added yet.</p>`;
    return;
  }
  list.innerHTML = posts.map(adminDailyPostHtml).join("");
  const requireAdmin = () => {
    if (useFirebase && !adminUser) {
      alert("Login required.");
      return false;
    }
    return true;
  };
  list.querySelectorAll("[data-edit-daily-post]").forEach((button) => {
    button.addEventListener("click", () => {
      editingDailyPostId = button.dataset.editDailyPost;
      renderAdminDailyPosts();
      list.querySelector("#editDailyPostText")?.focus();
    });
  });
  list.querySelectorAll("[data-cancel-daily-post]").forEach((button) => {
    button.addEventListener("click", () => {
      editingDailyPostId = null;
      list.innerHTML = "";
      renderAdminDailyPosts();
    });
  });
  list.querySelectorAll("[data-save-daily-post]").forEach((button) => {
    button.addEventListener("click", async () => {
      if (!requireAdmin()) return;
      const postId = button.dataset.saveDailyPost;
      const post = posts.find((item) => item.id === postId);
      if (!post) return;
      const text = list.querySelector("#editDailyPostText").value.trim();
      if (!text) return alert("Enter a message.");
      const changes = { text };
      if (post.isPoll) {
        const options = parsePollOptions(list.querySelector("#editDailyPostOptions").value);
        if (options.length < 2 || options.length > 10) return alert("A poll needs between 2 and 10 options.");
        const optionsChanged = options.join("\n") !== (post.options || []).join("\n");
        const hasVotes = (data.dailyVotes || []).some((vote) => vote.pollId === post.id);
        if (optionsChanged && hasVotes &&
          !confirm("This poll already has votes. Votes stay with the option in the same position (1st, 2nd, ...), and votes for a removed option are dropped. Save anyway?")) return;
        changes.options = options;
      }
      button.disabled = true;
      try {
        editingDailyPostId = null;
        list.innerHTML = "";
        await updateDailyPost(postId, changes);
        renderAdminDailyPosts();
      } catch (error) {
        editingDailyPostId = postId;
        button.disabled = false;
        renderAdminDailyPosts();
        alert(`Could not save it: ${error.message}`);
      }
    });
  });
  list.querySelectorAll("[data-poll-results]").forEach((button) => {
    button.addEventListener("click", () => {
      if (!requireAdmin()) return;
      const post = posts.find((item) => item.id === button.dataset.pollResults);
      if (post) handlePollResultsButton(post, button);
    });
  });
  list.querySelectorAll("[data-toggle-daily-post]").forEach((button) => {
    button.addEventListener("click", async () => {
      if (!requireAdmin()) return;
      const post = posts.find((item) => item.id === button.dataset.toggleDailyPost);
      if (!post) return;
      button.disabled = true;
      try {
        await updateDailyPost(post.id, { hidden: !post.hidden });
      } catch (error) {
        button.disabled = false;
        alert(`Could not update it: ${error.message}`);
      }
    });
  });
  list.querySelectorAll("[data-delete-daily-post]").forEach((button) => {
    button.addEventListener("click", async () => {
      if (!requireAdmin()) return;
      if (!confirm("Delete this for good? It can't be brought back.")) return;
      try {
        await deleteDailyPost(button.dataset.deleteDailyPost);
      } catch (error) {
        alert(`Could not delete it: ${error.message}`);
      }
    });
  });
}

async function handlePollResultsButton(poll, button) {
  if (poll.results && !confirm(`Take the results of "${poll.text}" off the home page and reopen voting?`)) return;
  button.disabled = true;
  try {
    if (poll.results) await setPollResults(poll.id, null);
    else await confirmAndPostPollResults(poll);
  } catch (error) {
    alert(`Could not update the poll: ${error.message}`);
  } finally {
    button.disabled = false;
  }
}

// The Post results button for the daily poll, shown only while the daily message is a poll.
function renderAdminDailyPollResults() {
  const button = document.getElementById("dailyPollResultsBtn");
  if (!button) return;
  const poll = data.dailyMessage?.isPoll ? data.dailyMessage : null;
  button.classList.toggle("hidden", !poll);
  button.textContent = poll?.results ? "Reopen daily poll voting" : "Post daily poll results";
}

function renderAdmin() {
  const login = document.getElementById("adminLogin");
  const panel = document.getElementById("adminPanel");
  const mode = document.getElementById("adminModeHint");
  if (useFirebase) {
    mode.textContent = authUser && !isFirebaseAdmin(authUser)
      ? `You're signed in as ${getIdentityName() || authUser.email}, which isn't an admin account. Ask an admin to add your email, or sign in with an admin account below.`
      : "Sign in with an admin account.";
    document.getElementById("loginEmailRow").classList.remove("hidden");
    document.getElementById("adminEmail").required = true;
    const verifyBox = document.getElementById("adminVerifyBox");
    const needsVerify = needsAdminVerification();
    verifyBox.classList.toggle("hidden", !needsVerify);
    if (needsVerify) {
      document.getElementById("adminVerifyText").textContent =
        `${authUser.email} is on the Admins list. Verify this email address once to unlock Admin.`;
    }
    if (isFirebaseAdmin()) {
      login.classList.add("hidden");
      panel.classList.remove("hidden");
      fillAdminForms();
      refreshAdminList();
      refreshProtests().catch((error) => {
        console.error("Could not load protests", error);
        document.getElementById("adminProtestList").innerHTML =
          `<p class="error small">Could not load protests: ${escapeHtml(error.message || String(error))}</p>`;
      });
    } else {
      login.classList.toggle("hidden", needsVerify);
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
      renderAdminProtests();
    } else {
      login.classList.remove("hidden");
      panel.classList.add("hidden");
    }
  }
}

function updateSeasonSetupButton() {
  const label = document.getElementById("newSeasonLabel").value.trim();
  document.getElementById("createSeasonBtn").textContent = label
    ? "Add season"
    : getAdminSeason()
      ? "Save selected season timing"
      : "Add season";
}

function fillAdminForms() {
  const season = getAdminSeason();
  const seasonOptions = seasonsOldestFirst()
    .map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.label)}${item.id === data.activeSeasonId ? " (Current)" : ""}</option>`)
    .join("");
  const adminSeasonSelect = document.getElementById("adminSeasonSelect");
  adminSeasonSelect.innerHTML = seasonOptions;
  adminSeasonSelect.value = season?.id || "";
  document.getElementById("makeCurrentSeasonBtn").disabled = !season || season.id === data.activeSeasonId;
  document.getElementById("editSeasonLabel").value = season?.label || "";
  document.getElementById("seasonAwards").checked = Boolean(season) && season.awards !== false;
  document.getElementById("seasonAwards").disabled = !season;
  document.getElementById("editSeasonContext").textContent =
    season ? `Editing ${season.label}.` : "Add a season before editing season details.";
  document.getElementById("saveSelectedSeasonBtn").disabled = !season;
  document.getElementById("deleteSelectedSeasonBtn").disabled = !season;
  const order = seasonsOldestFirst();
  const slot = season ? order.indexOf(season) : -1;
  document.getElementById("seasonOrderContext").textContent =
    slot >= 0 ? `Season ${slot + 1} of ${order.length}` : "";
  document.getElementById("moveSeasonEarlierBtn").disabled = slot <= 0;
  document.getElementById("moveSeasonLaterBtn").disabled = slot < 0 || slot >= order.length - 1;
  const restoreDemoButton = document.getElementById("restoreDemoSeasonBtn");
  restoreDemoButton.disabled = data.seasons.some((item) => item.id === DEMO_SEASON_ID);
  restoreDemoButton.textContent = restoreDemoButton.disabled
    ? "Demo season already added"
    : "Restore original demo season";
  document.getElementById("adminSeasonContext").textContent =
    `Editing ${season?.label || "no season"} · Public current season: ${data.seasonLabel || "None"}`;
  renderSeasonCars();
  const schedule = season?.schedule || [];
  const uploadRoundSelect = document.getElementById("uploadRound");
  const previousUploadRoundId = uploadRoundSelect.value;
  const opts = schedule
    .slice()
    .sort((a, b) => a.round - b.round)
    .map((s) => `<option value="${s.id}">R${s.round} · ${escapeHtml(s.track)} (${s.status})</option>`)
    .join("");
  const emptyOption = `<option value="">No rounds in this season</option>`;
  uploadRoundSelect.innerHTML = opts || emptyOption;
  uploadRoundSelect.disabled = !schedule.length;
  if (schedule.some((item) => item.id === previousUploadRoundId)) {
    uploadRoundSelect.value = previousUploadRoundId;
  }
  document.getElementById("raceYoutubeUrl").value =
    schedule.find((item) => item.id === uploadRoundSelect.value)?.youtubeUrl || "";
  fillRaceSummaryEditor();
  fillLapDataStatus();
  document.getElementById("saveRaceYoutubeUrlBtn").disabled = !schedule.length;
  document.getElementById("editRoundSelect").innerHTML = opts || emptyOption;
  document.getElementById("editRoundSelect").disabled = !schedule.length;
  document.getElementById("saveScheduleBtn").disabled = !schedule.length;
  document.getElementById("deleteRoundBtn").disabled = !schedule.length;
  document.getElementById("addRoundBtn").disabled = !season;
  document.getElementById("pointsScale").value = (season?.pointsScale || []).join(",");
  document.getElementById("drops").value = season?.drops ?? 1;
  document.getElementById("leagueName").value = data.leagueName || "";
  document.getElementById("liveryStudioUrl").value = data.liveryStudioUrl || "";
  document.getElementById("dailyMessageText").value = data.dailyMessage?.text || "";
  document.getElementById("dailyMessageIsPoll").checked = Boolean(data.dailyMessage?.isPoll);
  document.getElementById("dailyPollOptions").value = data.dailyMessage?.options?.join("\n") || "";
  document.getElementById("dailyPollOptionsRow").classList.toggle("hidden", !data.dailyMessage?.isPoll);
  renderAdminTopics();
  renderAboutEditor();
  renderAdminDailyPosts();
  renderAdminDailyPollResults();
  document.getElementById("seasonFirstRaceDate").value = season?.firstRaceDate || "";
  document.getElementById("seasonRaceTime").value = season?.raceTime || "";
  document.getElementById("seasonTimezoneHint").textContent =
    `Race time zone: ${season?.timeZone || getLocalTimeZone()}. Visitors see this time in their own zone.`;
  const hasSeasonTiming = Boolean(season?.firstRaceDate && season?.raceTime);
  document.getElementById("seasonSetupSummary").textContent = hasSeasonTiming
    ? `${season?.label || "Selected season"} · weekly timing set`
    : "Add a season and set weekly timing";
  document.getElementById("seasonSetupDetails").open = !hasSeasonTiming;
  document.getElementById("eventActiveSeasonLabel").textContent = season?.label || "No season selected";
  const nextRound = Math.max(0, ...schedule.map((item) => Number(item.round) || 0)) + 1;
  document.getElementById("addRoundSeasonContext").textContent =
    `Adds round ${nextRound} to ${season?.label || "the selected season"}, using its saved weekly timing.`;
  document.getElementById("editRoundSeasonContext").textContent =
    `Edits rounds in ${season?.label || "the selected season"}.`;
  updateSeasonSetupButton();
  const editSel = document.getElementById("editRoundSelect");
  const loadEdit = () => {
    const s = schedule.find((x) => x.id === editSel.value);
    if (!s) {
      document.getElementById("editDate").value = "";
      document.getElementById("editTime").value = "";
      document.getElementById("editTrack").value = "";
      document.getElementById("editConfig").value = "";
      document.getElementById("editStatus").value = "upcoming";
      return;
    }
    document.getElementById("editDate").value = s.date || "";
    document.getElementById("editTime").value = s.time || "";
    document.getElementById("editTrack").value = s.track || "";
    document.getElementById("editConfig").value = s.config || "";
    document.getElementById("editStatus").value = s.status || "upcoming";
  };
  const loadEditAndMap = () => {
    loadEdit();
    renderTrackMapAdmin();
  };
  editSel.onchange = loadEditAndMap;
  loadEditAndMap();
  updateSeasonSetupButton();
}

function renderSeasonCars() {
  const season = getAdminSeason();
  const cars = normalizeSeasonCars(season?.cars);
  const container = document.getElementById("selectedSeasonCars");
  const status = document.getElementById("seasonCarsStatus");
  container.innerHTML = cars.map((car, index) => `
    <span class="season-car-chip">
      ${escapeHtml(car)}
      <button type="button" data-season-car-index="${index}" aria-label="Remove ${escapeHtml(car)} from season">×</button>
    </span>
  `).join("");
  status.classList.remove("error");
  status.textContent = "";
  document.getElementById("seasonCarInput").disabled = !season;
  document.getElementById("addSeasonCarBtn").disabled = !season;
  document.getElementById("seasonCarsEmpty").textContent = season
    ? cars.length ? "" : "No cars selected for this season yet."
    : "Select or create a season to manage its cars.";
}

async function updateSeasonCars(nextCars) {
  if (useFirebase && !adminUser) {
    alert("Login required.");
    return false;
  }
  const season = getAdminSeason();
  if (!season) {
    alert("Choose a season in Admin first.");
    return false;
  }
  const previousCars = normalizeSeasonCars(season.cars);
  season.cars = normalizeSeasonCars(nextCars);
  try {
    await saveAdminSeason(season);
  } catch (error) {
    season.cars = previousCars;
    if (season.id === data.activeSeasonId) loadSeasonIntoActiveData(season);
    fillAdminForms();
    console.error("Could not save season cars", error);
    const status = document.getElementById("seasonCarsStatus");
    status.classList.add("error");
    status.textContent = `Could not save season cars: ${error instanceof Error ? error.message : String(error)}`;
    return false;
  }
  refreshAll();
  fillAdminForms();
  return true;
}

async function addSeasonCarFromInput() {
  const input = document.getElementById("seasonCarInput");
  const car = input.value.trim();
  if (!car) return;
  const season = getAdminSeason();
  if (!season) return alert("Choose a season in Admin first.");
  if (normalizeSeasonCars(season.cars).some((existing) => existing.toLowerCase() === car.toLowerCase())) {
    const status = document.getElementById("seasonCarsStatus");
    status.classList.remove("error");
    status.textContent = "That car is already selected for this season.";
    input.value = "";
    return;
  }
  if (await updateSeasonCars([...(season.cars || []), car])) input.value = "";
}

function getRaceData(raw) {
  return raw && !Array.isArray(raw) && raw.data && typeof raw.data === "object"
    ? raw.data
    : raw;
}

function getRaceMetadata(raw) {
  const event = getRaceData(raw);
  if (!event || typeof event !== "object" || Array.isArray(event)) return null;
  const track = event.track && typeof event.track === "object" ? event.track : {};
  const start = event.start_time ? new Date(event.start_time) : null;
  const end = event.end_time ? new Date(event.end_time) : null;
  const numberOrNull = (value) => {
    if (value == null || value === "") return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  };
  const metadata = {
    sessionId: event.subsession_id ?? null,
    seriesName: event.series_name || "",
    trackName: track.track_name || "",
    configName: track.config_name || "",
    startAt: start && !Number.isNaN(start.getTime()) ? start.toISOString() : "",
    endAt: end && !Number.isNaN(end.getTime()) ? end.toISOString() : "",
    lapsComplete: numberOrNull(event.event_laps_complete),
    strengthOfField: numberOrNull(event.event_strength_of_field),
    cautions: numberOrNull(event.num_cautions),
    cautionLaps: numberOrNull(event.num_caution_laps),
    leadChanges: numberOrNull(event.num_lead_changes),
    bestLapTime: numberOrNull(event.event_best_lap_time) > 0 ? numberOrNull(event.event_best_lap_time) : null,
    averageLapTime: numberOrNull(event.event_average_lap) > 0 ? numberOrNull(event.event_average_lap) : null
  };
  return Object.values(metadata).some((value) => value !== null && value !== "") ? metadata : null;
}

function normalizeResults(raw, season = getAdminSeason()) {
  const source = getRaceData(raw);
  let rows = [];
  if (Array.isArray(source)) rows = source;
  else if (Array.isArray(source?.results)) rows = source.results;
  else if (Array.isArray(source?.session_results)) {
    const sessions = source.session_results;
    const race =
      sessions.find((session) => /^race$/i.test(session.simsession_name || "")) ||
      sessions.find((session) => /race/i.test(session.simsession_name || "")) ||
      sessions.find((session) => Number(session.simsession_type) === 6) ||
      (sessions.length === 1 ? sessions[0] : null);
    if (Array.isArray(race?.results)) rows = race.results;
  } else if (Array.isArray(source?.sessionResults)) rows = source.sessionResults;

  rows = rows.filter((row) => row && typeof row === "object" && !Array.isArray(row));
  const scale = season?.pointsScale || defaultData.pointsScale;
  const rawPositions = rows.map((row) =>
    Number(row.finish_position ?? row.finishPosition ?? row.position)
  ).filter(Number.isFinite);
  const rawStartingPositions = rows.map((row) =>
    Number(row.starting_position ?? row.startingPosition ?? row.starting_position_in_class)
  ).filter(Number.isFinite);
  const zeroBasedPositions = rawPositions.includes(0);
  const zeroBasedStartingPositions = rawStartingPositions.includes(0);
  const numberOrNull = (value) => {
    if (value == null || value === "") return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  };

  // iRacing writes 0 for everyone in a points column the race doesn't use (league races have
  // champ_points 0), so a column only counts when someone scored in it.
  const usedPoints = (read) => (rows.some((row) => Number(read(row)) > 0) ? (row) => numberOrNull(read(row)) : () => null);
  const champPointsOf = usedPoints((row) => row.champ_points ?? row.iracingChampPoints);
  const leaguePointsOf = usedPoints((row) => row.league_points ?? row.iracingLeaguePoints);

  const normalized = rows
    .map((row, index) => {
      const name = row.name || row.display_name || row.displayName || row.driver_name || row.driverName || "";
      if (!String(name).trim()) return null;
      const positionValue = row.finish_position ?? row.finishPosition ?? row.position;
      const rawPosition = numberOrNull(positionValue) ?? index + 1;
      const position = rawPosition + (positionValue != null && zeroBasedPositions ? 1 : 0);
      if (!Number.isInteger(position) || position < 1) return null;
      const startingValue = row.starting_position ?? row.startingPosition ?? row.starting_position_in_class;
      const rawStartingPosition = numberOrNull(startingValue);
      const startingPosition = rawStartingPosition == null
        ? null
        : rawStartingPosition + (zeroBasedStartingPositions ? 1 : 0);
      const explicitPoints = numberOrNull(row.points);
      const iracingChampPoints = champPointsOf(row);
      const iracingLeaguePoints = leaguePointsOf(row);
      const car = row.car_name || row.carName || "";
      return {
        name: String(name).trim(),
        position,
        startingPosition,
        positionsGained: startingPosition == null ? null : startingPosition - position,
        points: iracingChampPoints ?? iracingLeaguePoints ?? explicitPoints ?? (Number(scale[position - 1]) || 0),
        incidents: numberOrNull(row.incidents ?? row.inc),
        lapsCompleted: numberOrNull(row.laps_complete ?? row.lapsComplete),
        lapsLed: numberOrNull(row.laps_lead ?? row.lapsLed),
        bestLapTime: numberOrNull(row.best_lap_time ?? row.bestLapTime) > 0
          ? numberOrNull(row.best_lap_time ?? row.bestLapTime)
          : null,
        averageLapTime: numberOrNull(row.average_lap ?? row.averageLapTime) > 0
          ? numberOrNull(row.average_lap ?? row.averageLapTime)
          : null,
        bestNLapTime: numberOrNull(row.best_nlaps_time ?? row.bestNLapTime) > 0
          ? numberOrNull(row.best_nlaps_time ?? row.bestNLapTime)
          : null,
        bestNLapCount: numberOrNull(row.best_nlaps_num ?? row.bestNLapCount) > 0
          ? numberOrNull(row.best_nlaps_num ?? row.bestNLapCount)
          : null,
        qualifyingLapTime: numberOrNull(row.qual_lap_time ?? row.qualifyingLapTime) > 0
          ? numberOrNull(row.qual_lap_time ?? row.qualifyingLapTime)
          : null,
        bestLapNumber: numberOrNull(row.best_lap_num ?? row.bestLapNumber),
        gapToWinner: numberOrNull(row.interval ?? row.gapToWinner) >= 0
          ? numberOrNull(row.interval ?? row.gapToWinner)
          : null,
        carName: String(car).trim(),
        carClassName: String(row.car_class_name || row.carClassName || "").trim(),
        carColor: String(row.livery?.color1 || row.carColor || "").replace("#", "").trim(),
        carNumber: String(row.livery?.car_number || row.carNumber || "").trim(),
        finishReason: String(row.reason_out || row.finishReason || "").trim(),
        countryCode: String(row.country_code || row.countryCode || "").trim(),
        startingIRating: getStartingIRatingFromRow(row),
        irating: getIRatingFromRow(row),
        iracingChampPoints,
        iracingLeaguePoints
      };
    })
    .filter(Boolean)
    // Drivers who were in the lobby but never completed a lap didn't race.
    .filter((row) => row.lapsCompleted !== 0)
    .sort((a, b) => a.position - b.position)
    .map((row, index) => {
      const position = index + 1;
      return {
        ...row,
        position,
        positionsGained: row.startingPosition == null ? null : row.startingPosition - position
      };
    });
  if (raceAwardsPoints(normalized)) return normalized;
  // No one got points in the export (iRacing gives 0 when a session doesn't award any): use the scale.
  return normalized.map((row) => ({
    ...row,
    points: Number(scale[row.position - 1]) || 0,
    iracingChampPoints: null,
    iracingLeaguePoints: null
  }));
}

function renderPodiumAndHomeStandings() {
  const list = computeStandings();
  for (let i = 1; i <= 3; i++) {
    const d = list[i - 1];
    const nameEl = document.querySelector(`.podium-driver[data-slot="${i}"]`);
    const ptsEl = document.querySelector(`.podium-pts[data-pts="${i}"]`);
    if (nameEl) nameEl.innerHTML = d ? renderDriverName(d.name, d.countryCode) : "—";
    if (ptsEl) ptsEl.textContent = d ? d.points + " pts" : "";
  }
  const listEl = document.getElementById("homeStandingsList");
  if (listEl) {
    listEl.innerHTML = list.length
      ? list
        .map((d, i) => {
          const classes = ["standings-card"];
          if (i < 3) classes.push(`top-${i + 1}`);
          if (isMyDriverName(d.name)) classes.push("me");
          return `<li class="${classes.join(" ")}">
            <span class="standings-card-pos" aria-label="Position ${i + 1}">${i + 1}</span>
            <div class="standings-card-body">
              <div class="standings-card-name">${renderDriverName(d.name, d.countryCode)}</div>
              <div class="standings-card-stats">
                <span>Points: <strong>${d.points}</strong></span>
                <span>Wins: <strong>${d.wins}</strong></span>
                <span>Podiums: <strong>${d.podiums}</strong></span>
                <span class="wide-only">Starts: <strong>${d.starts}</strong></span>
                <span class="wide-only">Best: <strong>${d.best}</strong></span>
              </div>
            </div>
          </li>`;
        })
        .join("")
      : `<li class="standings-card empty"><span class="muted">No results yet this season.</span></li>`;
  }
}

function showAdminTab(name) {
  document.querySelectorAll(".admin-tab").forEach((tab) => {
    const active = tab.dataset.adminTab === name;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll(".admin-tab-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.dataset.adminPanel === name);
  });
  if (name === "members") loadAdminMembersTab();
  introVideo?.setActive(name === "intro");
  if (name === "community") {
    refreshAdminMessages().catch((error) => {
      console.error("Could not load Group Chat messages for Admin", error);
      const status = document.getElementById("adminChatMessageStatus");
      status.classList.add("error");
      status.textContent = `Could not load messages: ${error.message || String(error)}`;
      document.getElementById("adminChatMessageList").innerHTML = "";
    });
    if (adminUser) {
      refreshProtests().catch((error) => {
        console.error("Could not load protests", error);
        document.getElementById("adminProtestList").innerHTML =
          `<p class="error small">Could not load protests: ${escapeHtml(error.message || String(error))}</p>`;
      });
    }
  }
}

async function refreshAdminMessages() {
  const status = document.getElementById("adminChatMessageStatus");
  status.classList.remove("error");
  status.textContent = "Loading messages…";
  if (useFirebase) {
    const snapshot = await getDocs(collection(db, "messages"));
    adminMessages = snapshot.docs.map((messageDoc) => normalizeChatMessage(messageDoc.id, messageDoc.data()));
  } else {
    adminMessages = (data.messages || []).map((message) => normalizeChatMessage(message.id, message));
  }
  adminMessages.sort((a, b) => b.ts - a.ts);
  renderAdminMessages();
  status.textContent = "";
}

function renderAdminMessages() {
  const list = document.getElementById("adminChatMessageList");
  const selectAll = document.getElementById("selectAllChatMessages");
  const topicFilter = document.getElementById("adminChatTopicFilter");
  const topics = [...new Set([
    ...(data.hubTopics || []),
    ...adminMessages.map((message) => message.topic || "General")
  ])].sort((a, b) => a.localeCompare(b));
  topicFilter.innerHTML = `<option value="">All topics</option>${topics
    .map((topic) => `<option value="${escapeHtml(topic)}">${escapeHtml(topic)}</option>`)
    .join("")}`;
  if (!topics.includes(adminChatTopicFilter)) adminChatTopicFilter = "";
  topicFilter.value = adminChatTopicFilter;
  const allMessages = adminMessages.slice().sort((a, b) => b.ts - a.ts);
  const messages = adminChatTopicFilter
    ? allMessages.filter((message) => (message.topic || "General") === adminChatTopicFilter)
    : allMessages;
  document.getElementById("adminChatMessageCount").textContent =
    adminChatTopicFilter
      ? `${messages.length} of ${allMessages.length} messages`
      : `${allMessages.length} ${allMessages.length === 1 ? "message" : "messages"}`;
  selectAll.checked = false;
  selectAll.indeterminate = false;
  list.innerHTML = messages.length
    ? messages.map((message) => `<label class="admin-chat-message">
        <input type="checkbox" data-chat-message-id="${escapeHtml(message.id)}" />
        <span class="admin-chat-message-content">
          <span class="admin-chat-message-meta"><strong>${escapeHtml(message.name)}</strong><span>${escapeHtml(message.topic)} · ${new Date(message.ts).toLocaleString()}</span></span>
          <span class="admin-chat-message-text">${escapeHtml(message.text)}${message.thumb ? `${message.text ? " " : ""}<em class="muted">[picture]</em>` : ""}</span>
        </span>
      </label>`).join("")
    : `<p class="muted small">${adminChatTopicFilter
      ? `There are no messages in ${escapeHtml(adminChatTopicFilter)}.`
      : "There are no Group Chat messages."}</p>`;
  list.querySelectorAll("[data-chat-message-id]").forEach((checkbox) => {
    checkbox.addEventListener("change", updateChatMessageControls);
  });
  updateChatMessageControls();
}

function updateChatMessageControls() {
  const list = document.getElementById("adminChatMessageList");
  const checkboxes = [...list.querySelectorAll("[data-chat-message-id]")];
  const selectedCount = checkboxes.filter((checkbox) => checkbox.checked).length;
  const selectAll = document.getElementById("selectAllChatMessages");
  selectAll.disabled = checkboxes.length === 0;
  selectAll.checked = checkboxes.length > 0 && selectedCount === checkboxes.length;
  selectAll.indeterminate = selectedCount > 0 && selectedCount < checkboxes.length;
  document.getElementById("deleteSelectedChatMessages").disabled = selectedCount === 0;
  document.getElementById("clearAllChatMessages").disabled = adminMessages.length === 0;
}

async function deleteChatMessages(ids) {
  const uniqueIds = [...new Set(ids)];
  if (useFirebase) {
    for (let offset = 0; offset < uniqueIds.length; offset += 250) {
      const batch = writeBatch(db);
      uniqueIds.slice(offset, offset + 250).forEach((id) => {
        batch.delete(doc(db, "messages", id));
        batch.delete(doc(db, "chatImages", id));
      });
      await batch.commit();
    }
  } else {
    const idsToDelete = new Set(uniqueIds);
    const previousMessages = data.messages || [];
    data.messages = (data.messages || []).filter((message) => !idsToDelete.has(message.id));
    try {
      saveLocal();
    } catch (error) {
      data.messages = previousMessages;
      throw error;
    }
  }

  const idsToDelete = new Set(uniqueIds);
  data.messages = (data.messages || []).filter((message) => !idsToDelete.has(message.id));
  uniqueIds.forEach((id) => hubLoadedMessages.delete(id));
  adminMessages = adminMessages.filter((message) => !idsToDelete.has(message.id));
  hubSeenMessageIds = new Set([...hubSeenMessageIds].filter((id) => !idsToDelete.has(id)));
  persistHubReadState();
  renderHub();
  renderAdminMessages();
}

// ---------- About page ----------
const ABOUT_LIMITS = { sections: 12, heading: 120, body: 4000 };

// Saved sections, trimmed and capped; none saved (or all blank) means the built-in text.
function normalizeAboutSections(sections) {
  if (!Array.isArray(sections)) return structuredClone(defaultData.aboutSections);
  const clean = sections
    .map((section) => ({
      heading: String(section?.heading || "").trim().slice(0, ABOUT_LIMITS.heading),
      body: String(section?.body || "").replace(/\r\n?/g, "\n").trim().slice(0, ABOUT_LIMITS.body)
    }))
    .filter((section) => section.heading || section.body)
    .slice(0, ABOUT_LIMITS.sections);
  return clean.length ? clean : structuredClone(defaultData.aboutSections);
}

function aboutParagraphsHtml(body) {
  return body.split(/\n\s*\n/).map((para) => para.trim()).filter(Boolean)
    .map((para) => `<p class="muted">${escapeHtml(para).replace(/\n/g, "<br />")}</p>`)
    .join("");
}

function renderAbout() {
  const title = document.getElementById("aboutTitle");
  if (title) title.textContent = `About ${data.leagueName || defaultData.leagueName}`;
  const host = document.getElementById("aboutSections");
  if (!host) return;
  host.innerHTML = normalizeAboutSections(data.aboutSections).map((section) => `<div class="card about-card">
      ${section.heading ? `<h2>${escapeHtml(section.heading)}</h2>` : ""}
      ${aboutParagraphsHtml(section.body)}
    </div>`).join("");
}

// The editor keeps its own draft so typing isn't lost when the page re-renders; Save publishes it.
let aboutDraft = null;
let aboutDirty = false;

function markAboutDirty() {
  aboutDirty = true;
  document.getElementById("aboutStatus").textContent = "Unsaved changes.";
}

function renderAboutEditor({ force = false } = {}) {
  const list = document.getElementById("aboutEditorList");
  if (!list) return;
  // Without local edits, follow the saved text (it may load or change after the editor first draws).
  if (!aboutDirty) aboutDraft = structuredClone(normalizeAboutSections(data.aboutSections));
  else if (!force && list.contains(document.activeElement)) return;
  list.innerHTML = aboutDraft.map((section, index) => `<div class="about-editor-item" data-about-index="${index}">
      <div class="form-row">
        <label for="aboutHeading${index}">Heading</label>
        <input type="text" id="aboutHeading${index}" data-about-field="heading" maxlength="${ABOUT_LIMITS.heading}" value="${escapeHtml(section.heading)}" />
      </div>
      <div class="form-row">
        <label for="aboutBody${index}">Text</label>
        <textarea id="aboutBody${index}" data-about-field="body" rows="5" maxlength="${ABOUT_LIMITS.body}">${escapeHtml(section.body)}</textarea>
      </div>
      <div class="btn-row">
        <button type="button" class="btn ghost small" data-about-move="-1" ${index === 0 ? "disabled" : ""}>Move up</button>
        <button type="button" class="btn ghost small" data-about-move="1" ${index === aboutDraft.length - 1 ? "disabled" : ""}>Move down</button>
        <button type="button" class="btn danger small" data-about-remove ${aboutDraft.length <= 1 ? "disabled" : ""}>Remove</button>
      </div>
    </div>`).join("");
  document.getElementById("addAboutSectionBtn").disabled = aboutDraft.length >= ABOUT_LIMITS.sections;
}

document.getElementById("aboutEditorList").addEventListener("input", (event) => {
  const field = event.target.dataset.aboutField;
  const index = Number(event.target.closest("[data-about-index]")?.dataset.aboutIndex);
  if (!field || !aboutDraft?.[index]) return;
  aboutDraft[index][field] = event.target.value;
  markAboutDirty();
});

document.getElementById("aboutEditorList").addEventListener("click", (event) => {
  const button = event.target.closest("button");
  const index = Number(event.target.closest("[data-about-index]")?.dataset.aboutIndex);
  if (!button || !aboutDraft?.[index]) return;
  if (button.hasAttribute("data-about-remove")) {
    const section = aboutDraft[index];
    if ((section.heading.trim() || section.body.trim()) && !confirm(`Remove the section "${section.heading.trim() || "Untitled"}"?`)) return;
    aboutDraft.splice(index, 1);
  } else if (button.dataset.aboutMove) {
    const target = index + Number(button.dataset.aboutMove);
    if (target < 0 || target >= aboutDraft.length) return;
    [aboutDraft[index], aboutDraft[target]] = [aboutDraft[target], aboutDraft[index]];
  } else return;
  markAboutDirty();
  renderAboutEditor({ force: true });
});

document.getElementById("addAboutSectionBtn").addEventListener("click", () => {
  if (!aboutDraft || aboutDraft.length >= ABOUT_LIMITS.sections) return;
  aboutDraft.push({ heading: "", body: "" });
  markAboutDirty();
  renderAboutEditor({ force: true });
  document.getElementById(`aboutHeading${aboutDraft.length - 1}`)?.focus();
});

document.getElementById("resetAboutBtn").addEventListener("click", () => {
  if (!confirm("Replace the text below with the original About page? Nothing is saved until you press Save.")) return;
  aboutDraft = structuredClone(defaultData.aboutSections);
  markAboutDirty();
  renderAboutEditor({ force: true });
});

document.getElementById("saveAboutBtn").addEventListener("click", async () => {
  if (useFirebase && !adminUser) return alert("Login required.");
  const status = document.getElementById("aboutStatus");
  if (!aboutDraft?.some((section) => section.heading.trim() || section.body.trim())) {
    return alert("Add some text to at least one section.");
  }
  const previous = data.aboutSections;
  data.aboutSections = normalizeAboutSections(aboutDraft);
  status.textContent = "Saving…";
  try {
    await saveSettings();
    aboutDirty = false;
    status.textContent = "About page saved.";
  } catch (error) {
    data.aboutSections = previous;
    console.error("Could not save About page", error);
    status.textContent = `Could not save: ${error.message || String(error)}`;
  }
  renderAbout();
  renderAboutEditor({ force: true });
});

function renderAdminTopics() {
  const list = document.getElementById("adminTopicList");
  if (!list) return;
  list.innerHTML = (data.hubTopics || defaultData.hubTopics).map((topic) =>
    `<div class="topic-chip"><span>${escapeHtml(topic)}</span>
      <button type="button" class="topic-remove" data-remove-topic="${escapeHtml(topic)}" aria-label="Remove ${escapeHtml(topic)}">×</button>
    </div>`
  ).join("");
  list.querySelectorAll("[data-remove-topic]").forEach((button) => {
    button.addEventListener("click", async () => {
      const topic = button.dataset.removeTopic;
      if (data.hubTopics.length <= 1) return alert("Keep at least one Group Chat topic.");
      const previousTopics = data.hubTopics;
      data.hubTopics = data.hubTopics.filter((item) => item !== topic);
      try {
        await saveSettings();
      } catch (error) {
        data.hubTopics = previousTopics;
        console.error("Could not remove Group Chat topic", error);
        alert(`Could not remove topic: ${error.message || String(error)}`);
      }
      renderAdminTopics();
      renderHub();
    });
  });
}

async function refreshProtests() {
  if (useFirebase) {
    const snapshot = await getDocs(collection(db, "protests"));
    data.protests = snapshot.docs.map((item) => ({ id: item.id, ...item.data() }))
      .sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
  }
  renderAdminProtests();
}

async function deleteProtests(ids) {
  const uniqueIds = [...new Set(ids)];
  if (useFirebase) {
    for (let offset = 0; offset < uniqueIds.length; offset += 500) {
      const batch = writeBatch(db);
      uniqueIds.slice(offset, offset + 500).forEach((id) => {
        batch.delete(doc(db, "protests", id));
      });
      await batch.commit();
    }
  } else {
    const idsToDelete = new Set(uniqueIds);
    const previousProtests = data.protests || [];
    data.protests = previousProtests.filter((protest) => !idsToDelete.has(protest.id));
    try {
      saveLocal();
    } catch (error) {
      data.protests = previousProtests;
      throw error;
    }
  }
  const idsToDelete = new Set(uniqueIds);
  data.protests = (data.protests || []).filter((protest) => !idsToDelete.has(protest.id));
  renderAdminProtests();
}

function renderAdminProtests() {
  const list = document.getElementById("adminProtestList");
  if (!list) return;
  const protests = data.protests || [];
  list.innerHTML = protests.length ? protests.map((protest) =>
    `<article class="protest-item">
      <div class="protest-item-head">
        <label class="checkbox-label"><input type="checkbox" data-protest-id="${escapeHtml(protest.id)}" /><strong>${escapeHtml(protest.name)}</strong></label>
        <span>${new Date(protest.createdAt).toLocaleString()}</span>
      </div>
      <p class="muted small">${escapeHtml(protest.seasonLabel)} · R${escapeHtml(protest.round)} · ${escapeHtml(protest.track)} · Involved: ${escapeHtml(protest.driver)}</p>
      <p>${escapeHtml(protest.details)}</p>
      ${protest.replayTimestamp ? `<p class="muted small">Replay timestamp: ${escapeHtml(protest.replayTimestamp)}</p>` : ""}
      ${protest.evidence ? `<a href="${escapeHtml(protest.evidence)}" target="_blank" rel="noopener noreferrer">Open evidence</a>` : ""}
    </article>`
  ).join("") : `<p class="muted small">No protests submitted.</p>`;
  list.querySelectorAll("[data-protest-id]").forEach((checkbox) => {
    checkbox.addEventListener("change", updateAdminProtestControls);
  });
  updateAdminProtestControls();
}

function updateAdminProtestControls() {
  const list = document.getElementById("adminProtestList");
  const checkboxes = [...list.querySelectorAll("[data-protest-id]")];
  const selectedCount = checkboxes.filter((checkbox) => checkbox.checked).length;
  const selectAll = document.getElementById("selectAllProtests");
  selectAll.disabled = checkboxes.length === 0;
  selectAll.checked = checkboxes.length > 0 && selectedCount === checkboxes.length;
  selectAll.indeterminate = selectedCount > 0 && selectedCount < checkboxes.length;
  document.getElementById("deleteSelectedProtests").disabled = selectedCount === 0;
  document.getElementById("clearAllProtests").disabled = (data.protests || []).length === 0;
  document.getElementById("adminProtestCount").textContent =
    `${(data.protests || []).length} ${(data.protests || []).length === 1 ? "protest" : "protests"}`;
}

// Only league members (and admins) can file a protest, so visitors don't see the button.
function canFileProtest() {
  return !useFirebase || isMemberSignedIn() || isFirebaseAdmin(authUser);
}

function renderProtestButton() {
  const button = document.getElementById("openProtestBtn");
  if (button) button.hidden = !canFileProtest();
}

function openProtestDialog() {
  if (!canFileProtest()) return;
  const season = getSeasonById(selectedSeasonId);
  const roundSelect = document.getElementById("protestRound");
  const rounds = (season?.schedule || []).slice().sort((a, b) => a.round - b.round);
  roundSelect.innerHTML = rounds.map((round) =>
    `<option value="${escapeHtml(round.id)}">R${round.round} · ${escapeHtml(round.track)}</option>`
  ).join("");
  roundSelect.disabled = rounds.length === 0;
  if (rounds.some((round) => round.id === selectedRoundId)) roundSelect.value = selectedRoundId;
  const needsAccount = useFirebase && !isMemberSignedIn() && !isFirebaseAdmin(authUser);
  document.querySelector('#protestForm [type="submit"]').disabled = needsAccount;
  applyIdentityToForms();
  document.getElementById("protestStatus").textContent = needsAccount
    ? "Protests can only be filed by league members. Sign out of visitor mode and create an account to file one."
    : rounds.length ? "" : "There are no rounds available for this season.";
  document.getElementById("protestDialog").showModal();
}

function getSafeExternalUrl(value) {
  try {
    const url = new URL(String(value || "").trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

// Members (and admins) can use AI Livery Studio; visitors see a members-only screen.
function canUseSettings() {
  return useFirebase && !!authUser && (isMemberSignedIn() || isFirebaseAdmin(authUser));
}

function renderSettingsLink() {
  const allowed = canUseSettings();
  document.getElementById("settingsLink").classList.toggle("hidden", !allowed);
  document.getElementById("settingsMembersOnly").classList.toggle("hidden", allowed);
  document.getElementById("notifySettings").classList.toggle("hidden", !allowed);
  renderDriverHub();
  notifier?.render();
}

function canUseLiveryStudio() {
  return !useFirebase || isMemberSignedIn() || isFirebaseAdmin(authUser);
}

function renderLiveryStudioLink() {
  const url = getSafeExternalUrl(data.liveryStudioUrl);
  const allowed = canUseLiveryStudio();
  document.getElementById("liveryStudioLink").classList.toggle("hidden", !url);
  document.getElementById("liveryAvailable").classList.toggle("hidden", !url || !allowed);
  document.getElementById("liveryMembersOnly").classList.toggle("hidden", !url || allowed);
  document.getElementById("liveryUnavailable").classList.toggle("hidden", !!url);
  document.getElementById("liveryOpenBtn").href = url && allowed ? url : "#";
  document.getElementById("liveryUrlField").value = url && allowed ? url : "";
  document.getElementById("liveryCopyStatus").textContent = "";
}

function refreshAll() {
  renderLiveryStudioLink();
  renderProtestButton();
  renderAbout();
  introVideo?.refresh();
  renderHome();
  renderPodiumAndHomeStandings();
  renderSeasonSelector();
  renderSchedule();
  renderStandings();
  renderResults();
  renderDrivers();
  renderHub();
}

const handleSeasonSelection = (event) => {
  selectedSeasonId = event.target.value;
  selectedRoundId = null;
  syncSeasonSelectors();
  renderSchedule();
  renderStandings();
  renderResults();
};
SEASON_SELECTOR_IDS.forEach((id) =>
  document.getElementById(id).addEventListener("change", handleSeasonSelection)
);

document.querySelectorAll(".admin-tab").forEach((tab) => {
  tab.addEventListener("click", () => showAdminTab(tab.dataset.adminTab));
});

introVideo = createIntroVideo({
  getData: () => data,
  getRaceLeaders,
  formatLapTime,
  formatRaceDateTime,
  computeStandings: (season) => computeStandings(season),
  // Newest first; the active season uses the live data being edited.
  getSeasons: () => (data.seasons || [])
    .map((season) => (season.id === data.activeSeasonId
      ? { ...season, label: data.seasonLabel || season.label, schedule: data.schedule, results: data.results, pointsScale: data.pointsScale, drops: data.drops, isActive: true }
      : { ...season, isActive: false }))
    .sort((a, b) => (b.createdAt?.toMillis?.() || Number(b.createdAt) || 0) - (a.createdAt?.toMillis?.() || Number(a.createdAt) || 0)),
  escapeHtml
});

function loadAdminMembersTab() {
  if (!adminUser && useFirebase) return;
  refreshAdminMembers().catch((error) => {
    console.error("Could not load members", error);
    const status = document.getElementById("adminMemberStatus");
    status.classList.add("error");
    status.textContent = `Could not load members: ${error.message || String(error)}`;
  });
}
document.getElementById("refreshAdminMembers").addEventListener("click", loadAdminMembersTab);
document.getElementById("adminMemberSearch").addEventListener("input", renderAdminMembers);
document.getElementById("adminMemberSort").addEventListener("change", renderAdminMembers);

// ---------- Sync member names with a results JSON ----------
// Drivers named in the loaded JSON; members whose account name differs can be linked to one.
let memberSyncDrivers = [];

function memberSyncMembers() {
  return adminMembers
    .filter((m) => m.hasAccountName && m.iracingName)
    .sort((a, b) => a.iracingName.localeCompare(b.iracingName));
}

// Rough likeness so the probable driver is listed first: shared words, or one name inside the other.
function memberSyncLikeness(a, b) {
  const x = normalizeDriverName(a);
  const y = normalizeDriverName(b);
  if (x.replace(/[^a-z0-9]/g, "") === y.replace(/[^a-z0-9]/g, "")) return 3;
  if (x.includes(y) || y.includes(x)) return 2;
  const words = new Set(x.split(/[^a-z0-9]+/).filter((w) => w.length > 1));
  return y.split(/[^a-z0-9]+/).some((w) => w.length > 1 && words.has(w)) ? 1 : 0;
}

function renderMemberSync() {
  const result = document.getElementById("memberSyncResult");
  result.classList.toggle("hidden", !memberSyncDrivers.length);
  if (!memberSyncDrivers.length) return;
  const members = memberSyncMembers();
  const driverByKey = new Map(memberSyncDrivers.map((name) => [normalizeDriverName(name), name]));
  const memberKeys = new Set(members.map((m) => normalizeDriverName(m.iracingName)));
  const unclaimed = memberSyncDrivers.filter((name) => !memberKeys.has(normalizeDriverName(name)));
  document.getElementById("memberSyncList").innerHTML = members.length
    ? members.map((m) => {
      const match = driverByKey.get(normalizeDriverName(m.iracingName));
      const name = `<div class="admin-member-name">${escapeHtml(m.iracingName)}</div>`;
      if (match) {
        return `<tr><td>${name}</td><td><span class="member-sync-ok">✓ ${escapeHtml(match)}</span></td></tr>`;
      }
      const options = unclaimed
        .map((driver) => ({ driver, score: memberSyncLikeness(m.iracingName, driver) }))
        .sort((a, b) => b.score - a.score || a.driver.localeCompare(b.driver));
      const likely = options.filter((o) => o.score > 0);
      const rest = options.filter((o) => o.score === 0);
      const opt = (o) => `<option value="${escapeHtml(o.driver)}">${escapeHtml(o.driver)}</option>`;
      const groups = likely.length
        ? `<optgroup label="Likely">${likely.map(opt).join("")}</optgroup>${rest.length ? `<optgroup label="Others">${rest.map(opt).join("")}</optgroup>` : ""}`
        : rest.map(opt).join("");
      return `<tr><td>${name}<div class="muted small">Not in these results</div></td>
        <td><select class="member-sync-select" data-uid="${escapeHtml(m.uid)}" aria-label="Driver for ${escapeHtml(m.iracingName)}">
          <option value="">Leave as is</option>${groups}
        </select></td></tr>`;
    }).join("")
    : `<tr><td colspan="2" class="muted small">No member accounts yet.</td></tr>`;
  document.getElementById("memberSyncUnclaimed").textContent = unclaimed.length
    ? `In the results without an account: ${unclaimed.join(", ")}.`
    : "Every driver in the results has an account.";
  document.getElementById("memberSyncSave").hidden = !document.querySelector(".member-sync-select");
}

async function loadMemberSync() {
  const status = document.getElementById("memberSyncStatus");
  status.classList.remove("error");
  if (!useFirebase) {
    status.textContent = "Member accounts need Firebase. This site is running in local mode.";
    return;
  }
  if (!adminUser) return;
  const fileInput = document.getElementById("memberSyncFile");
  let rawText = document.getElementById("memberSyncPaste").value.trim();
  if (fileInput.files?.[0]) rawText = await fileInput.files[0].text();
  if (!rawText) {
    status.textContent = "Provide a JSON file or paste.";
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    status.classList.add("error");
    status.textContent = `Invalid JSON: ${error.message}`;
    return;
  }
  const names = [...new Map(normalizeResults(parsed).map((row) => [normalizeDriverName(row.name), row.name])).values()];
  if (!names.length) {
    status.classList.add("error");
    status.textContent = "No drivers found in that JSON.";
    return;
  }
  status.textContent = "Checking members…";
  try {
    await refreshAdminMembers();
  } catch (error) {
    console.error("Could not load members", error);
    status.classList.add("error");
    status.textContent = `Could not load members: ${error.message || String(error)}`;
    return;
  }
  memberSyncDrivers = names.sort((a, b) => a.localeCompare(b));
  const members = memberSyncMembers();
  const keys = new Set(names.map(normalizeDriverName));
  const matched = members.filter((m) => keys.has(normalizeDriverName(m.iracingName))).length;
  status.textContent = `${names.length} driver${names.length === 1 ? "" : "s"} in the results · ${matched} of ${members.length} member${members.length === 1 ? "" : "s"} match.`;
  renderMemberSync();
}

// Renames a member's account (name claim, users doc and Driver Hub profile) to a results name.
async function renameMemberAccount(member, rawName) {
  const name = cleanIracingName(rawName);
  if (!IRACING_NAME_PATTERN.test(name)) throw new Error(`"${name}" isn't a valid iRacing name.`);
  const newKey = normalizeDriverName(name);
  const oldKey = normalizeDriverName(member.iracingName);
  const [claim, oldClaim, profile] = await Promise.all([
    getDoc(doc(db, "driverNames", newKey)),
    oldKey && oldKey !== newKey ? getDoc(doc(db, "driverNames", oldKey)) : null,
    getDoc(doc(db, "driverProfiles", member.uid))
  ]);
  if (claim.exists() && claim.data().uid !== member.uid) {
    throw new Error(`"${name}" is already registered to another account.`);
  }
  const batch = writeBatch(db);
  batch.set(doc(db, "driverNames", newKey), { uid: member.uid, name });
  if (oldClaim?.exists() && oldClaim.data().uid === member.uid) batch.delete(oldClaim.ref);
  batch.update(doc(db, "users", member.uid), { iracingName: name });
  if (profile.exists()) batch.update(profile.ref, { iracingName: name });
  await batch.commit();
  if (authUser?.uid === member.uid && memberProfile) {
    memberProfile = { ...memberProfile, iracingName: name };
    refreshIdentity();
  }
}

async function saveMemberSync() {
  const status = document.getElementById("memberSyncStatus");
  status.classList.remove("error");
  const picks = [...document.querySelectorAll(".member-sync-select")]
    .filter((select) => select.value)
    .map((select) => ({ member: adminMembers.find((m) => m.uid === select.dataset.uid), name: select.value }))
    .filter((pick) => pick.member);
  if (!picks.length) {
    status.textContent = "Pick a driver for at least one member.";
    return;
  }
  const chosen = picks.map((pick) => normalizeDriverName(pick.name));
  const duplicate = picks.find((pick, i) => chosen.indexOf(normalizeDriverName(pick.name)) !== i);
  if (duplicate) {
    status.classList.add("error");
    status.textContent = `"${duplicate.name}" is picked for more than one member.`;
    return;
  }
  const button = document.getElementById("memberSyncSave");
  button.disabled = true;
  status.textContent = "Saving…";
  const failures = [];
  for (const pick of picks) {
    try {
      await renameMemberAccount(pick.member, pick.name);
    } catch (error) {
      console.error(`Could not rename ${pick.member.iracingName}`, error);
      failures.push(`${pick.member.iracingName}: ${friendlyAuthError(error)}`);
    }
  }
  const saved = picks.length - failures.length;
  try {
    await refreshAdminMembers();
  } catch (error) {
    console.error("Could not reload members", error);
  }
  loadMemberNames(true);
  loadDriverProfiles(true);
  renderMemberSync();
  button.disabled = false;
  status.classList.toggle("error", failures.length > 0);
  status.textContent = [
    saved ? `Linked ${saved} member${saved === 1 ? "" : "s"}.` : "",
    failures.length ? `Not saved: ${failures.join("; ")}` : ""
  ].filter(Boolean).join(" ");
}

document.getElementById("memberSyncLoad").addEventListener("click", () => {
  loadMemberSync().catch((error) => {
    console.error("Could not check members", error);
    const status = document.getElementById("memberSyncStatus");
    status.classList.add("error");
    status.textContent = `Could not check members: ${error.message || String(error)}`;
  });
});
document.getElementById("memberSyncSave").addEventListener("click", saveMemberSync);

document.querySelectorAll(".picker-control button").forEach((button) => {
  button.addEventListener("click", () => {
    const input = button.parentElement.querySelector('input[type="date"], input[type="time"]');
    if (!input) throw new Error("Date/time picker button has no input.");
    if (typeof input.showPicker === "function") input.showPicker();
    else input.focus();
  });
});

document.getElementById("addSeasonBtn").addEventListener("click", () => {
  const details = document.getElementById("seasonSetupDetails");
  details.open = true;
  document.getElementById("newSeasonLabel").focus();
});
document.getElementById("restoreDemoSeasonBtn").addEventListener("click", async () => {
  if (useFirebase && !adminUser) return alert("Login required.");
  if (data.seasons.some((season) => season.id === DEMO_SEASON_ID)) {
    return alert("The original demo season is already in your season list. Select it and choose Make current if you want to use it.");
  }
  if (!confirm(`Add the ${DEMO_SEASON.label} demo season (${DEMO_SEASON.rounds.length} rounds in the ${DEMO_SEASON.cars.join(", ")}, weekly from 6 January 2027 at 8:30 pm your time) and make it current? Existing seasons will be kept.`)) return;

  const previousActiveSeasonId = data.activeSeasonId;
  const previousAdminSeasonId = adminSeasonId;
  const timeZone = getLocalTimeZone();
  const schedule = DEMO_SEASON.rounds.map((item, index) => {
    const round = index + 1;
    const date = getWeeklyRaceDate(DEMO_SEASON.firstRaceDate, round);
    return {
      id: `${DEMO_SEASON_ID}-r${round}`,
      round,
      date,
      time: DEMO_SEASON.raceTime,
      timeZone,
      startAt: getRaceStartAt(date, DEMO_SEASON.raceTime, timeZone),
      track: item.track,
      config: item.config,
      status: "upcoming"
    };
  });
  const results = {};
  const season = {
    id: DEMO_SEASON_ID,
    label: DEMO_SEASON.label,
    schedule,
    results,
    cars: [...DEMO_SEASON.cars],
    pointsScale: structuredClone(defaultData.pointsScale),
    drops: defaultData.drops,
    firstRaceDate: DEMO_SEASON.firstRaceDate,
    raceTime: DEMO_SEASON.raceTime,
    timeZone,
    createdAt: Date.now()
  };
  try {
    if (useFirebase) {
      const batch = writeBatch(db);
      schedule.forEach((round) => {
        const { id, ...roundData } = round;
        batch.set(doc(db, "schedule", id), roundData);
      });
      Object.entries(results).forEach(([roundId, entries]) => {
        batch.set(doc(db, "results", roundId), { entries });
      });
      const { id, ...seasonData } = season;
      batch.set(doc(db, "seasons", id), seasonData);
      batch.set(doc(db, "league", "settings"), {
        activeSeasonId: id,
        seasonLabel: season.label,
        pointsScale: season.pointsScale,
        drops: season.drops
      }, { merge: true });
      await batch.commit();
    }
    data.seasons.push(season);
    activateSeason(season);
    adminSeasonId = season.id;
    if (!useFirebase) saveLocal();
  } catch (error) {
    data.seasons = data.seasons.filter((item) => item.id !== DEMO_SEASON_ID);
    const previousSeason = data.seasons.find((item) => item.id === previousActiveSeasonId);
    if (previousSeason) activateSeason(previousSeason);
    else clearActiveSeason();
    adminSeasonId = data.seasons.some((item) => item.id === previousAdminSeasonId)
      ? previousAdminSeasonId
      : previousSeason?.id || null;
    fillAdminForms();
    console.error("Could not restore the demo season", error);
    return alert(`Could not restore the demo season: ${error instanceof Error ? error.message : String(error)}`);
  }
  selectedRoundId = null;
  refreshAll();
  fillAdminForms();
  alert(`The ${DEMO_SEASON.label} demo season was added and is now current. Your existing seasons were kept.`);
});
document.getElementById("newSeasonLabel").addEventListener("input", updateSeasonSetupButton);
document.getElementById("adminSeasonSelect").addEventListener("change", (event) => {
  adminSeasonId = event.target.value;
  selectedRoundId = null;
  fillAdminForms();
});
document.getElementById("addSeasonCarBtn").addEventListener("click", addSeasonCarFromInput);
document.getElementById("seasonCarInput").addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    addSeasonCarFromInput();
  }
});
document.getElementById("seasonCarInput").addEventListener("input", () => {
  const status = document.getElementById("seasonCarsStatus");
  status.classList.remove("error");
  status.textContent = "";
});
document.getElementById("selectedSeasonCars").addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-season-car-index]");
  if (!button) return;
  const season = getAdminSeason();
  const index = Number(button.dataset.seasonCarIndex);
  if (!season || !Number.isInteger(index) || index < 0 || index >= season.cars.length) return;
  await updateSeasonCars(season.cars.filter((_, carIndex) => carIndex !== index));
});
document.getElementById("makeCurrentSeasonBtn").addEventListener("click", async () => {
  if (useFirebase && !adminUser) return alert("Login required.");
  const season = getAdminSeason();
  if (!season || season.id === data.activeSeasonId) return;
  const previousActiveSeasonId = data.activeSeasonId;
  syncActiveSeason();
  activateSeason(season);
  adminSeasonId = season.id;
  try {
    await saveSettings();
  } catch (error) {
    console.error("Could not make season current", error);
    const previousSeason = data.seasons.find((item) => item.id === previousActiveSeasonId);
    if (previousSeason) activateSeason(previousSeason);
    else clearActiveSeason();
    adminSeasonId = season.id;
    let rollbackFailed = false;
    try {
      await saveSettings();
    } catch (rollbackError) {
      rollbackFailed = true;
      console.error("Could not restore the previous current season", rollbackError);
    }
    refreshAll();
    fillAdminForms();
    const message = error instanceof Error ? error.message : String(error);
    alert(`Could not make season current${rollbackFailed ? " or confirm the previous setting was restored" : ""}: ${message}`);
    return;
  }
  refreshAll();
  fillAdminForms();
  alert(`${season.label} is now the public current season.`);
});

document.getElementById("saveSelectedSeasonBtn").addEventListener("click", async () => {
  if (useFirebase && !adminUser) return alert("Login required.");
  const season = getAdminSeason();
  if (!season) return alert("Choose a season in Admin first.");
  const label = document.getElementById("editSeasonLabel").value.trim();
  if (!label) return alert("Enter a season name.");
  const previousLabel = season.label;
  season.label = label;
  try {
    await saveAdminSeason(season);
  } catch (error) {
    season.label = previousLabel;
    if (season.id === data.activeSeasonId) loadSeasonIntoActiveData(season);
    fillAdminForms();
    console.error("Could not rename season", error);
    return alert(`Could not save season name: ${error instanceof Error ? error.message : String(error)}`);
  }
  refreshAll();
  fillAdminForms();
  alert("Season name saved.");
});

document.getElementById("seasonAwards").addEventListener("change", async (event) => {
  const input = event.target;
  const season = getAdminSeason();
  if (!season || (useFirebase && !adminUser)) {
    input.checked = !input.checked;
    return alert(season ? "Login required." : "Choose a season in Admin first.");
  }
  const previous = season.awards;
  season.awards = input.checked;
  input.disabled = true;
  try {
    await saveAdminSeason(season);
  } catch (error) {
    if (previous === undefined) delete season.awards;
    else season.awards = previous;
    console.error("Could not save the season awards setting", error);
    alert(`Could not save the awards setting: ${error instanceof Error ? error.message : String(error)}`);
  }
  refreshAll();
  fillAdminForms();
});

async function moveAdminSeason(step) {
  if (useFirebase && !adminUser) return alert("Login required.");
  const season = getAdminSeason();
  if (!season) return alert("Choose a season in Admin first.");
  syncActiveSeason();
  const changed = reorderSeason(season, step);
  if (!changed.length) return;
  try {
    for (const { season: item } of changed) await saveAdminSeason(item);
  } catch (error) {
    changed.forEach(({ season: item, previous }) => { item.createdAt = previous; });
    fillAdminForms();
    console.error("Could not reorder seasons", error);
    return alert(`Could not move season: ${error instanceof Error ? error.message : String(error)}`);
  }
  refreshAll();
  fillAdminForms();
}
document.getElementById("moveSeasonEarlierBtn").addEventListener("click", () => moveAdminSeason(-1));
document.getElementById("moveSeasonLaterBtn").addEventListener("click", () => moveAdminSeason(1));

document.getElementById("deleteSelectedSeasonBtn").addEventListener("click", async () => {
  if (useFirebase && !adminUser) return alert("Login required.");
  const season = getAdminSeason();
  if (!season) return alert("Choose a season in Admin first.");
  const deletingCurrent = season.id === data.activeSeasonId;
  const remaining = data.seasons.filter((item) => item.id !== season.id);
  const nextCurrent = deletingCurrent
    ? remaining.slice().sort((a, b) => getSeasonCreatedAt(b) - getSeasonCreatedAt(a))[0] || null
    : null;
  const consequence = deletingCurrent
    ? nextCurrent
      ? ` ${nextCurrent.label} will become the public current season.`
      : " No seasons will remain, and the public pages will show no current season."
    : "";
  if (!confirm(`Permanently delete "${season.label}" and its rounds/results?${consequence}`)) return;

  syncActiveSeason();
  try {
    if (useFirebase) {
      const seasonRoundIds = new Set([
        ...(season.schedule || []).map((round) => round?.id).filter(Boolean),
        ...Object.keys(season.results || {})
      ]);
      const unusedScheduleIds = Array.from(seasonRoundIds).filter((roundId) =>
        !remaining.some((item) =>
          item.schedule?.some((round) => round.id === roundId) ||
          Object.prototype.hasOwnProperty.call(item.results || {}, roundId)
        )
      );
      const unusedResultIds = Array.from(seasonRoundIds).filter((roundId) =>
        !remaining.some((item) =>
          item.schedule?.some((round) => round.id === roundId) ||
          Object.prototype.hasOwnProperty.call(item.results || {}, roundId)
        )
      );
      const operations = [
        ...Array.from(unusedScheduleIds, (id) => ({ type: "delete", ref: doc(db, "schedule", id) })),
        ...Array.from(unusedResultIds, (id) => ({ type: "delete", ref: doc(db, "results", id) })),
        { type: "delete", ref: doc(db, "seasons", season.id) }
      ];
      if (deletingCurrent) {
        operations.push({
          type: "set",
          ref: doc(db, "league", "settings"),
          value: {
            activeSeasonId: nextCurrent?.id || null,
            seasonLabel: nextCurrent?.label || "",
            pointsScale: nextCurrent?.pointsScale || defaultData.pointsScale,
            drops: Number(nextCurrent?.drops) || 0
          }
        });
      }
      for (let offset = 0; offset < operations.length; offset += 500) {
        const batch = writeBatch(db);
        operations.slice(offset, offset + 500).forEach((operation) => {
          if (operation.type === "delete") batch.delete(operation.ref);
          else batch.set(operation.ref, operation.value, { merge: true });
        });
        await batch.commit();
      }
    } else {
      data.seasons = remaining;
    }

    data.seasons = remaining;
    if (deletingCurrent) {
      if (nextCurrent) activateSeason(nextCurrent);
      else clearActiveSeason();
    }
    if (!data.seasons.some((item) => item.id === adminSeasonId)) {
      adminSeasonId = data.seasons.find((item) => item.id === data.activeSeasonId)?.id || data.seasons[0]?.id || null;
    }
    if (!data.seasons.some((item) => item.id === selectedSeasonId)) {
      selectedSeasonId = data.seasons.find((item) => item.id === data.activeSeasonId)?.id || data.seasons[0]?.id || null;
    }
    selectedRoundId = null;
    if (!useFirebase) saveLocal();
    refreshAll();
    fillAdminForms();
    alert(`Deleted ${season.label}.`);
  } catch (error) {
    console.error("Could not delete season", error);
    alert(`Could not delete season: ${error instanceof Error ? error.message : String(error)}`);
  }
});

document.getElementById("addHubTopicBtn").addEventListener("click", async () => {
  if (useFirebase && !isFirebaseAdmin()) return alert("Admin login required.");
  const input = document.getElementById("newHubTopic");
  const topic = input.value.trim();
  if (!topic) return;
  if ((data.hubTopics || []).some((item) => item.toLowerCase() === topic.toLowerCase())) {
    return alert("That topic already exists.");
  }
  const previousTopics = data.hubTopics;
  data.hubTopics = [...(data.hubTopics || defaultData.hubTopics), topic];
  try {
    await saveSettings();
  } catch (error) {
    data.hubTopics = previousTopics;
    console.error("Could not add Group Chat topic", error);
    alert(`Could not add topic: ${error.message || String(error)}`);
    return;
  }
  input.value = "";
  renderAdminTopics();
  renderHub();
});

document.getElementById("selectAllChatMessages").addEventListener("change", (event) => {
  document.querySelectorAll("#adminChatMessageList [data-chat-message-id]").forEach((checkbox) => {
    checkbox.checked = event.target.checked;
  });
  updateChatMessageControls();
});

document.getElementById("adminChatTopicFilter").addEventListener("change", (event) => {
  adminChatTopicFilter = event.target.value;
  renderAdminMessages();
});

document.getElementById("refreshAdminChatMessages").addEventListener("click", async () => {
  try {
    await refreshAdminMessages();
  } catch (error) {
    console.error("Could not refresh Group Chat messages", error);
    const status = document.getElementById("adminChatMessageStatus");
    status.classList.add("error");
    status.textContent = `Could not refresh messages: ${error.message || String(error)}`;
  }
});

document.getElementById("deleteSelectedChatMessages").addEventListener("click", async () => {
  if (useFirebase ? !isFirebaseAdmin() : sessionStorage.getItem("broski_admin") !== "1") {
    return alert("Admin login required.");
  }
  const ids = [...document.querySelectorAll("#adminChatMessageList [data-chat-message-id]:checked")]
    .map((checkbox) => checkbox.dataset.chatMessageId);
  if (!ids.length) return;
  if (!confirm(`Permanently delete ${ids.length} selected ${ids.length === 1 ? "message" : "messages"}?`)) return;
  const status = document.getElementById("adminChatMessageStatus");
  status.classList.remove("error");
  status.textContent = "Deleting selected messages…";
  try {
    await deleteChatMessages(ids);
    status.classList.remove("error");
    status.textContent = `Deleted ${ids.length} ${ids.length === 1 ? "message" : "messages"}.`;
  } catch (error) {
    console.error("Could not delete selected Group Chat messages", error);
    const message = error.message || String(error);
    let refreshError = "";
    try {
      await refreshAdminMessages();
    } catch (loadError) {
      console.error("Could not refresh Group Chat messages after delete failure", loadError);
      refreshError = ` The list could not be refreshed: ${loadError.message || String(loadError)}`;
    }
    status.classList.add("error");
    status.textContent = `Delete failed; some batches may already be deleted: ${message}.${refreshError}`;
  }
});

document.getElementById("clearAllChatMessages").addEventListener("click", async () => {
  if (useFirebase ? !isFirebaseAdmin() : sessionStorage.getItem("broski_admin") !== "1") {
    return alert("Admin login required.");
  }
  if (!confirm("Permanently delete every Group Chat message? This cannot be undone.")) return;
  const status = document.getElementById("adminChatMessageStatus");
  status.classList.remove("error");
  status.textContent = "Finding all messages…";
  try {
    const ids = useFirebase
      ? (await getDocs(collection(db, "messages"))).docs.map((messageDoc) => messageDoc.id)
      : (data.messages || []).map((message) => message.id);
    if (!ids.length) {
      status.textContent = "There are no messages to delete.";
      return;
    }
    status.textContent = "Deleting all messages…";
    await deleteChatMessages(ids);
    status.classList.remove("error");
    status.textContent = `Deleted all ${ids.length} Group Chat messages.`;
  } catch (error) {
    console.error("Could not clear Group Chat messages", error);
    const message = error.message || String(error);
    let refreshError = "";
    try {
      await refreshAdminMessages();
    } catch (loadError) {
      console.error("Could not refresh Group Chat messages after clear failure", loadError);
      refreshError = ` The list could not be refreshed: ${loadError.message || String(loadError)}`;
    }
    status.classList.add("error");
    status.textContent = `Clear failed; some batches may already be deleted: ${message}.${refreshError}`;
  }
});

document.getElementById("selectAllProtests").addEventListener("change", (event) => {
  document.querySelectorAll("#adminProtestList [data-protest-id]").forEach((checkbox) => {
    checkbox.checked = event.target.checked;
  });
  updateAdminProtestControls();
});

document.getElementById("refreshAdminProtests").addEventListener("click", async () => {
  const status = document.getElementById("adminProtestStatus");
  status.classList.remove("error");
  status.textContent = "Refreshing protests…";
  try {
    await refreshProtests();
    status.textContent = "";
  } catch (error) {
    console.error("Could not refresh protests", error);
    status.classList.add("error");
    status.textContent = `Could not refresh protests: ${error.message || String(error)}`;
  }
});

document.getElementById("deleteSelectedProtests").addEventListener("click", async () => {
  if (useFirebase ? !isFirebaseAdmin() : sessionStorage.getItem("broski_admin") !== "1") {
    return alert("Admin login required.");
  }
  const ids = [...document.querySelectorAll("#adminProtestList [data-protest-id]:checked")]
    .map((checkbox) => checkbox.dataset.protestId);
  if (!ids.length) return;
  if (!confirm(`Permanently delete ${ids.length} selected ${ids.length === 1 ? "protest" : "protests"}?`)) return;
  const status = document.getElementById("adminProtestStatus");
  status.classList.remove("error");
  status.textContent = "Deleting selected protests…";
  try {
    await deleteProtests(ids);
    status.textContent = `Deleted ${ids.length} ${ids.length === 1 ? "protest" : "protests"}.`;
  } catch (error) {
    console.error("Could not delete selected protests", error);
    const message = error.message || String(error);
    let refreshError = "";
    try {
      await refreshProtests();
    } catch (loadError) {
      console.error("Could not refresh protests after delete failure", loadError);
      refreshError = ` The list could not be refreshed: ${loadError.message || String(loadError)}`;
    }
    status.classList.add("error");
    status.textContent = `Delete failed; some batches may already be deleted: ${message}.${refreshError}`;
  }
});

document.getElementById("clearAllProtests").addEventListener("click", async () => {
  if (useFirebase ? !isFirebaseAdmin() : sessionStorage.getItem("broski_admin") !== "1") {
    return alert("Admin login required.");
  }
  if (!confirm("Permanently delete every protest? This cannot be undone.")) return;
  const status = document.getElementById("adminProtestStatus");
  status.classList.remove("error");
  status.textContent = "Finding all protests…";
  try {
    const ids = useFirebase
      ? (await getDocs(collection(db, "protests"))).docs.map((protestDoc) => protestDoc.id)
      : (data.protests || []).map((protest) => protest.id);
    if (!ids.length) {
      status.textContent = "There are no protests to delete.";
      return;
    }
    status.textContent = "Deleting all protests…";
    await deleteProtests(ids);
    status.textContent = `Deleted all ${ids.length} protests.`;
  } catch (error) {
    console.error("Could not clear protests", error);
    const message = error.message || String(error);
    let refreshError = "";
    try {
      await refreshProtests();
    } catch (loadError) {
      console.error("Could not refresh protests after clear failure", loadError);
      refreshError = ` The list could not be refreshed: ${loadError.message || String(loadError)}`;
    }
    status.classList.add("error");
    status.textContent = `Clear failed; some batches may already be deleted: ${message}.${refreshError}`;
  }
});

document.getElementById("openProtestBtn").addEventListener("click", openProtestDialog);
document.getElementById("closeProtestBtn").addEventListener("click", () => document.getElementById("protestDialog").close());
document.getElementById("cancelProtestBtn").addEventListener("click", () => document.getElementById("protestDialog").close());
document.getElementById("protestForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = document.getElementById("protestForm");
  const status = document.getElementById("protestStatus");
  const season = getSeasonById(selectedSeasonId);
  const round = season?.schedule.find((item) => item.id === document.getElementById("protestRound").value);
  if (!round) {
    status.textContent = "Choose a race before submitting.";
    return;
  }
  const protest = {
    name: document.getElementById("protestName").value.trim(),
    seasonLabel: season.label,
    round: round.round,
    track: round.track,
    driver: document.getElementById("protestDriver").value.trim(),
    details: document.getElementById("protestDetails").value.trim(),
    replayTimestamp: document.getElementById("protestReplayTimestamp").value.trim(),
    evidence: document.getElementById("protestEvidence").value.trim(),
    createdAt: Date.now()
  };
  if (protest.evidence && !/^https?:\/\//i.test(protest.evidence)) {
    status.textContent = "Evidence link must start with https:// or http://.";
    return;
  }
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  status.textContent = "Sending…";
  try {
    if (useFirebase) {
      await addDoc(collection(db, "protests"), protest);
    } else {
      data.protests = [...(data.protests || []), { ...protest, id: `p${Date.now()}` }];
      saveLocal();
    }
  } catch (error) {
    console.error("Could not submit protest", error);
    status.textContent = `Could not send protest: ${error.message || String(error)}`;
    submit.disabled = false;
    return;
  }
  status.textContent = "Protest sent to the league admins.";
  try {
    form.reset();
    applyIdentityToForms();
  } catch (error) {
    console.error("Protest was saved, but the form could not be reset", error);
  }
  if (!useFirebase && document.getElementById("adminPanel").classList.contains("hidden") === false) {
    try {
      renderAdminProtests();
    } catch (error) {
      console.error("Protest was saved, but the admin list could not be refreshed", error);
    }
  }
  window.setTimeout(() => document.getElementById("protestDialog").close(), 1100);
  submit.disabled = false;
});

document.getElementById("dailyMessageIsPoll").addEventListener("change", (event) => {
  document.getElementById("dailyPollOptionsRow").classList.toggle("hidden", !event.target.checked);
});

document.getElementById("liveryOpenBtn").addEventListener("click", (event) => {
  if (!canUseLiveryStudio()) {
    event.preventDefault();
    renderLiveryStudioLink();
    return;
  }
  bumpMemberStat("liveryOpens");
});

document.getElementById("liveryCreateAccountBtn").addEventListener("click", () => {
  endVisitorSession();
  refreshIdentity();
  showAuthView("signup");
});

document.getElementById("liverySignInBtn").addEventListener("click", () => {
  endVisitorSession();
  refreshIdentity();
  showAuthView("signin");
});

document.getElementById("liveryCopyBtn").addEventListener("click", async () => {
  const field = document.getElementById("liveryUrlField");
  const status = document.getElementById("liveryCopyStatus");
  const url = getSafeExternalUrl(data.liveryStudioUrl);
  if (!url || !canUseLiveryStudio()) return;
  try {
    await navigator.clipboard.writeText(url);
    status.textContent = "Link copied. Paste it into your browser's address bar.";
  } catch {
    // Clipboard API unavailable (e.g. not HTTPS): select the text so it can be copied by hand.
    field.focus();
    field.select();
    const copied = document.execCommand?.("copy");
    status.textContent = copied
      ? "Link copied. Paste it into your browser's address bar."
      : "Press and hold the link above, then choose Copy.";
  }
});
document.querySelectorAll(".nav-link").forEach((a) => {
  a.addEventListener("click", (e) => {
    e.preventDefault();
    showSection(a.dataset.section, true);
  });
});
document.querySelectorAll("[data-section]").forEach((el) => {
  if (el.classList.contains("nav-link")) return;
  el.addEventListener("click", (e) => {
    e.preventDefault();
    const id = el.getAttribute("data-section");
    if (id) showSection(id, true);
  });
});
// The full menu opens as a dropdown from the header button, or as a sheet above the bottom bar from More.
// The More sheet skips pages that already have a bottom-bar tab.
{
  const tabSections = new Set([...document.querySelectorAll(".tab-link[data-section]")].map((t) => t.dataset.section));
  document.querySelectorAll("#mainNav .nav-link").forEach((link) => {
    link.classList.toggle("in-tab-bar", tabSections.has(link.dataset.section));
  });
}
function setMainNavOpen(open, asSheet = false) {
  const nav = document.getElementById("mainNav");
  nav.classList.toggle("open", open);
  nav.classList.toggle("as-sheet", open && asSheet);
  document.getElementById("navScrim").hidden = !(open && asSheet);
  document.getElementById("tabMoreBtn").setAttribute("aria-expanded", String(open && asSheet));
  document.getElementById("tabMoreBtn").classList.toggle("open", open && asSheet);
}
document.getElementById("tabMoreBtn").addEventListener("click", () => {
  const nav = document.getElementById("mainNav");
  setMainNavOpen(!nav.classList.contains("as-sheet"), true);
});
document.getElementById("navScrim").addEventListener("click", () => setMainNavOpen(false));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && document.getElementById("mainNav").classList.contains("open")) setMainNavOpen(false);
});

document.getElementById("bannerFile").addEventListener("change", async (event) => {
  const input = event.target;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  const status = document.getElementById("bannerStatus");
  status.classList.remove("error");
  status.textContent = "Saving banner…";
  try {
    const url = await encodeBannerImage(file);
    await writeLeagueMedia(BANNER_DOC_ID, url);
    showHomeBanner(url);
    cacheHomeBanner(url);
    status.textContent = "Banner saved. Everyone sees it on the home page now.";
  } catch (error) {
    console.error("Could not save the banner", error);
    status.classList.add("error");
    status.textContent = `Could not save the banner: ${error.message || String(error)}`;
  }
});

document.getElementById("bannerRemoveBtn").addEventListener("click", async () => {
  if (!confirm("Remove the uploaded banner and go back to the default one?")) return;
  const status = document.getElementById("bannerStatus");
  status.classList.remove("error");
  status.textContent = "Removing banner…";
  try {
    await writeLeagueMedia(BANNER_DOC_ID, "");
    showHomeBanner("");
    cacheHomeBanner("");
    status.textContent = "Back to the default banner.";
  } catch (error) {
    status.classList.add("error");
    status.textContent = `Could not remove the banner: ${error.message || String(error)}`;
  }
});

function renderTrackMapAdmin() {
  const track = document.getElementById("editTrack").value.trim();
  fillConfigOptions("editConfigOptions", track);
  const preview = document.getElementById("trackMapPreview");
  if (!track) {
    preview.className = "track-map-preview";
    preview.innerHTML = `<span class="muted small">Pick a round with a track first.</span>`;
    return;
  }
  preview.className = "track-map-preview";
  preview.innerHTML = renderTrackMap(track, document.getElementById("editConfig").value.trim());
}

document.getElementById("editTrack").addEventListener("input", () => renderTrackMapAdmin());
document.getElementById("editConfig").addEventListener("input", () => renderTrackMapAdmin());
document.getElementById("newRoundTrack").addEventListener("input", (event) => {
  fillConfigOptions("newRoundConfigOptions", event.target.value);
});

document.getElementById("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = document.getElementById("loginError");
  err.classList.add("hidden");
  const password = document.getElementById("adminPassword").value;
  if (useFirebase) {
    const email = document.getElementById("adminEmail").value.trim();
    try {
      endVisitorSession();
      const credential = await signInWithEmailAndPassword(auth, email, password);
      document.getElementById("adminPassword").value = "";
      authUser = credential.user;
      await loadAdminListing(credential.user);
      if (!isFirebaseAdmin(credential.user) && !needsAdminVerification(credential.user)) {
        err.textContent = "Signed in, but this account isn't an admin.";
        err.classList.remove("hidden");
        return;
      }
      updateAdminAccess();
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

document.getElementById("sendVerifyBtn").addEventListener("click", async () => {
  const status = document.getElementById("adminVerifyStatus");
  if (!authUser) return;
  try {
    await sendEmailVerification(authUser);
    status.textContent = `Verification email sent to ${authUser.email}. Click the link, then come back and press "I've verified". Check your spam folder too.`;
  } catch (error) {
    status.textContent = `Could not send: ${friendlyAuthError(error)}`;
  }
});

document.getElementById("checkVerifyBtn").addEventListener("click", async () => {
  const status = document.getElementById("adminVerifyStatus");
  if (!authUser) return;
  try {
    await authUser.reload();
    await authUser.getIdToken(true);
    authUser = auth.currentUser;
    await loadAdminListing(authUser);
    if (authUser.emailVerified) {
      status.textContent = "";
      updateAdminAccess();
    } else {
      status.textContent = "Not verified yet. Click the link in the email first.";
    }
  } catch (error) {
    status.textContent = `Could not check: ${friendlyAuthError(error)}`;
  }
});

document.getElementById("addAdminForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = document.getElementById("newAdminEmail");
  const status = document.getElementById("adminListStatus");
  const email = normalizeEmail(input.value);
  if (!email || !useFirebase || !adminUser) return;
  try {
    await setDoc(doc(db, "admins", email), { email, addedBy: normalizeEmail(authUser.email), addedAt: Date.now() });
    input.value = "";
    status.textContent = `${email} added. They need to sign in, open Admin, and verify their email once.`;
    await refreshAdminList();
  } catch (error) {
    status.textContent = `Could not add admin: ${friendlyAuthError(error)}`;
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
    const seasonsSnap = await getDocs(collection(db, "seasons"));
    for (const seasonDoc of seasonsSnap.docs) await deleteDoc(seasonDoc.ref);
    await setDoc(doc(db, "seasons", defaultData.activeSeasonId), {
      id: defaultData.activeSeasonId,
      label: defaultData.seasonLabel,
      schedule: structuredClone(defaultData.schedule),
      results: structuredClone(defaultData.results),
      pointsScale: structuredClone(defaultData.pointsScale),
      drops: defaultData.drops,
      createdAt: serverTimestamp()
    });
    await setDoc(doc(db, "league", "settings"), {
      leagueName: defaultData.leagueName,
      seasonLabel: defaultData.seasonLabel,
      pointsScale: defaultData.pointsScale,
      drops: defaultData.drops,
      activeSeasonId: defaultData.activeSeasonId
    });
    const dailySnap = await getDocs(collection(db, "dailyMessages"));
    for (const dailyDoc of dailySnap.docs) await deleteDoc(dailyDoc.ref);
    await loadFromFirestore();
    alert("Firestore demo data restored.");
  } else {
    data = structuredClone(defaultData);
    ensureSeasonModel();
    saveLocal();
    refreshAll();
    alert("Local demo data restored.");
  }
  fillAdminForms();
});

document.getElementById("uploadRound").addEventListener("change", () => {
  const season = getAdminSeason();
  const round = season?.schedule.find((item) => item.id === document.getElementById("uploadRound").value);
  document.getElementById("raceYoutubeUrl").value = round?.youtubeUrl || "";
  document.getElementById("raceYoutubeUrlStatus").textContent = "";
  document.getElementById("raceYoutubeUrlStatus").classList.remove("error");
  fillRaceSummaryEditor();
  fillLapDataStatus();
});

async function fillLapDataStatus() {
  const status = document.getElementById("lapDataStatus");
  const roundId = document.getElementById("uploadRound").value;
  status.classList.remove("error");
  status.textContent = "";
  if (!roundId) return;
  const chart = await loadLapChart(roundId);
  if (document.getElementById("uploadRound").value !== roundId) return;
  status.textContent = chart?.drivers?.length
    ? `Lap data saved: ${chart.drivers.length} drivers, ${chart.laps} laps.`
    : "No lap data for this round. The replay uses the results only.";
}

document.getElementById("saveLapDataBtn").addEventListener("click", async () => {
  if (useFirebase && !adminUser) return alert("Login required.");
  const status = document.getElementById("lapDataStatus");
  const fileInput = document.getElementById("lapDataFile");
  const pasteInput = document.getElementById("lapDataPaste");
  status.classList.add("error");
  const season = getAdminSeason();
  const roundId = document.getElementById("uploadRound").value;
  const round = season?.schedule.find((item) => item.id === roundId);
  if (!round) {
    status.textContent = "Choose a round in the selected season.";
    return;
  }
  const rows = season.results?.[roundId] || [];
  if (!rows.length) {
    status.textContent = "Upload results for this round first.";
    return;
  }
  const texts = [];
  for (const file of fileInput.files || []) texts.push(await file.text());
  if (!texts.length && pasteInput.value.trim()) texts.push(pasteInput.value.trim());
  if (!texts.length) {
    status.textContent = "Provide a lap data file or paste.";
    return;
  }
  let raws;
  try {
    raws = texts.map((text) => JSON.parse(text));
  } catch (error) {
    status.textContent = `Invalid JSON: ${error.message}`;
    return;
  }
  const { chart, unmatched = [], error } = parseLapData(raws, rows);
  if (error) {
    status.textContent = error;
    return;
  }
  status.classList.remove("error");
  status.textContent = "Saving lap data…";
  try {
    await saveLapChart(roundId, { ...chart, uploadedAt: Date.now() });
  } catch (saveError) {
    console.error("Could not save lap data", saveError);
    status.classList.add("error");
    status.textContent = `Could not save lap data: ${saveError.message || String(saveError)}`;
    return;
  }
  fileInput.value = "";
  pasteInput.value = "";
  status.textContent = `Saved lap data: ${chart.drivers.length} drivers, ${chart.laps} laps.` +
    (unmatched.length ? ` Not in the lap data (they run their average lap): ${unmatched.join(", ")}.` : "");
  renderResults();
});

document.getElementById("removeLapDataBtn").addEventListener("click", async () => {
  if (useFirebase && !adminUser) return alert("Login required.");
  const status = document.getElementById("lapDataStatus");
  const roundId = document.getElementById("uploadRound").value;
  if (!roundId) return;
  if (!confirm("Remove this round's lap data? The replay goes back to using the results only.")) return;
  status.classList.remove("error");
  try {
    await saveLapChart(roundId, null);
    status.textContent = "Lap data removed.";
    renderResults();
  } catch (error) {
    console.error("Could not remove lap data", error);
    status.classList.add("error");
    status.textContent = `Could not remove lap data: ${error.message || String(error)}`;
  }
});

document.getElementById("saveRaceYoutubeUrlBtn").addEventListener("click", async () => {
  if (useFirebase && !adminUser) return alert("Login required.");
  const season = getAdminSeason();
  const roundId = document.getElementById("uploadRound").value;
  const round = season?.schedule.find((item) => item.id === roundId);
  const status = document.getElementById("raceYoutubeUrlStatus");
  status.classList.remove("error");
  if (!round) {
    status.classList.add("error");
    status.textContent = "Choose a round in the selected season.";
    return;
  }
  const youtubeUrl = getYoutubeUrl(document.getElementById("raceYoutubeUrl").value);
  if (youtubeUrl === null) {
    status.classList.add("error");
    status.textContent = "Enter a secure YouTube link (youtube.com or youtu.be).";
    return;
  }
  round.youtubeUrl = youtubeUrl;
  status.textContent = "Saving video link…";
  try {
    await saveScheduleItem(round, season);
    status.textContent = youtubeUrl ? "Race video link saved." : "Race video link removed.";
    renderResults();
  } catch (error) {
    console.error("Could not save race video link", error);
    status.classList.add("error");
    status.textContent = `Could not save video link: ${error.message || String(error)}`;
  }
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
  const season = getAdminSeason();
  if (!season) {
    status.textContent = "Choose a season in Admin first.";
    return;
  }
  const normalized = normalizeResults(parsed, season);
  if (!normalized.length) {
    status.textContent = "No driver results found in that JSON.";
    return;
  }
  const raceMetadata = getRaceMetadata(parsed);
  const roundId = document.getElementById("uploadRound").value;
  if (!roundId) {
    status.textContent = "Choose a round in the selected season.";
    return;
  }
  const target = season.schedule.find((item) => item.id === roundId);
  const savedRows = season.results?.[roundId];
  if (savedRows?.length) {
    const oldSession = target?.raceMetadata?.sessionId;
    const isOtherRace = oldSession && raceMetadata?.sessionId && String(oldSession) !== String(raceMetadata.sessionId);
    const question = `Round ${target?.round ?? "?"} already has results (${target?.track || "unknown track"}, ${savedRows.length} drivers).\n\n`
      + (isOtherRace ? "This file is from a different race. " : "")
      + "Replace the saved results? They can't be brought back.";
    if (!confirm(question)) {
      status.textContent = "Nothing was saved. Choose another round to keep both races.";
      return;
    }
  }
  await saveResults(roundId, normalized, season);
  const sched = season.schedule.find((s) => s.id === roundId);
  if (sched) {
    if (raceMetadata) {
      sched.raceMetadata = raceMetadata;
      if (raceMetadata.trackName) sched.track = raceMetadata.trackName;
      if (raceMetadata.configName) sched.config = raceMetadata.configName;
      if (raceMetadata.startAt) sched.startAt = raceMetadata.startAt;
      const eventCars = [...new Set(normalized.map((entry) => entry.carName).filter(Boolean))];
      if (eventCars.length === 1) sched.car = eventCars[0];
    }
    sched.status = "completed";
    sched.summary = null;
    await saveScheduleItem(sched, season);
  }
  status.textContent = `Saved ${normalized.length} drivers${raceMetadata?.trackName ? ` from ${raceMetadata.trackName}` : ""}.`;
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
  const season = getAdminSeason();
  if (!season) return alert("Choose a season in Admin first.");
  const id = document.getElementById("editRoundSelect").value;
  const s = season.schedule.find((x) => x.id === id);
  if (!s) return;
  const date = document.getElementById("editDate").value;
  const time = document.getElementById("editTime").value;
  if (!date) return alert("Set the race date.");
  let startAt = null;
  const timeZone = s.timeZone || season.timeZone || getLocalTimeZone();
  if (time) {
    startAt = getRaceStartAt(date, time, timeZone);
    if (!startAt) return alert("Could not schedule this race time. Check the date, time, and daylight-saving transition.");
  }
  const previous = { ...s };
  s.date = date;
  if (time) {
    s.time = time;
    s.timeZone = timeZone;
    s.startAt = startAt;
  } else {
    s.time = "";
    s.timeZone = "";
    s.startAt = "";
  }
  s.track = document.getElementById("editTrack").value.trim();
  s.config = document.getElementById("editConfig").value.trim();
  s.status = document.getElementById("editStatus").value;
  try {
    await saveScheduleItem(s, season);
  } catch (error) {
    const roundIndex = season.schedule.findIndex((item) => item.id === id);
    if (roundIndex >= 0) season.schedule[roundIndex] = previous;
    if (season.id === data.activeSeasonId) loadSeasonIntoActiveData(season);
    fillAdminForms();
    console.error("Could not save schedule item", error);
    return alert(`Could not save round: ${error instanceof Error ? error.message : String(error)}`);
  }
  refreshAll();
  fillAdminForms();
  alert("Schedule updated.");
});

document.getElementById("deleteRoundBtn").addEventListener("click", async () => {
  if (useFirebase && !adminUser) return alert("Login required.");
  const season = getAdminSeason();
  if (!season) return alert("Choose a season in Admin first.");
  const id = document.getElementById("editRoundSelect").value;
  const round = season.schedule.find((item) => item.id === id);
  if (!round) return;
  if (!confirm(`Permanently delete R${round.round} · ${round.track} and its uploaded results?`)) return;

  const previousSchedule = structuredClone(season.schedule);
  const previousResults = structuredClone(season.results);
  season.schedule = season.schedule.filter((item) => item.id !== id);
  delete season.results[id];
  if (season.id === data.activeSeasonId) loadSeasonIntoActiveData(season);
  try {
    if (useFirebase) {
      const batch = writeBatch(db);
      const scheduleUsedElsewhere = data.seasons.some((item) =>
        item.id !== season.id && (
          item.schedule?.some((other) => other.id === id) ||
          Object.prototype.hasOwnProperty.call(item.results || {}, id)
        )
      );
      const resultsUsedElsewhere = data.seasons.some((item) =>
        item.id !== season.id && (
          item.schedule?.some((other) => other.id === id) ||
          Object.prototype.hasOwnProperty.call(item.results || {}, id)
        )
      );
      if (!scheduleUsedElsewhere) batch.delete(doc(db, "schedule", id));
      if (!resultsUsedElsewhere) {
        batch.delete(doc(db, "results", id));
        batch.delete(doc(db, "lapCharts", id));
        lapChartCache.delete(id);
      }
      const { id: seasonId, ...seasonData } = season;
      batch.set(doc(db, "seasons", seasonId), seasonData);
      if (season.id === data.activeSeasonId) {
        batch.set(doc(db, "league", "settings"), {
          activeSeasonId: season.id,
          seasonLabel: season.label,
          pointsScale: season.pointsScale,
          drops: season.drops
        }, { merge: true });
      }
      await batch.commit();
    } else saveLocal();
  } catch (error) {
    season.schedule = previousSchedule;
    season.results = previousResults;
    if (season.id === data.activeSeasonId) loadSeasonIntoActiveData(season);
    fillAdminForms();
    console.error("Could not delete round", error);
    return alert(`Could not delete round: ${error instanceof Error ? error.message : String(error)}`);
  }
  selectedRoundId = null;
  refreshAll();
  fillAdminForms();
  alert(`Round ${round.round} and its results were deleted.`);
});

document.getElementById("addRoundBtn").addEventListener("click", async () => {
  if (useFirebase && !adminUser) return alert("Login required.");
  const season = getAdminSeason();
  if (!season) return alert("Choose a season in Admin first.");
  const track = document.getElementById("newRoundTrack").value.trim();
  if (!track) return alert("Enter a track name.");
  if (!season.firstRaceDate || !season.raceTime || !season.timeZone) {
    return alert("Create the season with its weekly timing before adding rounds.");
  }
  const round = Math.max(0, ...season.schedule.map((item) => Number(item.round) || 0)) + 1;
  const date = getWeeklyRaceDate(season.firstRaceDate, round);
  const startAt = date && getRaceStartAt(date, season.raceTime, season.timeZone);
  if (!startAt) return alert("Could not calculate the next race time. Check the season timing.");
  const item = {
    id: `${season.id}-r${round}`,
    round,
    date,
    time: season.raceTime,
    timeZone: season.timeZone,
    startAt,
    track,
    config: document.getElementById("newRoundConfig").value.trim(),
    status: "upcoming"
  };
  if (season.schedule.some((existing) => existing.id === item.id)) item.id += `-${Date.now()}`;
  season.schedule.push(item);
  await saveScheduleItem(item, season);
  document.getElementById("newRoundTrack").value = "";
  document.getElementById("newRoundConfig").value = "";
  fillConfigOptions("newRoundConfigOptions", "");
  refreshAll();
  fillAdminForms();
  alert(`Round ${round} added.`);
});

document.getElementById("createSeasonBtn").addEventListener("click", async () => {
  if (useFirebase && !adminUser) return alert("Login required.");
  const label = document.getElementById("newSeasonLabel").value.trim();
  const firstRaceDate = document.getElementById("seasonFirstRaceDate").value;
  const raceTime = document.getElementById("seasonRaceTime").value;
  if (!firstRaceDate || !raceTime) return alert("Set the first race date and start time.");
  const timeZone = getLocalTimeZone();
  if (!getRaceStartAt(firstRaceDate, raceTime, timeZone)) {
    return alert("Could not schedule the first race. Check the date, time, and daylight-saving transition.");
  }

  if (!label) {
    const season = getAdminSeason();
    if (!season) return alert("Enter a season name to add one, or choose a season to update its timing.");
    const updatedSchedule = season.schedule.map((race) => {
      const date = getWeeklyRaceDate(firstRaceDate, Number(race.round));
      const startAt = date && getRaceStartAt(date, raceTime, timeZone);
      return date && startAt ? { ...race, date, time: raceTime, timeZone, startAt } : null;
    });
    if (updatedSchedule.some((race) => !race)) {
      return alert("Could not schedule every round. Check the date, time, and daylight-saving transition.");
    }
    const previousTiming = {
      firstRaceDate: season.firstRaceDate,
      raceTime: season.raceTime,
      timeZone: season.timeZone,
      schedule: season.schedule
    };
    season.firstRaceDate = firstRaceDate;
    season.raceTime = raceTime;
    season.timeZone = timeZone;
    season.schedule = updatedSchedule;
    try {
      await saveAdminSeason(season);
    } catch (error) {
      Object.assign(season, previousTiming);
      if (season.id === data.activeSeasonId) loadSeasonIntoActiveData(season);
      fillAdminForms();
      console.error("Could not save season timing", error);
      return alert(`Could not save season timing: ${error instanceof Error ? error.message : String(error)}`);
    }
    refreshAll();
    fillAdminForms();
    alert(`${season.label} timing saved.`);
    document.getElementById("newRoundTrack").focus();
    return;
  }

  try {
    syncActiveSeason();
    await saveActiveSeason();
  } catch (error) {
    console.error("Could not preserve current season before adding another", error);
    return alert(`Could not add season: ${error instanceof Error ? error.message : String(error)}`);
  }
  const templateSeason = getAdminSeason();
  const previousAdminSeasonId = adminSeasonId;
  const season = {
    id: createSeasonId(label),
    label,
    schedule: [],
    results: {},
    cars: normalizeSeasonCars(templateSeason?.cars || data.cars),
    pointsScale: structuredClone(templateSeason?.pointsScale || data.pointsScale || defaultData.pointsScale),
    drops: Number(templateSeason?.drops ?? data.drops) || 0,
    firstRaceDate,
    raceTime,
    timeZone,
    createdAt: Date.now()
  };
  data.seasons.push(season);
  adminSeasonId = season.id;
  selectedRoundId = null;
  try {
    if (useFirebase) {
      const { id, ...seasonData } = season;
      await setDoc(doc(db, "seasons", id), seasonData);
    } else saveLocal();
  } catch (error) {
    data.seasons = data.seasons.filter((item) => item.id !== season.id);
    adminSeasonId = previousAdminSeasonId;
    fillAdminForms();
    console.error("Could not add season", error);
    return alert(`Could not add season: ${error instanceof Error ? error.message : String(error)}`);
  }
  document.getElementById("newSeasonLabel").value = "";
  refreshAll();
  fillAdminForms();
  alert(data.activeSeasonId
    ? `${label} added. The public current season remains ${data.seasonLabel}.`
    : `${label} added. There is no public current season; use Make current when ready.`);
  document.getElementById("newRoundTrack").focus();
});

document.getElementById("savePointsBtn").addEventListener("click", async () => {
  if (useFirebase && !adminUser) return alert("Login required.");
  const season = getAdminSeason();
  if (!season) return alert("Choose a season in Admin first.");
  const scale = document
    .getElementById("pointsScale")
    .value.split(",")
    .map((x) => Number(x.trim()))
    .filter((n) => !Number.isNaN(n));
  season.pointsScale = scale.length ? scale : defaultData.pointsScale;
  season.drops = Math.max(0, Number(document.getElementById("drops").value) || 0);
  await saveAdminSeason(season);
  refreshAll();
  alert("Points rules saved.");
});

document.getElementById("saveLeagueBtn").addEventListener("click", async () => {
  if (useFirebase && !adminUser) return alert("Login required.");
  data.leagueName = document.getElementById("leagueName").value.trim() || data.leagueName;
  const liveryUrl = document.getElementById("liveryStudioUrl").value.trim();
  if (liveryUrl && !getSafeExternalUrl(liveryUrl)) {
    return alert("The AI Livery Studio link must be a full web address starting with https:// or http://.");
  }
  data.liveryStudioUrl = liveryUrl;
  await saveSettings();
  if (!useFirebase) saveLocal();
  refreshAll();
  alert("League info saved.");
});

document.getElementById("saveDailyMessageBtn").addEventListener("click", async () => {
  if (useFirebase && !adminUser) return alert("Login required.");
  const text = document.getElementById("dailyMessageText").value.trim();
  const isPoll = document.getElementById("dailyMessageIsPoll").checked;
  if (!text) return alert("Enter a daily message.");
  const options = isPoll
    ? document.getElementById("dailyPollOptions").value.split("\n").map((option) => option.trim()).filter(Boolean)
    : [];
  if (isPoll && (options.length < 2 || options.length > 10)) {
    return alert("A poll needs between 2 and 10 options.");
  }
  const message = {
    id: `daily-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    text,
    isPoll,
    options,
    createdAt: Date.now()
  };
  await saveDailyMessage(message);
  alert("Daily message published.");
});

document.getElementById("dailyPollResultsBtn").addEventListener("click", (event) => {
  if (useFirebase && !adminUser) return alert("Login required.");
  if (data.dailyMessage?.isPoll) handlePollResultsButton(data.dailyMessage, event.currentTarget);
});

document.getElementById("clearDailyMessageBtn").addEventListener("click", async () => {
  if (useFirebase && !adminUser) return alert("Login required.");
  if (!data.dailyMessage) return;
  if (!confirm("Clear the current daily message and poll?")) return;
  await clearDailyMessage();
  document.getElementById("dailyMessageText").value = "";
  document.getElementById("dailyPollOptions").value = "";
  document.getElementById("dailyMessageIsPoll").checked = false;
  document.getElementById("dailyPollOptionsRow").classList.add("hidden");
  alert("Daily message cleared.");
});

document.getElementById("dailyPostIsPoll").addEventListener("change", (event) => {
  document.getElementById("dailyPostOptionsRow").classList.toggle("hidden", !event.target.checked);
});

document.getElementById("addDailyPostBtn").addEventListener("click", async () => {
  if (useFirebase && !adminUser) return alert("Login required.");
  const text = document.getElementById("dailyPostText").value.trim();
  const isPoll = document.getElementById("dailyPostIsPoll").checked;
  if (!text) return alert("Enter a message.");
  const options = isPoll
    ? document.getElementById("dailyPostOptions").value.split("\n").map((option) => option.trim()).filter(Boolean)
    : [];
  if (isPoll && (options.length < 2 || options.length > 10)) {
    return alert("A poll needs between 2 and 10 options.");
  }
  const post = {
    id: `post-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    text,
    isPoll,
    options,
    createdAt: Date.now()
  };
  try {
    await addDailyPost(post);
  } catch (error) {
    return alert(`Could not add it: ${error.message}`);
  }
  document.getElementById("dailyPostText").value = "";
  document.getElementById("dailyPostOptions").value = "";
  document.getElementById("dailyPostIsPoll").checked = false;
  document.getElementById("dailyPostOptionsRow").classList.add("hidden");
  alert(isPoll ? "Poll added." : "Message added.");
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
      data.liveryStudioUrl = imported.liveryStudioUrl ?? data.liveryStudioUrl;
      if (Array.isArray(imported.aboutSections)) data.aboutSections = normalizeAboutSections(imported.aboutSections);
      data.seasonLabel = imported.seasonLabel || data.seasonLabel;
      data.pointsScale = imported.pointsScale || data.pointsScale;
      data.drops = imported.drops ?? data.drops;
      data.schedule = imported.schedule;
      data.results = imported.results || {};
      const seasonsSnap = await getDocs(collection(db, "seasons"));
      for (const seasonDoc of seasonsSnap.docs) await deleteDoc(seasonDoc.ref);
      data.seasons = Array.isArray(imported.seasons) && imported.seasons.length
        ? imported.seasons
        : [seasonSnapshot(imported.activeSeasonId || data.activeSeasonId || "season-current", data.seasonLabel)];
      data.activeSeasonId = imported.activeSeasonId || data.seasons[0].id;
      for (const season of data.seasons) {
        const { id, ...rest } = season;
        await setDoc(doc(db, "seasons", id), rest);
      }
      const activeSeason = getSeasonById(data.activeSeasonId);
      if (activeSeason) activateSeason(activeSeason);
      if (imported.dailyMessage) {
        data.dailyMessage = imported.dailyMessage;
        await setDoc(doc(db, "dailyMessages", "current"), imported.dailyMessage);
      } else {
        data.dailyMessage = null;
        await deleteDoc(doc(db, "dailyMessages", "current"));
      }
      const dailySnap = await getDocs(collection(db, "dailyMessages"));
      for (const dailyDoc of dailySnap.docs) {
        if (dailyDoc.id !== "current") await deleteDoc(dailyDoc.ref);
      }
      for (const post of Array.isArray(imported.dailyPosts) ? imported.dailyPosts : []) {
        if (post?.id && post.id !== "current" && post.text) await setDoc(doc(db, "dailyMessages", post.id), post);
      }
      await saveSettings();
      await loadFromFirestore();
    } else {
      data = { ...data, ...imported };
      ensureSeasonModel();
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

const driverHubForm = document.getElementById("driverHubForm");
driverHubForm.addEventListener("submit", saveDriverHub);
driverHubForm.addEventListener("input", () => {
  driverHubForm.dataset.dirty = "true";
  updateAboutCount();
  document.getElementById("driverHubStatus").textContent = "";
});

notifier = createNotifications({
  escapeHtml,
  isMember: canUseSettings,
  myName: () => memberProfile?.iracingName || (isFirebaseAdmin(authUser) ? "League Admin" : ""),
  isAdmin: () => isFirebaseAdmin(authUser),
  isViewingChatTopic: (topic) => document.getElementById("hub").classList.contains("active") && hubReadTopic === topic,
  goTo: (section) => {
    if (document.getElementById(section)) showSection(section, true);
  }
});

attachMentionAutocomplete(document.getElementById("hubMessage"), () => {
  loadMemberNames();
  const pinned = hasAdminAccess() ? [EVERYONE_MENTION, ADMIN_MENTION] : [ADMIN_MENTION];
  return [...pinned, ...memberNames.filter((name) => !isMyDriverName(name))];
});

const hubNameInput = document.getElementById("hubName");
loadHubDisplayName();
hubNameInput.addEventListener("change", () => persistHubDisplayName(hubNameInput.value));

document.getElementById("hubForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  const status = document.getElementById("hubPostStatus");
  const submitButton = form.querySelector('button[type="submit"]');
  const name = document.getElementById("hubName").value.trim();
  const text = document.getElementById("hubMessage").value.trim();
  const topic = hubReadTopic;
  if (!name || !topic) return;
  if (hubPictureEncoding) {
    status.textContent = "Still getting the picture ready…";
    return;
  }
  if (!text && !hubPendingPicture) {
    status.textContent = "Write a message or add a picture.";
    return;
  }
  if (!document.getElementById("hubName").readOnly) persistHubDisplayName(name);
  hubReadTopic = topic;
  submitButton.disabled = true;
  status.textContent = "Posting…";
  try {
    const replyTo = hubReplyTo && hubReplyTo.topic === topic
      ? { id: hubReplyTo.id, name: hubReplyTo.name, text: hubReplyTo.text }
      : null;
    await postMessage(name, text, topic, hubPendingPicture, replyTo);
    document.getElementById("hubMessage").value = "";
    clearHubPicture();
    setHubReply(null);
    markHubTopicRead(topic);
    renderHub();
    status.textContent = "";
  } catch (error) {
    console.error("Could not post Group Chat message", error);
    status.textContent = error?.code === "permission-denied"
      ? "Message not sent: Firestore denied the write. Publish the current firestore.rules."
      : `Message not sent: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    submitButton.disabled = false;
  }
});

let hubPendingPicture = null;
let hubPictureEncoding = false;

function clearHubPicture() {
  hubPendingPicture = null;
  document.getElementById("hubPictureFile").value = "";
  document.getElementById("hubPicturePreview").hidden = true;
  document.getElementById("hubPicturePreviewImg").removeAttribute("src");
}

document.getElementById("hubPictureFile").addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  const status = document.getElementById("hubPostStatus");
  hubPictureEncoding = true;
  status.textContent = "Getting the picture ready…";
  try {
    hubPendingPicture = await encodeChatImage(file);
    document.getElementById("hubPicturePreviewImg").src = hubPendingPicture.thumb;
    document.getElementById("hubPicturePreview").hidden = false;
    status.textContent = "";
  } catch (error) {
    console.error("Could not read the picture", error);
    clearHubPicture();
    status.textContent = `Could not add that picture: ${error.message || String(error)}`;
  } finally {
    hubPictureEncoding = false;
  }
});

document.getElementById("hubPictureRemove").addEventListener("click", clearHubPicture);

document.getElementById("hubFeed").addEventListener("click", (event) => {
  const imageButton = event.target.closest("[data-chat-image]");
  if (imageButton) {
    openChatImage(imageButton.dataset.chatImage);
    return;
  }
  const reactButton = event.target.closest("[data-react]");
  if (reactButton) {
    toggleChatReaction(reactButton.dataset.message, reactButton.dataset.react);
    return;
  }
  const replyButton = event.target.closest("[data-reply]");
  if (replyButton) {
    const message = findChatMessage(replyButton.dataset.reply);
    if (!message) return;
    setHubReply(message);
    const textarea = document.getElementById("hubMessage");
    document.getElementById("hubForm").scrollIntoView({ behavior: "smooth", block: "center" });
    textarea.focus({ preventScroll: true });
    return;
  }
  const quote = event.target.closest("[data-jump-to]");
  if (quote) jumpToChatMessage(quote.dataset.jumpTo);
});

document.getElementById("hubReplyCancel").addEventListener("click", () => setHubReply(null));

document.getElementById("rivalClose").addEventListener("click", () => document.getElementById("rivalDialog").close());
document.getElementById("rivalDialog").addEventListener("click", (event) => {
  if (event.target === event.currentTarget) event.currentTarget.close();
  const scope = event.target instanceof Element ? event.target.closest("[data-rival-scope]") : null;
  if (scope && rivalView) {
    rivalView.scope = scope.dataset.rivalScope;
    renderRivalry();
  }
});
document.getElementById("rivalCompare").addEventListener("change", (event) => {
  if (!rivalView) return;
  rivalView.b = event.target.value;
  renderRivalry();
});
document.getElementById("rivalDialog").addEventListener("close", () => {
  rivalView = null;
});

document.getElementById("imageViewerClose").addEventListener("click", () => document.getElementById("imageViewer").close());
document.getElementById("imageViewer").addEventListener("click", (event) => {
  // Clicking the dark area around the picture closes it.
  if (event.target === event.currentTarget) event.currentTarget.close();
});
document.getElementById("imageViewer").addEventListener("close", () => {
  imageViewerMessage = null;
  galleryViewingId = null;
});

document.getElementById("imageViewerSaveBtn").addEventListener("click", async () => {
  if (!hasAdminAccess() || !imageViewerMessage) return;
  const status = document.getElementById("imageViewerStatus");
  const button = document.getElementById("imageViewerSaveBtn");
  button.disabled = true;
  status.textContent = "Saving to Featured Liveries…";
  try {
    await saveFeaturedLivery(imageViewerMessage);
    status.textContent = `Saved. Find it under Admin → Home page banner → Featured liveries.`;
  } catch (error) {
    console.error("Could not save the featured livery", error);
    status.textContent = error?.code === "permission-denied"
      ? "Not saved: Firestore denied the write. Publish the current firestore.rules."
      : `Not saved: ${error.message || String(error)}`;
  } finally {
    button.disabled = false;
  }
});

document.getElementById("featuredLiveriesPanel").addEventListener("toggle", (event) => {
  if (event.currentTarget.open) refreshFeaturedLiveries();
});
document.getElementById("featuredLiveryList").addEventListener("change", (event) => {
  if (event.target.name !== "featuredLivery") return;
  selectedFeaturedLiveryId = event.target.value;
  document.getElementById("postFeaturedLiveryBtn").disabled = false;
});
document.getElementById("featuredLiveryList").addEventListener("click", (event) => {
  const button = event.target.closest("[data-remove-livery]");
  if (!button) return;
  event.preventDefault();
  removeFeaturedLivery(button.dataset.removeLivery);
});
document.getElementById("postFeaturedLiveryBtn").addEventListener("click", () => {
  if (!hasAdminAccess()) return alert("Admin login required.");
  postFeaturedLivery();
});

document.getElementById("hubReadTopic").addEventListener("click", (event) => {
  const chip = event.target.closest(".hub-topic-chip");
  if (!chip) return;
  hubReadTopic = chip.dataset.topic;
  markHubTopicRead(hubReadTopic);
  renderHub();
});

function showSectionFromLocation() {
  const id = location.hash.replace("#", "") || "home";
  if (document.getElementById(id)) showSection(id);
}

window.addEventListener("hashchange", showSectionFromLocation);
window.addEventListener("popstate", showSectionFromLocation);
window.addEventListener("scroll", () => {
  if (hubHistoryLoadError) hubHistoryLoadError = "";
  maybeLoadOlderHubMessages();
}, { passive: true });

loadVisitorName();
initAuthGate();
showCachedHomeBanner();
const sharedRaceLink = readSharedRaceLink();
initFirebase().then(async () => {
  refreshHomeBanner();
  refreshAll();
  await enterFromSharedRaceLink(sharedRaceLink);
  refreshIdentity();
  if (openSharedRace(sharedRaceLink)) return;
  showSection("home");
  if (location.hash !== "#home" || location.search) {
    history.replaceState({ section: "home" }, "", `${location.pathname}#home`);
  }
}).finally(() => {
  document.getElementById("appLoadingScreen").classList.add("hidden");
});

if ("serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./service-worker.js").catch((error) => {
      console.error("Service worker registration failed", error);
    });
  });
}
