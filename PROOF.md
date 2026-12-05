# PerpCopilot — Devnet Proof

> Status: **PENDING — faucet blocker, not a code blocker.** The proof script is
> written and ready; it cannot run until the throwaway wallet holds devnet SOL.

## The proof script

`scripts/devnet-proof.mjs` runs the full end-to-end loop with a **throwaway
keypair** (devnet only, $0, never a real wallet):

1. Airdrop 2 SOL (devnet) → wrap 1 SOL to wSOL
2. Initialize Drift user account + deposit 1 SOL collateral
3. Open a SOL-PERP long of 0.1 SOL
4. Read the position back; compute the liquidation price with the app's own
   model (`src/lib/risk.ts`) and cross-check Drift SDK's native value
5. Deleverage 50% with a reduce-only market order (the UI's exact code path)
6. Close the remaining position

Run it: `node scripts/devnet-proof.mjs`

## Blocker (6 Dec 2026 ~01:10 WIB)

- The devnet RPC faucet is **closed**: `requestAirdrop` returns
  `410 Gone — "The RPC faucet is closed on this cluster. Request test SOL at
  https://faucet.solana.com"`.
- Throwaway wallet `CixpMPHNBenRCn8drAU4BasXWFKQoiJHof1otpTCaiFj` balance: **0 SOL**
  (verified on-chain).
- Alternative no-signup RPC airdrops tried and dead: GenesysGo (empty),
  AllThatNode (timeout), ExtrNode (empty), Ankr (needs API key).
- The web faucet at **https://faucet.solana.com** needs a browser + captcha —
  a live-browser step. Once 2 devnet SOL lands in the throwaway wallet above,
  re-run the script and paste the transaction signatures here.

## What is proven without SOL

- `scripts/ix-check.mjs` builds the exact reduce-only deleverage instruction
  the UI would send and reads the live Drift devnet SOL oracle price
  (read-only RPC, no SOL needed).
- Unit tests: `npm test` — **6/6 PASS** (liquidation price checked against
  closed-form solutions, long + short).
- Production build: `npm run build` — succeeds (tsc + Vite).

## Transaction signatures

_To be filled once the faucet step completes._

| Step | Signature |
| ---- | --------- |
| Airdrop 2 SOL | — |
| Wrap SOL → wSOL | — |
| Init user + deposit 1 SOL | — |
| Open long 0.1 SOL-PERP | — |
| Deleverage 50% (reduce-only) | — |
| Close position | — |

Verify on Solscan (devnet):
https://solscan.io/account/CixpMPHNBenRCn8drAU4BasXWFKQoiJHof1otpTCaiFj?cluster=devnet
