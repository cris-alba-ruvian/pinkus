// Tests für Auswertungen (js/report.js) und Export (js/export.js)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../js/core.js');
const R = require('../js/report.js');
const X = require('../js/export.js');

let idn = 0;
const at = (y, m, d, h, min) => new Date(y, m - 1, d, h, min).getTime();
const ev = (type, dev, ts, data, user = 'Jana') => ({id:'r' + String(++idn).padStart(6, '0'), type, dev, user, ts, src:'test', seq:null, data});
const sale = (dev, n, ts, pay, lines) => ev('sale', dev, ts, {n, drawer:C.DEV[dev].drawer, pay, kind:'sale',
  lines: lines.map(([pid, qty, price, vat, name]) => ({pid, name: name || C.prod(pid).name, variant:null, qty, price, vat})),
  total: lines.reduce((s, [, q, p]) => s + q * p, 0), ...(pay === 'bar' ? {given:5000, change:0} : {})});

function twoEvenings(){
  return [
    ev('dayOpen', 'wn1', at(2026, 12, 10, 17, 0), {}),
    sale('wn1', 1001, at(2026, 12, 10, 19, 0), 'bar', [['pils03', 2, 350, 19]]),
    sale('kaffee', 1001, at(2026, 12, 10, 20, 50), 'karte', [['capp', 1, 320, 19], ['kbrez', 1, 300, 7]]),
    ev('storno', 'wn1', at(2026, 12, 10, 19, 5), {n:1002, of:'WN1-1001', drawer:'whynot', pay:'bar', lines:[{pid:'pils03', name:'Pils 0,3', variant:null, qty:-2, price:350, vat:19}], total:-700}),
    sale('wn1', 1003, at(2026, 12, 11, 0, 30), 'karte', [['pils03', 1, 350, 19]]),   // nach Mitternacht: gehört zum 10.
    ev('zClose', 'wn1', at(2026, 12, 11, 0, 45), {}),
    ev('dayOpen', 'wn1', at(2026, 12, 11, 17, 0), {}),
    sale('wn2', 1001, at(2026, 12, 11, 19, 10), 'bar', [['pils03', 3, 350, 19], ['gelöscht', 1, 400, 19, 'Hauswein']]),
    ev('sale', 'kerle', at(2026, 12, 11, 19, 20), {n:1001, drawer:'kerle', pay:'kuenstler', kind:'special', lines:[{pid:'wasserm', name:'Wasser medium', variant:null, qty:2, price:280, vat:19}], total:560}),
  ];
}

test('Abende werden an „Neuer Abend“ getrennt; nach Mitternacht zählt zum Vortag', () => {
  const evs = R.splitEvenings(twoEvenings());
  assert.equal(evs.length, 2);
  assert.equal(evs[0].date, '2026-12-10');
  assert.equal(evs[1].date, '2026-12-11');
  assert.equal(evs[0].gross, 700 - 700 + 620 + 350, 'Storno zieht ab');
  assert.equal(evs[0].stornoN, 1);
  assert.ok(evs[0].zAt);
  assert.equal(evs[1].zAt, null);
  assert.equal(evs[1].specialVal, 560);
});

test('Summen über mehrere Abende stimmen mit den einzelnen Abenden überein', () => {
  const evs = R.splitEvenings(twoEvenings());
  const s = R.summarize(evs);
  assert.equal(s.gross, evs[0].gross + evs[1].gross);
  assert.equal(s.receipts, 4, 'Sachbezug ist kein Verkaufsbeleg');
  assert.equal(s.noZ, 1);
  assert.equal(s.bar + s.karte, s.gross);
  const v19 = s.vat.find(v => v.rate === 19), v7 = s.vat.find(v => v.rate === 7);
  assert.equal(v19.gross + v7.gross, s.gross);
  assert.equal(v7.gross, 300);
  assert.equal(v7.net, Math.round(300 * 100 / 107));
  assert.equal(s.net, v19.net + v7.net);
});

test('Getränke: Mengen netto nach Storno, unbekannte Artikel behalten den Belegnamen', () => {
  const s = R.summarize(R.splitEvenings(twoEvenings()));
  const pils = s.productList.find(p => p.key === 'pils03');
  assert.equal(pils.qty, 2 - 2 + 1 + 3);
  assert.equal(pils.gross, 4 * 350);
  assert.ok(s.productList.find(p => p.name === 'Hauswein'));
  assert.ok(!s.productList.find(p => p.key === 'wasserm'), 'Künstlerversorgung ist kein Umsatz');
});

test('Ergebnis entspricht dem Z-Bon desselben Abends', () => {
  const events = C.seedEvents();
  const S = C.reduce(events);
  const [e] = R.splitEvenings(events);
  const ds = C.dayStats(S);
  assert.equal(e.gross, ds.gross);
  assert.equal(e.bar, ds.bar);
  assert.equal(e.receipts, ds.receipts);
});

test('Zeiträume', () => {
  const p = Object.fromEntries(R.presets('2026-03-15').map(x => [x.id, x]));
  assert.deepEqual([p.monat.from, p.monat.to], ['2026-03-01', '2026-03-15']);
  assert.deepEqual([p.vormonat.from, p.vormonat.to], ['2026-02-01', '2026-02-28']);
  assert.equal(p['7'].from, '2026-03-09');
  assert.deepEqual([R.presets('2026-01-05').find(x => x.id === 'vormonat').from], ['2025-12-01']);
  const r = R.rangeTs('2026-12-10', '2026-12-10');
  assert.equal(r.to - r.from, 24 * 3600 * 1000);
  assert.equal(R.dateKey(r.from), '2026-12-10');
  assert.equal(R.dateKey(r.to - 1), '2026-12-10');
});

test('Beispiel-Spielzeit: nur Mi–So, plausible Umsätze, jeder Abend abgeschlossen', () => {
  const evs = R.splitEvenings(R.demoHistory('2026-12-14', 28));
  assert.ok(evs.length >= 18 && evs.length <= 20, String(evs.length));
  evs.forEach(e => { const wd = new Date(e.date + 'T12:00').getDay(); assert.ok(wd !== 1 && wd !== 2); assert.ok(e.zAt); assert.ok(e.gross > 20000); });
  assert.deepEqual(R.demoHistory('2026-12-14', 28).length, R.demoHistory('2026-12-14', 28).length, 'deterministisch');
});

test('CSV: Semikolon, Dezimalkomma, BOM, Formelschutz, eine Zeile je Position', () => {
  const evs = R.splitEvenings(twoEvenings());
  const c = X.receiptsCsv(evs);
  assert.ok(c.startsWith('﻿Abend;Datum;'));
  const lines = c.trim().split('\r\n');
  assert.equal(lines.length, 1 + 8);
  assert.ok(lines.some(l => l.includes(';Pils 0,3;2;3,50;7,00;19;')));
  assert.equal(X.csv(['a'], [['=SUMME(1)']]).includes('=SUMME'), true, 'csv() selbst ändert nichts');
  const e2 = R.splitEvenings([sale('wn1', 1001, at(2026, 12, 10, 19, 0), 'bar', [['x', 1, 100, 19, '=HYPERLINK("x")']])]);
  assert.ok(X.receiptsCsv(e2).includes(`"'=HYPERLINK(""x"")"`), 'Formel wird entschärft und korrekt gequotet');
  const ev2 = X.eveningsCsv(evs).trim().split('\r\n');
  assert.equal(ev2.length, 3);
  assert.ok(ev2[2].endsWith(';fehlt;0;0'));
});

// CSV-Zeile in Felder (Anführungszeichen beachten)
function fields(line){
  const out = []; let cur = '', q = false;
  for(let i = 0; i < line.length; i++){
    const ch = line[i];
    if(q){ if(ch === '"' && line[i + 1] === '"'){ cur += '"'; i++; } else if(ch === '"') q = false; else cur += ch; }
    else if(ch === '"') q = true; else if(ch === ';'){ out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur); return out;
}
// ZIP lesen wie ein Entpacker: zentrales Verzeichnis → Dateien, CRC prüfen
function unzip(buf){
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = buf.length - 22; while(dv.getUint32(eocd, true) !== 0x06054b50) eocd--;
  const n = dv.getUint16(eocd + 10, true); let p = dv.getUint32(eocd + 16, true);
  const out = {};
  for(let i = 0; i < n; i++){
    assert.equal(dv.getUint32(p, true), 0x02014b50);
    const crc = dv.getUint32(p + 16, true), size = dv.getUint32(p + 24, true), nl = dv.getUint16(p + 28, true), off = dv.getUint32(p + 42, true);
    const name = Buffer.from(buf.slice(p + 46, p + 46 + nl)).toString('utf8');
    assert.equal(dv.getUint32(off, true), 0x04034b50);
    const ln = dv.getUint16(off + 26, true), data = buf.slice(off + 30 + ln, off + 30 + ln + size);
    assert.equal(X.crc32(data), crc, 'CRC ' + name);
    out[name] = Buffer.from(data).toString('utf8');
    p += 46 + nl;
  }
  return out;
}

test('ZIP: CRC32-Prüfwert und Aufbau lesbar', () => {
  assert.equal(X.crc32(new TextEncoder().encode('123456789')), 0xCBF43926);
  const files = unzip(X.zip({'a.txt': 'Hallo', 'ü.csv': 'Größe;1\r\n'}));
  assert.deepEqual(files, {'a.txt': 'Hallo', 'ü.csv': 'Größe;1\r\n'});
});

test('DSFinV-K: alle Tabellen, Summen passen zueinander, Storno verweist auf Original', async () => {
  const TSE = require('../js/tse.js');
  let v = null; const tse = TSE.createSim({get: async () => v, set: async o => { v = o; }});
  const events = twoEvenings();
  for(const e of events.filter(e => e.type === 'sale' || e.type === 'storno')){
    const t = await tse.sign({...C.tseProcess(e.data), start:e.ts});
    events.push({id:'t' + e.id, type:'tse', dev:e.dev, user:e.user, ts:e.ts + 1, src:'test', seq:null, data:{ev:e.id, ...t}});
  }
  const evs = R.splitEvenings(events);
  const files = unzip(X.zip(X.dsfinvk(evs, {betrieb:{name:'Foyer'}})));
  Object.keys(X.TABLES).forEach(name => {
    assert.ok(files[name], name);
    const head = files[name].split('\r\n')[0].split(';');
    assert.deepEqual(head, X.TABLES[name].map(c => c[0]), 'Spalten ' + name);
    files[name].trim().split('\r\n').slice(1).forEach(l => {
      const cols = fields(l).length;
      assert.equal(cols, head.length, `${name}: ${l}`);
    });
  });
  assert.ok(files['index.xml'].includes('<URL>lines.csv</URL>'));
  const rows = name => files[name].trim().split('\r\n').slice(1).map(fields);
  const num = s => Math.round(parseFloat(s.replace(',', '.')) * 100);
  // je Abschluss: Summe der Bons = Summe der Zahlungen
  const z1 = rows('transactions.csv').filter(r => r[2] === '2026121001');
  const pay1 = rows('payment.csv').filter(r => r[2] === '2026121001');
  assert.equal(z1.filter(r => r[5] === 'Beleg').reduce((s, r) => s + num(r[13]), 0), pay1.reduce((s, r) => s + num(r[5]), 0));
  assert.equal(rows('references.csv').length, 1);
  assert.equal(rows('references.csv')[0][10], 'WN1-1001');
  assert.equal(rows('transactions_tse.csv').filter(r => r[6]).length, rows('transactions.csv').length, 'jeder Bon mit TSE-Transaktion');
  assert.equal(rows('transactions.csv').length, 6);
  assert.equal(rows('tse.csv').length, 2, 'eine TSE, in beiden Abschlüssen genannt');
  assert.equal(rows('cashpointclosing.csv').length, 2);
});
