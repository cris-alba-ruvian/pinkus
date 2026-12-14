/* Pinkus · TSE (Technische Sicherheitseinrichtung nach KassenSichV)
   Die Kasse spricht nur mit dieser Schnittstelle:
     const tse = PinkusTSE.create({kind:'sim', store});
     await tse.info()  → {serial, publicKey, algorithm, timeFormat, sim, counter}
     await tse.sign({processType, processData, start}) → {serial, txNr, sigCounter, start, end, signature, publicKey, algorithm, timeFormat, sim}
   „sim“ ist eine SIMULATION für Entwicklung und Vorführung: echte ECDSA-Signaturen (P-256, SHA-256) mit einem Schlüssel,
   der nur auf diesem Gerät liegt, Transaktions- und Signaturzähler wie bei einer echten TSE. Sie ist KEINE zertifizierte
   TSE und auf jedem Beleg so gekennzeichnet. Für den echten Betrieb kommt hier eine Cloud-TSE (fiskaly) dazu, die über
   den Server angesprochen wird; die Kasse selbst ändert sich dafür nicht.
   Läuft im Browser (window.PinkusTSE) und in Node 20+ (require) für die Tests. */
(function(root, factory){
  const api = factory();
  if(typeof module === 'object' && module.exports) module.exports = api;
  else root.PinkusTSE = api;
})(typeof self !== 'undefined' ? self : this, function(){
'use strict';

const subtle = () => {
  const s = globalThis.crypto && globalThis.crypto.subtle;
  if(!s) throw new Error('Dieser Browser kann nur über HTTPS signieren.');
  return s;
};
const b64 = buf => {
  const bytes = new Uint8Array(buf);
  if(typeof btoa === 'function'){ let s = ''; bytes.forEach(b => { s += String.fromCharCode(b); }); return btoa(s); }
  return Buffer.from(bytes).toString('base64');
};
const fromB64 = s => {
  if(typeof atob === 'function') return Uint8Array.from(atob(s), c => c.charCodeAt(0));
  return new Uint8Array(Buffer.from(s, 'base64'));
};
const hex = buf => Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
const enc = s => new TextEncoder().encode(s);
const ALG = {name:'ECDSA', namedCurve:'P-256'};
const SIG = {name:'ECDSA', hash:'SHA-256'};

// Was signiert wird. Gleiche Reihenfolge wie die Felder im QR-Code des Belegs.
const message = t => [t.serial, t.processType, t.processData, t.txNr, t.sigCounter, t.start, t.end].join(';');

/* Simulierte TSE. store: {get(): Promise<obj|null>, set(obj): Promise} hält Schlüssel und Zähler dauerhaft.
   opts.fail(): optional, true = Ausfall simulieren (wirft wie eine nicht erreichbare TSE). */
function createSim(store, opts){
  opts = opts || {};
  let state = null, chain = Promise.resolve();
  async function load(){
    if(state) return state;
    const saved = await store.get();
    if(saved && saved.priv && saved.pub){
      const s = subtle();
      state = {...saved,
        privKey: await s.importKey('jwk', saved.priv, ALG, false, ['sign']),
        pubKey: await s.importKey('jwk', saved.pub, ALG, true, ['verify'])};
      return state;
    }
    const s = subtle();
    const kp = await s.generateKey(ALG, true, ['sign', 'verify']);
    const priv = await s.exportKey('jwk', kp.privateKey), pub = await s.exportKey('jwk', kp.publicKey);
    const raw = await s.exportKey('raw', kp.publicKey);                    // 65 Byte, unkomprimierter Punkt
    const serial = hex(await s.digest('SHA-256', raw));                     // wie bei echten TSEs: SHA-256 des Schlüssels
    state = {priv, pub, publicKey:b64(raw), serial, txNr:0, sigCounter:0, created:Date.now()};
    await store.set({priv, pub, publicKey:state.publicKey, serial, txNr:0, sigCounter:0, created:state.created});
    state.privKey = await s.importKey('jwk', priv, ALG, false, ['sign']);
    state.pubKey = await s.importKey('jwk', pub, ALG, true, ['verify']);
    return state;
  }
  const persist = () => store.set({priv:state.priv, pub:state.pub, publicKey:state.publicKey, serial:state.serial,
    txNr:state.txNr, sigCounter:state.sigCounter, created:state.created});
  return {
    kind:'sim',
    async info(){
      const st = await load();
      return {serial:st.serial, publicKey:st.publicKey, algorithm:'ecdsa-plain-SHA256', timeFormat:'unixTime', sim:true,
        txNr:st.txNr, sigCounter:st.sigCounter, created:st.created};
    },
    // Signaturen nacheinander, nie parallel: Zähler müssen lückenlos und eindeutig sein
    sign(req){
      const run = chain.then(async () => {
        if(opts.fail && opts.fail()) throw Object.assign(new Error('TSE nicht erreichbar (simulierter Ausfall)'), {tseDown:true});
        const st = await load();
        // Zähler frisch lesen: ein zweiter Tab desselben Geräts kann inzwischen signiert haben
        const cur = await store.get();
        if(cur && cur.serial === st.serial){ st.txNr = Math.max(st.txNr, +cur.txNr || 0); st.sigCounter = Math.max(st.sigCounter, +cur.sigCounter || 0); }
        const t = {serial:st.serial, processType:req.processType, processData:req.processData,
          txNr:st.txNr + 1, sigCounter:st.sigCounter + 2, start:Math.floor((req.start || Date.now()) / 1000), end:Math.floor(Date.now() / 1000)};
        if(t.end < t.start) t.end = t.start;
        const sig = await subtle().sign(SIG, st.privKey, enc(message(t)));  // IEEE P1363 (r||s) = „ecdsa-plain“
        st.txNr = t.txNr; st.sigCounter = t.sigCounter;
        await persist();
        return {...t, signature:b64(sig), publicKey:st.publicKey, algorithm:'ecdsa-plain-SHA256', timeFormat:'unixTime', sim:true};
      });
      chain = run.catch(() => {});
      return run;
    },
  };
}

// Prüft eine Signatur (für Tests, Prüfansicht und den E-Bon)
async function verify(t){
  const s = subtle();
  const key = await s.importKey('raw', fromB64(t.publicKey), ALG, false, ['verify']);
  return s.verify(SIG, key, fromB64(t.signature), enc(message(t)));
}

// Mit Zeitlimit: eine hängende TSE darf den Verkauf nicht blockieren (dann gilt sie als ausgefallen)
function withTimeout(p, ms){
  let timer;
  return Promise.race([p, new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error('TSE antwortet nicht'), {tseDown:true})), ms); })])
    .finally(() => clearTimeout(timer));
}

// Seriennummer einer TSE aus ihrem öffentlichen Schlüssel (SHA-256, hex), wie bei echten TSEs
async function serialOf(publicKey){ return hex(await subtle().digest('SHA-256', fromB64(publicKey))); }

return {createSim, verify, withTimeout, message, serialOf};
});
