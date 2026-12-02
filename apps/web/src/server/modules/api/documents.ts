import type { z } from "zod";
import {
  applySuppliedExtraction,
  bookDocument,
  belegKategorie,
  bookingIssues,
  cancelDocument,
  documentCancellation,
  documentFileProblem,
  countDocuments,
  getDocument,
  listDocuments,
  patchDocument,
  reenterDocument,
  uploadDocument,
  type DocumentReference,
} from "../belege/index.ts";
import { type DocumentKind, loadFile, sniff } from "../../storage.ts";
import { loadCompany, type Company } from "../stammdaten/index.ts";
import { fail, fileProblemFailure, notFound, ok, validate, type ApiRequest, type ApiResult } from "./http.ts";
import {
  documentCancelSchema,
  documentExtractionSchema,
  documentPatchSchema,
  documentQuerySchema,
  documentUploadSchema,
  type documentSchema,
  type documentSummarySchema,
} from "./belege-schemas.ts";

/*
 * Belege über die REST-API (#104): eigene Werkzeuge, Dokumentenarchive und Skripte liefern Eingangsbelege, die wie beim
 * Upload unter Belege als „Zu prüfen“ landen; dazu lesen sie den Stand. Prüfen, Ändern und Löschen bleiben in Haben,
 * auf die Seite zeigt `url` in jeder Antwort. Buchen ebenfalls, außer ein Token hat ausdrücklich das Recht belege:buchen.
 */

// „Kein Beleg“ (#2353) gibt die API nicht aus; ein einzelner Beleg kommt ohne die Spalte der Liste
type ListRow = Omit<Awaited<ReturnType<typeof listDocuments>>[number], "splitCount" | "ownAccount" | "keinBeleg">;
/** Mit der Rechtsform: bookingIssues meldet eine Entnahmezeile bei GmbH und UG wie das Buchen (#1975) */
type Loaded = NonNullable<Awaited<ReturnType<typeof getDocument>>> &
  Awaited<ReturnType<typeof documentCancellation>> & { company: Pick<Company, "rechtsform" | "kleinunternehmer" | "ohneVorsteuerabzug"> };

const DOCUMENT_NOT_FOUND = "Beleg nicht gefunden.";
const location = (id: string) => `/api/v1/belege/${id}`;

const backgroundWork = new Set<Promise<void>>();

/** KI-Auslesung und Textebene laufen nach der Antwort weiter, wie beim Upload in Haben; Fehler landen am Beleg oder im Log */
const inBackground = (work: Promise<void>) => {
  const tracked = work.catch((error: unknown) => console.error("Belegauslesung", error)).finally(() => backgroundWork.delete(tracked));
  backgroundWork.add(tracked);
};

/** Wartet auf offene Hintergrundarbeit der Beleg-API (Textebene, KI-Auslesung), bevor Tests die Tabellen leeren */
export async function drainDocumentBackgroundForTests(): Promise<void> {
  while (backgroundWork.size > 0) await Promise.all([...backgroundWork]);
}

function summaryOut(row: ListRow, baseUrl: string): z.output<typeof documentSummarySchema> {
  return {
    id: row.id,
    filename: row.filename,
    mimeType: row.mimeType,
    status: row.status,
    booked: row.lockedAt !== null,
    extractionStatus: row.extractionStatus,
    supplierName: row.supplierName,
    invoiceNumber: row.invoiceNumber,
    documentDate: row.documentDate,
    category: row.category,
    currency: row.currency,
    gross: row.gross,
    externalSource: row.externalSource,
    externalId: row.externalId,
    uploadedAt: row.uploadedAt.toISOString(),
    bookedAt: row.lockedAt?.toISOString() ?? null,
    cancelledOn: row.cancelledOn,
    url: `${baseUrl}/belege/${row.id}`,
  };
}

function documentOut({ document, amounts, positionen, cancellation, reentryId, company }: Loaded, request: ApiRequest): z.output<typeof documentSchema> {
  return {
    ...summaryOut({ ...document, category: belegKategorie(positionen), cancelledOn: cancellation?.date ?? null }, request.baseUrl),
    size: document.size,
    extractedBy: document.extractedBy,
    extractionError: document.extractionError,
    supplierUstId: document.supplierUstId,
    dueDate: document.dueDate,
    payment: document.payment,
    note: document.note,
    privateShare: document.privateShare,
    reverseCharge: document.reverseCharge,
    exchangeRate: document.exchangeRate,
    net: document.net,
    tax: document.tax,
    vorsteuerAnteil: document.vorsteuerAnteil,
    vorsteuerAbzug: document.vorsteuerAbzug,
    amounts: amounts.map(({ taxRate, net, tax, vorsteuerAnteil }) => ({ taxRate, net, tax, vorsteuerAnteil })),
    lines: positionen.map(({ category, description, taxRate, net, tax }) => ({ category, description, taxRate, net, tax })),
    issues: document.lockedAt ? [] : bookingIssues(document, amounts, request.today, positionen, company),
    replacedById: reentryId,
    replacesId: document.replacesDocumentId,
    updatedAt: document.updatedAt.toISOString(),
  };
}

/** Beleg mit Beträgen und Storno */
async function load(id: string): Promise<Loaded | null> {
  const loaded = await getDocument(id);
  return loaded && { ...loaded, ...(await documentCancellation(id)), company: await loadCompany() };
}

async function respondWith(id: string, request: ApiRequest, status = 200, headers: Record<string, string> = {}): Promise<ApiResult> {
  const loaded = await load(id);
  if (!loaded) return notFound(DOCUMENT_NOT_FOUND);
  return ok(documentOut(loaded, request), status, headers);
}

export async function listDocumentsHandler(request: ApiRequest): Promise<ApiResult> {
  const query = validate(documentQuerySchema, request.query);
  if ("failure" in query) return query.failure;
  const { limit, offset, ...filter } = query.data;
  const [rows, total] = await Promise.all([listDocuments(filter, { limit, offset }), countDocuments(filter)]);
  return ok({ data: rows.map((row) => summaryOut(row, request.baseUrl)), total, limit, offset });
}

export async function getDocumentHandler(request: ApiRequest): Promise<ApiResult> {
  return respondWith(request.params.id!, request);
}

const sameReference = (document: Loaded["document"], reference: DocumentReference | null) =>
  reference === null || (document.externalSource === reference.externalSource && document.externalId === reference.externalId);

/**
 * Dieselbe Datei gibt es schon (Ablage nach SHA-256, ein Beleg je Datei). Ohne Referenz oder mit derselben ist das der
 * gewünschte Beleg: 200 wie beim Upload in Haben, der „schon vorhanden“ meldet. Mit einer anderen Referenz nicht: Ein
 * Werkzeug würde sich sonst den Beleg zu einem anderen Dokument merken, deshalb 409 mit dem vorhandenen Beleg.
 */
async function existing(id: string, reference: DocumentReference | null, request: ApiRequest): Promise<ApiResult> {
  const loaded = await load(id);
  if (!loaded) return notFound(DOCUMENT_NOT_FOUND);
  if (sameReference(loaded.document, reference)) return ok(documentOut(loaded, request), 200, { Location: location(id) });
  const { externalSource, externalId } = loaded.document;
  const known = externalSource ? `mit der Referenz ${externalSource}/${externalId}` : "ohne Referenz";
  return fail("conflict", `Diese Datei liegt in Haben schon als Beleg ${id} ${known} vor. Jede Datei gibt es nur einmal.`, {
    existingId: id,
    headers: { Location: location(id) },
  });
}

/** Endungen der Formate, die Haben annimmt; ein Datum wie „Rechnung 24.11.2026“ endet damit nicht auf einer. */
const DATEIENDUNG = /\.(?:pdf|jpe?g|png|webp|hei[cf]|xml)$/i;

/**
 * Anzeigename des Belegs. Werkzeuge mit festem Feldnamen schicken die Datei als „document.pdf“ und kennen den richtigen
 * Namen nur als eigenes Feld (#1904): Dann gilt der mitgeschickte Name. Pfadanteile und Steuerzeichen fallen weg, und
 * ohne Endung kommt die des erkannten Dateityps dazu. Bleibt nichts übrig, etwa bei einem leeren Platzhalter der Quelle,
 * gilt der Name aus dem Upload.
 */
function belegDateiname(wunsch: string, original: string, kind: DocumentKind): string {
  // Ein Zeilenumbruch im Namen landete sonst in der Liste und in Fehlermeldungen
  const bereinigt = wunsch.replace(/\p{Cc}/gu, "");
  const name = bereinigt.split(/[\\/]/).pop()?.trim() ?? "";
  if (!name.replace(DATEIENDUNG, "")) return original;
  if (DATEIENDUNG.test(name)) return name;
  const endung = kind === "jpeg" ? ".jpg" : `.${kind}`;
  // Platz für die Endung lassen, sonst schneidet das Speichern bei 200 Zeichen sie wieder ab
  return `${name.slice(0, 200 - endung.length)}${endung}`;
}

/** Neuer Beleg wie beim Upload unter Belege; mit externer Referenz idempotent */
export async function createDocumentHandler(request: ApiRequest): Promise<ApiResult> {
  const input = validate(documentUploadSchema, request.body);
  if ("failure" in input) return input.failure;
  const { note, externalSource, externalId } = input.data;
  // Genau eines der beiden Felder ist gesetzt (documentUploadSchema); Fehler nennen das Feld, in dem die Datei kam
  const field = input.data.datei ? "datei" : "file";
  const datei = (input.data.datei ?? input.data.file)!;
  const original = datei.name || "beleg";
  const bytes = new Uint8Array(await datei.arrayBuffer());
  const problem = documentFileProblem({ bytes, filename: original });
  if (problem) return fileProblemFailure(problem, field);

  const filename = belegDateiname(input.data.dateiname ?? "", original, sniff(bytes)!.kind);
  const reference = externalSource && externalId ? { externalSource, externalId } : null;
  const { id, duplicate } = await uploadDocument(request.actor, { bytes, filename }, { background: inBackground, note, ...(reference ? { reference } : {}) });
  if (duplicate) return existing(id, reference, request);
  return respondWith(id, request, 201, { Location: location(id) });
}

/**
 * Gelieferte Auslesung: Das Werkzeug hat den Beleg selbst gelesen und schickt die Werte. Sie gehen denselben Weg wie die
 * Antwort der KI-Auslesung; der Beleg bleibt „Zu prüfen“. Gebuchte Belege und E-Rechnungen lehnt das Modul ab (422).
 */
export async function supplyExtractionHandler(request: ApiRequest): Promise<ApiResult> {
  const input = validate(documentExtractionSchema, request.body);
  if ("failure" in input) return input.failure;
  const id = request.params.id!;
  if (!(await applySuppliedExtraction(request.actor, id, input.data))) return notFound(DOCUMENT_NOT_FOUND);
  return respondWith(id, request);
}

/**
 * Bucht einen Beleg wie „Bestätigen und buchen“ in Haben: dieselben Prüfungen, dieselbe Buchung, danach festgeschrieben.
 * Nur mit dem Recht belege:buchen. Fehlt noch etwas (`issues`) oder ist der Beleg schon gebucht, lehnt das Modul ab (422).
 */
export async function bookDocumentHandler(request: ApiRequest): Promise<ApiResult> {
  const id = request.params.id!;
  if (!(await getDocument(id))) return notFound(DOCUMENT_NOT_FOUND);
  await bookDocument(request.actor, id);
  return respondWith(id, request);
}

/** Ändert die genannten Felder eines Belegs, der noch „Zu prüfen“ ist; gespeichert wird wie in Haben. Gebuchte Belege: 422. */
export async function patchDocumentHandler(request: ApiRequest): Promise<ApiResult> {
  const input = validate(documentPatchSchema, request.body);
  if ("failure" in input) return input.failure;
  const id = request.params.id!;
  if (!(await patchDocument(request.actor, id, input.data))) return notFound(DOCUMENT_NOT_FOUND);
  return respondWith(id, request);
}

/** Storniert einen gebuchten Beleg wie „Stornieren“ in Haben: Gegenbuchung, der Beleg bleibt gesperrt stehen */
export async function cancelDocumentHandler(request: ApiRequest): Promise<ApiResult> {
  const input = validate(documentCancelSchema, request.body);
  if ("failure" in input) return input.failure;
  const id = request.params.id!;
  if (!(await getDocument(id))) return notFound(DOCUMENT_NOT_FOUND);
  await cancelDocument(request.actor, id, input.data, request.today);
  return respondWith(id, request);
}

/** Neuer Entwurf mit derselben Datei zu einem stornierten Beleg; gibt es ihn schon, kommt er unverändert zurück */
export async function reenterDocumentHandler(request: ApiRequest): Promise<ApiResult> {
  const id = request.params.id!;
  if (!(await getDocument(id))) return notFound(DOCUMENT_NOT_FOUND);
  const neu = await reenterDocument(request.actor, id);
  return respondWith(neu, request, 201, { Location: location(neu) });
}

/**
 * Die Belegdatei selbst, so wie sie abgelegt ist: Ein Werkzeug oder KI-Assistent liest damit auch Belege, die über die
 * Oberfläche, das Handy oder das Postfach hereinkamen, und liefert danach die ausgelesenen Werte.
 */
export async function getDocumentFileHandler(request: ApiRequest): Promise<ApiResult> {
  const loaded = await getDocument(request.params.id!);
  if (!loaded) return notFound(DOCUMENT_NOT_FOUND);
  const { sha256, mimeType, filename } = loaded.document;
  const bytes = await loadFile(sha256);
  // Dateiname nur aus unverfänglichen Zeichen; der volle Name steht in GET /belege/{id}
  const name = filename.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 100) || "beleg";
  return {
    status: 200,
    bytes: new Uint8Array(bytes),
    headers: { "Content-Type": mimeType, "Content-Disposition": `attachment; filename="${name}"`, "Content-Length": String(bytes.byteLength) },
  };
}
