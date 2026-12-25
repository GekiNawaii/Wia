# Wia — Card Party

> **One more card. One last “Wia”.**

**Play now at [https://gekinawaii.github.io/Wia-no/](https://gekinawaii.github.io/Wia-no/)**

**Wia** is a lightweight, browser-based multiplayer card game built for the group chat. Open a room, share a 6-character code or invite link, and play with up to **20 players** from any network — **no sign-up, no accounts, no ads, no downloads, and no TURN relay required**.

> *Note: This repository was created with the help of AI.*

---

## What It Can Do

- **Works on any network:** Syncs over standard HTTPS/WebSocket (`wss://` port 443) via **Firebase Realtime Database** (free Spark plan) — works on Wi-Fi, 4G/5G, VPNs, school/work networks, and strict routers where WebRTC gets blocked.
- **No login screen, strict hand privacy:** Players silently authenticate with **Firebase Anonymous Auth**. Security rules guarantee each player can only read their own `hands/{uid}` and submit moves under their own `uid` — only the room host can read `hostState` or modify `public`.
- **Short room codes & invite links:** Share the 6-character room code or the full `#CODE` invite link.
- **2 to 20 players per room:** Switch tabs or refresh freely without losing your seat or hand. If the host refreshes or temporarily disconnects, reopening the same room code restores the match.
- **Custom avatars:** Set your avatar on the home/join screen, in the lobby, or in-game using either a direct `http://`/`https://` image URL or **Browse local file** (auto-cropped and compressed).
- **Custom room backgrounds:** Choose a preset gradient, solid color, direct image URL, or **Browse local file** (shared with everyone in the room).
- **Animated table & curved hand fan:**
  - Opaque cards with desktop hover-enlarge and a pulsing yellow glow on the selected card.
  - Invisible curved hand fan with dynamic screen-size limits (**10** cards on mobile up to **20** on >2K screens) and left/right hover-or-tap **PREV / NEXT** stacks.
  - Table tint smoothly shifts to match the active card color, with an animated clockwise / counter-clockwise orbit ring.
  - Previous card played sits slightly behind the active card, both tilted to align with the seat of whoever played them.
  - One-by-one synced pile-to-hand draw animations (`1.5s` for 1 card, stepping down `0.1s` per card to `0.5s` minimum; faster opening deal; instant Handswap updates).
  - Late joining, round replay, and automatic disconnect turn-skipping.

---

## How to Play

### The Deck (108-card pack, original artwork)
- **Four distinct suit colors:** Orange, Purple, Teal, and Pink
- **0** (Orange, Purple, Teal, Pink): 1 per color
- **1–9** (Orange, Purple, Teal, Pink): 2 per color
- **Freeze (`❄`)**, **No U (`⇄`)**, **+2**: 2 per color each
- **Prism (`◆`)**, **Chaos +4 (`+4`)**: 4 each

Starting hands deal **7 cards**; opening card is always a number card. Extra packs are added and reshuffled as needed.

### Turn & House Rules (All Configurable by Host)
- **Must draw or play to end turn:** Players cannot skip their turn without playing or drawing at least once.
- **Stacking:** Same number or same color *(default)*, no stacking, or unrestricted (`+2`/`+4` on pending `+2`/`+4`).
- **Final card:** Number card only *(default)*, utility card only, or any card.
- **Draw rule:**
  - **Draw 1** *(default)*
  - **Draw until match color** (Prism / Chaos `+4` count as eligible; colored utility cards must still match color)
  - **Draw until playable card**
- **No U (`⇄`):** Replaces turn flip. Normally flips direction (acts as Freeze with 2 players). When facing a stacked `+2`/`+4`, bounces the entire stack back to the last player who stacked with a 2-second center animation.
- **Handswap:** `Off` *(default)*, `Only 7` (trade hands with any chosen player), `Only 0` (rotate every hand around the table in the current direction), or `Both 7 & 0`.
- **Jump In (toggle):** When someone plays a number card, any player holding an identical color & number card gets a **1-second `JUMP IN!` QTE** to tap it and hijack the turn.
- **VAR (toggle):** When facing a `+2`/`+4` penalty, call **VAR** on the player who played it. Triggers a global 3-stage animation (1s callout at caller's seat → 2s shuffle at target's seat → 2s green `✓` or red `✕`). If they had another playable card (excluding `+2`/`+4`), they draw the stack; otherwise you draw it `+2` and end your turn.
- **Restock draw (toggle):** Enabled *(default)* auto-restocks the pile mid-draw so you keep drawing; disabled stops drawing when the pile empties and restocks on the next player's turn.
- **Wia / Catch (2–5s timer):** When 1 card remains, press **WIA!** before anyone else presses **CATCH!** — includes hype animations for saved, blocked, and missed calls.

---

## Built With

- **[React 19](https://react.dev/) + [TypeScript 5.7](https://www.typescriptlang.org/) + [Vite 6](https://vite.dev/)**
- **[Firebase 11](https://firebase.google.com/)** — Realtime Database + Anonymous Auth (free Spark plan)
- **[Lucide React](https://lucide.dev/)** — icon set
- **Pure CSS3** — original card faces, table effects, and animations (`prefers-reduced-motion` supported)
- **GitHub Pages + GitHub Actions** — free static HTTPS deployment (`.github/workflows/deploy.yml`)

---

## Security: How the Firebase API Key Is Protected

Because Wia is a static website, Firebase Web `apiKey` values are compiled into the client bundle — that is normal for Firebase web apps. A Firebase `apiKey` only *identifies* your project; it does not grant database access. Access is locked down by:

1. **HTTP Referrer restriction** in Google Cloud Console (`https://gekinawaii.github.io/*`).
2. **Firebase Anonymous Auth + strict [`database.rules.json`](database.rules.json)** (requires `auth != null`, blocks root listing, isolates `hands/{uid}` and `responses/{uid}`, and limits `public`/`hostState` writes to `meta/hostId === auth.uid`).
3. **GitHub Actions Secrets** (`VITE_FIREBASE_*`) — never committed to git.
4. **Free Spark plan** (no billing/credit card attached).

---

## Firebase Setup (Once)

1. Create a free project at [Firebase Console](https://console.firebase.google.com/) (**Spark plan**).
2. Enable **Build → Authentication → Sign-in method → Anonymous**.
3. Create **Build → Realtime Database** (nearest region, **locked mode**).
4. Paste [`database.rules.json`](database.rules.json) into **Realtime Database → Rules** and click **Publish**.
5. Register a Web app in **Project settings → Your apps → `</>`** and add the 5 values as GitHub Actions Secrets:
   - `VITE_FIREBASE_API_KEY`
   - `VITE_FIREBASE_AUTH_DOMAIN`
   - `VITE_FIREBASE_DATABASE_URL`
   - `VITE_FIREBASE_PROJECT_ID`
   - `VITE_FIREBASE_APP_ID`
6. Restrict your Browser API key to `https://gekinawaii.github.io/*` in Google Cloud Console → Credentials.
7. Run **Actions → Deploy to GitHub Pages**.

---

## Run Locally

Create a `.env.local` file (gitignored) with the 5 `VITE_FIREBASE_*` values, then:

```bash
npm install
npm run dev
```

To test two players on one computer, use a **Private/Incognito window** or a second browser profile.
