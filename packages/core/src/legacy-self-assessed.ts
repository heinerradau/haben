import type { BasisPoints, Cents } from "./money.ts";

/*
 * Steuer, die der Empfänger selbst schuldet, in Belegen aus der Sicherung der Web-Oberfläche von Lexware Office:
 * Leistungen nach § 13b UStG (Reverse Charge) und innergemeinschaftliche Erwerbe (§ 1a UStG).
 *
 * Lexware Office trägt sie je Position mit einem eigenen Steuerschlüssel ein: `taxRate.i18nKey` „ReC19“ bzw. „IgE19“,
 * `percent` 0 (auf dem Beleg steht keine Steuer) und `calcPercent` 19 (der Satz, mit dem die Steuer selbst berechnet
 * wird); Kategorien für § 13b tragen zusätzlich `reverseCharge: true`. Der Betrag der Position ist das Netto. Die
 * Umrechnung beim Übernehmen (webBookkeepingVoucher in @haben/import) hat daraus wie bei einer normalen Position 19 %
 * Vorsteuer herausgerechnet; das Archiv ist gesperrt, deshalb korrigiert diese Funktion beim Lesen.
 *
 * Kennzahlen wie in Lexware Office und in Haben selbst (docs/umsatzsteuer.md):
 * - § 13b aus dem EU-Ausland (§ 13b Abs. 1 UStG): Kz 46 / 47
 * - § 13b aus dem Drittland (§ 13b Abs. 2 Nr. 1 UStG): Kz 84 / 85; Lexware Office unterscheidet nur über die
 *   Kategorie („… §13b Drittland“)
 * - innergemeinschaftlicher Erwerb: Kz 89 (die Steuer daraus), Vorsteuer Kz 61
 * - Vorsteuer aus § 13b: Kz 67 (§ 15 Abs. 1 Satz 1 Nr. 4 UStG)
 */

export type LegacySelfAssessedKind = "eu13b" | "drittland13b" | "igErwerb";

export interface LegacySelfAssessed {
  kind: LegacySelfAssessedKind;
  /** Netto (Bemessungsgrundlage), mit dem Vorzeichen des Belegs */
  base: Cents;
  rate: BasisPoints;
  /** Selbst geschuldete Steuer, zugleich abziehbare Vorsteuer */
  tax: Cents;
}

interface LegacyAmounts {
  net: Cents;
  tax: Cents;
  gross: Cents;
  taxes: { rate: BasisPoints; net: Cents; tax: Cents }[];
}

type Obj = Record<string, unknown>;
const obj = (value: unknown): Obj | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : null);
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

function kindOf(item: Obj): LegacySelfAssessedKind | null {
  const taxRate = obj(item.taxRate);
  const key = typeof taxRate?.i18nKey === "string" ? taxRate.i18nKey : "";
  const category = obj(item.correctedPostingCategory) ?? obj(item.postingCategory);
  const name = typeof category?.name === "string" ? category.name : "";
  if (/^IgE/i.test(key)) return "igErwerb";
  if (/^ReC/i.test(key) || category?.reverseCharge === true) return /drittland/i.test(name) ? "drittland13b" : "eu13b";
  return null;
}

/**
 * Beleg mit korrigierten Beträgen und den Posten mit selbst geschuldeter Steuer. Ohne solche Positionen (oder ohne
 * Rohdaten der Web-Oberfläche, etwa bei der Public API) kommt der Beleg unverändert zurück, mit leerer Liste.
 * Korrektur: Die herausgerechnete Steuer geht zurück ins Netto, das Brutto bleibt; die Position steht zum Satz 0.
 */
export function withLegacySelfAssessed<T extends LegacyAmounts>(voucher: T, raw: unknown): T & { selfAssessed: LegacySelfAssessed[] } {
  const web = obj(obj(raw)?.web);
  const details = obj(web?.details);
  const items = Array.isArray(details?.bookkeepingVoucherItems) ? details.bookkeepingVoucherItems : [];
  const capsa = obj(web?.capsa);
  // Wie webBookkeepingVoucher: brutto, außer capsa bzw. die Belegansicht sagen „net“
  const gross = (capsa?.taxType ?? details?.taxType ?? "gross") !== "net";
  const sign = voucher.gross < 0 ? -1 : 1;
  const selfAssessed: LegacySelfAssessed[] = [];
  let taxes = voucher.taxes.map((t) => ({ ...t }));
  let storedTaxSum = 0;
  for (const value of items) {
    const item = obj(value);
    if (!item) continue;
    const kind = kindOf(item);
    const amount = num(item.amount);
    const taxRate = obj(item.taxRate);
    const percent = num(taxRate?.calcPercent) ?? num(taxRate?.percent) ?? 0;
    // Erwerbe zu 7 % (Kz 93) kennt die Monatsrechnung nicht; solche Positionen bleiben, wie sie sind
    if (!kind || amount === null || percent === 0 || (kind === "igErwerb" && percent !== 19)) continue;
    const cents = Math.round(Math.abs(amount) * 100);
    // So hat die Übernahme die Steuer gerechnet (itemTax in @haben/import)
    const storedTax = Math.round(cents * (gross ? percent / (100 + percent) : percent / 100));
    const rate = Math.round(percent * 100);
    selfAssessed.push({ kind, base: sign * cents, rate, tax: sign * Math.round((cents * percent) / 100) });
    storedTaxSum += sign * storedTax;
    taxes = taxes.map((t) => (t.rate === rate ? { ...t, net: t.net - sign * (gross ? cents - storedTax : cents), tax: t.tax - sign * storedTax } : t));
    const zero = taxes.find((t) => t.rate === 0);
    if (zero) zero.net += sign * cents;
    else taxes.push({ rate: 0, net: sign * cents, tax: 0 });
  }
  if (selfAssessed.length === 0) return { ...voucher, selfAssessed };
  taxes = taxes.filter((t) => t.net !== 0 || t.tax !== 0);
  return { ...voucher, net: voucher.net + storedTaxSum, tax: voucher.tax - storedTaxSum, taxes, selfAssessed };
}
