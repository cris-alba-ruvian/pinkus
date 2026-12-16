# Pinkus mit Supabase einrichten

So kommen die Tablets in den Live-Betrieb. Dauer: etwa 20 Minuten.

## 1. Supabase-Projekt anlegen

1. Auf supabase.com ein Konto und ein neues Projekt anlegen.
2. **Region: Frankfurt (eu-central-1)**, damit die Daten in Deutschland liegen.
3. Das Datenbank-Passwort im Passwort-Manager speichern. Die App braucht es nicht.
4. Den Auftragsverarbeitungsvertrag (AVV/DPA) von Supabase abschließen. Er wird im Dashboard angeboten.

> **Tarif:** Kostenlose Projekte werden nach einer Woche ohne Nutzung pausiert und haben keine
> automatischen Backups. Für echte Kassendaten den Pro-Tarif nehmen. Bitte die aktuellen
> Bedingungen auf supabase.com/pricing prüfen.

## 2. Datenbank vorbereiten

1. Im Dashboard **SQL Editor → New query** öffnen.
2. Den Inhalt von [`schema.sql`](schema.sql) einfügen und **Run** klicken. Das Skript lässt sich gefahrlos wiederholen.
3. Den Kopplungscode setzen: mindestens 8 Zeichen, gut merkbar fürs Team, aber nicht ratbar.

   ```sql
   select pinkus.set_pairing_code('hier-euer-langer-code');
   ```

4. **Personal anlegen**, und zwar vor dem Koppeln des ersten Tablets. Ohne Personal kommt nach dem
   Abmelden niemand mehr in die Kasse. Für jede Person eine Zeile mit Name und PIN (4–8 Ziffern):

   ```sql
   select pinkus.staff_set('Alex', '482915');
   select pinkus.staff_set('Jana', '730158');
   ```

   Zu einfache PINs wie `1234` oder `1111` lehnt der Server ab. Gespeichert wird nur ein Hash, nie die PIN.

## 3. Realtime einschalten

Unter **Project Settings → Realtime** den öffentlichen Zugriff auf Kanäle erlauben.
Über diesen Kanal geht nur die Nachricht „es gibt Neues“ (eine Nummer), keine Buchungsdaten.
Ohne Realtime funktioniert alles trotzdem: Die Tablets fragen dann alle 15 Sekunden nach.

## 4. Zugangsdaten für die Tablets notieren

Unter **Project Settings → API** (bzw. **API Keys**):

- **Project URL** (z. B. `https://abcdefgh.supabase.co`)
- **anon** bzw. **publishable key**

Beide sind öffentlich gedacht und dürfen auf den Tablets stehen. Den **service_role**- bzw.
**secret key** niemals in die App eintragen.

## 5. App veröffentlichen (Vercel)

Der Ordner `pinkus` wird so, wie er ist, veröffentlicht. `vercel.json` und `.vercelignore` liegen bereit.

- Mit der Vercel-CLI im Ordner `pinkus`: `npx vercel --prod`
- oder den Ordner in ein GitHub-Repository legen und dort in Vercel importieren.

Die App ist danach unter `https://….vercel.app/` erreichbar. Für den Offline-Start ist HTTPS nötig.

## 6. Tablets koppeln

Auf jedem iPad:

1. Die App-Adresse in Safari öffnen, dann **Teilen → Zum Home-Bildschirm**.
   Als Home-Bildschirm-App behält Safari die Kassendaten dauerhaft.
2. Die App vom Home-Bildschirm starten, anmelden und den Tab **Abend → Verbindung** öffnen.
3. Server-Adresse, öffentlichen Schlüssel und Kopplungscode eintragen, die **Kasse** wählen und auf
   **Koppeln** tippen.

Danach ist das Tablet fest dieser Kasse zugeordnet. Oben rechts steht dann „Live“.

| Anzeige | Bedeutung |
|---|---|
| Live | Alles abgeglichen |
| Sende 2 … | Buchungen gehen gerade raus |
| Offline · 3 offen | Kein Netz. Es wird normal weiterverkauft und später gesendet. |
| Gerät gesperrt | Das Tablet wurde auf dem Server gesperrt; neu koppeln |

## Betrieb

- **Neuer Abend:** Nach dem Z-Bon im Tab „Abend“ auf **Neuen Abend beginnen** tippen.
  Die Belegnummern laufen pro Kasse weiter.
- **Personal:** Die Tablets holen Namen und PIN-Hashes beim Abgleich (alle 15 s) und speichern sie.
  So klappt die Anmeldung auch ohne WLAN. Geprüft wird die PIN auf dem Tablet, sie wird nie übertragen.
  - Person anlegen oder PIN ändern: `select pinkus.staff_set('Alex', '482915');`
  - Person sperren: `select pinkus.staff_disable('Alex');` Ist die Person gerade angemeldet,
    wird sie beim nächsten Abgleich abgemeldet. Ihre bisherigen Verkäufe bleiben erhalten.
  - Übersicht: `select name, active, updated_at from pinkus.staff order by name;`
  - Nach 5 falschen PINs sperrt das Tablet die Person für 30 s, danach jeweils doppelt so lange (max. 15 min).
- **Tablet verloren:** sperren (SQL Editor):
  `update pinkus.devices set active = false where name = 'iPad Kerle';`
- **Doppelte Belegnummern prüfen** (sollte immer leer sein):
  `select * from pinkus.receipt_number_conflicts;`
- **Gekoppelte Geräte ansehen** (mit App-Version und wartenden Buchungen):
  `select name, kasse, active, last_seen, app_version, pending from pinkus.devices order by last_seen desc;`
- **Fehlerprotokoll der Tablets** (Abstürze, Speicher- und Serverfehler, 90 Tage):
  `select received_at, kasse, app_version, kind, msg, count from pinkus.client_log order by id desc limit 50;`
- **Kassen- und Tagesabschluss:** Vor dem Abschluss fragt das Tablet den Server, ob ein anderes Tablet
  derselben Kasse (beim Tagesabschluss: aller Kassen) noch Ungesendetes hat oder seit über 2 Minuten nicht
  erreichbar ist. Dann erscheint eine Warnung; abschließen geht trotzdem. Buchungen, die erst danach ankommen,
  bleiben erhalten, werden markiert und im Tab „Abend“ gemeldet. Der Z-Bon behält seine Summen.

## Getränkekarte

Die Karte pflegt die Leitung direkt in der App, jederzeit, unabhängig vom Abend:

1. Einmal festlegen, wer Leitung ist (SQL Editor): `select pinkus.staff_role('Name', 'leitung');`
   Zurück zur normalen Rolle: `select pinkus.staff_role('Name', 'service');`
2. **Auf einem Kassen-Tablet:** als Leitung anmelden, dann erscheint oben der Bereich **„Verwaltung“**.
3. **Im Büro (Laptop/PC):** pinkus.vercel.app öffnen und im Tab „Abend“ mit dem Kopplungscode koppeln,
   als Kasse **„Büro (nur Verwaltung, bucht nicht)“** wählen. Danach zeigt das Gerät nur die Getränkekarte
   und lässt nur die Leitung hinein.

Beim Speichern prüft der Server die PIN der Leitung noch einmal. Die Tablets holen die neue Karte beim nächsten
Abgleich (etwa alle 15 s). Getränke werden nie gelöscht, nur „nicht im Verkauf“ geschaltet; bereits gebuchte
Belege behalten Name, Preis und Steuersatz. Beim allerersten Speichern wird die eingebaute Karte auf den Server
übernommen.

- **Änderungsprotokoll** (wer, wann, vorher/nachher; nicht löschbar): in der App unter „Verwaltung“ oder
  `select at, by_name, product_id, old, new from pinkus.product_log order by id desc limit 50;`

## TSE und Belege

Jeder Verkauf und jedes Storno wird direkt nach dem Buchen signiert. Die Signatur ist ein eigenes Ereignis
(`tse`), das am Beleg hängt und mit den anderen Buchungen zum Server geht.

- **Zurzeit eine Simulation:** echte ECDSA-Signaturen (P-256) mit einem Schlüssel, der nur auf dem jeweiligen
  Tablet liegt, mit Transaktions- und Signaturzähler wie bei einer echten TSE. Jeder Beleg trägt den Hinweis
  „TSE-SIMULATION · KEINE ZERTIFIZIERTE TSE“. Für echten Verkauf an Gäste muss eine zertifizierte TSE her
  (geplant: Cloud-TSE von fiskaly, angesprochen über den Server; an der Kasse ändert sich dafür nichts).
- **Ausfall:** Antwortet die TSE nicht innerhalb von 4 Sekunden, wird trotzdem verkauft. Der Beleg bekommt
  den Vermerk „TSE ausgefallen“, die Belegliste zeigt ihn, und unter **Abend → TSE** steht die Anzahl.
  Zum Vorführen lässt sich dort ein Ausfall simulieren.
- **QR-Code am Beleg:** enthält die Prüfwerte nach DSFinV-K (Kasse, Vorgangsdaten, Zähler, Zeiten,
  Signatur, öffentlicher Schlüssel).
- **E-Bon:** Im Beleg „E-Bon aufs Handy“ tippen, der Gast scannt den großen QR-Code. Der Beleg steckt
  vollständig im Link (hinter `#`, wird nie an einen Server geschickt) und öffnet sich unter
  `/bon.html`. Die Seite prüft die Signatur auf dem Handy und erkennt veränderte Links.
- **Drucken:** „Drucken“ im Beleg druckt nur den Bon (80-mm-Breite). Ein Bondrucker muss dafür als
  Drucker am Tablet eingerichtet sein.

## Betriebsdaten

Name und Anschrift des Betriebs sind auf jedem Beleg Pflicht. Die Leitung trägt sie unter **Verwaltung → Betrieb**
ein (im Büro: Reiter „Betrieb“): Name, Straße, PLZ, Ort, freiwillig Telefon, Steuernummer bzw. USt-IdNr. und
eine Fußzeile. Gespeichert wird mit PIN auf dem Server (`pinkus_business_save`), jede Änderung steht im
Protokoll „Letzte Änderungen“. Die Kassen holen die Daten mit der Getränkekarte und drucken sie auf Beleg,
Z-Bon und E-Bon; der DSFinV-K-Export nimmt sie ebenfalls. Solange Name und Anschrift fehlen, zeigt die
Verwaltung einen Hinweis.

## EC-Gerät

**Live** gibt die Kasse den Betrag vor, ihr tippt ihn am Gerät ein und bestätigt die Zahlung. Eine direkte Verbindung
gibt es noch nicht, dafür muss das Modell des Geräts feststehen.

**In der Demo** ist ein simuliertes Gerät verbunden (Tab **Abend → EC-Gerät**, dort auch abschaltbar). Es fließt kein
echtes Geld, deshalb gibt es die Simulation auf gekoppelten Tablets nicht. Zum Vorführen lassen sich Ablehnung, Abbruch
und ein WLAN-Ausfall beim Zahlen auslösen. Gebucht wird erst, wenn das Gerät „bezahlt“ meldet. Bleibt das Ergebnis
unklar, fragt die Kasse beim Gerät nach, statt noch einmal zu kassieren, auch nach einem Neustart. Ein Storno bucht
zuerst auf die Karte zurück. „Am Gerät seit Kassenschnitt“ und „Davon in der Kasse gebucht“ müssen übereinstimmen.

Ein echtes Gerät wird in `js/ec.js` angeschlossen; welche Funktionen es braucht, steht dort am Anfang.

## Gäste-Bestellung

Gäste scannen einen QR-Code, wählen am Handy Getränke für die Pause und bezahlen an der Theke. Eine Gastbestellung
ist noch **kein Umsatz**: erst beim Kassieren entsteht wie immer ein Beleg mit TSE-Signatur.

1. `supabase/schema.sql` ausführen (legt Tabelle `pinkus.guest_orders` und die `pinkus_guest_…`-Funktionen an).
2. An einer Kasse im Tab **Abend → Gäste-Bestellung** den Schalter einschalten. Dann „QR-Code zeigen und drucken“.
3. Bestellungen erscheinen an der gewählten Theke im Bon und unter **Pause → Gäste**. „Kassieren“ legt sie auf den
   Bon; nach Platzwahl und Zahlung sieht der Gast seinen Platz auf dem Handy.

Gut zu wissen: Preise rechnet immer der Server. Der QR-Code bleibt gültig, bis die Leitung „Neuer QR-Code“ wählt.
Der Tagesabschluss schließt die Gäste-Bestellung, am nächsten Abend muss sie wieder eingeschaltet werden.
Gespeichert wird nur der angegebene Name; Bestellungen, die älter als 2 Tage sind, werden beim nächsten Ein- oder
Ausschalten gelöscht. Grenzen gegen Missbrauch: 40 Bestellungen pro Minute, 200 offene, 10 Stück je Getränk.

## Auswertungen und Export

Nur für die Leitung: am Tablet unter **Verwaltung → Auswertungen**, im Büro als eigener Reiter.

- Zeitraum wählen (heute, 7 Tage, Monat, Vormonat, Jahr oder frei). Die Buchungen kommen seitenweise vom
  Server (Funktion `pinkus_report_events`, prüft Rolle und PIN); gerechnet wird mit demselben Kern wie Kasse
  und Z-Bon. Ein Abend reicht von „Neuer Abend“ bis zum nächsten; Buchungen nach Mitternacht zählen zum Vortag.
- Angezeigt werden Umsatz brutto/netto, Bar/Karte, Umsatz je Abend, Top-Getränke, Kassen, Uhrzeit,
  Umsatzsteuer je Satz, Bedienung, und Hinweise auf Abende ohne Tagesabschluss oder TSE-Ausfälle.
- **Export:** Belege (eine Zeile je Position), Abende und Getränke als CSV für Excel und Steuerberatung;
  **DSFinV-K (ZIP)** als Vorschau nach dem Aufbau der Finanzverwaltung. Nicht amtlich geprüft: den verbindlichen
  DSFinV-K-Export liefert später die zertifizierte Cloud-TSE.

## Belastungstest

`npm run test:last` spielt mehrere Abende mit vier Kassen und einem Büro-Gerät durch: mit dem echten App-Code, WLAN-Ausfällen,
Neustarts mitten im Buchen, Stornos und Gast-Bestellungen. Danach rechnet er alles unabhängig nach. Er legt dafür eine eigene
Datenbank in einem temporären Ordner an und berührt Supabase nicht. Nötig ist ein lokal installiertes PostgreSQL (sonst `PGBIN` auf
dessen `bin`-Ordner setzen). `SEED=2` ergibt einen anderen Ablauf, `SEK=60` einen längeren. Der Rechner darf dabei nicht in den Standby gehen.

Nicht geprüft werden echte Tablets, Safari und Supabase Realtime. Dafür braucht es den Test vor Ort.

## Nach einem App-Update

Wenn sich `schema.sql` geändert hat, die Datei einmal komplett im SQL Editor ausführen (wiederholbar,
Buchungen bleiben erhalten). Solange das nicht passiert ist, läuft die Kasse wie bisher, nur ohne
Gerätestatus und Fehlerprotokoll auf dem Server. **Wichtig ab Version 2026.12.14c:** Ohne das neue Schema
lehnt der Server die TSE-Signaturen ab, und die Tablets können nicht mehr synchronisieren. Also erst das
Schema einspielen, dann die App veröffentlichen. Ab Version 2026.12.14d braucht die Auswertung zusätzlich die Funktion
`pinkus_report_events` aus dem neuen Schema (ohne sie zeigt die App einen Hinweis, verkauft wird weiter).

## Noch nicht enthalten

- **Zertifizierte TSE und DSFinV-K-Export** fehlen noch (die TSE ist bisher simuliert, siehe oben).
  Vor echtem Verkauf an Gäste ist eine zertifizierte TSE Pflicht.
