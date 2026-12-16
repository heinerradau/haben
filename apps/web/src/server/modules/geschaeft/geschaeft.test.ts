import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Geschäftsbereiche (Postgres)", () => {
  let geschaeft: typeof import("./index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    geschaeft = await import("./index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate business_stock_items, business_area_assignments, business_area_rules, business_areas, lexoffice_vouchers, lexoffice_imports, audit_log cascade`;
    await sql`insert into lexoffice_imports (status, progress) values ('fertig', '{}'::jsonb)`;
  });

  async function beleg(values: {
    direction: "einnahme" | "ausgabe";
    type?: string;
    number?: string;
    date: string;
    net: number;
    contact?: string;
    categories?: { name: string; net: number }[];
    status?: string;
    items?: string[];
    note?: string;
  }): Promise<string> {
    const categories = (values.categories ?? []).map((c) => ({ categoryId: "x", name: c.name, rate: 1900, net: c.net, tax: 0 }));
    const raw = { lineItems: (values.items ?? []).map((name) => ({ name })), web: { list: { note: values.note ?? "" } } };
    const [row] = await sql`insert into lexoffice_vouchers (lexoffice_id, import_id, type, direction, number, date, status, contact_name,
        net, tax, gross, taxes, categories, raw)
      values (${crypto.randomUUID()}, (select id from lexoffice_imports limit 1), ${values.type ?? "invoice"}, ${values.direction},
        ${values.number ?? ""}, ${values.date}, ${values.status ?? "paid"}, ${values.contact ?? ""}, ${values.net}, 0, ${values.net},
        '[]'::jsonb, ${JSON.stringify(categories)}::jsonb, ${JSON.stringify(raw)}::jsonb)
      returning id`;
    return row!.id as string;
  }

  const liste = {
    bereiche: [
      {
        name: "Auftragsarbeit",
        zweig: "fremdes" as const,
        regeln: [
          { feld: "kontakt" as const, muster: "Theater", richtung: "einnahme" as const },
          { feld: "text" as const, muster: "Bühnenbild" },
        ],
      },
      { name: "Online-Shop", zweig: "eigenes" as const, regeln: [{ feld: "nummer" as const, muster: "SHOP", richtung: "einnahme" as const }] },
      { name: "Ware und Material", zweig: "eigenes" as const, regeln: [{ feld: "kategorie" as const, muster: "Material", richtung: "ausgabe" as const }] },
      { name: "Fahrzeug", zweig: "gemeinsam" as const, regeln: [{ feld: "kategorie" as const, muster: "Kraftstoff" }] },
    ],
  };

  it("speichert die Liste, behält Kennungen gleichnamiger Bereiche und protokolliert jede Änderung", async () => {
    expect(await geschaeft.speichereBereichsliste(actor, liste)).toEqual({ bereiche: 4, regeln: 5 });
    const erste = await geschaeft.ladeBereiche();
    expect(erste.bereiche.map((b) => [b.name, b.zweig])).toEqual([
      ["Auftragsarbeit", "fremdes"],
      ["Online-Shop", "eigenes"],
      ["Ware und Material", "eigenes"],
      ["Fahrzeug", "gemeinsam"],
    ]);
    expect(await geschaeft.exportiereBereichsliste()).toMatchObject({
      bereiche: [{ name: "Auftragsarbeit", regeln: [{ muster: "Theater" }, { muster: "Bühnenbild" }] }, {}, {}, {}],
    });

    // Zweite Fassung: ein Bereich fällt weg, einer kommt dazu, einer wechselt den Zweig und steht jetzt vorn
    await geschaeft.speichereBereichsliste(actor, {
      bereiche: [
        { name: "fahrzeug", zweig: "neutral", regeln: [] },
        liste.bereiche[0]!,
        { name: "Kurse", zweig: "fremdes", regeln: [{ feld: "text", muster: "Workshop" }] },
      ],
    });
    const zweite = await geschaeft.ladeBereiche();
    expect(zweite.bereiche.map((b) => [b.name, b.zweig])).toEqual([
      ["fahrzeug", "neutral"],
      ["Auftragsarbeit", "fremdes"],
      ["Kurse", "fremdes"],
    ]);
    const id = (name: string, von: typeof erste) => von.bereiche.find((b) => b.name.toLowerCase() === name.toLowerCase())?.id;
    expect(id("Fahrzeug", zweite)).toBe(id("Fahrzeug", erste));
    expect(id("Auftragsarbeit", zweite)).toBe(id("Auftragsarbeit", erste));
    expect(zweite.regeln).toHaveLength(3);

    const log = await sql<{ table_name: string; actor: string }[]>`select table_name, actor from audit_log where table_name like 'business_area%'`;
    expect(log.length).toBeGreaterThan(10);
    expect(log.every((row) => row.actor === actor)).toBe(true);
  });

  it("weist ungültige Listen mit deutscher Meldung ab und lässt den alten Stand stehen", async () => {
    await geschaeft.speichereBereichsliste(actor, liste);
    await expect(
      geschaeft.speichereBereichsliste(actor, {
        bereiche: [
          { name: "A", zweig: "eigenes" },
          { name: "a", zweig: "fremdes" },
        ],
      }),
    ).rejects.toThrow(/steht doppelt/);
    await expect(geschaeft.speichereBereichsliste(actor, { bereiche: [{ name: " ", zweig: "eigenes" }] })).rejects.toThrow();
    await expect(
      // biome-ignore lint/suspicious/noExplicitAny: absichtlich ungültige Eingabe
      geschaeft.speichereBereichsliste(actor, { bereiche: [{ name: "A", zweig: "sonstwas" as any }] }),
    ).rejects.toThrow();
    expect((await geschaeft.ladeBereiche()).bereiche).toHaveLength(4);
  });

  it("wertet den Altbestand je Jahr aus: Regeln, Zuordnung von Hand, mehrere Kategorien, Stornos bleiben draußen", async () => {
    await geschaeft.speichereBereichsliste(actor, liste);
    await beleg({ direction: "einnahme", number: "RE1", date: "2024-03-01", net: 1_000_00, contact: "Stadttheater Musterstadt" });
    await beleg({ direction: "einnahme", number: "RE2", date: "2024-04-01", net: 500_00, contact: "Verein", items: ["Bühnenbild malen"] });
    await beleg({
      direction: "einnahme",
      type: "salesinvoice",
      number: "SHOP1001",
      date: "2025-01-05",
      net: 40_00,
      categories: [{ name: "Einnahmen", net: 40_00 }],
    });
    await beleg({ direction: "einnahme", number: "RE3", date: "2025-02-01", net: 999_00, contact: "Theater", status: "voided" });
    const gemischt = await beleg({
      direction: "ausgabe",
      type: "purchaseinvoice",
      date: "2025-03-01",
      net: 150_00,
      contact: "Baumarkt",
      categories: [
        { name: "Material/Waren", net: 100_00 },
        { name: "Kraftstoff/Ladestrom", net: 50_00 },
      ],
    });
    const unklar = await beleg({
      direction: "ausgabe",
      type: "purchaseinvoice",
      date: "2025-06-01",
      net: 70_00,
      contact: "Unbekannt",
      categories: [{ name: "Sonstiges", net: 70_00 }],
    });

    const u = await geschaeft.geschaeftUebersicht();
    expect(u.jahre).toEqual([2024, 2025]);
    const zeile = (name: string) => u.zeilen.find((z) => z.bereich.name === name)!;
    expect(zeile("Auftragsarbeit").jeJahr[2024]).toEqual({ einnahmen: 1_500_00, ausgaben: 0, ergebnis: 1_500_00, posten: 2 });
    expect(zeile("Auftragsarbeit").jeJahr[2025]).toBeUndefined(); // der Storno zählt nicht
    expect(zeile("Online-Shop").gesamt.einnahmen).toBe(40_00);
    expect(zeile("Ware und Material").jeJahr[2025]!.ausgaben).toBe(100_00);
    expect(zeile("Fahrzeug").jeJahr[2025]!.ausgaben).toBe(50_00);
    expect(zeile("Auftragsarbeit").regeln).toBe(2);
    expect(u.offenGesamt).toEqual({ einnahmen: 0, ausgaben: 70_00, ergebnis: -70_00, posten: 1 });
    expect(u.zweige.eigenes[2025]).toEqual({ einnahmen: 40_00, ausgaben: 100_00, ergebnis: -60_00, posten: 2 });
    expect(u.gesamt[2025]!.ergebnis).toBe(40_00 - 100_00 - 50_00 - 70_00);
    expect(u.quellen).toEqual({ hand: 0, regel: 5, offen: 1 });

    // Von Hand: der unklare Beleg gehört zum Fahrzeug, der gemischte ganz zur Ware
    const fahrzeug = zeile("Fahrzeug").bereich.id;
    const ware = zeile("Ware und Material").bereich.id;
    await geschaeft.ordneBelegZu(actor, unklar, fahrzeug);
    await geschaeft.ordneBelegZu(actor, gemischt, fahrzeug);
    await geschaeft.ordneBelegZu(actor, gemischt, ware); // zweite Zuordnung ersetzt die erste
    const danach = await geschaeft.geschaeftUebersicht();
    expect(danach.offenGesamt.posten).toBe(0);
    expect(danach.zeilen.find((z) => z.bereich.id === ware)!.jeJahr[2025]!.ausgaben).toBe(150_00);
    expect(danach.zeilen.find((z) => z.bereich.id === fahrzeug)!.jeJahr[2025]!.ausgaben).toBe(70_00);
    expect(danach.quellen).toEqual({ hand: 3, regel: 3, offen: 0 });

    const liste2025 = await geschaeft.geschaeftPosten({ bereichId: ware, jahr: 2025 });
    expect(liste2025.posten.map((p) => [p.kategorie, p.netto, p.quelle])).toEqual([
      ["Material/Waren", 100_00, "hand"],
      ["Kraftstoff/Ladestrom", 50_00, "hand"],
    ]);
    expect(liste2025.summe.ausgaben).toBe(150_00);

    // Aufheben: die Regeln gelten wieder
    await geschaeft.ordneBelegZu(actor, unklar, null);
    expect((await geschaeft.geschaeftPosten({ bereichId: null })).posten.map((p) => p.belegId)).toEqual([unklar]);
    await expect(geschaeft.ordneBelegZu(actor, crypto.randomUUID(), fahrzeug)).rejects.toThrow(/Beleg nicht gefunden/);
    await expect(geschaeft.ordneBelegZu(actor, unklar, crypto.randomUUID())).rejects.toThrow(/Bereich nicht gefunden/);
  });

  it("nennt die größten Kunden je Zweig und rechnet laufende Kosten über die letzten zwölf vollen Monate", async () => {
    await geschaeft.speichereBereichsliste(actor, {
      bereiche: [
        ...liste.bereiche,
        { name: "Abos", zweig: "gemeinsam", laufend: true, regeln: [{ feld: "kategorie", muster: "Lizenzen", richtung: "ausgabe" }] },
      ],
    });
    expect((await geschaeft.exportiereBereichsliste()).bereiche.map((b) => b.laufend)).toEqual([undefined, undefined, undefined, undefined, true]);
    await beleg({ direction: "einnahme", number: "RE1", date: "2025-03-01", net: 1_000_00, contact: "Theater Nord" });
    await beleg({ direction: "einnahme", number: "RE2", date: "2026-03-01", net: 500_00, contact: "Theater Nord" });
    await beleg({ direction: "einnahme", number: "RE3", date: "2026-04-01", net: 2_000_00, contact: "Theater Süd" });
    await beleg({ direction: "einnahme", type: "salesinvoice", number: "SHOP1", date: "2026-04-02", net: 40_00, contact: "Laden" });
    const abo = (date: string, net: number, contact = "Zeichenprogramm") =>
      beleg({ direction: "ausgabe", type: "purchaseinvoice", date, net, contact, categories: [{ name: "Lizenzen und Konzessionen", net }] });
    await abo("2025-06-15", 99_00); // vor dem Zeitraum
    await abo("2025-07-15", 10_00);
    await abo("2026-01-15", 10_00);
    await abo("2026-01-20", 4_00, "Wolkenspeicher");
    await abo("2026-06-15", 12_00);
    await abo("2026-07-03", 50_00); // im Monat des jüngsten Belegs: noch kein voller Monat

    const u = await geschaeft.geschaeftUebersicht();
    expect(u.kunden.fremdes).toEqual([
      { kontakt: "Theater Süd", einnahmen: 2_000_00, posten: 1 },
      { kontakt: "Theater Nord", einnahmen: 1_500_00, posten: 2 },
    ]);
    expect(u.kunden.eigenes).toEqual([{ kontakt: "Laden", einnahmen: 40_00, posten: 1 }]);
    const abos = u.zeilen.find((z) => z.bereich.name === "Abos")!.bereich;
    expect(abos.laufend).toBe(true);
    expect(u.fixkosten).toEqual({
      von: "2025-07",
      bis: "2026-06",
      summe: 36_00,
      // Zeichenprogramm: der mittlere der drei Monate; Wolkenspeicher einmal im Jahr: ein Zwölftel
      monatlich: 10_00 + 33,
      posten: [
        { kontakt: "Zeichenprogramm", bereichId: abos.id, summe: 32_00, monate: 3, monatlich: 10_00, quelle: "belege", hinweis: null },
        { kontakt: "Wolkenspeicher", bereichId: abos.id, summe: 4_00, monate: 1, monatlich: 33, quelle: "belege", hinweis: null },
      ],
    });

    // Von Hand: neuer Preis, gekündigt, Zahlung ohne Beleg
    await geschaeft.speichereBereichsliste(actor, {
      ...(await geschaeft.exportiereBereichsliste()),
      laufendVonHand: [
        { name: "zeichenprogramm", monatlichCent: 90_00, hinweis: "neuer Preis" },
        { name: "Wolkenspeicher", monatlichCent: 0 },
        { name: "Überweisung an mich", monatlichCent: 300_00, hinweis: "fest" },
      ],
    });
    expect((await geschaeft.exportiereBereichsliste()).laufendVonHand).toEqual([
      { name: "zeichenprogramm", monatlichCent: 90_00, hinweis: "neuer Preis" },
      { name: "Wolkenspeicher", monatlichCent: 0 },
      { name: "Überweisung an mich", monatlichCent: 300_00, hinweis: "fest" },
    ]);
    const vonHand = (await geschaeft.geschaeftUebersicht()).fixkosten!;
    expect(vonHand.monatlich).toBe(390_00);
    expect(vonHand.summe).toBe(32_00);
    expect(vonHand.posten).toEqual([
      { kontakt: "Überweisung an mich", bereichId: null, summe: 0, monate: 0, monatlich: 300_00, quelle: "hand", hinweis: "fest" },
      { kontakt: "Zeichenprogramm", bereichId: abos.id, summe: 32_00, monate: 3, monatlich: 90_00, quelle: "hand", hinweis: "neuer Preis" },
    ]);
    const [protokoll] = await sql`select count(*)::int as n from audit_log where table_name = 'business_fixed_items' and actor = ${actor}`;
    expect(protokoll!.n).toBe(3);
    await expect(
      geschaeft.speichereBereichsliste(actor, {
        bereiche: [],
        laufendVonHand: [
          { name: "Sprit", monatlichCent: 1 },
          { name: "sprit", monatlichCent: 2 },
        ],
      }),
    ).rejects.toThrow(/„Sprit“ steht doppelt/);
    await expect(geschaeft.speichereBereichsliste(actor, { bereiche: [], laufendVonHand: [{ name: "Sprit", monatlichCent: -1 }] })).rejects.toThrow();

    // Derselbe Name in zwei laufenden Bereichen: der Betrag von Hand zählt nur einmal
    await geschaeft.speichereBereichsliste(actor, {
      bereiche: [
        ...liste.bereiche,
        { name: "Abos", zweig: "gemeinsam", laufend: true, regeln: [{ feld: "kategorie", muster: "Lizenzen", richtung: "ausgabe" }] },
        { name: "Speicher", zweig: "gemeinsam", laufend: true, regeln: [{ feld: "text", muster: "Speicher", richtung: "ausgabe", rang: 10 }] },
      ],
      laufendVonHand: [{ name: "Zeichenprogramm", monatlichCent: 20_00 }],
    });
    await beleg({
      direction: "ausgabe",
      type: "purchaseinvoice",
      date: "2026-02-15",
      net: 5_00,
      contact: "Zeichenprogramm",
      items: ["Speicher"],
      categories: [{ name: "Lizenzen und Konzessionen", net: 5_00 }],
    });
    const zweiBereiche = (await geschaeft.geschaeftUebersicht()).fixkosten!;
    expect(zweiBereiche.posten.filter((p) => p.kontakt === "Zeichenprogramm")).toHaveLength(1);
    expect(zweiBereiche.monatlich).toBe(20_00 + 33);

    // Ohne laufende Bereiche zählen die Posten von Hand allein
    await geschaeft.speichereBereichsliste(actor, { ...liste, laufendVonHand: [{ name: "Überweisung an mich", monatlichCent: 300_00 }] });
    expect((await geschaeft.geschaeftUebersicht()).fixkosten).toMatchObject({ monatlich: 300_00, summe: 0 });

    await geschaeft.speichereBereichsliste(actor, liste);
    expect((await geschaeft.geschaeftUebersicht()).fixkosten).toBeNull();
  });

  it("lässt den archivierten Beleg unverändert", async () => {
    await geschaeft.speichereBereichsliste(actor, liste);
    const id = await beleg({ direction: "ausgabe", type: "purchaseinvoice", date: "2025-06-01", net: 70_00, categories: [{ name: "Sonstiges", net: 70_00 }] });
    const [vorher] = await sql`select md5(v::text) as stand from lexoffice_vouchers v where id = ${id}`;
    await geschaeft.ordneBelegZu(actor, id, (await geschaeft.ladeBereiche()).bereiche[0]!.id);
    const [nachher] = await sql`select md5(v::text) as stand from lexoffice_vouchers v where id = ${id}`;
    expect(nachher!.stand).toBe(vorher!.stand);
  });

  it("speichert den Warenbestand als Ganzes, protokolliert die Änderung und lehnt Doppeltes und Negatives ab", async () => {
    const waren = [
      { name: "Tasche", stueck: 978, einkaufCent: 196, preisCent: 850 },
      { name: "Schirm", stueck: 89, einkaufCent: 441, preisCent: 1360 },
    ];
    expect(await geschaeft.speichereWarenliste(actor, { waren })).toEqual({ waren: 2 });
    const geladen = await geschaeft.ladeWaren();
    expect(geladen.waren).toEqual(waren);
    expect(geladen.stand).not.toBeNull();
    const [protokoll] = await sql`select count(*)::int as n from audit_log where table_name = 'business_stock_items' and actor = ${actor}`;
    expect(protokoll!.n).toBe(2);

    expect(await geschaeft.speichereWarenliste(actor, { waren: [waren[1]!] })).toEqual({ waren: 1 });
    expect((await geschaeft.ladeWaren()).waren).toEqual([waren[1]]);

    await expect(geschaeft.speichereWarenliste(actor, { waren: [waren[0]!, { ...waren[0]!, name: "tasche" }] })).rejects.toThrow(/doppelt/);
    await expect(geschaeft.speichereWarenliste(actor, { waren: [{ ...waren[0]!, stueck: -1 }] })).rejects.toThrow();
    expect((await geschaeft.ladeWaren()).waren).toHaveLength(1);

    expect(await geschaeft.speichereWarenliste(actor, { waren: [] })).toEqual({ waren: 0 });
    expect(await geschaeft.ladeWaren()).toEqual({ waren: [], stand: null });
  });
});
