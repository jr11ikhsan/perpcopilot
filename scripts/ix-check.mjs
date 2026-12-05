import * as sdk from '@drift-labs/sdk';
import * as web3 from '@solana/web3.js';
const { DriftClient, Wallet, OrderType, PositionDirection, BASE_PRECISION, buildPlacePerpOrderInstruction } = sdk;
const connection = new web3.Connection('https://api.devnet.solana.com', 'confirmed');
const kp = web3.Keypair.fromSecretKey(Uint8Array.from(JSON.parse((await import('node:fs')).readFileSync('/tmp/perpcopilot-proof-keypair.json','utf8'))));
console.log('wallet:', kp.publicKey.toBase58());
const client = new DriftClient({ connection, wallet: new Wallet(kp), env: 'devnet' });
await client.subscribe();
console.log('subscribed; SOL-PERP market loaded:', !!client.getPerpMarketAccount(0));
const oracle = client.getOracleDataForPerpMarket(0);
console.log('SOL oracle price (devnet, PRICE_PRECISION 1e6):', (Number(oracle.price.toString())/1e6).toFixed(2));
// Build the EXACT reduce-only deleverage instruction the UI would send for a 0.05 SOL close:
const ix = await buildPlacePerpOrderInstruction({
  driftClient: client, user: kp.publicKey,
  orderType: OrderType.MARKET, marketIndex: 0, marketType: sdk.MarketType.PERP,
  direction: PositionDirection.SHORT, baseAssetAmount: new sdk.BN(0.05 * BASE_PRECISION),
  reduceOnly: true,
});
console.log('instruction built OK:', ix.programId.toBase58(), 'keys:', ix.keys.length, 'data bytes:', ix.data.length);
const tx = new web3.Transaction().add(ix);
tx.feePayer = kp.publicKey;
tx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
console.log('tx serializes OK, bytes:', tx.serialize({ requireAllSignatures: false }).length);
const sim = await connection.simulateTransaction(tx, { sigVerify: false });
console.log('simulate err (expected: no Drift user account / no funds):', JSON.stringify(sim.value.err));
await client.unsubscribe();
