#!/usr/bin/env node
/**
 * PerpCopilot — devnet proof script.
 *
 * Runs the full loop with a THROWAWAY keypair (devnet only, $0):
 *   airdrop SOL -> wrap to wSOL -> open Velocity user account + deposit SOL
 *   collateral -> open a small SOL-PERP long -> read the position back
 *   -> compute the liquidation price with the app's own model (risk.ts)
 *   and cross-check the Velocity SDK's native value
 *   -> deleverage 50% with a reduce-only market order (the UI's code path)
 *   -> close the rest with closePosition
 * Prints every transaction signature + a JSON summary.
 *
 * The keypair is saved to .devnet-keypair.json in the repo root (gitignored,
 * mode 600, devnet only, holds only worthless devnet SOL). It used to live in
 * /tmp — a service restart on 6 Dec 2026 ~20:57 WIB wiped /tmp and with it
 * the funded keypair GCT45W9a... (1.485 SOL stranded on-chain, unrecoverable:
 * the secret never left that file). Never put a keypair in /tmp again.
 *
 * NOTE (6 Dec 2026): Drift Protocol was hacked in April 2026 and rebuilt as
 * Velocity. The Drift devnet program is paused/empty; the live devnet exchange
 * is Velocity, program vELoC1audYbSYVRXn1vPaV8Axoa9oU6BYmNGZZBDZ1P. The old
 * @drift-labs/sdk 2.163.0-beta.13 cannot talk to it: its PerpMarket IDL is
 * 1240 bytes while live accounts are 1560 (and `subscribe()` dies in
 * Union.decode on the first market). This script therefore uses
 * @velocity-exchange/sdk 0.27.0, whose velocity.json IDL matches the live
 * program exactly (PerpMarket 1560, SpotMarket 1064, User 4496, State 1752),
 * and whose devnet exchange_status reads 0 (active). Method names are the
 * same as Drift's except where noted below (VelocityClient, sync PDA helper,
 * initializeUserAccountAndDepositCollateral returns [sig, userAccount],
 * liquidation price comes from User.liquidationPrice — the standalone
 * calculateLiquidationPrice helper no longer exists).
 *
 * Usage: node scripts/devnet-proof.mjs [--keep-open]
 *   --keep-open: leave the position open after the 50% deleverage (skips close).
 */
import fs from 'node:fs';
import * as veloPkg from '@velocity-exchange/sdk';
import * as web3Pkg from '@solana/web3.js';
import * as splPkg from '@solana/spl-token';

const {
  VelocityClient,
  Wallet,
  OrderType,
  PositionDirection,
  BASE_PRECISION,
  PRICE_PRECISION,
  QUOTE_PRECISION,
  MARGIN_PRECISION,
  calculateEntryPrice,
  BN,
  getUserAccountPublicKeySync,
  BulkAccountLoader,
} = veloPkg;
const { Connection, Keypair, PublicKey, SystemProgram, Transaction } = web3Pkg;
const {
  getAssociatedTokenAddress,
  createAssociatedTokenAccountInstruction,
  createSyncNativeInstruction,
  TOKEN_PROGRAM_ID,
} = splPkg;

const RPC = process.env.VITE_RPC_URL || 'https://api.devnet.solana.com';
const WSOL_MINT = new PublicKey('So11111111111111111111111111111111111111112');
const SOL_PERP = 0;
const KEYPAIR_PATH = new URL('../.devnet-keypair.json', import.meta.url).pathname;
const keepOpen = process.argv.includes('--keep-open');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function confirm(connection, sig, label) {
  // The VM's egress makes web3.js's confirmTransaction unreliable: it gave up
  // on a transaction that had in fact landed (finalized, slot 530120600) with
  // TransactionExpiredBlockheightExceededError. Poll getSignatureStatuses
  // directly instead — success is 'confirmed'/'finalized' with no error.
  // (A dropped tx just times out here instead of a false negative.)
  const deadline = Date.now() + 180_000;
  for (;;) {
    let st = null;
    try {
      st = (await connection.getSignatureStatuses([sig])).value[0];
    } catch (e) {
      // Transient RPC read failure — keep polling until the deadline.
    }
    if (st) {
      if (st.err) throw new Error(`${label} failed on-chain: ${JSON.stringify(st.err)} (sig ${sig})`);
      if (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized') return sig;
    }
    if (Date.now() > deadline) {
      throw new Error(`${label} not confirmed within 180s (sig ${sig}) — check Solscan before re-running`);
    }
    await sleep(2000);
  }
}

/** Same model as src/lib/risk.ts (bisection on health == 1). */
function liquidationPriceModel(collateral, positions) {
  const healthAt = (priceOverrides) => {
    let coll = collateral;
    let mm = 0;
    for (const p of positions) {
      const price = priceOverrides.get(p.marketIndex) ?? p.currentPrice;
      coll += (price - p.entryPrice) * p.baseAssetAmount;
      mm += Math.abs(p.baseAssetAmount * price) * p.marginRatioMaintenance;
    }
    return mm <= 0 ? Infinity : coll / mm;
  };
  const pos = positions[0];
  const current = pos.currentPrice;
  const isLong = pos.baseAssetAmount > 0;
  const lo = isLong ? current * 0.01 : current;
  const hi = isLong ? current : current * 20;
  if (healthAt(new Map([[pos.marketIndex, lo]])) >= 1 && isLong) return null;
  if (healthAt(new Map([[pos.marketIndex, hi]])) >= 1 && !isLong) return null;
  let a = lo;
  let b = hi;
  for (let i = 0; i < 200; i++) {
    const mid = (a + b) / 2;
    const h = healthAt(new Map([[pos.marketIndex, mid]]));
    if (isLong) (h < 1 ? (a = mid) : (b = mid));
    else (h < 1 ? (b = mid) : (a = mid));
    if (Math.abs(b - a) < 1e-9) break;
  }
  return (a + b) / 2;
}

const out = {
  rpc: RPC,
  program: 'vELoC1audYbSYVRXn1vPaV8Axoa9oU6BYmNGZZBDZ1P (Velocity — Drift devnet successor)',
  sdk: '@velocity-exchange/sdk 0.27.0',
  steps: {},
};

async function main() {
  const connection = new Connection(RPC, 'confirmed');

  // 1. Throwaway keypair + devnet airdrop.
  let keypair;
  if (fs.existsSync(KEYPAIR_PATH)) {
    keypair = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(KEYPAIR_PATH, 'utf8'))));
    console.log('Reusing throwaway keypair:', keypair.publicKey.toBase58());
  } else {
    keypair = Keypair.generate();
    fs.writeFileSync(KEYPAIR_PATH, JSON.stringify(Array.from(keypair.secretKey)));
    console.log('New throwaway keypair:', keypair.publicKey.toBase58());
  }
  out.wallet = keypair.publicKey.toBase58();
  const bal = await connection.getBalance(keypair.publicKey);
  if (bal < 1.5 * 1e9) {
    // The devnet RPC faucet is closed (410 Gone); the web faucet needs a
    // browser. If the airdrop fails we continue with whatever balance exists
    // — the steps below only need fee SOL when the user account already
    // exists (wrap/init are skipped then).
    try {
      const sig = await connection.requestAirdrop(keypair.publicKey, 2 * 1e9);
      await confirm(connection, sig, 'airdrop');
      console.log('Airdrop 2 SOL:', sig);
      out.steps.airdrop = sig;
    } catch (e) {
      console.log('Airdrop failed (RPC faucet closed?) — continuing with', bal / 1e9, 'SOL:', String(e.message || e).slice(0, 120));
    }
  } else {
    console.log('Balance already', bal / 1e9, 'SOL — skipping airdrop');
  }

  const wallet = new Wallet(keypair);
  // Polling, not websocket: the VM's egress breaks wss (EPROTO), and the
  // proof only needs fresh-enough reads, not a live feed.
  const client = new VelocityClient({
    connection,
    wallet,
    env: 'devnet',
    accountSubscription: { type: 'polling', accountLoader: new BulkAccountLoader(connection, 'confirmed', 1000) },
  });
  await client.subscribe();
  console.log('VelocityClient subscribed (devnet)');

  // 2. Wrap 1 SOL to wSOL and open the Velocity user account with SOL collateral.
  // (VelocityClient has no `programId` property; use client.program.programId.)
  const userAccount = getUserAccountPublicKeySync(client.program.programId, keypair.publicKey);
  out.userAccount = userAccount.toBase58();
  const existing = await connection.getAccountInfo(userAccount);
  const ata = await getAssociatedTokenAddress(WSOL_MINT, keypair.publicKey);
  const ataInfo = await connection.getAccountInfo(ata);
  if (!existing) {
    const tx = new Transaction();
    if (!ataInfo) tx.add(createAssociatedTokenAccountInstruction(keypair.publicKey, ata, keypair.publicKey, WSOL_MINT));
    tx.add(
      SystemProgram.transfer({ fromPubkey: keypair.publicKey, toPubkey: ata, lamports: 1 * 1e9 }),
      createSyncNativeInstruction(ata),
    );
    tx.feePayer = keypair.publicKey;
    tx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
    tx.sign(keypair);
    const sig = await connection.sendRawTransaction(tx.serialize());
    await confirm(connection, sig, 'wrap SOL');
    console.log('Wrapped 1 SOL -> wSOL:', sig);
    out.steps.wrapSol = sig;

    // Velocity's initializeUserAccountAndDepositCollateral returns
    // [signature, userAccount] (Drift's returned just the signature).
    const [sig2] = await client.initializeUserAccountAndDepositCollateral(
      new BN(1 * 1e9), // 1 SOL, token precision = lamports
      ata,
      1, // SOL spot market
    );
    await confirm(connection, sig2, 'init user + deposit');
    console.log('Init Velocity user + deposit 1 SOL collateral:', sig2);
    out.steps.initAndDeposit = sig2;
  } else {
    console.log('Velocity user account already exists — skipping init/deposit');
  }
  await sleep(3000);

  // 3. Open a small SOL-PERP long (0.1 SOL).
  // On mainnet a keeper fills a market order against the AMM within seconds.
  // On devnet there is no keeper, so this script fills its own order
  // (fillPerpOrder, AMM only — the same public instruction keepers call).
  // If the devnet oracle is stale the program refuses every fill
  // ("AMM cannot fill order: oracle not valid for low risk fills" /
  // "no fulfillment methods found") and the order expires unfilled — see the
  // BLOCKED exit below. That is an environment failure, not a code failure:
  // the order, the auction and the fill attempts are all real on-chain txs.
  let account = client.getUserAccountOrThrow();
  let pos = account.perpPositions.find((p) => p.marketIndex === SOL_PERP && !p.baseAssetAmount.isZero());
  out.steps.fillAttempts = [];
  if (!pos) {
    const sig = await client.placePerpOrder({
      orderType: OrderType.MARKET,
      marketIndex: SOL_PERP,
      direction: PositionDirection.LONG,
      baseAssetAmount: new BN(0.1 * BASE_PRECISION),
    });
    await confirm(connection, sig, 'open long');
    console.log('Placed SOL-PERP market long 0.1 (order, not yet filled):', sig);
    out.steps.openLong = sig;
    // Keeper loop: poll for the position; try to fill the open order every 5s.
    // A market-order auction lasts 180 slots (~72s); poll a little past it.
    for (let i = 0; i < 18; i++) {
      await sleep(5000);
      account = client.getUserAccountOrThrow();
      pos = account.perpPositions.find((p) => p.marketIndex === SOL_PERP && !p.baseAssetAmount.isZero());
      if (pos) break;
      const openOrder = account.orders.find((o) => o.marketIndex === SOL_PERP && JSON.stringify(o.status).includes('open'));
      if (!openOrder) break; // order expired/cancelled unfilled
      try {
        const fillSig = await client.fillPerpOrder(userAccount, account, { marketIndex: SOL_PERP, orderId: openOrder.orderId });
        console.log(`Keeper fill attempt ${i + 1} (order ${openOrder.orderId}):`, fillSig);
        out.steps.fillAttempts.push(fillSig);
      } catch (e) {
        console.log(`Keeper fill attempt ${i + 1} failed to send:`, String(e.message || e).slice(0, 160));
      }
    }
  }
  if (!pos) {
    // BLOCKED: the trade cannot fill on this devnet right now. Record the
    // evidence (oracle slot vs chain slot) and exit nonzero WITHOUT claiming
    // a proof. Re-run the script when the devnet oracle feed resumes; the
    // same script will then fill the order and print the full PROOF SUMMARY.
    const oracle = client.getOracleDataForPerpMarket(SOL_PERP);
    const slot = await connection.getSlot('confirmed');
    out.blocked = {
      reason: 'SOL-PERP market order placed but never filled: the devnet Pyth Lazer oracle is stale, so the program refuses every fill (AMM and order book).',
      evidence: [
        'Program log on fill attempts: "AMM cannot fill order: oracle not valid for low risk fills" / "no fulfillment methods found" / "Perp market = 0 oracle deemed invalid".',
        'Pyth Lazer is a token-gated stream (docs.pyth.network/pro): refreshing it needs a Pyth Pro API key, which this task does not have.',
      ],
      oraclePrice: Number(oracle.price.toString()) / PRICE_PRECISION,
      oracleSlot: Number(oracle.slot?.toString() || 0),
      chainSlot: slot,
      oracleDelaySlots: slot - Number(oracle.slot?.toString() || 0),
    };
    console.log('\n=== PROOF BLOCKED ===');
    console.log(JSON.stringify(out, null, 2));
    await client.unsubscribe();
    process.exit(2);
  }
  console.log('Position base:', pos.baseAssetAmount.toString(), 'quoteEntry:', pos.quoteAssetAmount.toString());

  // 4. Read back + compute liquidation price (app model vs SDK native).
  const market = client.getPerpMarketAccountOrThrow(SOL_PERP);
  const oracle = client.getOracleDataForPerpMarket(SOL_PERP);
  const markPrice = Number(oracle.price.toString()) / PRICE_PRECISION;
  const entryPrice = Number(calculateEntryPrice(pos).toString()) / PRICE_PRECISION;
  const baseAmount = Number(pos.baseAssetAmount.toString()) / BASE_PRECISION;
  const mmr = market.marginRatioMaintenance / MARGIN_PRECISION;
  const user = client.getUser();
  const totalCollateral = Number(user.getTotalCollateral().toString()) / QUOTE_PRECISION;
  const positions = [{ marketIndex: SOL_PERP, baseAssetAmount: baseAmount, entryPrice, currentPrice: markPrice, marginRatioMaintenance: mmr }];
  const modelLiq = liquidationPriceModel(totalCollateral, positions);
  // Velocity removed Drift's standalone calculateLiquidationPrice helper; the
  // SDK-native value is User.liquidationPrice (linear extrapolation from free
  // collateral; BN(-1) sentinel when a price move alone cannot liquidate).
  const sdkLiqBn = user.liquidationPrice(SOL_PERP);
  const sdkLiq = sdkLiqBn.isNeg() ? null : Number(sdkLiqBn.toString()) / PRICE_PRECISION;
  console.log(JSON.stringify({
    markPrice, entryPrice, baseAmount, mmr, totalCollateralUsd: totalCollateral,
    modelLiquidationPrice: modelLiq, sdkLiquidationPrice: sdkLiq,
  }, null, 2));
  out.risk = { markPrice, entryPrice, baseAmount, mmr, totalCollateralUsd: totalCollateral, modelLiquidationPrice: modelLiq, sdkLiquidationPrice: sdkLiq };

  // 5. Deleverage 50% — the UI's exact code path (reduce-only market order).
  const half = pos.baseAssetAmount.abs().divn(2);
  const sigReduce = await client.placePerpOrder({
    orderType: OrderType.MARKET,
    marketIndex: SOL_PERP,
    direction: PositionDirection.SHORT,
    baseAssetAmount: half,
    reduceOnly: true,
  });
  await confirm(connection, sigReduce, 'deleverage 50%');
  console.log('Deleveraged 50% (reduce-only SHORT 0.05 SOL):', sigReduce);
  out.steps.deleverage50 = sigReduce;
  await sleep(5000);
  account = client.getUserAccountOrThrow();
  pos = account.perpPositions.find((p) => p.marketIndex === SOL_PERP && !p.baseAssetAmount.isZero());
  console.log('Position after deleverage:', pos ? `${Number(pos.baseAssetAmount.toString()) / BASE_PRECISION} SOL` : 'CLOSED');
  out.positionAfterDeleverage = pos ? Number(pos.baseAssetAmount.toString()) / BASE_PRECISION : 0;

  // 6. Close the rest (unless --keep-open).
  if (!keepOpen && pos) {
    const sigClose = await client.closePosition(SOL_PERP);
    await confirm(connection, sigClose, 'close position');
    console.log('Closed remaining position:', sigClose);
    out.steps.closePosition = sigClose;
  }

  await client.unsubscribe();
  console.log('\n=== PROOF SUMMARY ===');
  console.log(JSON.stringify(out, null, 2));
  console.log(`\nVerify on Solscan (devnet): https://solscan.io/account/${out.wallet}?cluster=devnet`);
}

main().catch((e) => {
  console.error('PROOF FAILED:', e);
  process.exit(1);
});
