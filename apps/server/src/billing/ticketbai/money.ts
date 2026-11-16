// Invoice arithmetic (spec §5.5 *Defaults and arithmetic*): integer cents; VAT per rate on the sum of
// that rate's bases, rounded half-up (away from zero, so a corrective's negatives mirror the original's).

export type Line = { description: string; quantity: number; /** cents */ unitPrice: number; /** % */ vatRate: number };

const round = (x: number) => Math.sign(x) * Math.round(Math.abs(x));
/** A line's base in cents. The product is first cut to 6 decimals, so a floating-point 34.4999… (1.15 × 30)
 *  rounds as the 34.5 it is. The PDF prints this same figure. */
export const lineBase = (l: Line) => round(Number((l.quantity * l.unitPrice).toFixed(6)));

/** Cents. `lineTotals` include each line's own VAT (TicketBAI's DetallesFactura ImporteTotal is with tax);
 *  the invoice's VAT is per rate, so their sum may differ from `total` by a cent. */
export function totals(lines: Line[]) {
  const rates = new Map<number, number>();
  for (const l of lines) rates.set(l.vatRate, (rates.get(l.vatRate) ?? 0) + lineBase(l));
  const byRate = [...rates].sort(([a], [b]) => a - b).map(([rate, base]) => ({ rate, base, vat: round((base * rate) / 100) }));
  const base = byRate.reduce((s, r) => s + r.base, 0), vat = byRate.reduce((s, r) => s + r.vat, 0);
  const lineTotals = lines.map((l) => lineBase(l) + round((lineBase(l) * l.vatRate) / 100));
  return { base, vat, total: base + vat, byRate, lineTotals };
}

/** Cents → TicketBAI's `ImporteSgn12.2` text: `121.00`, `-5.00`. */
export const amount = (cents: number) => `${cents < 0 ? "-" : ""}${Math.floor(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;

const fmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

/** A moment as Gipuzkoa reads it: the wall clock in Europe/Madrid. */
export function madrid(d: Date) {
  const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.day}-${p.month}-${p.year}`, time: `${p.hour}:${p.minute}:${p.second}`, ddmmyy: `${p.day}${p.month}${p.year!.slice(2)}`, iso: `${p.year}-${p.month}-${p.day}` };
}
