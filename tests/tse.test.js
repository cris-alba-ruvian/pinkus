// Tests für die TSE-Simulation (js/tse.js) und die TSE-/E-Bon-Daten im Kern
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const TSE = require('../js/tse.js');
const C = require('../js/core.js');
const QR = require('../js/qr.js');

const memStore = () => { let v = null; return {get: async () => v && JSON.parse(JSON.stringify(v)), set: async o => { v = JSON.parse(JSON.stringify(o)); }, peek: () => v}; };

test('Signatur ist echt (ECDSA P-256) und lässt sich prüfen', async () => {
  const tse = TSE.createSim(memStore());
  const t = await tse.sign({processType:'Kassenbeleg-V1', processData:'Beleg^3.50_0.00_0.00_0.00_0.00^3.50:Bar', start:Date.now()});
  assert.equal(t.algorithm, 'ecdsa-plain-SHA256');
  assert.equal(Buffer.from(t.signature, 'base64').length, 64);
  assert.equal(Buffer.from(t.publicKey, 'base64').length, 65);
  assert.equal(t.serial.length, 64);
  assert.equal(await TSE.verify(t), true);
  assert.equal(await TSE.verify({...t, processData:'Beleg^9.99_0.00_0.00_0.00_0.00^9.99:Bar'}), false, 'Manipulation fällt auf');
  assert.equal(await TSE.verify({...t, sigCounter:t.sigCounter + 2}), false);
});

test('Zähler laufen lückenlos weiter, auch nach Neustart und bei gleichzeitigen Aufrufen', async () => {
  const store = memStore();
  const a = TSE.createSim(store);
  const res = await Promise.all([1, 2, 3, 4, 5].map(i => a.sign({processType:'Kassenbeleg-V1', processData:'x' + i})));
  assert.deepEqual(res.map(t => t.txNr), [1, 2, 3, 4, 5]);
  assert.deepEqual(res.map(t => t.sigCounter), [2, 4, 6, 8, 10]);
  const b = TSE.createSim(store); // „Neustart“: gleicher Speicher, gleicher Schlüssel
  const t = await b.sign({processType:'Kassenbeleg-V1', processData:'y'});
  assert.equal(t.txNr, 6);
  assert.equal(t.serial, res[0].serial);
});

test('Simulierter Ausfall wirft, ohne den Zähler zu verbrauchen', async () => {
  let down = true;
  const tse = TSE.createSim(memStore(), {fail: () => down});
  await assert.rejects(tse.sign({processType:'Kassenbeleg-V1', processData:'x'}), e => e.tseDown === true);
  down = false;
  assert.equal((await tse.sign({processType:'Kassenbeleg-V1', processData:'x'})).txNr, 1);
});

test('Zeitlimit: hängende TSE gilt als ausgefallen', async () => {
  await assert.rejects(TSE.withTimeout(new Promise(() => {}), 30), e => e.tseDown === true);
});

test('Vorgangsdaten nach DSFinV-K: Steuersätze, Bar/Unbar, Storno, Sachbezug', () => {
  const r = {lines:[{qty:2, price:350, vat:19}, {qty:1, price:250, vat:7}], total:950, pay:'bar'};
  assert.equal(C.tseProcess(r).processData, 'Beleg^7.00_2.50_0.00_0.00_0.00^9.50:Bar');
  assert.equal(C.tseProcess({...r, pay:'karte'}).processData, 'Beleg^7.00_2.50_0.00_0.00_0.00^9.50:Unbar');
  const st = {lines:[{qty:-2, price:350, vat:19}], total:-700, pay:'karte'};
  assert.equal(C.tseProcess(st).processData, 'Beleg^-7.00_0.00_0.00_0.00_0.00^-7.00:Unbar');
  assert.equal(C.tseProcess({...r, pay:'kuenstler'}).processData, 'AVSachbezug^7.00_2.50_0.00_0.00_0.00^');
});

// Hilfen für Ereignisse
let clock = 1765738800000, idn = 0;
const ev = (type, dev, data) => ({id:'t' + String(++idn).padStart(6, '0'), type, dev, user:'Test', ts:++clock, src:'test', seq:null, data});
const saleEv = () => ev('sale', 'wn1', {n:1001, drawer:'whynot', pay:'karte', kind:'sale', total:350, lines:[{pid:'pils03', name:'Pils 0,3', variant:null, qty:1, price:350, vat:19}]});

test('Signatur-Ereignis hängt am richtigen Beleg; doppelt gesendet zählt nur das erste', async () => {
  const s = saleEv();
  const t = await TSE.createSim(memStore()).sign({...C.tseProcess(s.data), start:s.ts});
  const S = C.reduce([s, ev('tse', 'wn1', {ev:s.id, ...t}), ev('tse', 'wn1', {ev:s.id, failed:true, reason:'x'})]);
  assert.equal(S.receipts[0].tse.txNr, 1);
  assert.equal(S.tseFailed, 0);
  assert.equal(await TSE.verify(S.receipts[0].tse), true);
});

test('Ausfall wird am Beleg vermerkt und gezählt', () => {
  const s = saleEv();
  const S = C.reduce([s, ev('tse', 'wn1', {ev:s.id, failed:true, reason:'TSE nicht erreichbar'})]);
  assert.equal(S.receipts[0].tse.failed, true);
  assert.equal(S.tseFailed, 1);
  assert.equal(C.tseQrData(S.receipts[0]), null);
});

test('QR-Inhalt des Belegs: 12 Felder in der vorgeschriebenen Reihenfolge, als QR-Code lesbar', async () => {
  const s = saleEv();
  const t = await TSE.createSim(memStore()).sign({...C.tseProcess(s.data), start:s.ts});
  const S = C.reduce([s, ev('tse', 'wn1', {ev:s.id, ...t})]);
  const q = C.tseQrData(S.receipts[0]);
  const f = q.split(';');
  assert.equal(f.length, 12);
  assert.equal(f[0], 'V0');
  assert.equal(f[1], 'PINKUS-WN1');
  assert.equal(f[2], 'Kassenbeleg-V1');
  assert.equal(f[3], 'Beleg^3.50_0.00_0.00_0.00_0.00^3.50:Unbar');
  assert.match(f[6], /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.000Z$/);
  assert.equal(f[8], 'ecdsa-plain-SHA256');
  assert.equal(f[9], 'unixTime');
  assert.ok(QR.encode(q, 'L').version <= 15, 'passt in einen gut scannbaren QR-Code');
});

test('E-Bon: Beleg geht verlustfrei durch den Link, auch mit Umlauten', async () => {
  const s = ev('sale', 'kaffee', {n:1001, drawer:'kaffee', pay:'bar', kind:'sale', total:640, given:1000, change:360,
    lines:[{pid:'tee', name:'Tee · Grüner Tee', variant:'Grüner Tee', qty:2, price:290, vat:19}, {pid:'x', name:'Käse', variant:null, qty:1, price:60, vat:7}]});
  const t = await TSE.createSim(memStore()).sign({...C.tseProcess(s.data), start:s.ts});
  const r = C.reduce([s, ev('tse', 'kaffee', {ev:s.id, ...t})]).receipts[0];
  const link = 'https://pinkus.vercel.app/bon.html#' + C.ebonEncode(r);
  assert.match(link, /^[A-Za-z0-9:\/._#-]+$/, 'nur URL-sichere Zeichen');
  const o = C.ebonDecode(link.split('#')[1]);
  assert.equal(o.nr, 'KAF-1001');
  assert.deepEqual(o.l[0], [2, 'Tee · Grüner Tee', 290, 19]);
  assert.equal(o.g, 1000);
  assert.equal(o.x.n, 1);
  const back = C.ebonTse(o);
  assert.equal(back.serial, null, 'Seriennr. nicht im Link (spart Platz)');
  back.serial = await TSE.serialOf(back.publicKey);
  assert.equal(back.serial, r.tse.serial);
  assert.equal(await TSE.verify(back), true, 'Signatur auch auf dem Handy prüfbar');
  assert.equal(C.tseQrString(back, o.dc), C.tseQrData(r), 'gleicher Prüf-QR wie auf dem Papierbeleg');
  assert.ok(QR.encode(link, 'L').version <= 25, 'Link-QR bleibt scannbar');
  assert.throws(() => C.ebonDecode('kaputt'));
});
