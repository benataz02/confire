import { useEffect, useRef, useState } from "react";
import { Button, FlexBox, Link, Text } from "@ui5/webcomponents-react";
import { authUrl } from "@confire/ui/host.ts";
import { formatLocale } from "@confire/ui/format/format.ts";
import { useI18n } from "../../i18n.ts";

// Install day in Confire (spec 2026-10-21 §3): the download — a plain link, short enough to type on
// the SAP server — and the one-time code its wizard asks for last. Onboarding and Settings → SAP
// agent both show it; each issues the code through its own procedure.

export const DOWNLOAD = authUrl("/download/confire-agent.exe");

/** Whether `code` has expired, looked at again now and then so an expired code says so without a reload. */
export function useExpired(code: { expiresAt: Date } | null) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  return !!code && code.expiresAt.getTime() <= now;
}

export function PairingCode({ code, onNewCode, busy }: {
  code: { code: string; expiresAt: Date } | null;
  onNewCode: () => void;
  busy: boolean;
}) {
  const i18n = useI18n();
  const expired = useExpired(code);
  // The card grows below the button that asked, past the fold on a short screen: show the new code.
  const shown = useRef<HTMLElement>(null);
  useEffect(() => { if (code) shown.current?.scrollIntoView({ block: "center", behavior: "smooth" }); }, [code]);

  return (
    <FlexBox direction="Column" style={{ gap: "0.75rem" }}>
      <Text>{i18n.getText("ADMIN_PAIR_DOWNLOAD")}</Text>
      <Link href={DOWNLOAD} wrappingType="Normal">{DOWNLOAD}</Link>
      <Text style={{ color: "var(--sapContent_LabelColor)" }}>{i18n.getText("ADMIN_PAIR_SMARTSCREEN")}</Text>
      <Text>{i18n.getText("ADMIN_PAIR_CODE")}</Text>
      <FlexBox alignItems="Center" style={{ gap: "1rem", flexWrap: "wrap" }}>
        <code ref={shown} aria-live="polite" style={{
          fontSize: "1.75rem", letterSpacing: "0.15em", fontWeight: 600,
          textDecoration: expired ? "line-through" : undefined, opacity: code ? 1 : 0.4,
        }}>
          {code?.code ?? "····-····"}
        </code>
        <Button icon="refresh" disabled={busy} onClick={onNewCode}>{i18n.getText("ADMIN_PAIR_NEW_CODE")}</Button>
      </FlexBox>
      {code ? (
        <Text>{expired ? i18n.getText("ADMIN_PAIR_EXPIRED")
          : i18n.getText("ADMIN_PAIR_VALID", code.expiresAt.toLocaleTimeString(formatLocale(), { hour: "2-digit", minute: "2-digit" }))}</Text>
      ) : null}
    </FlexBox>
  );
}
