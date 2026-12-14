// Tests für den QR-Erzeuger (js/qr.js): Prüfwerte aus der Norm ISO/IEC 18004 und ein unabhängiger Leser,
// der die erzeugten Codes wie ein Scanner zurückliest (Formatbits, Entmaskieren, Reed-Solomon, Byte-Modus).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const QR = require('../js/qr.js');
const {gfMul, rsDivisor, rsRemainder, dataCodewords, ECC_PER_BLOCK, NUM_BLOCKS, rawDataModules} = QR._internal;

// ---------- Prüfwerte aus der Norm ----------
test('Generatorpolynom Grad 7 entspricht der Norm (α^87, α^229, α^146, α^149, α^238, α^102, α^21)', () => {
  const exp = []; let x = 1; for(let i = 0; i < 255; i++){ exp.push(x); x = gfMul(x, 2); }
  assert.deepEqual(rsDivisor(7), [87, 229, 146, 149, 238, 102, 21].map(e => exp[e]));
});

test('Byte-Kapazitäten entsprechen der Norm', () => {
  const cap = (v, e) => Math.floor((dataCodewords(v, e) * 8 - 4 - (v <= 9 ? 8 : 16)) / 8);
  assert.equal(cap(1, 'M'), 14);
  assert.equal(cap(2, 'M'), 26);
  assert.equal(cap(5, 'M'), 84);
  assert.equal(cap(10, 'M'), 213);
  assert.equal(cap(10, 'L'), 271);
  assert.equal(cap(25, 'L'), 1273);
  assert.equal(cap(40, 'L'), 2953);
  assert.equal(cap(40, 'M'), 2331);
});

// Formatbits laut Normtabelle (ECC-Stufe, Maske 0–7)
const FORMAT = {M:[0x5412, 0x5125, 0x5E7C, 0x5B4B, 0x45F9, 0x40CE, 0x4F97, 0x4AA0], L:[0x77C4, 0x72F3, 0x7DAA, 0x789D, 0x662F, 0x6318, 0x6C41, 0x6976]};
const VERSION_INFO = {7:0x07C94, 8:0x085BC, 10:0x0A4D3, 20:0x149A6, 40:0x28C69};

// ---------- unabhängiger Leser ----------
function readFormat(g){
  const n = g.length;
  let bits = 0;
  // Kopie 1 um den Finder oben links, Bit 14 zuerst gelesen wie in der Norm (Zeile 8 von links, dann Spalte 8 nach oben)
  const seq = [];
  for(let x = 0; x <= 5; x++) seq.push(g[8][x]);
  seq.push(g[8][7], g[8][8], g[7][8]);
  for(let y = 5; y >= 0; y--) seq.push(g[y][8]);
  seq.forEach(b => { bits = (bits << 1) | (b ? 1 : 0); });
  // Kopie 2 (rechts oben / links unten)
  let bits2 = 0; const seq2 = [];
  for(let y = n - 1; y >= n - 7; y--) seq2.push(g[y][8]);
  for(let x = n - 8; x < n; x++) seq2.push(g[8][x]);
  seq2.forEach(b => { bits2 = (bits2 << 1) | (b ? 1 : 0); });
  return [bits, bits2];
}
function functionMap(ver){
  const n = ver * 4 + 17, f = Array.from({length:n}, () => new Array(n).fill(false));
  const box = (x0, y0, w, h) => { for(let y = y0; y < y0 + h; y++) for(let x = x0; x < x0 + w; x++) if(x >= 0 && y >= 0 && x < n && y < n) f[y][x] = true; };
  box(0, 0, 9, 9); box(n - 8, 0, 8, 9); box(0, n - 8, 9, 8);        // Finder + Trennlinie + Formatbereich
  for(let i = 0; i < n; i++){ f[6][i] = true; f[i][6] = true; }     // Taktlinien
  if(ver >= 2){                                                      // Ausrichtungsmuster laut Normtabelle (Auszug)
    const TABLE = {2:[6, 18], 3:[6, 22], 4:[6, 26], 5:[6, 30], 6:[6, 34], 8:[6, 24, 42], 9:[6, 26, 46], 7:[6, 22, 38], 10:[6, 28, 50], 14:[6, 26, 46, 66], 20:[6, 34, 62, 90], 25:[6, 32, 58, 84, 110], 32:[6, 34, 60, 86, 112, 138], 40:[6, 30, 58, 86, 114, 142, 170]};
    const pos = TABLE[ver]; if(!pos) throw new Error('Version im Testleser nicht hinterlegt: ' + ver);
    const L = pos.length - 1; // nur die drei Ecken mit Findern entfallen
    pos.forEach((a, i) => pos.forEach((b, j) => { if(!((i === 0 && j === 0) || (i === 0 && j === L) || (i === L && j === 0))) box(a - 2, b - 2, 5, 5); }));
  }
  if(ver >= 7){ box(n - 11, 0, 3, 6); box(0, n - 11, 6, 3); }
  return f;
}
function maskBit(mk, x, y){
  return [(x + y) % 2 === 0, y % 2 === 0, x % 3 === 0, (x + y) % 3 === 0, (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
    x * y % 2 + x * y % 3 === 0, (x * y % 2 + x * y % 3) % 2 === 0, ((x + y) % 2 + x * y % 3) % 2 === 0][mk];
}
function read(qr){
  const g = qr.modules, n = g.length, ver = (n - 17) / 4;
  const [f1, f2] = readFormat(g);
  assert.equal(f1, f2, 'beide Formatkopien gleich');
  let ecl = null, mask = null;
  for(const e of ['L', 'M']) FORMAT[e].forEach((v, m) => { if(v === f1){ ecl = e; mask = m; } });
  assert.ok(ecl, 'Formatbits gültig: ' + f1.toString(16));
  if(ver >= 7){
    let v = 0; for(let i = 17; i >= 0; i--) v = (v << 1) | (g[Math.floor(i / 3)][n - 11 + i % 3] ? 1 : 0);
    if(VERSION_INFO[ver]) assert.equal(v, VERSION_INFO[ver], 'Versionsbits laut Norm');
  }
  assert.equal(g[n - 8][8], true, 'dunkles Modul');
  const fm = functionMap(ver), bits = [];
  for(let right = n - 1; right >= 1; right -= 2){
    if(right === 6) right = 5;
    for(let v = 0; v < n; v++) for(let j = 0; j < 2; j++){
      const x = right - j, y = ((right + 1) & 2) === 0 ? n - 1 - v : v;
      if(!fm[y][x]) bits.push(g[y][x] !== maskBit(mask, x, y) ? 1 : 0);
    }
  }
  const raw = Math.floor(rawDataModules(ver) / 8), cw = [];
  for(let i = 0; i < raw; i++){ let b = 0; for(let k = 0; k < 8; k++) b = (b << 1) | bits[i * 8 + k]; cw.push(b); }
  // Blöcke zurückverteilen und Reed-Solomon prüfen
  const nb = NUM_BLOCKS[ecl][ver], ecc = ECC_PER_BLOCK[ecl][ver], nShort = nb - raw % nb, shortData = Math.floor(raw / nb) - ecc;
  const blocks = Array.from({length:nb}, (_, i) => ({d:[], e:[], len: shortData + (i < nShort ? 0 : 1)}));
  let k = 0;
  for(let i = 0; i < shortData + 1; i++) blocks.forEach(b => { if(i < b.len) b.d.push(cw[k++]); });
  for(let i = 0; i < ecc; i++) blocks.forEach(b => b.e.push(cw[k++]));
  const div = rsDivisor(ecc);
  blocks.forEach((b, i) => assert.deepEqual(rsRemainder(b.d, div), b.e, 'Reed-Solomon Block ' + i + ' Version ' + ver + ecl));
  const data = blocks.flatMap(b => b.d);
  // Byte-Modus lesen
  let pos = 0; const take = len => { let v = 0; for(let i = 0; i < len; i++){ v = (v << 1) | ((data[pos >> 3] >> (7 - (pos & 7))) & 1); pos++; } return v; };
  assert.equal(take(4), 4, 'Byte-Modus');
  const len = take(ver <= 9 ? 8 : 16), out = [];
  for(let i = 0; i < len; i++) out.push(take(8));
  return {text: Buffer.from(out).toString('utf8'), ecl, mask, ver};
}

test('Kurzer Text: Version 1, wird korrekt zurückgelesen', () => {
  const q = QR.encode('Pinkus', 'M');
  assert.equal(q.version, 1);
  assert.equal(q.size, 21);
  assert.equal(read(q).text, 'Pinkus');
});

test('Alle acht Masken lesbar', () => {
  for(let mk = 0; mk < 8; mk++){
    const r = read(QR.encode('https://pinkus.vercel.app/bon.html#abc', 'M', {mask:mk}));
    assert.equal(r.mask, mk);
    assert.equal(r.text, 'https://pinkus.vercel.app/bon.html#abc');
  }
});

test('Umlaute (UTF-8) und viele Versionen mit mehreren Blöcken, auch randvoll', () => {
  const cap = (v, e) => Math.floor((dataCodewords(v, e) * 8 - 4 - (v <= 9 ? 8 : 16)) / 8);
  for(const ver of [2, 5, 7, 10, 14, 20, 25, 32, 40]) for(const ecl of ['L', 'M']){
    const short = 'Käse · Grüner Tee';
    const q1 = QR.encode(short, ecl, {minVersion:ver, mask:2});
    assert.equal(q1.version, ver);
    assert.equal(read(q1).text, short, `Version ${ver}-${ecl} kurz`);
    const full = 'ä'.repeat(Math.floor(cap(ver, ecl) / 2)) + (cap(ver, ecl) % 2 ? 'x' : '');
    const q2 = QR.encode(full, ecl, {mask:5});
    assert.equal(q2.version, ver, `randvoll ${ver}-${ecl}`);
    assert.equal(read(q2).text, full, `Version ${ver}-${ecl} randvoll`);
  }
});

test('Zu langer Text wird abgelehnt', () => {
  assert.throws(() => QR.encode('x'.repeat(3000), 'L'));
});

test('SVG enthält Ruhezone und nur Pfad-Daten', () => {
  const svg = QR.toSVG(QR.encode('Pinkus', 'M'));
  assert.match(svg, /viewBox="0 0 29 29"/);
  assert.ok(!svg.includes('<script'));
});
