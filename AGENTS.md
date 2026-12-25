# Antigravity instructions for Wia

Wia uses **Firebase Realtime Database + Anonymous Auth** (free Spark plan) at the user's request so rooms work across any network, VPN, mobile carrier, or browser setting without TURN relays, with strict per-user database rules protecting private hands.

## Architecture

- Keep the client as React + TypeScript + Vite static hosting (GitHub Pages).
- Use Firebase (`firebase/app`, `firebase/auth`, `firebase/database`) over HTTPS/WSS in `src/lib/p2p.ts` with config in `src/lib/firebase.ts` supplied via `VITE_FIREBASE_*` build-time env vars (GitHub Actions Secrets or `.env.local`).
- Never hardcode Firebase credentials directly into committed source files.
- Do not add a custom Node/Socket.IO server, login/account UI, ads, analytics, tracking, or paid API dependencies.
- Keep game state and rules in `src/game/engine.ts`, networking in `src/lib/p2p.ts`, and presentation in `src/App.tsx` / `src/components`.
- Authenticate every tab silently via `signInAnonymously()` so `database.rules.json` can enforce unforgeable `auth.uid` ownership:
  - Only the room creator (`meta/hostId === auth.uid`) can read/write `hostState/`, write `public/`, write `hands/*`, read `intents/`, or write `responses/$uid/*`.
  - Each player can read only their own `hands/$uid` and `responses/$uid/*`.
  - Players can only write their own `presence/$uid` and submit `intents` where `actorId === auth.uid`.
- Always write `meta/hostId` FIRST when creating a room so `root.child(.../meta/hostId)` rules authorize subsequent writes.
- Always strip `undefined` values before writing to Firebase Realtime Database.
- Document honestly that Firebase web API keys are public project identifiers (not secret server keys) and must be locked down via HTTP referrer restrictions in Google Cloud Console, strict `database.rules.json`, the free Spark plan (no credit card), and optionally App Check.
