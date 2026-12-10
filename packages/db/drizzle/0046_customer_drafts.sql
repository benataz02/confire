-- A customer's draft configuration (portal Configure, before its request's Save links it): its company. Staff never
-- see one; a draft without it is staff's.
ALTER TABLE "configuration" ADD COLUMN "card_code" text;
