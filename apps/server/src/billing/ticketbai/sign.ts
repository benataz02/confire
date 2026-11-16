import { createHash, createSign, randomUUID } from "node:crypto";
import type { Certificate } from "./certificate.ts";

// XAdES-EPES, enveloped (spec §3, §4 B: our own signer). The document is already canonical (xml.ts), so
// what is left is two SHA-256 digests and one RSA signature. C14N 1.0 *inclusive* is what Gipuzkoa's own
// sample uses; under it a signed subtree renders, on its apex, every namespace in scope there, sorted by
// prefix by code point — so canonical SignedInfo carries the root's `xmlns:T` and `xmlns:ds`, and
// canonical SignedProperties those two plus `xmlns:xades`, though the document writes each only once.
// xmlsec1 verifies the result independently (test/ticketbai.test.ts).
// ponytail: RSA keys only (rsa-sha256). Izenpe's and FNMT's certificates are RSA; an EC one would need
// ecdsa-sha256 here and the r||s signature encoding.

const DS = "http://www.w3.org/2000/09/xmldsig#";
const XADES = "http://uri.etsi.org/01903/v1.3.2#";
const C14N = "http://www.w3.org/TR/2001/REC-xml-c14n-20010315";
const SHA256 = "http://www.w3.org/2001/04/xmlenc#sha256";
export const POLICY_URL = "https://www.gipuzkoa.eus/ticketbai/sinadura";
/** SHA-256 of the policy document served at POLICY_URL (TicketBAI_Política_firma_v_1_2.pdf, 19-02-2026),
 *  computed 2026-11-16. Gipuzkoa's 2024 sample still carries v1.1's hash: a reissued policy changes this. */
export const POLICY_HASH = "4LDJbY5hqHHHX858s9QV1P8yVGzo6H23P/iNRRv+PnQ=";

const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("base64");
const digest = `<ds:DigestMethod Algorithm="${SHA256}"></ds:DigestMethod>`;
/** A dateTime without milliseconds, UTC. */
const xsdTime = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");

/** Signs a file from xml.ts: the signature goes in as the root's last child. */
export function sign(unsigned: string, cert: Certificate, now: Date): { xml: string; signatureValue: string } {
  const root = unsigned.match(/^<T:(\w+) xmlns:T="([^"]+)">/);
  const close = `</T:${root?.[1]}>`;
  if (!root || !unsigned.endsWith(close)) throw new Error("Not a file from xml.ts");
  const inScope = `xmlns:T="${root[2]}" xmlns:ds="${DS}"`;
  const id = randomUUID();
  const sigId = `Signature-${id}`, propsId = `SignedProperties-${id}`, refId = `Reference-${id}`;

  const props = `<xades:SignedProperties Id="${propsId}"><xades:SignedSignatureProperties>`
    + `<xades:SigningTime>${xsdTime(now)}</xades:SigningTime>`
    + `<xades:SigningCertificateV2><xades:Cert><xades:CertDigest>${digest}<ds:DigestValue>${sha(cert.certDer)}</ds:DigestValue></xades:CertDigest></xades:Cert></xades:SigningCertificateV2>`
    + `<xades:SignaturePolicyIdentifier><xades:SignaturePolicyId><xades:SigPolicyId><xades:Identifier>${POLICY_URL}</xades:Identifier></xades:SigPolicyId>`
    + `<xades:SigPolicyHash>${digest}<ds:DigestValue>${POLICY_HASH}</ds:DigestValue></xades:SigPolicyHash>`
    + `<xades:SigPolicyQualifiers><xades:SigPolicyQualifier><xades:SPURI>${POLICY_URL}</xades:SPURI></xades:SigPolicyQualifier></xades:SigPolicyQualifiers>`
    + `</xades:SignaturePolicyId></xades:SignaturePolicyIdentifier></xades:SignedSignatureProperties>`
    + `<xades:SignedDataObjectProperties><xades:DataObjectFormat ObjectReference="#${refId}"><xades:MimeType>text/xml</xades:MimeType></xades:DataObjectFormat></xades:SignedDataObjectProperties>`
    + `</xades:SignedProperties>`;
  const propsC14n = props.replace("<xades:SignedProperties ", `<xades:SignedProperties ${inScope} xmlns:xades="${XADES}" `);

  const signedInfo = (decl: string) => `<ds:SignedInfo${decl}>`
    + `<ds:CanonicalizationMethod Algorithm="${C14N}"></ds:CanonicalizationMethod>`
    + `<ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"></ds:SignatureMethod>`
    + `<ds:Reference Id="${refId}" URI=""><ds:Transforms><ds:Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"></ds:Transform>`
    + `<ds:Transform Algorithm="${C14N}"></ds:Transform></ds:Transforms>${digest}<ds:DigestValue>${sha(unsigned)}</ds:DigestValue></ds:Reference>`
    + `<ds:Reference Type="http://uri.etsi.org/01903#SignedProperties" URI="#${propsId}">${digest}<ds:DigestValue>${sha(propsC14n)}</ds:DigestValue></ds:Reference>`
    + `</ds:SignedInfo>`;
  const signatureValue = createSign("RSA-SHA256").update(signedInfo(` ${inScope}`)).sign(cert.keyPem, "base64");

  const signature = `<ds:Signature xmlns:ds="${DS}" Id="${sigId}">${signedInfo("")}`
    + `<ds:SignatureValue>${signatureValue}</ds:SignatureValue>`
    + `<ds:KeyInfo><ds:X509Data><ds:X509Certificate>${cert.certDer.toString("base64")}</ds:X509Certificate></ds:X509Data></ds:KeyInfo>`
    + `<ds:Object><xades:QualifyingProperties xmlns:xades="${XADES}" Target="#${sigId}">${props}</xades:QualifyingProperties></ds:Object>`
    + `</ds:Signature>`;
  return { xml: unsigned.slice(0, -close.length) + signature + close, signatureValue };
}
