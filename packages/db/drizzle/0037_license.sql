CREATE TABLE "license" (
	"tenant_id" text PRIMARY KEY NOT NULL,
	"active_since" timestamp with time zone,
	"demo_since" timestamp with time zone,
	"band" text DEFAULT 's' NOT NULL,
	"configurator_since" timestamp with time zone,
	"portal_since" timestamp with time zone,
	"crm_since" timestamp with time zone,
	"ai_ceiling_usd" numeric,
	"configurator_demo_at" timestamp with time zone,
	"portal_demo_at" timestamp with time zone,
	"crm_demo_at" timestamp with time zone,
	"sales" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text
);
--> statement-breakpoint
CREATE TABLE "license_grant" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"band" text DEFAULT 's' NOT NULL,
	"demo" boolean DEFAULT false NOT NULL,
	"configurator" boolean DEFAULT false NOT NULL,
	"portal" boolean DEFAULT false NOT NULL,
	"crm" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text NOT NULL,
	"used_at" timestamp with time zone,
	"tenant_id" text
);
--> statement-breakpoint
ALTER TABLE "license" ADD CONSTRAINT "license_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "license_one_sales" ON "license" USING btree ("sales") WHERE "license"."sales";--> statement-breakpoint
CREATE UNIQUE INDEX "license_grant_open_email" ON "license_grant" USING btree ("email") WHERE "license_grant"."used_at" is null;
--> statement-breakpoint
INSERT INTO "license" ("tenant_id", "band", "demo_since", "updated_at")
SELECT o."id", CASE WHEN c.n <= 5 THEN 's' WHEN c.n <= 15 THEN 'm' ELSE 'l' END, now(), now()
FROM "organization" o
CROSS JOIN LATERAL (SELECT count(*) AS n FROM "member" m
  WHERE m."organization_id" = o."id" AND m."role" NOT IN ('portal_owner','portal_buyer','portal_viewer')) c
ON CONFLICT DO NOTHING;
