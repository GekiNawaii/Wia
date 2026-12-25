# Wia — Card Party

> **One more card. One last “Wia”.**

**Play now at [https://gekinawaii.github.io/Wia-no/](https://gekinawaii.github.io/Wia-no/)**

**Wia** is a lightweight, browser-based multiplayer card game built for the group chat. Open a room, share a 6-character code or invite link, and play with up to **20 players** from any network — **no sign-up, no accounts, no ads, no downloads, and no TURN relay required**.

---

## What It Can Do

- **Works on any network:** Syncs over standard HTTPS/WebSocket (`wss://` port 443) via **Firebase Realtime Database** (free Spark plan) — works on Wi-Fi, 4G/5G, VPNs, school/work networks, and strict routers where WebRTC gets blocked.
- **No login screen, strict hand privacy:** Players silently authenticate with **Firebase Anonymous Auth**. Security rules guarantee each player can only read their own `hands/{uid}` and submit moves under their own `uid` — only the room host can read `hostState` or modify `public`.
- **Short room codes & invite links:** Share the 6-character room code or the full `#CODE` invite link.
- **2 to 20 players per room:** Switch tabs or refresh freely without losing your seat or hand. Even if the host refreshes or temporarily disconnects, reopening the same room code automatically restores the entire match.
- **Late joining:** Friends can join after a match has started — they receive a fresh starting hand and are appended to turn order.
- **Customizable house rules:** Draw card stacking, final-card restrictions, and the Wia reaction timer.
- **Custom room backgrounds:** Preset gradients, solid color picker, or any direct `http://` / `https://` image URL.
- **Mobile & desktop friendly:** Responsive layout with lightweight CSS animations and `prefers-reduced-motion` support.

---

## How to Play

### The Deck (108-card pack, original artwork)
- **0** (Red, Yellow, Green, Blue): 1 per color
- **1–9** (Red, Yellow, Green, Blue): 2 per color
- **Skip (`⊘`)**, **Reverse (`↻`)**, **+2**: 2 per color each
- **Wild (`✦`)**, **Wild +4 (`+4`)**: 4 each

Starting hands deal **7 cards**; opening card is always a number card. Extra packs are added and reshuffled automatically as needed.

### Rules
- Match the **active color** or **face**, or play a **Wild / +4** (picking a color).
- **Draw keeps your turn:** Drawing 1 card (once per turn) or taking a draw penalty does not auto-skip your turn — play a legal card or press **End turn**.
- **Stacking (host setting):** Same number or same color *(default)*, no stacking, or unrestricted (`+2`/`+4` on pending `+2`/`+4`).
- **Final card (host setting):** Number only *(default)*, utility only, or any card.
- **Wia / Catch (2–5s timer):** When 1 card remains, press **WIA!** before anyone else presses **CATCH!** — otherwise draw **+2** cards.

---

## Security: How the Firebase API Key Is Protected

Because Wia is a static website, **any** `VITE_*` value (including a Firebase Web `apiKey`) is sent to players' browsers at runtime — that is how Firebase web apps are designed to work. A Firebase `apiKey` only *identifies* your project; it does **not** grant database access.

Wia protects your project with **4 real layers**:

1. **HTTP Referrer restriction on your API key** *(stops other websites from using your key)*
   - Open [Google Cloud Console](https://console.cloud.google.com/apis/credentials) → select your Firebase project → click your **Browser key** (auto-created by Firebase).
   - Under **Set an application restriction**, select **Websites** and add:
     - `https://gekinawaii.github.io/*`
     - `http://localhost:5173/*` *(optional, for local dev)*
   - Click **Save**. Requests using your key from any other website are rejected by Google.
2. **Firebase Anonymous Auth + strict [`database.rules.json`](database.rules.json)**
   - Blocks all unauthenticated requests (`auth != null`).
   - Blocks global listing (`rooms/.read: false`).
   - Restricts `hands/{uid}` and `responses/{uid}` so players can **only** read their own hand and move responses.
   - Restricts `hostState`, `public`, and `hands/*` writes strictly to the room creator's verified `auth.uid`.
   - Restricts `intents` so nobody can spoof another player's `actorId`.
3. **GitHub Actions Secrets**
   - Credentials are injected at build time from **GitHub → Settings → Secrets and variables → Actions** and never committed to git.
4. **Free Spark plan (no credit card)**
   - With no billing attached, you can never receive a surprise charge even under abuse.
5. *(Optional)* Enable **Firebase App Check (reCAPTCHA v3)** in Firebase Console to block automated non-browser bots.

---

## Firebase Setup (Once)

1. Go to [Firebase Console](https://console.firebase.google.com/) → create a free project (**Spark plan**, no credit card).
2. **Build → Authentication → Get started → Sign-in method → Anonymous → Enable → Save.**
3. **Build → Realtime Database → Create Database** (pick nearest region, start in **locked mode**).
4. In **Realtime Database → Rules**, paste [`database.rules.json`](database.rules.json) and click **Publish**.
5. **Project settings → Your apps → Web (`</>`)** → register an app and copy the 5 values into **GitHub → Settings → Secrets and variables → Actions**:
   - `VITE_FIREBASE_API_KEY`
   - `VITE_FIREBASE_AUTH_DOMAIN`
   - `VITE_FIREBASE_DATABASE_URL`
   - `VITE_FIREBASE_PROJECT_ID`
   - `VITE_FIREBASE_APP_ID`
6. Restrict your Browser API key to `https://gekinawaii.github.io/*` in Google Cloud Console (Step 1 above).
7. Re-run **Actions → Deploy to GitHub Pages**.

---

## Built With

- **React 19 + TypeScript 5.7 + Vite 6**
- **Firebase 11** (Realtime Database + Anonymous Auth)
- **Lucide React** + pure CSS3 animations (`prefers-reduced-motion`)
- **GitHub Pages + GitHub Actions**

## Run Locally

Create a `.env.local` file (already gitignored) with the 5 `VITE_FIREBASE_*` values, then:

```bash
npm install
npm run dev
```

To test two players on one computer, use a **Private/Incognito window** or a second browser profile (normal tabs in the same profile share Firebase's anonymous auth session in IndexedDB).
