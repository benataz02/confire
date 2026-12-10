import { Action, CONFIRE, Fine, H1, Layout, MAIL_LOCALE, P, staffLang, type Brand } from "./mail/layout.tsx";
import { sendMailInBackground } from "./mail/mailer.ts";
import { langOf, type Lang } from "./i18n/index.ts";

// Account mail (spec §12 "fixed", not configurable): verification and password reset, in the
// recipient's language (`staffLang`). One typed props object per template (spec §17), so a future
// designer can list exactly these variables.

type Kind = "verify" | "reset" | "verifyNew" | "approve";
type Copy = { subject: string; preview: string; title: string; body: string; action: string; ignore: string };

const HI: Record<Lang, (name: string) => string> = {
  en: (n) => `Hi ${n},`, es: (n) => `Hola ${n},`, eu: (n) => `Kaixo ${n},`,
};
const OR_LINK: Record<Lang, string> = { en: "Or open this link:", es: "O abra este enlace:", eu: "Edo ireki esteka hau:" };

// Basque takes no inflected brand or address: the brand sits in no sentence, the new address ends one.
const COPY: Record<Lang, Record<Kind, (brand: string, newEmail: string) => Copy>> = {
  en: {
    verify: (b) => ({
      subject: "Verify your email address", preview: `Confirm your email address for ${b}`, title: "Confirm your email address",
      body: `Confirm that this is your email address to finish setting up your ${b} account.`,
      action: "Confirm email address", ignore: "If you didn't create an account, you can ignore this email.",
    }),
    reset: (b) => ({
      subject: "Reset your password", preview: `Reset your ${b} password`, title: "Reset your password",
      body: "Someone asked to reset the password for your account. The link works once, for one hour.",
      action: "Choose a new password", ignore: "If it wasn't you, ignore this email: your password stays as it is.",
    }),
    // The new address's link of an email change (Better Auth sends it through sendVerificationEmail).
    verifyNew: (b) => ({
      subject: "Confirm your new email address", preview: `Confirm your new email address for ${b}`, title: "Confirm your new email address",
      body: `Confirm this address to make it the one you sign in to ${b} with.`,
      action: "Confirm email address", ignore: "If you didn't ask for this, ignore this email: nothing changes.",
    }),
    // To the current address, before anything goes to the new one.
    approve: (b, e) => ({
      subject: "Approve your new email address", preview: `Approve your new email address for ${b}`, title: "Approve your new email address",
      body: `Someone asked to change your ${b} account's email address to ${e}. Approve it, and we'll send a link to that address to confirm it.`,
      action: "Approve the change", ignore: "If it wasn't you, ignore this email: your address stays as it is.",
    }),
  },
  es: {
    verify: (b) => ({
      subject: "Verifique su dirección de correo", preview: `Confirme su dirección de correo para ${b}`, title: "Confirme su dirección de correo",
      body: `Confirme que esta es su dirección de correo para terminar de configurar su cuenta de ${b}.`,
      action: "Confirmar dirección de correo", ignore: "Si no ha creado una cuenta, puede ignorar este correo.",
    }),
    reset: (b) => ({
      subject: "Restablezca su contraseña", preview: `Restablezca su contraseña de ${b}`, title: "Restablezca su contraseña",
      body: "Alguien ha solicitado restablecer la contraseña de su cuenta. El enlace funciona una sola vez, durante una hora.",
      action: "Elegir una contraseña nueva", ignore: "Si no ha sido usted, ignore este correo: su contraseña no cambiará.",
    }),
    verifyNew: (b) => ({
      subject: "Confirme su nueva dirección de correo", preview: `Confirme su nueva dirección de correo para ${b}`, title: "Confirme su nueva dirección de correo",
      body: `Confirme esta dirección para que sea con la que inicia sesión en ${b}.`,
      action: "Confirmar dirección de correo", ignore: "Si no lo ha solicitado, ignore este correo: no cambiará nada.",
    }),
    approve: (b, e) => ({
      subject: "Apruebe su nueva dirección de correo", preview: `Apruebe su nueva dirección de correo para ${b}`, title: "Apruebe su nueva dirección de correo",
      body: `Alguien ha solicitado cambiar la dirección de correo de su cuenta de ${b} a ${e}. Apruebe el cambio y enviaremos un enlace a esa dirección para confirmarla.`,
      action: "Aprobar el cambio", ignore: "Si no ha sido usted, ignore este correo: su dirección no cambiará.",
    }),
  },
  eu: {
    verify: () => ({
      subject: "Egiaztatu zure posta helbidea", preview: "Berretsi zure posta helbidea", title: "Berretsi zure posta helbidea",
      body: "Berretsi hau zure posta helbidea dela, kontua prestatzen amaitzeko.",
      action: "Berretsi posta helbidea", ignore: "Konturik sortu ez baduzu, ez ikusi egin mezu honi.",
    }),
    reset: () => ({
      subject: "Berrezarri zure pasahitza", preview: "Berrezarri zure pasahitza", title: "Berrezarri zure pasahitza",
      body: "Norbaitek zure kontuaren pasahitza berrezartzeko eskatu du. Esteka honek behin bakarrik funtzionatzen du, ordubetez.",
      action: "Aukeratu pasahitz berri bat", ignore: "Zu ez bazara izan, ez ikusi egin mezu honi: zure pasahitzak berdin jarraituko du.",
    }),
    verifyNew: () => ({
      subject: "Berretsi zure posta helbide berria", preview: "Berretsi zure posta helbide berria", title: "Berretsi zure posta helbide berria",
      body: "Berretsi helbide hau saioa hasteko helbide bihurtzeko.",
      action: "Berretsi posta helbidea", ignore: "Zuk eskatu ez baduzu, ez ikusi egin mezu honi: ez da ezer aldatuko.",
    }),
    approve: (_, e) => ({
      subject: "Onartu zure posta helbide berria", preview: "Onartu zure posta helbide berria", title: "Onartu zure posta helbide berria",
      body: `Norbaitek zure kontuaren posta helbidea aldatzeko eskatu du. Helbide berria: ${e}. Onartu aldaketa eta helbide horretara esteka bat bidaliko dugu berresteko.`,
      action: "Onartu aldaketa", ignore: "Zu ez bazara izan, ez ikusi egin mezu honi: zure helbideak berdin jarraituko du.",
    }),
  },
};

export type AuthMailProps = { brand: Brand; lang: Lang; kind: Kind; name: string; url: string; newEmail?: string };

const copyOf = (p: AuthMailProps) => COPY[p.lang][p.kind](p.brand.name, p.newEmail ?? "");

export function AccountMail(p: AuthMailProps) {
  const c = copyOf(p);
  return (
    <Layout brand={p.brand} preview={c.preview} lang={p.lang}>
      <H1>{c.title}</H1>
      <P>{HI[p.lang](p.name)}</P>
      <P>{c.body}</P>
      <Action brand={p.brand} href={p.url}>{c.action}</Action>
      <Fine>{OR_LINK[p.lang]} {p.url}</Fine>
      <Fine>{c.ignore}</Fine>
    </Layout>
  );
}

/** An email change's verification token names the new address (`updateTo`); a sign-up's does not. */
const isEmailChange = (token: string): boolean => {
  try {
    return !!JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8")).updateTo;
  } catch {
    return false;
  }
};

type User = { name: string; email: string; preferences?: unknown };

/**
 * The two Better Auth senders, always in Confire's colours: the sign-in host serves every tenant, so
 * there is no supplier to brand them with. Both return at once: a send is never awaited by the
 * endpoint, so the response time of sign-up or reset-request cannot tell anyone whether an address
 * has an account. The language is the person's saved one; a sign-up has none yet, so the browser's.
 */
export function authMail() {
  const send = (p: Omit<AuthMailProps, "brand" | "lang" | "name" | "url">, user: User, url: string, request?: Request) => {
    const props = { ...p, brand: CONFIRE, lang: staffLang(user.preferences, langOf(request?.headers.get("accept-language"))), name: user.name, url };
    sendMailInBackground({ to: user.email, subject: copyOf(props).subject, fromName: CONFIRE.name, body: <AccountMail {...props} /> });
  };
  return {
    sendVerificationEmail: async (d: { user: User; url: string; token: string }, request?: Request) =>
      send({ kind: isEmailChange(d.token) ? "verifyNew" : "verify" }, d.user, d.url, request),
    sendResetPassword: async (d: { user: User; url: string }, request?: Request) => send({ kind: "reset" }, d.user, d.url, request),
    sendChangeEmailConfirmation: async (d: { user: User; newEmail: string; url: string }, request?: Request) =>
      send({ kind: "approve", newEmail: d.newEmail }, d.user, d.url, request),
  };
}

export type StaffInvitationProps = { brand: Brand; lang: Lang; inviterName: string; workspace: string; role: "admin" | "member"; url: string; expiresAt: Date };

const INVITE: Record<Lang, {
  subject: (p: StaffInvitationProps) => string; title: (p: StaffInvitationProps) => string; body: (p: StaffInvitationProps) => string;
  action: string; fine: (until: string) => string;
}> = {
  en: {
    subject: (p) => `Join ${p.workspace} on ${p.brand.name}`, title: (p) => `Join ${p.workspace} on ${p.brand.name}`,
    body: (p) => `${p.inviterName} invited you to work in ${p.workspace}'s ${p.brand.name} workspace as ${p.role === "admin" ? "an admin" : "a member"}.`,
    action: "Accept the invitation",
    fine: (until) => `The invitation is valid until ${until}. If you weren't expecting it, you can ignore this email.`,
  },
  es: {
    subject: (p) => `Únase a ${p.workspace} en ${p.brand.name}`, title: (p) => `Únase a ${p.workspace} en ${p.brand.name}`,
    body: (p) => `${p.inviterName} le ha invitado a trabajar en el espacio de trabajo de ${p.workspace} en ${p.brand.name} como ${p.role === "admin" ? "administrador" : "miembro"}.`,
    action: "Aceptar la invitación",
    fine: (until) => `La invitación es válida hasta el ${until}. Si no la esperaba, puede ignorar este correo.`,
  },
  eu: {
    subject: (p) => `Gonbidapena: ${p.workspace}`, title: (p) => `Sartu ${p.workspace} lan eremuan`,
    body: (p) => `${p.inviterName} pertsonak gonbidatu zaitu ${p.workspace} lan eremuan ${p.role === "admin" ? "administratzaile" : "kide"} gisa lan egitera.`,
    action: "Onartu gonbidapena",
    fine: (until) => `Gonbidapenaren baliozkotasun data: ${until}. Espero ez baduzu, ez ikusi egin mezu honi.`,
  },
};

export const staffInvitationSubject = (p: StaffInvitationProps) => INVITE[p.lang].subject(p);

/** A workspace's owner invites someone onto its staff (staff-invitations.tsx): Confire's mail, in the
 *  invitee's language when they already have an account. */
export function StaffInvitation(p: StaffInvitationProps) {
  const w = INVITE[p.lang];
  const until = p.expiresAt.toLocaleDateString(MAIL_LOCALE[p.lang], { day: "numeric", month: "long", year: "numeric" });
  return (
    <Layout brand={p.brand} preview={w.body(p)} lang={p.lang}>
      <H1>{w.title(p)}</H1>
      <P>{w.body(p)}</P>
      <Action brand={p.brand} href={p.url}>{w.action}</Action>
      <Fine>{OR_LINK[p.lang]} {p.url}</Fine>
      <Fine>{w.fine(until)}</Fine>
    </Layout>
  );
}
