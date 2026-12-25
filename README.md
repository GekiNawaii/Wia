# Wia — serverless peer-to-peer card game starter

A React + TypeScript browser card game intended for further development in Antigravity. It uses WebRTC through [Trystero](https://trystero.dev/) and Trystero's experimental `scale()` overlay to target rooms of up to 20 players.

## What this project does not use

- No app server that you deploy or maintain.
- No database, cloud database, or hosted game-state service.
- No login, user accounts, ads, analytics, or tracking SDK.
- No video/audio streams; the game sends small JSON actions and state updates only.

The game runs in the players' browsers. The room creator's browser is the authoritative game host. Other browsers send move requests to that host. The host validates moves and publishes the public game state. Each player receives their own hand through a targeted peer-to-peer message; the full set of hands is not published as room state.

**Important:** the room creator must keep their browser tab open. If the host closes the tab or loses their connection, the match cannot continue. A refresh of the host tab also loses its in-memory deck and private-hand map. This starter does not implement host migration or recovery.

## How “no server hosting” works

WebRTC peers still need a way to discover each other and exchange the initial connection handshake. Trystero does this through public signaling relays (Nostr by default) and uses public STUN services to establish direct browser-to-browser paths. After a peer connection is open, game actions and state travel directly between browsers; the signaling relay does not carry normal game moves.

This means **you do not host the signaling service, game server, or database**. However, the app does depend on third-party public relays and STUN services. Some restrictive networks block direct WebRTC paths and require a TURN relay. This starter intentionally does not configure a TURN provider or any paid service, so a small percentage of network combinations may fail to connect.

## Target room size and performance caveat

The room is configured for **up to 20 players**. Trystero's `scale()` plugin limits the number of direct WebRTC neighbours per browser and forwards small messages over a multi-hop peer overlay. The plugin is currently marked experimental by its maintainer. It has been tested with browser instances and simulated peers, but that is not a guarantee for every phone, browser, Wi-Fi router, mobile carrier, or VPN.

The UI avoids a large animation framework and uses CSS transforms/opacity for card animations, with a `prefers-reduced-motion` fallback. No web application can honestly guarantee smooth animation and reliable connectivity on every device/network. Test on actual target phones and desktop browsers before sharing a public link.

## Run locally

Requirements: Node.js 20.19+ or 22.12+, and npm.

```bash
npm install
npm run dev
```

Open the local Vite URL printed by the command, usually `http://localhost:5173`.

To test with multiple people on one computer, use separate browser profiles or an incognito/private window. Trystero's default local identity is shared by tabs in the same browser profile.

## Publish without running a server

This is a static Vite app. Build it with:

```bash
npm run build
```

The website output is in `dist/`. Publish that folder on any static HTTPS host. A free static-site host is enough; you do not need a Node process running after deployment. WebRTC requires a secure context for normal internet use (localhost is allowed for local development).

Before public release, change `APP_ID` in `src/lib/p2p.ts` to a stable identifier unique to your copy of the app, preferably a domain you control or a distinctive `publisher/app-name` namespace. All participants must load the same app build and `APP_ID`.

## Join flow and room IDs

1. The creator opens a room. Trystero adds a self-certifying host identity to the room ID.
2. The creator copies the invite link and shares it in a group chat.
3. Guests open that link and enter a nickname.
4. A short display code is shown in the UI, but the full invite link is required to find the host. Without a database or rendezvous service, a short code alone cannot be mapped back to the creator's peer identity.

The invite link uses the URL fragment (`#...`), so the full room ID is not sent to the static web host as a page request.

## Implemented game rules

- **Stacking:** same number or same active color; no stacking; or unrestricted +2 / +4 stacking. “No restriction” still means draw cards (+2 / +4), not arbitrary card types.
- **Draw keeps the turn:** drawing a normal card or taking a draw penalty does not automatically skip the player's turn. The player can still play a legal card or end their turn. A normal one-card draw can only be used once per turn.
- **Final-card restriction:** number only, utility only, or any card. Utility means every non-number card, including Skip, Reverse, +2, Wild, and +4.
- **Wia quick-time event:** when a play leaves a player with one card, that player sees **WIA!** and everyone else sees **CATCH!**. The first valid request accepted by the host wins. If the player fails to call Wia in time or another player catches first, the one-card player draws two cards. The host's browser controls the deadline.
- **Wild color selection**, Skip, Reverse, +2, and +4.
- **Late joining:** a player can join an active game and receives a starting hand without changing the current turn.
- **Room appearance:** host can set a gradient, solid color, or direct HTTP(S) image URL.

## Project structure

```text
wia-card-game/
├── src/
│   ├── components/CardView.tsx  # Lightweight custom card art
│   ├── game/engine.ts           # Rules and host-side game state
│   ├── lib/p2p.ts               # Trystero WebRTC room, actions and state
│   ├── App.tsx                  # Home, lobby, table and settings UI
│   ├── main.tsx
│   ├── styles.css               # Responsive UI and CSS-only animation
│   └── types.ts
├── AGENTS.md                    # Antigravity project instructions
├── README.md
├── package.json
└── vite.config.ts
```

## Known limitations to resolve before a public launch

1. Add automated engine tests for every stacking combination, Wia race ordering, two-player Reverse/Skip behavior, disconnected-player turns, and final-card rules.
2. Add host migration / room recovery if the host tab closes. This is difficult without a trusted coordinator or an elected peer holding enough private game state.
3. Add a configurable TURN fallback for networks that cannot establish direct WebRTC connections. A TURN provider may have usage costs; it is not needed on networks where direct ICE connectivity succeeds.
4. Stress-test with 10–20 real phones and computers on mixed Wi-Fi and cellular networks. Measure join time, packet loss, battery, memory, and animation frame rate.
5. Add stronger anti-cheat measures if the game ever becomes competitive. In a serverless browser-hosted game, the host controls the rules engine and can inspect private hands in their own browser memory.

## References

- [Trystero getting started](https://trystero.dev/docs/getting-started/)
- [Trystero scaling large rooms](https://trystero.dev/docs/scaling/)
- [Trystero shared and per-user state](https://trystero.dev/docs/state/)
- [Trystero actions and RPC](https://trystero.dev/docs/actions/)
- [Trystero TURN and NAT traversal](https://trystero.dev/docs/connections/)
