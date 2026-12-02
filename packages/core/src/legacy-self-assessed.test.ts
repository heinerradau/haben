import { describe, expect, it } from "vitest";
import { withLegacySelfAssessed } from "./legacy-self-assessed.ts";
import { LEGACY_VAT_PAYMENT_TYPES, legacyVatByMonth } from "./legacy-vat.ts";

/** Position wie in der Belegansicht von Lexware Office (voucherDetails.bookkeepingVoucherItems), Stand November 2026 */
function item(amount: number, i18nKey: string, category: string, reverseCharge = false) {
  const percent = i18nKey === "VSt19" ? 19 : 0;
  const postingCategory = { name: category, type: "outgo", reverseCharge };
  return {
    amount,
    taxRate: { i18nKey, percent, calcPercent: i18nKey === "None" ? 0 : 19 },
    postingCategory,
    correctedPostingCategory: postingCategory,
  };
}
const raw = (...items: ReturnType<typeof item>[]) => ({ web: { capsa: { taxType: "gross" }, details: { bookkeepingVoucherItems: items } } });

describe("withLegacySelfAssessed", () => {
  it("§ 13b aus dem Drittland: Betrag ist netto, keine Vorsteuer auf dem Beleg, Steuer 19 % davon (OpenAI THADGO8Q-0005)", () => {
    // So stand der Beleg nach der Übernahme im Archiv: 19 % aus 17,25 € herausgerechnet
    const stored = { net: 1450, tax: 275, gross: 1725, taxes: [{ rate: 1900, net: 1450, tax: 275 }] };
    const fixed = withLegacySelfAssessed(stored, raw(item(17.25, "ReC19", "Lizenzen und Konzessionen §13b Drittland", true)));
    expect(fixed).toEqual({
      net: 1725,
      tax: 0,
      gross: 1725,
      taxes: [{ rate: 0, net: 1725, tax: 0 }],
      selfAssessed: [{ kind: "drittland13b", base: 1725, rate: 1900, tax: 328 }],
    });
  });

  it("§ 13b aus dem EU-Ausland nach der Kategorie ohne „Drittland“ (Meta Platforms Ireland)", () => {
    const stored = { net: 11008, tax: 2092, gross: 13100, taxes: [{ rate: 1900, net: 11008, tax: 2092 }] };
    expect(withLegacySelfAssessed(stored, raw(item(131, "ReC19", "Werbung §13b", true))).selfAssessed).toEqual([
      { kind: "eu13b", base: 13100, rate: 1900, tax: 2489 },
    ]);
  });

  it("innergemeinschaftlicher Erwerb (IgE19), auch als Gutschrift mit negativem Vorzeichen", () => {
    const stored = { net: -3571, tax: -678, gross: -4249, taxes: [{ rate: 1900, net: -3571, tax: -678 }] };
    const fixed = withLegacySelfAssessed(stored, raw(item(42.49, "IgE19", "Innergemeinschaftlicher Erwerb")));
    expect(fixed).toMatchObject({ net: -4249, tax: 0, gross: -4249, taxes: [{ rate: 0, net: -4249, tax: 0 }] });
    expect(fixed.selfAssessed).toEqual([{ kind: "igErwerb", base: -4249, rate: 1900, tax: -807 }]);
  });

  it("gemischter Beleg: nur die § 13b-Position wird korrigiert, die reguläre Vorsteuer bleibt", () => {
    // 10,00 € § 13b (herausgerechnet 1,60) und 11,90 € mit 19 % Vorsteuer (1,90)
    const stored = { net: 1840, tax: 350, gross: 2190, taxes: [{ rate: 1900, net: 1840, tax: 350 }] };
    const fixed = withLegacySelfAssessed(stored, raw(item(10, "ReC19", "Fremdleistungen §13b", true), item(11.9, "VSt19", "Bürobedarf")));
    expect(fixed).toMatchObject({
      net: 2000,
      tax: 190,
      gross: 2190,
      taxes: [
        { rate: 1900, net: 1000, tax: 190 },
        { rate: 0, net: 1000, tax: 0 },
      ],
    });
    expect(fixed.selfAssessed).toEqual([{ kind: "eu13b", base: 1000, rate: 1900, tax: 190 }]);
  });

  it("ohne Rohdaten der Web-Oberfläche (Public API, sevDesk) oder ohne Sonderposition: unverändert", () => {
    const stored = { net: 1000, tax: 190, gross: 1190, taxes: [{ rate: 1900, net: 1000, tax: 190 }] };
    expect(withLegacySelfAssessed(stored, null)).toEqual({ ...stored, selfAssessed: [] });
    expect(withLegacySelfAssessed(stored, { taxConditions: { taxType: "net" } })).toEqual({ ...stored, selfAssessed: [] });
    expect(withLegacySelfAssessed(stored, raw(item(11.9, "VSt19", "Bürobedarf")))).toEqual({ ...stored, selfAssessed: [] });
  });
});

describe("legacyVatByMonth mit selbst geschuldeter Steuer", () => {
  const purchase = (date: string, stored: { net: number; tax: number; gross: number }, r: unknown) => ({
    ...withLegacySelfAssessed({ ...stored, taxes: [{ rate: 1900, ...stored }] }, r),
    direction: "ausgabe" as const,
    date,
    payments: [{ date: "2026-10-02", amount: stored.gross }],
  });
  const vouchers = [
    purchase("2026-08-29", { net: 1450, tax: 275, gross: 1725 }, raw(item(17.25, "ReC19", "Lizenzen und Konzessionen §13b Drittland", true))),
    purchase("2026-07-08", { net: 11008, tax: 2092, gross: 13100 }, raw(item(131, "ReC19", "Werbung §13b", true))),
    purchase("2026-07-27", { net: 11370, tax: 2160, gross: 13530 }, raw(item(135.3, "IgE19", "Innergemeinschaftlicher Erwerb"))),
    purchase("2026-07-10", { net: 1000, tax: 190, gross: 1190 }, raw(item(11.9, "VSt19", "Bürobedarf"))),
  ];

  it.each(["ist", "soll"] as const)("%s: nach Belegdatum, auch wenn erst später bezahlt; Vorsteuer Kz 66 ohne § 13b", (versteuerung) => {
    const months = legacyVatByMonth(vouchers, versteuerung);
    expect(months.map((m) => [m.month, m.kz66, m.kz46, m.kz47, m.kz84, m.kz85, m.kz67, m.kz89, m.tax89, m.kz61])).toEqual([
      ["2026-07", 190, 13100, 2489, 0, 0, 2489, 13530, 2571, 2571],
      ["2026-08", 0, 0, 0, 1725, 328, 328, 0, 0, 0],
    ]);
  });

  it("die Gebühr des Zahlungsverkehrs zählt bei Ist-Versteuerung als Entgelt, Skonto nicht", () => {
    expect(LEGACY_VAT_PAYMENT_TYPES.has("paymentFee")).toBe(true);
    expect(LEGACY_VAT_PAYMENT_TYPES.has("partPaymentFinancialTransaction")).toBe(true);
    expect(LEGACY_VAT_PAYMENT_TYPES.has("cashDiscount")).toBe(false);
  });
});
