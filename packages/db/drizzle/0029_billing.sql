CREATE TABLE "billing_issuer" (
	"id" text PRIMARY KEY DEFAULT 'confire' NOT NULL,
	"legal_name" text DEFAULT '' NOT NULL,
	"nif" text DEFAULT '' NOT NULL,
	"street" text DEFAULT '' NOT NULL,
	"postal_code" text DEFAULT '' NOT NULL,
	"city" text DEFAULT '' NOT NULL,
	"province" text DEFAULT '' NOT NULL,
	"iban" text DEFAULT '' NOT NULL,
	"payment_terms" text DEFAULT '' NOT NULL,
	"tbai_license" text DEFAULT '' NOT NULL,
	"developer_nif" text DEFAULT '' NOT NULL,
	"software_name" text DEFAULT 'Confire' NOT NULL,
	"software_version" text DEFAULT '1.0' NOT NULL,
	"p12" text,
	"p12_password" text,
	"cert_subject" text,
	"cert_issuer" text,
	"cert_not_after" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "billing_profile" (
	"tenant_id" text PRIMARY KEY NOT NULL,
	"legal_name" text NOT NULL,
	"nif" text NOT NULL,
	"street" text NOT NULL,
	"postal_code" text NOT NULL,
	"city" text NOT NULL,
	"province" text NOT NULL,
	"email" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text
);
--> statement-breakpoint
CREATE TABLE "invoice" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"environment" text NOT NULL,
	"kind" text DEFAULT 'ordinary' NOT NULL,
	"series" text NOT NULL,
	"number" integer,
	"issued_at" timestamp with time zone,
	"due_date" date NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"paid_at" date,
	"recipient" jsonb,
	"issuer" jsonb,
	"lines" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"base_cents" integer DEFAULT 0 NOT NULL,
	"vat_cents" integer DEFAULT 0 NOT NULL,
	"total_cents" integer DEFAULT 0 NOT NULL,
	"corrects_invoice_id" text,
	"corrective_code" text,
	"previous" jsonb,
	"xml" text,
	"signature_value" text,
	"tbai_id" text,
	"qr_url" text,
	"tbai_status" text,
	"tbai_csv" text,
	"tbai_messages" jsonb,
	"sent_at" timestamp with time zone,
	"annulment_xml" text,
	"annulment_status" text,
	"annulment_messages" jsonb,
	"annulled_at" timestamp with time zone,
	"pdf" "bytea",
	"mailed_at" timestamp with time zone,
	"mail_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text
);
--> statement-breakpoint
CREATE TABLE "invoice_chain" (
	"environment" text PRIMARY KEY NOT NULL,
	"invoice_id" text NOT NULL,
	"series" text NOT NULL,
	"number" text NOT NULL,
	"date" text NOT NULL,
	"signature100" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "billing_profile" ADD CONSTRAINT "billing_profile_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invoice_tenant_idx" ON "invoice" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_number_uq" ON "invoice" USING btree ("environment","series","number");