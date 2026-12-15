/* Pinkus · Gäste-Bestellung
   Gäste bestellen am Handy Getränke für die Pause und bezahlen an der Theke. Eine Gastbestellung ist KEIN Umsatz:
   die Kasse übernimmt sie als normalen Pausen-Bon und kassiert wie gewohnt (mit TSE). Hier liegt, was Gast-Seite,
   Kasse und Tests gemeinsam brauchen. Der Server prüft Preise und Mengen unabhängig davon noch einmal.
   Läuft im Browser (window.PinkusGuest) und in Node (require) für die Tests. */
(function(root, factory){
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./core.js') : root.PinkusCore);
  if(node) module.exports = api; else root.PinkusGuest = api;
})(typeof self !== 'undefined' ? self : this, function(C){
'use strict';

const AREAS = {whynot:'Why Not', kerle:'Kerle', kaffee:'Kaffeebar'};
const MAX_LINES = 15, MAX_QTY = 10, MAX_NAME = 30;
const STATUS = ['neu', 'angenommen', 'bezahlt', 'abgelehnt'];

// Karte für Gäste: nur was im Verkauf ist, in der Reihenfolge der Kategorien
function menuFrom(products){
  const order = C.CATS.map(c => c.id);
  return (products || []).filter(p => p && p.active !== false && p.id && p.name && p.price > 0)
    .map(p => ({id:p.id, name:p.name, sub:p.sub || '', price:+p.price, cat:p.cat, stations:Array.isArray(p.stations) && p.stations.length ? p.stations.slice() : ['bar', 'kaffee'], variants:Array.isArray(p.variants) ? p.variants.slice() : []}))
    .sort((a, b) => (order.indexOf(a.cat) - order.indexOf(b.cat)) || 0);
}

/* Bestellung prüfen und mit den Preisen der Karte rechnen (nie mit Preisen vom Handy).
   lines: [{pid, variant, qty}] → {lines:[{pid, name, variant, qty, price}], total, errors} */
function normalize(lines, menu){
  const errors = [], out = [];
  const byId = {}; (menu || []).forEach(p => { byId[p.id] = p; });
  (Array.isArray(lines) ? lines : []).forEach(l => {
    const p = l && byId[l.pid];
    const qty = Math.floor(+(l && l.qty));
    if(!p){ errors.push('Ein Getränk gibt es nicht mehr auf der Karte.'); return; }
    if(!(qty >= 1 && qty <= MAX_QTY)){ errors.push(`${p.name}: 1 bis ${MAX_QTY} Stück`); return; }
    const variant = p.variants.length ? (p.variants.includes(l.variant) ? l.variant : null) : null;
    if(p.variants.length && !variant){ errors.push(`${p.name}: bitte eine Sorte wählen`); return; }
    const ex = out.find(x => x.pid === p.id && x.variant === variant);
    if(ex) ex.qty = Math.min(MAX_QTY, ex.qty + qty);
    else out.push({pid:p.id, name:variant ? `${p.name} · ${variant}` : p.name, variant, qty, price:p.price});
  });
  if(!out.length && !errors.length) errors.push('Noch nichts ausgewählt.');
  if(out.length > MAX_LINES) errors.push(`Höchstens ${MAX_LINES} verschiedene Getränke pro Bestellung.`);
  return {lines:out, total:out.reduce((s, l) => s + l.qty * l.price, 0), errors};
}
// Was eine Theke verkauft (Why Not und Kerle: „bar“, Kaffeebar: „kaffee“)
const menuFor = (menu, area) => (menu || []).filter(p => p.stations.includes(area === 'kaffee' ? 'kaffee' : 'bar'));
const areasFor = kaffee => Object.keys(AREAS).filter(a => a !== 'kaffee' || kaffee !== false);
const cleanName = s => String(s || '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);

// „W5“ versteht kein Gast: Platzschild plus Theke
const placeText = p => /^W\d+$/.test(p) ? `Platz ${p} (${AREAS.whynot})` : /^K\d+$/.test(p) ? `Platz ${p} (${AREAS.kerle})` : p;
// Text für den Gast je Stand
function statusText(o){
  const area = AREAS[o.area] || 'Theke';
  switch(o.status){
    case 'neu': return {title:'Bestellung ist angekommen', text:`Bitte an der Theke ${area} bezahlen und dabei den Code nennen.`, tone:'wait'};
    case 'angenommen': return {title:'Wird gerade kassiert', text:`Die Theke ${area} hat Ihre Bestellung geöffnet.`, tone:'wait'};
    case 'bezahlt': return {title:'Bezahlt, danke!', text:o.place ? `Ihre Getränke stehen in der Pause bereit: ${placeText(o.place)}.` : 'Ihre Getränke stehen in der Pause bereit.', tone:'ok'};
    case 'abgelehnt': return {title:'Nicht angenommen', text:o.reason || 'Bitte an der Theke nachfragen.', tone:'bad'};
    default: return {title:'Unbekannt', text:'', tone:'bad'};
  }
}

// Für die Kasse: Bestellung → Bon-Zeilen für die Pause
const cartFrom = o => (o.lines || []).map(l => ({pid:l.pid, variant:l.variant || null, qty:l.qty}));
// Ist die Bestellung für diese Theke?
const forDrawer = (o, drawer) => o.area === drawer;

/* Demo ohne Server: Bestellungen liegen im Browser (localStorage), Gast-Seite und Kasse im selben Browser.
   store: {getItem, setItem}. */
const DEMOKEY = 'pinkus-gast-demo', DEMOSTATE = 'pinkus-gast-demo-stand'; // Stand: {open, kaffee}
function demoStore(store){
  const read = () => { try { return JSON.parse(store.getItem(DEMOKEY) || '[]'); } catch(e){ return []; } };
  const write = list => store.setItem(DEMOKEY, JSON.stringify(list.slice(-200)));
  const rnd = n => Math.floor(Math.random() * n);
  return {
    list: read,
    add(name, area, lines, menu){
      const n = normalize(lines, menuFor(menu, area));
      if(n.errors.length) throw new Error(n.errors[0]);
      if(!AREAS[area]) throw new Error('Bitte eine Theke wählen.');
      const all = read();
      let code; do { code = String(1000 + rnd(9000)); } while(all.some(o => o.code === code && o.status === 'neu'));
      const o = {id:C.uid(), secret:C.uid(), code, name:cleanName(name), area, lines:n.lines, total:n.total, status:'neu', created:Date.now()};
      write(all.concat([o]));
      return o;
    },
    get(id, secret){ return read().find(o => o.id === id && o.secret === secret) || null; },
    update(id, from, patch){
      const all = read(), o = all.find(x => x.id === id);
      if(!o || (from && !from.includes(o.status))) return null;
      Object.assign(o, patch, {updated:Date.now()});
      write(all);
      return o;
    },
  };
}

return {AREAS, MAX_LINES, MAX_QTY, MAX_NAME, STATUS, menuFrom, menuFor, areasFor, normalize, cleanName, statusText, cartFrom, forDrawer, demoStore, DEMOKEY, DEMOSTATE};
});
