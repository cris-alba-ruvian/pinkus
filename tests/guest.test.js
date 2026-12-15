// Tests für die Gäste-Bestellung (js/guest.js)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../js/core.js');
const G = require('../js/guest.js');

const menu = G.menuFrom(C.BUILTIN.concat([{id:'aus', name:'Ausverkauft', price:300, cat:'bier', active:false}]));
const mem = () => { const m = {}; return {getItem: k => m[k] || null, setItem: (k, v) => { m[k] = v; }}; };

test('Karte für Gäste: nur aktive Getränke mit Preis, nach Kategorie sortiert', () => {
  assert.ok(menu.length > 10);
  assert.ok(!menu.find(p => p.id === 'aus'));
  const cats = menu.map(p => C.CATS.findIndex(c => c.id === p.cat));
  assert.deepEqual(cats, cats.slice().sort((a, b) => a - b));
});

test('Preise kommen immer aus der Karte, nie vom Handy; gleiche Zeilen werden zusammengefasst', () => {
  const n = G.normalize([{pid:'pils03', qty:2, price:1}, {pid:'pils03', qty:1}], menu);
  assert.deepEqual(n.errors, []);
  assert.equal(n.lines.length, 1);
  assert.equal(n.lines[0].qty, 3);
  assert.equal(n.lines[0].price, C.PM.pils03.price);
  assert.equal(n.total, 3 * C.PM.pils03.price);
});

test('Ungültiges wird abgelehnt: unbekannt, Menge, fehlende Sorte, leer, zu viele Zeilen', () => {
  assert.equal(G.normalize([{pid:'gibtsnicht', qty:1}], menu).errors.length, 1);
  assert.equal(G.normalize([{pid:'pils03', qty:0}], menu).errors.length, 1);
  assert.equal(G.normalize([{pid:'pils03', qty:11}], menu).errors.length, 1);
  assert.equal(G.normalize([{pid:'pils03', qty:'2abc'}], menu).errors.length, 1);
  const tee = menu.find(p => p.variants.length);
  assert.ok(tee, 'es gibt ein Getränk mit Sorten');
  assert.equal(G.normalize([{pid:tee.id, qty:1}], menu).errors.length, 1);
  assert.equal(G.normalize([{pid:tee.id, qty:1, variant:'Erfunden'}], menu).errors.length, 1);
  assert.deepEqual(G.normalize([{pid:tee.id, qty:1, variant:tee.variants[0]}], menu).errors, []);
  assert.deepEqual(G.normalize([], menu).errors, ['Noch nichts ausgewählt.']);
  const many = menu.filter(p => !p.variants.length).slice(0, 16).map(p => ({pid:p.id, qty:1}));
  assert.equal(many.length, 16);
  assert.ok(G.normalize(many, menu).errors.some(e => e.includes('Höchstens')));
});

test('Jede Theke zeigt nur, was sie verkauft; unbesetzte Kaffeebar ist nicht wählbar', () => {
  assert.ok(G.menuFor(menu, 'whynot').some(p => p.id === 'pils03'));
  assert.ok(!G.menuFor(menu, 'kaffee').some(p => p.id === 'pils03'));
  assert.ok(G.menuFor(menu, 'kaffee').length > 0);
  assert.deepEqual(G.areasFor(false), ['whynot', 'kerle']);
  assert.equal(G.areasFor(true).length, 3);
  assert.throws(() => G.demoStore(mem()).add('B', 'kaffee', [{pid:'pils03', qty:1}], menu));
});

test('Name wird bereinigt', () => {
  assert.equal(G.cleanName('  <b>Anna</b>   Müller  '), 'bAnna/b Müller');
  assert.equal(G.cleanName('x'.repeat(50)).length, 30);
});

test('Demo-Ablauf: bestellen, annehmen, bezahlen; Status für den Gast', () => {
  const st = G.demoStore(mem());
  const o = st.add(' Anna ', 'whynot', [{pid:'pils03', qty:2}], menu);
  assert.match(o.code, /^\d{4}$/);
  assert.equal(o.name, 'Anna');
  assert.equal(G.statusText(o).tone, 'wait');
  assert.equal(st.get(o.id, 'falsch'), null, 'ohne Geheimnis kein Status');
  assert.ok(st.update(o.id, ['neu'], {status:'angenommen', by:'wn1'}));
  assert.equal(st.update(o.id, ['neu'], {status:'angenommen', by:'wn2'}), null, 'zwei Kassen nehmen nicht dieselbe Bestellung');
  st.update(o.id, ['angenommen'], {status:'bezahlt', receipt:'WN1-1001', place:'W5'});
  const g = st.get(o.id, o.secret);
  assert.equal(G.statusText(g).tone, 'ok');
  assert.ok(G.statusText(g).text.includes('Platz W5 (Why Not)'));
  assert.deepEqual(G.cartFrom(g), [{pid:'pils03', variant:null, qty:2}]);
  assert.throws(() => st.add('B', 'mond', [{pid:'pils03', qty:1}], menu));
  assert.throws(() => st.add('B', 'kerle', [], menu));
});
