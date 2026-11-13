// Throwaway: does Anthropic accept the chat's whole tool set (the new model/masterdata schemas included)?
import { chat } from "@tanstack/ai";
import { chatTools } from "./src/assistant/tools.ts";
import { INTAKE_MODEL, textAdapter } from "./src/assistant/model.ts";
const tools = chatTools({ headers: new Headers(), tenantId: "x", userId: "x", thread: { id: "x" } as never, meter: {} as never, taint: { client: false } });
console.log("tools", tools.length, tools.map((t) => t.name).filter((n) => n.startsWith("model_") || n.startsWith("masterdata_")).join(","));
let text = "";
try {
  for await (const c of chat({ adapter: textAdapter(INTAKE_MODEL), threadId: "probe", runId: "probe", messages: [{ role: "user", content: "Reply with the single word ok. Call no tool." }], tools, modelOptions: { max_tokens: 20 } } as never) as AsyncIterable<{ type: string; delta?: string; error?: unknown; message?: string }>) {
    if (c.type === "TEXT_MESSAGE_CONTENT" && c.delta) text += c.delta;
    if (c.type === "RUN_ERROR") console.log("RUN_ERROR", JSON.stringify(c).slice(0, 600));
  }
} catch (e) { console.log("THROWN", String(e).slice(0, 600)); }
console.log("text:", JSON.stringify(text));
