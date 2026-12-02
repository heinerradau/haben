---
title: "REST-API für Kontakte und Rechnungsentwürfe"
description: >-
  Über die REST-API von Haben Kontakte und Rechnungsentwürfe aus eigenen Werkzeugen anlegen, etwa
  Bestellungen aus Shops – mit OpenAPI-Beschreibung.
---

# REST-API

Über die REST-API legen eigene Werkzeuge und Automationen Kontakte und Rechnungsentwürfe in Haben an, etwa eine Automation, die Bestellungen aus Etsy oder eBay holt. Haben bekommt dafür keine eigene Bestellverwaltung: Die Bestellung bleibt auf der Plattform, Haben schreibt die Rechnung dazu. Ebenso liefern eigene Werkzeuge, Dokumentenarchive und Skripte Eingangsbelege an Haben, die dort unter **Belege** als „Zu prüfen“ landen.

Die Oberfläche einer solchen Automation kannst du als [eigene Seite](eigene-seiten.md) ins Menü von Haben hängen.

Die API **bucht nichts, schreibt nichts fest und versendet nichts**. Ein Entwurf aus der API ist ein Entwurf wie jeder andere: Du prüfst ihn in Haben und schreibst ihn dort mit einem Klick fest. Das bleibt wegen GoBD so, denn erst mit dem Festschreiben bekommt die Rechnung ihre Nummer, ihr PDF und ihre Buchung. Genauso wird ein Beleg aus der API erst gebucht, wenn du ihn in Haben geprüft hast.

| Bereich | Was die API kann |
| --- | --- |
| Kontakte | auflisten und suchen, lesen, anlegen, ändern (nicht löschen: Kontakte sind versioniert) |
| Rechnungen | alle lesen, auch festgeschriebene; Entwürfe anlegen, ändern und löschen, solange sie Entwurf sind |
| Belege | hochladen (landen als „Zu prüfen“), auflisten und lesen, ob sie schon geprüft und gebucht sind; nicht ändern oder löschen |

Die vollständige Beschreibung als OpenAPI 3.1 liefert Haben selbst unter `https://<deine Adresse>/api/v1/openapi.json`, ohne Token. Werkzeuge wie Swagger UI, Bruno oder Postman lesen sie ein.

## Einrichten

1. **Einstellungen → KI-Assistenten und API** öffnen und **Zugang für KI-Assistenten und API einschalten**.
2. Unter **API-Tokens** einen Namen vergeben (z. B. „Shop-Automation“), die Gültigkeit wählen und unter **Rechte** nur ankreuzen, was das Werkzeug braucht. Für Bestellungen sind das meist „Kontakte lesen, anlegen und ändern“ und „Rechnungen lesen, Entwürfe anlegen, ändern und löschen“; den Haken bei „KI-Assistent (MCP)“ nimmst du dann heraus.
3. **Token anlegen** und das Token sofort kopieren: Haben speichert nur seinen SHA-256-Hash und zeigt es nie wieder an.

Es sind dieselben Tokens wie für die [KI-Assistenten](ki-assistenten.md); was ein Token darf, sagen allein seine Rechte. Anlegen und widerrufen kann sie nur der Inhaber, nicht der [Zugang der Steuerberatung](steuerberatung.md). Jedes Werkzeug sollte sein eigenes Token bekommen. **Widerrufen** sperrt es sofort, den Zugang ausschalten sperrt alle auf einmal.

| Recht | Erlaubt |
| --- | --- |
| `kontakte:lesen` | `GET /kontakte`, `GET /kontakte/{id}` |
| `kontakte:schreiben` | dazu `POST /kontakte`, `PATCH /kontakte/{id}` |
| `rechnungen:lesen` | `GET /rechnungen`, `GET /rechnungen/{id}` |
| `rechnungen:entwuerfe` | dazu `POST /rechnungen`, `PATCH /rechnungen/{id}`, `DELETE /rechnungen/{id}` |
| `belege:lesen` | `GET /belege`, `GET /belege/{id}`, `GET /belege/{id}/datei` |
| `belege:anlegen` | dazu `POST /belege` |
| `belege:auslesen` | `GET /belege`, `GET /belege/{id}` und `POST /belege/{id}/auslesung` |
| `belege:aendern` | `GET /belege`, `GET /belege/{id}` und `PATCH /belege/{id}` |
| `belege:buchen` | `GET /belege`, `GET /belege/{id}`, `POST /belege/{id}/buchung` und `POST /belege/{id}/storno` |
| `bank:lesen` | `GET /bank/konten`, `GET /bank/umsaetze`, `GET /bank/umsaetze/{id}` |
| `bank:einlesen` | dazu `POST /bank/importe` |
| `bank:zuordnen` | dazu `POST /bank/umsaetze/{id}/zuordnung` |
| `haben:lesen` | die Werkzeuge über [MCP](ki-assistenten.md) und in der REST-API nur `GET /geschaeft`, `GET /geschaeft/bereiche/{id}` |

Schreiben und anlegen schließen lesen ein. Ein Token ohne das nötige Recht bekommt `403`.

## Grundlagen

- **Adresse:** `https://<deine Adresse>/api/v1`. Die Version steht im Pfad. Innerhalb von `v1` kommen höchstens Felder und Endpunkte dazu; ein Client sollte unbekannte Felder in Antworten deshalb übergehen. Was nicht mehr dazu passt, kommt als `v2`.
- **Anmeldung:** Header `Authorization: Bearer hb_…`. Die Sitzung aus dem Browser reicht der API nicht, das Cookie zählt dort nicht.
- **Format:** JSON mit `Content-Type: application/json`, höchstens 1 MB je Anfrage. Nur das Hochladen von Belegen und das Einlesen von Kontoauszügen nehmen `multipart/form-data`, mit der Grenze aus Haben (20 MB je Datei).
- **Einheiten wie überall in Haben:** Beträge in ganzen Cent (`5712` = 57,12 €), Steuersätze in Basispunkten (`1900` = 19 %, `700` = 7 %, `0`), Mengen in Tausendsteln (`1000` = 1 Stück, `1500` = 1,5 Stunden), Datum als `JJJJ-MM-TT`. Bei Fremdwährung sind `net`, `tax` und `gross` in Euro umgerechnet, die Einzelpreise stehen in der Währung der Rechnung.
- **Listen** haben `limit` (1 bis 500, Vorgabe 100) und `offset` und antworten mit `{ "data": […], "total": …, "limit": …, "offset": … }`.
- **Grenze:** 120 Anfragen je Minute und Token, darüber `429` mit `Retry-After: 60`. Werkzeuge über MCP und die API zählen zusammen.
- **Protokoll:** Jeder Aufruf steht ohne Inhalte unter **Letzte Aufrufe** (z. B. `POST /rechnungen`), 90 Tage lang. Was die API anlegt oder ändert, steht im Änderungsprotokoll mit dem Token als Akteur: seiner ID und seinem Namen (`api:5b1d0c4e-…:Shop-Automation`). Über die ID bleiben zwei Tokens mit gleichem Namen unterscheidbar, etwa nach Widerruf und Neuanlage; ältere Einträge tragen nur den Namen (`api:Shop-Automation`).

### Fehler

Jeder Fehler hat dieselbe Form, mit einer deutschen Meldung und bei ungültigen Eingaben einer Liste je Feld:

```json
{
  "error": {
    "code": "validation_failed",
    "message": "Ungültige Eingabe. lines.0.taxRate: Ungültige Option: erwartet eine von 1900|700|0",
    "issues": [{ "path": "lines.0.taxRate", "message": "Ungültige Option: erwartet eine von 1900|700|0" }]
  }
}
```

| Status | `code` | Bedeutung |
| --- | --- | --- |
| 400 | `validation_failed`, `invalid_json`, `invalid_multipart` | Eingabe ungültig, unbekanntes Feld, kein JSON oder kein gültiges Formular |
| 401 | `unauthorized` | Kein, ein falsches, abgelaufenes oder widerrufenes Token, oder der Zugang ist ausgeschaltet |
| 403 | `forbidden` | Dem Token fehlt das Recht; die Meldung nennt es |
| 404 | `not_found` | Unbekannter Pfad oder Datensatz |
| 405 | `method_not_allowed` | Methode gibt es hier nicht; `Allow` nennt die erlaubten |
| 409 | `conflict` | Die Rechnung ist festgeschrieben, oder ein Entwurf, den nur Haben selbst bearbeitet (Storno, Korrektur, Abschlag, Schlussrechnung, aus einem Angebot); bei Belegen: dieselbe Datei liegt mit einer anderen oder ohne Referenz schon vor, `existingId` nennt den Beleg |
| 413, 415 | `payload_too_large`, `unsupported_media_type` | Body größer als 1 MB (Beleg: Datei größer als 20 MB) oder nicht als JSON (Beleg: nicht als `multipart/form-data`, oder die Datei ist kein PDF, Bild oder E-Rechnungs-XML) |
| 422 | `unprocessable` | Fachlich abgelehnt, etwa ein unbekannter Kontakt |
| 429 | `rate_limited` | Zu viele Anfragen |
| 500 | `internal_error` | Fehler im Server; die Details stehen nur im Server-Log |

## Bestell-, Auftrags- und Lieferscheinnummer

Ein Rechnungsentwurf nimmt `buyerOrderReference` (Bestellnummer des Kunden, BT-13), `sellerOrderReference` (eigene Auftragsnummer, BT-14) und `despatchAdviceReference` (Lieferscheinnummer, BT-16) an, je bis 100 Zeichen, leer = keine. Sie stehen im PDF und in der E-Rechnung an ihrem eigenen Feld ([Rechnungen](rechnungen.md#bestellnummer-auftrag-und-lieferschein)). `PATCH` ohne diese Felder behält sie. Die externe Referenz (unten) bleibt davon getrennt; soll die Bestellnummer der Plattform auf der Rechnung stehen, schick sie zusätzlich als `sellerOrderReference` oder `buyerOrderReference`.

## Externe Referenz: eine Rechnung je Bestellung

Ein Rechnungsentwurf kann eine externe Referenz tragen: `externalSource` ist die Plattform (Kleinbuchstaben, Ziffern, `.`, `-`, `_`, etwa `etsy` oder `ebay`), `externalId` die Bestellnummer dort. Beide gibt es nur zusammen, und zusammen sind sie eindeutig.

- **Kein Duplikat:** Schickt ein Workflow dieselbe Bestellung ein zweites Mal, legt Haben nichts an, sondern antwortet mit `200` und der vorhandenen Rechnung, unverändert. Neu angelegt heißt `201`. Das gilt auch, wenn zwei Anfragen gleichzeitig kommen; ein eindeutiger Index in der Datenbank sichert es ab.
- **Rechnung zur Bestellung finden:** `GET /rechnungen?externalSource=etsy&externalId=3141592653`.
- **Die Referenz gehört zum Vorgang:** Sie lässt sich nach dem Anlegen nicht ändern. Wird der Entwurf gelöscht, ist sie wieder frei. Nach dem Festschreiben ist sie Teil der Rechnung, gesperrt und versiegelt wie die übrigen Felder ([Hash-Kette und Siegel](buchhaltung.md#manipulationserkennung-hash-kette-und-siegel)); dieselbe Bestellung liefert dann weiter diese Rechnung. Ein Storno trägt keine Referenz.

## Beispiele

Die Beispiele nehmen an, dass Adresse und Token in Variablen stehen:

```sh
HABEN=https://haben.example.de/api/v1
TOKEN=hb_…
```

Kontakt zu einer E-Mail-Adresse suchen (`q` sucht in Name, E-Mail und Kundennummer):

```sh
curl -s "$HABEN/kontakte?q=anna@example.com" -H "Authorization: Bearer $TOKEN"
```

Kontakt anlegen; nur `name` ist Pflicht, `land` ist ohne Angabe `DE`, die Kundennummer vergibt Haben, wenn unter Einstellungen ein Format steht:

```sh
curl -s -X POST "$HABEN/kontakte" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name": "Anna Muster", "strasse": "Lindenweg 3", "plz": "10115", "ort": "Berlin", "email": "anna@example.com"}'
```

Rechnungsentwurf zu einer Etsy-Bestellung, zwei Becher zu je 24,00 € netto mit 19 %. Nicht genannte Felder nehmen die Vorgaben aus den Firmendaten (Zahlungsziel, Format, Einleitung, Kleinunternehmer), Format, Sprache und Skonto wie im Rechnungseditor vom Kontakt (sein Standardformat, mit Leitweg-ID XRechnung), das Datum ist heute:

```sh
curl -s -X POST "$HABEN/rechnungen" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{
  "contactId": "8b0c…",
  "externalSource": "etsy",
  "externalId": "3141592653",
  "note": "Danke für deine Bestellung!",
  "lines": [
    { "description": "Keramikbecher handgemacht", "quantity": 2000, "unit": "Stk.", "unitPrice": 2400, "taxRate": 1900 }
  ]
}'
```

Je Position nimmt die API optional `detail` (Text unter der Bezeichnung, BT-154) und `itemNumber` (Artikelnummer, BT-155, bis 50 Zeichen) an.

Die Antwort enthält Summen, Positionen und `url`, den Link auf den Entwurf in Haben:

```json
{
  "id": "5f3e…",
  "status": "draft",
  "listStatus": "entwurf",
  "number": null,
  "net": 4800,
  "tax": 912,
  "gross": 5712,
  "externalSource": "etsy",
  "externalId": "3141592653",
  "url": "https://haben.example.de/rechnungen/5f3e…",
  "lines": [{ "position": 1, "description": "Keramikbecher handgemacht", "quantity": 2000, "unit": "Stk.", "unitPrice": 2400, "taxRate": 1900, "net": 4800, "detail": "", "itemNumber": "" }]
}
```

Skonto steht in `skonto` als Liste von Stufen, Frist in Tagen ab dem Rechnungsdatum und Satz in Basispunkten: `"skonto": [{ "days": 10, "percent": 200 }]` für 2 % in 10 Tagen, `[]` für keins. Ohne Angabe gilt das Skonto des Kontakts, sonst das aus den Firmendaten, ohne Stufen über das Zahlungsziel hinaus; bei Fremdwährung keins (siehe [Skonto](rechnungen.md#skonto)).

Endpreise inklusive Umsatzsteuer, wie in Shops üblich, gehen mit `"priceMode": "brutto"`; dann ist `unitPrice` der Bruttopreis in Cent. Einheiten sind `Std.`, `Tag`, `Monat`, `Stk.`, `Psch.` und `km`.

Entwurf ändern, nur die genannten Felder; `lines` ersetzt alle Positionen. Ohne `skonto` passt sich das Skonto des Entwurfs an: Stufen über ein neues Zahlungsziel hinaus entfallen, bei Fremdwährung entfällt es ganz. Beispiel:

```sh
curl -s -X PATCH "$HABEN/rechnungen/5f3e…" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"serviceFrom": "2026-11-02", "serviceTo": "2026-11-02"}'
```

Entwurf löschen (antwortet `204`), etwa wenn die Bestellung storniert wurde, bevor du die Rechnung festgeschrieben hast:

```sh
curl -s -X DELETE "$HABEN/rechnungen/5f3e…" -H "Authorization: Bearer $TOKEN"
```

Ist die Rechnung schon festgeschrieben, antworten Ändern und Löschen mit `409`. Korrigiert wird dann in Haben per Storno ([Rechnungen](rechnungen.md)). Ob eine Rechnung bezahlt ist, zeigen `listStatus`, `paid` und `open` aus dem Bankabgleich.

## Ablauf für Bestellungen

Ein Ablauf für Bestellungen sieht typischerweise so aus:

1. Neue Bestellungen von der Plattform holen (Trigger oder Zeitplan).
2. `GET /kontakte?q=<E-Mail>`; ist `total` 0, den Kontakt mit `POST /kontakte` anlegen.
3. `POST /rechnungen` mit `contactId`, `externalSource`, `externalId` und den Positionen. Läuft der Abruf doppelt, kommt `200` mit der vorhandenen Rechnung statt eines Duplikats.
4. In Haben die Entwürfe prüfen und festschreiben, dann wie gewohnt versenden.

## Belege

Ein Dokumentenarchiv, ein Scanner mit eigenem Skript oder ein Werkzeug, das Rechnungen aus einem Postfach oder Kundenportal holt, schickt Eingangsbelege mit `POST /belege` an Haben. Der Beleg geht denselben Weg wie ein Upload unter **Belege**:

- **Formate und Größe** wie beim Upload: PDF, JPEG, PNG, WebP, HEIC und E-Rechnungs-XML (XRechnung, ZUGFeRD), höchstens 20 MB. Haben erkennt das Format am Inhalt, nicht am Dateinamen. Genau eine Datei je Anfrage, im Feld `datei` oder `file` (für Werkzeuge mit festem Feldnamen wie [Paperless-ngx](#paperless-ngx)); beide zugleich lehnt die API mit `400` ab.
- **Auslesen:** Eine E-Rechnung liest Haben sofort, die Antwort enthält dann schon Lieferant, Nummer, Datum und Beträge. Andere PDFs und Fotos liest die [KI-Auslesung](belege.md#ki-auslesung) im Hintergrund, wenn sie eingerichtet ist; bis dahin steht `extractionStatus` auf `laeuft`.
- **Nichts wird gebucht.** Der Beleg steht unter Belege als „Zu prüfen“ (`status: "neu"`). Kategorie, Zahlungsweg und Buchen bleiben in Haben.
- **Vorbelegen** lässt sich beim Hochladen nur eine Notiz (`note`). Lieferant, Nummer, Datum und Beträge nimmt `POST /belege` bewusst nicht an: Sie kommen aus der E-Rechnung oder der Auslesung, die sie sonst überschriebe, und geprüft werden sie ohnehin in Haben. Hat dein Werkzeug den Beleg selbst gelesen, liefert es die Werte danach als [gelieferte Auslesung](#gelieferte-auslesung).

Hochladen, mit einer Referenz auf das Dokument im Archiv:

```sh
curl -s -X POST "$HABEN/belege" -H "Authorization: Bearer $TOKEN" \
  -F datei=@rechnung.pdf -F externalSource=archiv -F externalId=4711 -F "note=Aus dem Dokumentenarchiv"
```

Die Antwort ist der Beleg mit `url`, dem Link auf seine Seite in Haben, und `issues`, was vor dem Buchen noch fehlt:

```json
{
  "id": "0c9a…",
  "filename": "rechnung.pdf",
  "status": "neu",
  "booked": false,
  "extractionStatus": "fertig",
  "extractedBy": "zugferd",
  "supplierName": "Hetzner Online GmbH",
  "invoiceNumber": "R0018834512",
  "documentDate": "2026-09-30",
  "gross": 3856,
  "externalSource": "archiv",
  "externalId": "4711",
  "issues": ["Kategorie fehlt"],
  "url": "https://haben.example.de/belege/0c9a…"
}
```

**Kein Beleg doppelt.** `externalSource` (Kleinbuchstaben, Ziffern, `.`, `-`, `_`, etwa `archiv` oder `scanner`) und `externalId` (die Kennung des Dokuments dort) gibt es nur zusammen, und zusammen sind sie eindeutig, auch bei gleichzeitigen Anfragen. Dazu kommt wie beim Upload in Haben die Prüfung über den Inhalt der Datei (SHA-256): Jede Datei gibt es nur einmal.

| Anfrage | Antwort |
| --- | --- |
| Neue Datei, neue oder keine Referenz | `201` mit dem neuen Beleg |
| Referenz gibt es schon (mit derselben oder einer anderen Datei) | `200` mit dem vorhandenen Beleg, unverändert |
| Dieselbe Datei ohne Referenz | `200` mit dem vorhandenen Beleg, wie der Upload in Haben „schon vorhanden“ meldet |
| Dieselbe Datei mit einer anderen Referenz, oder der Beleg wurde ohne Referenz hochgeladen | `409` mit `existingId`; die Referenz bleibt frei |

Das `409` hat einen Grund: Ein Werkzeug merkt sich zu jedem Dokument den Beleg in Haben. Bekäme es für ein zweites Dokument mit derselben Datei den Beleg des ersten, stimmte diese Zuordnung nicht mehr; so sieht es, dass die Datei schon da ist, und unter welchem Beleg.

Stand abfragen, etwa ob ein Beleg schon geprüft und gebucht ist:

```sh
curl -s "$HABEN/belege?externalSource=archiv&externalId=4711" -H "Authorization: Bearer $TOKEN"
curl -s "$HABEN/belege?status=neu" -H "Authorization: Bearer $TOKEN"
curl -s "$HABEN/belege/0c9a…" -H "Authorization: Bearer $TOKEN"
```

`status` ist `neu` („Zu prüfen“) oder `gebucht`, `booked` und `bookedAt` sagen dasselbe als Wahrheitswert und Zeitpunkt. Ein stornierter Beleg bleibt `gebucht`; `cancelledOn` nennt dann das Datum der Gegenbuchung (sonst `null`; siehe [Stornieren](belege.md#stornieren-und-neu-erfassen)), und in der Einzelansicht zeigt `replacedById` auf seine Neuerfassung, `replacesId` umgekehrt von der Neuerfassung auf den stornierten Beleg ([Stornieren und neu erfassen](belege.md#stornieren-und-neu-erfassen)). Ein gebuchter Beleg ist gesperrt und versiegelt, mit seiner Referenz ([Hash-Kette und Siegel](buchhaltung.md#manipulationserkennung-hash-kette-und-siegel)); dieselbe Referenz liefert dann weiter diesen Beleg. Löschst du einen ungebuchten Beleg in Haben, ist seine Referenz wieder frei. Die Datei selbst gibt die API nicht heraus, und ändern oder löschen lässt sich ein Beleg nur in Haben.

### Belegdatei abrufen

`GET /belege/{id}/datei` (Recht `belege:lesen`) liefert die abgelegte Datei unverändert, mit ihrem `Content-Type` und nicht als JSON:

```sh
curl -s "$HABEN/belege/0c9a…/datei" -H "Authorization: Bearer $TOKEN" -o beleg.pdf
```

So liest ein Werkzeug oder KI-Assistent auch Belege, die du in Haben hochgeladen, mit dem Handy fotografiert oder per E-Mail bekommen hast, und liefert die Werte danach als gelieferte Auslesung.

### Gelieferte Auslesung

Ein KI-Assistent oder ein Werkzeug, das den Beleg selbst gelesen hat, schickt die Werte mit `POST /belege/{id}/auslesung` (Recht `belege:auslesen`). So liest zum Beispiel ein Assistent, der ohnehin für dich arbeitet, deine Belege aus, ohne dass Haben einen KI-Dienst aufruft; einen `ANTHROPIC_API_KEY` oder `EXTRACTION_BASE_URL` braucht es dafür nicht.

Der Body hat dasselbe Format wie die Antwort der [KI-Auslesung](belege.md#ki-auslesung): Beträge als Dezimaltext je Steuersatz (19, 7 oder 0), Daten als `JJJJ-MM-TT`, was nicht auf dem Beleg steht, ist `null`.

```sh
curl -s -X POST "$HABEN/belege/0c9a…/auslesung" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{
  "lieferant": "Telekom Deutschland GmbH", "lieferantUstId": "DE123475223",
  "empfaenger": "Erika Muster", "empfaengerUstId": null,
  "rechnungsnummer": "MF-2026-10", "belegdatum": "2026-10-29", "faelligAm": null,
  "waehrung": "EUR", "istGutschrift": false,
  "betraege": [{ "steuersatz": "19", "netto": "38.57", "steuer": "7.33" }],
  "brutto": "45.90", "kategorie": "telefon", "hinweis": null
}'
```

Die Werte gehen denselben Weg wie die einer KI-Auslesung:

- Haben prüft Beträge, Daten und Summen. Weicht die Summe aus Netto und Steuer vom Brutto ab, steht das als Hinweis am Beleg (`extractionError`), ebenso dein `hinweis`.
- Kategorie und Zahlungsweg aus früheren Belegen desselben Lieferanten gehen dem Vorschlag vor; eine eigene Ausgangsrechnung erkennt Haben wie sonst auch.
- Der Beleg bleibt „Zu prüfen“ und trägt wie bei der KI-Auslesung `extractedBy: "ki"`. Gebucht wird nur mit **Bestätigen und buchen** in Haben. Im Änderungsprotokoll steht das Token als Akteur.
- Erneut senden ersetzt die Werte und verwirft eine Aufteilung auf mehrere Kategorien, wie **Mit KI neu auslesen**.

Mit `422` abgelehnt wird, was Haben selbst besser weiß oder nicht mehr ändern darf: ein gebuchter Beleg, eine E-Rechnung (ihre Werte stehen in der Datei) und ein Beleg, dessen Auslesung gerade läuft.

### Buchen über die API

Ohne weiteres bucht kein Token: Belege bleiben „Zu prüfen“, bis du in Haben **Bestätigen und buchen** klickst. Soll ein Werkzeug oder KI-Assistent auch das übernehmen, gibst du seinem Token ausdrücklich das Recht `belege:buchen`. Es ist bei keinem neuen Token vorbelegt.

```sh
curl -s -X POST "$HABEN/belege/0c9a…/buchung" -H "Authorization: Bearer $TOKEN"
```

- Gebucht wird genau wie mit dem Knopf: dieselben Prüfungen, dieselbe Buchung, danach ist der Beleg festgeschrieben und lässt sich nur noch stornieren.
- Fehlt noch etwas, antwortet die API mit `422` und nennt es; vorher zeigt `GET /belege/{id}` dasselbe unter `issues`. Ein schon gebuchter Beleg wird ebenfalls mit `422` abgelehnt, es entsteht nie eine zweite Buchung.
- Im Änderungsprotokoll steht das Token als Akteur. So siehst du später, welche Buchung von einem Werkzeug kam.
- Die Verantwortung für die Buchführung bleibt bei dir (GoBD). Vergib das Recht nur an ein Werkzeug, dessen Ergebnisse du kontrollierst, etwa mit einer regelmäßigen Durchsicht der gebuchten Belege. Löschen, Voranmeldung und ELSTER bleiben in Haben.

### Ändern, stornieren, neu erfassen

Mit dem Recht `belege:aendern` ändert ein Werkzeug Belege, die noch „Zu prüfen“ sind. `PATCH /belege/{id}` nimmt nur die Felder, die sich ändern sollen; alles andere bleibt:

```sh
curl -s -X PATCH "$HABEN/belege/0c9a…" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{
  "category": "werbung", "reverseCharge": "drittland", "amounts": [{ "taxRate": 1900, "net": 500, "tax": 0 }]
}'
```

- Felder: `supplierName`, `supplierUstId`, `invoiceNumber`, `documentDate`, `dueDate`, `category`, `payment`, `note`, `privateShare`, `reverseCharge`, `currency`, `exchangeRate`, `exchangeRateDate`, `amounts`.
- `amounts` stehen in der Währung des Belegs in Cent und ersetzen alle Zeilen. Bei Fremdwährung rechnet Haben mit dem Kurs in Euro um; ohne `exchangeRate` gilt der veröffentlichte Kurs.
- `reverseCharge` ist `eu` oder `drittland` (§ 13b) oder `ig_erwerb`. Die Steuer rechnet Haben dann aus dem Netto zum angegebenen Steuersatz, wie im Formular.
- Aufgeteilte Belege und Anlagegüter änderst du in Haben (`422`).

Einen gebuchten Beleg korrigiert ein Werkzeug mit dem Recht `belege:buchen` wie du in Haben: stornieren, neu erfassen, ändern, buchen.

```sh
curl -s -X POST "$HABEN/belege/0c9a…/storno" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{ "reason": "Falsche Steuerbehandlung" }'
curl -s -X POST "$HABEN/belege/0c9a…/neuerfassung" -H "Authorization: Bearer $TOKEN"
```

Der Storno ist eine Gegenbuchung; der Beleg bleibt gesperrt stehen, gelöscht wird nichts. `POST /belege/{id}/neuerfassung` (Recht `belege:anlegen`) legt den neuen Entwurf mit derselben Datei an, `replacesId` zeigt auf den stornierten Beleg.

## Bank

Mit `bank:lesen` liest ein Werkzeug Konten und Umsätze. `GET /bank/umsaetze` zeigt ohne Angabe die noch offenen, die jüngsten zuerst (`status=offen|zugeordnet|alle`, `konto`, `suche`). `GET /bank/umsaetze/{id}` nennt dazu die bestehenden Zuordnungen und Habens Vorschläge für den offenen Teil, mit Begründung.

Mit `bank:einlesen` liest es einen Kontoauszug oder den Export eines Zahlungsdienstleisters ein, wie du unter **CSV / CAMT importieren**:

```sh
curl -s -X POST "$HABEN/bank/importe" -H "Authorization: Bearer $TOKEN" -F konto=3a71… -F datei=@shopify-transaktionen.csv
```

- `konto` ist Pflicht, die ID aus `GET /bank/konten`; die API legt kein Konto an. Beim Export eines Zahlungsdienstleisters ist es das Konto dieses Dienstleisters.
- Dieselben Formate, dieselbe [Dublettenprüfung](bank.md#dubletten) und dieselben Hinweise wie in Haben. Die Antwort nennt `added` (neu übernommen), `skipped` (schon vorhanden), `warnings` (z. B. übersprungene ausstehende PayPal-Zahlungen) und `gap` (Lücke zum vorigen Kontostand, sonst `null`). Dieselbe Datei zweimal legt nichts doppelt an.
- Passt die Datei nicht zum Konto (andere IBAN, Export eines anderen Dienstleisters, Kontoauszug im Konto eines Dienstleisters) oder kennt Haben das Format nicht, antwortet die API mit `422` und der Meldung aus Haben; angelegt wird dann nichts.
- Eine Vorschau ohne Übernahme gibt es nicht, auch nicht in Haben. Eingelesene Umsätze lassen sich nicht löschen; einlesen ordnet aber nichts zu und bucht nichts.

Mit `bank:zuordnen` ordnet es einen Umsatz zu, wie du im [Bankabgleich](bank.md):

```sh
curl -s -X POST "$HABEN/bank/umsaetze/7f3e…/zuordnung" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{ "kind": "document", "documentId": "0c9a…" }'
```

- `kind` ist `document` (gebuchter Beleg mit Zahlungsweg Bank), `invoice` (festgeschriebene Rechnung), eine einfache Direktbuchung: `privat` (Entnahme oder Einlage), `geldtransit` (Umbuchung zwischen eigenen Konten), `gebuehren`, oder `kategorie` für Erlöse ohne Rechnung (siehe unten).
- Ohne `amount` gilt der ganze offene Teil des Umsatzes; Beträge stehen in Cent mit dem Vorzeichen des Kontos.
- Die Zuordnung bucht sofort und fest, mit dem Token als Akteur im Änderungsprotokoll. Das Recht ist bei keinem neuen Token vorbelegt.
- Aufteilen, Skonto, Steuerzahlungen, Darlehen und das Aufheben einer Zuordnung bleiben in Haben.

Erlöse ohne Rechnung, etwa die Zahlung eines Shop-Kunden im Konto von Shopify Payments oder PayPal, bucht ein Werkzeug wie [Direkt buchen › Einnahme oder Ausgabe](bank.md#auf-eine-kategorie-buchen) in Haben:

```sh
curl -s -X POST "$HABEN/bank/umsaetze/7f3e…/zuordnung" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{ "kind": "kategorie", "kategorie": "erloese", "steuersatz": 1900 }'
```

- Nur `kategorie` `erloese` mit `steuersatz` `1900` (19 %) oder `700` (7 %). Der Betrag ist brutto; Haben rechnet Netto und Umsatzsteuer und bucht sie im Monat der Zahlung, bei Ist und Soll, genau wie der Klick in Haben.
- Ein negativer Umsatz (Erstattung an einen Kunden) mit demselben `kind` mindert Erlöse und Umsatzsteuer im Monat der Erstattung.
- Alles andere lehnt die API mit `400` ab: `0` (Ausland, Reverse Charge, steuerfrei), andere Sätze, Ausgabekategorien. Solche Fälle, Gutscheine und Rückbuchungen soll das Werkzeug melden, nicht buchen; geklärt wird in Haben. Als Kleinunternehmer antwortet Haben mit `422`, weil es dann keine Umsatzsteuer gibt.

### Paperless-ngx

Paperless-ngx schickt neue Dokumente mit einem Workflow ohne eigenen Code an Haben. Die Workflow-Aktion „Webhook“ hängt die Datei fest im Feld `file` an (`execute_webhook_action` in `src/documents/workflows/actions.py` von Paperless-ngx); Haben nimmt sie dort wie im Feld `datei` an.

- **Auslöser:** „Dokument hinzugefügt“, gefiltert etwa auf einen Tag oder Dokumenttyp wie „Eingangsrechnung“.
- **Aktion „Webhook“:** URL `https://<haben>/api/v1/belege`, Header `Authorization: Bearer <Token>` (Token mit `belege:anlegen`), Parameter statt JSON-Body, „Dokument anhängen“ an.
- **Parameter:** `externalSource` = `paperless`, `externalId` = `{{ doc_id }}`, `note` = `Paperless: {{ doc_title }} ({{ correspondent }}) {{ doc_url }}`. Die Platzhalter rendert Paperless mit Jinja, also in doppelten geschweiften Klammern.

Über `externalSource` und `externalId` legt ein doppelt ausgelöster Workflow nichts doppelt an (siehe oben). Die Platzhalter im Header ersetzt Paperless nicht; das Token steht dort im Klartext, also nur ein Token mit `belege:anlegen`.

## Sicherheit

- Der Zugang ist standardmäßig aus. Tokens laufen nach 30, 90 oder 365 Tagen ab und lassen sich einzeln widerrufen. Gespeichert ist nur ihr SHA-256-Hash.
- Jedes Token hat nur die Rechte, die du ihm gibst. Keines kann buchen, festschreiben, stornieren, versenden oder etwas an ELSTER schicken, und keines sieht Zertifikat, Passwörter, API-Schlüssel oder Steuer-ID. Ein Token mit `belege:anlegen` kann Belege nur hinzufügen, nicht ändern, löschen oder herunterladen.
- Die API meldet sich nur mit dem Token an, nie mit dem Sitzungscookie. Eine fremde Webseite, die du im selben Browser öffnest, kann sie deshalb nicht in deinem Namen aufrufen.
- Ein Token ist so viel wert wie seine Rechte. Halte es in den Zugangsdaten deines Werkzeugs, nicht im Klartext in Skripten oder Workflows, und erreichst du Haben aus dem Internet, dann nur über HTTPS.
- Im SSO-Modus hat jedes Token einen verantwortlichen Inhaber; verliert er die Inhaberrolle, deaktiviert Haben seine Tokens, siehe [Tokens nach Gruppenentzug](installation.md#tokens-nach-gruppenentzug).

[Zurück zur Übersicht](ueberblick.md)

## Mein Geschäft

Mit `haben:lesen` liest ein Werkzeug die Auswertung der Seite [Mein Geschäft](geschaeftsbereiche.md), etwa für ein eigenes Cockpit. Ändern lässt sich darüber nichts, einzelne Belege stehen nicht darin.

```sh
curl -s "$HABEN/geschaeft" -H "Authorization: Bearer $TOKEN"
```

- `bereiche`, `zweige` (`eigenes`, `fremdes`, `gemeinsam`) und `gesamt` nennen je Jahr und über alle Jahre Einnahmen, Ausgaben, Ergebnis und die Zahl der Posten, netto in Cent nach Belegdatum. `gesamt.gesamt.ergebnis` ist der Gewinn vor Steuern.
- `laufendeKosten` sind die Abos und Verträge der letzten zwölf vollen Monate: `monatlich` ist, was zurzeit im Monat abgeht (brutto), `posten` die Anbieter unter ihrem Klartext-Namen.
- `waren` ist der Warenbestand: je Ware und in `summe` die Stückzahl, der Einkauf und der Wert zum Händlerpreis (`wert`) und beim Verkauf direkt an Kunden (`wertDirekt`).
- `GET /geschaeft/bereiche/{id}` nennt die Kontakte hinter einem Bereich, die größten zuerst; mit `?jahr=2025` nur eines Jahres.
