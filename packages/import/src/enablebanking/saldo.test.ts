import { describe, expect, it } from "vitest";
import type { EbBalance } from "./client.ts";
import { saldostand } from "./saldo.ts";

const saldo = (art: string, betrag: string, tag?: string, currency = "EUR"): EbBalance => ({
  balance_amount: { currency, amount: betrag },
  balance_type: art,
  ...(tag ? { reference_date: tag } : {}),
});
const abruf = { lastBooking: "2026-10-31", dateTo: "2026-11-01" };

describe("saldostand", () => {
  it("bestätigt den gebuchten Saldo mit dem Stichtag der Bank, Tagesendsaldo zuerst", () => {
    const salden = [saldo("ITAV", "9.00", "2026-11-01"), saldo("ITBD", "8.00", "2026-11-01"), saldo("CLBD", "7.00", "2026-10-31")];
    expect(saldostand(salden, abruf)).toEqual({ status: "bestaetigt", betrag: 700, stichtag: "2026-10-31", art: "CLBD" });
    expect(saldostand(salden, { ...abruf, lastBooking: "2026-11-01" })).toEqual({ status: "bestaetigt", betrag: 800, stichtag: "2026-11-01", art: "ITBD" });
  });

  it("nennt ohne bestätigten Saldo den Grund und nie einen Betrag", () => {
    expect(saldostand([], abruf)).toEqual({ status: "keiner" });
    expect(saldostand([saldo("XPCD", "9.00", "2026-11-01"), saldo("ITAV", "9.00")], abruf)).toEqual({ status: "nicht_gebucht", arten: ["ITAV", "XPCD"] });
    expect(saldostand([saldo("CLBD", "9.00", "2026-11-01", "USD")], abruf)).toEqual({ status: "nicht_gebucht", arten: ["CLBD"] });
    expect(saldostand([saldo("CLBD", "9.00", "2026-11-01", "")], abruf).status).toBe("nicht_gebucht");
    expect(saldostand([saldo("Konto Erika Muster", "9.00"), saldo("", "9.00")], abruf)).toEqual({ status: "nicht_gebucht", arten: ["ohne bekannte Kennung"] });
    expect(saldostand([saldo("ITBD", "9.00")], abruf)).toEqual({ status: "ohne_stichtag", arten: ["ITBD"] });
    expect(saldostand([saldo("CLBD", "9.00", "2026-02-31")], abruf)).toEqual({ status: "ohne_stichtag", arten: ["CLBD"] });
    expect(saldostand([saldo("CLBD", "9.00", "2026-10-30")], abruf)).toEqual({ status: "stichtag_passt_nicht", stichtag: "2026-10-30", arten: ["CLBD"] });
    expect(saldostand([saldo("CLBD", "9.00", "2026-11-02")], abruf).status).toBe("stichtag_passt_nicht");
  });
});
