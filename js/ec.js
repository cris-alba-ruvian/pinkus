/* Pinkus · EC-Gerät
   Gemeinsame Schnittstelle für Kartenterminals. Zurzeit gibt es nur eine SIMULATION zum Vorführen und Testen: sie
   bucht kein Geld ab und darf deshalb im Live-Betrieb nie benutzt werden. Ein echtes Gerät (ZVT im WLAN, SumUp,
   Zettle, Stripe Terminal …) bekommt später denselben Satz Funktionen:

     info()                     → {tid, name, sim, sum, count, cut}
     start({id, amount, kind})  → Ergebnis, sobald das Gerät fertig ist. kind: 'zahlung' | 'gutschrift', amount in Cent
     cancel(id)                 → true, wenn noch abgebrochen werden konnte
     query(id)                  → Stand einer Zahlung (nach Neustart oder Verbindungsabbruch) oder null
     cut()                      → Kassenschnitt

   Ergebnis: {id, status, kind, amount, card}. status: 'ok' | 'abgelehnt' | 'abgebrochen' | 'zeit' (und 'laeuft' bei query).
   Die id vergibt die Kasse VOR dem Start. Dieselbe id belastet die Karte nie zweimal.
   Bricht die Verbindung ab, wirft start() einen Fehler mit unclear = true: dann entscheidet allein query(id).
   Läuft im Browser (window.PinkusEC) und in Node (require) für die Tests. */
(function(root, factory){
  if(typeof module === 'object' && module.exports) module.exports = factory(); else root.PinkusEC = factory();
})(typeof self !== 'undefined' ? self : this, function(){
'use strict';

const TEXT = {ok:'Zahlung erfolgreich', abgelehnt:'Karte abgelehnt', abgebrochen:'Zahlung abgebrochen', zeit:'Zeit abgelaufen, keine Karte vorgehalten'};
const CARDS = [['girocard', '4711'], ['Visa', '1881'], ['Mastercard', '5454']];
const pad = (n, l) => String(n).padStart(l, '0');

/* store: {get, set} (synchron, ein Objekt). opts: {tid, delay: Prüfdauer ms, wait: Zeit bis „zeit“ ms, now} */
function createSim(store, opts){
  const o = Object.assign({tid:'SIM-1', delay:1200, wait:90000, now:() => Date.now()}, opts);
  const read = () => Object.assign({nr:0, cut:1, sum:0, count:0, tx:[]}, store.get() || {});
  const write = s => store.set({...s, tx:s.tx.slice(-100)});
  const find = id => read().tx.find(t => t.id === id) || null;
  const pub = t => t && {id:t.id, status:t.status, kind:t.kind, amount:t.amount, card:t.card || null};
  let cur = null; // {id, resolve, reject, promise, timer, onPhase, phase}

  // Ergebnis am „Gerät“ festhalten, erst danach der Kasse melden
  function settle(id, status){
    const s = read(), t = s.tx.find(x => x.id === id);
    if(!t || t.status !== 'laeuft') return pub(t);
    t.status = status;
    if(status === 'ok'){
      const c = CARDS[s.nr % CARDS.length];
      s.nr++; s.count++; s.sum += t.kind === 'gutschrift' ? -t.amount : t.amount;
      t.card = {sim:true, tid:o.tid, beleg:pad(s.nr, 4), karte:c[0], nr:c[1], auth:pad((s.nr * 7919) % 1000000, 6), cut:s.cut, at:o.now()};
    }
    write(s);
    return pub(t);
  }
  function finish(id, status, lost){
    const c = cur;
    const res = settle(id, status);
    if(!c || c.id !== id) return;
    clearTimeout(c.timer); cur = null;
    if(lost) c.reject(Object.assign(new Error('Verbindung zum EC-Gerät verloren'), {unclear:true})); else c.resolve(res);
  }

  return {
    info(){ const s = read(); return {tid:o.tid, name:'Simuliertes EC-Gerät', sim:true, sum:s.sum, count:s.count, cut:s.cut}; },
    start({id, amount, kind}, onPhase){
      if(!id || !Number.isInteger(amount) || amount <= 0) return Promise.reject(new Error('Ungültiger Betrag'));
      if(cur && cur.id === id) return cur.promise;
      if(cur) return Promise.reject(new Error('Am EC-Gerät läuft schon eine Zahlung'));
      const old = find(id);
      if(old && old.status !== 'laeuft') return Promise.resolve(pub(old));
      if(old && old.amount !== amount) return Promise.reject(new Error('Zahlung passt nicht zum Betrag'));
      if(!old){ const s = read(); s.tx.push({id, amount, kind:kind === 'gutschrift' ? 'gutschrift' : 'zahlung', status:'laeuft'}); write(s); }
      const c = cur = {id, phase:'warten', onPhase};
      c.promise = new Promise((res, rej) => { c.resolve = res; c.reject = rej; });
      c.timer = setTimeout(() => finish(id, 'zeit'), o.wait);
      return c.promise;
    },
    cancel(id){
      if(cur && cur.id === id){ if(cur.phase !== 'warten') return false; finish(id, 'abgebrochen'); return true; }
      const t = find(id);
      if(!t || t.status !== 'laeuft') return !t || t.status !== 'ok';
      settle(id, 'abgebrochen'); // Rest von vor einem Neustart
      return true;
    },
    query(id){ return Promise.resolve(pub(find(id))); },
    cut(){ const s = read(), r = {sum:s.sum, count:s.count, cut:s.cut}; write({...s, cut:s.cut + 1, sum:0, count:0}); return Promise.resolve(r); },
    // Nur Simulation: was der Gast am Gerät tut. 'ok' | 'abgelehnt' | 'abgebrochen' | 'verbindung' (bezahlt, aber die Antwort geht verloren)
    act(what){
      const c = cur;
      if(!c || c.phase !== 'warten') return false;
      if(what === 'abgebrochen'){ finish(c.id, 'abgebrochen'); return true; }
      c.phase = 'pruefen'; clearTimeout(c.timer);
      if(c.onPhase) c.onPhase('pruefen');
      c.timer = setTimeout(() => finish(c.id, what === 'abgelehnt' ? 'abgelehnt' : 'ok', what === 'verbindung'), o.delay);
      return true;
    },
  };
}

// Zeilen für Beleg und E-Bon. Nur die letzten vier Stellen der Karte, mehr kennt und speichert die Kasse nicht.
function cardLines(c){
  if(!c) return [];
  return [`${c.karte} **** ${c.nr}`, `Terminal ${c.tid} · Beleg ${c.beleg} · AID ${c.auth}`].concat(c.sim ? ['EC-SIMULATION · KEINE ECHTE ZAHLUNG'] : []);
}
return {createSim, cardLines, TEXT};
});
