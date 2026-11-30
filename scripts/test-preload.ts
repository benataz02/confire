// Loaded before every `bun test` file (bunfig.toml): Bun has read .env by now, the mailer and
// cloudflare.ts have not. Tests never send mail, and never create a real tunnel or DNS name: a dev
// .env that can pair a real agent (CF_API_TOKEN) would otherwise do both from every pairing test.
// Nor do they call a model: the assistant's tests answer through a fake adapter (useTestAdapter).
// Nor reach Microsoft: without the app's secret a document mail goes to documentOutbox (document-mail.ts).
delete process.env.RESEND_API_KEY;
delete process.env.MICROSOFT_CLIENT_SECRET;
delete process.env.CF_API_TOKEN;
delete process.env.ANTHROPIC_API_KEY;
// Nor reach TheirStack (the CRM's prospecting runs; spec 2026-11-23 §5.4).
delete process.env.THEIRSTACK_API_KEY;
// Nor write to dev's database: every run made tenants and users that were never deleted (28k orgs
// by 2026-11). `confire` → `confire_test`, created and schema-synced by `bun run db:test`.
if (process.env.DATABASE_URL) {
  const url = new URL(process.env.DATABASE_URL);
  if (!url.pathname.endsWith("_test")) url.pathname += "_test";
  process.env.DATABASE_URL = url.toString();
}
// Nor reach Gipuzkoa: a test that uploads the fixture certificate would otherwise POST to TicketBAI
// (billing/sender.ts records to tbaiOutbox instead).
process.env.TICKETBAI_SEND = "off";
