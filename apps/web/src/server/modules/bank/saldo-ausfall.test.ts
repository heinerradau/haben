import { generateKeyPairSync } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { today } from "../../today.ts";

const IBAN_A = "DE12500105170648489890";
const IBAN_B = "DE02120300000000202051";
const BANKTEXT = "Kunde Erika Muster gesperrt";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const inTagen = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

describe.skipIf(!testDatabaseUrl)("Kontostand bei fehlgeschlagenem Abruf (Postgres)", () => {
  let sync: typeof import("./bank-sync.ts");
  let bank: typeof import("./index.ts");
  let sql: postgres.Sql;
  let id: string;
  let fabrik: Parameters<typeof sync.setEnableBankingClientFactory>[0];
  const t0 = today();
  /** HTTP-Status je Konto und Abfrage; fehlt er, antwortet die Bank */
  let stoerung: Record<string, number> = {};
  let salden: unknown = { balances: [] };

  beforeAll(async () => {
    sql = await setupTestDb();
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
    Object.assign(process.env, { ENABLE_BANKING_APP_ID: "app-1", ENABLE_BANKING_KEY: privateKey.replace(/\n/g, "\\n") });
    sync = await import("./bank-sync.ts");
    bank = await import("./index.ts");
    const { EnableBankingClient } = await import("@haben/import");
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === "/aspsps")
        return json({ aspsps: [{ name: "Testbank", country: "DE", maximum_consent_validity: 90 * 86400, psu_types: ["business"] }] });
      if (url.pathname === "/auth") return json({ url: "https://bank.example/login", authorization_id: "a1" });
      if (url.pathname === "/sessions" && init?.method === "POST")
        return json({
          session_id: "sess-1",
          access: { valid_until: inTagen(90) },
          accounts: [
            { uid: "uid-a", account_id: { iban: IBAN_A }, identification_hash: "hash-a", name: "Konto A", currency: "EUR" },
            { uid: "uid-b", account_id: { iban: IBAN_B }, identification_hash: "hash-b", name: "Konto B", currency: "EUR" },
          ],
        });
      const [, , uid, art] = url.pathname.split("/");
      const status = stoerung[`${uid}/${art}`];
      if (status) return json({ message: BANKTEXT }, status);
      if (art === "balances") return json(salden);
      if (art === "transactions") return json({ transactions: [], continuation_key: null });
      return json({ message: "unbekannt" }, 404);
    }) as typeof fetch;
    fabrik = (o) => new EnableBankingClient({ ...o, fetch: fetchFn, sleep: async () => undefined });
    sync.setEnableBankingClientFactory(fabrik);
    await sync.startConnection("test", { aspspName: "Testbank", country: "DE", psuType: "business", fetchFrom: t0 });
    const [pending] = await sql`select state from bank_connections where status = 'wartet'`;
    expect((await sync.completeConnection("test", { state: pending!.state, code: "c" })).ok).toBe(true);
    id = (await sync.listConnections())[0]!.id;
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  const stand = async () => {
    const konten = await bank.listAccounts();
    return [IBAN_A, IBAN_B].map((iban) => konten.find((k) => k.iban === iban)!.saldo);
  };
  const gut = expect.objectContaining({ status: "bestaetigt", betrag: 123456, stichtag: t0 });
  const fehler = (text: string) => ({ status: "fehler", fehler: text, abgerufenAm: expect.any(String) });

  beforeEach(async () => {
    stoerung = {};
    salden = { balances: [{ balance_type: "CLBD", reference_date: t0, balance_amount: { currency: "EUR", amount: "1234.56" } }] };
    await sql`update bank_connections set status = 'aktiv', valid_until = ${inTagen(90)}`;
    expect((await sync.syncConnection("test", id)).error).toBeNull();
    expect(await stand()).toEqual([gut, gut]);
  });

  it.each([
    [401, "Zustimmung abgelaufen oder widerrufen"],
    [429, "zu viele Abrufe"],
    [503, "Störung bei der Bank (HTTP 503)"],
  ])("ein Ausfall (HTTP %i) lässt an keinem nicht abgefragten Konto den alten Betrag stehen", async (status, text) => {
    stoerung = { "uid-a/transactions": status };
    expect((await sync.syncConnection("test", id)).error).not.toBeNull();
    expect(await stand()).toEqual([fehler(text), fehler(text)]);
  });

  it("was im selben Lauf schon bestätigt ist, bleibt bestätigt", async () => {
    stoerung = { "uid-b/transactions": 503 };
    await sync.syncConnection("test", id);
    expect(await stand()).toEqual([gut, fehler("Störung bei der Bank (HTTP 503)")]);
  });

  it("ein abgelehnter Umsatzabruf betrifft nur sein Konto", async () => {
    stoerung = { "uid-a/transactions": 422 };
    await sync.syncConnection("test", id);
    expect(await stand()).toEqual([fehler("von der Bank abgelehnt (HTTP 422)"), gut]);
  });

  it("eine abgelaufene Zustimmung hebt den Kontostand auf", async () => {
    await sql`update bank_connections set valid_until = ${inTagen(-1)}`;
    await sync.syncConnection("test", id);
    expect(await stand()).toEqual([fehler("Zustimmung abgelaufen oder widerrufen"), fehler("Zustimmung abgelaufen oder widerrufen")]);
  });

  it("eine Antwort ohne Saldenliste ist ein Fehler, kein leerer Kontostand", async () => {
    salden = {};
    expect((await sync.syncConnection("test", id)).error).toBeNull();
    expect(await stand()).toEqual([fehler("Antwort der Bank nicht lesbar"), fehler("Antwort der Bank nicht lesbar")]);
  });

  it("gehört die Quelle zu einem anderen Konto, gilt ihr Kontostand hier nicht", async () => {
    const quelle = (hash: string) => sql`select bank_account_id from import_sources where external_account_id = ${hash}`;
    const [a] = await quelle("hash-a");
    const [b] = await quelle("hash-b");
    expect(a!.bank_account_id).not.toBe(b!.bank_account_id);
    const [vorher] = await sql`select accounts from bank_connections where id = ${id}`;
    const vertauscht = (vorher!.accounts as { identificationHash: string }[]).map((k, i) => (i === 0 ? { ...k, identificationHash: "hash-b" } : k));
    await sql`update bank_connections set accounts = ${JSON.stringify(vertauscht)}::text::jsonb where id = ${id}`;
    expect((await sync.syncConnection("test", id)).error).toContain("schon mit einem anderen Konto verbunden");
    expect(await stand()).toEqual([fehler("Abruf nicht übernommen"), gut]);
    await sql`update bank_connections set accounts = ${JSON.stringify(vorher!.accounts)}::text::jsonb where id = ${id}`;
  });

  it("ohne lesbaren Zugang zum Abruf gilt der alte Kontostand nicht weiter", async () => {
    sync.setEnableBankingClientFactory(() => {
      throw new Error("Schlüssel nicht lesbar");
    });
    try {
      await expect(sync.syncConnection("test", id)).rejects.toThrow("Schlüssel nicht lesbar");
    } finally {
      sync.setEnableBankingClientFactory(fabrik);
    }
    expect(await stand()).toEqual([fehler("Zugang zum Abruf nicht verfügbar"), fehler("Zugang zum Abruf nicht verfügbar")]);
  });

  it("der Text der Bank steht nie am Kontostand", async () => {
    stoerung = { "uid-a/balances": 400, "uid-b/balances": 403 };
    await sync.syncConnection("test", id);
    expect(await stand()).toEqual([fehler("von der Bank abgelehnt (HTTP 400)"), fehler("Zustimmung abgelaufen oder widerrufen")]);
    expect(JSON.stringify(await stand())).not.toContain("Muster");
  });
});
