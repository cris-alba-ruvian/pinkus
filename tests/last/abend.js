/* Belastungstest: zwei ganze Abende mit vier Kassen und Büro, WLAN-Ausfällen, verlorenen Antworten, Neustarts mitten
   im Buchen, Stornos und Gast-Bestellungen. Danach wird unabhängig nachgerechnet.
   Start: npm run test:last   (braucht PostgreSQL, sonst PGBIN=… setzen)   Optionen: SEED=1 SEK=25 */
'use strict';
const {startDb, Device, createWorld, sleep} = require('./umgebung.js');
const C = require('../../js/core.js'), R = require('../../js/report.js'), G = require('../../js/guest.js'), TSE = require('../../js/tse.js');
const SEED = +(process.env.SEED || 1), SEK = +(process.env.SEK || 25), SPEED = 15;
const rnd = C.mulberry32(SEED), pick = a => a[Math.floor(rnd() * a.length)], chance = p => rnd() < p;
let phase = 'Start'; const fails = []; let checks = 0;
const check = (name, ok, info) => { checks++; phase = 'nach „' + name + '“'; if(!ok) fails.push(name + (info !== undefined ? ': ' + (typeof info === 'string' ? info : JSON.stringify(info)).slice(0, 600) : '')); };
const stat = {verkauf:0, storno:0, gast:0, ausfall:0, neustart:0, neustartBeimBuchen:0};
const sum = (a, f) => a.reduce((n, x) => n + f(x), 0);

async function sell(d, o = {}){
  const {A, U} = d.app;
  if(!U.guest){ U.cart = []; U.pauseOn = false; U.mode = 'now'; U.place = null; U.placeName = ''; }
  U.modal = null;
  if(!U.guest) for(let i = 0, n = 1 + Math.floor(rnd() * 4); i < n; i++){
    if(chance(o.pause == null ? .25 : 0)) A.mode('pause'); else A.mode('now');
    const p = pick(C.assortmentFor(d.kasse === 'kaffee' ? 'kaffee' : 'bar')); A.add(p.id); if(p.variants) A.variant(pick(p.variants));
  }
  if(U.cart.some(c => c.when === 'pause') && !U.place){
    const free = [...Array(16)].map((_, i) => 'W' + (i + 1)).concat([...Array(8)].map((_, i) => 'K' + (i + 1))).filter(p => !d.app.placeTaken(p));
    await A.pickPlace(free.length && chance(.8) ? pick(free) : 'AW');
  }
  d.booking = true;
  if(chance(.04) && !U.guest) await A.specialDo(pick(['personal', 'kuenstler']));
  else if(chance(.5)){ A.pay('bar'); if(U.modal && U.modal.type === 'bar'){ U.modal.given = 100000; await A.barDone(); } }
  else { A.pay('karte'); if(U.modal && U.modal.type === 'karte') await Promise.all([A.karteDone(), A.karteDone()]); } // doppelt getippt
  d.booking = false; stat.verkauf++; U.modal = null;
}
async function step(d){
  const {A, U, S, GUEST} = d.app, x = rnd(); d.schritt = x.toFixed(2);
  const offen = GUEST.orders.filter(o => G.forDrawer(o, C.DEV[d.kasse].drawer));
  if(offen.length && chance(.5)){ await A.guestTake(pick(offen).id); if(U.guest){ if(chance(.15)) A.guestBack(); else { await sell(d); stat.gast++; } } return; }
  if(x < .68) return sell(d);
  if(x < .74){ const r = pick(S.receipts.filter(r => r.dev === d.kasse && !r.stornoBy && r.kind !== 'storno').concat([null])); if(r){ await Promise.all([A.stornoDo(r.nr), A.stornoDo(r.nr)]); stat.storno++; } U.modal = null; return; }
  if(x < .90){ const o = pick(S.orders.concat([null])); if(o) await (chance(.5) ? A.serve(o.id) : A.allDone(o.id + '|alle')); return; }
  if(x < .94){ U.modal = {type:'move', dk:C.DEV[d.kasse].drawer, dir:pick(['in', 'out']), typed:String(100 * (1 + Math.floor(rnd() * 50))), reason:'Test'}; await A.moveDo(); U.modal = null; return; }
  if(x < .96 && d.kasse === 'kerle') return A.kerle(pick(['1', '-1']));
  U.view = pick(['kasse', 'pause', 'belege', 'abend']); if(U.view === 'pause') U.ptab = pick(['plan', 'tische', 'summen', 'gaeste']);
}
async function till(d, until){
  while(Date.now() < until){
    const life = d.life;
    let err = null;
    await Promise.race([step(d).catch(e => { err = e; }), life.dead]);
    if(err && life.alive) d.errors.push('Aktion: ' + (err.stack || err));
    d.booking = false;
    while(!d.life.alive || !d.bereit) await sleep(2);
    await sleep(rnd() * 60);
  }
}
async function chaos(d, until){
  while(Date.now() < until){
    await sleep(300 + rnd() * 2500);
    if(Date.now() > until) break;
    if(chance(.55)){ stat.ausfall++; d.net(false); await sleep(200 + rnd() * 3500); d.net(true); }
    else {
      for(let i = 0; i < 60 && !d.booking && chance(.95); i++) await sleep(1); // gern mitten im Buchen
      if(d.booking) stat.neustartBeimBuchen++;
      stat.neustart++; d.bereit = false; await d.restart(); d.bereit = true;
    }
  }
}
async function guests(W, key, until){
  const c = W.db.session('anon'), menu = G.menuFrom(C.P), mine = [];
  while(Date.now() < until){
    await sleep(100 + rnd() * 400);
    const area = pick(['whynot', 'kerle', 'kaffee']), p = pick(G.menuFor(menu, area).filter(p => !p.variants.length));
    try { mine.push(await c.rpc('pinkus_guest_order', {p_key:key, p_name:'Gast ' + mine.length, p_area:area, p_lines:[{pid:p.id, qty:1 + Math.floor(rnd() * 3)}]})); W.announce(); }
    catch(e){ if(e.code !== '53400') fails.push('Gast: ' + e.message); }
  }
  return mine;
}
async function settle(W){
  W.devices.forEach(d => { d.loss = d.lostAnswer = 0; if(!d.online) d.net(true); });
  let vor = '';
  for(let i = 0; i < 400; i++){
    await Promise.all(W.devices.map(d => d.app.syncNow()));
    await sleep(40);
    const cur = new Set(W.devices.map(d => d.app.SY.cursor));
    // zweimal hintereinander derselbe Stand: nichts mehr unterwegs
    const now = [...cur].join() + W.devices.map(d => d.app.pendingCount() + d.app.GUEST.orders.length).join();
    if(cur.size === 1 && now === vor && aufStand(W.devices)) return true;
    vor = now;
  }
  check('Alle Geräte gleichen sich ab', false, W.devices.map(d => [d.kasse, d.app.SY.cursor, d.app.pendingCount(), d.app.SYNC.state, d.app.SYNC.error]));
}
// Alles abgeholt, was irgendein Gerät schon als gespeichert kennt (gesendet allein reicht nicht)
const aufStand = list => { const max = Math.max(0, ...list.flatMap(d => d.app.EV.map(e => e.seq || 0))); return list.every(d => !d.app.pendingCount() && d.app.SY.cursor >= max); };
async function knows(list){ // bis alle Genannten den gleichen Stand haben wie der Server
  for(let i = 0; i < 200; i++){ await Promise.all(list.map(d => d.app.syncNow())); await sleep(20); if(aufStand(list)) return; }
  check('Stand erreicht', false, list.map(d => [d.kasse, d.app.SY.cursor, d.app.pendingCount(), d.app.SYNC.running, d.app.SYNC.state, d.app.SYNC.error, d.app.EV.filter(e => !e.seq).map(e => e.type)]));
}
const ordne = x => Array.isArray(x) ? x.map(ordne) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map(k => [k, ordne(x[k])])) : x;
const view = S => JSON.stringify(ordne({b:S.receipts.map(r => [r.nr, r.total, r.pay, r.stornoBy, r.late, !!r.tse]), o:S.orders, d:S.drawers, z:S.zClosed, e:S.ev}));
function compare(W, when){
  const v = W.devices.map(d => view(d.app.S));
  W.devices.forEach((d, i) => check(`${when}: ${d.kasse} zeigt dasselbe wie ${W.devices[0].kasse}`, v[i] === v[0], (() => { const a = JSON.parse(v[0]), b = JSON.parse(v[i]); return Object.keys(a).filter(k => JSON.stringify(a[k]) !== JSON.stringify(b[k])).map(k => k + ' ' + (Array.isArray(a[k]) ? a[k].length + '/' + b[k].length + ' ' + (() => { const i = a[k].findIndex((x, j) => JSON.stringify(x) !== JSON.stringify(b[k][j])); return JSON.stringify(a[k][i]) + ' <> ' + JSON.stringify(b[k][i]); })() : JSON.stringify([a[k], b[k]]))).join(' '); })()));
}
function books(W, evening, S, when){
  const J = [...W.journal.values()].filter(e => e.evening === evening), be = J.filter(e => e.type === 'sale' || e.type === 'storno');
  check(`${when}: Anzahl Belege`, S.receipts.length === be.length, [S.receipts.length, be.length]);
  for(const dk of Object.keys(C.DRAWER)){
    const mine = be.filter(e => e.data.drawer === dk), st = C.dStats(S, dk), mv = J.filter(e => e.type === 'drawerMove' && e.data.dk === dk);
    const bar = sum(mine.filter(e => e.data.pay === 'bar'), e => e.data.total), karte = sum(mine.filter(e => e.data.pay === 'karte'), e => e.data.total);
    check(`${when}: ${dk} bar/Karte`, st.bar === bar && st.karte === karte, [st.bar, bar, st.karte, karte]);
    check(`${when}: ${dk} Kassenbestand`, st.soll === S.drawers[dk].float + bar + sum(mv, e => e.data.dir === 'in' ? e.data.amt : -e.data.amt));
  }
  return sum(be.filter(e => e.data.pay === 'bar' || e.data.pay === 'karte'), e => e.data.total);
}
async function closeAll(d, force){
  const {A, U} = d.app;
  for(const dk of Object.keys(C.DRAWER)){ if(d.app.S.drawers[dk].closed) continue; A.countAsk(dk); A.countSoll(); await A.countDo(); await A.closeDrawer(dk + (force ? '|force' : '')); }
  for(let i = 0; i < 200 && d.app.pendingCount(); i++){ await d.app.syncNow(); await sleep(20); }
  await A.zDo(force ? 'force' : undefined);
  return U.modal;
}

/* Zwei Kassen laden gleichzeitig hoch, die erste ist langsamer: eine dritte darf trotzdem nichts übersehen. */
async function gleichzeitig(db){
  const [a, b, c] = [1, 2, 3].map(() => db.session('anon'));
  const pair = async (s, k) => (await s.rpc('pinkus_pair', {p_code:'testcode', p_kasse:k, p_name:k})).token;
  const ta = await pair(a, 'wn1'), tb = await pair(b, 'wn2'), tc = await pair(c, 'kerle');
  const ev = dev => [{id:C.uid(), type:'setting', dev, user:'x', ts:Date.now(), src:'t', data:{k:'test', v:1}}];
  await a.sql('begin'); await a.rpc('pinkus_push', {p_token:ta, p_events:ev('wn1')});
  const pb = b.rpc('pinkus_push', {p_token:tb, p_events:ev('wn2')}); await Promise.race([pb, sleep(500)]);
  const r1 = await c.rpc('pinkus_pull', {p_token:tc, p_since:0}), cur = r1.events.length ? r1.events[r1.events.length - 1].seq : 0;
  await a.sql('commit'); await pb;
  const r2 = await c.rpc('pinkus_pull', {p_token:tc, p_since:cur});
  check('Gleichzeitige Uploads: dritte Kasse sieht beide', r1.events.length + r2.events.length === 2, [r1.events.length, r2.events.length]);
}

(async () => {
  const t0 = Date.now(), db = await startDb();
  let takt = Date.now(), stockt = 0; // Standby oder eine blockierte App fallen hier auf
  setInterval(() => { const n = Date.now() - takt - 250; if(n > 2000) console.log(`Pause von ${Math.round(n / 1000)} s (${phase})`); stockt = Math.max(stockt, n); takt = Date.now(); }, 250).unref();
  let W0 = null; // Wächter: hängt etwas, wird der Stand ausgegeben statt ewig zu warten
  setTimeout(() => { console.log('✖ Test hängt bei: ' + phase, W0 && JSON.stringify(W0.devices.map(d => [d.kasse, 'lebt ' + d.life.alive, 'bereit ' + d.bereit, 'bucht ' + d.booking, d.schritt, d.app && d.app.pendingCount(), d.app && d.app.SYNC.running, d.toasts.slice(-1), d.errors.slice(-1)]))); db.stop(); process.exit(3); }, (SEK * 4 + 150) * 1000).unref();
  try {
    if(process.env.NUR !== 'abend') await gleichzeitig(db);
    await db.session().sql('truncate pinkus.events, pinkus.client_log, pinkus.guest_orders, pinkus.devices cascade');
    const W = W0 = createWorld(db, rnd, SPEED), admin = db.session();
    for(const k of ['wn1', 'wn2', 'kerle', 'kaffee', 'buero']){ const d = new Device(W, k, 'Test ' + k); d.user = 'Alex'; W.devices.push(d); await d.start(); await d.pair(); d.bereit = true; }
    const tills = W.devices.slice(0, 4), [wn1, wn2, kerle, kaffee, buero] = W.devices;
    let orders = [];

    // ---------- Abend 1: Chaos ----------
    const abend = async () => {
      await wn1.app.A.guestToggle();
      const key = wn1.app.GUEST.key; check('Gäste-Bestellung offen', wn1.app.GUEST.open && key);
      tills.forEach(d => { d.loss = .04; d.lostAnswer = .04; });
      const until = Date.now() + SEK * 1000;
      const [g] = await Promise.all([guests(W, key, until - 1500), ...tills.map(d => till(d, until)), ...tills.map(d => chaos(d, until))]);
      orders = orders.concat(g); await settle(W);
    };
    await abend();
    compare(W, 'Abend 1'); const soll1 = books(W, 1, wn1.app.S, 'Abend 1');
    const m = await closeAll(wn1); await settle(W);
    check('Tagesabschluss 1 gebucht', !!wn1.app.S.zClosed, [m, wn1.toasts.slice(-3)]);
    check('Z-Bon 1 auf den Cent', wn1.app.S.zSnap && wn1.app.S.zSnap.ds.gross === soll1, [wn1.app.S.zSnap && wn1.app.S.zSnap.ds.gross, soll1]);
    compare(W, 'Nach Abschluss 1');

    // ---------- Abend 2: kerle verkauft offline weiter, während die anderen abschließen und einen neuen Abend beginnen ----------
    const kerlePlaetze = wn1.app.S.ev.kerleSlots;
    W.evening = 2; await wn1.app.A.dayOpenDo(); await settle(W); await settle(W);
    compare(W, 'Neuer Abend'); check('Neuer Abend startet leer', wn1.app.S.receipts.length === 0);
    check('Einstellungen gelten am neuen Abend weiter', wn1.app.S.ev.kerleSlots === kerlePlaetze, [wn1.app.S.ev.kerleSlots, kerlePlaetze]);
    await abend();
    compare(W, 'Abend 2'); books(W, 2, wn1.app.S, 'Abend 2');
    kerle.net(false); for(let i = 0; i < 5; i++) await sell(kerle, {pause:0});
    await closeAll(wn1, true);
    const z2 = wn1.app.S.zSnap && wn1.app.S.zSnap.ds.gross;
    await settle(W);
    check('Nachzügler sind markiert', wn1.app.S.receipts.filter(r => r.late).length === 5, wn1.app.S.late);
    check('Z-Bon 2 bleibt unverändert', wn1.app.S.zSnap.ds.gross === z2);
    compare(W, 'Abend 2 mit Nachzüglern'); books(W, 2, wn1.app.S, 'Abend 2 mit Nachzüglern');
    W.evening = 3; kaffee.net(false); const alt = [];
    await wn1.app.A.dayOpenDo(); // kaffee war schon abgeschlossen; kerle und wn2 erfahren es, kaffee nicht
    await knows([wn1, wn2, kerle]); const nr = wn2.app.S.receipts.length; await sell(wn2, {pause:0}); check('Neuer Abend: wn2 verkauft sofort', wn2.app.S.receipts.length === nr + 1);
    const vorher = kaffee.app.EV.length; kaffee.app.U.modal = null; await sell(kaffee, {pause:0}); alt.push(kaffee.app.EV.length - vorher);
    await settle(W); await settle(W);
    check('Abgeschlossene Kasse verkauft nicht mehr', alt[0] === 0, alt);
    compare(W, 'Abend 3');

    // ---------- Abend 3 → 4: Gerät verschläft Abschluss UND neuen Abend mit ungesendeten Verkäufen ----------
    kerle.net(false); for(let i = 0; i < 3; i++) await sell(kerle, {pause:0});
    await closeAll(wn1, true); W.evening = 4; await wn1.app.A.dayOpenDo(); await knows([wn1]); await settle(W); await settle(W);
    compare(W, 'Abend 4');
    const spaet = wn1.app.S.receipts.filter(r => r.dev === 'kerle');
    check('Verkäufe vom vorigen Abend kommen an', spaet.length === 3, spaet.length);
    check('Verkäufe vom vorigen Abend sind markiert', spaet.length === 3 && spaet.every(r => r.late), spaet.map(r => r.late));

    // Uhrzeit: Buchungen tragen die echte Zeit, nicht die des Demo-Abends
    const falsch = [...W.journal.values()].filter(e => e.ts < t0 || e.ts > Date.now() + 5000); check('Buchungen tragen die richtige Uhrzeit', !falsch.length, falsch.length);

    // ---------- Gesamtprüfung auf dem Server ----------
    const rows = JSON.parse(await admin.sql(`select coalesce(jsonb_agg(jsonb_build_object('id', id, 'type', type, 'dev', dev, 'user', usr, 'ts', ts, 'src', src, 'data', data, 'seq', seq) order by seq), '[]') from pinkus.events`));
    const ids = new Set(rows.map(r => r.id)), fehlt = [...W.journal.keys()].filter(id => !ids.has(id));
    check('Jede gespeicherte Buchung ist auf dem Server', !fehlt.length, fehlt.length); check('Nichts Fremdes auf dem Server', rows.length === W.journal.size, [rows.length, W.journal.size]);
    for(const d of tills){
      const ns = rows.filter(r => r.dev === d.kasse && (r.type === 'sale' || r.type === 'storno')).map(r => r.data.n).sort((a, b) => a - b);
      check(`${d.kasse}: Belegnummern lückenlos und einmalig`, ns.every((n, i) => n === 1001 + i), ns.filter((n, i) => i && n !== ns[i - 1] + 1));
      const tse = rows.filter(r => r.dev === d.kasse && r.type === 'tse'), be = rows.filter(r => r.dev === d.kasse && (r.type === 'sale' || r.type === 'storno'));
      const ohne = be.filter(b => !tse.some(t => t.data.ev === b.id));
      check(`${d.kasse}: jeder Beleg ist signiert oder als Ausfall vermerkt`, !ohne.length, `${ohne.length} von ${be.length} ohne`);
      const tx = tse.filter(t => !t.data.failed).map(t => t.data.txNr); check(`${d.kasse}: TSE-Transaktionen einmalig`, new Set(tx).size === tx.length);
      const last = tse.filter(t => !t.data.failed).pop(); if(last) check(`${d.kasse}: Signatur prüfbar`, await TSE.verify(last.data));
    }
    const doppelt = rows.filter(r => r.type === 'storno').map(r => r.data.of); check('Kein Beleg doppelt storniert', new Set(doppelt).size === doppelt.length);
    const go = JSON.parse(await admin.sql(`select coalesce(jsonb_agg(jsonb_build_object('id', id, 'status', status, 'kasse', kasse, 'info', info)), '[]') from pinkus.guest_orders`));
    const sales = rows.filter(r => r.type === 'sale' && r.data.guest);
    check('Keine Gast-Bestellung doppelt kassiert', new Set(sales.map(r => r.data.guest)).size === sales.length);
    const bez = go.filter(g => g.status === 'bezahlt').map(g => g.id).sort(), verk = sales.map(r => r.data.guest).sort();
    check('Bezahlt beim Gast = verkauft an der Kasse', JSON.stringify(bez) === JSON.stringify(verk), [bez.length, verk.length]);
    // Auswertung übers Büro: dieselben Summen
    const all = []; let after = 0;
    for(;;){ const p = await buero.conn.rpc('pinkus_report_events', {p_token:buero.app.SY.token, p_user:'Alex', p_pin:'482915', p_from:t0 - 1000, p_to:Date.now() + 60000, p_after:after, p_limit:500}); all.push(...p.events); after = p.last; if(!p.more) break; }
    const E = R.splitEvenings(all), J = [...W.journal.values()].filter(e => (e.type === 'sale' || e.type === 'storno') && ['bar', 'karte'].includes(e.data.pay));
    check('Auswertung: Gesamtumsatz auf den Cent', sum(E, e => e.gross) === sum(J, e => e.data.total), [sum(E, e => e.gross), sum(J, e => e.data.total)]);
    for(const d of W.devices){ check(`${d.kasse}: keine Fehler`, !d.errors.length, [...new Set(d.errors)].slice(0, 3).join(' | ')); const L = d.app.LOG.filter(x => x.kind !== 'sync'); check(`${d.kasse}: Fehlerprotokoll leer`, !L.length, L.slice(0, 2).map(x => x.msg + (x.stack || ''))); }
    console.log(`Lauf ${SEED}: ${J.length} Umsatzbelege, ${rows.length} Ereignisse, ${go.length} Gast-Bestellungen (${bez.length} bezahlt), ${stat.storno} Stornos, ${stat.ausfall} WLAN-Ausfälle, ${stat.neustart} Neustarts (${stat.neustartBeimBuchen} mitten im Buchen), Umsatz ${C.EUR(sum(J, e => e.data.total))}, ${Math.round((Date.now() - t0) / 1000)} s, längste Stockung ${stockt} ms`);
  } finally { db.stop(); }
  console.log(fails.length ? `✖ ${fails.length} von ${checks} Prüfungen fehlgeschlagen:\n  - ` + fails.join('\n  - ') : `✔ alle ${checks} Prüfungen bestanden`);
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
