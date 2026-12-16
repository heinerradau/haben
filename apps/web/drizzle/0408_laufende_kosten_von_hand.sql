CREATE TABLE "business_fixed_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"monatlich_cent" integer NOT NULL,
	"hinweis" text,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "business_fixed_items_name_unique" UNIQUE("name")
);
