/**
 * PerpCopilot — pure liquidation-risk math (no RPC, no wallet, unit-tested).
 *
 * Model (documented approximation of Drift v2 cross-margin liquidation):
 *  - An account is liquidatable when total collateral <= total maintenance
 *    margin requirement.
 *  - total collateral(P) = deposits + sum of unrealised PnL at prices P.
 *    Unrealised PnL of a position = (markPrice - entryPrice) * signedBaseAmount.
 *  - maintenance margin(P) = sum over positions of
 *    |baseAmount * markPrice| * marginRatioMaintenance(market).
 *  - The liquidation price of one market is the price P where
 *    totalCollateral(P) == maintenanceMargin(P), holding other markets'
 *    prices fixed. Both sides are (piecewise) linear in P, so we solve by
 *    bisection — robust even when several positions interact.
 *  - Closing X% of a position realises the PnL of the closed slice into
 *    collateral and shrinks the remaining size, which is exactly what the
 *    "close X% -> liquidation price moves to Y" simulator computes.
 *
 * All inputs come from real on-chain Drift devnet data (see drift.ts):
 * deposits, positions, entry prices, oracle mark prices and each market's
 * on-chain marginRatioMaintenance. Nothing here is invented.
 */

export type Direction = 'long' | 'short';

export interface PositionInput {
  marketIndex: number;
  marketSymbol: string;
  /** Signed base amount: positive = long, negative = short (base units, e.g. SOL). */
  baseAssetAmount: number;
  entryPrice: number;
  /** Current oracle/mark price. */
  currentPrice: number;
  /** On-chain maintenance margin ratio, e.g. 0.05 for 5%. */
  marginRatioMaintenance: number;
}

export interface AccountInput {
  /** USD value of deposited collateral, EXCLUDING unrealised PnL. */
  collateral: number;
  positions: PositionInput[];
}

export function directionOf(p: PositionInput): Direction {
  return p.baseAssetAmount >= 0 ? 'long' : 'short';
}

export function notional(p: PositionInput, price = p.currentPrice): number {
  return Math.abs(p.baseAssetAmount * price);
}

export function unrealisedPnl(p: PositionInput, price = p.currentPrice): number {
  return (price - p.entryPrice) * p.baseAssetAmount;
}

/** Total collateral at given per-market prices (map marketIndex -> price). */
export function totalCollateral(
  account: AccountInput,
  prices?: Map<number, number>,
): number {
  let total = account.collateral;
  for (const p of account.positions) {
    total += unrealisedPnl(p, prices?.get(p.marketIndex) ?? p.currentPrice);
  }
  return total;
}

export function maintenanceMargin(
  account: AccountInput,
  prices?: Map<number, number>,
): number {
  let total = 0;
  for (const p of account.positions) {
    const price = prices?.get(p.marketIndex) ?? p.currentPrice;
    total += Math.abs(p.baseAssetAmount * price) * p.marginRatioMaintenance;
  }
  return total;
}

/** Health = total collateral / maintenance margin. < 1 means liquidatable. */
export function healthRatio(account: AccountInput): number {
  const mm = maintenanceMargin(account);
  if (mm <= 0) return Number.POSITIVE_INFINITY;
  return totalCollateral(account) / mm;
}

/** Effective leverage = total notional / total collateral. */
export function leverage(account: AccountInput): number {
  const coll = totalCollateral(account);
  if (coll <= 0) return Number.POSITIVE_INFINITY;
  const notionalTotal = account.positions.reduce(
    (s, p) => s + notional(p),
    0,
  );
  return notionalTotal / coll;
}

function healthAtPrice(
  account: AccountInput,
  marketIndex: number,
  price: number,
): number {
  const prices = new Map<number, number>();
  for (const p of account.positions) prices.set(p.marketIndex, p.currentPrice);
  prices.set(marketIndex, price);
  const mm = maintenanceMargin(account, prices);
  if (mm <= 0) return Number.POSITIVE_INFINITY;
  return totalCollateral(account, prices) / mm;
}

/**
 * Liquidation price of `marketIndex` for this account, or null when the
 * account cannot be liquidated by a move in this market alone within the
 * searched band (long: down to 1% of current price; short: up to 20x).
 * Returns the price where health == 1.
 */
export function liquidationPrice(
  account: AccountInput,
  marketIndex: number,
): number | null {
  const pos = account.positions.find((p) => p.marketIndex === marketIndex);
  if (!pos || pos.baseAssetAmount === 0) return null;
  const current = pos.currentPrice;
  if (current <= 0) return null;
  const isLong = pos.baseAssetAmount > 0;
  const lo = isLong ? current * 0.01 : current;
  const hi = isLong ? current : current * 20;
  if (healthAtPrice(account, marketIndex, lo) >= 1 && isLong) return null;
  if (healthAtPrice(account, marketIndex, hi) >= 1 && !isLong) return null;
  // Bisection on health(price) == 1. Health is monotonic in price for a
  // single-direction move (long: rises with price; short: falls with price).
  let a = lo;
  let b = hi;
  for (let i = 0; i < 200; i++) {
    const mid = (a + b) / 2;
    const h = healthAtPrice(account, marketIndex, mid);
    if (isLong) {
      if (h < 1) a = mid;
      else b = mid;
    } else {
      if (h < 1) b = mid;
      else a = mid;
    }
    if (Math.abs(b - a) < 1e-9) break;
  }
  return (a + b) / 2;
}

/** % price move from current mark price to the liquidation price. */
export function distanceToLiquidationPct(
  currentPrice: number,
  liqPrice: number | null,
): number | null {
  if (liqPrice === null || currentPrice <= 0) return null;
  return ((liqPrice - currentPrice) / currentPrice) * 100;
}

export interface CloseScenario {
  /** Fraction closed, 0..1. */
  fraction: number;
  /** Account state after closing that fraction at the current mark price. */
  accountAfter: AccountInput;
  /** Realised PnL (USD) locked in by the closed slice. */
  realisedPnl: number;
  /** Remaining base size (signed). */
  remainingBase: number;
  liquidationPriceAfter: number | null;
  healthAfter: number;
  leverageAfter: number;
  /** How far the liquidation price moved vs before (USD, signed). */
  liqPriceImprovement: number | null;
}

/**
 * Simulate closing `fraction` (0..1) of the position in `marketIndex` at the
 * current mark price. The closed slice's PnL is realised into collateral.
 */
export function simulateClose(
  account: AccountInput,
  marketIndex: number,
  fraction: number,
): CloseScenario {
  const f = Math.min(1, Math.max(0, fraction));
  const pos = account.positions.find((p) => p.marketIndex === marketIndex);
  if (!pos) throw new Error(`no position in market ${marketIndex}`);
  const closedPnl = unrealisedPnl(pos) * f;
  const remainingBase = pos.baseAssetAmount * (1 - f);
  const positionsAfter = account.positions
    .map((p) =>
      p.marketIndex === marketIndex ? { ...p, baseAssetAmount: remainingBase } : p,
    )
    .filter((p) => Math.abs(p.baseAssetAmount) > 1e-12);
  const accountAfter: AccountInput = {
    collateral: account.collateral + closedPnl,
    positions: positionsAfter,
  };
  const liqBefore = liquidationPrice(account, marketIndex);
  const liqAfter =
    remainingBase === 0 ? null : liquidationPrice(accountAfter, marketIndex);
  return {
    fraction: f,
    accountAfter,
    realisedPnl: closedPnl,
    remainingBase,
    liquidationPriceAfter: liqAfter,
    healthAfter: healthRatio(accountAfter),
    leverageAfter: leverage(accountAfter),
    liqPriceImprovement:
      liqBefore === null || liqAfter === null ? null : liqAfter - liqBefore,
  };
}

/** Suggested close fractions shown as one-click presets. */
export const CLOSE_PRESETS = [0.25, 0.5, 0.75, 1] as const;

export function formatUsd(n: number): string {
  return n.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}
