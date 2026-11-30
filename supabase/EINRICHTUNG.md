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
- **Tablet verloren:** sperren (SQL Editor):
  `update pinkus.devices set active = false where name = 'iPad Kerle';`
- **Doppelte Belegnummern prüfen** (sollte immer leer sein):
  `select * from pinkus.receipt_number_conflicts;`
- **Gekoppelte Geräte ansehen:**
  `select name, kasse, active, last_seen from pinkus.devices order by last_seen desc;`

## Noch nicht enthalten

- **Personal-PINs:** Jede vierstellige PIN funktioniert noch, die Prüfung auf dem Server fehlt.
- **Tagesabschluss:** Er prüft bisher nur, ob das eigene Tablet alles gesendet hat,
  nicht alle Tablets.
- **TSE und DSFinV-K** (KassenSichV) fehlen noch.
  Vor echtem Verkauf an Gäste ist eine zertifizierte TSE Pflicht.
