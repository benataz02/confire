// What the panel says about an invoice (spec §5.5 *Statuses*): money in EUR, the payment status with
// overdue derived (open and past due), and the TicketBAI state beside it.

export const eur = (cents: number) => new Intl.NumberFormat("en-GB", { style: "currency", currency: "EUR" }).format(cents / 100);
export const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(new Date());
export const numberOf = (i: { series: string; number: number | null }) => (i.number === null ? "Draft" : `${i.series}-${i.number}`);

type Status = { status: string; dueDate: string; tbaiStatus: string | null };
export function statusOf(i: Status): { text: string; state: "None" | "Positive" | "Critical" | "Negative" | "Information" } {
  if (i.status === "draft") return { text: "Draft", state: "None" };
  if (i.status === "paid") return { text: "Paid", state: "Positive" };
  if (i.status === "rectified") return { text: "Corrected", state: "Information" };
  if (i.status === "annulled") return { text: "Annulled", state: "None" };
  return i.dueDate < today() ? { text: "Overdue", state: "Negative" } : { text: "Open", state: "Critical" };
}
export function tbaiOf(i: { tbaiStatus: string | null }): { text: string; state: "None" | "Positive" | "Critical" | "Negative" } {
  if (i.tbaiStatus === "received") return { text: "Received", state: "Positive" };
  if (i.tbaiStatus === "rejected") return { text: "Rejected", state: "Negative" };
  if (i.tbaiStatus === "pending") return { text: "Not received yet", state: "Critical" };
  return { text: "—", state: "None" };
}
