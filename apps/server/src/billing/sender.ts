import type { Certificate } from "./ticketbai/certificate.ts";
import { ENDPOINTS, type TbaiEnv } from "./ticketbai/ids.ts";

// The one place Confire talks to Gipuzkoa (spec §5.5 *Tests never reach Gipuzkoa*): a POST of a signed
// file, authenticated with the same certificate as a TLS client certificate. A seam like sendMail: with
// TICKETBAI_SEND=off (the test preload sets it) nothing leaves — the POST lands in tbaiOutbox and gets
// fakeTbai's next answer (default: received). Never throws: a network failure is `{ error }`.

export type TbaiReply = { status: number; body: string } | { error: string };

export const tbaiOutbox: { kind: "alta" | "baja"; url: string; xml: string }[] = [];
const RECEIVED = `<TicketBaiResponse><Salida><Estado>00</Estado><Descripcion>Recibido</Descripcion><CSV>FAKE</CSV></Salida></TicketBaiResponse>`;
/** What the fake answers next, in order; empty = received. */
export const fakeTbai: { answers: TbaiReply[] } = { answers: [] };

export async function postTbai(env: TbaiEnv, kind: "alta" | "baja", xml: string, cert: Certificate): Promise<TbaiReply> {
  const url = ENDPOINTS[env][kind];
  if (process.env.TICKETBAI_SEND === "off") {
    tbaiOutbox.push({ kind, url, xml });
    if (tbaiOutbox.length > 50) tbaiOutbox.shift();
    return fakeTbai.answers.shift() ?? { status: 200, body: RECEIVED };
  }
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/xml;charset=UTF-8" },
      body: xml,
      tls: { cert: cert.certPem, key: cert.keyPem },
      signal: AbortSignal.timeout(30_000),
    });
    return { status: res.status, body: await res.text() };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}
