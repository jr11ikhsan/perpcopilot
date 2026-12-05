# PerpCopilot — Liquidation guard & one-click deleverage for Solana perp traders

> **Built during the Solana Perps & Prediction Markets Hackathon (6–9 Dec 2026).**
> Main track, judged by World, Phoenix and Solflare. One question: *"could this be
> a real product that people will actually use?"*

Every perp trader has lived through the same moment: price moves against you, and
the only number your terminal shows is a red liquidation price with no plan attached.
**PerpCopilot answers the two questions that actually matter** — *how far am I from
liquidation?* and *how much do I need to close to be safe again?* — then executes
the deleverage in one click, only when you approve and sign it.

## What it does (one wedge, end-to-end)

1. **Reads your positions on-chain (read-only).** Connect a wallet (Phantom /
   Solflare) and PerpCopilot reads your open Drift perp positions, collateral,
   entry prices and each market's on-chain `marginRatioMaintenance` from Solana
   **devnet** via RPC. It never asks for a key and never moves funds on its own.
2. **Shows your distance to liquidation.** Health (collateral ÷ maintenance
   margin), effective leverage, liquidation price per position and % distance —
   computed live from the oracle mark price.
3. **Simulates "close X% → liquidation price moves to Y".** A slider + presets
   (25 / 50 / 75 / 100%) recompute liquidation price, health, leverage and the
   realised PnL of the closed slice — before you commit to anything.
4. **One-click deleverage, pre-approved by you.** Tick the pre-approval box for
   *that one* deleverage, press Execute, and sign the transaction in your wallet.
   The app sends a **reduce-only market order** (opposite side) on Drift devnet —
   or a full close for 100%. No signature, no trade. No agent key exists.
5. **Demo mode.** No Drift position yet? The dashboard shows a clearly-labelled
   synthetic position priced off the **live** Drift devnet SOL oracle, so judges
   can click the whole flow — simulator included — without opening a position first.
   Execute stays disabled in demo mode, with the exact instruction preview shown.

## Why this belongs on Solana

Liquidation is a latency game: the guard must read the chain, price the risk and
execute in seconds, for cents. That is only a real product on a fast, cheap chain.
PerpCopilot is Drift-native (the largest perp venue on Solana) and devnet-first —
every claim below is verifiable on-chain.

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # liquidation-math unit tests (6 cases, closed-form checks)
npm run build      # static build -> dist/ (deployed to GitHub Pages)
```

No API key needed. Default RPC is the public Solana devnet endpoint
(`https://api.devnet.solana.com`, free, no signup). To use your own RPC (e.g. a
free Helius/OrbitFlare hackathon endpoint), copy `.env.example` to `.env` and set
`VITE_RPC_URL`.

**Try the live flow (devnet, $0, ~2 minutes):**

1. Open [Drift on devnet](https://app.drift.trade/?env=devnet), connect the same
   wallet, claim devnet SOL from the faucet.
2. Deposit collateral and open a small SOL-PERP position.
3. Come back here, connect, press **Refresh positions** — your real risk appears.
4. Move the slider, tick pre-approval, press **Execute deleverage**, sign in your
   wallet. The Solscan devnet link proves the order landed.

## Architecture

```
src/
  App.tsx            Dashboard: positions, risk cards, simulator, pre-approval + execute
  main.tsx           Wallet-adapter providers (Phantom, Solflare), devnet connection
  lib/
    drift.ts         Drift SDK (devnet): read account, oracle price, reduce-only
                     close / closePosition, order preview, SDK liq-price cross-check
    risk.ts          Pure liquidation math (no RPC): health, leverage, liquidation
                     price by bisection, close-X% scenarios. Unit-tested.
scripts/
  devnet-proof.mjs   Throwaway-keypair proof: airdrop devnet SOL -> open a real
                     SOL-PERP position on Drift devnet -> deleverage 50% via the
                     same code path as the UI -> prints tx signatures.
tests/
  risk.test.mjs      node:test cases incl. closed-form liquidation-price checks
```

## The liquidation model (honest footnote)

An account is liquidatable when **total collateral ≤ maintenance margin**.
Total collateral = deposits + unrealised PnL; maintenance margin =
Σ |size × mark price| × `marginRatioMaintenance` (on-chain per market).
The liquidation price is the price where the two meet, solved by bisection with
other markets held at their mark prices. It is an **approximation** of Drift's
cross-margin engine (funding, borrow, open orders and fee effects are not
modelled) — good enough to answer "how much do I close to be safe", and the UI
shows the Drift SDK's own native liquidation price next to it as a cross-check.
See `src/lib/risk.ts` (header comment) and `tests/risk.test.mjs`.

## Proof (devnet, reproducible)

`scripts/devnet-proof.mjs` runs the full loop with a throwaway keypair and prints
every transaction signature; see [`PROOF.md`](PROOF.md) — status 6 Dec ~01:10 WIB:
**pending on the devnet faucet** (the RPC `requestAirdrop` endpoint is closed,
410 Gone; the web faucet needs a browser + captcha). No signatures yet — the
table there is empty until the faucet step completes, and this README will not
claim otherwise. Re-run it yourself once the throwaway wallet holds devnet SOL:

```bash
node scripts/devnet-proof.mjs
```

## What was built during the hackathon (6–9 Dec 2026)

Everything in this repo: the dashboard, the risk engine + tests, the Drift
devnet read/execute integration, the demo mode, the proof script and this README.
No prior codebase, no fork of another entry. (PerpGuard is a different team's
entry — this is an independent implementation.)

## Links

- Live demo: https://jr11ikhsan.github.io/perpcopilot/
- Hackathon: https://hackathons.solana.com/hackathons/perps-and-prediction-markets
- Drift (devnet app): https://app.drift.trade/?env=devnet

## License

MIT.
