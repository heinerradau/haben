import {
  bookDocumentHandler,
  cancelDocumentHandler,
  getDocumentFileHandler,
  patchDocumentHandler,
  reenterDocumentHandler,
  supplyExtractionHandler,
} from "./documents.ts";
import type { ApiRoute } from "./routes.ts";

/*
 * Belege über die API bearbeiten (Fork heinerradau/haben): Datei abrufen, ausgelesene Werte liefern, ändern, buchen,
 * stornieren und neu erfassen. Eigene Datei, damit routes.ts unter 400 Zeilen bleibt; die Reihenfolge in API_ROUTES bleibt.
 */
export const BELEG_BEARBEITUNG_ROUTES: ApiRoute[] = [
  {
    method: "GET",
    path: "/belege/{id}/datei",
    scope: "belege:lesen",
    tag: "Belege",
    summary: "Belegdatei abrufen",
    description:
      "Liefert die abgelegte Datei unverändert (PDF, Bild oder E-Rechnungs-XML) mit ihrem Content-Type, nicht als JSON. Damit liest ein Werkzeug " +
      "oder KI-Assistent auch Belege, die über die Oberfläche, das Handy oder das Postfach hereinkamen, und liefert die Werte danach mit " +
      "POST /belege/{id}/auslesung.",
    responses: { 200: { schema: null, description: "Die Datei; Content-Type nennt das Format, Content-Disposition einen Dateinamen" } },
    handler: getDocumentFileHandler,
  },
  {
    method: "POST",
    path: "/belege/{id}/auslesung",
    scope: "belege:auslesen",
    tag: "Belege",
    summary: "Ausgelesene Werte liefern",
    description:
      "Für Werkzeuge und KI-Assistenten, die den Beleg selbst gelesen haben: Lieferant, Nummer, Datum, Beträge je Steuersatz und ein Vorschlag für " +
      "die Kategorie, im selben Format wie die Antwort der KI-Auslesung. Haben prüft Beträge, Daten und Summen wie dort und schreibt Abweichungen an " +
      "den Beleg (extractionError). Der Beleg bleibt „Zu prüfen“; gebucht wird in Haben. Erneut senden ersetzt die Werte, solange nicht gebucht ist. " +
      "422, wenn der Beleg gebucht, eine E-Rechnung oder gerade in der Auslesung ist.",
    requestBody: "DocumentExtraction",
    responses: { 200: { schema: "Document", description: "Der Beleg mit den übernommenen Werten" } },
    handler: supplyExtractionHandler,
  },
  {
    method: "POST",
    path: "/belege/{id}/buchung",
    scope: "belege:buchen",
    tag: "Belege",
    summary: "Beleg buchen",
    description:
      "Bucht einen fertig geprüften Beleg wie der Knopf „Bestätigen und buchen“ in Haben und schreibt ihn fest; danach lässt er sich nur noch " +
      "stornieren. Das Recht belege:buchen ist nie vorbelegt: Wer es einem Werkzeug gibt, überträgt ihm die Prüfung des Belegs. Vorher mit " +
      "GET /belege/{id} die `issues` lesen; sind welche offen, ist der Beleg schon gebucht oder das Jahr abgeschlossen, antwortet die API mit 422.",
    responses: { 200: { schema: "Document", description: "Der gebuchte Beleg" } },
    handler: bookDocumentHandler,
  },
  {
    method: "PATCH",
    path: "/belege/{id}",
    scope: "belege:aendern",
    tag: "Belege",
    summary: "Beleg ändern",
    description:
      "Ändert die genannten Felder eines Belegs, der noch „Zu prüfen“ ist, etwa Kategorie, Zahlungsweg, Beträge oder die Steuerbehandlung nach " +
      "§ 13b (reverseCharge); alles andere bleibt. Gespeichert wird wie in Haben: Bei Fremdwährung rechnet Haben mit dem Kurs in Euro um, bei " +
      "reverseCharge die Steuer aus dem Netto. 422, wenn der Beleg gebucht oder auf mehrere Kategorien aufgeteilt ist oder ein Anlagegut werden soll.",
    requestBody: "DocumentPatch",
    responses: { 200: { schema: "Document", description: "Der geänderte Beleg" } },
    handler: patchDocumentHandler,
  },
  {
    method: "POST",
    path: "/belege/{id}/storno",
    scope: "belege:buchen",
    tag: "Belege",
    summary: "Beleg stornieren",
    description:
      "Storniert einen gebuchten Beleg wie „Stornieren“ in Haben: eine Gegenbuchung, der Beleg selbst bleibt gesperrt stehen, nichts wird gelöscht. " +
      "Der Grund steht danach am Storno. 422, wenn der Beleg nicht gebucht, schon storniert, einer Zahlung zugeordnet, ein Anlagegut oder aus dem " +
      "Umzug übernommen ist. Zum Korrigieren danach POST /belege/{id}/neuerfassung.",
    requestBody: "DocumentCancel",
    responses: { 200: { schema: "Document", description: "Der stornierte Beleg; cancelledOn nennt den Tag der Gegenbuchung" } },
    handler: cancelDocumentHandler,
  },
  {
    method: "POST",
    path: "/belege/{id}/neuerfassung",
    scope: "belege:anlegen",
    tag: "Belege",
    summary: "Stornierten Beleg neu erfassen",
    description:
      "Legt zu einem stornierten Beleg einen neuen Entwurf mit derselben Datei und denselben Werten an („Zu prüfen“), zum Korrigieren und erneuten " +
      "Buchen. Gibt es den Entwurf schon, kommt er unverändert zurück. 422, wenn der Beleg nicht storniert ist.",
    responses: { 201: { schema: "Document", description: "Der neue Entwurf; Location zeigt auf ihn" } },
    handler: reenterDocumentHandler,
  },
];
