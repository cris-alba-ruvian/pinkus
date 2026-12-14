/* Pinkus · Kern: Stammdaten, Ereignisse und Berechnungen.
   Reine Logik ohne Bildschirm, Speicher oder Netz. Läuft im Browser (window.PinkusCore)
   und in Node (require), damit die automatischen Tests (tests/) genau diesen Code prüfen. */
(function(root, factory){
  const api = factory();
  if(typeof module === "object" && module.exports) module.exports = api;
  else root.PinkusCore = api;
})(typeof self !== "undefined" ? self : this, function(){
"use strict";

/* ================= Stammdaten ================= */
const CATS = [
  {id:'fav', name:'Schnellwahl'},
  {id:'bier', name:'Bier'},
  {id:'wein', name:'Wein & Sekt'},
  {id:'aperitif', name:'Aperitif'},
  {id:'soft', name:'Alkoholfrei'},
  {id:'heiss', name:'Heißgetränke'},
  {id:'snack', name:'Snacks'},
];
const TAP = ['Glas kalt ausspülen','Schräg ansetzen und zu drei Vierteln füllen','Kurz setzen lassen, mit Schaumkrone bis zum Eichstrich auffüllen'];
const P = [
  {id:'pils03', cat:'bier', sum:'Gezapft', name:'Pils 0,3', sub:'vom Fass', price:350, glass:'pils', glassName:'Pilsglas 0,3 l', amount:'0,3 l (Eichstrich)', steps:TAP, allergens:'Gluten (Gerste)'},
  {id:'pils05', cat:'bier', sum:'Gezapft', name:'Pils 0,5', sub:'vom Fass', price:490, glass:'willi', glassName:'Willibecher 0,5 l', amount:'0,5 l (Eichstrich)', steps:TAP, allergens:'Gluten (Gerste)'},
  {id:'hemfl', cat:'bier', sum:'Flaschenbier', name:'Hemelinger', sub:'Flasche 0,33', price:350, glass:'bottle', glassName:'Flasche, Glas auf Wunsch', amount:'0,33 l', steps:['Gekühlt aus dem Kühlschrank','Öffnen und über den Tresen geben','Pilsglas nur auf Nachfrage dazu'], allergens:'Gluten (Gerste)'},
  {id:'hemfn', cat:'bier', sum:'Flaschenbier', name:'Fast Nix 0,0', sub:'alkoholfrei', price:350, glass:'bottle', glassName:'Flasche, Glas auf Wunsch', amount:'0,33 l', steps:['Gekühlt aus dem Kühlschrank','Öffnen und über den Tresen geben','Pilsglas nur auf Nachfrage dazu'], allergens:'Gluten (Gerste)', note:'Alkoholfrei.'},
  {id:'hefe', cat:'bier', sum:'Flaschenbier', name:'Hefeweizen', sub:'0,5', price:490, glass:'weizen', glassName:'Weizenglas 0,5 l', amount:'0,5 l', steps:['Glas kalt ausspülen','Flasche schräg und langsam einschenken','Rest in der Flasche schwenken und die Hefe obendrauf geben'], allergens:'Gluten (Weizen, Gerste)'},
  {id:'hefe0', cat:'bier', sum:'Flaschenbier', name:'Hefe alkoholfrei', sub:'0,5', price:490, glass:'weizen', glassName:'Weizenglas 0,5 l', amount:'0,5 l', steps:['Glas kalt ausspülen','Flasche schräg und langsam einschenken','Rest in der Flasche schwenken und die Hefe obendrauf geben'], allergens:'Gluten (Weizen, Gerste)', note:'Alkoholfrei.'},
  {id:'rot', cat:'wein', sum:'Wein', name:'Rotwein', sub:'Merlot · 0,2', price:550, glass:'wein', glassName:'Rotweinglas', amount:'0,2 l (Eichstrich)', steps:['Bis zum Eichstrich 0,2 l einschenken','Nicht kühlen, Zimmertemperatur'], allergens:'Sulfite'},
  {id:'weiss', cat:'wein', sum:'Wein', name:'Weißwein', sub:'Grauburgunder · 0,2', price:550, glass:'wein', glassName:'Weißweinglas', amount:'0,2 l (Eichstrich)', steps:['Gut gekühlt aus dem Kühlschrank','Bis zum Eichstrich 0,2 l einschenken'], allergens:'Sulfite'},
  {id:'rose', cat:'wein', sum:'Wein', name:'Roséwein', sub:'0,2', price:550, glass:'wein', glassName:'Weißweinglas', amount:'0,2 l (Eichstrich)', steps:['Gut gekühlt aus dem Kühlschrank','Bis zum Eichstrich 0,2 l einschenken'], allergens:'Sulfite'},
  {id:'pro01', cat:'wein', sum:'Prosecco', name:'Prosecco 0,1', sub:'Sektflöte', price:400, glass:'flute', glassName:'Sektflöte', amount:'0,1 l', steps:['Gut gekühlt','Langsam einschenken, damit nichts überschäumt'], allergens:'Sulfite'},
  {id:'pro02', cat:'wein', sum:'Prosecco', name:'Prosecco 0,2', sub:'auf Eis', price:750, glass:'ballon', glassName:'Weinglas mit Eis', amount:'0,2 l', steps:['Glas mit Eis füllen','0,2 l Prosecco langsam darübergießen'], allergens:'Sulfite'},
  {id:'aperol', cat:'aperitif', sum:'Aperitif', name:'Aperol Spritz', sub:'auf Eis', price:750, glass:'ballon', glassName:'Ballonglas', amount:'ca. 0,2 l', steps:['Glas mit Eis füllen','9 cl Prosecco','6 cl Aperol','3 cl Soda, kurz umrühren'], garnish:'Orangenscheibe', allergens:'Sulfite'},
  {id:'lillet', cat:'aperitif', sum:'Aperitif', name:'Lillet Wildberry', sub:'auf Eis', price:750, glass:'ballon', glassName:'Ballonglas', amount:'ca. 0,2 l', steps:['Glas mit Eis füllen','5 cl Lillet Blanc','10 cl Schweppes Wild Berry, kurz umrühren'], garnish:'Ein paar Beeren oder eine Gurkenscheibe', allergens:'Sulfite'},
  {id:'cola', cat:'soft', sum:'Alkoholfrei', name:'Cola', sub:'0,33', price:320, glass:'tumbler', glassName:'Longdrinkglas mit Eis', amount:'0,33 l Flasche', steps:['Glas mit 2–3 Eiswürfeln','Flasche öffnen und dazustellen'], garnish:'Zitronenscheibe auf Wunsch', allergens:'keine', note:'Enthält Koffein.'},
  {id:'colazero', cat:'soft', sum:'Alkoholfrei', name:'Cola Zero', sub:'0,33', price:320, glass:'tumbler', glassName:'Longdrinkglas mit Eis', amount:'0,33 l Flasche', steps:['Glas mit 2–3 Eiswürfeln','Flasche öffnen und dazustellen'], garnish:'Zitronenscheibe auf Wunsch', allergens:'keine', note:'Enthält Koffein, ohne Zucker.'},
  {id:'anjola', cat:'soft', sum:'Alkoholfrei', name:'Anjola', sub:'0,33', price:350, glass:'tumbler', glassName:'Longdrinkglas mit Eis', amount:'0,33 l Flasche', steps:['Glas mit 2–3 Eiswürfeln','Flasche öffnen und dazustellen'], allergens:'keine'},
  {id:'wasserm', cat:'soft', sum:'Alkoholfrei', name:'Wasser medium', sub:'0,25', price:280, glass:'tumbler', glassName:'Wasserglas', amount:'0,25 l Flasche', steps:['Flasche gekühlt öffnen','Glas dazu, Eis nur auf Wunsch'], allergens:'keine'},
  {id:'wassers', cat:'soft', sum:'Alkoholfrei', name:'Wasser still', sub:'0,25', price:280, glass:'tumbler', glassName:'Wasserglas', amount:'0,25 l Flasche', steps:['Flasche gekühlt öffnen','Glas dazu, Eis nur auf Wunsch'], allergens:'keine'},
  {id:'capp', cat:'heiss', sum:'Heißgetränke', name:'Cappuccino', sub:'', price:320, glass:'cup', glassName:'Cappuccinotasse mit Untertasse', amount:'ca. 180 ml', steps:['Espresso direkt in die vorgewärmte Tasse','Milch aufschäumen','Schaum aufgießen, Löffel auf die Untertasse'], allergens:'Milch'},
  {id:'espr', cat:'heiss', sum:'Heißgetränke', name:'Espresso', sub:'', price:230, glass:'espresso', glassName:'Espressotasse mit Untertasse', amount:'ca. 25 ml', steps:['Tasse vorwärmen','Einfacher Bezug','Kleines Glas Wasser auf Wunsch'], allergens:'keine'},
  {id:'latte', cat:'heiss', sum:'Heißgetränke', name:'Latte Macchiato', sub:'', price:380, glass:'latte', glassName:'Latte-Glas, langer Löffel', amount:'ca. 300 ml', steps:['Milch aufschäumen, Glas zu drei Vierteln füllen','Espresso langsam durch den Schaum gießen','Auf Untertasse mit langem Löffel'], allergens:'Milch'},
  {id:'creme', cat:'heiss', sum:'Heißgetränke', name:'Café Crème', sub:'', price:290, glass:'cup', glassName:'Große Kaffeetasse mit Untertasse', amount:'ca. 200 ml', steps:['Café-Crème-Bezug direkt in die Tasse','Milch und Zucker dazustellen'], allergens:'Milch (Kännchen)'},
  {id:'tee', cat:'heiss', sum:'Heißgetränke', name:'Tee', sub:'Sorte wählen', price:290, glass:'tea', glassName:'Teetasse mit Untertasse', amount:'ca. 250 ml', steps:['Teebeutel der gewählten Sorte in die Tasse','Mit heißem Wasser aufgießen','Untertasse für den Beutel, Zucker dazustellen'], allergens:'keine', variants:['Pfefferminz','Earl Grey','Grüner Tee','Kamille','Früchtetee','Rooibos']},
  {id:'kbrez', cat:'snack', sum:'Snacks', name:'Käsebrezel', sub:'', price:350, vat:7, glass:'plate', glassName:'Serviette', amount:'1 Stück', steps:['Mit der Zange aus der Auslage nehmen','Auf einer Serviette über den Tresen geben'], allergens:'Gluten (Weizen), Milch'},
  {id:'sbrez', cat:'snack', sum:'Snacks', name:'Salzbrezel', sub:'', price:250, vat:7, glass:'plate', glassName:'Serviette', amount:'1 Stück', steps:['Mit der Zange aus der Auslage nehmen','Auf einer Serviette über den Tresen geben'], allergens:'Gluten (Weizen)'},
];
P.forEach(p => { if(!p.vat) p.vat = 19; });
const PM = Object.fromEntries(P.map(p => [p.id, p]));
const SUM_ORDER = ['Gezapft','Flaschenbier','Wein','Prosecco','Aperitif','Alkoholfrei','Heißgetränke','Snacks'];
const FAV = {
  bar: ['pils03','pils05','aperol','pro01','weiss','rot','lillet','hefe','wasserm','cola','sbrez','kbrez'],
  kaffee: ['capp','latte','espr','creme','tee','pro01','wasserm','cola','kbrez','sbrez'],
};
const USERS = ['Alex','Jana','Mo','Sam','Kim','Robin'];
const DEV = {
  wn1:{name:'Why Not · Kasse 1', short:'Why Not 1', station:'whynot', drawer:'whynot'},
  wn2:{name:'Why Not · Kasse 2', short:'Why Not 2', station:'whynot', drawer:'whynot'},
  kerle:{name:'Kerle', short:'Kerle', station:'kerle', drawer:'kerle'},
  kaffee:{name:'Kaffeebar', short:'Kaffeebar', station:'kaffee', drawer:'kaffee'},
};
const STATION = {whynot:'Why Not', kerle:'Kerle', kaffee:'Kaffeebar'};
const DRAWER = {
  whynot:{name:'Why Not', sub:'Kasse 1 + 2'},
  kerle:{name:'Kerle', sub:''},
  kaffee:{name:'Kaffeebar', sub:''},
};
const PAYNAME = {bar:'Bar', karte:'Karte', personal:'Personal', kuenstler:'Künstler'};
const DENOMS = [5000,2000,1000,500,200,100,50,20,10,5,2,1];

/* ================= Hilfen ================= */
const EUR = c => (c/100).toLocaleString('de-DE',{style:'currency',currency:'EUR'});
const NUM = c => (c/100).toLocaleString('de-DE',{minimumFractionDigits:2,maximumFractionDigits:2});
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
const hm = ts => new Date(ts).toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit'});
const hms = ts => new Date(ts).toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0);
const lineName = (p, variant) => variant ? `${p.name} · ${variant}` : p.name;
const isMulti = pl => pl === 'AW' || pl === 'AK';
const placeLabel = pl => pl === 'AW' ? 'Abholung Why Not' : pl === 'AK' ? 'Abholung Kerle' : pl;
const placeShort = pl => pl === 'AW' || pl === 'AK' ? 'Abh.' : pl;
const areaOf = pl => (pl[0] === 'K' || pl === 'AK') ? 'kerle' : 'whynot';
const placeSort = pl => pl[0] === 'W' ? +pl.slice(1) : pl[0] === 'K' ? 100 + +pl.slice(1) : 200;
function prepOf(p, place, ev){ return (p.cat === 'heiss' && ev.kaffeeOpen) ? 'kaffee' : areaOf(place); }
function oStatus(o){ return o.served ? 'served' : o.lines.every(l => l.done) ? 'ready' : 'paid'; }
const ST_LABEL = {paid:'Offen', ready:'Fertig', served:'Auf dem Tisch'};

function mulberry32(a){ return function(){ a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

/* ================= Ereignisse ================= */
/* Die Kasse speichert keinen Gesamtstand mehr, sondern unveränderliche Ereignisse („Beleg gebucht“, „Zeile abgehakt“ …).
   Der sichtbare Stand S wird daraus berechnet (reduce). Vorteile:
   - offline weiterbuchen: neue Ereignisse warten lokal, bis der Server sie bekommt (Schritt 3)
   - Abgleich ist nur noch „Ereignisse austauschen“; jedes Gerät berechnet denselben Stand
   - Belege sind von Natur aus nur anhängbar, nie änderbar (GoBD-freundlich) */
const SCHEMA = 3;
// App-Version: steht im Tab „Abend“ und wird dem Server gemeldet (Support: welches Tablet hat welchen Stand?)
const APP_VERSION = '2026.12.14';
// Jede Kasse zählt ihre eigenen Belegnummern. Dadurch gibt es offline keine Kollision zwischen Tablets.
const DEVCODE = {wn1:'WN1', wn2:'WN2', kerle:'KER', kaffee:'KAF'};
const receiptId = (dev, n) => DEVCODE[dev] + '-' + n;
const uid = () => (globalThis.crypto && globalThis.crypto.randomUUID) ? globalThis.crypto.randomUUID() : 'e' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);

function initialState(){
  return {
    v:SCHEMA, receipts:[], orders:[], counters:{}, conflicts:0,
    ev:{start:'19:30', pause:'20:45', kaffeeOpen:true, kerleSlots:10},
    drawers:{
      whynot:{float:15000, moves:[], counted:null, closed:null},
      kerle:{float:10000, moves:[], counted:null, closed:null},
      kaffee:{float:8000, moves:[], counted:null, closed:null},
    },
    zClosed:null,
  };
}

const findOrder = (S, id) => S.orders.find(o => o.id === id);
// Ein Tablet, das offline war, kann Buchungen nachreichen, die erst NACH dem Kassen- oder Tagesabschluss beim
// Server ankommen. Bezahlt ist bezahlt: sie bleiben erhalten, werden aber markiert und im Tab „Abend“ gemeldet.
const lateFor = (S, drawer) => S.zClosed ? 'nach Tagesabschluss' : (S.drawers[drawer] && S.drawers[drawer].closed) ? 'nach Kassenabschluss' : null;
// Jede Funktion wendet genau ein Ereignis an. Ereignisse sind selbsterklärend (enthalten alle Beträge),
// damit sie auf jedem Gerät zum gleichen Ergebnis führen, egal wann sie dort ankommen.
const REDUCE = {
  sale(S, e, d){
    const r = {nr:receiptId(e.dev, d.n), n:d.n, ts:e.ts, dev:e.dev, drawer:d.drawer, user:e.user, lines:d.lines, total:d.total, pay:d.pay, kind:d.kind};
    if(d.pay === 'bar'){ r.given = d.given; r.change = d.change; }
    // Gleiche Nummer zweimal (zwei Geräte als dieselbe Kasse angemeldet): nichts verwerfen, sichtbar markieren
    if(S.receipts.some(x => x.nr === r.nr)){ r.nr += '·' + e.id.slice(0, 4); r.conflict = 'Nummer doppelt'; }
    const late = lateFor(S, d.drawer); if(late){ r.late = late; r.conflict = r.conflict || late; }
    if(d.order){
      const o = {id:r.nr, nr:r.nr, place:d.order.place, name:d.order.name, ts:e.ts, dev:e.dev, receiptNr:r.nr,
        lines:d.order.lines.map(l => ({...l, done:false})), served:false};
      // Offline können zwei Kassen denselben Platz vergeben. Bezahlt ist bezahlt: beide behalten, Konflikt anzeigen.
      if(!isMulti(o.place) && S.orders.some(x => x.place === o.place)) o.conflict = 'Platz doppelt';
      S.orders.push(o); r.orderId = o.id;
    }
    S.receipts.push(r);
  },
  storno(S, e, d){
    const r = {nr:receiptId(e.dev, d.n), n:d.n, ts:e.ts, dev:e.dev, drawer:d.drawer, user:e.user, lines:d.lines, total:d.total, pay:d.pay,
      kind:'storno', stornoOf:d.of, given:d.total, change:0};
    if(S.receipts.some(x => x.nr === r.nr)){ r.nr += '·' + e.id.slice(0, 4); r.conflict = 'Nummer doppelt'; }
    const orig = S.receipts.find(x => x.nr === d.of);
    if(orig && !orig.stornoBy){ orig.stornoBy = r.nr; if(orig.orderId) S.orders = S.orders.filter(o => o.id !== orig.orderId); }
    else r.conflict = 'schon storniert';
    const late = lateFor(S, d.drawer); if(late){ r.late = late; r.conflict = r.conflict || late; }
    S.receipts.push(r);
  },
  // Abhaken setzt einen Zielzustand statt umzuschalten: zwei gleichzeitige Tipps heben sich nicht auf
  line(S, e, d){ const o = findOrder(S, d.order), l = o && o.lines[d.i]; if(!l) return; l.done = d.done; if(!d.done) o.served = false; },
  allDone(S, e, d){ const o = findOrder(S, d.order); if(o) o.lines.forEach(l => { if(d.f === 'alle' || l.prep === d.f) l.done = true; }); },
  served(S, e, d){
    const o = findOrder(S, d.order); if(!o) return;
    if(d.served){ o.lines.forEach(l => l.done = true); o.served = true; o.servedTs = e.ts; } else o.served = false;
  },
  setting(S, e, d){
    S.ev[d.k] = d.v;
    // offene Heißgetränke neu verteilen, wenn die Kaffeebar auf- oder zumacht
    if(d.k === 'kaffeeOpen') S.orders.forEach(o => o.lines.forEach(l => { if(!l.done) l.prep = prepOf(PM[l.pid], o.place, S.ev); }));
  },
  drawerMove(S, e, d){
    const dr = S.drawers[d.dk], m = {dir:d.dir, amt:d.amt, reason:d.reason, ts:e.ts, user:e.user};
    const late = lateFor(S, d.dk); if(late) m.late = late; else dr.counted = null; // abgeschlossene Zählung bleibt stehen
    dr.moves.push(m);
  },
  drawerCount(S, e, d){ S.drawers[d.dk].counted = d.counted; },
  drawerClose(S, e, d){ const dr = S.drawers[d.dk]; if(!dr.closed) dr.closed = e.ts; },
  // Der Z-Bon friert die Summen zum Zeitpunkt des Abschlusses ein (d.snap); Spätankömmlinge ändern ihn nicht mehr
  zClose(S, e, d){ if(!S.zClosed){ S.zClosed = e.ts; if(d.snap) S.zSnap = d.snap; } },
  // „Neuer Abend“: Belege, Bestellungen und Kassetten starten leer; Belegnummern und Einstellungen laufen weiter
  dayOpen(S, e){
    const keep = {counters:S.counters, ev:S.ev, dayStart:e.ts};
    Object.keys(S).forEach(k => delete S[k]);
    Object.assign(S, initialState(), keep);
  },
};
// Reihenfolge: zuerst was der Server schon nummeriert hat (seq), dann lokal Wartendes nach Zeit
const evOrder = (a, b) => ((a.seq || Infinity) - (b.seq || Infinity)) || (a.ts - b.ts) || (a.id < b.id ? -1 : 1);
// onSkip(e, err): optional, meldet ein Ereignis, das nicht angewendet werden konnte (Fehlerprotokoll)
function reduce(events, baseCounters, onSkip){
  const st = initialState();
  if(baseCounters) Object.keys(baseCounters).forEach(k => { st.counters[k] = +baseCounters[k] || 1000; });
  events.slice().sort(evOrder).forEach(e => {
    const f = REDUCE[e.type];
    if(!f) return; // unbekannte Ereignisse (neuere App-Version) überspringen statt abzustürzen
    try { f(st, e, e.data || {}); }
    catch(err){ if(onSkip) onSkip(e, err); else console.warn('Pinkus: Ereignis übersprungen', e, err); }
    if((e.type === 'sale' || e.type === 'storno') && e.data && +e.data.n > 0) st.counters[e.dev] = Math.max(st.counters[e.dev] || 1000, +e.data.n);
  });
  st.late = st.receipts.filter(r => r.late).length + Object.values(st.drawers).reduce((n, dr) => n + dr.moves.filter(m => m.late).length, 0);
  st.conflicts = st.receipts.filter(r => r.conflict).length + st.orders.filter(o => o.conflict).length
    + Object.values(st.drawers).reduce((n, dr) => n + dr.moves.filter(m => m.late).length, 0);
  return st;
}

/* ================= Berechnungen (aus dem Stand S) ================= */
function drawerActive(S, dk){ return dk !== 'kaffee' || S.ev.kaffeeOpen || S.receipts.some(r => r.drawer === 'kaffee'); }
// Soll-Bestand einer Kassette. Zählt alles, was gebucht ist, auch Spätankömmlinge: das Geld liegt ja in der Kassette.
function dStats(S, dk){
  const rs = S.receipts.filter(r => r.drawer === dk);
  const dr = S.drawers[dk];
  const bar = sum(rs.filter(r => r.pay === 'bar'), r => r.total);
  const karte = sum(rs.filter(r => r.pay === 'karte'), r => r.total);
  const ins = sum(dr.moves.filter(m => m.dir === 'in'), m => m.amt);
  const outs = sum(dr.moves.filter(m => m.dir === 'out'), m => m.amt);
  const special = rs.filter(r => r.pay === 'personal' || r.pay === 'kuenstler');
  return {n: rs.filter(r => r.kind === 'sale').length, bar, karte, ins, outs, soll: dr.float + bar + ins - outs,
    specialN: special.filter(r => r.kind === 'special').length, specialVal: sum(special, r => r.total)};
}
// Umsatzsteuer je Satz aus Bruttobeträgen (Cent). Gerundet wird einmal je Steuersatz, nicht je Zeile.
function vatSplit(receipts){
  const b = {19:0, 7:0};
  receipts.forEach(r => r.lines.forEach(l => { b[l.vat] = (b[l.vat] || 0) + l.qty * l.price; }));
  return Object.keys(b).sort((a, c) => c - a).map(rate => {
    const gross = b[rate], net = Math.round(gross * 100 / (100 + +rate));
    return {rate:+rate, gross, net, tax:gross - net};
  });
}
function dayStats(S){
  const rev = S.receipts.filter(r => r.pay === 'bar' || r.pay === 'karte');
  const storno = S.receipts.filter(r => r.kind === 'storno');
  const special = S.receipts.filter(r => r.pay === 'personal' || r.pay === 'kuenstler');
  return {
    gross: sum(rev, r => r.total), vat: vatSplit(rev),
    bar: sum(rev.filter(r => r.pay === 'bar'), r => r.total), karte: sum(rev.filter(r => r.pay === 'karte'), r => r.total),
    byDrawer: Object.keys(DRAWER).map(dk => ({dk, total: sum(rev.filter(r => r.drawer === dk), r => r.total)})),
    stornoN: storno.length, stornoVal: -sum(storno.filter(r => r.pay === 'bar' || r.pay === 'karte'), r => r.total),
    specialN: special.filter(r => r.kind === 'special').length, specialVal: sum(special, r => r.total),
    receipts: S.receipts.filter(r => r.kind === 'sale').length, pause: S.orders.length,
  };
}

/* ================= Beispieldaten (als Ereignisse) ================= */
function seedEvents(){
  const R = mulberry32(20261023);
  const pick = a => a[Math.floor(R() * a.length)];
  const base = new Date(); base.setHours(0,0,0,0);
  const at = (h, m) => base.getTime() + (h * 60 + m) * 60000;
  const ev0 = initialState().ev;
  const counter = {}, next = dev => (counter[dev] = (counter[dev] || 1000) + 1);
  const out = [];
  const mk = (type, dev, user, ts, data) => { const e = {id:uid(), type, dev, user, ts, data, src:'demo', seq:null}; out.push(e); return e; };
  const sales = [];
  const devs = ['wn1','wn1','wn2','wn2','kerle','kerle','kaffee'];
  for(let i = 0; i < 34; i++){
    const dev = pick(devs);
    const pool = FAV[DEV[dev].station === 'kaffee' ? 'kaffee' : 'bar'];
    const n = 1 + Math.floor(R() * 3);
    const lines = [];
    for(let j = 0; j < n; j++){
      const pid = pick(pool), p = PM[pid];
      const variant = p.variants ? pick(p.variants) : null;
      const ex = lines.find(l => l.pid === pid && l.variant === variant);
      if(ex) ex.qty++; else lines.push({pid, variant, qty: R() < .3 ? 2 : 1});
    }
    sales.push({t: at(18,30) + Math.floor(R() * 55 * 60) * 1000, dev, lines, pay: R() < .58 ? 'bar' : 'karte'});
  }
  const PO = [
    ['W2','Brandt',[['pils03',2],['weiss',1],['sbrez',1]],'ready'],
    ['W3','',[['aperol',2]],'ready'],
    ['W5','Okafor',[['capp',2],['kbrez',2]],'part'],
    ['W7','Meyer',[['pro01',4]],''],
    ['W8','',[['pils05',1],['rot',1]],''],
    ['W11','Sommer',[['aperol',1],['lillet',1],['wasserm',2]],''],
    ['W12','',[['tee',1,'Pfefferminz'],['tee',1,'Earl Grey'],['latte',1]],''],
    ['W15','Chor',[['pils03',4],['hefe',2],['cola',1]],''],
    ['K1','',[['pils03',2]],'part'],
    ['K2','Lange',[['weiss',2],['wassers',1]],''],
    ['K4','',[['capp',1],['espr',1],['sbrez',2]],''],
    ['K6','Yilmaz',[['pils05',2],['hemfn',1]],''],
    ['AW','Petersen',[['aperol',2],['tee',1,'Kamille']],''],
  ];
  PO.forEach(([place, name, items, mode], i) => {
    const dev = areaOf(place) === 'kerle' ? 'kerle' : (i % 2 ? 'wn2' : 'wn1');
    sales.push({t: at(18,41) + i * 197000, dev, lines: items.map(([pid, qty, variant]) => ({pid, qty, variant: variant || null})), pay: i % 3 ? 'karte' : 'bar', place, name, mode});
  });
  sales.sort((a, b) => a.t - b.t);
  let stornoDone = false;
  sales.forEach((s, idx) => {
    const lines = s.lines.map(l => { const p = PM[l.pid]; return {pid:l.pid, name:lineName(p, l.variant), variant:l.variant, qty:l.qty, price:p.price, vat:p.vat}; });
    const total = sum(lines, l => l.qty * l.price);
    const d = {n:next(s.dev), drawer:DEV[s.dev].drawer, pay:s.pay, kind:'sale', lines, total};
    if(s.pay === 'bar'){
      const opts = [Math.ceil(total / 100) * 100, Math.ceil(total / 500) * 500, Math.ceil(total / 1000) * 1000, 2000, 5000].filter(x => x >= total);
      d.given = pick(opts); d.change = d.given - total;
    }
    if(s.place){
      d.order = {place:s.place, name:s.name, lines: lines.map(l => ({pid:l.pid, name:l.name, variant:l.variant, qty:l.qty, prep:prepOf(PM[l.pid], s.place, ev0)}))};
      lines.forEach(l => l.pause = true);
    }
    const user = pick(USERS);
    mk('sale', s.dev, user, s.t, d);
    const oid = receiptId(s.dev, d.n);
    if(s.mode === 'ready') d.order.lines.forEach((l, i) => mk('line', s.dev, user, s.t + 60000 + i, {order:oid, i, done:true}));
    if(s.mode === 'part') mk('line', s.dev, user, s.t + 60000, {order:oid, i:0, done:true});
    // ein Storno, damit der Abschluss etwas zeigt
    if(!stornoDone && !s.place && s.pay === 'bar' && idx > 10){
      stornoDone = true;
      mk('storno', s.dev, user, s.t + 90000, {n:next(s.dev), of:oid, drawer:d.drawer, pay:'bar', lines: lines.map(l => ({...l, qty:-l.qty})), total:-total});
    }
  });
  // eine Künstlerversorgung
  mk('sale', 'kerle', 'Mo', at(19,2), {n:next('kerle'), drawer:'kerle', pay:'kuenstler', kind:'special', lines:[{pid:'wasserm', name:'Wasser medium', variant:null, qty:2, price:280, vat:19}], total:560});
  return out;
}

return {CATS, TAP, P, PM, SUM_ORDER, FAV, USERS, DEV, STATION, DRAWER, PAYNAME, DENOMS, EUR, NUM, esc, hm, hms, sum, lineName, isMulti, placeLabel, placeShort, areaOf, placeSort, prepOf, oStatus, ST_LABEL, mulberry32, SCHEMA, DEVCODE, receiptId, uid, initialState, findOrder, REDUCE, evOrder, reduce, seedEvents, APP_VERSION, lateFor, drawerActive, dStats, vatSplit, dayStats};
});
