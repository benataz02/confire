import { useEffect, useState, type ReactNode } from "react";
import { Bar, Button, Dialog } from "@ui5/webcomponents-react";

// An invoice's PDF in the browser's own viewer (its save and print included), in a full-window dialog —
// the apps' PrintActions pattern: fetched, then a blob URL, so the download route's attachment and
// sandbox headers stay as they are. One blob URL at a time, released on close.

export function usePdfPreview(): { open: (invoiceId: string, title: string) => void; busy: boolean; error: string | null; dialog: ReactNode } {
  const [preview, setPreview] = useState<{ url: string; title: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);
  const open = (invoiceId: string, title: string) => {
    setBusy(true);
    setError(null);
    void fetch(`/files/invoices/${invoiceId}.pdf`)
      .then(async (r) => {
        if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { message?: string } | null)?.message ?? `HTTP ${r.status}`);
        const blob = new Blob([await r.arrayBuffer()], { type: "application/pdf" });
        setPreview({ url: URL.createObjectURL(blob), title });
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };
  const close = () => setPreview(null);
  const dialog = (
    <Dialog stretch open={!!preview} headerText={preview?.title ?? ""} onClose={close}
      footer={<Bar design="Footer" endContent={<Button onClick={close}>Close</Button>} />}>
      {preview ? <iframe src={preview.url} title={preview.title} style={{ width: "100%", height: "100%", border: 0 }} /> : null}
    </Dialog>
  );
  return { open, busy, error, dialog };
}
