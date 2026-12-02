-- Geschäftsbereiche des Forks (heinerradau/haben): Bereiche, Regeln, Zuordnungen von Hand, Klartext-Namen und Warenbestand.
-- Im Fork standen sie als 0204 bis 0210 vor den Migrationen von upstream, die dieselben Nummern tragen und neuer sind.
-- Diese Migration ersetzt sie hinter dem Stand von upstream. Wo die alten schon liefen (Testinstanz), gibt es die Tabellen
-- bereits im selben Endstand: Deshalb legt sie nur an, was fehlt, und bricht an Vorhandenem nicht ab.
CREATE TABLE IF NOT EXISTS "business_area_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"voucher_id" uuid NOT NULL,
	"area_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "business_area_assignments_voucher_id_unique" UNIQUE("voucher_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "business_area_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"area_id" uuid NOT NULL,
	"richtung" text,
	"feld" text NOT NULL,
	"muster" text NOT NULL,
	"rang" integer DEFAULT 0 NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "business_areas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"zweig" text NOT NULL,
	"laufend" boolean DEFAULT false NOT NULL,
	"sortierung" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "business_areas_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "business_contact_names" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"muster" text NOT NULL,
	"name" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "business_stock_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"stueck" integer NOT NULL,
	"einkauf_cent" integer NOT NULL,
	"preis_cent" integer NOT NULL,
	"ladenpreis_cent" integer DEFAULT 0 NOT NULL,
	"verkauft" integer DEFAULT 0 NOT NULL,
	"sortierung" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "business_stock_items_name_unique" UNIQUE("name")
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "business_area_assignments" ADD CONSTRAINT "business_area_assignments_voucher_id_lexoffice_vouchers_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."lexoffice_vouchers"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "business_area_assignments" ADD CONSTRAINT "business_area_assignments_area_id_business_areas_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."business_areas"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "business_area_rules" ADD CONSTRAINT "business_area_rules_area_id_business_areas_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."business_areas"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "business_area_rules_area" ON "business_area_rules" USING btree ("area_id");