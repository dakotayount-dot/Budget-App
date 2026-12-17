// Creates a Plaid Link token so the app can open Plaid's secure bank sign-in screen.
import { admin, caller, cors, json, plaid } from "../_shared/plaid.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const db = admin();
    const { userId, householdId } = await caller(req, db);
    const { item_id } = await req.json().catch(() => ({}));
    const body: Record<string, unknown> = {
      user: { client_user_id: userId },
      client_name: "Household Budget",
      country_codes: ["US"],
      language: "en",
      webhook: `${Deno.env.get("SUPABASE_URL")}/functions/v1/plaid-sync`,
    };
    if (item_id) {
      // Update mode: fix a bank login that needs you to sign in again.
      const { data } = await db.from("plaid_items").select("access_token").eq("item_id", item_id).eq("household_id", householdId).single();
      if (!data) return json({ error: "Bank not found" }, 404);
      body.access_token = data.access_token;
    } else {
      body.products = ["transactions"];
      body.optional_products = ["liabilities"];
      body.transactions = { days_requested: 730 };
    }
    const r = await plaid("/link/token/create", body);
    return json({ link_token: r.link_token });
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
});
