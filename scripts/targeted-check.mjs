import * as sdk from '@drift-labs/sdk';
import * as web3 from '@solana/web3.js';
const connection = new web3.Connection('https://api.devnet.solana.com', 'confirmed');
const kp = web3.Keypair.generate();
const client = new sdk.DriftClient({
  connection, wallet: new sdk.Wallet(kp), env: 'devnet',
  perpMarketIndexes: [0], spotMarketIndexes: [0, 1],
  accountSubscription: { type: 'polling', accountLoader: new sdk.BulkAccountLoader(connection, 'confirmed', 1000) },
});
console.log('subscribing (targeted polling: SOL-PERP only, no findAll)...');
const t0 = Date.now();
const ok = await client.subscribe();
console.log('subscribe returned:', ok, 'in', ((Date.now()-t0)/1000).toFixed(1), 's');
const m = client.getPerpMarketAccount(0);
console.log('market 0:', m ? `name=${Buffer.from(m.name).toString().replace(/\0/g,'')} mmr=${m.marginRatioMaintenance} oracle=${m.amm.oracle.toBase58()} oracleSource=${JSON.stringify(m.amm.oracleSource)}` : 'MISSING');
try {
  const o = client.getOracleDataForPerpMarket(0);
  console.log('SOL oracle price:', (Number(o.price.toString())/1e6).toFixed(2), 'slot', o.slot.toString());
} catch (e) { console.log('oracle read failed:', String(e).slice(0,200)); }
await client.unsubscribe();
console.log('DONE');
