import { CONFIRE, Fine, H1, Layout, P } from "../platform/mail/layout.tsx";

// An invoice to a tenant (admin-panel spec §5.5 *Mail*), the PDF attached. Always Spanish — an exception to
// "staff and account mail stay English": a Spanish invoice to a Spanish company, whatever anyone's language.

export type InvoiceMailProps = { issuerName: string; number: string; total: string; dueDate: string; iban: string; test: boolean };

export function InvoiceMail({ issuerName, number, total, dueDate, iban, test }: InvoiceMailProps) {
  return (
    <Layout brand={CONFIRE} lang="es" preview={`Factura ${number} de ${issuerName}`}>
      <H1>Factura {number}</H1>
      {test ? <P>Esta es una factura de prueba, sin validez fiscal.</P> : null}
      <P>Adjuntamos la factura {number} de {issuerName}, por un total de {total}.</P>
      <P>Puede pagarla por transferencia a la cuenta {iban} antes del {dueDate}.</P>
      <Fine>Este mensaje se envía automáticamente; para cualquier consulta sobre la factura, contacte con {issuerName}.</Fine>
    </Layout>
  );
}
