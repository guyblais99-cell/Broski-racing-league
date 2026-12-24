# Prairie Thunder Racing League

Static iRacing league site with **optional Firebase** (free Spark plan) for live shared data.

Works offline/local first. Turn on Firebase when you’re ready so every visitor sees the same schedule, results, standings, and Group Chat.

---

## Quick start (no Firebase)

1. Open `index.html` in a browser, or deploy the folder to Vercel / GitHub Pages.
2. Admin password (local mode): **`thunder2026`**

---

## Enable Firebase (recommended)

Free Spark limits are plenty for a small league.

### 1. Create / open a Firebase project

1. Open https://console.firebase.google.com/
2. Create a project (or use an existing one)
3. **Build → Firestore Database → Create database**
   - Start in **production mode**
   - Pick a region close to you
4. **Build → Authentication → Get started → Sign-in method**
   - Enable **Email/Password**
5. **Authentication → Users → Add user**
   - Create your admin email + password (this is your site login)

### 2. Web app config

1. Project settings (gear) → **General** → **Your apps**. If no web app is listed, choose **Add app** → Web (`</>`).
2. Register a web app nickname, then select the **Config** option under Firebase SDK setup.
3. Copy the `firebaseConfig` object into `firebase-config.js` and set:

```js
export const FIREBASE_ENABLED = true;
```

Only use the web app config shown there. Do not copy a service-account key or Admin SDK credentials into this static site.

### 3. Security rules

1. Firestore → **Rules**
2. Apply the rules in `firestore.rules`
3. **Publish**

Firestore rules apply to the whole project. If you reuse a Firebase project for another app, merge these rules with the existing rules instead of replacing them. This league currently uses the top-level collections `league`, `schedule`, `results`, `seasons`, `messages`, `dailyMessages`, `dailyPollVotes`, `driverProfiles`, `driverPhotos`, `raceRsvps`, `featuredLiveries`, and `liveryGallery`; check that those paths do not collide with existing data.

Rules summary:

- Everyone can **read** schedule, results, settings, messages
- Everyone can **read** seasons and daily messages; signed-in admins manage them
- Anyone can cast an immutable poll vote; the browser limits each visitor to one vote per poll
- Only **signed-in admin** can change schedule / results / settings
- Anyone can **post** to Group Chat (length-limited)

### 4. Member accounts and password reset

The site opens on a login screen. Members create an account with their **iRacing name** (it must match exactly, so their results and standings rows get highlighted, and it's locked as their Group Chat and protest name). Visitors can skip login and browse or chat as `Visitor N`. Only members can file protests.

Firebase sends the "Forgot password?" emails itself, so you don't need an email server. To set it up in the Firebase Console:

1. **Project settings → General → Public-facing name**: set it to the league's name. The reset email uses this name.
2. **Authentication → Templates → Password reset**: optionally edit the sender name and subject.
3. **Authentication → Settings → Authorized domains**: add the domain the site is deployed on (for example, your Vercel domain).
4. Republish `firestore.rules`: it adds the `users`, `driverNames`, and `counters` collections.

**More admins:** the owner email in `firebase-config.js` and `firestore.rules` is always an admin. Any admin can add or remove other admins by email under **Admin → League & data → Admins**. An added admin signs in with their normal league account, opens Admin, and verifies their email once (this uses the **Email address verification** template).

If a member registers the wrong name, delete their docs in `users/{uid}` and `driverNames/{lowercased name}`. The next time they sign in, they'll be asked for the name again.

### 5. First load

Open the site. It will seed demo schedule + sample results into Firestore once.

Admin → sign in with the **Email/Password** user you created.

---

## Deploy

### Vercel

1. Push this folder to GitHub
2. Import project on https://vercel.com (static / Other)
3. Deploy

Or drag the folder onto https://vercel.com/drop

### Firebase Hosting (optional)

```bash
npm i -g firebase-tools
firebase login
firebase init hosting   # public directory = .
firebase deploy
```

## Install as a PWA

The site includes a web app manifest, app icons, and a service worker for caching the app shell. Deploy it over HTTPS (Vercel and Firebase Hosting provide HTTPS); opening `index.html` directly as a file will not enable installation.

- **Android:** open the HTTPS site in Chrome and choose **Install app** (or **Add to Home screen**) from the browser menu.
- **iPhone/iPad:** open the HTTPS site in Safari, tap **Share**, then **Add to Home Screen**.

The cached app shell can open without a connection; Firebase data still requires internet access. When Firebase cannot connect, the app falls back to this browser's local data.

---

## Features

- Mobile navigation — browser Back returns to the previous in-app section before leaving the app
- Home — championship podium, next race, quick stats, and latest-race highlights with an optional YouTube link; highlights can be swiped on mobile or dragged on desktop
- Schedule — set a season’s first race date and local start time once; later rounds repeat weekly, visitors see race times in their own time zone, and schedule rows become cards on mobile
- Share — each race on the Schedule has a Share button. Phones open their own share menu (Discord, Messenger, WhatsApp, texts…); elsewhere the link is copied to paste anywhere. The link, `/race/{season}/{race}`, shows a preview card with a picture made for that race (round of the season, track, time in the league's time zone, cars), and opens the race on the Schedule, skipping the login screen as a visitor if the person isn't signed in. This runs as Vercel functions (`api/race.js`, `api/race-image.js`, the rewrite in `vercel.json`), so it needs the Vercel deploy, not Firebase Hosting. If a race's details change, its next Share gets a fresh preview; a post that's already up keeps its old picture.
- Event setup — track suggestions cover iRacing’s 29 included track entries; each season can select multiple of iRacing’s 32 included cars or add custom cars for every round
- Standings — per-season championship totals and country flags from uploaded driver data (flags load from FlagCDN and need an internet connection); with five scheduled events and one drop, each driver's best four scores count, with missed events scoring zero; standings become compact cards on mobile, including the home-page table
- Results — choose a season to view per-round results, highlights, stats, and optional YouTube race links; mobile results use compact driver cards with expandable stats
- About — league overview and how results are uploaded and calculated
- Season history — standings and race-by-race results for past seasons
- Daily message — admin announcements with optional one-vote-per-browser polls, plus extra messages and polls listed under it
- Drivers — roster from results; members add a Driver Hub profile (car number, rig, experience, favourite track and more) under Settings, shown on their card beside the iRating and stats from uploaded results
- Rivalries — each driver card shows a rival: one the member picked in the Driver Hub, or automatically the active driver they finish closest to (last season's rival or the closest in points early on); tapping it opens a side-by-side comparison for this season or all time
- Next race RSVP — members pick I'll be there / Maybe / Won't make it on the home page, see the totals and who answered, and can change their choice
- Group Chat — separate topic boards, full-page message history with older messages loaded as you scroll, and Admin tools to filter and delete messages; the mobile composer collapses by default
- Standings — public protest form with an optional replay timestamp; submissions are available to admins in the Community section
- Admin — grouped sections for results/scoring, events/seasons, community, and league/data settings; race video links save separately from result uploads; admins can filter/delete chat messages and delete selected or all protests; the active season label follows the season marked current, seasons can be renamed or deleted, rounds can be edited or deleted with their results, and the original demo season can be restored without replacing existing seasons

### Results JSON upload

After each iRacing league race, upload or paste JSON. The app supports simple result arrays, `session_results`, and iRacing event-result exports wrapped in a `data` object. For event exports, it selects the `RACE` session and uses iRacing championship points for standings when available, followed by iRacing league points, explicit uploaded points, and the season’s finishing-position scale as fallbacks.

Track and car suggestions are based on iRacing’s [membership content list](https://www.iracing.com/membership/).

---

## Files

| File | Role |
|------|------|
| index.html | UI |
| styles.css | Theme |
| app.js | Logic (Firebase + local fallback) |
| firebase-config.js | **Your** Firebase keys |
| firestore.rules | Copy into Firebase Console |
| sample-results.json | Test upload |
| favicon.png, icon-192.png, icon-512.png, apple-touch-icon.png | Browser, Android PWA, and Apple touch icons |

---

## Notes on the free plan

- Spark is fine for league-scale traffic
- Security comes from **Firestore rules + Auth**, not from hiding the web API key
- Prefer a private GitHub repo if you want to keep config quiet

Built to be fun but serious, clear, and deployable today.
