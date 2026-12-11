ALTER TABLE "license" ADD COLUMN "demo_without" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "license_grant" ADD COLUMN "demo_without" text[] DEFAULT '{}' NOT NULL;