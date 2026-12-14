/* Pinkus · QR-Code-Erzeuger (ISO/IEC 18004, Byte-Modus, Fehlerkorrektur L oder M, Version 1–40).
   Eigenständig, ohne Bibliothek: Belege und E-Bons dürfen nicht an fremdem Code hängen.
   Aufbau nach dem bekannten Referenzverfahren (Funktionsmuster, Reed-Solomon über GF(256), Masken mit Strafpunkten).
   Läuft im Browser (window.PinkusQR) und in Node (require) für die Tests. */
(function(root, factory){
  const api = factory();
  if(typeof module === 'object' && module.exports) module.exports = api;
  else root.PinkusQR = api;
})(typeof self !== 'undefined' ? self : this, function(){
'use strict';

// Index = Version (0 unbenutzt)
const ECC_PER_BLOCK = {
  L:[-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  M:[-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
};
const NUM_BLOCKS = {
  L:[-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  M:[-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
};
const FORMAT_BITS = {L:1, M:0};

function rawDataModules(ver){
  let r = (16 * ver + 128) * ver + 64;
  if(ver >= 2){
    const na = Math.floor(ver / 7) + 2;
    r -= (25 * na - 10) * na - 55;
    if(ver >= 7) r -= 36;
  }
  return r;
}
const dataCodewords = (ver, ecl) => Math.floor(rawDataModules(ver) / 8) - ECC_PER_BLOCK[ecl][ver] * NUM_BLOCKS[ecl][ver];

function alignmentPositions(ver){
  if(ver === 1) return [];
  const size = ver * 4 + 17, na = Math.floor(ver / 7) + 2;
  const step = Math.floor((ver * 8 + na * 3 + 5) / (na * 4 - 4)) * 2;
  const out = [6];
  for(let pos = size - 7; out.length < na; pos -= step) out.splice(1, 0, pos);
  return out;
}

// GF(256) mit Polynom 0x11D
function gfMul(x, y){
  let z = 0;
  for(let i = 7; i >= 0; i--){ z = (z << 1) ^ ((z >>> 7) * 0x11D); z ^= ((y >>> i) & 1) * x; }
  return z;
}
function rsDivisor(degree){
  const r = new Array(degree).fill(0); r[degree - 1] = 1;
  let root = 1;
  for(let i = 0; i < degree; i++){
    for(let j = 0; j < r.length; j++){ r[j] = gfMul(r[j], root); if(j + 1 < r.length) r[j] ^= r[j + 1]; }
    root = gfMul(root, 0x02);
  }
  return r;
}
function rsRemainder(data, div){
  const r = div.map(() => 0);
  for(const b of data){
    const f = b ^ r.shift(); r.push(0);
    div.forEach((c, i) => { r[i] ^= gfMul(c, f); });
  }
  return r;
}

function utf8(str){
  if(typeof TextEncoder !== 'undefined') return Array.from(new TextEncoder().encode(str));
  return Array.from(Buffer.from(str, 'utf8'));
}

// Daten → Codewörter (Byte-Modus) für eine Version
function encodeData(bytes, ver, ecl){
  const bits = [];
  const put = (val, len) => { for(let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  put(0b0100, 4);
  put(bytes.length, ver <= 9 ? 8 : 16);
  bytes.forEach(b => put(b, 8));
  const cap = dataCodewords(ver, ecl) * 8;
  put(0, Math.min(4, cap - bits.length));
  put(0, (8 - bits.length % 8) % 8);
  for(let pad = 0xEC; bits.length < cap; pad ^= 0xEC ^ 0x11) put(pad, 8);
  const out = [];
  for(let i = 0; i < bits.length; i += 8){ let b = 0; for(let j = 0; j < 8; j++) b = (b << 1) | bits[i + j]; out.push(b); }
  return out;
}
function addEcc(data, ver, ecl){
  const nb = NUM_BLOCKS[ecl][ver], eccLen = ECC_PER_BLOCK[ecl][ver];
  const raw = Math.floor(rawDataModules(ver) / 8);
  const nShort = nb - raw % nb, shortLen = Math.floor(raw / nb);
  const div = rsDivisor(eccLen), blocks = [];
  for(let i = 0, k = 0; i < nb; i++){
    const dat = data.slice(k, k + shortLen - eccLen + (i < nShort ? 0 : 1));
    k += dat.length;
    const ecc = rsRemainder(dat, div);
    if(i < nShort) dat.push(0);
    blocks.push(dat.concat(ecc));
  }
  const out = [];
  for(let i = 0; i < blocks[0].length; i++)
    blocks.forEach((b, j) => { if(i !== shortLen - eccLen || j >= nShort) out.push(b[i]); });
  return out;
}

function build(codewords, ver, ecl, mask){
  const size = ver * 4 + 17;
  const m = Array.from({length:size}, () => new Array(size).fill(false));
  const fn = Array.from({length:size}, () => new Array(size).fill(false));
  const set = (x, y, d) => { m[y][x] = d; fn[y][x] = true; };
  for(let i = 0; i < size; i++){ set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  const finder = (cx, cy) => {
    for(let dy = -4; dy <= 4; dy++) for(let dx = -4; dx <= 4; dx++){
      const x = cx + dx, y = cy + dy, d = Math.max(Math.abs(dx), Math.abs(dy));
      if(x >= 0 && x < size && y >= 0 && y < size) set(x, y, d !== 2 && d !== 4);
    }
  };
  finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
  const al = alignmentPositions(ver), n = al.length;
  for(let i = 0; i < n; i++) for(let j = 0; j < n; j++){
    if((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0)) continue;
    for(let dy = -2; dy <= 2; dy++) for(let dx = -2; dx <= 2; dx++) set(al[i] + dx, al[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
  const drawFormat = mk => {
    const data = FORMAT_BITS[ecl] << 3 | mk;
    let rem = data;
    for(let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits = (data << 10 | rem) ^ 0x5412, b = i => ((bits >>> i) & 1) !== 0;
    for(let i = 0; i <= 5; i++) set(8, i, b(i));
    set(8, 7, b(6)); set(8, 8, b(7)); set(7, 8, b(8));
    for(let i = 9; i < 15; i++) set(14 - i, 8, b(i));
    for(let i = 0; i < 8; i++) set(size - 1 - i, 8, b(i));
    for(let i = 8; i < 15; i++) set(8, size - 15 + i, b(i));
    set(8, size - 8, true);
  };
  drawFormat(0);
  if(ver >= 7){
    let rem = ver;
    for(let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
    const bits = ver << 12 | rem;
    for(let i = 0; i < 18; i++){
      const bit = ((bits >>> i) & 1) !== 0, a = size - 11 + i % 3, bb = Math.floor(i / 3);
      set(a, bb, bit); set(bb, a, bit);
    }
  }
  // Daten im Zickzack von unten rechts
  let i = 0;
  for(let right = size - 1; right >= 1; right -= 2){
    if(right === 6) right = 5;
    for(let v = 0; v < size; v++) for(let j = 0; j < 2; j++){
      const x = right - j, up = ((right + 1) & 2) === 0, y = up ? size - 1 - v : v;
      if(!fn[y][x] && i < codewords.length * 8){ m[y][x] = ((codewords[i >>> 3] >>> (7 - (i & 7))) & 1) !== 0; i++; }
    }
  }
  const masked = mk => {
    const out = m.map(r => r.slice());
    for(let y = 0; y < size; y++) for(let x = 0; x < size; x++){
      if(fn[y][x]) continue;
      let inv;
      switch(mk){
        case 0: inv = (x + y) % 2 === 0; break;
        case 1: inv = y % 2 === 0; break;
        case 2: inv = x % 3 === 0; break;
        case 3: inv = (x + y) % 3 === 0; break;
        case 4: inv = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; break;
        case 5: inv = x * y % 2 + x * y % 3 === 0; break;
        case 6: inv = (x * y % 2 + x * y % 3) % 2 === 0; break;
        default: inv = ((x + y) % 2 + x * y % 3) % 2 === 0;
      }
      if(inv) out[y][x] = !out[y][x];
    }
    return out;
  };
  const withFormat = (grid, mk) => { // Formatbits in eine Kopie schreiben
    const save = m.map(r => r.slice());
    m.forEach((r, y) => r.forEach((_, x) => { m[y][x] = grid[y][x]; }));
    drawFormat(mk);
    const res = m.map(r => r.slice());
    m.forEach((r, y) => r.forEach((_, x) => { m[y][x] = save[y][x]; }));
    return res;
  };
  let best = null, bestPen = Infinity, bestMask = 0;
  for(let mk = 0; mk < 8; mk++){
    if(mask != null && mk !== mask) continue;
    const g = withFormat(masked(mk), mk), p = penalty(g);
    if(p < bestPen){ bestPen = p; best = g; bestMask = mk; }
  }
  return {size, modules:best, mask:bestMask, version:ver, ecl, isFunction:fn};
}

// Strafpunkte (Regeln 1, 2 und 4 der Norm; Regel 3 nur vereinfacht): wählt die am besten lesbare Maske
function penalty(g){
  const n = g.length;
  let p = 0;
  for(let pass = 0; pass < 2; pass++) for(let a = 0; a < n; a++){
    let run = 1;
    for(let b = 1; b < n; b++){
      const cur = pass ? g[b][a] : g[a][b], prev = pass ? g[b - 1][a] : g[a][b - 1];
      if(cur === prev){ run++; if(run === 5) p += 3; else if(run > 5) p++; } else run = 1;
    }
  }
  for(let y = 0; y < n - 1; y++) for(let x = 0; x < n - 1; x++){
    const c = g[y][x];
    if(c === g[y][x + 1] && c === g[y + 1][x] && c === g[y + 1][x + 1]) p += 3;
  }
  const pat = [true, false, true, true, true, false, true];
  for(let y = 0; y < n; y++) for(let x = 0; x + 7 <= n; x++){
    if(pat.every((v, k) => g[y][x + k] === v)) p += 40;
    if(pat.every((v, k) => g[x + k][y] === v)) p += 40;
  }
  let dark = 0; g.forEach(r => r.forEach(c => { if(c) dark++; }));
  p += Math.floor(Math.abs(dark * 20 - n * n * 10) / (n * n)) * 10;
  return p;
}

// Text → QR-Code. ecl: 'M' (Standard, robuster) oder 'L' (mehr Platz). Kleinste passende Version.
function encode(text, ecl, opts){
  ecl = ecl === 'L' ? 'L' : 'M';
  const bytes = utf8(String(text));
  for(let ver = (opts && opts.minVersion) || 1; ver <= 40; ver++){
    const head = 4 + (ver <= 9 ? 8 : 16);
    if(head + bytes.length * 8 <= dataCodewords(ver, ecl) * 8){
      return build(addEcc(encodeData(bytes, ver, ecl), ver, ecl), ver, ecl, opts && opts.mask);
    }
  }
  throw new Error('Text zu lang für einen QR-Code');
}

// Als SVG (mit Ruhezone von 4 Modulen)
function toSVG(qr, opts){
  const q = 4, n = qr.size + q * 2, o = opts || {};
  let d = '';
  qr.modules.forEach((row, y) => {
    let x = 0;
    while(x < qr.size){
      if(!row[x]){ x++; continue; }
      let w = 1; while(x + w < qr.size && row[x + w]) w++;
      d += `M${x + q} ${y + q}h${w}v1h-${w}z`;
      x += w;
    }
  });
  return `<svg class="${o.cls || 'qr'}" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges" role="img" aria-label="${o.label || 'QR-Code'}">`
    + `<rect width="${n}" height="${n}" fill="${o.light || '#fff'}"/><path d="${d}" fill="${o.dark || '#000'}"/></svg>`;
}

return {encode, toSVG, _internal:{rsDivisor, rsRemainder, gfMul, dataCodewords, alignmentPositions, rawDataModules, ECC_PER_BLOCK, NUM_BLOCKS}};
});
