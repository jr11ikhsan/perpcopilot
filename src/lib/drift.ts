import {
  BulkAccountLoader,
  DriftClient,
  OrderType,
  PositionDirection,
  Wallet,
  getUserAccountPublicKeySync,
  calculateEntryPrice,
  calculateLiquidationPrice,
  BASE_PRECISION,
  PRICE_PRECISION,
  QUOTE_PRECISION,
  MARGIN_PRECISION,
} from '@drift-labs/sdk';
import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
} from '@solana/web3.js';
import type { AccountInput, PositionInput } from './risk';

export const DRIFT_DEVNET_PROGRAM_ID = new PublicKey(
  'dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6a6eWn5DH',
);
export const SOL_PERP_MARKET_INDEX = 0;

/** Devnet RPC — public endpoint, no key, no signup, $0. */
export function getRpcUrl(): string {
  return (
    (import.meta as unknown as { env?: Record<string, string | undefined> }).env
      ?.VITE_RPC_URL || 'https://api.devnet.solana.com'
  );
}

export function createConnection(): Connection {
  return new Connection(getRpcUrl(), 'confirmed');
}

export async function createDriftClient(
  connection: Connection,
  wallet: Wallet,
): Promise<DriftClient> {
  const client = new DriftClient({
    connection,
    wallet,
    env: 'devnet',
    accountSubscription: { type: 'websocket' },
  });
  await client.subscribe();
  return client;
}

export interface PositionSnapshot extends PositionInput {
  /** Realised + unrealised PnL in USD at the current mark price. */
  pnlUsd: number;
}

export interface AccountSnapshot extends AccountInput {
  positions: PositionSnapshot[];
  /** True when this is the user's real on-chain Drift account. */
  hasDriftAccount: boolean;
  userAccount: string | null;
  /** Free collateral (USD) from the Drift SDK, for cross-checking. */
  freeCollateralUsd: number;
  /** SDK-native liquidation price per market (BN math), for cross-checking. */
  sdkLiquidationPrice: Map<number, number>;
}

function bnToNum(bn: { toString(): string }, precision: number): number {
  return Number(bn.toString()) / precision;
}

/**
 * Read a wallet's real Drift devnet account (read-only).
 * Returns hasDriftAccount=false when the wallet never opened Drift.
 */
export async function fetchAccountSnapshot(
  client: DriftClient,
  authority: PublicKey,
): Promise<AccountSnapshot> {
  const userAccount = getUserAccountPublicKeySync(
    DRIFT_DEVNET_PROGRAM_ID,
    authority,
  );
  let user: ReturnType<DriftClient['getUser']>;
  try {
    user = client.getUser();
  } catch {
    return emptySnapshot(userAccount.toBase58());
  }
  let account: ReturnType<DriftClient['getUserAccount']>;
  try {
    account = client.getUserAccount();
  } catch {
    return emptySnapshot(userAccount.toBase58());
  }
  if (!account) return emptySnapshot(userAccount.toBase58());

  const positions: PositionSnapshot[] = [];
  const sdkLiq = new Map<number, number>();
  for (const pos of account.perpPositions) {
    if (pos.baseAssetAmount.isZero()) continue;
    const marketIndex = pos.marketIndex;
    const market = client.getPerpMarketAccount(marketIndex);
    if (!market) continue;
    const oracle = client.getOracleDataForPerpMarket(marketIndex);
    const markPrice = bnToNum(oracle.price, PRICE_PRECISION);
    const entryPrice = bnToNum(calculateEntryPrice(pos), PRICE_PRECISION);
    const baseAmount = bnToNum(pos.baseAssetAmount, BASE_PRECISION);
    const mmr = market.marginRatioMaintenance / MARGIN_PRECISION;
    const pnl =
      (markPrice - entryPrice) * baseAmount;
    positions.push({
      marketIndex,
      marketSymbol: market.name ? Buffer.from(market.name).toString().replace(/\0/g, '') : `PERP-${marketIndex}`,
      baseAssetAmount: baseAmount,
      entryPrice,
      currentPrice: markPrice,
      marginRatioMaintenance: mmr,
      pnlUsd: pnl,
    });
    // SDK-native liquidation price (single-position formula) for cross-check.
    try {
      const freeCollateral = user.getFreeCollateral('Maintenance');
      const liq = calculateLiquidationPrice(
        freeCollateral,
        pos.baseAssetAmount.abs().muln(market.marginRatioMaintenance),
        oracle.price,
      );
      if (!liq.isNeg()) sdkLiq.set(marketIndex, bnToNum(liq, PRICE_PRECISION));
    } catch {
      // Cross-check is best-effort; the UI model is risk.ts.
    }
  }

  const totalCollateral = bnToNum(user.getTotalCollateral(), QUOTE_PRECISION);
  const freeCollateral = bnToNum(user.getFreeCollateral('Maintenance'), QUOTE_PRECISION);
  return {
    collateral: totalCollateral,
    positions,
    hasDriftAccount: true,
    userAccount: userAccount.toBase58(),
    freeCollateralUsd: freeCollateral,
    sdkLiquidationPrice: sdkLiq,
  };
}

function emptySnapshot(userAccount: string): AccountSnapshot {
  return {
    collateral: 0,
    positions: [],
    hasDriftAccount: false,
    userAccount,
    freeCollateralUsd: 0,
    sdkLiquidationPrice: new Map(),
  };
}

/** Live SOL-PERP oracle price from Drift devnet (no wallet needed). */
export async function fetchSolMarkPrice(): Promise<number> {
  const connection = createConnection();
  const wallet = new Wallet(Keypair.generate());
  const client = new DriftClient({
    connection,
    wallet,
    env: 'devnet',
    accountSubscription: { type: 'polling', accountLoader: new BulkAccountLoader(connection, 'confirmed', 1000) },
  });
  await client.subscribe();
  try {
    const oracle = client.getOracleDataForPerpMarket(SOL_PERP_MARKET_INDEX);
    return bnToNum(oracle.price, PRICE_PRECISION);
  } finally {
    await client.unsubscribe();
  }
}

export interface DeleverageResult {
  signature: string;
  marketIndex: number;
  fraction: number;
  closedBaseAmount: number;
}

/**
 * Execute a deleverage: a reduce-only market order for `fraction` of the
 * open position (opposite direction). fraction >= 1 closes the whole
 * position via Drift's closePosition. The transaction is signed by the
 * USER's connected wallet — PerpCopilot never holds a key and never moves
 * without that signature. This is the "pre-approved instruction": the user
 * checks the pre-approval box in the UI, then signs exactly this order.
 */
export async function executeDeleverage(
  client: DriftClient,
  marketIndex: number,
  fraction: number,
): Promise<DeleverageResult> {
  const account = client.getUserAccount();
  if (!account) {
    throw new Error('No Drift user account found for this wallet');
  }
  const pos = account.perpPositions.find((p) => p.marketIndex === marketIndex);
  if (!pos || pos.baseAssetAmount.isZero()) {
    throw new Error('No open position in this market');
  }
  const f = Math.min(1, Math.max(0, fraction));
  let signature: string;
  if (f >= 1) {
    signature = await client.closePosition(marketIndex);
  } else {
    const closeAmount = pos.baseAssetAmount
      .abs()
      .muln(Math.round(f * 1000))
      .divn(1000);
    const direction = pos.baseAssetAmount.gt(0)
      ? PositionDirection.SHORT
      : PositionDirection.LONG;
    signature = await client.placePerpOrder({
      orderType: OrderType.MARKET,
      marketIndex,
      direction,
      baseAssetAmount: closeAmount,
      reduceOnly: true,
    });
  }
  return {
    signature,
    marketIndex,
    fraction: f,
    closedBaseAmount: bnToNum(pos.baseAssetAmount, BASE_PRECISION) * f,
  };
}

/** Build the exact order preview the wallet will be asked to sign. */
export function deleveragePreview(
  snapshot: AccountSnapshot,
  marketIndex: number,
  fraction: number,
): string {
  const pos = snapshot.positions.find((p) => p.marketIndex === marketIndex);
  if (!pos) return 'No open position in this market.';
  const side = pos.baseAssetAmount > 0 ? 'SELL (short)' : 'BUY (long)';
  const amount = Math.abs(pos.baseAssetAmount) * fraction;
  return (
    `Drift devnet • ${pos.marketSymbol} • ${side} ${amount.toFixed(4)} ` +
    `• MARKET order • reduceOnly=true • ${Math.round(fraction * 100)}% of position` +
    (fraction >= 1 ? ' (full close)' : '') +
    `. Signed by YOUR wallet. PerpCopilot cannot move funds on its own.`
  );
}

/** Devnet SOL airdrop helper (used by the proof script, not the UI). */
export async function requestDevnetSol(
  connection: Connection,
  pubkey: PublicKey,
  sol = 2,
): Promise<string> {
  return connection.requestAirdrop(pubkey, sol * 1_000_000_000);
}

export { Transaction };
