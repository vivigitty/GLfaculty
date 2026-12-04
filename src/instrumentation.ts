/** Runs once when the server starts (i.e. after every deploy): applies developer ticket updates shipped with the code. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { syncTicketUpdates } = await import("./server/services/tickets");
  try {
    const r = await syncTicketUpdates();
    if (r.applied.length) console.log(`[tickets] applied updates: ${r.applied.join(", ")}`);
  } catch (e) {
    console.error("[tickets] startup sync failed", e);
  }
}
