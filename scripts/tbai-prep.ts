// The real check of Confire's TicketBAI files (admin-panel spec §5.5 *Signature tests*): signs a sample
// invoice with a real certificate and the pre-production test licence, posts it to Gipuzkoa's
// pre-production alta, prints the answer and exits non-zero on a rejection *or any warning* (008 signature,
// 010 chaining, 012 licence… mean the implementation is wrong). Hand-run only — it is a real POST to
// Gipuzkoa (pre-production: nothing is filed). `--annul` then annuls that same invoice through baja.
//
//   bun scripts/tbai-prep.ts --p12 cert.p12 --password '…' --license TBAIGIPRE00000000123 \
//     --nif B12345674 --name 'Confire S.L.' [--developer-nif B12345674] [--annul]
//
// Each run chains to the last one this machine got received for that NIF (~/.confire-tbai-prep.json),
// numbering series P<year> from 1 — as the panel's own issuing does — so 010 never fires for the script itself.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { postTbai } from "../apps/server/src/billing/sender.ts";
import { readP12 } from "../apps/server/src/billing/ticketbai/certificate.ts";
import { qrUrl, tbaiId } from "../apps/server/src/billing/ticketbai/ids.ts";
import { amount, madrid, totals } from "../apps/server/src/billing/ticketbai/money.ts";
import { parseResponse } from "../apps/server/src/billing/ticketbai/response.ts";
import { sign } from "../apps/server/src/billing/ticketbai/sign.ts";
import { altaXml, anulacionXml, type Previous } from "../apps/server/src/billing/ticketbai/xml.ts";

const { values: a } = parseArgs({
  options: {
    p12: { type: "string" }, password: { type: "string", default: "" }, license: { type: "string" },
    nif: { type: "string" }, name: { type: "string" }, "developer-nif": { type: "string" },
    "recipient-nif": { type: "string", default: "A58818501" }, "recipient-name": { type: "string", default: "Cliente de prueba S.A." },
    annul: { type: "boolean", default: false },
  },
});
if (!a.p12 || !a.license || !a.nif || !a.name) {
  console.error("Usage: bun scripts/tbai-prep.ts --p12 <file> --password <pw> --license <TBAIGIPRE…> --nif <NIF> --name <legal name> [--developer-nif <NIF>] [--annul]");
  process.exit(2);
}
if (process.env.TICKETBAI_SEND === "off") {
  console.error("TICKETBAI_SEND=off: this script exists to reach Gipuzkoa; unset it.");
  process.exit(2);
}

const cert = readP12(readFileSync(a.p12), a.password);
console.log(`Certificate: ${cert.subject} (valid until ${cert.notAfter.toISOString().slice(0, 10)})`);
const chainFile = join(homedir(), ".confire-tbai-prep.json");
const chains: Record<string, { previous: Previous; next: number; year: string }> = existsSync(chainFile) ? JSON.parse(readFileSync(chainFile, "utf8")) : {};
const now = new Date();
const year = madrid(now).iso.slice(0, 4);
const chain = chains[a.nif]?.year === year ? chains[a.nif]! : { previous: chains[a.nif]?.previous ?? null, next: 1, year };
const series = `P${year}`, number = String(chain.next);
const software = { license: a.license, developerNif: a["developer-nif"] ?? a.nif, name: "Confire", version: "1.0" };
const issuer = { nif: a.nif, name: a.name };
const lines = [
  { description: "Prueba Confire — licencia", quantity: 1, unitPrice: 100000, vatRate: 21 },
  { description: "Prueba Confire — horas & soporte <técnico>", quantity: 2.5, unitPrice: 6000, vatRate: 21 },
];

const signed = sign(altaXml({
  issuer, recipient: { nif: a["recipient-nif"]!, name: a["recipient-name"]!, postalCode: "20001", address: "Calle Mayor 1, Donostia (Gipuzkoa)" },
  series, number, issued: now, lines, previous: chain.previous, software,
}), cert, now);
const id = tbaiId(a.nif, now, signed.signatureValue);
console.log(`Invoice ${series}-${number}, ${id}\nQR ${qrUrl("prep", id, series, number, amount(totals(lines).total))}`);

/** The answer, printed: received at all (Gipuzkoa registered it), and with no warning. */
function report(what: string, reply: Awaited<ReturnType<typeof postTbai>>): { received: boolean; clean: boolean } {
  if ("error" in reply) { console.error(`${what}: no answer — ${reply.error}`); return { received: false, clean: false }; }
  const r = parseResponse(reply.body);
  console.log(`${what}: HTTP ${reply.status}, Estado ${r.estado ?? "(not the expected XML)"}${r.csv ? `, CSV ${r.csv}` : ""}`);
  for (const m of r.messages) console.log(`  ${m.code} — ${m.es}`);
  if (r.estado === null) console.log(reply.body.slice(0, 2000));
  return { received: r.estado === "00", clean: r.estado === "00" && r.messages.length === 0 };
}

const alta = report("alta", await postTbai("prep", "alta", signed.xml, cert));
// Received with warnings is still registered: the next run chains to it.
if (alta.received) {
  chains[a.nif] = { previous: { series, number, date: madrid(now).date, signature100: signed.signatureValue.slice(0, 100) }, next: chain.next + 1, year };
  writeFileSync(chainFile, JSON.stringify(chains, null, 2));
}
let annulled = true;
if (alta.received && a.annul) {
  const baja = sign(anulacionXml({ issuer, series, number, date: madrid(now).date, software }), cert, new Date());
  annulled = report("baja", await postTbai("prep", "baja", baja.xml, cert)).clean;
}
process.exit(alta.clean && annulled ? 0 : 1);
