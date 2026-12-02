import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/**
 * Altbelege aus dem Belegimport (2017 bis 2020) ohne Angabe zur Zahlung sperrten den Ist-Monatsabgleich jedes späteren
 * Jahres, auch 2026, obwohl ab dem Wechsel zu Lexware Office dort jeder Zahlungseingang einem Beleg zugeordnet ist.
 */
describe.skipIf(!testDatabaseUrl)("Ist-Sperre durch Altbelege ohne Zahlungsangabe (Postgres)", () => {
  let lexoffice: typeof import("./lexoffice.ts");
  let sql: postgres.Sql;

  beforeAll(async () => {
    sql = await setupTestDb();
    lexoffice = await import("./lexoffice.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function voucher(source: "import" | "lexoffice", date: string, paidOn: string | null) {
    const payment = paidOn
      ? { status: "balanced", openAmount: 0, paidDate: paidOn, items: [{ type: "partPaymentFinancialTransaction", date: paidOn, amount: 11900 }] }
      : null;
    await sql`insert into lexoffice_vouchers (lexoffice_id, source, import_id, type, direction, number, date, status, contact_name, net, tax, gross,
        taxes, categories, payment, raw)
      values (${crypto.randomUUID()}, ${source}, (select id from lexoffice_imports where source = ${source} limit 1), 'salesinvoice', 'einnahme',
        ${`${source}-${date}`}, ${date}, ${paidOn ? "paid" : "unknown"}, 'Kundin', 10000, 1900, 11900,
        ${JSON.stringify([{ rate: 1900, net: 10000, tax: 1900 }])}::jsonb,
        ${JSON.stringify([{ categoryId: "e", name: "Einnahmen", rate: 1900, net: 10000, tax: 1900 }])}::jsonb,
        ${payment ? JSON.stringify(payment) : null}::jsonb, ${JSON.stringify({ taxType: "gross" })}::jsonb)`;
  }

  async function setup(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`delete from lexoffice_voucher_files`;
      await tx`delete from lexoffice_vouchers`;
      await tx`delete from lexoffice_imports`;
    });
    await leeren(sql)`truncate company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform)
      values (1, 'Nordlicht', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB', ${kontenrahmen}, ${versteuerung}, 'einzelunternehmen')`;
    await sql`insert into lexoffice_imports (source, status, progress) values ('import', 'fertig', '{}'), ('lexoffice', 'fertig', '{}')`;
    // Altbeleg ohne Zahlungsangabe, dann die Buchhaltung in Lexware Office ab März 2021
    await voucher("import", "2019-05-02", null);
    await voucher("lexoffice", "2021-03-01", "2021-03-05");
    await voucher("lexoffice", "2026-08-10", "2026-08-12");
  }

  const yearOf = async (year: number) => (await lexoffice.reconciliation()).years.find((y) => y.year === year)!;

  describe.each(["SKR03", "SKR04"] as const)("%s", (kontenrahmen) => {
    it("Ist: gesperrt bis zum Jahr des Wechsels, danach mit Monatswerten", async () => {
      await setup(kontenrahmen, "ist");
      for (const year of [2019, 2021]) {
        const y = await yearOf(year);
        expect(y.vatIssue).toMatch(/Zahlungshistorie der übernommenen Altbelege/);
        expect(y.vat).toEqual([]);
      }
      const y2026 = await yearOf(2026);
      expect(y2026.vatIssue).toBeNull();
      expect(y2026.vat.map((m) => [m.month, m.kz81, m.tax81])).toEqual([["2026-08", 10000, 1900]]);
    });

    it("Ist: ein Altbeleg nach dem Wechsel sperrt weiter jedes spätere Jahr", async () => {
      await setup(kontenrahmen, "ist");
      await voucher("import", "2022-01-10", null);
      expect((await yearOf(2026)).vatIssue).toMatch(/Zahlungshistorie/);
    });

    it("Soll: keine Sperre, Monatswerte nach Belegdatum", async () => {
      await setup(kontenrahmen, "soll");
      const y2019 = await yearOf(2019);
      expect(y2019.vatIssue).toBeNull();
      expect(y2019.vat.map((m) => [m.month, m.kz81])).toEqual([["2019-05", 10000]]);
    });
  });
});
