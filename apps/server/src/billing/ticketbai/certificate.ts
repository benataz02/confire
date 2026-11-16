import forge from "node-forge";

// The issuer's certificate (spec §3): one .p12/.pfx signs the files and authenticates the HTTPS POST.
// node-forge reads PKCS#12 only (Bun's node:crypto cannot); everything after that is node:crypto.

export type Certificate = {
  keyPem: string;
  /** The leaf first, then whatever chain the file carries: what the TLS client presents. */
  certPem: string;
  certDer: Buffer;
  subject: string; issuer: string; notAfter: Date;
};

const dn = (attrs: forge.pki.CertificateField[]) => attrs.map((a) => `${a.shortName ?? a.name ?? a.type}=${a.value}`).join(", ");

/** Throws on a wrong password, a file that is not PKCS#12, or one without an RSA key and its certificate. */
export function readP12(p12: Buffer, password: string): Certificate {
  const file = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(p12.toString("binary")), password);
  const bags = (type: string) => file.getBags({ bagType: type })[type] ?? [];
  const keyBag = [...bags(forge.pki.oids.pkcs8ShroudedKeyBag!), ...bags(forge.pki.oids.keyBag!)].find((b) => b.key);
  const certs = bags(forge.pki.oids.certBag!).flatMap((b) => (b.cert ? [b.cert] : []));
  const key = keyBag?.key as forge.pki.rsa.PrivateKey | undefined;
  if (!key?.n) throw new Error("The file has no RSA private key");
  // The leaf is the certificate whose public key is this key's.
  const leaf = certs.find((c: forge.pki.Certificate) => (c.publicKey as forge.pki.rsa.PublicKey).n?.equals(key.n));
  if (!leaf) throw new Error("The file has no certificate for its key");
  const chain = [leaf, ...certs.filter((c: forge.pki.Certificate) => c !== leaf)];
  return {
    keyPem: forge.pki.privateKeyToPem(key),
    certPem: chain.map((c) => forge.pki.certificateToPem(c)).join(""),
    certDer: Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(leaf)).getBytes(), "binary"),
    subject: dn(leaf.subject.attributes), issuer: dn(leaf.issuer.attributes), notAfter: leaf.validity.notAfter,
  };
}
