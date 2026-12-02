# Prairie Thunder Racing League

Static iRacing league site with **optional Firebase** (free Spark plan) for live shared data.

Works offline/local first. Turn on Firebase when you’re ready so every visitor sees the same schedule, results, standings, and Comm Hub.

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

1. Project settings (gear) → **Your apps** → Add web app (`</>`)
2. Copy the `firebaseConfig` object
3. Paste into `firebase-config.js` and set:

```js
export const FIREBASE_ENABLED = true;
```

### 3. Security rules

1. Firestore → **Rules**
2. Paste the contents of `firestore.rules` from this repo
3. **Publish**

Rules summary:

- Everyone can **read** schedule, results, settings, messages
- Only **signed-in admin** can change schedule / results / settings
- Anyone can **post** to Comm Hub (length-limited)

### 4. First load

Open the site. It will seed demo schedule + sample results into Firestore once.

Home shows **Data: Live** when connected.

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

---

## Features

- Home — next race, quick stats
- Schedule — season calendar
- Standings — points + drops
- Results — per-round tables from uploads
- Drivers — roster from results
- Comm Hub — shared message board
- Admin — JSON results upload, schedule edit, points, export/import

### Results JSON upload

After each iRacing league race, upload or paste JSON. Supported shapes include simple arrays and iRacing-style `session_results` (see `sample-results.json`).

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

---

## Notes on the free plan

- Spark is fine for league-scale traffic
- Security comes from **Firestore rules + Auth**, not from hiding the web API key
- Prefer a private GitHub repo if you want to keep config quiet

Built to be fun but serious, clear, and deployable today.
