import type { ReactNode } from "react";
import { Body, Button, Column, Container, Head, Heading, Hr, Html, Img, Preview, Row, Section, Text } from "react-email";
import { PreferencesZ } from "@confire/db/preferences";
import type { Lang } from "../i18n/index.ts";

// The one frame every mail is drawn in. Inline styles rather than <Tailwind>: email clients drop
// <style> blocks and `rem`, and inline objects need no CSS compile per render. Tables, not flexbox
// (Row/Column), because Outlook renders with Word.

/** Whose mail this is (spec D20): Confire's own, or a tenant's on its portal. */
export type Brand = {
  name: string;
  /** absolute URL: a mail has no origin to resolve a relative one against */
  logoUrl?: string | null;
  /** button colour; white text on it must reach 4.5:1 */
  accent?: string;
  /** the From address's local part, `<sender>@mail.<domain>`: a tenant's slug; absent = notify */
  sender?: string;
};

// The marketing site's copy (apps/site/public): one https URL every deployment's mail can load, dev's
// included (a localhost logo is a broken image in any webmail).
export const CONFIRE: Brand = { name: "Confire", logoUrl: "https://confire.ai/confire-logo.png", accent: "#5a3cf4" };

/** A client mail's language: its company's SAP language, `BusinessPartners.LanguageCode` →
 *  `UserLanguages.Code`, whose codes are SAP's built-in languages (3 English, 23 Spanish, 25 Spanish
 *  (LA), …). Only English and Spanish are written; a company with no language set reads Spanish (the
 *  portal's own), any other language English. The SPAs also offer Basque, which has no built-in SAP
 *  code, so a Basque UI still sends this mail in English.
 *  ponytail: built-in codes only — a user-defined UserLanguages row (its own Code, pointing at 23
 *  through RelatedSystemLanguage) reads English; resolve it through UserLanguages if one shows up. */
export type MailLang = "en" | "es";
export const mailLang = (languageCode: number | null | undefined): MailLang =>
  languageCode == null || languageCode === 23 || languageCode === 25 ? "es" : "en";
/** The other way, for a new client: the inviter's app language (`LANGUAGES` ids) as an SAP language. */
export const sapLanguage = (appLanguage: string): number => (appLanguage === "es" ? 23 : 3);
/** A staff mail's language: its recipient's saved language (`user.preferences`, the Settings dialog);
 *  `fallback` (English) for one who saved none. */
export const staffLang = (preferences: unknown, fallback: Lang = "en"): Lang => PreferencesZ.safeParse(preferences).data?.language ?? fallback;
/** Dates and amounts in the mail's language. */
export const MAIL_LOCALE: Record<Lang, string> = { en: "en-GB", es: "es-ES", eu: "eu-ES" };

const FOOTER: Record<Lang, { sentWith: string; noReply: string }> = {
  en: { sentWith: "sent with Confire", noReply: "This is an automated message. Replies to this address are not received." },
  es: { sentWith: "enviado con Confire", noReply: "Este es un mensaje automático. No se reciben respuestas en esta dirección." },
  eu: { sentWith: "Confirekin bidalia", noReply: "Mezu automatikoa da hau. Helbide honetara bidalitako erantzunak ez dira jasotzen." },
};

// The brand's palette (packages/brand/brand.css; copied: a mail takes no CSS variables).
const C = { bg: "#f6f6f3", surface: "#ffffff", ink: "#111216", ink2: "#4a4e57", ink3: "#686d77", line: "#e3e3de" };
// SAP Horizon blue for a tenant that set no accent: 4.9:1 against white.
const DEFAULT_ACCENT = "#0a6ed1";
const accentOf = (brand: Brand) => brand.accent ?? DEFAULT_ACCENT;
const font = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

/** The logo, or the name's initial on the accent: a mail client cannot load a plain-http logo (dev's
 *  localhost, a tenant's), and a broken image is worse than none. A td, so Outlook paints it too. */
function Mark({ brand }: { brand: Brand }) {
  if (brand.logoUrl?.startsWith("https://")) {
    return <Img src={brand.logoUrl} alt="" width="32" height="32" style={{ borderRadius: 8, display: "block" }} />;
  }
  return (
    <table role="presentation" cellPadding={0} cellSpacing={0}><tbody><tr>
      <td style={{
        backgroundColor: accentOf(brand), borderRadius: 8, color: "#ffffff", fontFamily: font, fontSize: 16, fontWeight: 700,
        height: 32, lineHeight: "32px", textAlign: "center", width: 32,
      }}>{Array.from(brand.name.trim())[0]?.toUpperCase()}</td>
    </tr></tbody></table>
  );
}

export function Layout({ brand, preview, lang = "en", replyable = false, children }: {
  brand: Brand; preview: string; lang?: Lang;
  /** Reply-To is set (only the demo request's), so the no-reply line would be false */
  replyable?: boolean;
  children: ReactNode;
}) {
  return (
    <Html lang={lang}>
      <Head>
        {/* Light only, as the brand: Apple Mail and Outlook would otherwise invert the accent. */}
        <meta name="color-scheme" content="light only" />
        <meta name="supported-color-schemes" content="light" />
      </Head>
      <Body style={{ backgroundColor: C.bg, fontFamily: font, margin: 0, padding: "40px 12px" }}>
        <Preview>{preview}</Preview>
        <Container style={{ maxWidth: 560 }}>
          <Section style={{ padding: "0 4px 20px" }}>
            <Row>
              <Column style={{ width: 44 }}><Mark brand={brand} /></Column>
              <Column>
                <Text style={{ color: C.ink, fontSize: 17, fontWeight: 650, letterSpacing: "-0.2px", margin: 0 }}>{brand.name}</Text>
              </Column>
            </Row>
          </Section>
          <Section style={{
            backgroundColor: C.surface, border: `1px solid ${C.line}`, borderRadius: 14, padding: "36px 36px 32px",
          }}>
            {/* The accent's one mark above the heading; a td's bgcolor, so Outlook draws it. */}
            <table role="presentation" cellPadding={0} cellSpacing={0}><tbody><tr>
              <td style={{ backgroundColor: accentOf(brand), borderRadius: 2, fontSize: 0, height: 4, lineHeight: "4px", width: 32 }}>&nbsp;</td>
            </tr></tbody></table>
            {children}
          </Section>
          {/* Every mail but the demo request is a no-reply notification: mail.<domain> receives nothing (mailer.ts). */}
          <Text style={{ color: C.ink3, fontSize: 12, lineHeight: "18px", margin: "24px 0 0", textAlign: "center" }}>
            {brand.name === CONFIRE.name ? <b style={{ color: C.ink2 }}>Confire</b> : <><b style={{ color: C.ink2 }}>{brand.name}</b> · {FOOTER[lang].sentWith}</>}
            {replyable ? null : <><br />{FOOTER[lang].noReply}</>}
          </Text>
        </Container>
      </Body>
    </Html>
  );
}

export const H1 = ({ children }: { children: ReactNode }) => (
  <Heading as="h1" style={{ color: C.ink, fontSize: 24, fontWeight: 700, letterSpacing: "-0.4px", lineHeight: "31px", margin: "20px 0 12px" }}>{children}</Heading>
);

export const P = ({ children }: { children: ReactNode }) => (
  <Text style={{ color: C.ink2, fontSize: 15, lineHeight: "24px", margin: "8px 0" }}>{children}</Text>
);

/** Small print under the action: the link spelled out for clients that strip buttons. */
export const Fine = ({ children }: { children: ReactNode }) => (
  <Text style={{ color: C.ink3, fontSize: 13, lineHeight: "20px", margin: "8px 0", overflowWrap: "anywhere", wordBreak: "break-word" }}>{children}</Text>
);

/** Label/value rows on a quiet panel: the facts a mail is about. */
export const Facts = ({ rows }: { rows: [string, ReactNode][] }) => (
  <Section style={{ backgroundColor: C.bg, borderRadius: 10, margin: "16px 0", padding: "6px 20px" }}>
    {rows.map(([k, v], i) => (
      <Row key={k} style={{ borderTop: i ? `1px solid ${C.line}` : undefined }}>
        <Column style={{ color: C.ink3, fontSize: 13, padding: "10px 16px 10px 0", verticalAlign: "top", width: 120 }}>{k}</Column>
        <Column style={{ color: C.ink, fontSize: 14, fontWeight: 500, padding: "10px 0", wordBreak: "break-word" }}>{v}</Column>
      </Row>
    ))}
  </Section>
);

/** The one button, then a hairline: every Action is followed by its link spelled out (Fine). */
export const Action = ({ brand, href, children }: { brand: Brand; href: string; children: ReactNode }) => (
  <Section style={{ margin: "28px 0 0" }}>
    <Button
      href={href}
      style={{
        backgroundColor: accentOf(brand), borderRadius: 999, boxSizing: "border-box",
        color: "#ffffff", fontSize: 15, fontWeight: 600, padding: "13px 26px", textDecoration: "none",
      }}
    >
      {children}
    </Button>
    <Hr style={{ borderColor: C.line, margin: "32px 0 16px" }} />
  </Section>
);
