import { amount, madrid, totals, type Line } from "./money.ts";

// The TicketBAI 1.2 files (schema ticketbaiv1-2-2.xsd / anula_ticketbaiv1-2-2.xsd, element order as
// there). We write every byte, and write it already in C14N form — no declaration, no whitespace between
// elements, `<a></a>` for empty ones, only the root's own namespace declared — so the enveloped
// signature's document digest is the SHA-256 of exactly this string (sign.ts), with no canonicalizer.

export type Party = { nif: string; name: string; postalCode?: string; address?: string };
export type Software = { license: string; developerNif: string; name: string; version: string };
/** The invoice this one chains to: its series, number, issue date (dd-mm-yyyy) and 100 signature chars. */
export type Previous = { series: string; number: string; date: string; signature100: string } | null;
export type CorrectiveCode = "R1" | "R2" | "R3" | "R4" | "R5";

export type AltaInput = {
  issuer: Party; recipient: Party; series: string; number: string; issued: Date; lines: Line[];
  /** By differences (`Tipo` I), naming the invoice it corrects. */
  corrective?: { code: CorrectiveCode; original: { series: string; number: string; date: string } };
  previous: Previous; software: Software;
};
export type AnulacionInput = { issuer: Party; series: string; number: string; date: string; software: Software };

/** C14N text escaping (the attribute values we write are our own constants and ids). */
export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r/g, "&#xD;");
const el = (name: string, ...children: (string | false | null | undefined)[]) => `<${name}>${children.filter(Boolean).join("")}</${name}>`;
const txt = (name: string, value: string) => el(name, esc(value));

const quantity = (q: number) => String(Number(q.toFixed(8)));
const rate = (r: number) => r.toFixed(2);
/** What the description fields take: TextMax250, never blank. */
const max = (s: string, n: number) => s.trim().slice(0, n);

const software = (s: Software) =>
  el("Software", txt("LicenciaTBAI", s.license), el("EntidadDesarrolladora", txt("NIF", s.developerNif)), txt("Nombre", s.name), txt("Version", s.version));
const emitter = (p: Party) => el("Emisor", txt("NIF", p.nif), txt("ApellidosNombreRazonSocial", max(p.name, 120)));

export function altaXml(i: AltaInput): string {
  const when = madrid(i.issued);
  const t = totals(i.lines);
  const r = i.recipient;
  return `<T:TicketBai xmlns:T="urn:ticketbai:emision">${[
    el("Cabecera", txt("IDVersionTBAI", "1.2")),
    el("Sujetos",
      emitter(i.issuer),
      el("Destinatarios", el("IDDestinatario",
        txt("NIF", r.nif), txt("ApellidosNombreRazonSocial", max(r.name, 120)),
        r.postalCode && txt("CodigoPostal", r.postalCode), r.address && txt("Direccion", max(r.address, 250)))),
      txt("VariosDestinatarios", "N"), txt("EmitidaPorTercerosODestinatario", "N")),
    el("Factura",
      el("CabeceraFactura",
        txt("SerieFactura", i.series), txt("NumFactura", i.number),
        txt("FechaExpedicionFactura", when.date), txt("HoraExpedicionFactura", when.time),
        txt("FacturaSimplificada", "N"), txt("FacturaEmitidaSustitucionSimplificada", "N"),
        i.corrective && el("FacturaRectificativa", txt("Codigo", i.corrective.code), txt("Tipo", "I")),
        i.corrective && el("FacturasRectificadasSustituidas", el("IDFacturaRectificadaSustituida",
          txt("SerieFactura", i.corrective.original.series), txt("NumFactura", i.corrective.original.number),
          txt("FechaExpedicionFactura", i.corrective.original.date)))),
      el("DatosFactura",
        txt("DescripcionFactura", max(i.lines.map((l) => l.description.trim()).join("; "), 250)),
        el("DetallesFactura", ...i.lines.map((l, n) => el("IDDetalleFactura",
          txt("DescripcionDetalle", max(l.description, 250)), txt("Cantidad", quantity(l.quantity)),
          txt("ImporteUnitario", amount(l.unitPrice)), txt("ImporteTotal", amount(t.lineTotals[n]!))))),
        txt("ImporteTotalFactura", amount(t.total)),
        // 01: general regime — every tenant is a Spanish company at Spanish VAT (spec §2 non-goals).
        el("Claves", el("IDClave", txt("ClaveRegimenIvaOpTrascendencia", "01")))),
      el("TipoDesglose", el("DesgloseFactura", el("Sujeta", el("NoExenta", el("DetalleNoExenta",
        txt("TipoNoExenta", "S1"),
        el("DesgloseIVA", ...t.byRate.map((b) => el("DetalleIVA",
          txt("BaseImponible", amount(b.base)), txt("TipoImpositivo", rate(b.rate)), txt("CuotaImpuesto", amount(b.vat)),
          txt("OperacionEnRecargoDeEquivalenciaORegimenSimplificado", "N")))))))))),
    el("HuellaTBAI",
      i.previous && el("EncadenamientoFacturaAnterior",
        txt("SerieFacturaAnterior", i.previous.series), txt("NumFacturaAnterior", i.previous.number),
        txt("FechaExpedicionFacturaAnterior", i.previous.date), txt("SignatureValueFirmaFacturaAnterior", i.previous.signature100)),
      software(i.software)),
  ].join("")}</T:TicketBai>`;
}

/** Annulment files are not part of the chain (spec §5.5): no EncadenamientoFacturaAnterior. */
export function anulacionXml(i: AnulacionInput): string {
  return `<T:AnulaTicketBai xmlns:T="urn:ticketbai:anulacion">${[
    el("Cabecera", txt("IDVersionTBAI", "1.2")),
    el("IDFactura", emitter(i.issuer),
      el("CabeceraFactura", txt("SerieFactura", i.series), txt("NumFactura", i.number), txt("FechaExpedicionFactura", i.date))),
    el("HuellaTBAI", software(i.software)),
  ].join("")}</T:AnulaTicketBai>`;
}
