import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { today } from "../../today.ts";

/*
 * POST /bank/umsaetze/{id}/zuordnung mit kind "kategorie": Erlöse 19 % oder 7 % ohne Rechnung, gebucht wie „Direkt buchen ›
 * Einnahme oder Ausgabe“ in Haben (allocate mit kind "kategorie"). Alles andere lehnt die API ab, damit ein Werkzeug es
 * meldet statt bucht.
 */

const SHOPIFY = [
  "Transaction Date,Type,Order,Card Brand,Card Source,Payout Status,Payout Date,Payout ID,Available On,Amount,Fee,Net,Checkout,Payment Method Name,Presentment Amount,Presentment Currency,Currency",
  "2026-10-01 09:00:00 +0200,charge,#1145,visa,online,paid,2026-10-02,98765,2026-10-02,35.92,1.35,34.57,c1,card,35.92,EUR,EUR",
  "2026-10-03 09:00:00 +0200,charge,#1146,visa,online,paid,2026-10-05,98766,2026-10-05,35.92,1.35,34.57,c2,card,35.92,EUR,EUR",
].join("\n");

// Zahlung eines Privatkunden, ein Buch mit 7 %, eine Erstattung und eine Rechnung aus dem Ausland ohne Steuer
const N26 =
  '"Booking Date","Value Date","Partner Name","Partner Iban",Type,"Payment Reference","Account Name","Amount (EUR)","Original Amount","Original Currency","Exchange Rate"\n' +
  '2026-10-05,2026-10-05,"Erika Muster",,Incoming Transfer,"Reparatur","Main Account",119.00,,,\n' +
  '2026-10-06,2026-10-06,"Max Muster",,Incoming Transfer,"Buch","Main Account",10.70,,,\n' +
  '2026-10-20,2026-10-20,"Erika Muster",,Outgoing Transfer,"Erstattung Reparatur","Main Account",-59.50,,,\n' +
  '2026-10-21,2026-10-21,"John Doe",,Incoming Transfer,"Order 1151 USA","Main Account",73.15,,,\n';

describe.skipIf(!testDatabaseUrl)("REST-API: Umsatz als Erlöse 19 % oder 7 % zuordnen (Postgres)", () => {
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

  async function firma(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll", kleinunternehmer = false) {
    mcpServer.resetRateLimitForTests();
    await leeren(sql)`truncate mcp_calls, mcp_tokens, allocations, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries,
      company cascade`;
    await sql`insert into company (id, name, kontenrahmen, versteuerung, kleinunternehmer) values (1, 'Testfirma', ${kontenrahmen}, ${versteuerung}, ${kleinunternehmer})`;
  }

  beforeEach(() => firma("SKR04", "ist"));

  async function token() {
    await mcp.setMcpEnabled(actor, true);
    return (await mcp.createMcpToken({ name: "Buchhalter", days: 30, scopes: ["bank:zuordnen"] }, new Date(), actor)).token;
  }

  type Json = Record<string, unknown> & { error?: { code: string; message: string } };

  async function zuordnen(tokenValue: string, id: string, body: unknown) {
    const response = await api.handleApiRequest(
      new Request(`http://localhost:3000/api/v1/bank/umsaetze/${id}/zuordnung`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokenValue}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    return { status: response.status, json: (await response.json()) as Json };
  }

  async function bankkonto() {
    const konto = await bank.createAccount(actor, { name: "N26 Business", iban: "DE55100110012620000000" });
    await bank.importStatement(actor, { bytes: new TextEncoder().encode(N26), filename: "n26.csv" }, konto.id);
    const umsatz = async (amount: number) => (await sql`select id from bank_transactions where amount = ${amount}`)[0]!.id as string;
    return { reparatur: await umsatz(119_00), buch: await umsatz(10_70), erstattung: await umsatz(-59_50), usa: await umsatz(73_15) };
  }

  /** Salden je Konto ohne die Geldkonten, Haben negativ */
  async function salden(sourceId?: string) {
    const rows = await sql`select l.account, sum(l.debit - l.credit)::int as saldo from journal_lines l join journal_entries e on e.id = l.entry_id
      where ${sourceId ? sql`e.source_id = ${sourceId}` : sql`true`} group by l.account having sum(l.debit - l.credit) <> 0 order by 1`;
    return Object.fromEntries(rows.map((r) => [r.account, r.saldo]));
  }

  it("SKR04, Ist: Shopify-Zahlung als Erlöse 19 % auf dem Verrechnungskonto, gebucht wie der Klick in Haben", async () => {
    const shopify = await bank.createProviderAccount(actor, { name: "Shopify Payments", provider: "shopify" });
    await bank.importStatement(actor, { bytes: new TextEncoder().encode(SHOPIFY), filename: "shopify.csv" }, shopify.id);
    const [perApi, perKlick] = (await sql`select id from bank_transactions where amount = 3592 order by booking_date`).map((r) => r.id as string);
    const t = await token();

    const antwort = await zuordnen(t, perApi!, { kind: "kategorie", kategorie: "erloese", steuersatz: 1900 });
    expect(antwort.status).toBe(200);
    expect(bankApi.bankTransactionDetailSchema.parse(antwort.json)).toMatchObject({ open: 0, allocations: [{ kind: "kategorie", amount: 35_92 }] });
    // Derselbe Umsatz über die Oberfläche („Direkt buchen“ ruft allocate mit kind "kategorie")
    await bank.allocate(actor, { kind: "kategorie", transactionId: perKlick!, amount: 35_92, kategorie: { kategorie: "erloese", steuersatz: 1900 } });

    const zuordnungen = await sql`select id, transaction_id, category, tax_rate from allocations order by created_at`;
    expect(zuordnungen.map((z) => [z.category, z.tax_rate])).toEqual([
      ["erloese", 1900],
      ["erloese", 1900],
    ]);
    // 35,92 brutto: 30,18 Erlöse 4400, 5,74 Umsatzsteuer 3806, auf Shopify Payments (1461) statt der Bank
    const api = await salden(zuordnungen[0]!.id);
    expect(api).toEqual({ "1461": 35_92, "3806": -5_74, "4400": -30_18 });
    expect(await salden(zuordnungen[1]!.id)).toEqual(api);
    const texte = await sql`select e.description from journal_entries e join allocations a on a.id = e.source_id order by a.created_at`;
    expect(texte.map((t) => t.description)).toEqual(["Bestellung #1145 · Erlöse 19 %", "Bestellung #1146 · Erlöse 19 %"]);
    const [audit] = await sql`select actor from audit_log where table_name = 'allocations' order by seq limit 1`;
    expect(audit!.actor).toMatch(/^api:.*:Buchhalter$/);
  }, 30_000);

  it("SKR04, Ist: 7 % und eine Erstattung mit Minus, die Erlöse und Umsatzsteuer mindert", async () => {
    const { reparatur, buch, erstattung } = await bankkonto();
    const t = await token();
    expect((await zuordnen(t, reparatur, { kind: "kategorie", kategorie: "erloese", steuersatz: 1900 })).status).toBe(200);
    expect((await zuordnen(t, buch, { kind: "kategorie", kategorie: "erloese", steuersatz: 700 })).status).toBe(200);
    const minus = await zuordnen(t, erstattung, { kind: "kategorie", kategorie: "erloese", steuersatz: 1900 });
    expect(minus.json).toMatchObject({ open: 0, allocations: [{ kind: "kategorie", amount: -59_50 }] });
    // 119,00 − 59,50 = 59,50 brutto zu 19 %: 50,00 + 9,50; 10,70 zu 7 %: 10,00 + 0,70
    expect(await salden()).toEqual({ "1800": 70_20, "3801": -70, "3806": -9_50, "4300": -10_00, "4400": -50_00 });
  }, 30_000);

  it("SKR03, Soll: dieselbe Buchung auf 8400 und 1776, die Steuer im Monat der Zahlung", async () => {
    await firma("SKR03", "soll");
    const { reparatur } = await bankkonto();
    expect((await zuordnen(await token(), reparatur, { kind: "kategorie", kategorie: "erloese", steuersatz: 1900 })).status).toBe(200);
    expect(await salden()).toEqual({ "1200": 119_00, "1776": -19_00, "8400": -100_00 });
    const [buchung] = await sql`select e.date::text as date from journal_entries e`;
    expect(buchung!.date).toBe("2026-10-05");
  }, 30_000);

  it("SKR04: Gutschrift als sonstige betriebliche Einnahme auf 4830 ohne Umsatzsteuer, wie der Klick in Haben", async () => {
    const { buch } = await bankkonto();
    const t = await token();
    const antwort = await zuordnen(t, buch, { kind: "sonstigeEinnahme" });
    expect(antwort.status).toBe(200);
    expect(bankApi.bankTransactionDetailSchema.parse(antwort.json)).toMatchObject({ open: 0, allocations: [{ kind: "kategorie", amount: 10_70 }] });
    const [zuordnung] = await sql`select id, category, tax_rate from allocations`;
    expect([zuordnung!.category, zuordnung!.tax_rate]).toEqual(["sonstigeEinnahme", 0]);
    // Keine Umsatzsteuer, kein Erlöskonto: 10,70 Bank (1800) an Sonstige betriebliche Erträge (4830)
    expect(await salden(zuordnung!.id)).toEqual({ "1800": 10_70, "4830": -10_70 });
    const [text] = await sql`select e.description from journal_entries e`;
    expect(text!.description).toMatch(/Sonstige betriebliche Einnahme$/);
    // Mit Steuersatz kennt die API die Art nicht
    expect((await zuordnen(t, buch, { kind: "sonstigeEinnahme", steuersatz: 1900 })).status).toBe(400);
  }, 30_000);

  it("lehnt 0 %, andere Sätze, Ausgaben und den Kleinunternehmer mit verständlicher Meldung ab und bucht nichts", async () => {
    const { usa, reparatur, erstattung } = await bankkonto();
    const t = await token();
    const ohneSteuer = await zuordnen(t, usa, { kind: "kategorie", kategorie: "erloese", steuersatz: 0 });
    expect(ohneSteuer.status).toBe(400);
    expect(ohneSteuer.json.error!.message).toMatch(/nur Erlöse mit 19 % \(1900\) oder 7 % \(700\).*Ausland/);
    expect((await zuordnen(t, usa, { kind: "kategorie", kategorie: "erloese", steuersatz: 1600 })).status).toBe(400);
    expect((await zuordnen(t, usa, { kind: "kategorie", kategorie: "erloese" })).status).toBe(400);
    const ausgabe = await zuordnen(t, erstattung, { kind: "kategorie", kategorie: "telefon", steuersatz: 1900 });
    expect(ausgabe.status).toBe(400);
    expect(ausgabe.json.error!.message).toMatch(/nur Erlöse \(kategorie: erloese\)/);
    // Falsches Vorzeichen wie bei jeder Zuordnung
    expect((await zuordnen(t, reparatur, { kind: "kategorie", kategorie: "erloese", steuersatz: 1900, amount: -100 })).status).toBe(422);
    expect(await sql`select id from journal_entries`).toHaveLength(0);

    // Als Kleinunternehmer gibt es keine Umsatzsteuer: Haben lehnt ab wie in der Oberfläche. Der Stand gilt ab dem Tag der
    // Umstellung (hier: heute, beim Anlegen der Firma), also ein Umsatz von heute
    await firma("SKR04", "ist", true);
    const konto = await bank.createAccount(actor, { name: "N26 Business", iban: "DE55100110012620000000" });
    const heute = `${N26.split("\n")[0]}\n${today()},${today()},"Erika Muster",,Incoming Transfer,"Reparatur","Main Account",119.00,,,\n`;
    await bank.importStatement(actor, { bytes: new TextEncoder().encode(heute), filename: "n26.csv" }, konto.id);
    const [ku] = await sql`select id from bank_transactions`;
    const abgelehnt = await zuordnen(await token(), ku!.id, { kind: "kategorie", kategorie: "erloese", steuersatz: 1900 });
    expect(abgelehnt.status).toBe(422);
    expect(abgelehnt.json.error!.message).toMatch(/Kleinunternehmer/);
    expect(await sql`select id from journal_entries`).toHaveLength(0);
  }, 30_000);
});
