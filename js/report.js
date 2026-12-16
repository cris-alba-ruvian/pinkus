/* Pinkus · Auswertungen
   Teilt Buchungen an jedem „Neuer Abend“ in Abende und rechnet jeden Abend mit demselben Rechenkern wie die Kasse
   (PinkusCore.reduce). Auswertung, Z-Bon und Export können dadurch nicht auseinanderlaufen.
   Läuft im Browser (window.PinkusReport) und in Node (require) für die Tests. */
(function(root, factory){
  const core = (typeof module === 'object' && module.exports) ? require('./core.js') : root.PinkusCore;
  const api = factory(core);
  if(typeof module === 'object' && module.exports) module.exports = api;
  else root.PinkusReport = api;
})(typeof self !== 'undefined' ? self : this, function(C){
'use strict';
const {sum, reduce, evOrder, dayStats, vatSplit, prod, DEV, DRAWER, PAYNAME} = C;

// Ein Abend gehört zum Kalendertag, an dem er beginnt: Buchungen bis 6 Uhr morgens zählen zum Vortag
const DAY_SHIFT = 6 * 3600 * 1000;
const pad = n => String(n).padStart(2, '0');
function dateKey(ts){ const d = new Date(ts - DAY_SHIFT); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
// Zeitraum [von, bis] als Kalendertage → Zeitstempel für die Server-Abfrage
function rangeTs(from, to){
  const [y1, m1, d1] = from.split('-').map(Number), [y2, m2, d2] = to.split('-').map(Number);
  return {from: new Date(y1, m1 - 1, d1).getTime() + DAY_SHIFT, to: new Date(y2, m2 - 1, d2 + 1).getTime() + DAY_SHIFT};
}

// Artikel einer Zeile: aktueller Name aus der Karte, sonst der Name auf dem Beleg (ohne Sorte)
function itemOf(l){
  const p = prod(l.pid);
  const name = !p.unknown ? p.name : (l.variant && String(l.name).endsWith(' · ' + l.variant) ? String(l.name).slice(0, -(l.variant.length + 3)) : l.name);
  return {key: l.pid || name, name, cat: p.unknown ? '' : p.cat};
}
const isRevenue = r => r.pay === 'bar' || r.pay === 'karte';

/* Buchungen → Abende. onSkip wie bei reduce. Abende ohne Belege (z. B. nur „Neuer Abend“) entfallen. */
function splitEvenings(events, onSkip){
  const segs = [], segOf = new Map();
  let cur = [];
  events.slice().sort(evOrder).forEach(e => {
    if(e.type === 'dayOpen' && cur.length){ segs.push(cur); cur = []; }
    // Signatur zum Abend ihres Belegs, auch wenn inzwischen ein neuer Abend begonnen hat
    const home = e.type === 'tse' && e.data && segOf.get(e.data.ev);
    if(e.type === 'sale' || e.type === 'storno') segOf.set(e.id, cur);
    (home || cur).push(e);
  });
  if(cur.length) segs.push(cur);
  return segs.map(seg => evening(reduce(seg, null, onSkip), seg)).filter(Boolean);
}

function evening(S, seg){
  if(!S.receipts.length) return null;
  const ds = dayStats(S);
  const rs = S.receipts, first = Math.min(...rs.map(r => r.ts)), last = Math.max(...rs.map(r => r.ts));
  const rev = rs.filter(isRevenue);
  const products = {};
  rev.forEach(r => r.lines.forEach(l => {
    const it = itemOf(l);
    const p = products[it.key] || (products[it.key] = {key:it.key, name:it.name, cat:it.cat, qty:0, gross:0});
    p.qty += l.qty; p.gross += l.qty * l.price;
  }));
  const byDev = {}, byUser = {}, byHour = {};
  rev.forEach(r => {
    byDev[r.dev] = (byDev[r.dev] || 0) + r.total;
    byUser[r.user] = (byUser[r.user] || 0) + r.total;
    const h = new Date(r.ts).getHours();
    const b = byHour[h] || (byHour[h] = {n:0, gross:0});
    if(r.kind === 'sale') b.n++;
    b.gross += r.total;
  });
  const signable = rs.filter(r => r.kind !== 'special' || r.tse);
  return {
    id: seg[0].id, date: dateKey(first), start: first, end: last, zAt: S.zClosed || null,
    gross: ds.gross, net: sum(ds.vat, v => v.net), vat: ds.vat, bar: ds.bar, karte: ds.karte,
    receipts: ds.receipts, stornoN: ds.stornoN, stornoVal: ds.stornoVal, specialN: ds.specialN, specialVal: ds.specialVal,
    byDrawer: ds.byDrawer, byDev, byUser, byHour, products,
    tse: {signed: signable.filter(r => r.tse && !r.tse.failed).length, failed: signable.filter(r => r.tse && r.tse.failed).length,
      missing: signable.filter(r => !r.tse).length},
    late: S.late, conflicts: S.conflicts,
    list: rs, // die Belege selbst (für Export und DSFinV-K)
  };
}

const addInto = (dst, src, f) => Object.keys(src).forEach(k => { dst[k] = f(dst[k], src[k]); });
/* Mehrere Abende zusammenfassen */
function summarize(evs){
  const out = {evenings: evs.length, gross:0, net:0, bar:0, karte:0, receipts:0, stornoN:0, stornoVal:0, specialN:0, specialVal:0,
    byDev:{}, byUser:{}, byHour:{}, byDrawer:{}, products:{}, tse:{signed:0, failed:0, missing:0}, late:0, noZ:0};
  const lists = [];
  evs.forEach(e => {
    ['gross', 'net', 'bar', 'karte', 'receipts', 'stornoN', 'stornoVal', 'specialN', 'specialVal', 'late'].forEach(k => { out[k] += e[k]; });
    if(!e.zAt) out.noZ++;
    ['signed', 'failed', 'missing'].forEach(k => { out.tse[k] += e.tse[k]; });
    addInto(out.byDev, e.byDev, (a, b) => (a || 0) + b);
    addInto(out.byUser, e.byUser, (a, b) => (a || 0) + b);
    addInto(out.byHour, e.byHour, (a, b) => ({n:(a ? a.n : 0) + b.n, gross:(a ? a.gross : 0) + b.gross}));
    e.byDrawer.forEach(d => { out.byDrawer[d.dk] = (out.byDrawer[d.dk] || 0) + d.total; });
    addInto(out.products, e.products, (a, b) => a ? {...a, qty:a.qty + b.qty, gross:a.gross + b.gross} : {...b});
    lists.push(e.list.filter(isRevenue));
  });
  out.vat = vatSplit(lists.flat()); // je Satz einmal gerundet, wie auf dem Z-Bon
  out.net = sum(out.vat, v => v.net);
  out.avg = out.receipts ? Math.round(out.gross / out.receipts) : 0;
  out.productList = Object.values(out.products).filter(p => p.qty || p.gross).sort((a, b) => b.gross - a.gross || b.qty - a.qty);
  return out;
}

/* Zeiträume für die Auswahl. today: 'YYYY-MM-DD' (Abend-Kalendertag). */
function presets(today){
  const [y, m, d] = today.split('-').map(Number);
  const fmt = dt => `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
  const day = (dy, dm = 0, dd = 0) => fmt(new Date(y + dy, m - 1 + dm, d + dd));
  return [
    {id:'heute', name:'Heute', from: today, to: today},
    {id:'7', name:'Letzte 7 Tage', from: day(0, 0, -6), to: today},
    {id:'monat', name:'Dieser Monat', from: fmt(new Date(y, m - 1, 1)), to: today},
    {id:'vormonat', name:'Letzter Monat', from: fmt(new Date(y, m - 2, 1)), to: fmt(new Date(y, m - 1, 0))},
    {id:'jahr', name:'Dieses Jahr', from: `${y}-01-01`, to: today},
  ];
}

/* Beispiel-Spielzeit für den Demo-Betrieb: frühere Abende (Mi–So), damit die Auswertung etwas zeigt.
   Deterministisch, wird nirgends gespeichert. Die echten Buchungen von heute kommen in der App dazu. */
function demoHistory(today, days){
  const R = C.mulberry32(77031);
  const pick = a => a[Math.floor(R() * a.length)];
  const [y, m, d] = today.split('-').map(Number);
  const out = [], counter = {wn1:5000, wn2:5000, kerle:5000, kaffee:5000};
  let id = 0;
  const mk = (type, dev, user, ts, data) => { out.push({id:'demo-hist-' + String(++id).padStart(7, '0'), type, dev, user, ts, data, src:'demo', seq:null}); };
  const pools = {bar: C.assortmentFor('bar'), kaffee: C.assortmentFor('kaffee')};
  const favs = {bar: C.favsFor('bar'), kaffee: C.favsFor('kaffee')};
  for(let k = days; k >= 1; k--){
    const date = new Date(y, m - 1, d - k);
    const wd = date.getDay(); // 0 = So
    if(wd === 1 || wd === 2) continue; // Mo, Di spielfrei
    const t0 = date.getTime();
    const at = (h, min) => t0 + (h * 60 + min) * 60000;
    mk('dayOpen', 'wn1', 'Alex', at(17, 0), {});
    const n = Math.round((wd === 6 ? 120 : wd === 5 ? 100 : 70) * (0.75 + R() * 0.5));
    for(let i = 0; i < n; i++){
      const dev = pick(['wn1', 'wn1', 'wn2', 'wn2', 'kerle', 'kerle', 'kaffee']);
      const st = dev === 'kaffee' ? 'kaffee' : 'bar';
      const inPause = R() < 0.45;
      const ts = inPause ? at(20, 45) + Math.floor(R() * 22 * 60000) : at(18, 30) + Math.floor(R() * 58 * 60000);
      const lines = [];
      const nl = 1 + Math.floor(R() * R() * 4);
      for(let j = 0; j < nl; j++){
        const p = R() < 0.75 && favs[st].length ? pick(favs[st]) : pick(pools[st]);
        if(!p) continue;
        const variant = p.variants && p.variants.length ? pick(p.variants) : null;
        const ex = lines.find(l => l.pid === p.id && l.variant === variant);
        if(ex) ex.qty++;
        else lines.push({pid:p.id, name:C.lineName(p, variant), variant, qty: R() < 0.25 ? 2 : 1, price:p.price, vat:p.vat});
      }
      if(!lines.length) continue;
      const total = sum(lines, l => l.qty * l.price);
      const pay = R() < 0.45 ? 'bar' : 'karte';
      const data = {n: ++counter[dev], drawer: DEV[dev].drawer, pay, kind:'sale', lines, total};
      if(pay === 'bar'){ data.given = Math.ceil(total / 500) * 500; data.change = data.given - total; }
      const user = pick(C.USERS);
      mk('sale', dev, user, ts, data);
      if(R() < 0.015) mk('storno', dev, user, ts + 60000, {n: ++counter[dev], of: C.receiptId(dev, data.n), drawer:data.drawer, pay,
        lines: lines.map(l => ({...l, qty:-l.qty})), total:-total});
    }
    if(R() < 0.6){
      const w = pools.bar.find(p => p.id === 'wasserm') || pools.bar[0];
      if(w) mk('sale', 'kerle', 'Mo', at(19, 5), {n: ++counter.kerle, drawer:'kerle', pay:'kuenstler', kind:'special',
        lines:[{pid:w.id, name:w.name, variant:null, qty:2, price:w.price, vat:w.vat}], total:2 * w.price});
    }
    mk('zClose', 'wn1', 'Alex', at(23, 10), {});
  }
  return out;
}

return {splitEvenings, summarize, presets, dateKey, rangeTs, demoHistory, itemOf, DAY_SHIFT};
});
