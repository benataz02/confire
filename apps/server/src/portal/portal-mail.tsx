import { Action, Fine, H1, Layout, MAIL_LOCALE, P, type Brand, type MailLang } from "../platform/mail/layout.tsx";
import type { Mail } from "../platform/mail/mailer.ts";
import type { Lang } from "../platform/i18n/index.ts";

// Customer portal mail: invitations, and the mail side of a quotation notification (notifications spec
// 2026-10-22; notify.ts decides who gets one). One typed props object per template (spec §17).
// Client mail is in its company's SAP language (`lang`, layout.tsx `mailLang`), worded like the
// portal's own Spanish (usted, "oferta"); staff mail below is in its recipient's own language (`lang`, layout.tsx `staffLang`).

/** What every client mail says around its own copy. */
const CLIENT_UI: Record<MailLang, { orLink: string; openQuotation: string; changed: string }> = {
  en: { orLink: "Or open this link:", openQuotation: "Open the quotation", changed: "What changed in your configuration:" },
  es: { orLink: "O abra este enlace:", openQuotation: "Abrir la oferta", changed: "Cambios en su configuración:" },
};

export type InvitationProps = {
  /** the supplier: its name and logo, the portal's own branding (D20) */
  brand: Brand;
  inviterName: string;
  /** the customer company the invitee joins (the B1 business partner's name); null for a new
   *  client, who tells the supplier about their company first (spec §5.3) */
  companyName: string | null;
  url: string;
  expiresAt: Date;
  lang: MailLang;
};

type InvitationCopy = { subject: string; title: string; lead: string; about: string; action: string; valid: string };

const INVITATION_COPY: Record<MailLang, (p: InvitationProps, until: string) => InvitationCopy> = {
  en: ({ brand, inviterName, companyName }, until) => ({
    subject: `${inviterName} invited you to ${brand.name}'s customer portal`,
    ...(companyName ? {
      title: `Join ${companyName} on ${brand.name}'s portal`,
      lead: `${inviterName} invited you to ${brand.name}'s customer portal, as part of ${companyName}.`,
      action: "Accept the invitation",
    } : {
      title: `Set up your company on ${brand.name}'s portal`,
      lead: `${inviterName} invited you to ${brand.name}'s customer portal. Tell them about your company — name, address and contact — and your account is ready.`,
      action: "Set up your company",
    }),
    about: `There you can request quotes and follow your orders, deliveries and invoices with ${brand.name}.`,
    valid: `The invitation is valid until ${until}. Sign in or create an account with this email address to accept it. If you weren't expecting it, you can ignore this email.`,
  }),
  es: ({ brand, inviterName, companyName }, until) => ({
    subject: `${inviterName} le ha invitado al portal de clientes de ${brand.name}`,
    ...(companyName ? {
      title: `Únase a ${companyName} en el portal de ${brand.name}`,
      lead: `${inviterName} le ha invitado al portal de clientes de ${brand.name}, como parte de ${companyName}.`,
      action: "Aceptar la invitación",
    } : {
      title: `Dé de alta su empresa en el portal de ${brand.name}`,
      lead: `${inviterName} le ha invitado al portal de clientes de ${brand.name}. Facilite los datos de su empresa (nombre, dirección y contacto) y su cuenta quedará lista.`,
      action: "Dar de alta su empresa",
    }),
    about: `Allí puede solicitar ofertas y seguir sus pedidos, entregas y facturas con ${brand.name}.`,
    valid: `La invitación es válida hasta el ${until}. Inicie sesión o cree una cuenta con esta dirección de correo para aceptarla. Si no la esperaba, puede ignorar este correo.`,
  }),
};

const invitationCopy = (p: InvitationProps) =>
  INVITATION_COPY[p.lang](p, p.expiresAt.toLocaleDateString(MAIL_LOCALE[p.lang], { day: "numeric", month: "long", year: "numeric" }));

function PortalInvitation(p: InvitationProps) {
  const c = invitationCopy(p);
  return (
    <Layout brand={p.brand} preview={c.subject} lang={p.lang}>
      <H1>{c.title}</H1>
      <P>{c.lead}</P>
      <P>{c.about}</P>
      <Action brand={p.brand} href={p.url}>{c.action}</Action>
      <Fine>{CLIENT_UI[p.lang].orLink} {p.url}</Fine>
      <Fine>{c.valid}</Fine>
    </Layout>
  );
}

/** The invitation as a Mail, from the supplier's name. The key makes a retried send the original send. */
export const invitationMail = ({ id, to, ...p }: InvitationProps & { id: string; to: string }): Mail => ({
  to,
  subject: invitationCopy(p).subject,
  fromName: p.brand.name,
  sender: p.brand.sender,
  idempotencyKey: `invite/${id}`,
  body: <PortalInvitation {...p} />,
});

/** A quotation as mail names it: its number; a request (no number) by its date (neither has a name). */
export function quotationLabel(docNum: number | null, createdAt: Date, lang: Lang): string {
  if (docNum !== null) return `${{ en: "Quotation", es: "Oferta", eu: "Eskaintza" }[lang]} ${docNum}`;
  const day = createdAt.toLocaleDateString(MAIL_LOCALE[lang], { day: "numeric", month: "long", year: "numeric" });
  return { en: `Request of ${day}`, es: `Solicitud del ${day}`, eu: `Eskaera (${day})` }[lang];
}

/** What staff changed in a round (§7.4), as lines; written with the (re-)quote and listed in its mail —
 *  `revised` sends none of its own. */
const Revision = ({ lines, lang }: { lines: string[]; lang: MailLang }) => lines.length ? (
  <>
    <P>{CLIENT_UI[lang].changed}</P>
    <ul style={{ color: "#41495c", fontSize: 15, lineHeight: "24px", margin: "0 0 8px", paddingLeft: 20 }}>
      {lines.map((l) => <li key={l}>{l}</li>)}
    </ul>
  </>
) : null;

const Note = ({ who, note }: { who: string; note: string | null }) => note
  ? <P><strong>{who}:</strong> “{note}”</P>
  : null;

/** What a staff move means to the customer: given up (`declined`), any other step (`moved`); and what a
 *  document did (`quoted`, `order`…). */
export type ClientEventKind = "moved" | "declined" | "quoted" | "comment" | "file" | "order" | "production" | "delivery" | "invoice";

/** A quotation event a customer hears about: the supplier acted on it. */
export type ClientQuotationProps = {
  brand: Brand;
  kind: ClientEventKind;
  /** `quotationLabel`, in the mail's language */
  quotation: string;
  /** the staff member who acted */
  actorName: string;
  note: string | null;
  revision: string[];
  /** `quoted`: its value, formatted */
  value: string | null;
  fileName: string | null;
  /** `moved`: the step it is on now, in the mail's language */
  stepName?: string;
  /** `order`/`production`/`delivery`/`invoice`: the number of the SAP document that took the quotation a step
   *  on. Nothing is attached: a document mailed goes from the supplier's own mailbox (document-mail spec §5.7). */
  docNum?: number | null;
  url: string;
  lang: MailLang;
};

type ClientCopy = Record<ClientEventKind, (p: ClientQuotationProps) => { subject: string; title: string; lead: string }>;

const CLIENT_COPY_ES: ClientCopy = {
  moved: (p) => ({
    subject: `${p.quotation}: ${p.stepName ?? ""}`, title: `Su oferta está en «${p.stepName ?? ""}»`,
    lead: `${p.actorName}, de ${p.brand.name}, ha pasado ${p.quotation} a «${p.stepName ?? ""}».`,
  }),
  production: (p) => ({
    subject: `${p.quotation} está en producción`, title: "En producción",
    lead: `${p.brand.name} ha lanzado la orden de fabricación ${p.docNum ?? ""} de ${p.quotation}.`,
  }),
  declined: (p) => ({
    subject: `Oferta rechazada: ${p.quotation}`, title: "Oferta rechazada",
    lead: `${p.actorName}, de ${p.brand.name}, ha rechazado ${p.quotation}.`,
  }),
  quoted: (p) => ({
    subject: `${p.quotation} está lista`, title: "Su oferta está lista",
    lead: `${p.brand.name} le ha enviado ${p.quotation}${p.value ? `: ${p.value}` : ""}. Acéptela o pida cambios en el portal.`,
  }),
  comment: (p) => ({
    subject: `${p.actorName} ha comentado en ${p.quotation}`, title: "Nuevo comentario",
    lead: `${p.actorName}, de ${p.brand.name}, ha comentado en ${p.quotation}.`,
  }),
  file: (p) => ({
    subject: `${p.actorName} ha añadido un archivo a ${p.quotation}`, title: "Nuevo archivo",
    lead: `${p.actorName}, de ${p.brand.name}, ha añadido ${p.fileName ?? "un archivo"} a ${p.quotation}.`,
  }),
  order: (p) => ({
    subject: `Pedido ${p.docNum ?? ""} de ${p.quotation}`, title: "Nuevo pedido",
    lead: `${p.brand.name} ha registrado el pedido ${p.docNum ?? ""} de ${p.quotation}. Lo encontrará en la oferta.`,
  }),
  delivery: (p) => ({
    subject: `Entrega ${p.docNum ?? ""} de ${p.quotation}`, title: "Nueva entrega",
    lead: `${p.brand.name} ha emitido el albarán ${p.docNum ?? ""} de ${p.quotation}. Lo encontrará en la oferta.`,
  }),
  invoice: (p) => ({
    subject: `Factura ${p.docNum ?? ""} de ${p.quotation}`, title: "Nueva factura",
    lead: `${p.brand.name} ha emitido la factura ${p.docNum ?? ""} de ${p.quotation}. La encontrará en la oferta.`,
  }),
};

const CLIENT_COPY_EN: ClientCopy = {
  moved: (p) => ({
    subject: `${p.quotation}: ${p.stepName ?? ""}`, title: `Your quotation is ${p.stepName ?? ""}`,
    lead: `${p.actorName} at ${p.brand.name} moved ${p.quotation} to ${p.stepName ?? ""}.`,
  }),
  production: (p) => ({
    subject: `${p.quotation} is in production`, title: "In production",
    lead: `${p.brand.name} started work order ${p.docNum ?? ""} for ${p.quotation}.`,
  }),
  declined: (p) => ({
    subject: `${p.quotation} was declined`, title: "Quotation declined",
    lead: `${p.actorName} at ${p.brand.name} declined ${p.quotation}.`,
  }),
  quoted: (p) => ({
    subject: `${p.quotation} is ready`, title: "Your quotation is ready",
    lead: `${p.brand.name} sent you ${p.quotation}${p.value ? `: ${p.value}` : ""}. Accept it or ask for changes on the portal.`,
  }),
  comment: (p) => ({
    subject: `${p.actorName} commented on ${p.quotation}`, title: "New comment",
    lead: `${p.actorName} at ${p.brand.name} commented on ${p.quotation}.`,
  }),
  file: (p) => ({
    subject: `${p.actorName} added a file to ${p.quotation}`, title: "New file",
    lead: `${p.actorName} at ${p.brand.name} added ${p.fileName ?? "a file"} to ${p.quotation}.`,
  }),
  order: (p) => ({
    subject: `Order ${p.docNum ?? ""} for ${p.quotation}`, title: "New order",
    lead: `${p.brand.name} placed order ${p.docNum ?? ""} for ${p.quotation}. You'll find it on the quotation.`,
  }),
  delivery: (p) => ({
    subject: `Delivery ${p.docNum ?? ""} for ${p.quotation}`, title: "New delivery",
    lead: `${p.brand.name} issued delivery note ${p.docNum ?? ""} for ${p.quotation}. You'll find it on the quotation.`,
  }),
  invoice: (p) => ({
    subject: `Invoice ${p.docNum ?? ""} for ${p.quotation}`, title: "New invoice",
    lead: `${p.brand.name} issued invoice ${p.docNum ?? ""} for ${p.quotation}. You'll find it on the quotation.`,
  }),
};

const CLIENT_COPY: Record<MailLang, ClientCopy> = { en: CLIENT_COPY_EN, es: CLIENT_COPY_ES };

function ClientQuotationMail(p: ClientQuotationProps) {
  const c = CLIENT_COPY[p.lang][p.kind](p);
  const ui = CLIENT_UI[p.lang];
  return (
    <Layout brand={p.brand} preview={c.lead} lang={p.lang}>
      <H1>{c.title}</H1>
      <P>{c.lead}</P>
      <Note who={p.actorName} note={p.note} />
      <Revision lines={p.revision} lang={p.lang} />
      <Action brand={p.brand} href={p.url}>{ui.openQuotation}</Action>
      <Fine>{ui.orLink} {p.url}</Fine>
    </Layout>
  );
}

export const clientQuotationMail = (p: ClientQuotationProps & { to: string }): Mail => ({
  to: p.to, subject: CLIENT_COPY[p.lang][p.kind](p).subject, fromName: p.brand.name, sender: p.brand.sender,
  body: <ClientQuotationMail {...p} />,
});

/** What a customer did, for staff: sent its request (`submitted`), answered a quote (`quote_accepted`,
 *  `quote_declined`), a comment, a file; or a Beas reclamation opened on the quotation's delivery or
 *  invoice. */
export type StaffEventKind = "submitted" | "comment" | "file" | "quote_accepted" | "quote_declined" | "reclamation";

/** A quotation event its sales employee hears about. */
export type StaffQuotationProps = {
  brand: Brand;
  lang: Lang;
  kind: StaffEventKind;
  companyName: string;
  /** `quotationLabel`, in `lang` */
  quotation: string;
  /** the customer who acted */
  actorName: string;
  note: string | null;
  fileName: string | null;
  /** `reclamation`: the reclamation's number */
  docNum?: number | null;
  url: string;
};

type StaffCopy = { subject: string; title: string; lead: string };
// Basque never inflects a name (no "-k" on a customer or company): the lead names its actor as "<name>
// (<company>) bezeroak" and puts the rest in nouns.
const STAFF_COPY: Record<Lang, Record<StaffEventKind, (p: StaffQuotationProps) => StaffCopy>> = {
  en: {
    submitted: (p) => ({
      subject: `New quotation request from ${p.companyName}`, title: "New portal quotation",
      lead: `${p.actorName} (${p.companyName}) sent ${p.quotation}. Review it, then post it to SAP.`,
    }),
    comment: (p) => ({
      subject: `${p.actorName} (${p.companyName}) commented on ${p.quotation}`, title: "New comment",
      lead: `${p.actorName} (${p.companyName}) commented on ${p.quotation}.`,
    }),
    file: (p) => ({
      subject: `${p.actorName} (${p.companyName}) added a file to ${p.quotation}`, title: "New file",
      lead: `${p.actorName} (${p.companyName}) added ${p.fileName ?? "a file"} to ${p.quotation}.`,
    }),
    quote_accepted: (p) => ({
      subject: `${p.companyName} accepted ${p.quotation}`, title: "Quotation accepted",
      lead: `${p.actorName} (${p.companyName}) accepted ${p.quotation}. Create the sales order in SAP.`,
    }),
    quote_declined: (p) => ({
      subject: `${p.companyName} declined ${p.quotation}`, title: "Quotation declined",
      lead: `${p.actorName} (${p.companyName}) declined ${p.quotation}.`,
    }),
    reclamation: (p) => ({
      subject: `Reclamation ${p.docNum ?? ""} on ${p.quotation}`, title: "Reclamation opened",
      lead: `A reclamation${p.docNum ? ` (${p.docNum})` : ""} was opened in Beas on ${p.quotation}${p.companyName ? ` for ${p.companyName}` : ""}.`,
    }),
  },
  es: {
    submitted: (p) => ({
      subject: `Nueva solicitud de oferta de ${p.companyName}`, title: "Nueva solicitud del portal",
      lead: `${p.actorName} (${p.companyName}) ha enviado ${p.quotation}. Revísela y después publíquela en SAP.`,
    }),
    comment: (p) => ({
      subject: `${p.actorName} (${p.companyName}) ha comentado en ${p.quotation}`, title: "Nuevo comentario",
      lead: `${p.actorName} (${p.companyName}) ha comentado en ${p.quotation}.`,
    }),
    file: (p) => ({
      subject: `${p.actorName} (${p.companyName}) ha añadido un archivo a ${p.quotation}`, title: "Nuevo archivo",
      lead: `${p.actorName} (${p.companyName}) ha añadido ${p.fileName ?? "un archivo"} a ${p.quotation}.`,
    }),
    quote_accepted: (p) => ({
      subject: `${p.companyName} ha aceptado ${p.quotation}`, title: "Oferta aceptada",
      lead: `${p.actorName} (${p.companyName}) ha aceptado ${p.quotation}. Cree el pedido de venta en SAP.`,
    }),
    quote_declined: (p) => ({
      subject: `${p.companyName} ha rechazado ${p.quotation}`, title: "Oferta rechazada",
      lead: `${p.actorName} (${p.companyName}) ha rechazado ${p.quotation}.`,
    }),
    reclamation: (p) => ({
      subject: `Reclamación ${p.docNum ?? ""} en ${p.quotation}`, title: "Reclamación abierta",
      lead: `Se ha abierto una reclamación${p.docNum ? ` (${p.docNum})` : ""} en Beas sobre ${p.quotation}${p.companyName ? ` de ${p.companyName}` : ""}.`,
    }),
  },
  eu: {
    submitted: (p) => ({
      subject: `Eskaera berria: ${p.companyName}`, title: "Portaleko eskaera berria",
      lead: `${p.actorName} (${p.companyName}) bezeroak bidali du ${p.quotation}. Berrikusi ezazu eta gero argitaratu SAPen.`,
    }),
    comment: (p) => ({
      subject: `Iruzkin berria: ${p.quotation} (${p.companyName})`, title: "Iruzkin berria",
      lead: `${p.actorName} (${p.companyName}) bezeroak iruzkina utzi du hemen: ${p.quotation}.`,
    }),
    file: (p) => ({
      subject: `Fitxategi berria: ${p.quotation} (${p.companyName})`, title: "Fitxategi berria",
      lead: `${p.actorName} (${p.companyName}) bezeroak ${p.fileName ?? "fitxategi bat"} gehitu du hemen: ${p.quotation}.`,
    }),
    quote_accepted: (p) => ({
      subject: `Eskaintza onartua: ${p.companyName} — ${p.quotation}`, title: "Eskaintza onartu da",
      lead: `${p.actorName} (${p.companyName}) bezeroak onartu du ${p.quotation}. Sortu bezero eskaera SAPen.`,
    }),
    quote_declined: (p) => ({
      subject: `Eskaintza baztertua: ${p.companyName} — ${p.quotation}`, title: "Eskaintza baztertu da",
      lead: `${p.actorName} (${p.companyName}) bezeroak baztertu du ${p.quotation}.`,
    }),
    reclamation: (p) => ({
      subject: `Erreklamazioa ${p.docNum ?? ""} — ${p.quotation}`, title: "Erreklamazioa ireki da",
      lead: `Erreklamazio bat${p.docNum ? ` (${p.docNum})` : ""} ireki da Beasen. Eskaintza: ${p.quotation}${p.companyName ? ` · ${p.companyName}` : ""}.`,
    }),
  },
};

/** The words around a staff mail's own copy: the "or open this link" line and each button. */
const STAFF_UI: Record<Lang, { orLink: string; openQuotation: string; openPartner: string }> = {
  en: { orLink: "Or open this link:", openQuotation: "Open the quotation", openPartner: "Open the business partner" },
  es: { orLink: "O abra este enlace:", openQuotation: "Abrir la oferta", openPartner: "Abrir el socio de negocios" },
  eu: { orLink: "Edo ireki esteka hau:", openQuotation: "Ireki eskaintza", openPartner: "Ireki negozio bazkidea" },
};

function StaffQuotationMail(p: StaffQuotationProps) {
  const c = STAFF_COPY[p.lang][p.kind](p);
  const ui = STAFF_UI[p.lang];
  return (
    <Layout brand={p.brand} preview={c.lead} lang={p.lang}>
      <H1>{c.title}</H1>
      <P>{c.lead}</P>
      <Note who={p.actorName} note={p.note} />
      <Action brand={p.brand} href={p.url}>{ui.openQuotation}</Action>
      <Fine>{ui.orLink} {p.url}</Fine>
    </Layout>
  );
}

export const staffQuotationMail = (p: StaffQuotationProps & { to: string }): Mail => ({
  to: p.to, subject: STAFF_COPY[p.lang][p.kind](p).subject, fromName: p.brand.name,
  body: <StaffQuotationMail {...p} />,
});

/** The inviter's "new client onboarded" (§5.4 step 6): a lead now exists in B1. */
export type ClientOnboardedProps = {
  brand: Brand; lang: Lang; clientName: string; clientEmail: string; cardCode: string; cardName: string; url: string;
};

const ONBOARDED_COPY: Record<Lang, (p: ClientOnboardedProps) => { subject: string; title: string; body: string }> = {
  en: (p) => ({
    subject: `${p.cardName} joined your customer portal (${p.cardCode})`, title: `${p.cardName} is on your customer portal`,
    body: `${p.clientName} (${p.clientEmail}) accepted your invitation and filled in their company's details. SAP now has the lead ${p.cardCode}, and they are its owner on the portal.`,
  }),
  es: (p) => ({
    subject: `${p.cardName} se ha unido a su portal de clientes (${p.cardCode})`, title: `${p.cardName} ya está en su portal de clientes`,
    body: `${p.clientName} (${p.clientEmail}) ha aceptado su invitación y ha rellenado los datos de su empresa. SAP ya tiene el cliente potencial ${p.cardCode}, y esa persona es su propietaria en el portal.`,
  }),
  eu: (p) => ({
    subject: `${p.cardName} zure bezeroen atarira batu da (${p.cardCode})`, title: `${p.cardName} zure bezeroen atarian dago`,
    body: `${p.clientName} (${p.clientEmail}) bezeroak zure gonbidapena onartu du eta bere enpresaren datuak bete ditu. SAPek ${p.cardCode} bezero potentziala dauka orain, eta bera da portaleko jabea.`,
  }),
};

function ClientOnboardedMail(p: ClientOnboardedProps) {
  const c = ONBOARDED_COPY[p.lang](p);
  const ui = STAFF_UI[p.lang];
  return (
    <Layout brand={p.brand} preview={c.title} lang={p.lang}>
      <H1>{c.title}</H1>
      <P>{c.body}</P>
      <Action brand={p.brand} href={p.url}>{ui.openPartner}</Action>
      <Fine>{ui.orLink} {p.url}</Fine>
    </Layout>
  );
}

export const clientOnboardedMail = (p: ClientOnboardedProps & { to: string; invitationId: string }): Mail => ({
  to: p.to, subject: ONBOARDED_COPY[p.lang](p).subject, fromName: p.brand.name,
  idempotencyKey: `onboarded/${p.invitationId}`,
  body: <ClientOnboardedMail {...p} />,
});
