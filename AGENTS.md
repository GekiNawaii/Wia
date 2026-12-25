# Antigravity instructions for Wia

You are continuing a browser-only, no-database, no-self-hosted-server peer-to-peer card game.

## Non-negotiable architecture

- Keep the client as React + TypeScript + Vite.
- Use Trystero + WebRTC for peer discovery and game networking.
- Keep `scale()` enabled with a 20-user room cap unless load tests show the need to adjust it.
- Do not add Firebase, Supabase, Firestore, Redis, a custom Node server, Socket.IO server, or a hosted database.
- Do not add login, ad, analytics, tracking, or paid API dependencies.
- The host browser is authoritative. It validates actions and writes the public game state.
- Never publish the complete hands map in shared room state. Send private hands only to their owner through a targeted peer message or a direct RPC response.
- Keep game state and rules in `src/game/engine.ts`, networking in `src/lib/p2p.ts`, and presentation in `src/App.tsx` / `src/components`.

## Product requirements

- Up to 20 players per room.
- Anonymous nicknames; no account flow.
- Late joining during a game; a new player receives a hand and is appended to turn order.
- Custom room background: default gradient, solid color, or direct HTTP(S) image URL.
- Responsive mobile and desktop UI.
- Lightweight card animations; prefer CSS transforms and opacity rather than a heavy animation framework.
- Respect `prefers-reduced-motion`.
- Keep all card faces original to this project; do not use copyrighted card artwork.

## Rules to preserve

- Stacking choices: same number or same active color; none; unrestricted draw-card stacking. Unrestricted only allows +2 / +4 on pending +2 / +4.
- Drawing does not automatically skip the active player's turn. They can play a legal card or end their turn after drawing; they cannot draw a normal card more than once in the same turn.
- Final-card restriction: number only, utility only, or any card.
- When one card remains, the owner must press WIA before the configured deadline. Others can press CATCH. The host processes requests serially; the first valid request wins. Missed/caught Wia gives the one-card player +2 cards.
- Wild and +4 require a chosen color.

## Networking and privacy

- Public room state may contain player names, card counts, turn, top card, active color, rules, room theme, and Wia deadline.
- It must not contain private card hands.
- The host browser necessarily has access to all hands in memory; document this honestly. This is a casual game, not a tamper-proof competitive platform.
- The room creator must remain online. There is no host migration or recovery in the current starter.
- A full invite link is needed because no database maps a short room code to a host peer identity.
- Document the reliance on public signaling relays/STUN and the possibility that some networks need TURN.

## Quality bar

- Keep touch targets comfortably usable on phones.
- Avoid unnecessary timers, renders, polling, large images, audio/video streams, and bulky dependencies.
- Validate all intents in the host-side engine, not only in the UI.
- Test 2–20 players, late joins, reconnects, host disconnects, mobile Safari/Chrome, and real network combinations.
- Never claim that 20-player performance is guaranteed without device/network test results.
