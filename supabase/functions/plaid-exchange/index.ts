// Swaps the one-time token from Plaid Link for a permanent access token, stores it server-side, and runs the first sync.
import { admin, caller, cors, json, plaid, syncItem } from "../_shared/plaid.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const db = admin();
    const { householdId } = await caller(req, db);
    const { public_token, institution } = await req.json();
    const r = await plaid("/item/public_token/exchange", { public_token });
    const item = { item_id: r.item_id, access_token: r.access_token, household_id: householdId, cursor: null };
    const { error } = await db.from("plaid_items").insert({ ...item, institution });
    if (error) throw error;
    await syncItem(db, item);
    return json({ ok: true });
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
});
