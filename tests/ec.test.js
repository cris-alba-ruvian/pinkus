// Tests für das EC-Gerät (js/ec.js)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const EC = require('../js/ec.js');
const C = require('../js/core.js');

const mem = () => { let v = null; return {get: () => v && JSON.parse(v), set: o => { v = JSON.stringify(o); }}; };
const sim = (store, o) => EC.createSim(store || mem(), {delay:2, wait:5000, ...o});

test('Zahlung: erst warten, dann prüfen, dann bezahlt mit Kartendaten', async () => {
  const t = sim(), phases = [];
  const p = t.start({id:'a', amount:990}, x => phases.push(x));
  assert.equal((await t.query('a')).status, 'laeuft');
  assert.equal(t.act('ok'), true);
  assert.equal(t.cancel('a'), false, 'während der Prüfung kein Abbruch');
  const r = await p;
  assert.equal(r.status, 'ok'); assert.equal(r.amount, 990);
  assert.match(r.card.nr, /^\d{4}$/);
  assert.deepEqual(phases, ['pruefen']);
  assert.deepEqual([t.info().sum, t.info().count], [990, 1]);
});

test('Dieselbe Zahlung belastet nie zweimal', async () => {
  const t = sim();
  const p = t.start({id:'a', amount:500}), q = t.start({id:'a', amount:500});
  assert.equal(p, q);
  t.act('ok'); await p;
  assert.equal((await t.start({id:'a', amount:500})).status, 'ok');
  assert.equal(t.info().sum, 500);
});

test('Nur eine Zahlung gleichzeitig, nur gültige Beträge', async () => {
  const t = sim();
  const p = t.start({id:'a', amount:500});
  await assert.rejects(t.start({id:'b', amount:100}), /läuft schon/);
  t.cancel('a'); await p;
  for(const amount of [0, -5, 1.5, NaN]) await assert.rejects(t.start({id:'x' + amount, amount}), /Betrag/);
});

test('Abgelehnt, abgebrochen und Zeitablauf belasten nichts', async () => {
  const t = sim(null, {wait:20});
  let p = t.start({id:'a', amount:500}); t.act('abgelehnt'); assert.equal((await p).status, 'abgelehnt');
  p = t.start({id:'b', amount:500}); assert.equal(t.cancel('b'), true); assert.equal((await p).status, 'abgebrochen');
  assert.equal((await t.start({id:'c', amount:500})).status, 'zeit');
  assert.equal(t.info().sum, 0);
});

test('Verbindung weg: Ergebnis ist unklar, das Gerät kennt es', async () => {
  const t = sim();
  const p = t.start({id:'a', amount:700}); t.act('verbindung');
  await assert.rejects(p, e => e.unclear === true);
  assert.equal((await t.query('a')).status, 'ok');
  assert.equal(await t.query('nie'), null);
});

test('Nach einem Neustart: Bezahltes bleibt bezahlt, Offenes lässt sich abbrechen', async () => {
  const store = mem(), t = sim(store);
  const p = t.start({id:'a', amount:700}); t.act('ok'); await p;
  t.start({id:'b', amount:300});
  const neu = sim(store);
  assert.equal((await neu.query('a')).status, 'ok');
  assert.equal(neu.cancel('a'), false);
  assert.equal(neu.cancel('b'), true);
  assert.equal((await neu.query('b')).status, 'abgebrochen');
  t.cancel('b');
});

test('Gutschrift zieht ab, Kassenschnitt setzt zurück', async () => {
  const t = sim();
  let p = t.start({id:'a', amount:700}); t.act('ok'); await p;
  p = t.start({id:'b', amount:200, kind:'gutschrift'}); t.act('ok'); await p;
  assert.deepEqual(await t.cut(), {sum:500, count:2, cut:1});
  assert.deepEqual([t.info().sum, t.info().cut], [0, 2]);
});

test('Kartendaten stehen im Beleg und im E-Bon', () => {
  const card = {sim:true, tid:'SIM-WN1', beleg:'0001', karte:'girocard', nr:'4711', auth:'007919', cut:1, at:1, id:'x1'};
  const ev = [{id:'s1', type:'sale', dev:'wn1', user:'Alex', ts:1e12, src:'t', data:{n:1001, drawer:'whynot', pay:'karte', kind:'sale', total:350, ec:card,
    lines:[{pid:'pils03', name:'Pils 0,3', variant:null, qty:1, price:350, vat:19}]}},
    {id:'s2', type:'storno', dev:'wn1', user:'Alex', ts:1e12 + 1, src:'t', data:{n:1002, of:'WN1-1001', drawer:'whynot', pay:'karte', total:-350, ec:{...card, beleg:'0002'},
    lines:[{pid:'pils03', name:'Pils 0,3', variant:null, qty:-1, price:350, vat:19}]}}];
  const S = C.reduce(ev);
  const r = S.receipts.find(x => x.nr === 'WN1-1001'), st = S.receipts.find(x => x.nr === 'WN1-1002');
  assert.equal(r.ec.id, 'x1'); assert.equal(st.ec.beleg, '0002');
  const back = C.ebonDecode(C.ebonEncode(r));
  assert.deepEqual(EC.cardLines(back.ec), EC.cardLines(card));
  assert.ok(!JSON.stringify(back).includes('"cut"'));
});
