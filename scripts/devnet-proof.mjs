#!/usr/bin/env node
/**
 * PerpCopilot — devnet proof script.
 *
 * Runs the full loop with a THROWAWAY keypair (devnet only, $0):
 *   airdrop SOL -> wrap to wSOL -> open Drift user account + deposit SOL
 *   collateral -> open a small SOL-PERP long -> read the position back
 *   -> compute the liquidation price with the app's own model (risk.ts)
 *   and cross-check the Drift SDK's native value
 *   -> deleverage 50% with a reduce-only market order (the UI's code path)
 *   -> close the rest with closePosition
 * Prints every transaction signature + a JSON summary.
 *
 * The keypair is saved to /tmp/perpcopilot-proof-keypair.json (NEVER committed,
 * devnet only, holds only worthless devnet SOL).
 *
 * Usage: node scripts/devnet-proof.mjs [--keep-open]
 *   --keep-open: leave the position open after the 50% deleverage (skips close).
 */
import fs from 'node:fs';
import * as driftPkg from '@drift-labs/sdk';
import * as web3Pkg from '@solana/web3.js';
import * as splPkg from '@solana/spl-token';

const {
  DriftClient,
  Wallet,
  OrderType,
  PositionDirection,
  BASE_PRECISION,
  PRICE_PRECISION,
  QUOTE_PRECISION,
  MARGIN_PRECISION,
  calculateEntryPrice,
  calculateLiquidationPrice,
  BN,
  getUserAccountPublicKey,
} = driftPkg;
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
const KEYPAIR_PATH = '/tmp/perpcopilot-proof-keypair.json';
const keepOpen = process.argv.includes('--keep-open');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function confirm(connection, sig, label) {
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
  const res = await connection.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, 'confirmed');
  if (res.value.err) throw new Error(`${label} failed: ${JSON.stringify(res.value.err)} (sig ${sig})`);
  return sig;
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

const out = { rpc: RPC, steps: {} };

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
    const sig = await connection.requestAirdrop(keypair.publicKey, 2 * 1e9);
    await confirm(connection, sig, 'airdrop');
    console.log('Airdrop 2 SOL:', sig);
    out.steps.airdrop = sig;
  } else {
    console.log('Balance already', bal / 1e9, 'SOL — skipping airdrop');
  }

  const wallet = new Wallet(keypair);
  const client = new DriftClient({ connection, wallet, env: 'devnet' });
  await client.subscribe();
  console.log('DriftClient subscribed (devnet)');

  // 2. Wrap 1 SOL to wSOL and open the Drift user account with SOL collateral.
  const [userAccount] = getUserAccountPublicKey(client.programId, keypair.publicKey);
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

    const sig2 = await client.initializeUserAccountAndDepositCollateral(
      new BN(1 * 1e9), // 1 SOL, token precision = lamports
      ata,
      1, // SOL spot market
    );
    await confirm(connection, sig2, 'init user + deposit');
    console.log('Init Drift user + deposit 1 SOL collateral:', sig2);
    out.steps.initAndDeposit = sig2;
  } else {
    console.log('Drift user account already exists — skipping init/deposit');
  }
  await sleep(3000);

  // 3. Open a small SOL-PERP long (0.1 SOL).
  let account = client.getUserAccount();
  let pos = account.perpPositions.find((p) => p.marketIndex === SOL_PERP && !p.baseAssetAmount.isZero());
  if (!pos) {
    const sig = await client.placePerpOrder({
      orderType: OrderType.MARKET,
      marketIndex: SOL_PERP,
      direction: PositionDirection.LONG,
      baseAssetAmount: new BN(0.1 * BASE_PRECISION),
    });
    await confirm(connection, sig, 'open long');
    console.log('Opened SOL-PERP long 0.1:', sig);
    out.steps.openLong = sig;
    await sleep(5000);
    account = client.getUserAccount();
    pos = account.perpPositions.find((p) => p.marketIndex === SOL_PERP && !p.baseAssetAmount.isZero());
  }
  if (!pos) throw new Error('No SOL-PERP position after open attempt');
  console.log('Position base:', pos.baseAssetAmount.toString(), 'quoteEntry:', pos.quoteAssetAmount.toString());

  // 4. Read back + compute liquidation price (app model vs SDK native).
  const market = client.getPerpMarketAccount(SOL_PERP);
  const oracle = client.getOracleDataForPerpMarket(SOL_PERP);
  const markPrice = Number(oracle.price.toString()) / PRICE_PRECISION;
  const entryPrice = Number(calculateEntryPrice(pos).toString()) / PRICE_PRECISION;
  const baseAmount = Number(pos.baseAssetAmount.toString()) / BASE_PRECISION;
  const mmr = market.marginRatioMaintenance / MARGIN_PRECISION;
  const user = client.getUser();
  const totalCollateral = Number(user.getTotalCollateral().toString()) / QUOTE_PRECISION;
  const freeCollateral = user.getFreeCollateral('Maintenance');
  const positions = [{ marketIndex: SOL_PERP, baseAssetAmount: baseAmount, entryPrice, currentPrice: markPrice, marginRatioMaintenance: mmr }];
  const modelLiq = liquidationPriceModel(totalCollateral, positions);
  const sdkLiqBn = calculateLiquidationPrice(freeCollateral, pos.baseAssetAmount.abs().muln(market.marginRatioMaintenance), oracle.price);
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
  account = client.getUserAccount();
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
