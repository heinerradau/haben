import type { LegacySelfAssessed } from "./legacy-self-assessed.ts";
import { LEGACY_PAYMENT_TYPES } from "./legacy-takeover.ts";
import type { BasisPoints, Cents } from "./money.ts";
import { paidTaxShares, type Versteuerung } from "./posting.ts";

/** Ein Beleg aus der Altbuchhaltung (Lexoffice), Beträge in Cent, Gutschriften negativ */
export interface LegacyVatVoucher {
  direction: "einnahme" | "ausgabe";
  date: string;
  net: Cents;
  tax: Cents;
  gross: Cents;
  taxes: { rate: BasisPoints; net: Cents; tax: Cents }[];
  /** Zahlungen mit Datum; nur für die Ist-Versteuerung gebraucht */
  payments: { date: string; amount: Cents }[];
  /** Steuerart aus Lexoffice (taxConditions.taxType bzw. taxType), fehlt = regulär */
  taxType?: string | null;
  /** taxConditions.taxSubType: "distanceSales" oder "electronicServices" bei Umsätzen über das OSS-Verfahren */
  taxSubType?: string | null;
  /** Steuer, die der Empfänger selbst schuldet (§ 13b, innergemeinschaftlicher Erwerb); siehe withLegacySelfAssessed */
  selfAssessed?: LegacySelfAssessed[];
}

export interface LegacyVatMonth {
  /** YYYY-MM */
  month: string;
  kz81: Cents;
  tax81: Cents;
  kz86: Cents;
  tax86: Cents;
  /** Umsätze zu 0 % nach § 12 Abs. 3 UStG (Photovoltaik) */
  kz87: Cents;
  /** Innergemeinschaftliche Lieferungen an Abnehmer mit USt-IdNr. */
  kz41: Cents;
  /** Steuerfreie Ausfuhrlieferungen ins Drittland */
  kz43: Cents;
  /** Sonstige Leistungen ins EU-Ausland, Steuer schuldet der Empfänger */
  kz21: Cents;
  /** Nicht steuerbare Leistungen ins Drittland */
  kz45: Cents;
  /** Inländische Umsätze, für die der Empfänger die Steuer nach § 13b UStG schuldet (etwa Bauleistungen) */
  kz60: Cents;
  /** „vatfree“: steuerfrei, ohne Angabe warum. Kz 48 bei § 4 Nr. 8–28 UStG, bei Kleinunternehmern gar nicht gemeldet */
  steuerfrei: Cents;
  /** Fernverkäufe und elektronische Dienstleistungen über das OSS-Verfahren, nicht in der Voranmeldung */
  oss: Cents;
  /** Umsätze zu anderen Sätzen (0 %, Altsätze 16 %/5 %) und unbekannte Steuerarten, nur zur Information */
  otherBase: Cents;
  kz66: Cents;
  /** Leistungen nach § 13b Abs. 1 UStG aus dem EU-Ausland, Netto und Steuer */
  kz46: Cents;
  kz47: Cents;
  /** Andere Leistungen nach § 13b UStG, hier aus dem Drittland, Netto und Steuer */
  kz84: Cents;
  kz85: Cents;
  /** Vorsteuer aus Leistungen nach § 13b UStG */
  kz67: Cents;
  /** Innergemeinschaftliche Erwerbe zu 19 %, Netto und die Steuer daraus */
  kz89: Cents;
  tax89: Cents;
  /** Vorsteuer aus innergemeinschaftlichen Erwerben */
  kz61: Cents;
}

/**
 * Zahlungsarten, die bei Ist-Versteuerung als vereinnahmtes Entgelt zählen: alles, was Geld bewegt, und die Gebühr des
 * Zahlungsverkehrs (`paymentFee`). Die Gebühr behält der Zahlungsdienst (Shopify, PayPal, Etsy) beim Kunden ein; der
 * Kunde hat den vollen Preis gezahlt, das Entgelt mindert sich nicht (§ 10 Abs. 1 Satz 2 UStG). Lexware Office zählt sie
 * ebenso mit. Skonto, Mahnkosten, Kursdifferenz und Forderungsausfall zählen weiterhin nicht.
 */
export const LEGACY_VAT_PAYMENT_TYPES: ReadonlySet<string> = new Set([...LEGACY_PAYMENT_TYPES, "paymentFee"]);

type Bucket = "regulaer" | "kz87" | "kz41" | "kz43" | "kz21" | "kz45" | "kz60" | "steuerfrei" | "oss" | "otherBase";

/**
 * Steuerarten von Lexware Office (taxConditions.taxType) und wohin sie in der Voranmeldung gehören.
 * Kennzahlen, die sich nach dem Zeitpunkt der Leistung richten und nicht nach der Zahlung, zählen
 * auch bei Ist-Versteuerung im Monat des Belegdatums (Näherung wie in Haben selbst).
 */
const TAX_TYPES: Record<string, { bucket: Bucket; byVoucherDate: boolean }> = {
  net: { bucket: "regulaer", byVoucherDate: false },
  gross: { bucket: "regulaer", byVoucherDate: false },
  vatfree: { bucket: "steuerfrei", byVoucherDate: false },
  intraCommunitySupply: { bucket: "kz41", byVoucherDate: true },
  constructionService13b: { bucket: "kz60", byVoucherDate: true },
  externalService13b: { bucket: "kz21", byVoucherDate: true },
  thirdPartyCountryService: { bucket: "kz45", byVoucherDate: false },
  thirdPartyCountryDelivery: { bucket: "kz43", byVoucherDate: false },
  photovoltaicEquipment: { bucket: "kz87", byVoucherDate: false },
};

/** Steuerarten, die die Nachrechnung kennt; alles andere landet unter „andere“ */
export const LEGACY_TAX_TYPES = Object.keys(TAX_TYPES);

function classify(taxType: string | null | undefined, taxSubType: string | null | undefined) {
  if (taxSubType === "distanceSales" || taxSubType === "electronicServices") return { bucket: "oss" as const, byVoucherDate: false };
  if (!taxType) return TAX_TYPES.net!;
  return TAX_TYPES[taxType] ?? { bucket: "otherBase" as const, byVoucherDate: false };
}

function emptyMonth(month: string): LegacyVatMonth {
  return {
    month,
    kz81: 0,
    tax81: 0,
    kz86: 0,
    tax86: 0,
    kz87: 0,
    kz41: 0,
    kz43: 0,
    kz21: 0,
    kz45: 0,
    kz60: 0,
    steuerfrei: 0,
    oss: 0,
    otherBase: 0,
    kz66: 0,
    kz46: 0,
    kz47: 0,
    kz84: 0,
    kz85: 0,
    kz67: 0,
    kz89: 0,
    tax89: 0,
    kz61: 0,
  };
}

/**
 * Umsatzsteuer je Monat aus den Lexoffice-Belegen, zum Abgleich mit den übermittelten Voranmeldungen.
 * Einnahmen: Soll nach Belegdatum, Ist anteilig nach Zahlungsdatum. Vorsteuer nach Belegdatum.
 * Selbst geschuldete Steuer (§ 13b, innergemeinschaftlicher Erwerb) nach Belegdatum, auch bei Ist-Versteuerung: Sie
 * entsteht mit der Leistung bzw. der Rechnung, nicht mit der Zahlung (§ 13b Abs. 1 und 2, § 13 Abs. 1 Nr. 6 UStG).
 * Die Steuerart des Belegs entscheidet über die Kennzahl (siehe TAX_TYPES).
 * Ergebnis aufsteigend nach Monat; Monate ohne Werte fehlen.
 */
export function legacyVatByMonth(vouchers: LegacyVatVoucher[], versteuerung: Versteuerung): LegacyVatMonth[] {
  const months = new Map<string, LegacyVatMonth>();
  const at = (date: string) => {
    const key = date.slice(0, 7);
    let month = months.get(key);
    if (!month) {
      month = emptyMonth(key);
      months.set(key, month);
    }
    return month;
  };
  const addRevenue = (date: string, bucket: Bucket, rows: { rate: BasisPoints; base: Cents; tax: Cents }[]) => {
    const month = at(date);
    for (const row of rows) {
      if (bucket !== "regulaer") {
        month[bucket] += row.base;
      } else if (row.rate === 1900) {
        month.kz81 += row.base;
        month.tax81 += row.tax;
      } else if (row.rate === 700) {
        month.kz86 += row.base;
        month.tax86 += row.tax;
      } else {
        month.otherBase += row.base;
      }
    }
  };

  for (const voucher of vouchers) {
    if (voucher.direction === "ausgabe") {
      const month = at(voucher.date);
      month.kz66 += voucher.tax;
      for (const item of voucher.selfAssessed ?? []) {
        if (item.kind === "igErwerb") {
          month.kz89 += item.base;
          month.tax89 += item.tax;
          month.kz61 += item.tax;
        } else {
          if (item.kind === "eu13b") {
            month.kz46 += item.base;
            month.kz47 += item.tax;
          } else {
            month.kz84 += item.base;
            month.kz85 += item.tax;
          }
          month.kz67 += item.tax;
        }
      }
      continue;
    }
    const { bucket, byVoucherDate } = classify(voucher.taxType, voucher.taxSubType);
    if (versteuerung === "soll" || byVoucherDate) {
      addRevenue(
        voucher.date,
        bucket,
        voucher.taxes.map((t) => ({ rate: t.rate, base: t.net, tax: t.tax })),
      );
      continue;
    }
    const totals = {
      net: voucher.net,
      tax: voucher.tax,
      gross: voucher.gross,
      taxes: voucher.taxes.map((t) => ({ rate: t.rate, base: t.net, tax: t.tax })),
    };
    for (const payment of voucher.payments) {
      addRevenue(payment.date, bucket, paidTaxShares(totals, payment.amount));
    }
  }
  return [...months.values()].sort((a, b) => a.month.localeCompare(b.month));
}
