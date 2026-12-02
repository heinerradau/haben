import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/**
 * § 13b und innergemeinschaftlicher Erwerb aus der Sicherung der Web-Oberfläche (Q3 2026 eines Einzelunternehmers): Die
 * Übernahme hat aus „ReC19“ und „IgE19“ (Satz 0 %, gerechnet 19 %) Vorsteuer herausgerechnet. Das Archiv ist gesperrt;
 * Abgleich und Belegliste korrigieren beim Lesen. Belege in der Form, wie sie im Archiv stehen.
 */
describe.skipIf(!testDatabaseUrl)("Selbst geschuldete Steuer im Lexware-Altbestand (Postgres)", () => {
  let lexoffice: typeof import("./lexoffice.ts");
  let sql: postgres.Sql;

  beforeAll(async () => {
    sql = await setupTestDb();
    lexoffice = await import("./lexoffice.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  /** Ausgabe wie nach der Übernahme: 19 % aus dem Betrag herausgerechnet, eine Position */
  async function purchase(values: { date: string; amount: number; key: string; category: string; reverseCharge?: boolean; creditNote?: boolean }) {
    const sign = values.creditNote ? -1 : 1;
    const cents = Math.round(values.amount * 100);
    const storedTax = values.key === "None" ? 0 : Math.round((cents * 19) / 119);
    const [net, tax, gross] = [sign * (cents - storedTax), sign * storedTax, sign * cents];
    const category = { name: values.category, type: "outgo", reverseCharge: values.reverseCharge ?? false };
    const raw = {
      web: {
        capsa: { taxType: "gross" },
        details: {
          bookkeepingVoucherItems: [
            {
              amount: values.amount,
              taxRate: { i18nKey: values.key, percent: values.key === "VSt19" ? 19 : 0, calcPercent: values.key === "None" ? 0 : 19 },
              postingCategory: category,
              correctedPostingCategory: category,
            },
          ],
        },
      },
    };
    await sql`insert into lexoffice_vouchers (lexoffice_id, import_id, type, direction, number, date, status, contact_name, net, tax, gross,
        taxes, categories, payment, raw)
      values (${crypto.randomUUID()}, (select id from lexoffice_imports limit 1), ${values.creditNote ? "purchasecreditnote" : "purchaseinvoice"},
        'ausgabe', ${values.category}, ${values.date}, 'paid', 'Lieferant', ${net}, ${tax}, ${gross},
        ${JSON.stringify([{ rate: 1900, net, tax }])}::jsonb,
        ${JSON.stringify([{ categoryId: values.category, name: values.category, rate: 1900, net, tax }])}::jsonb,
        ${JSON.stringify({ status: "balanced", openAmount: 0, paidDate: "2026-10-02", items: [{ type: "partPaymentFinancialTransaction", date: "2026-10-02", amount: Math.abs(gross) }] })}::jsonb,
        ${JSON.stringify(raw)}::jsonb)`;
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
    await sql`insert into lexoffice_imports (status, progress) values ('fertig', ${JSON.stringify({ phase: "fertig" })}::jsonb)`;
    await purchase({ date: "2026-07-08", amount: 131, key: "ReC19", category: "Werbung §13b", reverseCharge: true });
    await purchase({ date: "2026-08-29", amount: 17.25, key: "ReC19", category: "Lizenzen und Konzessionen §13b Drittland", reverseCharge: true });
    await purchase({ date: "2026-07-27", amount: 135.3, key: "IgE19", category: "Innergemeinschaftlicher Erwerb" });
    await purchase({ date: "2026-07-28", amount: 42.49, key: "IgE19", category: "Innergemeinschaftlicher Erwerb", creditNote: true });
    await purchase({ date: "2026-07-10", amount: 11.9, key: "VSt19", category: "Bürobedarf" });
    // Rechnung über 35,92 €: Der Zahlungsdienst behält 1,42 € Gebühr ein, auf dem Konto kommen 34,50 € an
    await sql`insert into lexoffice_vouchers (lexoffice_id, import_id, type, direction, number, date, status, contact_name, net, tax, gross,
        taxes, categories, payment, raw)
      values (${crypto.randomUUID()}, (select id from lexoffice_imports limit 1), 'salesinvoice', 'einnahme', 'Heiner1140', '2026-09-20', 'paid',
        'Kundin', 3018, 574, 3592, ${JSON.stringify([{ rate: 1900, net: 3018, tax: 574 }])}::jsonb,
        ${JSON.stringify([{ categoryId: "e", name: "Einnahmen", rate: 1900, net: 3018, tax: 574 }])}::jsonb,
        ${JSON.stringify({
          status: "balanced",
          openAmount: 0,
          paidDate: "2026-10-01",
          items: [
            { type: "partPaymentFinancialTransaction", date: "2026-10-01", amount: 3450 },
            { type: "paymentFee", date: "2026-10-01", amount: 142 },
          ],
        })}::jsonb, ${JSON.stringify({ taxType: "gross" })}::jsonb)`;
  }

  describe.each(["SKR03", "SKR04"] as const)("%s", (kontenrahmen) => {
    describe.each(["ist", "soll"] as const)("%s", (versteuerung) => {
      it("Vorsteuer Kz 66 ohne § 13b; Kz 46/47, 84/85, 67, 89 und 61 nach Belegdatum; Ausgaben mit vollem Netto", async () => {
        await setup(kontenrahmen, versteuerung);
        const year = (await lexoffice.reconciliation()).years.find((y) => y.year === 2026)!;
        // 131,00 + 17,25 + 135,30 − 42,49 netto ohne Steuer, Bürobedarf 10,00 + 1,90
        expect(year.ausgaben).toMatchObject({ count: 5, net: 13100 + 1725 + 13530 - 4249 + 1000, tax: 190 });
        const months = year.vat.map((m) => [m.month, m.kz66, m.kz46, m.kz47, m.kz84, m.kz85, m.kz67, m.kz89, m.tax89, m.kz61, m.kz81, m.tax81]);
        const julyToAugust = [
          ["2026-07", 190, 13100, 2489, 0, 0, 2489, 13530 - 4249, 2571 - 807, 2571 - 807, 0, 0],
          ["2026-08", 0, 0, 0, 1725, 328, 328, 0, 0, 0, 0, 0],
        ];
        // Einnahme: Ist mit der Zahlung im Oktober, die Gebühr gehört zum Entgelt; Soll mit dem Rechnungsdatum
        const revenue = versteuerung === "ist" ? ["2026-10", 0, 0, 0, 0, 0, 0, 0, 0, 0, 3018, 574] : ["2026-09", 0, 0, 0, 0, 0, 0, 0, 0, 0, 3018, 574];
        expect(months).toEqual([...julyToAugust, revenue]);
      });

      it("die Belegliste zeigt den § 13b-Beleg ohne Vorsteuer und mit der selbst geschuldeten Steuer", async () => {
        await setup(kontenrahmen, versteuerung);
        const { vouchers } = await lexoffice.legacyVouchersForPeriod({ period: "2026-08", direction: "ausgabe", search: "", withPayments: true, limit: 10 });
        expect(vouchers.map((v) => [v.net, v.tax, v.gross, v.selfAssessed])).toEqual([
          [1725, 0, 1725, [{ kind: "drittland13b", base: 1725, rate: 1900, tax: 328 }]],
        ]);
      });
    });
  });
});
