import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { WalletMultiButton } from '@solana/wallet-adapter-react-ui';
import type { DriftClient } from '@drift-labs/sdk';
import { Wallet as DriftWallet } from '@drift-labs/sdk';
import {
  createDriftClient,
  deleveragePreview,
  executeDeleverage,
  fetchAccountSnapshot,
  fetchSolMarkPrice,
  type AccountSnapshot,
} from './lib/drift';
import {
  CLOSE_PRESETS,
  distanceToLiquidationPct,
  formatUsd,
  healthRatio,
  leverage,
  liquidationPrice,
  simulateClose,
} from './lib/risk';

const DRIFT_DEVNET_APP = 'https://app.drift.trade/?env=devnet';

function demoAccount(solPrice: number): AccountSnapshot {
  // Clearly-labelled DEMO position so judges can click the whole flow
  // without opening a real devnet position first. Live mark price, synthetic size.
  return {
    collateral: 800,
    positions: [
      {
        marketIndex: 0,
        marketSymbol: 'SOL-PERP',
        baseAssetAmount: 10,
        entryPrice: +(solPrice * 0.92).toFixed(2),
        currentPrice: solPrice,
        marginRatioMaintenance: 0.05,
        pnlUsd: (solPrice - solPrice * 0.92) * 10,
      },
    ],
    hasDriftAccount: false,
    userAccount: null,
    freeCollateralUsd: 0,
    sdkLiquidationPrice: new Map(),
  };
}

export default function App() {
  const { connection } = useConnection();
  const { publicKey, connected, signTransaction, signAllTransactions } = useWallet();
  const [snapshot, setSnapshot] = useState<AccountSnapshot | null>(null);
  const [solPrice, setSolPrice] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState('Connect a wallet to read your real Drift devnet positions.');
  const [selectedMarket, setSelectedMarket] = useState(0);
  const [fraction, setFraction] = useState(0.5);
  const [preApproved, setPreApproved] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [txSig, setTxSig] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const clientRef = useRef<DriftClient | null>(null);

  // Live SOL mark price (Drift devnet oracle) — powers the demo + freshness stamp.
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const p = await fetchSolMarkPrice();
        if (alive) setSolPrice(p);
      } catch {
        /* public RPC hiccup — demo falls back to last price */
      }
    };
    load();
    const t = setInterval(load, 30000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const refresh = useCallback(async () => {
    if (!publicKey || !signTransaction || !signAllTransactions) return;
    setLoading(true);
    setError(null);
    try {
      if (!clientRef.current) {
        const adapterWallet = {
          publicKey,
          signTransaction,
          signAllTransactions,
        } as unknown as DriftWallet;
        clientRef.current = await createDriftClient(connection, adapterWallet);
      }
      const snap = await fetchAccountSnapshot(clientRef.current, publicKey);
      setSnapshot(snap);
      if (snap.hasDriftAccount && snap.positions.length > 0) {
        setSelectedMarket(snap.positions[0].marketIndex);
        setStatus(
          `Live: ${snap.positions.length} open perp position(s) on Drift devnet — read on-chain, read-only.`,
        );
      } else if (snap.hasDriftAccount) {
        setStatus('Live: Drift devnet account found, but no open perp positions. Demo data shown below — open a position on Drift devnet to see your real risk.');
      } else {
        setStatus('No Drift devnet account for this wallet yet. Demo data shown below — open a position on Drift devnet to see your real risk.');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStatus('Could not read the Drift account — check the RPC and try again.');
    } finally {
      setLoading(false);
    }
  }, [publicKey, signTransaction, signAllTransactions, connection]);

  useEffect(() => {
    if (connected) refresh();
    else {
      setSnapshot(null);
      clientRef.current = null;
    }
  }, [connected, refresh]);

  // Auto-refresh real positions every 30s while connected.
  useEffect(() => {
    if (!connected) return;
    const t = setInterval(() => refresh(), 30000);
    return () => clearInterval(t);
  }, [connected, refresh]);

  const effective: AccountSnapshot | null = useMemo(() => {
    if (snapshot && snapshot.positions.length > 0) return snapshot;
    if (solPrice) return demoAccount(solPrice);
    return snapshot;
  }, [snapshot, solPrice]);

  const isLive = !!snapshot && snapshot.positions.length > 0;
  const position = effective?.positions.find((p) => p.marketIndex === selectedMarket)
    ?? effective?.positions[0];
  const liq = position && effective ? liquidationPrice(effective, position.marketIndex) : null;
  const dist = position ? distanceToLiquidationPct(position.currentPrice, liq) : null;
  const scenario = position && effective ? simulateClose(effective, position.marketIndex, fraction) : null;
  const health = effective ? healthRatio(effective) : null;
  const lev = effective ? leverage(effective) : null;

  const onExecute = async () => {
    if (!clientRef.current || !position || !isLive) return;
    setExecuting(true);
    setError(null);
    setTxSig(null);
    try {
      const res = await executeDeleverage(clientRef.current, position.marketIndex, fraction);
      setTxSig(res.signature);
      setStatus(`Deleverage executed on Drift devnet: closed ${Math.round(fraction * 100)}% of ${position.marketSymbol}.`);
      setPreApproved(false);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setExecuting(false);
    }
  };

  return (
    <div className="page">
      <header className="header">
        <div>
          <h1>PerpCopilot <span className="badge">DEVNET</span></h1>
          <p className="sub">
            Liquidation guard &amp; one-click deleverage for Solana perp traders.
            Reads your Drift positions on-chain (read-only) — it never moves funds
            unless you sign the order yourself.
          </p>
        </div>
        <div className="walletbox">
          <WalletMultiButton />
          <button className="btn ghost" onClick={refresh} disabled={!connected || loading}>
            {loading ? 'Reading…' : 'Refresh positions'}
          </button>
        </div>
      </header>

      <div className={`status ${isLive ? 'live' : 'demo'}`}>
        <strong>{isLive ? '● LIVE — real Drift devnet account' : '○ DEMO — synthetic position, live SOL price'}</strong>
        <span>{status}</span>
        {solPrice && <span>SOL mark ${solPrice.toFixed(2)} (Drift devnet oracle)</span>}
      </div>
      {error && <div className="error">Error: {error}</div>}

      {!effective || effective.positions.length === 0 ? (
        <section className="card">
          <h2>No positions to guard</h2>
          <p>
            Connect a wallet that has an open Drift perp position on devnet, or open one
            first — it takes two minutes and costs $0 in fake devnet funds:
          </p>
          <ol>
            <li><a href={DRIFT_DEVNET_APP} target="_blank" rel="noreferrer">Open Drift on devnet</a>, connect the same wallet, get devnet SOL from the faucet.</li>
            <li>Deposit collateral and open a small SOL-PERP position.</li>
            <li>Come back here and press Refresh positions.</li>
          </ol>
        </section>
      ) : (
        <>
          <section className="grid">
            <div className="card stat">
              <span>Health (collateral ÷ maintenance margin)</span>
              <strong className={health !== null && health < 1.5 ? 'danger' : health !== null && health < 3 ? 'warn' : 'ok'}>
                {health === null ? '—' : health === Infinity ? '∞ (no risk)' : health.toFixed(2) + '×'}
              </strong>
              <small>&lt; 1.0× = liquidatable. Higher is safer.</small>
            </div>
            <div className="card stat">
              <span>Effective leverage</span>
              <strong>{lev === null ? '—' : lev === Infinity ? '∞' : lev.toFixed(2) + '×'}</strong>
              <small>Total notional ÷ total collateral.</small>
            </div>
            <div className="card stat">
              <span>Liquidation price ({position?.marketSymbol})</span>
              <strong className={dist !== null && Math.abs(dist) < 10 ? 'danger' : dist !== null && Math.abs(dist) < 25 ? 'warn' : 'ok'}>
                {liq === null ? '— (no liq in range)' : '$' + liq.toFixed(2)}
              </strong>
              <small>
                {dist === null ? 'This market alone cannot liquidate the account.' : `${Math.abs(dist).toFixed(1)}% ${dist < 0 ? 'below' : 'above'} mark price`}
              </small>
            </div>
            <div className="card stat">
              <span>Total collateral</span>
              <strong>{effective ? formatUsd(effective.collateral + effective.positions.reduce((s, p) => s + (p.currentPrice - p.entryPrice) * p.baseAssetAmount, 0)) : '—'}</strong>
              <small>Deposits + unrealised PnL.</small>
            </div>
          </section>

          <section className="card">
            <h2>Your positions — Drift devnet</h2>
            <table>
              <thead>
                <tr><th>Market</th><th>Side</th><th>Size</th><th>Entry</th><th>Mark</th><th>PnL</th><th>Liq. price</th><th>Distance</th></tr>
              </thead>
              <tbody>
                {effective.positions.map((p) => {
                  const lp = liquidationPrice(effective, p.marketIndex);
                  const d = distanceToLiquidationPct(p.currentPrice, lp);
                  return (
                    <tr
                      key={p.marketIndex}
                      className={position?.marketIndex === p.marketIndex ? 'selected' : ''}
                      onClick={() => setSelectedMarket(p.marketIndex)}
                    >
                      <td>{p.marketSymbol}</td>
                      <td className={p.baseAssetAmount > 0 ? 'long' : 'short'}>
                        {p.baseAssetAmount > 0 ? 'LONG' : 'SHORT'}
                      </td>
                      <td>{Math.abs(p.baseAssetAmount).toFixed(4)}</td>
                      <td>${p.entryPrice.toFixed(2)}</td>
                      <td>${p.currentPrice.toFixed(2)}</td>
                      <td className={p.pnlUsd >= 0 ? 'long' : 'short'}>{formatUsd(p.pnlUsd)}</td>
                      <td>{lp === null ? '—' : '$' + lp.toFixed(2)}</td>
                      <td>{d === null ? '—' : d.toFixed(1) + '%'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {snapshot && snapshot.sdkLiquidationPrice.size > 0 && (
              <p className="fine">
                Cross-check — Drift SDK native liquidation price:{' '}
                {[...snapshot.sdkLiquidationPrice.entries()].map(([m, v]) => `market ${m}: $${v.toFixed(2)}`).join(', ')}
                . Our model (risk.ts) is an approximation using on-chain margin ratios; the SDK value is shown for comparison.
              </p>
            )}
          </section>

          {position && scenario && (
            <section className="card">
              <h2>Deleverage simulator — “close X% = liquidation price moves to Y”</h2>
              <div className="sim">
                <label>
                  Close <strong>{Math.round(fraction * 100)}%</strong> of {position.marketSymbol} ({Math.abs(position.baseAssetAmount).toFixed(4)} {position.marketSymbol.replace('-PERP', '')})
                </label>
                <input
                  type="range" min={0} max={100} step={5} value={Math.round(fraction * 100)}
                  onChange={(e) => setFraction(Number(e.target.value) / 100)}
                />
                <div className="presets">
                  {CLOSE_PRESETS.map((p) => (
                    <button key={p} className={fraction === p ? 'btn active' : 'btn'} onClick={() => setFraction(p)}>
                      Close {Math.round(p * 100)}%
                    </button>
                  ))}
                </div>
              </div>
              <table>
                <thead><tr><th></th><th>Now</th><th>After closing {Math.round(fraction * 100)}%</th></tr></thead>
                <tbody>
                  <tr><td>Liquidation price</td><td>{liq === null ? '—' : '$' + liq.toFixed(2)}</td><td><strong>{scenario.liquidationPriceAfter === null ? '— (position closed / no liq in range)' : '$' + scenario.liquidationPriceAfter.toFixed(2)}</strong></td></tr>
                  <tr><td>Health</td><td>{health === null ? '—' : health === Infinity ? '∞' : health.toFixed(2) + '×'}</td><td><strong>{scenario.healthAfter === Infinity ? '∞' : scenario.healthAfter.toFixed(2) + '×'}</strong></td></tr>
                  <tr><td>Leverage</td><td>{lev === null ? '—' : lev === Infinity ? '∞' : lev.toFixed(2) + '×'}</td><td><strong>{scenario.leverageAfter === Infinity ? '∞' : scenario.leverageAfter.toFixed(2) + '×'}</strong></td></tr>
                  <tr><td>Realised PnL from the closed slice</td><td>—</td><td><strong>{formatUsd(scenario.realisedPnl)}</strong></td></tr>
                  <tr><td>Remaining size</td><td>{Math.abs(position.baseAssetAmount).toFixed(4)}</td><td><strong>{Math.abs(scenario.remainingBase).toFixed(4)}</strong></td></tr>
                </tbody>
              </table>

              <div className="approve">
                <h3>Pre-approved instruction — one click, your signature</h3>
                <p>
                  PerpCopilot is a guard, not a custodian. It never holds your keys and never
                  trades on its own. When you tick the box below you pre-approve <em>this one
                  deleverage</em> — and nothing happens until you press Execute and sign the
                  transaction in your wallet. The order is a reduce-only market order on Drift
                  devnet, opposite to your position.
                </p>
                <code className="preview">
                  {isLive && effective
                    ? deleveragePreview(effective, position.marketIndex, fraction)
                    : `DEMO PREVIEW — ${position.marketSymbol}: close ${Math.round(fraction * 100)}% = reduce-only market order for ${Math.abs(position.baseAssetAmount * fraction).toFixed(4)} (opposite side). Connect a wallet with a real Drift devnet position to execute for real.`}
                </code>
                <label className="check">
                  <input type="checkbox" checked={preApproved} onChange={(e) => setPreApproved(e.target.checked)} disabled={!isLive} />
                  I pre-approve this deleverage ({Math.round(fraction * 100)}% of {position.marketSymbol}). I understand it executes only when I press Execute and sign in my wallet.
                </label>
                <button
                  className="btn primary"
                  disabled={!isLive || !preApproved || executing}
                  onClick={onExecute}
                >
                  {executing ? 'Executing…' : `Execute deleverage — close ${Math.round(fraction * 100)}%`}
                </button>
                {!isLive && (
                  <p className="fine">
                    Execute is disabled in demo mode. To run it for real:{' '}
                    <a href={DRIFT_DEVNET_APP} target="_blank" rel="noreferrer">open a SOL-PERP position on Drift devnet</a>{' '}
                    with this wallet, then refresh.
                  </p>
                )}
                {txSig && (
                  <p className="success">
                    ✅ Executed on devnet:{' '}
                    <a href={`https://solscan.io/tx/${txSig}?cluster=devnet`} target="_blank" rel="noreferrer">{txSig}</a>
                  </p>
                )}
              </div>
            </section>
          )}
        </>
      )}

      <footer className="card fine">
        <h3>How it works (for judges)</h3>
        <ul>
          <li><strong>Read-only first:</strong> positions, collateral, entry prices and margin ratios are read from the Drift program on Solana devnet via the public RPC. No key ever leaves your wallet.</li>
          <li><strong>Liquidation math:</strong> an account is liquidatable when total collateral ≤ maintenance margin. We solve for the price where the two meet (bisection over the live mark price), using each market's on-chain <code>marginRatioMaintenance</code>. Formula + unit tests: <code>src/lib/risk.ts</code>, <code>tests/</code>.</li>
          <li><strong>One wedge:</strong> we do not build another perp DEX. We guard the positions traders already have — the moment every perp trader has lived through.</li>
          <li><strong>Built during this hackathon (6–9 Dec 2026)</strong> for the Solana Perps &amp; Prediction Markets Hackathon. Repo: <a href="https://github.com/jr11ikhsan/perpcopilot" target="_blank" rel="noreferrer">github.com/jr11ikhsan/perpcopilot</a>.</li>
        </ul>
      </footer>
    </div>
  );
}
