import * as web3 from '@solana/web3.js';
import fs from 'node:fs';
const idl = JSON.parse(fs.readFileSync('./node_modules/@drift-labs/sdk/lib/node/idl/drift.json', 'utf8'));
const types = new Map(idl.types.map(t => [t.name, t.type]));
const connection = new web3.Connection('https://api.devnet.solana.com', 'confirmed');
const PROGRAM = new web3.PublicKey('dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6a6eWn5DH');
import * as sdk from '@drift-labs/sdk';
const mkt = sdk.getPerpMarketPublicKeySync(PROGRAM, 0);
console.log('market 0 PDA:', mkt.toBase58());
const info = await connection.getAccountInfo(mkt);
if (!info) { console.log('NO ACCOUNT'); process.exit(1); }
const buf = info.data;
console.log('data len:', buf.length);
let off = 8; // discriminator
function readU(n) { const v = n === 1 ? buf.readUInt8(off) : n === 2 ? buf.readUInt16LE(off) : n === 4 ? buf.readUInt32LE(off) : Number(buf.readBigUInt64LE(off)); off += n; return v; }
function readI(n) { const v = n === 2 ? buf.readInt16LE(off) : n === 8 ? Number(buf.readBigInt64LE(off)) : null; off += n; return v; }
function readType(t, name) {
  if (typeof t === 'string') {
    switch (t) {
      case 'u8': return readU(1); case 'u16': return readU(2); case 'u32': return readU(4);
      case 'u64': return readU(8); case 'i16': return readI(2); case 'i64': return readI(8);
      case 'i128': case 'u128': { const v = buf.readBigUInt64LE(off); off += 16; return `i128lo=${v}`; }
      case 'bool': return readU(1) !== 0; case 'publicKey': { const v = new web3.PublicKey(buf.subarray(off, off + 32)).toBase58(); off += 32; return v; }
      default: throw new Error('prim? ' + t);
    }
  }
  if (t.array) { const [inner, len] = t.array; const arr = []; for (let i = 0; i < len; i++) arr.push(readType(inner, name)); return arr; }
  if (t.option) { const some = readU(1); return some ? readType(t.option, name) : null; }
  if (t.vec) { const len = readU(4); const arr = []; for (let i = 0; i < len; i++) arr.push(readType(t.vec, name)); return arr; }
  if (t.defined) {
    const def = types.get(t.defined.name);
    if (def.kind === 'enum') {
      const disc = readU(1);
      const variants = def.variants;
      if (disc >= variants.length) throw new Error(`ENUM OUT OF RANGE at ${name}: discriminant ${disc}, only ${variants.length} variants (${variants.map(v=>v.name).join(',')})`);
      const variant = variants[disc];
      let fields = null;
      if (variant.fields) { fields = variant.fields.map(f => readType(f.type, `${name}.${variant.name}`)); }
      console.log(`  enum ${name} = ${variant.name} (disc ${disc}) @off ${off}`);
      return variant.name;
    }
    if (def.kind === 'struct') {
      const out = {};
      for (const f of def.fields) out[f.name] = readType(f.type, `${name}.${f.name}`);
      return out;
    }
    throw new Error('kind? ' + def.kind);
  }
  throw new Error('type? ' + JSON.stringify(t));
}
try {
  const pm = types.get('PerpMarket');
  // walk only up to interesting enums: pubkey, amm (big), then scalars — but print enum hits inside amm too
  for (const f of pm.fields) {
    const start = off;
    const val = readType(f.type, f.name);
    if (f.type.defined || (typeof f.type === 'object' && f.type.defined)) {
      // struct: logged inside
    } else if (typeof f.type === 'string' && ['u32','u16','u64','i64'].includes(f.type)) {
      if (['margin_ratio_maintenance','margin_ratio_initial','market_index','status','contract_type','contract_tier'].includes(f.name)) console.log(`  ${f.name} = ${val} @${start}`);
    }
    if (f.name === 'name') console.log('  name =', Buffer.from(val).toString().replace(/\0/g, ''));
  }
  console.log('DECODE OK, final offset:', off, 'len:', buf.length);
} catch (e) {
  console.log('DECODE FAILED at offset', off, ':', e.message);
}
