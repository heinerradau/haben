import type { Cents } from "@haben/core";
import { parseDate, parseDotAmount } from "../text.ts";
import type { EbBalance } from "./client.ts";
import { BALANCE_PREFERENCE } from "./map.ts";

/**
 * Was ein Abruf zum Kontostand ergeben hat. Nur `bestaetigt` nennt einen Betrag: ein gebuchter Saldo in Euro, dessen
 * Stichtag die Bank selbst nennt und der zu den Umsätzen des Abrufs passt. Sonst steht der Grund, nie ein Ersatzwert.
 */
export type Saldostand =
  | { status: "bestaetigt"; betrag: Cents; stichtag: string; art: string }
  /** Die Bank hat keinen Saldo geschickt */
  | { status: "keiner" }
  /** Nur andere Salden, etwa verfügbare (ITAV, CLAV), oder keiner in Euro; `arten` nennt ihre Kennungen */
  | { status: "nicht_gebucht"; arten: string[] }
  /** Gebuchter Saldo ohne (gültiges) Datum der Bank */
  | { status: "ohne_stichtag"; arten: string[] }
  /** Der Stichtag liegt vor dem letzten Umsatz oder nach dem Ende des Abrufs */
  | { status: "stichtag_passt_nicht"; stichtag: string; arten: string[] };

/** Nur Kennungen nach ISO 20022 (vier Großbuchstaben); anderer Text der Bank geht nicht weiter */
const arten = (balances: EbBalance[]) =>
  [...new Set(balances.map((b) => (/^[A-Z]{4}$/.test(b.balance_type ?? "") ? b.balance_type! : "ohne bekannte Kennung")))].sort();

export function saldostand(balances: EbBalance[], abruf: { lastBooking?: string | undefined; dateTo: string }): Saldostand {
  if (balances.length === 0) return { status: "keiner" };
  const gebucht = balances
    .filter((b) => BALANCE_PREFERENCE.includes(b.balance_type ?? "") && b.balance_amount.currency === "EUR")
    .sort((a, b) => BALANCE_PREFERENCE.indexOf(a.balance_type!) - BALANCE_PREFERENCE.indexOf(b.balance_type!))
    .flatMap((b) => {
      const betrag = parseDotAmount(b.balance_amount.amount);
      return betrag === null || Number.isNaN(betrag) ? [] : [{ betrag, art: b.balance_type!, tag: b.reference_date?.slice(0, 10) }];
    });
  if (gebucht.length === 0) return { status: "nicht_gebucht", arten: arten(balances) };
  const datiert = gebucht.flatMap(({ betrag, art, tag }) => (tag && parseDate(tag) === tag ? [{ betrag, art, stichtag: tag }] : []));
  if (datiert.length === 0) return { status: "ohne_stichtag", arten: gebucht.map((b) => b.art) };
  const passend = datiert.find((b) => (!abruf.lastBooking || b.stichtag >= abruf.lastBooking) && b.stichtag <= abruf.dateTo);
  if (!passend) return { status: "stichtag_passt_nicht", stichtag: datiert[0]!.stichtag, arten: datiert.map((b) => b.art) };
  return { status: "bestaetigt", ...passend };
}
