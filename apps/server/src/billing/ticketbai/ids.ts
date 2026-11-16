import { crc8 } from "./crc8.ts";
import { madrid } from "./money.ts";

// What goes on the printed invoice (spec §3, §8): the TBAI identifier and the QR's URL.

export type TbaiEnv = "prep" | "prod";

/** Gipuzkoa's services (spec §8, resolved 2026-11-16 from barnetik/ticketbai, which files in production). */
export const ENDPOINTS: Record<TbaiEnv, { alta: string; baja: string; qr: string }> = {
  prep: { alta: "https://tbai-z.prep.gipuzkoa.eus/sarrerak/alta", baja: "https://tbai-z.prep.gipuzkoa.eus/sarrerak/baja", qr: "https://tbai.prep.gipuzkoa.eus/qr/" },
  prod: { alta: "https://tbai-z.egoitza.gipuzkoa.eus/sarrerak/alta", baja: "https://tbai-z.egoitza.gipuzkoa.eus/sarrerak/baja", qr: "https://tbai.egoitza.gipuzkoa.eus/qr/" },
};

/** `TBAI-<NIF>-<ddmmyy>-<13 signature chars>-<CRC-8 of all before it>`; the date is the issue date. */
export function tbaiId(nif: string, issued: Date, signatureValue: string): string {
  const code = `TBAI-${nif}-${madrid(issued).ddmmyy}-${signatureValue.slice(0, 13)}-`;
  return code + crc8(code);
}

/** The QR's content: `total` must be ImporteTotalFactura's exact text; `cr` covers everything before it. */
export function qrUrl(env: TbaiEnv, id: string, series: string, number: string, total: string): string {
  const e = encodeURIComponent;
  const url = `${ENDPOINTS[env].qr}?id=${e(id)}&s=${e(series)}&nf=${e(number)}&i=${e(total)}`;
  return `${url}&cr=${crc8(url)}`;
}
