import type { KontoSaldo } from "../server/db/schema.ts";

/** Warum der Abruf keinen bestätigten Kontostand hat, als kurzer Text; null, wenn es einen gibt oder keiner abgefragt wurde */
export function saldoHinweis(saldo: KontoSaldo | null | undefined): string | null {
  switch (saldo?.status) {
    case "fehler":
      return `Kontostand nicht abrufbar: ${saldo.fehler}`;
    case "keiner":
      return "Bank liefert keinen Kontostand";
    case "nicht_gebucht":
      return `Kein gebuchter Kontostand, nur ${saldo.arten.join(", ")}`;
    case "ohne_stichtag":
      return `Kontostand ohne Stichtag (${saldo.arten.join(", ")})`;
    case "stichtag_passt_nicht":
      return `Kontostand vom ${saldo.stichtag} passt nicht zu den Umsätzen`;
    default:
      return null;
  }
}
