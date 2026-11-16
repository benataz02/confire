// Gipuzkoa's answer to alta and anulación (spec §3, §8): XML with `Estado`, `ResultadosValidacion[]`,
// `CSV`… Read by element name, whatever the nesting or prefix, since the REST description's examples
// disagree with its own table. `estado: null` = not the expected XML: the request must be repeated.

export type TbaiAnswer = {
  estado: string | null; id?: string; csv?: string; receivedAt?: string;
  messages: { code: string; es: string; eu: string }[];
};

const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&").trim();
const leaf = (xml: string, name: string) => {
  const m = xml.match(new RegExp(`<(?:\\w+:)?${name}>([^<]*)</(?:\\w+:)?${name}>`));
  return m ? unescape(m[1]!) : undefined;
};

export function parseResponse(xml: string): TbaiAnswer {
  const blocks = [...xml.matchAll(/<(?:\w+:)?ResultadosValidacion>([\s\S]*?)<\/(?:\w+:)?ResultadosValidacion>/g)].map((m) => m[1]!);
  const outer = blocks.reduce((s, b) => s.replace(b, ""), xml);
  const estado = leaf(outer, "Estado");
  if (!estado) return { estado: null, messages: [] };
  const opt = (k: "id" | "csv" | "receivedAt", name: string) => { const v = leaf(outer, name); return v ? { [k]: v } : {}; };
  return {
    estado, ...opt("id", "IdentificadorTBAI"), ...opt("csv", "CSV"), ...opt("receivedAt", "FechaRecepcion"),
    messages: blocks.map((b) => ({ code: leaf(b, "Codigo") ?? "", es: leaf(b, "Descripcion") ?? "", eu: leaf(b, "Azalpena") ?? "" })),
  };
}
