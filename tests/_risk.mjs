function directionOf(p) {
  return p.baseAssetAmount >= 0 ? "long" : "short";
}
function notional(p, price = p.currentPrice) {
  return Math.abs(p.baseAssetAmount * price);
}
function unrealisedPnl(p, price = p.currentPrice) {
  return (price - p.entryPrice) * p.baseAssetAmount;
}
function totalCollateral(account, prices) {
  let total = account.collateral;
  for (const p of account.positions) {
    total += unrealisedPnl(p, prices?.get(p.marketIndex) ?? p.currentPrice);
  }
  return total;
}
function maintenanceMargin(account, prices) {
  let total = 0;
  for (const p of account.positions) {
    const price = prices?.get(p.marketIndex) ?? p.currentPrice;
    total += Math.abs(p.baseAssetAmount * price) * p.marginRatioMaintenance;
  }
  return total;
}
function healthRatio(account) {
  const mm = maintenanceMargin(account);
  if (mm <= 0) return Number.POSITIVE_INFINITY;
  return totalCollateral(account) / mm;
}
function leverage(account) {
  const coll = totalCollateral(account);
  if (coll <= 0) return Number.POSITIVE_INFINITY;
  const notionalTotal = account.positions.reduce(
    (s, p) => s + notional(p),
    0
  );
  return notionalTotal / coll;
}
function healthAtPrice(account, marketIndex, price) {
  const prices = /* @__PURE__ */ new Map();
  for (const p of account.positions) prices.set(p.marketIndex, p.currentPrice);
  prices.set(marketIndex, price);
  const mm = maintenanceMargin(account, prices);
  if (mm <= 0) return Number.POSITIVE_INFINITY;
  return totalCollateral(account, prices) / mm;
}
function liquidationPrice(account, marketIndex) {
  const pos = account.positions.find((p) => p.marketIndex === marketIndex);
  if (!pos || pos.baseAssetAmount === 0) return null;
  const current = pos.currentPrice;
  if (current <= 0) return null;
  const isLong = pos.baseAssetAmount > 0;
  const lo = isLong ? current * 0.01 : current;
  const hi = isLong ? current : current * 20;
  if (healthAtPrice(account, marketIndex, lo) >= 1 && isLong) return null;
  if (healthAtPrice(account, marketIndex, hi) >= 1 && !isLong) return null;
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
function distanceToLiquidationPct(currentPrice, liqPrice) {
  if (liqPrice === null || currentPrice <= 0) return null;
  return (liqPrice - currentPrice) / currentPrice * 100;
}
function simulateClose(account, marketIndex, fraction) {
  const f = Math.min(1, Math.max(0, fraction));
  const pos = account.positions.find((p) => p.marketIndex === marketIndex);
  if (!pos) throw new Error(`no position in market ${marketIndex}`);
  const closedPnl = unrealisedPnl(pos) * f;
  const remainingBase = pos.baseAssetAmount * (1 - f);
  const positionsAfter = account.positions.map(
    (p) => p.marketIndex === marketIndex ? { ...p, baseAssetAmount: remainingBase } : p
  ).filter((p) => Math.abs(p.baseAssetAmount) > 1e-12);
  const accountAfter = {
    collateral: account.collateral + closedPnl,
    positions: positionsAfter
  };
  const liqBefore = liquidationPrice(account, marketIndex);
  const liqAfter = remainingBase === 0 ? null : liquidationPrice(accountAfter, marketIndex);
  return {
    fraction: f,
    accountAfter,
    realisedPnl: closedPnl,
    remainingBase,
    liquidationPriceAfter: liqAfter,
    healthAfter: healthRatio(accountAfter),
    leverageAfter: leverage(accountAfter),
    liqPriceImprovement: liqBefore === null || liqAfter === null ? null : liqAfter - liqBefore
  };
}
const CLOSE_PRESETS = [0.25, 0.5, 0.75, 1];
function formatUsd(n) {
  return n.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}
export {
  CLOSE_PRESETS,
  directionOf,
  distanceToLiquidationPct,
  formatUsd,
  healthRatio,
  leverage,
  liquidationPrice,
  maintenanceMargin,
  notional,
  simulateClose,
  totalCollateral,
  unrealisedPnl
};
