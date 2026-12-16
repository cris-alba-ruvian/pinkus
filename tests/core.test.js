// Automatische Tests für den Rechenkern (js/core.js). Ausführen: npm test
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../js/core.js');

// ---------- Hilfen zum Bauen von Ereignissen ----------
let clock = 1765738800000, idn = 0;
const ev = (type, dev, data, extra) => ({id:'ev' + String(++idn).padStart(6, '0'), type, dev, user:'Test', ts:++clock, src:'test', seq:null, data, ...extra});
const line = (pid, qty) => { const p = C.PM[pid]; return {pid, name:p.name, variant:null, qty, price:p.price, vat:p.vat}; };
const sale = (dev, n, lines, pay, extra) => {
  const total = lines.reduce((s, l) => s + l.qty * l.price, 0);
  const d = {n, drawer:C.DEV[dev].drawer, pay:pay || 'bar', kind:'sale', lines, total, ...extra};
  if(d.pay === 'bar'){ d.given = d.given || total; d.change = d.given - total; }
  return ev('sale', dev, d);
};
const storno = (dev, n, of, orig) => ev('storno', dev, {n, of, drawer:orig.data.drawer, pay:orig.data.pay,
  lines:orig.data.lines.map(l => ({...l, qty:-l.qty})), total:-orig.data.total});
// Server-Reihenfolge simulieren: Nummern in der gegebenen Reihenfolge vergeben
const seq = list => list.map((e, i) => ({...e, seq:i + 1}));
const shuffle = (arr, seed) => { const R = C.mulberry32(seed), a = arr.slice(); for(let i = a.length - 1; i > 0; i--){ const j = Math.floor(R() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

// ---------- Belege ----------
test('Verkauf erzeugt Beleg mit Kassennummer und Rückgeld', () => {
  const S = C.reduce([sale('wn1', 1001, [line('pils03', 2)], 'bar', {given:1000})]);
  assert.equal(S.receipts.length, 1);
  const r = S.receipts[0];
  assert.equal(r.nr, 'WN1-1001');
  assert.equal(r.total, 700);
  assert.equal(r.change, 300);
  assert.equal(S.counters.wn1, 1001);
  assert.equal(S.conflicts, 0);
});

test('Belegnummern zählen pro Kasse, auch über die Basis vom Server', () => {
  const S = C.reduce([sale('kerle', 1201, [line('cola', 1)])], {kerle:1200, wn1:1050});
  assert.equal(S.counters.kerle, 1201);
  assert.equal(S.counters.wn1, 1050);
});

test('Doppelte Belegnummer wird behalten und als Konflikt markiert', () => {
  const S = C.reduce([sale('wn1', 1001, [line('cola', 1)]), sale('wn1', 1001, [line('espr', 1)])]);
  assert.equal(S.receipts.length, 2);
  assert.equal(S.receipts.filter(r => r.conflict === 'Nummer doppelt').length, 1);
  assert.notEqual(S.receipts[0].nr, S.receipts[1].nr);
  assert.equal(S.conflicts, 1);
});

test('Storno ist ein Gegenbeleg und hebt den Umsatz auf', () => {
  const s = sale('wn2', 1001, [line('aperol', 2)], 'karte');
  const S = C.reduce([s, storno('wn2', 1002, 'WN2-1001', s)]);
  assert.equal(S.receipts.length, 2);
  assert.equal(S.receipts[0].stornoBy, 'WN2-1002');
  const ds = C.dayStats(S);
  assert.equal(ds.gross, 0);
  assert.equal(ds.stornoN, 1);
  assert.equal(ds.stornoVal, 1500);
  assert.deepEqual(ds.vat.map(v => v.gross), [0, 0]);
});

test('Zweites Storno desselben Belegs wird als Konflikt sichtbar', () => {
  const s = sale('wn1', 1001, [line('rot', 1)]);
  const S = C.reduce([s, storno('wn1', 1002, 'WN1-1001', s), storno('wn2', 1001, 'WN1-1001', s)]);
  assert.equal(S.receipts.filter(r => r.conflict === 'schon storniert').length, 1);
});

test('Storno einer Pausenbestellung entfernt die Bestellung', () => {
  const s = sale('wn1', 1001, [line('pils03', 1)], 'bar', {order:{place:'W3', name:'', lines:[{pid:'pils03', name:'Pils 0,3', variant:null, qty:1, prep:'whynot'}]}});
  assert.equal(C.reduce([s]).orders.length, 1);
  assert.equal(C.reduce([s, storno('wn1', 1002, 'WN1-1001', s)]).orders.length, 0);
});

// ---------- Pausenbestellungen ----------
test('Derselbe Platz offline zweimal vergeben: beide bleiben, Konflikt angezeigt', () => {
  const o = place => ({place, name:'', lines:[{pid:'cola', name:'Cola', variant:null, qty:1, prep:'whynot'}]});
  const S = C.reduce([sale('wn1', 1001, [line('cola', 1)], 'bar', {order:o('W5')}), sale('wn2', 1001, [line('cola', 1)], 'bar', {order:o('W5')})]);
  assert.equal(S.orders.length, 2);
  assert.equal(S.orders.filter(x => x.conflict === 'Platz doppelt').length, 1);
});

test('Abholplätze dürfen mehrfach vergeben werden', () => {
  const o = {place:'AW', name:'', lines:[{pid:'cola', name:'Cola', variant:null, qty:1, prep:'whynot'}]};
  const S = C.reduce([sale('wn1', 1001, [line('cola', 1)], 'bar', {order:o}), sale('wn2', 1001, [line('cola', 1)], 'bar', {order:o})]);
  assert.equal(S.conflicts, 0);
});

test('Abhaken setzt Zielzustand: zwei gleichzeitige Tipps heben sich nicht auf', () => {
  const s = sale('wn1', 1001, [line('cola', 1)], 'bar', {order:{place:'W1', name:'', lines:[{pid:'cola', name:'Cola', variant:null, qty:1, prep:'whynot'}]}});
  const S = C.reduce([s, ev('line', 'wn1', {order:'WN1-1001', i:0, done:true}), ev('line', 'wn2', {order:'WN1-1001', i:0, done:true})]);
  assert.equal(S.orders[0].lines[0].done, true);
});

test('Kaffeebar schließt: offene Heißgetränke gehen an den Tresen', () => {
  const s = sale('wn1', 1001, [line('capp', 1)], 'bar', {order:{place:'K2', name:'', lines:[{pid:'capp', name:'Cappuccino', variant:null, qty:1, prep:'kaffee'}]}});
  const S = C.reduce([s, ev('setting', 'kaffee', {k:'kaffeeOpen', v:false})]);
  assert.equal(S.orders[0].lines[0].prep, 'kerle');
});

// ---------- Kassetten und Abschluss ----------
test('Soll-Bestand: Wechselgeld + Bar + Einlagen − Entnahmen', () => {
  const S = C.reduce([
    sale('kerle', 1001, [line('pils05', 2)], 'bar', {given:1000}),
    sale('kerle', 1002, [line('pils05', 1)], 'karte'),
    ev('drawerMove', 'kerle', {dk:'kerle', dir:'in', amt:2000, reason:'Wechselgeld'}),
    ev('drawerMove', 'kerle', {dk:'kerle', dir:'out', amt:500, reason:'Einkauf'}),
  ]);
  const st = C.dStats(S, 'kerle');
  assert.equal(st.bar, 980);
  assert.equal(st.karte, 490);
  assert.equal(st.soll, 10000 + 980 + 2000 - 500);
});

test('Mehrwertsteuer wird je Satz einmal gerundet', () => {
  const S = C.reduce([sale('kaffee', 1001, [line('kbrez', 3), line('capp', 1)], 'karte')]);
  const v = C.dayStats(S).vat;
  const v19 = v.find(x => x.rate === 19), v7 = v.find(x => x.rate === 7);
  assert.equal(v19.gross, 320);
  assert.equal(v19.net, 269);           // 320 / 1,19 = 268,9…
  assert.equal(v19.tax, 51);
  assert.equal(v7.gross, 1050);
  assert.equal(v7.net, 981);            // 1050 / 1,07 = 981,3…
  assert.equal(v7.net + v7.tax, v7.gross);
});

test('Personal- und Künstlerversorgung zählt nicht zum Umsatz', () => {
  const S = C.reduce([sale('kerle', 1001, [line('wasserm', 2)], 'kuenstler', {kind:'special'})]);
  const ds = C.dayStats(S);
  assert.equal(ds.gross, 0);
  assert.equal(ds.specialN, 1);
  assert.equal(ds.specialVal, 560);
});

test('Buchung, die erst nach dem Kassenabschluss ankommt, wird markiert', () => {
  const S = C.reduce(seq([
    sale('wn1', 1001, [line('cola', 1)]),
    ev('drawerCount', 'wn1', {dk:'whynot', counted:15320}),
    ev('drawerClose', 'wn1', {dk:'whynot'}),
    sale('wn2', 1001, [line('pils03', 1)]),   // war offline und kommt jetzt erst an
  ]));
  const late = S.receipts.find(r => r.nr === 'WN2-1001');
  assert.equal(late.late, 'nach Kassenabschluss');
  assert.equal(S.late, 1);
  assert.equal(S.conflicts, 1);
  assert.equal(S.drawers.whynot.counted, 15320);
});

test('Späte Kassenbewegung lässt die Zählung stehen und wird markiert', () => {
  const S = C.reduce(seq([
    ev('drawerCount', 'kerle', {dk:'kerle', counted:10000}),
    ev('drawerClose', 'kerle', {dk:'kerle'}),
    ev('drawerMove', 'kerle', {dk:'kerle', dir:'out', amt:500, reason:'Einkauf'}),
  ]));
  assert.equal(S.drawers.kerle.counted, 10000);
  assert.equal(S.drawers.kerle.moves[0].late, 'nach Kassenabschluss');
  assert.equal(S.late, 1);
});

test('Z-Bon friert die Summen ein; Spätankömmlinge ändern ihn nicht', () => {
  const before = [sale('kerle', 1001, [line('pils05', 1)])];
  const snap = {ds:C.dayStats(C.reduce(before)), diff:{kerle:0}, at:1};
  const S = C.reduce(seq([...before, ev('zClose', 'kerle', {snap}), sale('wn1', 1001, [line('rot', 1)])]));
  assert.ok(S.zClosed);
  assert.equal(S.zSnap.ds.gross, 490);
  assert.equal(C.dayStats(S).gross, 490 + 550);
  assert.equal(S.receipts.find(r => r.nr === 'WN1-1001').late, 'nach Tagesabschluss');
});

test('Neuer Abend: alles leer, Belegnummern laufen weiter', () => {
  const S = C.reduce(seq([
    sale('wn1', 1001, [line('cola', 1)]),
    ev('zClose', 'wn1', {}),
    ev('dayOpen', 'wn1', {}),
    sale('wn1', 1002, [line('cola', 1)]),
  ]));
  assert.equal(S.receipts.length, 1);
  assert.equal(S.receipts[0].nr, 'WN1-1002');
  assert.equal(S.zClosed, null);
  assert.equal(S.counters.wn1, 1002);
});

// ---------- Robustheit ----------
test('Unbekannter Ereignistyp (neuere App) wird übersprungen', () => {
  const S = C.reduce([ev('zukunft', 'wn1', {x:1}), sale('wn1', 1001, [line('cola', 1)])]);
  assert.equal(S.receipts.length, 1);
});

test('Kaputtes Ereignis bricht nichts ab und wird gemeldet', () => {
  const skipped = [];
  const S = C.reduce([ev('drawerMove', 'wn1', {dk:'gibtsnicht', dir:'in', amt:1}), sale('wn1', 1001, [line('cola', 1)])], null, e => skipped.push(e.type));
  assert.deepEqual(skipped, ['drawerMove']);
  assert.equal(S.receipts.length, 1);
});

test('Alle Tablets kommen zum gleichen Stand, egal in welcher Reihenfolge Ereignisse eintreffen', () => {
  const evs = C.seedEvents();
  const ref = JSON.stringify(C.reduce(seq(evs)));
  for(const seed of [1, 2, 3]){
    // gleiche Server-Nummern, nur in anderer Reihenfolge angekommen
    const S = C.reduce(shuffle(seq(evs), seed));
    assert.equal(JSON.stringify(S), ref);
  }
});

test('Ohne Server-Nummern zählt die Zeit', () => {
  const a = sale('wn1', 1001, [line('cola', 1)]), b = sale('wn1', 1002, [line('espr', 1)]);
  assert.deepEqual(C.reduce([b, a]).receipts.map(r => r.nr), ['WN1-1001', 'WN1-1002']);
});

test('Beispielabend ist in sich stimmig', () => {
  const S = C.reduce(C.seedEvents());
  assert.ok(S.receipts.length > 30);
  assert.equal(S.conflicts, 0);
  S.receipts.forEach(r => assert.equal(r.total, r.lines.reduce((s, l) => s + l.qty * l.price, 0), r.nr));
  const ds = C.dayStats(S);
  assert.equal(ds.bar + ds.karte, ds.gross);
  assert.equal(ds.vat.reduce((s, v) => s + v.gross, 0), ds.gross);
});

// ---------- Getränkekarte ----------
test('Eingebaute Karte: Kaffeebar verkauft nur ihr Sortiment, Schnellwahl stimmt', () => {
  C.setProducts(C.BUILTIN);
  const kaffee = C.assortmentFor('kaffee').map(p => p.id);
  assert.ok(kaffee.includes('capp') && kaffee.includes('pro01'));
  assert.ok(!kaffee.includes('pils03'));
  assert.deepEqual(C.favsFor('kaffee').map(p => p.id).sort(), C.FAV.kaffee.slice().sort());
});

test('Neue Karte ersetzt die alte, P und PM bleiben dieselben Objekte', () => {
  const P = C.P, PM = C.PM;
  const gin = {id:'gintonic', cat:'aperitif', name:'Gin Tonic', price:850, vat:19, stations:['bar'], fav:['bar'], sort:5};
  C.setProducts([...C.BUILTIN.map(p => p.id === 'pils03' ? {...p, price:380} : p), gin]);
  assert.equal(C.P, P);
  assert.equal(C.PM, PM);
  assert.equal(PM.pils03.price, 380);
  assert.equal(PM.gintonic.sum, 'Aperitif');
  assert.equal(C.P[0].id, 'pils03');         // sort 0
  assert.equal(C.P[1].id, 'gintonic');       // sort 5
  C.setProducts(C.BUILTIN);
});

test('Deaktiviertes Getränk verschwindet aus dem Verkauf, bleibt aber für alte Bestellungen bekannt', () => {
  C.setProducts(C.BUILTIN.map(p => p.id === 'lillet' ? {...p, active:false} : p));
  assert.ok(!C.assortmentFor('bar').some(p => p.id === 'lillet'));
  assert.equal(C.prod('lillet').name, 'Lillet Wildberry');
  C.setProducts(C.BUILTIN);
});

test('Unbekanntes Getränk in einer Bestellung bricht nichts ab', () => {
  const s = sale('wn1', 1001, [{pid:'neu123', name:'Neu', variant:null, qty:1, price:500, vat:19}], 'bar',
    {order:{place:'W1', name:'', lines:[{pid:'neu123', name:'Neu', variant:null, qty:1, prep:'whynot'}]}});
  const S = C.reduce([s, ev('setting', 'kaffee', {k:'kaffeeOpen', v:false})]);
  assert.equal(S.orders[0].lines[0].prep, 'whynot');
  assert.equal(C.prod('neu123').unknown, true);
});

test('Alte Belege behalten Preis und Steuersatz nach einer Preisänderung', () => {
  C.setProducts(C.BUILTIN);
  const s = sale('wn1', 1001, [line('pils03', 2)]);
  C.setProducts(C.BUILTIN.map(p => p.id === 'pils03' ? {...p, price:400} : p));
  const S = C.reduce([s]);
  assert.equal(S.receipts[0].total, 700);
  assert.equal(C.dayStats(S).gross, 700);
  C.setProducts(C.BUILTIN);
});

test('Getränk prüfen: Pflichtfelder, Steuer, Theken, doppelte Namen', () => {
  const ok = {id:'gintonic', cat:'aperitif', name:'Gin Tonic', sub:'', price:850, vat:19, stations:['bar'], fav:[], active:true};
  assert.deepEqual(C.validateProduct(ok, C.BUILTIN), []);
  assert.ok(C.validateProduct({...ok, name:' '}).includes('Name fehlt'));
  assert.ok(C.validateProduct({...ok, vat:16}).length);
  assert.ok(C.validateProduct({...ok, price:-1}).length);
  assert.ok(C.validateProduct({...ok, price:3.5}).length);
  assert.ok(C.validateProduct({...ok, stations:[]}).length);
  assert.ok(C.validateProduct({...ok, fav:['kaffee']}).length);
  assert.ok(C.validateProduct({...ok, cat:'fav'}).length);
  assert.ok(C.validateProduct({...ok, name:'cola', sub:'0,33'}, C.BUILTIN).includes('Ein Getränk mit diesem Namen gibt es schon'));
});

test('Kennung und Euro-Eingabe', () => {
  assert.equal(C.newProductId('Gin Tonic', []), 'gintonic');
  assert.equal(C.newProductId('Weißweinschorle', []), 'weissweinschorle');
  assert.equal(C.newProductId('Cola', [{id:'cola'}, {id:'cola2'}]), 'cola3');
  assert.equal(C.newProductId('!!', []), 'getraenk');
  assert.equal(C.parseEuro('3,50'), 350);
  assert.equal(C.parseEuro('4'), 400);
  assert.equal(C.parseEuro('0,05 €'), 5);
  assert.equal(C.parseEuro('3,555'), null);
  assert.equal(C.parseEuro('abc'), null);
  assert.equal(C.parseEuro(''), null);
});

test('Änderungsprotokoll zeigt nur geänderte Felder', () => {
  assert.deepEqual(C.productDiff({name:'Cola', price:320}, {name:'Cola', price:350}), {price:[320, 350]});
  assert.deepEqual(C.productDiff(null, {name:'Neu'}), {name:[undefined, 'Neu']});
});

test('Neues Getränk ohne Gruppe landet trotzdem in der Vorbereitungsliste', () => {
  ['bier','wein','aperitif','soft','heiss','snack'].forEach(cat => {
    C.setProducts([...C.BUILTIN, {id:'neu' + cat, cat, name:'Neu', price:100, vat:19, stations:['bar'], sum:''}]);
    assert.ok(C.SUM_ORDER.includes(C.PM['neu' + cat].sum), cat);
  });
  C.setProducts(C.BUILTIN);
});

// ---------- Betriebsdaten ----------
test('Betriebsdaten: bereinigt, geprüft, Kopfzeilen', () => {
  const b = C.normBusiness({name:'  Theater  Foyer ', strasse:'Hauptstr. 1', plz:'50667', ort:'Köln', ustid:'de 123 456 789'});
  assert.equal(b.name, 'Theater Foyer');
  assert.equal(b.ustid, 'DE123456789');
  assert.deepEqual(C.validateBusiness(b), []);
  assert.equal(C.businessComplete(b), true);
  assert.deepEqual(C.businessLines(b), ['Theater Foyer', 'Hauptstr. 1', '50667 Köln']);
  assert.equal(C.normBusiness({}).name, 'Foyer-Gastronomie', 'ohne Daten der bisherige Kopf');
  assert.equal(C.businessComplete(C.normBusiness({})), false);
  const bad = C.normBusiness({plz:'5066', stnr:'abc', ustid:'DE12'});
  assert.equal(C.validateBusiness(bad).length, 3);
  assert.deepEqual(C.validateBusiness(C.normBusiness({stnr:'214/5678/1234'})), []);
});

test('E-Bon trägt den Kopf des Betriebs', () => {
  const r = C.reduce(C.seedEvents()).receipts[0];
  const o = C.ebonDecode(C.ebonEncode(r, {business:C.normBusiness({name:'Foyer', strasse:'A 1', plz:'12345', ort:'B', fuss:'Danke!'})}));
  assert.deepEqual(o.bz, ['Foyer', 'A 1', '12345 B']);
  assert.deepEqual(C.ebonDecode(C.ebonEncode(r, {business:C.normBusiness({name:'F', stnr:'214/5678/1234'})})).bz, ['F', 'St.-Nr. 214/5678/1234']);
  assert.equal(o.bf, 'Danke!');
});

test('Neuer Abend: Einstellungen bleiben, Verkäufe vom Vorabend sind markiert', () => {
  const sale = (id, n, ts, seq) => ({id, type:'sale', dev:'kerle', user:'A', ts, seq, src:'t', data:{n, drawer:'kerle', pay:'bar', kind:'sale', total:350, given:350, change:0, guest:n === 1002 ? 'g1' : undefined, lines:[]}});
  const st = C.reduce([
    {id:'open', type:'dayOpen', dev:'wn1', user:'A', ts:5000, seq:1, src:'t', data:{ev:{start:'19:30', pause:'20:45', kaffeeOpen:false, kerleSlots:12}}},
    sale('spaet', 1001, 4000, 2), sale('neu', 1002, 6000, 3)]);
  assert.equal(st.ev.kerleSlots, 12); assert.equal(st.ev.kaffeeOpen, false);
  assert.equal(st.receipts[0].late, 'vom vorigen Abend');
  assert.equal(st.receipts[1].late, undefined); assert.equal(st.receipts[1].guest, 'g1');
  assert.equal(st.late, 1);
});

test('Tagesabschluss: was dem abschließenden Tablet fehlte, ist markiert', () => {
  const sale = (id, dev, n, seq) => ({id, type:'sale', dev, user:'A', ts:1000 + seq, seq, src:'t', data:{n, drawer:'kerle', pay:'bar', kind:'sale', total:350, given:350, change:0, lines:[]}});
  const move = (id, seq) => ({id, type:'drawerMove', dev:'kerle', user:'A', ts:1000 + seq, seq, src:'t', data:{dk:'kerle', dir:'in', amt:100, reason:'x'}});
  const st = C.reduce([sale('a', 'kerle', 1001, 1), move('m1', 2), sale('b', 'kerle', 1002, 3), move('m2', 4),
    {id:'z', type:'zClose', dev:'wn1', user:'A', ts:1010, seq:5, src:'t', data:{seen:{n:{kerle:1001}, moves:['m1']}}}]);
  assert.deepEqual(st.receipts.map(r => r.late), [undefined, 'nach Tagesabschluss']);
  assert.deepEqual(st.drawers.kerle.moves.map(m => m.late), [undefined, 'nach Tagesabschluss']);
  assert.equal(st.late, 2);
});
