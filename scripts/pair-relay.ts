/**
 * Dev only (`bun run dev:pair`): pair a real SAP server with the dev server. The box is on another
 * network and has to reach Confire once — for `POST /api/agent/pair`, and to download the exe; after
 * that every call goes from the dev server out through the box's own tunnel. This opens exactly
 * those two routes, which production serves publicly anyway, on 127.0.0.1:3999, behind a Cloudflare
 * quick tunnel for the minutes it takes.
 *
 * The dev server reads the quick tunnel's address off cloudflared's metrics (agent-pairing.ts
 * pairServer) and stamps it into every exe it hands out meanwhile, so the download from Settings —
 * or the URL printed below — pairs through the tunnel with no `--server`. Stop it (Ctrl-C) once the
 * wizard says "Tunnel… ✓ connected". The dev server needs the CF_* env of DEPLOY.md §6, or it pairs
 * the box with a localhost URL it cannot use.
 */
export {}; // a module, for top-level await

const OPEN = new Set(["POST /api/agent/pair", "GET /download/confire-agent.exe"]);
/** cloudflared's metrics, where `/quicktunnel` names the tunnel: agent-pairing.ts QUICK_TUNNEL_METRICS. */
const METRICS = "127.0.0.1:20249";

Bun.serve({
  hostname: "127.0.0.1",
  port: 3999,
  idleTimeout: 120, // provisioning the tunnel takes a few Cloudflare calls
  async fetch(req) {
    const { pathname } = new URL(req.url);
    if (!OPEN.has(`${req.method} ${pathname}`)) return new Response("Not here.\n", { status: 404 });
    console.log(new Date().toISOString(), req.method, pathname);
    return fetch(`http://localhost:3000${pathname}`, {
      method: req.method,
      headers: {
        "Content-Type": req.headers.get("content-type") ?? "application/json",
        // The download stamps the address it came through (agent-pairing.ts pairServer): the tunnel's.
        "X-Forwarded-Host": req.headers.get("host") ?? "",
        "X-Forwarded-Proto": req.headers.get("x-forwarded-proto") || "https",
      },
      body: req.method === "POST" ? await req.text() : undefined,
    });
  },
});

const tunnel = Bun.spawn(["cloudflared", "tunnel", "--no-autoupdate", "--metrics", METRICS, "--url", "http://localhost:3999"], {
  stdout: "ignore",
  stderr: "ignore",
});
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { tunnel.kill(); process.exit(0); });
void tunnel.exited.then((code) => { console.error(`cloudflared exited (${code})`); process.exit(1); });

let host = "";
for (let i = 0; i < 60 && !host; i++) {
  await Bun.sleep(1000);
  host = await fetch(`http://${METRICS}/quicktunnel`).then((r) => r.json() as Promise<{ hostname?: string }>)
    .then((j) => j.hostname ?? "", () => "");
}
if (!host) {
  console.error("The quick tunnel did not come up in 60 s.");
  tunnel.kill();
  process.exit(1);
}
console.log(`Pairing door open: https://${host} (pairing and download only; Ctrl-C closes it)

On the SAP server, download https://${host}/download/confire-agent.exe (or the link in dev Settings)
and run it as administrator: it pairs with this dev server as one more connection.`);
