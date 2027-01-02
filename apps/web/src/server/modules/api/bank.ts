import { z } from "zod";
import { allocate, importStatementFile, listAccounts, listTransactions, MAX_STATEMENT_SIZE, transactionDetail } from "../bank/index.ts";
import { saldoHinweis } from "../../../lib/saldo-hinweis.ts";
import { fail, notFound, ok, validate, type ApiRequest, type ApiResult } from "./http.ts";
import type { ApiRoute } from "./routes.ts";
import { requestSchemas, responseSchemas } from "./schemas.ts";

/*
 * Bank über die REST-API: Werkzeuge und KI-Assistenten lesen Konten und Umsätze (bank:lesen), lesen einen Kontoauszug
 * oder den Export eines Zahlungsdienstleisters ein (bank:einlesen) und ordnen einen Umsatz einem gebuchten Beleg, einer
 * Rechnung, einer einfachen Direktbuchung oder als Erlöse mit 19 % oder 7 % zu (bank:zuordnen). Eingelesen wird über `importStatementFile` wie unter „CSV /
 * CAMT importieren“, zugeordnet über `allocate` wie im Bankabgleich: dieselben Prüfungen, dieselbe Buchung. Aufteilen,
 * Skonto, Steuerzahlungen und das Aufheben einer Zuordnung bleiben in Haben.
 */

const CENT = "in Cent, Vorzeichen wie auf dem Konto (Ausgang negativ)";

const SALDO_STATUS = ["bestaetigt", "fehler", "keiner", "nicht_gebucht", "ohne_stichtag", "stichtag_passt_nicht"] as const;

const saldoOut = z
  .object({
    status: z
      .enum(SALDO_STATUS)
      .describe(
        "bestaetigt = gebuchter Saldo der Bank mit Stichtag; fehler = Abfrage fehlgeschlagen; keiner = Bank schickt keinen; nicht_gebucht = nur andere " +
          "Salden, etwa verfügbare; ohne_stichtag = Bank nennt kein Datum; stichtag_passt_nicht = Stichtag passt nicht zu den Umsätzen",
      ),
    betrag: z.number().int().nullable().describe(`Nur bei bestaetigt, sonst null; ${CENT}`),
    stichtag: z.iso.date().nullable().describe("Tag, für den die Bank den Saldo nennt"),
    abgerufenAm: z.iso.datetime().describe("Zeitpunkt der Abfrage; ein späterer, ganz fehlgeschlagener Abruf ändert ihn nicht"),
    hinweis: z.string().nullable().describe("Warum kein Saldo bestätigt ist"),
  })
  .register(responseSchemas, { id: "BankAccountBalance" });

const accountOut = z
  .object({
    id: z.uuid(),
    name: z.string(),
    purpose: z.string().describe("geschaeft, steuer, ruecklage, privat oder zahlungsdienstleister"),
    ibanEnde: z.string().describe("Die letzten vier Zeichen der IBAN"),
    saldo: saldoOut.nullable().describe("Kontostand aus dem letzten Abruf über Enable Banking; null bei Konten ohne solchen Abruf"),
  })
  .register(responseSchemas, { id: "BankAccount" });

export const bankAccountListSchema = z.object({ data: z.array(accountOut) }).register(responseSchemas, { id: "BankAccountList" });

const transactionShape = {
  id: z.uuid(),
  accountId: z.uuid(),
  bookingDate: z.iso.date(),
  amount: z.number().int().describe(`Betrag ${CENT}`),
  open: z.number().int().describe(`Noch nicht zugeordneter Teil ${CENT}; 0 = erledigt`),
  counterpartyName: z.string().nullable(),
  purpose: z.string().nullable().describe("Verwendungszweck"),
};

const transactionOut = z.object(transactionShape).register(responseSchemas, { id: "BankTransaction" });

export const bankTransactionListSchema = z
  .object({ data: z.array(transactionOut), total: z.number().int().describe("Anzahl aller Treffer, unabhängig von limit und offset") })
  .register(responseSchemas, { id: "BankTransactionList" });

export const bankTransactionDetailSchema = z
  .object({
    ...transactionShape,
    allocations: z
      .array(z.object({ id: z.uuid(), kind: z.string(), amount: z.number().int(), documentId: z.uuid().nullable(), invoiceId: z.uuid().nullable() }))
      .describe("Bestehende Zuordnungen, ohne aufgehobene"),
    suggestions: z.array(z.record(z.string(), z.unknown())).describe("Vorschläge von Haben für den offenen Teil, die besten zuerst, mit Begründung"),
  })
  .register(responseSchemas, { id: "BankTransactionDetail" });

const transactionQuery = z
  .object({
    konto: z.uuid().optional().describe("Nur dieses Konto; ohne Angabe alle Konten"),
    status: z.enum(["offen", "zugeordnet", "alle"]).default("offen"),
    suche: z.string().trim().max(100).default("").describe("Sucht in Name, Verwendungszweck und Betrag"),
    limit: z.coerce.number().int().min(1).max(500).default(100).describe("Höchstens so viele Einträge, 1 bis 500"),
    offset: z.coerce.number().int().min(0).default(0).describe("So viele Einträge überspringen"),
  })
  .strict();

const amount = z.number().int().optional().describe(`Betrag ${CENT}; ohne Angabe der ganze offene Teil des Umsatzes`);

/*
 * Erlöse ohne Rechnung, etwa die Zahlung eines Shop-Kunden, über die API nur mit 19 % oder 7 % im Inland. Steuerfreie und
 * nicht steuerbare Umsätze (Ausfuhr, Reverse Charge, innergemeinschaftliche Lieferung), Gutscheine und Ausgaben ohne Beleg
 * lehnt die API ab: Ein Werkzeug soll sie melden, nicht buchen; geklärt wird in Haben.
 */
const NUR_ERLOESE = "Über die API nur Erlöse (kategorie: erloese). Ausgaben ohne Beleg und andere Kategorien bitte in Haben buchen.";
const NUR_INLAND =
  "Über die API nur Erlöse mit 19 % (1900) oder 7 % (700). Ohne Umsatzsteuer (Ausland, Reverse Charge), Gutscheine und andere Sätze bitte in Haben klären.";

/** Einfache Direktbuchungen ohne weitere Angaben; alle anderen Arten bleiben dem Bankabgleich in Haben vorbehalten */
const DIREKT = ["privat", "geldtransit", "gebuehren"] as const;

const allocationIn = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("document"), documentId: z.uuid().describe("Gebuchter Beleg mit Zahlungsweg Bank"), amount }).strict(),
    z.object({ kind: z.literal("invoice"), invoiceId: z.uuid().describe("Festgeschriebene Rechnung"), amount }).strict(),
    z
      .object({
        kind: z.enum(DIREKT).describe("privat = Entnahme oder Einlage, geldtransit = Umbuchung zwischen eigenen Konten, gebuehren = Bankgebühr"),
        amount,
      })
      .strict(),
    z
      .object({
        kind: z.literal("kategorie").describe("Einnahme ohne Rechnung, wie „Direkt buchen › Einnahme oder Ausgabe“ in Haben"),
        kategorie: z.literal("erloese", { error: NUR_ERLOESE }).describe("Über die API nur erloese (Erlöse aus Lieferungen und Leistungen)"),
        steuersatz: z
          .union([z.literal(1900), z.literal(700)], { error: NUR_INLAND })
          .describe("1900 = 19 %, 700 = 7 %; im Betrag enthalten (brutto), Haben rechnet Netto und Umsatzsteuer"),
        amount,
      })
      .strict(),
    z
      .object({
        kind: z
          .literal("sonstigeEinnahme")
          .describe("Gutschrift ohne Rechnung und ohne Umsatzsteuer, z. B. Cashback der Bank; Sonstige betriebliche Erträge (SKR04 4830, SKR03 8603)"),
        amount,
      })
      .strict(),
  ])
  .register(requestSchemas, { id: "BankAllocation" });

const STATEMENT_MB = MAX_STATEMENT_SIZE / 1024 / 1024;

/** Kontoauszug oder Export als multipart/form-data; das Konto ist Pflicht, ein Konto legt die API nie an */
const statementIn = z
  .object({
    datei: z
      .file()
      .optional()
      .describe(
        `Kontoauszug (CSV der Bank, CAMT.053) oder Export eines Zahlungsdienstleisters (PayPal, Stripe, Shopify Payments, eBay, Etsy), höchstens ${STATEMENT_MB} MB; statt dessen auch im Feld file`,
      ),
    file: z.file().optional().describe("Wie datei, für Werkzeuge mit festem Feldnamen; nur eines von beiden"),
    konto: z.uuid().describe("Konto aus GET /bank/konten, in das eingelesen wird; beim Export eines Zahlungsdienstleisters dessen Konto"),
  })
  .strict()
  .refine((d) => d.datei !== undefined || d.file !== undefined, { message: "Die Datei fehlt: bitte im Feld datei (oder file) mitschicken.", path: ["datei"] })
  .refine((d) => d.datei === undefined || d.file === undefined, {
    message: "Eine Datei je Anfrage: bitte im Feld datei oder file, nicht beide.",
    path: ["file"],
  })
  .register(requestSchemas, { id: "BankStatementUpload" });

export const bankImportSchema = z
  .object({
    accountId: z.uuid(),
    accountName: z.string(),
    added: z.number().int().describe("Neu übernommene Umsätze"),
    skipped: z.number().int().describe("Schon vorhandene Umsätze, nicht noch einmal angelegt (Dublettenprüfung wie in Haben)"),
    warnings: z.array(z.string()).describe("Hinweise zur Datei, z. B. übersprungene ausstehende Zahlungen; wie in Haben nach dem Import"),
    gap: z.string().nullable().describe("Lücke oder Abweichung zum Kontostand des vorigen Imports; null, wenn alles anschließt"),
  })
  .register(responseSchemas, { id: "BankStatementImportResult" });

/** Liest die Datei ein wie „CSV / CAMT importieren“ in Haben; was schon da ist, wird übersprungen */
async function importHandler(request: ApiRequest): Promise<ApiResult> {
  const input = validate(statementIn, request.body);
  if ("failure" in input) return input.failure;
  const datei = (input.data.datei ?? input.data.file)!;
  const filename = datei.name || "import";
  if (datei.size > MAX_STATEMENT_SIZE) return fail("payload_too_large", `${filename}: größer als ${STATEMENT_MB} MB.`);
  if (!(await listAccounts()).some((a) => a.id === input.data.konto)) return notFound("Konto nicht gefunden.");
  // Wie in Haben: Eine unbekannte Bank-CSV liest Haben mit der Spaltenzuordnung, die am Konto gespeichert ist
  const result = await importStatementFile(request.actor, { bytes: new Uint8Array(await datei.arrayBuffer()), filename }, input.data.konto);
  return ok({
    accountId: result.accountId,
    accountName: result.accountName,
    added: result.added,
    skipped: result.skipped,
    warnings: result.warnings,
    gap: result.gap,
  });
}

function saldoAusgabe(saldo: Awaited<ReturnType<typeof listAccounts>>[number]["saldo"]): z.output<typeof saldoOut> | null {
  if (!saldo) return null;
  return {
    status: saldo.status,
    betrag: saldo.status === "bestaetigt" ? saldo.betrag : null,
    stichtag: "stichtag" in saldo ? saldo.stichtag : null,
    abgerufenAm: saldo.abgerufenAm,
    hinweis: saldoHinweis(saldo),
  };
}

async function listAccountsHandler(): Promise<ApiResult> {
  const accounts = await listAccounts();
  return ok({ data: accounts.map((a) => ({ id: a.id, name: a.name, purpose: a.purpose, ibanEnde: (a.iban ?? "").slice(-4), saldo: saldoAusgabe(a.saldo) })) });
}

async function listTransactionsHandler(request: ApiRequest): Promise<ApiResult> {
  const query = validate(transactionQuery, request.query);
  if ("failure" in query) return query.failure;
  const { konto, status, suche, limit, offset } = query.data;
  const accounts = (await listAccounts()).filter((a) => !konto || a.id === konto);
  const rows = (await Promise.all(accounts.map(async (a) => (await listTransactions(a.id, status, suche)).map((t) => ({ ...t, accountId: a.id })))))
    .flat()
    .sort((a, b) => b.bookingDate.localeCompare(a.bookingDate));
  return ok({
    data: rows.slice(offset, offset + limit).map((t) => ({
      id: t.id,
      accountId: t.accountId,
      bookingDate: t.bookingDate,
      amount: t.amount,
      open: t.open,
      counterpartyName: t.counterpartyName,
      purpose: t.purpose,
    })),
    total: rows.length,
  });
}

async function detailOut(id: string): Promise<z.output<typeof bankTransactionDetailSchema> | null> {
  const detail = await transactionDetail(id);
  if (!detail) return null;
  const t = detail.transaction;
  return {
    id: t.id,
    accountId: t.bankAccountId,
    bookingDate: t.bookingDate,
    amount: t.amount,
    open: t.open,
    counterpartyName: t.counterpartyName,
    purpose: t.purpose,
    allocations: detail.allocations
      .filter((a) => !a.reversed)
      .map((a) => ({ id: a.id, kind: a.kind, amount: a.amount, documentId: a.documentId, invoiceId: a.invoiceId })),
    suggestions: detail.suggestions as unknown as Record<string, unknown>[],
  };
}

const TRANSACTION_NOT_FOUND = "Umsatz nicht gefunden.";

async function getTransactionHandler(request: ApiRequest): Promise<ApiResult> {
  const out = await detailOut(request.params.id!);
  return out ? ok(out) : notFound(TRANSACTION_NOT_FOUND);
}

/** Ordnet den Umsatz zu wie der Bankabgleich in Haben; die Zuordnung bucht sofort und fest */
async function allocateHandler(request: ApiRequest): Promise<ApiResult> {
  const input = validate(allocationIn, request.body);
  if ("failure" in input) return input.failure;
  const transactionId = request.params.id!;
  const vorher = await detailOut(transactionId);
  if (!vorher) return notFound(TRANSACTION_NOT_FOUND);
  const { amount: betrag, ...ziel } = input.data;
  const amount = betrag ?? vorher.open;
  // Erlöse wie „Direkt buchen“ in Haben: Kategorie und Steuersatz an der Zuordnung, Prüfung auf Kleinunternehmer im Monat
  const target =
    ziel.kind === "kategorie"
      ? { kind: ziel.kind, kategorie: { kategorie: ziel.kategorie, steuersatz: ziel.steuersatz } }
      : ziel.kind === "sonstigeEinnahme"
        ? { kind: "kategorie" as const, kategorie: { kategorie: "sonstigeEinnahme" as const, steuersatz: 0 } }
        : ziel;
  await allocate(request.actor, { ...target, transactionId, amount });
  return ok(await detailOut(transactionId));
}

export const BANK_ROUTES: ApiRoute[] = [
  {
    method: "GET",
    path: "/bank/konten",
    scope: "bank:lesen",
    tag: "Bank",
    summary: "Konten auflisten",
    responses: { 200: { schema: "BankAccountList", description: "Bankkonten und Konten von Zahlungsdienstleistern" } },
    handler: listAccountsHandler,
  },
  {
    method: "POST",
    path: "/bank/importe",
    scope: "bank:einlesen",
    tag: "Bank",
    summary: "Kontoauszug oder Export einlesen",
    description:
      "Liest eine Datei ein wie „CSV / CAMT importieren“ in Haben: dieselben Formate, dieselbe Dublettenprüfung, dieselben Hinweise. Umsätze, die " +
      "es im Konto schon gibt, werden übersprungen; dieselbe Datei zweimal legt nichts doppelt an. Ordnet nichts zu und bucht nichts. 422, wenn die " +
      "Datei nicht zum Konto passt (andere IBAN, Export eines anderen Zahlungsdienstleisters, Kontoauszug in ein Konto eines Dienstleisters) oder " +
      "Haben das Format nicht kennt.",
    requestBody: "BankStatementUpload",
    // Platz für die Felder und Grenzen des Formulars neben der größten Datei
    multipart: {
      limit: MAX_STATEMENT_SIZE + 1024 * 1024,
      fields: ["datei", "file"],
      mediaTypes: ["text/csv", "application/xml", "text/xml"],
      formats: "Kontoauszug (CSV, CAMT) oder Export eines Zahlungsdienstleisters",
    },
    responses: { 200: { schema: "BankStatementImportResult", description: "Eingelesen; was neu ist, was schon da war und was Haben dazu meldet" } },
    errors: { 404: "Konto nicht gefunden" },
    handler: importHandler,
  },
  {
    method: "GET",
    path: "/bank/umsaetze",
    scope: "bank:lesen",
    tag: "Bank",
    summary: "Umsätze auflisten",
    description: "Die jüngsten zuerst, ohne Angabe nur die noch offenen. Je Konto höchstens die 500 jüngsten Treffer; mit suche eingrenzen.",
    query: transactionQuery,
    responses: { 200: { schema: "BankTransactionList", description: "Eine Seite Umsätze" } },
    handler: listTransactionsHandler,
  },
  {
    method: "GET",
    path: "/bank/umsaetze/{id}",
    scope: "bank:lesen",
    tag: "Bank",
    summary: "Umsatz lesen",
    description: "Der Umsatz mit seinen Zuordnungen und den Vorschlägen von Haben für den offenen Teil.",
    responses: { 200: { schema: "BankTransactionDetail", description: "Der Umsatz" } },
    handler: getTransactionHandler,
  },
  {
    method: "POST",
    path: "/bank/umsaetze/{id}/zuordnung",
    scope: "bank:zuordnen",
    tag: "Bank",
    summary: "Umsatz zuordnen",
    description:
      "Ordnet den Umsatz einem gebuchten Beleg, einer Rechnung, einer einfachen Direktbuchung als Erlöse 19 % oder 7 % (kind kategorie) oder als sonstige betriebliche Einnahme ohne Umsatzsteuer (kind sonstigeEinnahme, z. B. Cashback) zu, " +
      "wie der Bankabgleich in Haben; ein negativer Betrag (Erstattung) mindert Erlöse und Umsatzsteuer. Andere Kategorien und Steuersätze lehnt " +
      "die API mit 400 ab. Die Zuordnung " +
      "bucht sofort und fest. Das Recht bank:zuordnen ist nie vorbelegt. 422, wenn Betrag oder Vorzeichen nicht zum offenen Teil passen, der Beleg " +
      "nicht gebucht oder schon bezahlt ist. Aufheben, Aufteilen, Skonto und Steuerzahlungen bleiben in Haben.",
    requestBody: "BankAllocation",
    responses: { 200: { schema: "BankTransactionDetail", description: "Der Umsatz nach der Zuordnung" } },
    handler: allocateHandler,
  },
];
