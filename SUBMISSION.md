# PerpCopilot — SUBMISSION TEXT (ready to paste into the hackathon form)

> Form: https://hackathons.solana.com/hackathons/perps-and-prediction-markets
> → Register (Google ichanjr4@gmail.com + connect Solana wallet) → Submit Project
> Deadline: Tuesday 8 Dec 2026, 4:00pm ET = Wednesday 9 Dec 04:00 WIB.
> One submission per team. Minimum one link.

## Project name

PerpCopilot

## Short description (paste)

PerpCopilot is a liquidation guard and one-click deleverager for Solana perp
traders. It reads your Velocity perp positions on-chain (read-only) — Velocity
is the rebuilt successor of Drift — shows your distance to liquidation in plain
numbers — health, leverage, liquidation price — and simulates "close X% =
liquidation price moves to Y" before you commit. When you decide, one click
sends a reduce-only market order on Velocity devnet — only after you pre-approve
that exact deleverage and sign it in your own wallet. PerpCopilot never holds a
key and never trades on its own. Demo mode lets anyone click the full flow with
a live SOL oracle price, no position needed.

## Long description (paste — extend if the form allows)

**The problem.** Every perp trader has lived through the same moment: price
moves against you and the terminal shows a red liquidation price with no plan
attached. How far am I, really? How much do I need to close to be safe again?
Existing terminals show the number; none of them answer the second question or
execute the fix.

**What PerpCopilot does (one wedge, end-to-end).**
1. Connect a wallet (Phantom / Solflare) — positions, collateral, entry prices
   and each market's on-chain marginRatioMaintenance are read from the Velocity
   program on Solana devnet via RPC. Read-only.
2. Risk dashboard: health (collateral ÷ maintenance margin), effective
   leverage, liquidation price per position, % distance to liquidation.
3. Deleverage simulator: slider + 25/50/75/100% presets recompute liquidation
   price, health, leverage and realised PnL of the closed slice.
4. One-click deleverage: the user pre-approves that one deleverage in the UI,
   presses Execute, and signs a reduce-only market order (opposite side) in
   their wallet. 100% uses Velocity's closePosition. No signature, no trade.
5. Demo mode with a clearly-labelled synthetic position priced off the live
   Velocity devnet SOL oracle, so judges can click the whole flow without opening
   a position.

**Why Solana.** Liquidation is a latency game — read the chain, price the risk
and execute in seconds, for cents. That is only a real product on a fast, cheap
chain. PerpCopilot is Velocity-native (Drift's successor) and devnet-first;
every claim is verifiable on-chain.

**What was built during the hackathon (6–9 Dec 2026).** Everything in the repo:
dashboard, risk engine + 6 unit tests (liquidation price checked against
closed-form solutions), Velocity devnet read/execute integration, demo mode, and
a reproducible devnet proof script that opens a real SOL-PERP position with a
throwaway keypair, deleverages 50% via the UI's exact code path, and prints the
transaction signatures — status 6 Dec ~20:40 WIB: the script ran with a
throwaway keypair funded by the web faucet (5 devnet SOL). 2 of 6 steps are
proven on-chain — wrap 1 SOL → wSOL and init user + deposit 1 SOL collateral
(signatures in PROOF.md). The 0.1 SOL-PERP long was placed but expired
unfilled: no perp order can fill on Velocity devnet right now because the Pyth
Lazer oracle feed is ~5 days stale and the program rejects all fills
("oracle deemed invalid"). Steps 3–6 are blocked by the devnet environment,
not by the app; the script exits BLOCKED with the oracle evidence and will
complete the proof on re-run once the feed recovers. PROOF.md records all of
this honestly.

**Links.**
- Live demo: https://jr11ikhsan.github.io/perpcopilot/
- GitHub (public): https://github.com/jr11ikhsan/perpcopilot
- Proof (devnet tx signatures): https://github.com/jr11ikhsan/perpcopilot/blob/main/PROOF.md

## Links to include in the form

- GitHub: https://github.com/jr11ikhsan/perpcopilot
- Live demo: https://jr11ikhsan.github.io/perpcopilot/
- (Video: add later if recorded — optional; the form needs only one link.)

## Teammates

Solo — jr11ikhsan (GitHub). No teammates to invite.

## Notes for the submitter (browser steps)

1. Open https://hackathons.solana.com/hackathons/perps-and-prediction-markets
2. Click Register / Sign in → sign in with Google (ichanjr4@gmail.com).
3. Click Submit Project; if asked, connect a Solana wallet (Phantom).
4. Fill name = PerpCopilot, paste the descriptions above, add the GitHub +
   live demo links.
5. Submit before 9 Dec 2026 04:00 WIB. Edits allowed until the deadline.
