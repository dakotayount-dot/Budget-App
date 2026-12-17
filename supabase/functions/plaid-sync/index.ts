// Pulls new transactions. Called three ways:
//  - by the app (signed-in user): syncs that household's banks
//  - by Plaid's webhook when new transactions are ready: syncs that one bank login
//  - by the daily schedule (pg_cron) with the x-cron-key header: syncs every bank login
import { admin, caller, cors, json, syncItem } from "../_shared/plaid.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const db = admin();
  const cols = "item_id,access_token,household_id,cursor";
  try {
    let items: any[] = [];
    const body = await req.clone().json().catch(() => ({}));
    const key = req.headers.get("x-cron-key");
    if (key && (await db.rpc("cron_key_ok", { k: key })).data === true) {
      items = (await db.from("plaid_items").select(cols)).data ?? [];
    } else if (body.webhook_type && body.item_id) {
      if (!["SYNC_UPDATES_AVAILABLE", "DEFAULT_UPDATE", "INITIAL_UPDATE", "HISTORICAL_UPDATE"].includes(body.webhook_code)) return json({ ok: true });
      items = (await db.from("plaid_items").select(cols).eq("item_id", body.item_id)).data ?? [];
    } else {
      const { householdId } = await caller(req, db);
      items = (await db.from("plaid_items").select(cols).eq("household_id", householdId)).data ?? [];
    }
    const errors: string[] = [];
    for (const it of items) await syncItem(db, it).catch((e) => errors.push(e.message));
    return json({ synced: items.length - errors.length, errors });
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
});
