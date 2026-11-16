import { Document, Image, Page, renderToBuffer, StyleSheet, Text, View } from "@react-pdf/renderer";
import QRCode from "qrcode";
import type { BillingProfileInput, InvoiceLine, IssuerCopy } from "@confire/db";
import { lineBase, madrid, totals } from "./ticketbai/money.ts";

// The printed invoice (spec §5.5 *PDF*): Spanish, A4. Rendered once after Gipuzkoa receives the file and
// stored, so a later change here never alters an invoice already sent. The TBAI identifier and the QR go
// at the bottom, the identifier on one line with the QR under it (Annex V §3, vertical orientation), the
// QR 35 mm (30–40 mm allowed) at error-correction level M.

export type PdfInvoice = {
  kind: "ordinary" | "corrective"; environment: "prep" | "prod"; series: string; number: number | null; issuedAt: Date | null; dueDate: string;
  issuer: IssuerCopy; recipient: BillingProfileInput; lines: InvoiceLine[]; tbaiId: string | null; qrUrl: string | null;
  corrects?: { series: string; number: number; issuedAt: Date; code: string } | null;
  /** The panel's preview of an invoice not yet received (never stored, never sent): watermarked, no QR. */
  preview?: "draft" | "pending";
};

/** The reasons TicketBAI's `Codigo` names (ClaveTipoFacturaType). */
export const CORRECTIVE_REASONS: Record<string, string> = {
  R1: "Error fundado en derecho y Art. 80 Uno, Dos y Seis LIVA",
  R2: "Artículo 80 Tres LIVA (concurso de acreedores)",
  R3: "Artículo 80 Cuatro LIVA (créditos incobrables)",
  R4: "Resto de causas",
  R5: "Facturas simplificadas",
};

const MM = 72 / 25.4;
const eur = new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR", useGrouping: true });
const money = (cents: number) => eur.format(cents / 100);
const day = (iso: string) => iso.split("-").reverse().join("/");
const s = StyleSheet.create({
  page: { padding: 40, paddingBottom: 40 + 35 * MM + 24, fontSize: 9, fontFamily: "Helvetica", color: "#1d2d3e" },
  h1: { fontSize: 18, fontFamily: "Helvetica-Bold", marginBottom: 4 },
  row: { flexDirection: "row" },
  muted: { color: "#556b82" },
  block: { flex: 1, paddingRight: 16 },
  label: { fontSize: 7, color: "#556b82", textTransform: "uppercase", marginBottom: 2 },
  th: { fontFamily: "Helvetica-Bold", borderBottom: "1pt solid #1d2d3e", paddingVertical: 4 },
  td: { borderBottom: "0.5pt solid #d9d9d9", paddingVertical: 4 },
  right: { textAlign: "right" },
  watermark: { position: "absolute", top: 330, left: 90, fontSize: 110, color: "#e5534b", opacity: 0.18, transform: "rotate(-30deg)" },
});

type PartyFields = { legalName: string; nif: string; street: string; postalCode: string; city: string; province: string };
/** One party's block. Empty (a draft previewed before the details exist) reads as what is missing. */
const Party = ({ title, p }: { title: string; p: PartyFields }) => (
  <View style={s.block}>
    <Text style={s.label}>{title}</Text>
    {p.legalName ? (
      <>
        <Text style={{ fontFamily: "Helvetica-Bold" }}>{p.legalName}</Text>
        <Text>NIF {p.nif}</Text>
        <Text>{p.street}</Text>
        <Text>{p.postalCode} {p.city} ({p.province})</Text>
      </>
    ) : <Text style={{ color: "#e5534b" }}>Faltan los datos de facturación</Text>}
  </View>
);

export async function renderInvoicePdf(inv: PdfInvoice): Promise<Buffer> {
  const t = totals(inv.lines);
  const qr = inv.qrUrl && !inv.preview ? await QRCode.toDataURL(inv.qrUrl, { errorCorrectionLevel: "M", margin: 0, width: 400 }) : null;
  const cols = [{ w: "46%" }, { w: "12%", r: true }, { w: "15%", r: true }, { w: "10%", r: true }, { w: "17%", r: true }];
  const cell = (i: number, head = false) => [head ? s.th : s.td, { width: cols[i]!.w }, cols[i]!.r ? s.right : {}];
  const number = inv.number === null ? "(borrador)" : `${inv.series}-${inv.number}`;
  const mark = inv.preview === "draft" ? "BORRADOR" : inv.preview === "pending" ? "SIN RECIBIR" : inv.environment === "prep" ? "PRUEBA" : null;
  return renderToBuffer(
    <Document title={`Factura ${number}`} author={inv.issuer.legalName}>
      <Page size="A4" style={s.page}>
        {mark ? <Text style={[s.watermark, mark.length > 6 ? { fontSize: 72, left: 70, top: 360 } : {}]} fixed>{mark}</Text> : null}
        <View style={[s.row, { justifyContent: "space-between", marginBottom: 24 }]}>
          <View>
            <Text style={s.h1}>{inv.kind === "corrective" ? "Factura rectificativa" : "Factura"} {number}</Text>
            <Text style={s.muted}>Fecha de expedición: {inv.issuedAt ? day(madrid(inv.issuedAt).iso) : "al emitirla"}</Text>
            <Text style={s.muted}>Vencimiento: {day(inv.dueDate)}</Text>
          </View>
          {inv.environment === "prep" ? <Text style={{ color: "#e5534b", fontFamily: "Helvetica-Bold" }}>FACTURA DE PRUEBA — SIN VALIDEZ</Text> : null}
        </View>
        <View style={[s.row, { marginBottom: 24 }]}>
          <Party title="Emisor" p={inv.issuer} />
          <Party title="Cliente" p={inv.recipient} />
        </View>
        {inv.corrects ? (
          <Text style={{ marginBottom: 12 }}>
            Rectifica la factura {inv.corrects.series}-{inv.corrects.number} de {day(madrid(inv.corrects.issuedAt).iso)} (por diferencias).
            Motivo: {inv.corrects.code} — {CORRECTIVE_REASONS[inv.corrects.code]}.
          </Text>
        ) : null}
        <View style={s.row}>
          {["Descripción", "Cantidad", "Precio", "IVA", "Importe"].map((h, i) => <Text key={h} style={cell(i, true)}>{h}</Text>)}
        </View>
        {inv.lines.map((l, n) => (
          <View key={n} style={s.row} wrap={false}>
            <Text style={cell(0)}>{l.description}</Text>
            <Text style={cell(1)}>{l.quantity.toLocaleString("es-ES", { maximumFractionDigits: 8 })}</Text>
            <Text style={cell(2)}>{money(l.unitPrice)}</Text>
            <Text style={cell(3)}>{l.vatRate} %</Text>
            <Text style={cell(4)}>{money(lineBase(l))}</Text>
          </View>
        ))}
        <View style={{ alignSelf: "flex-end", width: "45%", marginTop: 12 }} wrap={false}>
          {t.byRate.map((r) => (
            <View key={r.rate}>
              <View style={[s.row, { justifyContent: "space-between" }]}><Text>Base imponible ({r.rate} %)</Text><Text>{money(r.base)}</Text></View>
              <View style={[s.row, { justifyContent: "space-between" }]}><Text>IVA {r.rate} %</Text><Text>{money(r.vat)}</Text></View>
            </View>
          ))}
          <View style={[s.row, { justifyContent: "space-between", borderTop: "1pt solid #1d2d3e", marginTop: 4, paddingTop: 4 }]}>
            <Text style={{ fontFamily: "Helvetica-Bold", fontSize: 11 }}>Total</Text>
            <Text style={{ fontFamily: "Helvetica-Bold", fontSize: 11 }}>{money(t.total)}</Text>
          </View>
        </View>
        <View style={{ marginTop: 24 }} wrap={false}>
          <Text style={s.label}>Forma de pago</Text>
          <Text>Transferencia bancaria a {inv.issuer.iban || "[falta el IBAN]"}, antes del {day(inv.dueDate)}.</Text>
          {inv.issuer.paymentTerms ? <Text style={s.muted}>{inv.issuer.paymentTerms}</Text> : null}
        </View>
        <View style={{ position: "absolute", bottom: 40, left: 40, right: 40, alignItems: "center" }} fixed>
          {qr ? (
            <>
              <Text style={{ fontSize: 8, marginBottom: 4 }}>{inv.tbaiId}</Text>
              <Image src={qr} style={{ width: 35 * MM, height: 35 * MM }} />
            </>
          ) : (
            <Text style={[s.muted, { fontSize: 8 }]}>Vista previa: el identificador TicketBAI y el código QR se añaden cuando Gipuzkoa recibe la factura.</Text>
          )}
        </View>
      </Page>
    </Document>,
  );
}
