# Wia — Card Party

> **One more card. One last “Wia”.**

**Play now at [https://gekinawaii.github.io/Wia-no/](https://gekinawaii.github.io/Wia-no/)**

**Wia** is a lightweight, browser-based multiplayer card game built for the group chat. Open a room, share the invite link, and play with up to **20 players** directly in your browser — with **no login, no accounts, no ads, no database, and no dedicated game server**.

---

## What It Can Do

- **Play instantly, anonymously:** Enter a nickname (up to 18 characters) and jump straight in — no sign-up or downloads.
- **2 to 20 players per room:** Designed around rooms of up to 20 players using peer-to-peer WebRTC networking.
- **Shareable invite links:** Copy the full invite link from the lobby (encoded in the URL fragment `#...`) and drop it in any chat.
- **Customizable house rules:** The room host can tweak draw stacking, final-card restrictions, and the Wia reaction timer right from the home screen or lobby.
- **Late joining:** Friends can still join after a match has started — they receive a fresh starting hand and are appended to the turn order.
- **Custom room backgrounds:** Hosts can style the table with a preset gradient (*Midnight*, *Violet haze*, *Ocean*, *Warm dusk*), a solid color picker, or any direct `http://` / `https://` image URL.
- **Mobile & desktop friendly:** Responsive layout with lightweight CSS transform/opacity animations and automatic `prefers-reduced-motion` support.
- **Round replay:** When someone wins, the host can reset everyone back to the lobby with **Play again**.
- **Disconnect handling:** If the active player disconnects during their turn, the turn automatically moves on so the table doesn't stall.

---

## How to Play

### Goal
Be the first player to empty your hand — and don't forget to call **Wia** when you're down to your last card!

### The Deck
Each standard 108-card pack uses original card artwork and includes:

| Card | Quantity per Pack | Effect |
| --- | --- | --- |
| **0** (Red, Yellow, Green, Blue) | 1 per color | Number card |
| **1–9** (Red, Yellow, Green, Blue) | 2 per color | Number card |
| **Skip (`⊘`)** | 2 per color | Skips the next player (when not stacking) |
| **Reverse (`↻`)** | 2 per color | Reverses turn direction (acts like Skip with 2 players) |
| **+2** | 2 per color | Adds `+2` to the pending draw penalty |
| **Wild (`✦`)** | 4 | Play on any card and choose the next active color |
| **Wild +4 (`+4`)** | 4 | Choose the next active color and add `+4` to the pending draw penalty |

- Starting hands deal **7 cards** by default (the engine supports 3–12).
- The opening card on the table is always a **number card**.
- For larger rooms, extra 108-card packs are added automatically, and the discard pile is reshuffled whenever the draw pile runs low.

### Turn Rules
1. Match the **active color** or **face** of the top card, or play a **Wild / +4** (choosing a color).
2. **Draw keeps your turn:** Drawing a card (or accepting a stacked draw penalty) does **not** automatically skip your turn. You can still play a legal card or press **End turn**.
   - A normal 1-card draw can only be used **once per turn**.
   - If a draw penalty (`+2` / `+4`) is active, you must either stack a compatible draw card or draw the penalty before ending your turn.

### Customizable House Rules (Host Settings)
- **Draw card stacking**
  - **Same number or same color** *(default)* — stack a draw card matching the top card's face or active color.
  - **No stacking** — pending draw penalties must be drawn immediately.
  - **No restriction** — any `+2` or `+4` can stack on any pending `+2` or `+4`.
- **Final card must be**
  - **Number card only** *(default)* — you cannot win on a utility card.
  - **Utility card only** — your winning card must be a non-number card (Skip, Reverse, `+2`, Wild, or `+4`).
  - **Any card** — win with whatever legal card empties your hand.
- **Wia reaction window**
  - Choose **2, 3 *(default)*, 4, or 5 seconds**.

### The Wia / Catch Quick-Time Event
Whenever a play leaves someone with **1 card** left, the game pauses for a reaction race:
- That player sees **WIA!**.
- Every other player sees **CATCH!**.
- The **first valid request accepted by the host** wins:
  - If the one-card player calls **Wia** in time, they are safe and play continues.
  - If another player hits **Catch** first — or the timer runs out — the one-card player draws **2 penalty cards**.

---

## Built With

- **[React 19](https://react.dev/) + [TypeScript 5.7](https://www.typescriptlang.org/)** — UI and strict type checking
- **[Vite 6](https://vite.dev/)** — fast dev server and static production builds (`base: './'`)
- **[Trystero](https://trystero.dev/) (`^0.27.0`)** — serverless WebRTC peer discovery and messaging, using the experimental `scale()` overlay (`MAX_DIRECT_PEERS = 6`, `MAX_PLAYERS = 20`)
- **[Lucide React](https://lucide.dev/)** — crisp icon set
- **CSS3** — custom card faces, responsive layout, and transform/opacity animations (no heavy animation framework)
- **GitHub Pages + GitHub Actions** — free static HTTPS deployment (`.github/workflows/deploy.yml`)

---

## How It Works Without a Server or Database

- **Host-authoritative P2P:** The room creator's browser runs the rules engine, keeps the deck, validates every move, and publishes only the **public** game state (player names, card counts, turn, top card, active color, rules, room theme, and Wia deadline).
- **Private hands:** Complete hands are **never** published in shared room state. Each player receives only their own hand via a targeted peer-to-peer message.
- **Discovery & invite links:** Browsers find each other using Trystero's default public signaling relays (Nostr) and public STUN servers to establish direct WebRTC connections. The full invite link is required because there is no database to map a short room code back to the host's peer identity.
- **Privacy:** Invite IDs live in the URL fragment (`#...`), so they are not sent as a page request to the static host. There are no accounts, cookies, ads, analytics, tracking SDKs, or audio/video streams.

---

## Known Limitations

- **Host must stay open:** If the room creator closes or refreshes their tab, the match cannot continue (there is no host migration or recovery yet).
- **Public relay & NAT traversal dependency:** While you don't host a server, initial connections depend on third-party public signaling relays and STUN servers. Some strict corporate/mobile networks block direct WebRTC and require a TURN relay (not configured).
- **Experimental 20-player overlay:** Trystero's `scale()` plugin is marked experimental by its maintainer; real-world performance across 10–20 mixed phones/desktops and networks should be tested before relying on it for large events.
- **Casual trust model:** Because the host runs the rules engine in their browser, the host's memory necessarily holds all players' hands. Wia is built for casual play with friends, not tamper-proof competitive tournaments.

---

## Run Locally

Requires **Node.js 20.19+** or **22.12+** and **npm**.

```bash
npm install
npm run dev
```

Open the local URL printed by Vite (usually `http://localhost:5173`).

> **Tip for testing alone:** Use separate browser profiles or an incognito/private window — tabs in the same browser profile share Trystero's default local identity.

Build for production:

```bash
npm run build
```

The static site is output to `dist/` and can be hosted on any static HTTPS host (such as GitHub Pages, already configured in [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml)).

Before sharing publicly, consider changing `APP_ID` in [`src/lib/p2p.ts`](src/lib/p2p.ts) to a namespace unique to your deployment (e.g., `your-username/wia-card-game-v1`). Everyone playing together must load the same build and `APP_ID`.

---

## Project Structure

```text
wia-card-game/
├── .github/workflows/deploy.yml  # GitHub Pages auto-deploy workflow
├── src/
│   ├── components/CardView.tsx   # Original card faces and card back
│   ├── game/engine.ts            # Rules engine and host-side state
│   ├── lib/p2p.ts                # Trystero WebRTC room, actions, and state sync
│   ├── App.tsx                   # Home, lobby, table, and customization UI
│   ├── main.tsx                  # React entry point
│   ├── styles.css                # Responsive styling and CSS animations
│   └── types.ts                  # Shared TypeScript types
├── AGENTS.md                     # Architecture & development guardrails
├── index.html
├── package.json
└── vite.config.ts
```

---

## References

- [Trystero documentation](https://trystero.dev/docs/getting-started/)
- [Scaling large rooms in Trystero](https://trystero.dev/docs/scaling/)
- [Shared and per-user state](https://trystero.dev/docs/state/)
- [Actions and RPC](https://trystero.dev/docs/actions/)
- [TURN and NAT traversal](https://trystero.dev/docs/connections/)
