import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * POST /bank/importe: Kontoauszug oder Export eines Zahlungsdienstleisters über die REST-API einlesen, mit denselben
 * Parsern, derselben Dublettenprüfung und denselben Hinweisen wie „CSV / CAMT importieren“ in Haben.
 */

const N26 =
  '"Booking Date","Value Date","Partner Name","Partner Iban",Type,"Payment Reference","Account Name","Amount (EUR)","Original Amount","Original Currency","Exchange Rate"\n' +
  '2026-10-30,2026-10-30,"Telekom Deutschland GmbH",,Direct Debit,"MF-2026-10","Main Account",-45.90,,,\n' +
  '2026-10-31,2026-10-31,"Erika Muster",,Outgoing Transfer,"Privat","Main Account",-500.00,,,\n';

const SHOPIFY = [
  "Transaction Date,Type,Order,Card Brand,Card Source,Payout Status,Payout Date,Payout ID,Available On,Amount,Fee,Net,Checkout,Payment Method Name,Presentment Amount,Presentment Currency,Currency",
  "2026-10-01 09:00:00 +0200,charge,#1002,visa,online,paid,2026-10-02,98765,2026-10-02,29.90,0.82,29.08,c2,card,29.90,EUR,EUR",
].join("\n");

// Eine abgeschlossene Zahlung und eine ausstehende, die Haben mit Hinweis überspringt
const PAYPAL = [
  `"Datum","Uhrzeit","Zeitzone","Name","Typ","Status","Währung","Brutto","Gebühr","Netto","Transaktionscode","Rechnungsnummer"`,
  `"01.10.2026","10:00:00","CEST","Erika Muster","Website-Zahlung","Abgeschlossen","EUR","35,92","-1,46","34,46","1AB",""`,
  `"02.10.2026","11:00:00","CEST","Max Muster","Website-Zahlung","Ausstehend","EUR","20,00","-0,90","19,10","2CD",""`,
].join("\n");

describe.skipIf(!testDatabaseUrl)("REST-API POST /bank/importe (Postgres)", () => {
  let api: typeof import("./index.ts");
  let bankApi: typeof import("./bank.ts");
  let mcp: typeof import("../mcp/index.ts");
  let mcpServer: typeof import("../mcp/server.ts");
  let bank: typeof import("../bank/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber')`;
    api = await import("./index.ts");
    bankApi = await import("./bank.ts");
    mcp = await import("../mcp/index.ts");
    mcpServer = await import("../mcp/server.ts");
    bank = await import("../bank/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    mcpServer.resetRateLimitForTests();
    await leeren(sql)`truncate mcp_calls, mcp_tokens, allocations, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries,
      company cascade`;
    await sql`insert into company (id, name, kontenrahmen, versteuerung) values (1, 'Testfirma', 'SKR04', 'ist')`;
  });

  type Scope = import("../mcp/index.ts").TokenScope;
  type Json = Record<string, unknown> & { error?: { code: string; message: string } };

  async function token(scopes: Scope[]) {
    await mcp.setMcpEnabled(actor, true);
    return (await mcp.createMcpToken({ name: "Buchhalter", days: 30, scopes }, new Date(), actor)).token;
  }

  async function einlesen(tokenValue: string, felder: Record<string, string | { text: string; name: string }>) {
    const form = new FormData();
    for (const [name, wert] of Object.entries(felder)) {
      if (typeof wert === "string") form.append(name, wert);
      else form.append(name, new File([wert.text], wert.name, { type: "text/csv" }));
    }
    const response = await api.handleApiRequest(
      new Request("http://localhost:3000/api/v1/bank/importe", { method: "POST", headers: { Authorization: `Bearer ${tokenValue}` }, body: form }),
    );
    const text = await response.text();
    return { status: response.status, json: text ? (JSON.parse(text) as Json) : null };
  }

  const anzahl = async () => (await sql`select count(*)::int as n from bank_transactions`)[0]!.n as number;

  it("liest einen Kontoauszug ein, überspringt beim zweiten Mal alles und schreibt das Token als Akteur", async () => {
    const konto = await bank.createAccount(actor, { name: "N26 Business", iban: "DE55100110012620000000" });
    // Lesen oder zuordnen reicht nicht
    expect((await einlesen(await token(["bank:zuordnen"]), { konto: konto.id, datei: { text: N26, name: "n26.csv" } })).status).toBe(403);
    expect(await anzahl()).toBe(0);

    const t = await token(["bank:einlesen"]);
    const erst = await einlesen(t, { konto: konto.id, datei: { text: N26, name: "n26.csv" } });
    expect(erst.status).toBe(200);
    expect(bankApi.bankImportSchema.parse(erst.json)).toEqual({
      accountId: konto.id,
      accountName: "N26 Business",
      added: 2,
      skipped: 0,
      warnings: [],
      gap: null,
    });
    // Dieselbe Datei noch einmal (auch im Feld file): nichts doppelt
    expect((await einlesen(t, { konto: konto.id, file: { text: N26, name: "n26.csv" } })).json).toMatchObject({ added: 0, skipped: 2 });
    expect(await anzahl()).toBe(2);
    const [audit] = await sql`select actor from audit_log where table_name = 'bank_imports' order by seq desc limit 1`;
    expect(audit!.actor).toMatch(/^api:.*:Buchhalter$/);
    // bank:einlesen schließt das Lesen der Konten ein, damit das Werkzeug die Konto-ID findet
    expect((await api.handleApiRequest(new Request("http://localhost:3000/api/v1/bank/konten", { headers: { Authorization: `Bearer ${t}` } }))).status).toBe(
      200,
    );
  }, 30_000);

  it("meldet ausstehende PayPal-Zahlungen als Hinweis und lehnt einen Export im Konto eines anderen Dienstleisters ab", async () => {
    const paypal = await bank.createProviderAccount(actor, { name: "PayPal", provider: "paypal" });
    const shopify = await bank.createProviderAccount(actor, { name: "Shopify Payments", provider: "shopify" });
    const t = await token(["bank:einlesen"]);

    const falsch = await einlesen(t, { konto: paypal.id, datei: { text: SHOPIFY, name: "shopify.csv" } });
    expect(falsch.status).toBe(422);
    expect(falsch.json!.error!.message).toBe(
      "shopify.csv: Das ist ein Export von Shopify Payments, das Konto PayPal gehört zu PayPal. Wähle das Konto von Shopify Payments.",
    );
    expect(await anzahl()).toBe(0);

    expect((await einlesen(t, { konto: shopify.id, datei: { text: SHOPIFY, name: "shopify.csv" } })).json).toMatchObject({ added: 3, skipped: 0 });
    const pp = bankApi.bankImportSchema.parse((await einlesen(t, { konto: paypal.id, datei: { text: PAYPAL, name: "paypal.csv" } })).json);
    expect(pp).toMatchObject({ accountName: "PayPal", added: 2, skipped: 0 });
    // Gleicher Hinweis wie nach dem Import in Haben
    const direkt = await bank.importStatement(actor, { bytes: new TextEncoder().encode(PAYPAL), filename: "paypal.csv" }, paypal.id);
    expect(pp.warnings.length).toBeGreaterThan(0);
    expect(pp.warnings).toEqual(direkt.warnings);
  }, 30_000);

  it("verlangt Konto und Datei und nennt fremde Konten und unbekannte Formate", async () => {
    const konto = await bank.createAccount(actor, { name: "N26 Business", iban: "DE55100110012620000000" });
    const t = await token(["bank:einlesen"]);
    expect((await einlesen(t, { datei: { text: N26, name: "n26.csv" } })).status).toBe(400);
    expect((await einlesen(t, { konto: konto.id })).json!.error!.message).toMatch(/Datei fehlt/);
    expect((await einlesen(t, { konto: konto.id, datei: { text: N26, name: "a.csv" }, file: { text: N26, name: "b.csv" } })).json!.error!.message).toMatch(
      /nicht beide/,
    );
    expect((await einlesen(t, { konto: "00000000-0000-4000-8000-000000000000", datei: { text: N26, name: "n26.csv" } })).status).toBe(404);
    const unbekannt = await einlesen(t, { konto: konto.id, datei: { text: "a;b\n1;2\n", name: "liste.csv" } });
    expect(unbekannt.status).toBe(422);
    expect(unbekannt.json!.error!.message).toMatch(/^liste\.csv: /);
    expect(await anzahl()).toBe(0);
  }, 30_000);
});
