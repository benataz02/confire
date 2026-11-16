import { expect, test } from "bun:test";
import { createHash, createPublicKey, verify } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc8 } from "../src/billing/ticketbai/crc8.ts";
import { ENDPOINTS, qrUrl, tbaiId } from "../src/billing/ticketbai/ids.ts";
import { amount, lineBase, madrid, totals, type Line } from "../src/billing/ticketbai/money.ts";
import { altaXml, anulacionXml, type AltaInput } from "../src/billing/ticketbai/xml.ts";
import { POLICY_HASH, sign } from "../src/billing/ticketbai/sign.ts";
import { readP12 } from "../src/billing/ticketbai/certificate.ts";
import { parseResponse } from "../src/billing/ticketbai/response.ts";

// The pure TicketBAI parts (admin-panel spec §5.5, plan 2026-11-16-admin-panel-phase2 Task 1). The values
// pinned here come from Gipuzkoa's and Araba's documents (spec §8, resolved 2026-11-16).

const FIX = join(import.meta.dir, "fixtures/tbai");
const cert = readP12(readFileSync(join(FIX, "test.p12")), "test");

test("crc8: Annex V's identifier vector", () => {
  expect(crc8("TBAI-00000006Y-251019-btFpwP8dcLGAF-")).toBe("237");
  expect(crc8("")).toBe("000");
});

test("tbaiId: NIF, the issue date in Madrid as ddmmyy, 13 signature chars, CRC", () => {
  // 25-10-2019 00:30 in Madrid is still the 24th in UTC.
  expect(tbaiId("00000006Y", new Date("2019-10-24T22:30:00Z"), "btFpwP8dcLGAFxyz")).toBe("TBAI-00000006Y-251019-btFpwP8dcLGAF-237");
});

test("qrUrl: the environment's base, encoded parameters, cr over everything before it", () => {
  const url = qrUrl("prep", "TBAI-00000006Y-251019-btFpwP8dcLGAF-237", "F2026", "7", "121.00");
  expect(url.startsWith(`${ENDPOINTS.prep.qr}?id=TBAI-00000006Y-251019-btFpwP8dcLGAF-237&s=F2026&nf=7&i=121.00&cr=`)).toBe(true);
  const at = url.indexOf("&cr=");
  expect(url.slice(at + 4)).toBe(crc8(url.slice(0, at)));
  expect(qrUrl("prod", "x", "A B", "1", "1.00")).toContain(`${ENDPOINTS.prod.qr}?id=x&s=A%20B&`);
});

test("totals: VAT per rate on the rate's summed bases, half-up away from zero; line totals include VAT", () => {
  const lines: Line[] = [
    { description: "a", quantity: 4, unitPrice: 2500, vatRate: 21 },
    { description: "b", quantity: 1, unitPrice: 1001, vatRate: 21 },
    { description: "c", quantity: 1, unitPrice: 333, vatRate: 10 },
  ];
  const t = totals(lines);
  expect(t.byRate).toEqual([{ rate: 10, base: 333, vat: 33 }, { rate: 21, base: 11001, vat: 2310 }]);
  expect(t).toMatchObject({ base: 11334, vat: 2343, total: 13677 });
  expect(t.lineTotals[0]).toBe(12100); // Gipuzkoa's sample: 4 × 25 at 21 % → 121.00
  expect(totals([{ description: "h", quantity: 1, unitPrice: 5, vatRate: 10 }]).vat).toBe(1);
  expect(totals([{ description: "h", quantity: -1, unitPrice: 5, vatRate: 10 }]).vat).toBe(-1);
  expect(totals([{ description: "q", quantity: 1.5, unitPrice: 333, vatRate: 21 }]).base).toBe(500);
  expect([amount(12100), amount(-500), amount(7)]).toEqual(["121.00", "-5.00", "0.07"]);
});

test("madrid: the wall clock in Europe/Madrid, across the DST change", () => {
  expect(madrid(new Date("2026-03-29T00:30:00Z"))).toEqual({ date: "29-03-2026", time: "01:30:00", ddmmyy: "290326", iso: "2026-03-29" });
  expect(madrid(new Date("2026-03-29T01:30:00Z")).time).toBe("03:30:00");
  expect(madrid(new Date("2026-12-31T23:30:00Z")).iso).toBe("2027-01-01");
});

const sample = (over: Partial<AltaInput> = {}): AltaInput => ({
  issuer: { nif: "B12345674", name: "Confire S.L." },
  recipient: { nif: "A58818501", name: "Norvia & Söhne <Conveyors> Ñ €", postalCode: "20001", address: "Calle Mayor 1, Donostia (Gipuzkoa)" },
  series: "F2026", number: "1", issued: new Date("2026-11-16T11:07:16Z"),
  lines: [
    { description: "Licencia Confire — noviembre", quantity: 1, unitPrice: 100000, vatRate: 21 },
    { description: "Horas de implantación", quantity: 2.5, unitPrice: 6000, vatRate: 21 },
  ],
  previous: null,
  software: { license: "TBAIGIPRE00000000501", developerNif: "B12345674", name: "Confire", version: "1.0" },
  ...over,
});

const signatureBlock = (xml: string) => xml.slice(xml.indexOf("<ds:Signature"), xml.indexOf("</ds:Signature>") + 15);
const between = (s: string, open: string, close: string) => s.slice(s.indexOf(open), s.indexOf(close) + close.length);
const textOf = (s: string, tag: string) => s.match(new RegExp(`<${tag}>([^<]*)</${tag}>`))![1]!;

test("altaXml: canonical, one line, escaped, the chain and the corrective block where asked", () => {
  const xml = altaXml(sample());
  expect(xml.startsWith('<T:TicketBai xmlns:T="urn:ticketbai:emision"><Cabecera><IDVersionTBAI>1.2</IDVersionTBAI></Cabecera>')).toBe(true);
  expect(xml).toContain("<ApellidosNombreRazonSocial>Norvia &amp; Söhne &lt;Conveyors&gt; Ñ €</ApellidosNombreRazonSocial>");
  expect(xml).toContain("<FechaExpedicionFactura>16-11-2026</FechaExpedicionFactura><HoraExpedicionFactura>12:07:16</HoraExpedicionFactura>");
  expect(xml).toContain("<ImporteTotalFactura>1391.50</ImporteTotalFactura>");
  expect(xml).toContain("<BaseImponible>1150.00</BaseImponible><TipoImpositivo>21.00</TipoImpositivo><CuotaImpuesto>241.50</CuotaImpuesto>");
  expect(xml).not.toContain("EncadenamientoFacturaAnterior");
  expect(xml).not.toMatch(/>\s+</);
  const chained = altaXml(sample({
    number: "2", previous: { series: "F2026", number: "1", date: "16-11-2026", signature100: "x".repeat(100) },
    corrective: { code: "R1", original: { series: "F2026", number: "1", date: "16-11-2026" } },
  }));
  expect(chained).toContain(`<EncadenamientoFacturaAnterior><SerieFacturaAnterior>F2026</SerieFacturaAnterior><NumFacturaAnterior>1</NumFacturaAnterior><FechaExpedicionFacturaAnterior>16-11-2026</FechaExpedicionFacturaAnterior><SignatureValueFirmaFacturaAnterior>${"x".repeat(100)}</SignatureValueFirmaFacturaAnterior></EncadenamientoFacturaAnterior>`);
  expect(chained).toContain("<FacturaRectificativa><Codigo>R1</Codigo><Tipo>I</Tipo></FacturaRectificativa><FacturasRectificadasSustituidas>");
});

test("sign: the document digest, the SignedProperties digest and the RSA signature recompute", () => {
  const unsigned = altaXml(sample());
  const { xml, signatureValue } = sign(unsigned, cert, new Date("2026-11-16T11:07:20Z"));
  const block = signatureBlock(xml);
  expect(xml.replace(block, "")).toBe(unsigned); // enveloped: the signature is the only addition
  const refs = [...block.matchAll(/<ds:Reference ([^>]*)>.*?<ds:DigestValue>([^<]*)<\/ds:DigestValue>/g)];
  const sha = (s: string) => createHash("sha256").update(s).digest("base64");
  expect(refs[0]![2]).toBe(sha(unsigned));
  // Inclusive C14N renders every namespace in scope on a subtree's apex, sorted by prefix.
  const ns = 'xmlns:T="urn:ticketbai:emision" xmlns:ds="http://www.w3.org/2000/09/xmldsig#"';
  const props = between(block, "<xades:SignedProperties", "</xades:SignedProperties>")
    .replace("<xades:SignedProperties ", `<xades:SignedProperties ${ns} xmlns:xades="http://uri.etsi.org/01903/v1.3.2#" `);
  expect(refs[1]![1]).toContain('Type="http://uri.etsi.org/01903#SignedProperties"');
  expect(refs[1]![2]).toBe(sha(props));
  const signedInfo = between(block, "<ds:SignedInfo>", "</ds:SignedInfo>").replace("<ds:SignedInfo>", `<ds:SignedInfo ${ns}>`);
  expect(verify("sha256", Buffer.from(signedInfo), createPublicKey(cert.certPem), Buffer.from(signatureValue, "base64"))).toBe(true);
  expect(textOf(block, "ds:SignatureValue")).toBe(signatureValue);
  expect(block).toContain(`<ds:DigestValue>${POLICY_HASH}</ds:DigestValue>`);
  expect(block).toContain("<xades:SigningTime>2026-11-16T11:07:20Z</xades:SigningTime>");
});

/** Gipuzkoa's own checks, run here when the tools are installed: the 1.2.2 schema and an independent verifier. */
const tmp = mkdtempSync(join(tmpdir(), "tbai-"));
const run = (cmd: string[]) => {
  const p = Bun.spawnSync(cmd, { stderr: "pipe", stdout: "pipe" });
  return { ok: p.exitCode === 0, out: `${p.stdout}${p.stderr}` };
};

test.skipIf(!Bun.which("xmllint"))("the signed alta and anulación files validate against the TicketBAI 1.2.2 schemas", () => {
  const alta = join(tmp, "alta.xml");
  writeFileSync(alta, sign(altaXml(sample({
    previous: { series: "F2026", number: "1", date: "16-11-2026", signature100: "y".repeat(100) },
    corrective: { code: "R2", original: { series: "F2026", number: "1", date: "16-11-2026" } },
  })), cert, new Date()).xml);
  const r1 = run(["xmllint", "--noout", "--nonet", "--schema", join(FIX, "ticketbaiv1-2-2.xsd"), alta]);
  expect(r1.out).toContain("validates");
  const baja = join(tmp, "baja.xml");
  writeFileSync(baja, sign(anulacionXml({
    issuer: sample().issuer, series: "F2026", number: "1", date: "16-11-2026", software: sample().software,
  }), cert, new Date()).xml);
  const r2 = run(["xmllint", "--noout", "--nonet", "--schema", join(FIX, "anula_ticketbaiv1-2-2.xsd"), baja]);
  expect(r2.out).toContain("validates");
});

test.skipIf(!Bun.which("xmlsec1"))("xmlsec1 verifies the signature, special characters included", () => {
  const file = join(tmp, "signed.xml"), pem = join(tmp, "cert.pem");
  writeFileSync(file, sign(altaXml(sample()), cert, new Date()).xml);
  writeFileSync(pem, cert.certPem);
  const r = run(["xmlsec1", "--verify", "--id-attr:Id", "http://uri.etsi.org/01903/v1.3.2#:SignedProperties", "--trusted-pem", pem, file]);
  expect(r.out).toContain("OK");
  expect(r.ok).toBe(true);
  writeFileSync(file, readFileSync(file, "utf8").replace("Horas de implantación", "Horas de implantacion"));
  expect(run(["xmlsec1", "--verify", "--id-attr:Id", "http://uri.etsi.org/01903/v1.3.2#:SignedProperties", "--trusted-pem", pem, file]).ok).toBe(false);
});

test("readP12: the key, the leaf certificate and what the panel shows; a wrong password throws", () => {
  expect(cert.subject).toContain("CN=TicketBAI Test");
  expect(cert.keyPem).toContain("PRIVATE KEY");
  expect(cert.notAfter.getTime()).toBeGreaterThan(Date.now());
  expect(createHash("sha256").update(cert.certDer).digest().length).toBe(32);
  expect(() => readP12(readFileSync(join(FIX, "test.p12")), "wrong")).toThrow();
});

const response = (estado: string, results = "") =>
  `<?xml version="1.0" encoding="UTF-8"?><TicketBaiResponse xmlns="urn:ticketbai:emision"><Salida><IdentificadorTBAI>TBAI-B12345674-161126-abc-123</IdentificadorTBAI><FechaRecepcion>16-11-2026 12:07:21</FechaRecepcion><Estado>${estado}</Estado><Descripcion>Recibido</Descripcion><Azalpena>Jasota</Azalpena>${results}<CSV>CSV123</CSV></Salida></TicketBaiResponse>`;
const result = (code: string, es: string) => `<ResultadosValidacion><Codigo>${code}</Codigo><Descripcion>${es}</Descripcion><Azalpena>eu ${es}</Azalpena></ResultadosValidacion>`;

test("parseResponse: received, received with a warning, rejected, and not XML at all", () => {
  expect(parseResponse(response("00"))).toEqual({
    estado: "00", id: "TBAI-B12345674-161126-abc-123", csv: "CSV123", receivedAt: "16-11-2026 12:07:21", messages: [],
  });
  expect(parseResponse(response("00", result("010", "Error de encadenamiento"))).messages)
    .toEqual([{ code: "010", es: "Error de encadenamiento", eu: "eu Error de encadenamiento" }]);
  const rejected = parseResponse(response("01", result("004", "Fichero no cumple el esquema &amp; más") + result("005", "otro")));
  expect(rejected.estado).toBe("01");
  expect(rejected.messages.map((m) => m.code)).toEqual(["004", "005"]);
  expect(rejected.messages[0]!.es).toBe("Fichero no cumple el esquema & más");
  expect(parseResponse("<html>Bad gateway</html>")).toEqual({ estado: null, messages: [] });
});

test("line bases: half-up away from zero on the true decimal product, one rule for XML, PDF and totals", () => {
  expect(lineBase({ description: "", quantity: 1.15, unitPrice: 30, vatRate: 21 })).toBe(35); // 1.15 × 30 = 34.4999… in floating point
  expect(lineBase({ description: "", quantity: -1.5, unitPrice: 333, vatRate: 21 })).toBe(-500);
  expect(totals([{ description: "", quantity: 1.15, unitPrice: 30, vatRate: 21 }]).base).toBe(35);
});

test.skipIf(!Bun.which("xmlsec1"))("xmlsec1 verifies an anulación signature too", () => {
  const file = join(tmp, "baja-signed.xml"), pem = join(tmp, "cert2.pem");
  writeFileSync(file, sign(anulacionXml({ issuer: { nif: "B12345674", name: "Confire & Cía <S.L.> Ñ" }, series: "F2026", number: "1", date: "16-11-2026", software: sample().software }), cert, new Date()).xml);
  writeFileSync(pem, cert.certPem);
  expect(run(["xmlsec1", "--verify", "--id-attr:Id", "http://uri.etsi.org/01903/v1.3.2#:SignedProperties", "--trusted-pem", pem, file]).ok).toBe(true);
});
