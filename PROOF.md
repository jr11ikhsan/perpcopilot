# PerpCopilot — Devnet Proof

> Status: **PARTIAL — 2 of 6 steps proven on-chain; the trade cannot fill.**
> The wallet is funded, the user account exists with 1 SOL collateral, and the
> market order places cleanly — but no perp order can fill on Velocity devnet
> right now because the Pyth Lazer oracle feed is ~5 days stale and the
> program refuses every fill (AMM and order book alike). See "Blocker" below.
> Nothing here is faked: every signature below is a real devnet transaction,
> verified with `getTransaction` (err null) and linked on Solscan.

## What changed on 6 Dec 2026 (Drift → Velocity)

Drift Protocol was hacked in April 2026 (~$285M) and rebuilt as **Velocity**.
The Drift devnet program is paused and empty; the live devnet exchange is
Velocity, program `vELoC1audYbSYVRXn1vPaV8Axoa9oU6BYmNGZZBDZ1P`. The old
`@drift-labs/sdk 2.163.0-beta.13` cannot talk to it (its PerpMarket IDL is
1240 bytes; live accounts are 1560 — `subscribe()` dies in `Union.decode`).
The proof script now uses **`@velocity-exchange/sdk 0.27.0`**, whose
`velocity.json` IDL matches the live program exactly (PerpMarket 1560,
SpotMarket 1064, User 4496, State 1752) and whose devnet exchange status
reads 0 (active). Method names are the same as Drift's except: `VelocityClient`
(no `client.programId` — use `client.program.programId`), sync PDA helper
`getUserAccountPublicKeySync`, `initializeUserAccountAndDepositCollateral`
returns `[sig, userAccount]`, and the liquidation price comes from
`User.liquidationPrice(marketIndex)` (the standalone
`calculateLiquidationPrice` helper no longer exists). Proof logic and numbers
are unchanged.

## The proof script

`scripts/devnet-proof.mjs` runs the full end-to-end loop with a **throwaway
keypair** (devnet only, $0, never a real wallet). Keypair:
`.devnet-keypair.json` in the repo root (gitignored, mode 600 — it used to
live in `/tmp` until a service restart wiped it; see "Keypair loss" below).

1. Airdrop 2 SOL (devnet) → wrap 1 SOL to wSOL
2. Initialize Velocity user account + deposit 1 SOL collateral
3. Open a SOL-PERP long of 0.1 SOL (market order; the script then fills its
   own order with `fillPerpOrder`, the public keeper instruction — on mainnet
   a keeper does this within seconds)
4. Read the position back; compute the liquidation price with the app's own
   model (`src/lib/risk.ts`) and cross-check the Velocity SDK's native value
5. Deleverage 50% with a reduce-only market order (the UI's exact code path)
6. Close the remaining position

Run it: `node scripts/devnet-proof.mjs`

## Transaction signatures (run of 6 Dec 2026 ~20:35–20:40 WIB)

Wallet for these steps: `GCT45W9aXg1ukHvvyDXmVi5nzvxNoCNhTdYZhquvu7KS`
(user account `smXAz6SJn1Krry8P4nzJd2FP2qNrCLZcBXJajWdTHUT`, 4496 bytes,
exists on-chain; spot market 1 holds 1 SOL collateral, verified on-chain). Verify each signature on Solscan devnet,
e.g. https://solscan.io/tx/<sig>?cluster=devnet — the Solscan pages are
JS-rendered; the same transactions were verified here with
`getTransaction` (all `err: null`, slots below).

| Step | Signature | Slot | Status |
| ---- | --------- | ---- | ------ |
| Airdrop 2 SOL | — (no script airdrop; see note) | — | — |
| Wrap 1 SOL → wSOL | `3xMqUdrGdjSrjyb89Gv4RTFB2aorpqgZBpCpVZnXsFtX2yUFjnpqmPvycDXJZ8d8CDCUgL4qH5uqZyEAb3TA1nZj` | 530120947 | ✅ finalized, err null |
| Init user + deposit 1 SOL | `B5ZjR7M2WzpEDSUX7Xh19kbAtxvCebQeJdUpfVrMZar3nLBjhFpB4bHxfMPCbDTRh7SS1uiQvpifkmBfB7xnSya` | 530120959 | ✅ finalized, err null (`InitializeUser` + `Deposit`) |
| Open long 0.1 SOL-PERP | `2Yw1JRZ6kQJaw2nisPVk3vCtGMvvKvsBTtrBa54NKB5ST9iWpnzrMDy6DMTJmVTLtCziUGE4APVa11yAmz4R58kN` | 530121134 | ⚠️ placed, err null (`PlacePerpOrder`, auction 180 slots) — **expired unfilled** (see Blocker) |
| Deleverage 50% (reduce-only) | — | — | ⛔ blocked (no position exists) |
| Close position | — | — | ⛔ blocked (no position exists) |

Airdrop note: the 5 SOL in `GCT45W9a...` came from the web faucet at
https://faucet.solana.com, funded by Ikhsan himself from his phone browser
on 6 Dec ~20:23 WIB ("Success! Airdrop successful", GitHub-connected higher
limit). There is no on-chain airdrop signature from the script — the RPC
faucet returns `410 Gone` on this cluster, so the script skips it when the
balance is already sufficient.

## Blocker — devnet oracle stale, no perp fill possible (6 Dec 2026)

**The Pyth Lazer oracle feed for every perp market is frozen.** All three
markets (SOL-PERP, BTC-PERP, ETH-PERP) report the same oracle slot
**529054180**, ~**1,070,000 slots (~5 days)** behind the chain; SOL price
frozen at **$65.987002**. The AMM's ask is blown out to ~$71.20 (+7.9%
over oracle) by the staleness-driven spread, and the program refuses to
fill at any price. From the on-chain program logs of the fill attempts:

> `Invalid Perp 0 Exchange Oracle: Stale (oracle_delay=1069912),
> (stale_for_amm_immediate=true, stale_for_amm_low_risk=true,
> stale_for_margin=true)`
> `AMM cannot fill order: oracle not valid for low risk fills`
> `Perp market = 0 oracle deemed invalid`
> `no fulfillment methods found`

What was tried (all real on-chain transactions, all executed with `err: null`
but zero fill):

- Plain market order, default auction ($66.48 → $71.23 over 180 slots):
  placed `2Yw1JRZ6...`, expired unfilled.
- Widened auction (end $85) + keeper `fillPerpOrder` loop: fills
  `HKSPf1rvQYBtLDvU9GBmCNVpCB8xpGHrC3Vzai189t7QyA5L3zPe4AYC7kcA1QWDpNK8YtKJ5W9jJ3QFBdh4z5h`,
  `4H4CnYWSTvbbBRRRBGC6oAFzf7HScG2cADNEbXoNaJdzud5UX3ejdT6kEwi95jSN7xAcyxfB5oQxCbZXJWv4bF8U`,
  `66tednCrdbg1fPMq1KxfBTp1fNddHaSiubeL9gm6UGuV7TKhxA813DxokLG4gujJFW8LHbLTSvrASvzoCMwphVRz`
  — program refused each one (logs above).
- Fill against a second throwaway wallet's resting limit sell (0.1 SOL @
  $66.50, maker `7Jp47Cf92a2Ma2mejYg1mwRBLyKnimLzakRXiVJDsUPD`, order placed
  `52XmtcCX46kebVUq7cqEmPjXf9j8we147C6TcABPYA6sXXY4hY9HPh21SMSUuSiVcrjWrEMCa3Ce7syto1Z1exeg`):
  fill `54FhU1bF12nPCWr9t8cnF3Xi5K23zMEDJWD84nE9TLiL3zgXNEizVsKFqLJ3sR2sQmuAWtgTYZ593K4qGQPMKzDx`
  — the program still found "no fulfillment methods": the
  oracle-invalid gate blocks book fills too, not just the AMM.

**Why the oracle cannot be refreshed from here:** Pyth Lazer is now
Pyth Pro, a token-gated stream. The SDK exposes
`postPythLazerOracleUpdate(feedIds, pythMessageHex)`, but a fresh signed
message requires a Pyth Pro API key (`Authorization: Bearer <PRO_API_KEY>`
on `https://pyth-lazer.dourolabs.app/v1/latest_price`, or a token for the
`wss://pyth-lazer-{0,1,2}.dourolabs.app/v1/stream` stream; the old
unauthenticated beta proxy is gone). SOL/USD feed ID is 5. No key is
available to this task; obtaining one means applying at
https://pyth.network/pro (account + approval — a human step, not a code
step). The feed may also resume on its own if Pyth's devnet publisher
restarts — it has been frozen at the same slot for the whole evening.

**What unblocks the proof (in order):**
1. The Lazer feed resumes (re-run `node scripts/devnet-proof.mjs` — the
   script now polls + self-fills for 90s and prints the full PROOF SUMMARY
   when the order fills; no code change needed). The new wallet
   `HXsxvVjDsse2uKyoQ1ZWPzHBqh2xXLFcALAUvs7nxhzh` (0 SOL) would need
   funding first — web faucet, same as before.
2. A Pyth Pro API key is obtained, `postPythLazerOracleUpdate([5], msg)`
   posts a fresh price, then re-run the script.
3. Submit with this honest-pending PROOF.md (steps 1–2 proven on-chain,
   steps 3–6 blocked by the devnet environment, not by the app) and finish
   the proof when the feed resumes.

## Keypair loss (6 Dec 2026 ~20:57 WIB)

A service restart wiped `/tmp`, including the funded keypair file for
`GCT45W9a...`. The secret key never left that file (never printed,
never committed), so it is **unrecoverable**. The wallet still holds
**1.485301425 SOL** on-chain plus the user account with 1 SOL collateral —
stranded, worthless devnet SOL, no real loss. The signatures above remain
valid on-chain facts tied to that address. The replacement wallet is
`HXsxvVjDsse2uKyoQ1ZWPzHBqh2xXLFcALAUvs7nxhzh` (0 SOL); its keypair now
lives at `.devnet-keypair.json` in the repo (gitignored, mode 600), never
in `/tmp` again. The maker wallet `7Jp47Cf9...` (1.5 SOL funded, user
account + 1 SOL collateral, resting limit sell 0.1 @ $66.50 still open
on-chain) lost its keypair in the same wipe.

## What is proven without a fill

- `scripts/devnet-proof.mjs` runs end-to-end up to the fill: subscribe,
  wrap, init + deposit, order placement — all against the live Velocity
  devnet program with real signatures (above).
- Unit tests: `npm test` — **6/6 PASS** (liquidation price checked against
  closed-form solutions, long + short).
- Production build: `npm run build` — succeeds (tsc + Vite).
- Demo: https://jr11ikhsan.github.io/perpcopilot/ (HTTP 200).
