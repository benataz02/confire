import { ORPCError } from "@orpc/client";
import { FILE_MAX_MB } from "@confire/ui/files.ts";
import type { useI18n } from "../../i18n.ts";

// Its own module so the reports page can say a refusal without pulling the chat (ChatView) in.
/** A refusal as the chat says it: its own text for a code it knows, else the server's words. */
export function refusalText(i18n: ReturnType<typeof useI18n>, e: unknown): string {
  const code = e instanceof ORPCError ? e.code : (e as { code?: string })?.code;
  const key = `ASSISTANT_ERR_${code}`;
  if (code && i18n.getText(key, String(FILE_MAX_MB)) !== key) return i18n.getText(key, String(FILE_MAX_MB));
  return e instanceof Error ? e.message : i18n.getText("ASSISTANT_FAILED");
}
