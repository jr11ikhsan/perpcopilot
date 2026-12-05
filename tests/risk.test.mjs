import test from 'node:test';
import assert from 'node:assert/strict';
import {
  healthRatio,
  leverage,
  liquidationPrice,
  simulateClose,
  distanceToLiquidationPct,
  unrealisedPnl,
} from './_risk.mjs';

// Long 10 SOL @ $100 entry, mark $120, $500 collateral, 5% maintenance margin.
// PnL = (120-100)*10 = +$200 -> collateral $700. Notional $1,200, MM $60.
// Health 700/60 = 11.67. Liq: solve 500 + (P-100)*10 = 0.05*10*P
// -> 500 + 10P - 1000 = 0.5P -> 10P - 500 = 0.5P -> 9.5P = 500 -> P = 52.6316.
const longAccount = {
  collateral: 500,
  positions: [
    {
      marketIndex: 0,
      marketSymbol: 'SOL-PERP',
      baseAssetAmount: 10,
      entryPrice: 100,
      currentPrice: 120,
      marginRatioMaintenance: 0.05,
    },
  ],
};

test('unrealised pnl + health + leverage (long)', () => {
  assert.equal(unrealisedPnl(longAccount.positions[0]), 200);
  assert.ok(Math.abs(healthRatio(longAccount) - 700 / 60) < 1e-9);
  assert.ok(Math.abs(leverage(longAccount) - 1200 / 700) < 1e-9);
});

test('liquidation price (long) matches closed-form solution', () => {
  const liq = liquidationPrice(longAccount, 0);
  assert.ok(liq !== null);
  assert.ok(Math.abs(liq - 500 / 9.5) < 0.01, `liq=${liq}`);
  const dist = distanceToLiquidationPct(120, liq);
  assert.ok(dist !== null && dist < 0 && Math.abs(dist - ((500 / 9.5 - 120) / 120) * 100) < 0.01);
});

test('closing 50% moves liquidation price down (long)', () => {
  const before = liquidationPrice(longAccount, 0);
  const sc = simulateClose(longAccount, 0, 0.5);
  assert.equal(sc.remainingBase, 5);
  assert.equal(sc.realisedPnl, 100); // half of +$200
  // After: collateral 600, 5 SOL @ entry 100, mark 120.
  // 600 + (P-100)*5 = 0.05*5*P -> 600+5P-500 = 0.25P -> 4.75P = -100 -> P = -21 -> no liq price (negative)
  assert.equal(sc.liquidationPriceAfter, null);
  assert.ok(sc.healthAfter > healthRatio(longAccount));
  assert.ok(sc.leverageAfter < leverage(longAccount));
  assert.ok(before !== null && before > 0);
});

test('short liquidation price is above entry', () => {
  const shortAccount = {
    collateral: 500,
    positions: [
      {
        marketIndex: 0,
        marketSymbol: 'SOL-PERP',
        baseAssetAmount: -10,
        entryPrice: 100,
        currentPrice: 90,
        marginRatioMaintenance: 0.05,
      },
    ],
  };
  // PnL = (90-100)*(-10) = +100 -> collateral 600, MM 0.05*900=45.
  // Liq: 500 + (P-100)*(-10) = 0.05*10*P -> 500 -10P +1000 = 0.5P -> 1500 = 10.5P -> P = 142.857
  const liq = liquidationPrice(shortAccount, 0);
  assert.ok(liq !== null);
  assert.ok(Math.abs(liq - 1500 / 10.5) < 0.01, `liq=${liq}`);
});

test('closing 100% leaves no position and no liquidation price', () => {
  const sc = simulateClose(longAccount, 0, 1);
  assert.equal(sc.remainingBase, 0);
  assert.equal(sc.accountAfter.positions.length, 0);
  assert.equal(sc.liquidationPriceAfter, null);
  assert.equal(sc.healthAfter, Number.POSITIVE_INFINITY);
});

test('deeply collateralised account has no liquidation price in band', () => {
  const safe = {
    collateral: 100000,
    positions: [
      {
        marketIndex: 0,
        marketSymbol: 'SOL-PERP',
        baseAssetAmount: 1,
        entryPrice: 100,
        currentPrice: 100,
        marginRatioMaintenance: 0.05,
      },
    ],
  };
  assert.equal(liquidationPrice(safe, 0), null);
});
