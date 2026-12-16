/* Belastungstest: Umgebung
   - Datenbank: frischer PostgreSQL-Cluster in einem Temp-Ordner, mit dem echten supabase/schema.sql
   - Kassen: der echte Code aus pinkus.html, je Gerät in einem eigenen Kontext mit eigenem Speicher
   - Netz: verzögert, fällt aus, verliert Anfragen oder nur die Antwort (Server hat dann schon gebucht)
   Ersetzt sind nur Bildschirm, IndexedDB (gleiche Zusagen, im Arbeitsspeicher) und der Weg zum Server. */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm'), os = require('os');
const {spawn, spawnSync} = require('child_process');
const ROOT = path.join(__dirname, '..', '..');
const exe = n => process.platform === 'win32' ? n + '.exe' : n;
function pgBin(){
  if(process.env.PGBIN) return process.env.PGBIN;
  const base = 'C:/Program Files/PostgreSQL';
  if(fs.existsSync(base)) for(const v of fs.readdirSync(base).sort((a, b) => b - a)) if(fs.existsSync(`${base}/${v}/bin/psql.exe`)) return `${base}/${v}/bin`;
  return '';
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const lit = v => v == null ? 'null' : typeof v === 'object' ? `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`
  : typeof v === 'number' || typeof v === 'boolean' ? String(v) : `'${String(v).replace(/'/g, "''")}'`;

// ---------- Datenbank ----------
async function startDb(){
  const bin = pgBin(), port = +(process.env.PGTESTPORT || 54331), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pinkus-last-'));
  const run = (n, args, opt) => { const r = spawnSync(path.join(bin, exe(n)), args, {encoding:'utf8', ...opt}); if(r.status !== 0) throw new Error(`${n}: ${r.error || r.stderr || r.stdout}`); return r.stdout; };
  run('initdb', ['-D', dir + '/d', '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--locale=C']);
  run('pg_ctl', ['-D', dir + '/d', '-o', `-p ${port} -c listen_addresses=127.0.0.1`, '-l', dir + '/log', '-w', 'start'], {stdio:'ignore'});
  const base = ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-X', '-qAt'];
  const env = {...process.env, PGCLIENTENCODING:'UTF8'};
  const sessions = [];
  const db = {
    // Eine Verbindung = ein dauerhaft laufendes psql; Anfragen einer Verbindung laufen nacheinander, verschiedene parallel
    session(role){
      const p = spawn(path.join(bin, exe('psql')), base, {env}); sessions.push(p);
      let buf = '', cur = null; const q = [];
      p.stdout.setEncoding('utf8'); p.stderr.resume();
      p.stdout.on('data', d => {
        buf += d;
        const m = /##ENDE (\S+) (.*)\r?\n/.exec(buf);
        if(m && cur){ const out = buf.slice(0, m.index).trim(), c = cur; buf = buf.slice(m.index + m[0].length); cur = null;
          if(m[1] === '00000') c.res(out); else c.rej(Object.assign(new Error(m[2]), {code:m[1]})); next(); }
      });
      const next = () => { if(cur || !q.length) return; cur = q.shift(); p.stdin.write(cur.sql + ';\n\\echo ##ENDE :SQLSTATE :LAST_ERROR_MESSAGE\n'); };
      const sql = s => new Promise((res, rej) => { q.push({sql:s, res, rej}); next(); });
      if(role) sql('set role ' + role);
      return {sql, rpc: async (fn, a) => { const o = await sql(`select public.${fn}(${Object.entries(a || {}).map(([k, v]) => `${k} => ${lit(v)}`).join(', ')})`); return o ? JSON.parse(o) : null; }, end: () => p.stdin.end()};
    },
    stop(){ sessions.forEach(p => p.kill()); spawnSync(path.join(bin, exe('pg_ctl')), ['-D', dir + '/d', '-m', 'immediate', '-w', 'stop'], {stdio:'ignore'}); try { fs.rmSync(dir, {recursive:true, force:true}); } catch(e){} },
  };
  try {
    run('psql', [...base, '-v', 'ON_ERROR_STOP=1'], {env, input:`create role anon; create role authenticated; create schema extensions; create extension pgcrypto with schema extensions;
      grant usage on schema extensions to anon, authenticated; create schema realtime;
      create function realtime.send(jsonb, text, text, boolean) returns void language sql as 'select null::void';`});
    run('psql', [...base, '-v', 'ON_ERROR_STOP=1', '-f', process.env.SCHEMA || path.join(ROOT, 'supabase', 'schema.sql')], {env});
    run('psql', [...base, '-v', 'ON_ERROR_STOP=1'], {env, input:`select pinkus.set_pairing_code('testcode'); select pinkus.staff_set('Alex', '482915'); select pinkus.staff_role('Alex', 'leitung');`});
  } catch(e){ db.stop(); throw e; }
  return db;
}

// ---------- Gerät ----------
const MODS = ['core', 'qr', 'tse', 'report', 'export', 'guest', 'ec'].map(n => new vm.Script(fs.readFileSync(path.join(ROOT, 'js', n + '.js'), 'utf8'), {filename:n + '.js'}));
const APP = (() => {
  let s = fs.readFileSync(path.join(ROOT, 'pinkus.html'), 'utf8').replace(/\r\n/g, '\n');
  s = s.match(/<script>\n([\s\S]*?)<\/script>/)[1];
  const rep = (a, b) => { if(s.split(a).length !== 2) throw new Error('Belastungstest passt nicht mehr zur App: ' + a); s = s.replace(a, () => b); };
  // Statt zu zeichnen: alle Ansichten als Text erzeugen. So fallen auch Fehler in der Anzeige auf.
  rep('function render(){\n', 'function render(){\n  if(__env.draw()){ if(U.user){ topHTML(); viewHTML(); } else lockHTML(); if(U.modal) modalHTML(); } return;\n');
  rep('function toast(msg, kind, undo){\n', 'function toast(msg, kind, undo){\n  __env.toast(msg, kind); return;\n');
  rep('\nboot();\n', `\nObject.assign(IDB, __env.idb);
__env.app = {A, U, GUEST, SYNC, C, emit, syncNow, refreshGuests, finalize, pairDevice, pendingCount, placeTaken, get S(){ return S; }, get EV(){ return EV; }, get SY(){ return SY; }, get LOG(){ return LOG; }, get memoryOnly(){ return memoryOnly; }};
__env.ready = boot();\n`);
  return new vm.Script(s, {filename:'pinkus.html.js'});
})();

function universal(){ // Bildschirm-Attrappe: nimmt alles an, tut nichts
  const f = function(){};
  return new Proxy(f, {get: (t, k) => k === Symbol.toPrimitive ? () => '' : k === Symbol.iterator ? [][Symbol.iterator] : k === 'then' ? undefined : k === 'length' ? 0 : k === 'matches' ? false : k === 'forEach' || k === 'map' ? () => [] : univ, set: () => true, apply: () => univ});
}
const univ = universal();

/* world: {db, rnd, speed, devices, log}. Zeit läuft speed-mal schneller (nur Wartezeiten, nicht die Uhr). */
class Device {
  constructor(world, kasse, name){
    Object.assign(this, {world, kasse, name, online:true, loss:0, lostAnswer:0, ls:new Map(), disk:new Map(), toasts:[], errors:[], restarts:0, draws:0});
    this.conn = world.db.session('anon');
    this.calls = 0;
  }
  // Start oder Neustart. Beim Neustart ist alles weg außer dem Gespeicherten, auch halbfertige Anfragen.
  start(){
    const dev = this, W = this.world, life = this.life = {alive:true, timers:new Set(), sockets:new Set()};
    life.dead = new Promise(r => { life.die = r; });
    const guard = p => new Promise((res, rej) => p.then(v => life.alive && res(v), e => life.alive && rej(e)));
    const timer = (set, clear) => [(fn, ms, ...a) => { const t = set(() => { if(life.alive) try { fn(...a); } catch(e){ dev.errors.push('Timer: ' + e.stack); } }, (ms || 0) / W.speed); life.timers.add(t); return t; }, t => { clear(t); life.timers.delete(t); }];
    const [setTimeout_, clearTimeout_] = timer(setTimeout, clearTimeout), [setInterval_, clearInterval_] = timer(setInterval, clearInterval);
    const locks = {};
    const listeners = {};
    const on = (t, f) => { (listeners[t] = listeners[t] || []).push(f); };
    this.fire = t => (listeners[t] || []).forEach(f => f({type:t}));
    const copy = o => JSON.parse(JSON.stringify(o));
    const env = this.env = {
      draw: () => ++dev.draws % 7 === 0,
      toast: (m, k) => { dev.toasts.push((k || '') + ':' + m); if(dev.toasts.length > 400) dev.toasts.shift(); },
      idb: {
        open: async () => { env.app.db = 1; },
        all: () => guard(sleep(0).then(() => [...dev.disk.values()].map(copy))),
        write: fn => guard(sleep(W.rnd() * 2).then(() => {
          if(!life.alive) return; // ausgeschaltet, bevor geschrieben war: alles oder nichts
          const ops = []; fn({put: e => ops.push(() => { dev.disk.set(e.id, copy(e)); if(dev.paired && !e.seq && e.dev === dev.kasse && !W.journal.has(e.id)) W.journal.set(e.id, {...copy(e), evening:W.evening}); }), delete: id => ops.push(() => dev.disk.delete(id)), clear: () => ops.push(() => dev.disk.clear())});
          ops.forEach(f => f());
        })),
      },
    };
    class Socket { // Realtime: nur der Anstoß „es gibt Neues“
      constructor(){ this.readyState = 0; life.sockets.add(this); setTimeout_(() => { if(dev.online){ this.readyState = 1; this.onopen && this.onopen(); } else this.drop(); }, 200); }
      send(){} close(){ this.drop(); }
      drop(){ if(this.readyState === 3) return; this.readyState = 3; life.sockets.delete(this); setTimeout_(() => this.onclose && this.onclose(), 1); }
      push(){ if(this.readyState === 1 && life.alive) this.onmessage && this.onmessage({data:'{"event":"broadcast"}'}); }
    }
    const netErr = () => new TypeError('Failed to fetch');
    const fetch_ = (url, o) => guard((async () => {
      const fn = url.split('/').pop();
      await sleep(W.rnd() * 8);
      if(!dev.online || W.rnd() < dev.loss) throw netErr();
      dev.calls++;
      let body, status = 200;
      try { body = await dev.conn.rpc(fn, JSON.parse(o.body)); }
      catch(e){ status = e.code === '28000' ? 401 : 400; body = {message:e.message, code:e.code}; if(status === 400 && !['40001'].includes(e.code)) dev.errors.push(`Server lehnt ab: ${fn}: ${e.message}`); }
      if(status === 200 && ['pinkus_push', 'pinkus_guest_order'].includes(fn)) W.announce();
      await sleep(W.rnd() * 8);
      if(!dev.online || W.rnd() < dev.lostAnswer) throw netErr(); // gebucht, aber das Tablet erfährt es nicht
      return {ok:status === 200, status, json: async () => body};
    })());
    const ctx = {
      console:{log(){}, warn(){}, error: (...a) => dev.errors.push('console: ' + a.map(x => x && x.stack || x).join(' '))},
      setTimeout:setTimeout_, clearTimeout:clearTimeout_, setInterval:setInterval_, clearInterval:clearInterval_, AbortController, URL, URLSearchParams, TextEncoder, TextDecoder, Blob, crypto:globalThis.crypto,
      btoa, atob, performance, fetch:fetch_, WebSocket:Socket, __env:env, getComputedStyle:univ, DOMMatrixReadOnly:univ, requestAnimationFrame: () => 0, cancelAnimationFrame(){},
      matchMedia: () => ({matches:false, addEventListener(){}, addListener(){}}),
      location:{origin:'http://127.0.0.1', pathname:'/pinkus.html', protocol:'file:', hash:'', href:''},
      localStorage:{getItem: k => dev.ls.has(k) ? dev.ls.get(k) : null, setItem: (k, v) => { if(life.alive) dev.ls.set(k, String(v)); }, removeItem: k => { if(life.alive) dev.ls.delete(k); }},
      navigator:{onLine:true, locks:{request: (n, f) => { const p = (locks[n] || Promise.resolve()).then(() => f()); locks[n] = p.catch(() => {}); return p; }}},
      document:new Proxy({visibilityState:'visible', addEventListener:on, querySelectorAll: () => [], querySelector: () => null, activeElement:null}, {get: (t, k) => k in t ? t[k] : univ}),
      addEventListener:on, removeEventListener(){}, scrollY:0, scrollTo(){}, indexedDB:{},
    };
    ctx.window = ctx.self = ctx.globalThis = ctx;
    vm.createContext(ctx);
    MODS.forEach(m => m.runInContext(ctx)); APP.runInContext(ctx);
    this.restarts++;
    return env.ready;
  }
  get app(){ return this.env.app; }
  kill(){ this.life.alive = false; this.life.die(); this.life.timers.forEach(t => { clearTimeout(t); clearInterval(t); }); }
  async restart(){ this.kill(); await sleep(5); await this.start(); this.app.U.user = this.user; }
  async pair(){ await this.app.pairDevice({url:'http://127.0.0.1', key:'x', code:'testcode', kasse:this.kasse, name:this.name}); this.paired = true; this.app.U.user = this.user; }
  net(on){ this.online = on; if(!on) [...this.life.sockets].forEach(s => s.drop()); else this.fire('online'); }
}
function createWorld(db, rnd, speed){
  const W = {db, rnd, speed, devices:[], journal:new Map(), evening:1, announce(){ W.devices.forEach(d => { if(d.online && d.life) d.life.sockets.forEach(s => setTimeout(() => s.push(), 2 + rnd() * 10)); }); }};
  return W;
}
module.exports = {startDb, Device, createWorld, sleep};
