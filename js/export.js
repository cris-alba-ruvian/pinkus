/* Pinkus · Export
   - CSV für Steuerberatung und Excel (Semikolon, Dezimalkomma, UTF-8 mit BOM)
   - DSFinV-K-Vorschau: ZIP mit den Tabellen der Digitalen Schnittstelle der Finanzverwaltung für Kassensysteme
     und einer index.xml. Aufbau nach DSFinV-K 2.x, aber NICHT mit dem amtlichen Prüfwerkzeug geprüft. Für den
     echten Betrieb liefert die zertifizierte Cloud-TSE (fiskaly) den geprüften Export; diese Vorschau zeigt, dass alle
     nötigen Daten vorhanden sind.
   - ZIP ohne Kompression (Methode „stored“), selbst geschrieben, ohne Bibliothek.
   Läuft im Browser (window.PinkusExport) und in Node (require) für die Tests. */
(function(root, factory){
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./core.js') : root.PinkusCore);
  if(node) module.exports = api; else root.PinkusExport = api;
})(typeof self !== 'undefined' ? self : this, function(C){
'use strict';

/* ---------- CSV ---------- */
const dec = c => (c / 100).toFixed(2).replace('.', ',');
const cell = v => {
  const s = v == null ? '' : String(v);
  return /[;"\r\n]/.test(s) || /^\s|\s$/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
// Schutz vor Formeln beim Öffnen in Excel (Texte, die mit = + - @ beginnen)
const safe = s => /^[=+\-@]/.test(String(s || '')) ? "'" + s : s;
const csv = (header, rows) => '﻿' + [header, ...rows].map(r => r.map(cell).join(';')).join('\r\n') + '\r\n';
const pad = n => String(n).padStart(2, '0');
const dDate = ts => { const d = new Date(ts); return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`; };
const dTime = ts => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const dGerman = key => key.split('-').reverse().join('.');
const KIND = {sale:'Verkauf', storno:'Storno', special:'Sachbezug'};
const devName = dev => C.DEV[dev] ? C.DEV[dev].name : dev;
const tseState = r => !r.tse ? 'ohne' : r.tse.failed ? 'ausgefallen' : r.tse.sim ? 'simuliert' : 'signiert';

// Eine Zeile je Position: so lässt sich in Excel nach allem filtern
function receiptsCsv(evs){
  const rows = [];
  evs.forEach(e => e.list.forEach(r => r.lines.forEach(l => rows.push([
    dGerman(e.date), dDate(r.ts), dTime(r.ts), r.nr, devName(r.dev), KIND[r.kind] || r.kind, C.PAYNAME[r.pay] || r.pay, safe(r.user),
    safe(l.name), l.qty, dec(l.price), dec(l.qty * l.price), l.vat, r.stornoOf || r.stornoBy || '',
    r.tse && !r.tse.failed ? r.tse.txNr : '', tseState(r)]))));
  return csv(['Abend', 'Datum', 'Uhrzeit', 'Beleg', 'Kasse', 'Art', 'Zahlart', 'Bedienung', 'Artikel', 'Menge', 'Einzelpreis', 'Betrag',
    'MwSt %', 'Storno-Bezug', 'TSE-Transaktion', 'TSE'], rows);
}
function eveningsCsv(evs){
  const v = (e, rate, k) => { const x = e.vat.find(y => y.rate === rate); return dec(x ? x[k] : 0); };
  return csv(['Abend', 'Belege', 'Umsatz brutto', 'Netto 19 %', 'USt 19 %', 'Netto 7 %', 'USt 7 %', 'Bar', 'Karte', 'Stornos', 'Storno-Betrag',
    'Personal/Künstler', 'Warenwert Personal/Künstler', 'Tagesabschluss', 'TSE ausgefallen', 'nach Abschluss gebucht'],
  evs.map(e => [dGerman(e.date), e.receipts, dec(e.gross), v(e, 19, 'net'), v(e, 19, 'tax'), v(e, 7, 'net'), v(e, 7, 'tax'), dec(e.bar), dec(e.karte),
    e.stornoN, dec(e.stornoVal), e.specialN, dec(e.specialVal), e.zAt ? `${dDate(e.zAt)} ${dTime(e.zAt)}` : 'fehlt', e.tse.failed, e.late]));
}
function productsCsv(summary){
  const cat = id => (C.CATS.find(c => c.id === id) || {}).name || '';
  return csv(['Artikel', 'Kategorie', 'Menge', 'Umsatz brutto'], summary.productList.map(p => [safe(p.name), cat(p.cat), p.qty, dec(p.gross)]));
}

/* ---------- DSFinV-K ---------- */
// Spalten: [Name, Typ] mit a = Text, n = Zahl (2 Nachkommastellen), i = Ganzzahl, d = Datum/Zeit
const Z = [['Z_KASSE_ID', 'a'], ['Z_ERSTELLUNG', 'd'], ['Z_NR', 'i']];
const TABLES = {
  'cashpointclosing.csv': [...Z, ['Z_BUCHUNGSTAG', 'a'], ['TAXONOMIE_VERSION', 'a'], ['Z_START_ID', 'a'], ['Z_ENDE_ID', 'a'], ['NAME', 'a'], ['STRASSE', 'a'],
    ['PLZ', 'a'], ['ORT', 'a'], ['LAND', 'a'], ['STNR', 'a'], ['USTID', 'a'], ['Z_SE_ZAHLUNGEN', 'n'], ['Z_SE_BARZAHLUNGEN', 'n']],
  'location.csv': [...Z, ['LOC_NAME', 'a'], ['LOC_STRASSE', 'a'], ['LOC_PLZ', 'a'], ['LOC_ORT', 'a'], ['LOC_LAND', 'a'], ['LOC_USTID', 'a']],
  'cashregister.csv': [...Z, ['KASSE_BRAND', 'a'], ['KASSE_MODELL', 'a'], ['KASSE_SERIENNR', 'a'], ['KASSE_SW_BRAND', 'a'], ['KASSE_SW_VERSION', 'a'],
    ['KASSE_BASISWAEH_CODE', 'a'], ['KEINE_UST_ZUORDNUNG', 'a']],
  'slaves.csv': [...Z, ['KASSE_BRAND', 'a'], ['KASSE_MODELL', 'a'], ['KASSE_SERIENNR', 'a'], ['KASSE_SW_BRAND', 'a'], ['KASSE_SW_VERSION', 'a']],
  'vat.csv': [...Z, ['UST_SCHLUESSEL', 'i'], ['UST_SATZ', 'n'], ['UST_BESCHR', 'a']],
  'tse.csv': [...Z, ['TSE_ID', 'i'], ['TSE_SERIAL', 'a'], ['TSE_SIG_ALGO', 'a'], ['TSE_ZEITFORMAT', 'a'], ['TSE_PD_ENCODING', 'a'], ['TSE_PUBLIC_KEY', 'a'],
    ['TSE_ZERTIFIKAT_I', 'a'], ['TSE_ZERTIFIKAT_II', 'a']],
  'businesscases.csv': [...Z, ['GV_TYP', 'a'], ['GV_NAME', 'a'], ['AGENTUR_ID', 'i'], ['UST_SCHLUESSEL', 'i'], ['Z_UMS_BRUTTO', 'n'], ['Z_UMS_NETTO', 'n'], ['Z_UST', 'n']],
  'payment.csv': [...Z, ['ZAHLART_TYP', 'a'], ['ZAHLART_NAME', 'a'], ['Z_ZAHLART_BETRAG', 'n']],
  'cash_per_currency.csv': [...Z, ['ZAHLART_WAEH', 'a'], ['ZAHLART_BETRAG_WAEH', 'n']],
  'transactions.csv': [...Z, ['BON_ID', 'a'], ['BON_NR', 'i'], ['BON_TYP', 'a'], ['BON_NAME', 'a'], ['TERMINAL_ID', 'a'], ['BON_STORNO', 'i'], ['BON_START', 'd'],
    ['BON_ENDE', 'd'], ['BEDIENER_ID', 'a'], ['BEDIENER_NAME', 'a'], ['UMS_BRUTTO', 'n'], ['KUNDE_NAME', 'a'], ['KUNDE_ID', 'a'], ['KUNDE_TYP', 'a'],
    ['KUNDE_STRASSE', 'a'], ['KUNDE_PLZ', 'a'], ['KUNDE_ORT', 'a'], ['KUNDE_LAND', 'a'], ['KUNDE_USTID', 'a'], ['BON_NOTIZ', 'a']],
  'transactions_vat.csv': [...Z, ['BON_ID', 'a'], ['UST_SCHLUESSEL', 'i'], ['BON_BRUTTO', 'n'], ['BON_NETTO', 'n'], ['BON_UST', 'n']],
  'allocation_groups.csv': [...Z, ['BON_ID', 'a'], ['ABRECHNUNGSKREIS', 'a']],
  'datapayment.csv': [...Z, ['BON_ID', 'a'], ['ZAHLART_TYP', 'a'], ['ZAHLART_NAME', 'a'], ['ZAHLWAEH_CODE', 'a'], ['ZAHLWAEH_BETRAG', 'n'], ['BASISWAEH_BETRAG', 'n']],
  'references.csv': [...Z, ['BON_ID', 'a'], ['POS_ZEILE', 'i'], ['REF_TYP', 'a'], ['REF_NAME', 'a'], ['REF_DATUM', 'd'], ['REF_Z_KASSE_ID', 'a'],
    ['REF_Z_NR', 'i'], ['REF_BON_ID', 'a']],
  'transactions_tse.csv': [...Z, ['BON_ID', 'a'], ['TSE_ID', 'i'], ['TSE_TANR', 'i'], ['TSE_TA_START', 'a'], ['TSE_TA_ENDE', 'a'], ['TSE_TA_VORGANGSART', 'a'],
    ['TSE_TA_SIGZ', 'i'], ['TSE_TA_SIG', 'a'], ['TSE_TA_FEHLER', 'a'], ['TSE_VORGANGSDATEN', 'a']],
  'lines.csv': [...Z, ['BON_ID', 'a'], ['POS_ZEILE', 'i'], ['GUTSCHEIN_NR', 'a'], ['ARTIKELTEXT', 'a'], ['POS_TERMINAL_ID', 'a'], ['GV_TYP', 'a'], ['GV_NAME', 'a'],
    ['INHAUS', 'i'], ['P_STORNO', 'i'], ['AGENTUR_ID', 'i'], ['ART_NR', 'a'], ['GTIN', 'a'], ['WARENGR_ID', 'a'], ['WARENGR', 'a'], ['MENGE', 'n'],
    ['FAKTOR', 'n'], ['EINHEIT', 'a'], ['STK_BR', 'n']],
  'lines_vat.csv': [...Z, ['BON_ID', 'a'], ['POS_ZEILE', 'i'], ['UST_SCHLUESSEL', 'i'], ['POS_BRUTTO', 'n'], ['POS_NETTO', 'n'], ['POS_UST', 'n']],
  'itemamounts.csv': [...Z, ['BON_ID', 'a'], ['POS_ZEILE', 'i'], ['GV_TYP', 'a'], ['GV_NAME', 'a'], ['AGENTUR_ID', 'i'], ['ART_NR', 'a'], ['MENGE', 'n'],
    ['STK_BR', 'n']],
  'subitems.csv': [...Z, ['BON_ID', 'a'], ['POS_ZEILE', 'i'], ['ZI_ART_NR', 'a'], ['ZI_GTIN', 'a'], ['ZI_NAME', 'a'], ['ZI_WARENGR_ID', 'a'], ['ZI_WARENGR', 'a'],
    ['ZI_MENGE', 'n'], ['ZI_FAKTOR', 'n'], ['ZI_EINHEIT', 'a'], ['ZI_UST_SCHLUESSEL', 'i'], ['ZI_BASISPREIS_BRUTTO', 'n'], ['ZI_BASISPREIS_NETTO', 'n'],
    ['ZI_BASISPREIS_UST', 'n']],
};
const UST = {19:1, 7:2};
const KASSE_ID = 'PINKUS';
const isoTs = ts => new Date(ts).toISOString().replace(/\.\d{3}Z$/, 'Z');
const zDec = c => (c / 100).toFixed(2).replace('.', ',');
const netOf = (gross, rate) => Math.round(gross * 100 / (100 + rate));

/* evs: Abende aus PinkusReport.splitEvenings. meta: {betrieb:{name, strasse, plz, ort, stnr, ustid}, version}
   Jeder Abend ist ein Kassenabschluss (Z_NR) über alle Tablets; die Tablets sind Terminals derselben Kasse. */
function dsfinvk(evs, meta){
  const b = (meta && meta.betrieb) || {};
  const rows = {}; Object.keys(TABLES).forEach(k => { rows[k] = []; });
  const tseIds = {};
  evs.forEach(e => {
    const zNr = +e.date.replace(/-/g, '') * 100 + 1 + evs.filter(o => o.date === e.date && o.start < e.start).length;                          // z. B. 2026121401: eindeutig und aufsteigend
    const zAt = isoTs(e.zAt || e.end);
    const z = [KASSE_ID, zAt, zNr];
    const rs = e.list.slice().sort((x, y) => x.ts - y.ts);
    const pays = {Bar:0, Unbar:0};
    rs.filter(r => r.pay === 'bar' || r.pay === 'karte').forEach(r => { pays[r.pay === 'bar' ? 'Bar' : 'Unbar'] += r.total; });
    rows['cashpointclosing.csv'].push([...z, e.date, '2', rs.length ? rs[0].nr : '', rs.length ? rs[rs.length - 1].nr : '', b.name || '', b.strasse || '',
      b.plz || '', b.ort || '', 'DEU', b.stnr || '', b.ustid || '', zDec(pays.Bar + pays.Unbar), zDec(pays.Bar)]);
    rows['location.csv'].push([...z, b.name || '', b.strasse || '', b.plz || '', b.ort || '', 'DEU', b.ustid || '']);
    rows['cashregister.csv'].push([...z, 'Pinkus', 'Foyerkasse (PWA)', KASSE_ID, 'Pinkus', (meta && meta.version) || C.APP_VERSION, 'EUR', '0']);
    [...new Set(rs.map(r => r.dev))].forEach(dev => rows['slaves.csv'].push([...z, 'Pinkus', 'Tablet', C.DEVCODE[dev] || dev, 'Pinkus', (meta && meta.version) || C.APP_VERSION]));
    rows['vat.csv'].push([...z, 1, '19,00', 'Regelsteuersatz'], [...z, 2, '7,00', 'Ermäßigter Steuersatz']);
    // TSEs dieses Abschlusses
    const zTse = {};
    rs.forEach(r => { if(r.tse && !r.tse.failed && r.tse.serial){
      if(!tseIds[r.tse.serial]) tseIds[r.tse.serial] = Object.keys(tseIds).length + 1;
      zTse[r.tse.serial] = r.tse;
    } });
    Object.keys(zTse).forEach(serial => rows['tse.csv'].push([...z, tseIds[serial], serial, zTse[serial].algorithm, zTse[serial].timeFormat, 'UTF-8',
      zTse[serial].publicKey, zTse[serial].sim ? 'SIMULATION' : '', '']));
    // Geschäftsvorfälle je Steuersatz (Umsatz) und Sachbezüge
    const gv = {};
    rs.forEach(r => r.lines.forEach(l => {
      const typ = 'Umsatz'; // Sachbezüge sind ebenfalls Umsatz, unterschieden über GV_NAME
      const name = r.pay === 'personal' ? 'Personalverbrauch' : r.pay === 'kuenstler' ? 'Künstlerversorgung' : '';
      const k = typ + '|' + name + '|' + l.vat;
      gv[k] = (gv[k] || 0) + l.qty * l.price;
    }));
    Object.keys(gv).forEach(k => { const [typ, name, rate] = k.split('|'); const g = gv[k], n = netOf(g, +rate);
      rows['businesscases.csv'].push([...z, typ, name, 0, UST[rate], zDec(g), zDec(n), zDec(g - n)]); });
    Object.keys(pays).filter(k => pays[k]).forEach(k => rows['payment.csv'].push([...z, k, k === 'Unbar' ? 'EC-Karte' : '', zDec(pays[k])]));
    rows['cash_per_currency.csv'].push([...z, 'EUR', zDec(pays.Bar)]);
    // Einzelaufzeichnungen
    rs.forEach(r => {
      const special = r.pay === 'personal' || r.pay === 'kuenstler';
      const bonTyp = special ? 'AVSachbezug' : 'Beleg';
      const t = r.tse && !r.tse.failed ? r.tse : null;
      rows['transactions.csv'].push([...z, r.nr, r.n, bonTyp, r.kind === 'storno' ? 'Storno' : '', C.DEVCODE[r.dev] || r.dev, r.kind === 'storno' ? 1 : 0,
        isoTs(t ? t.start * 1000 : r.ts), isoTs(t ? t.end * 1000 : r.ts), r.user || '', r.user || '', zDec(r.total), '', '', '', '', '', '', '', '',
        r.tse && r.tse.failed ? 'TSE ausgefallen' : '']);
      const byVat = {};
      r.lines.forEach(l => { byVat[l.vat] = (byVat[l.vat] || 0) + l.qty * l.price; });
      Object.keys(byVat).forEach(rate => { const g = byVat[rate], n = netOf(g, +rate);
        rows['transactions_vat.csv'].push([...z, r.nr, UST[rate], zDec(g), zDec(n), zDec(g - n)]); });
      rows['allocation_groups.csv'].push([...z, r.nr, C.DRAWER[r.drawer] ? C.DRAWER[r.drawer].name : r.drawer]);
      if(!special) rows['datapayment.csv'].push([...z, r.nr, r.pay === 'bar' ? 'Bar' : 'Unbar', r.pay === 'karte' ? 'EC-Karte' : '', 'EUR', zDec(r.total), zDec(r.total)]);
      if(r.stornoOf) rows['references.csv'].push([...z, r.nr, '', 'Transaktion', 'Storno', '', KASSE_ID, zNr, r.stornoOf]);
      rows['transactions_tse.csv'].push([...z, r.nr, t ? tseIds[t.serial] : '', t ? t.txNr : '', t ? new Date(t.start * 1000).toISOString() : '',
        t ? new Date(t.end * 1000).toISOString() : '', t ? 'Kassenbeleg-V1' : '', t ? t.sigCounter : '', t ? t.signature : '',
        !r.tse ? 'keine Signatur' : r.tse.failed ? 'TSE ausgefallen: ' + (r.tse.reason || '') : '', t ? t.processData : '']);
      r.lines.forEach((l, i) => {
        const it = (C.prod(l.pid) || {});
        const g = l.qty * l.price, n = netOf(g, l.vat);
        const cat = (C.CATS.find(c => c.id === it.cat) || {}).name || '';
        rows['lines.csv'].push([...z, r.nr, i + 1, '', l.name, C.DEVCODE[r.dev] || r.dev, 'Umsatz', special ? (r.pay === 'personal' ? 'Personalverbrauch' : 'Künstlerversorgung') : '',
          1, r.kind === 'storno' ? 1 : 0, 0, l.pid || '', '', it.cat || '', cat, String(l.qty).replace('.', ',') + ',000', '1,000', 'Stück', zDec(l.price)]);
        rows['lines_vat.csv'].push([...z, r.nr, i + 1, UST[l.vat], zDec(g), zDec(n), zDec(g - n)]);
        rows['itemamounts.csv'].push([...z, r.nr, i + 1, 'Umsatz', '', 0, l.pid || '', String(l.qty).replace('.', ',') + ',000', zDec(l.price)]);
      });
    });
  });
  const files = {};
  Object.keys(TABLES).forEach(name => {
    files[name] = [TABLES[name].map(c => c[0]), ...rows[name]].map(r => r.map(cell).join(';')).join('\r\n') + '\r\n';
  });
  files['index.xml'] = indexXml(evs);
  files['LIESMICH.txt'] = [
    'Pinkus · DSFinV-K-Vorschau',
    '',
    'Dieser Export ist nach dem Aufbau der DSFinV-K 2.x erstellt, aber NICHT mit dem amtlichen Prüfwerkzeug geprüft.',
    'Die TSE-Daten stammen aus einer SIMULATION, solange keine zertifizierte TSE angeschlossen ist.',
    'Für eine Kassen-Nachschau oder Betriebsprüfung den Export der zertifizierten Cloud-TSE verwenden.',
    '',
    'Zeitraum: ' + (evs.length ? `${evs[0].date} bis ${evs[evs.length - 1].date}` : 'leer'),
    'Abschlüsse: ' + evs.length,
    'Erstellt: ' + new Date().toISOString(),
    '',
  ].join('\r\n');
  return files;
}
function indexXml(evs){
  const x = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const col = ([name, t]) => `      <VariableColumn><Name>${name}</Name>${t === 'n' ? '<Numeric><Accuracy>2</Accuracy></Numeric>'
    : t === 'i' ? '<Numeric/>' : t === 'd' ? '<Date><Format>YYYY-MM-DDThh:mm:ss</Format></Date>' : '<AlphaNumeric/>'}</VariableColumn>`;
  const tables = Object.keys(TABLES).map(name => `    <Table>
      <URL>${name}</URL>
      <Name>${name.replace('.csv', '')}</Name>
      <DecimalSymbol>,</DecimalSymbol>
      <DigitGroupingSymbol>.</DigitGroupingSymbol>
      <Range><From>2</From></Range>
      <VariableLength>
        <ColumnDelimiter>;</ColumnDelimiter>
        <RecordDelimiter>&#13;&#10;</RecordDelimiter>
        <TextEncapsulator>"</TextEncapsulator>
${TABLES[name].map(col).join('\n')}
      </VariableLength>
    </Table>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE DataSet SYSTEM "gdpdu-01-09-2004.dtd">
<DataSet>
  <Version>1.0</Version>
  <DataSupplier><Name>Pinkus</Name><Location></Location><Comment>DSFinV-K-Vorschau, ${x(evs.length)} Abschlüsse</Comment></DataSupplier>
  <Media>
    <Name>DSFinV-K</Name>
${tables}
  </Media>
</DataSet>
`;
}

/* ---------- ZIP (ohne Kompression) ---------- */
const CRC_TABLE = (() => { const t = new Uint32Array(256); for(let n = 0; n < 256; n++){ let c = n; for(let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(bytes){ let c = 0xFFFFFFFF; for(let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
// files: {name: string | Uint8Array} → Uint8Array (ZIP)
function zip(files, when){
  const enc = new TextEncoder();
  const d = when ? new Date(when) : new Date();
  const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const parts = [], central = [];
  let offset = 0;
  Object.keys(files).forEach(name => {
    const data = typeof files[name] === 'string' ? enc.encode(files[name]) : files[name];
    const nm = enc.encode(name), crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); // Bit 11: Namen in UTF-8
    h.setUint16(8, 0, true); h.setUint16(10, dosTime, true); h.setUint16(12, dosDate, true);
    h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true);
    h.setUint16(26, nm.length, true); h.setUint16(28, 0, true);
    parts.push(new Uint8Array(h.buffer), nm, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint16(10, 0, true); c.setUint16(12, dosTime, true); c.setUint16(14, dosDate, true);
    c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
    c.setUint16(28, nm.length, true); c.setUint32(42, offset, true);
    central.push(new Uint8Array(c.buffer), nm);
    offset += 30 + nm.length + data.length;
  });
  const cdSize = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, Object.keys(files).length, true); end.setUint16(10, Object.keys(files).length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let pos = 0; all.forEach(p => { out.set(p, pos); pos += p.length; });
  return out;
}

return {csv, dec, receiptsCsv, eveningsCsv, productsCsv, dsfinvk, zip, crc32, TABLES};
});
