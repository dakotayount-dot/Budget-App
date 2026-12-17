// Shared helpers for the Plaid edge functions.
import { createClient, SupabaseClient } from "npm:@supabase/supabase-js@2.49.4";

const PLAID_ENV = Deno.env.get("PLAID_ENV") ?? "production"; // the free Trial plan uses production
const PLAID_URL = `https://${PLAID_ENV}.plaid.com`;

export const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

export async function plaid(path: string, body: Record<string, unknown>) {
  const res = await fetch(PLAID_URL + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: Deno.env.get("PLAID_CLIENT_ID"),
      secret: Deno.env.get("PLAID_SECRET"),
      ...body,
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`${data.error_code ?? res.status}: ${data.error_message ?? "Plaid error"}`);
  return data;
}

// Service-role client: bypasses row-level security, so only use it after checking who is calling.
export const admin = (): SupabaseClient =>
  createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

// Returns the caller's user id and household, or throws.
export async function caller(req: Request, db: SupabaseClient) {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data, error } = await db.auth.getUser(token);
  if (error || !data.user) throw new Error("Not signed in");
  const { data: m } = await db.from("members").select("household_id").eq("user_id", data.user.id).single();
  if (!m) throw new Error("No household yet");
  return { userId: data.user.id, householdId: m.household_id as string };
}

// Map Plaid's personal finance categories onto the app's categories.
export function categorize(pfc?: { primary?: string; detailed?: string }) {
  const p = pfc?.primary ?? "", d = pfc?.detailed ?? "";
  if (p === "INCOME") return { kind: "income", category: "Income" };
  if (p === "TRANSFER_IN" || p === "TRANSFER_OUT" || p === "LOAN_PAYMENTS") return { kind: "transfer", category: "Transfers" };
  if (d === "FOOD_AND_DRINK_GROCERIES") return { kind: "spend", category: "Groceries" };
  if (p === "FOOD_AND_DRINK") return { kind: "spend", category: "Dining out" };
  if (d === "TRANSPORTATION_GAS") return { kind: "spend", category: "Gas" };
  if (p === "RENT_AND_UTILITIES") return { kind: "spend", category: "Bills & utilities" };
  if (/TV_AND_MOVIES|MUSIC_AND_AUDIO/.test(d)) return { kind: "spend", category: "Subscriptions" };
  if (p === "ENTERTAINMENT") return { kind: "spend", category: "Fun" };
  if (p === "GENERAL_MERCHANDISE" || p === "HOME_IMPROVEMENT") return { kind: "spend", category: "Shopping" };
  return { kind: "spend", category: "Other" };
}

// Pull new balances and transactions for one bank login.
export async function syncItem(db: SupabaseClient, item: { item_id: string; access_token: string; household_id: string; cursor: string | null }) {
  const hh = item.household_id;
  try {
    const { accounts } = await plaid("/accounts/get", { access_token: item.access_token });
    await db.from("accounts").upsert(accounts.map((a: any) => ({
      id: a.account_id, household_id: hh, item_id: item.item_id, name: a.official_name || a.name, mask: a.mask,
      type: a.type, subtype: a.subtype, balance: a.balances.current, credit_limit: a.balances.limit, updated_at: new Date().toISOString(),
    })));

    // Card interest rates, due dates and minimum payments (only if the bank shares them).
    try {
      const { liabilities } = await plaid("/liabilities/get", { access_token: item.access_token });
      for (const c of liabilities?.credit ?? []) {
        const apr = (c.aprs ?? []).find((x: any) => x.apr_type === "purchase_apr")?.apr_percentage;
        await db.from("accounts").update({ apr, due_date: c.next_payment_due_date, min_payment: c.minimum_payment_amount }).eq("id", c.account_id);
      }
    } catch (_) { /* liabilities not available for this bank */ }

    const { data: rules } = await db.from("rules").select("match,category").eq("household_id", hh);
    const ruleFor = (m: string) => rules?.find((r) => m.toLowerCase().includes(r.match.toLowerCase()))?.category;

    let cursor = item.cursor ?? undefined, more = true;
    while (more) {
      const r = await plaid("/transactions/sync", { access_token: item.access_token, cursor, count: 500, options: { include_personal_finance_category: true } });
      const rows = [...r.added, ...r.modified].map((t: any) => {
        const merchant = t.merchant_name || t.name;
        const c = categorize(t.personal_finance_category);
        const rule = c.kind === "spend" ? ruleFor(merchant) : undefined;
        return { id: t.transaction_id, household_id: hh, account_id: t.account_id, date: t.date, merchant, amount: t.amount,
          category: rule ?? c.category, plaid_category: t.personal_finance_category?.detailed, pending: t.pending, kind: c.kind };
      });
      if (rows.length) {
        // Don't overwrite categories a person changed by hand.
        const { data: locked } = await db.from("transactions").select("id").in("id", rows.map((x) => x.id)).eq("category_locked", true);
        const lockedIds = new Set((locked ?? []).map((x) => x.id));
        const fresh = rows.filter((x) => !lockedIds.has(x.id));
        const kept = rows.filter((x) => lockedIds.has(x.id)).map(({ category: _c, ...x }) => x);
        if (fresh.length) await db.from("transactions").upsert(fresh);
        for (const x of kept) await db.from("transactions").update(x).eq("id", x.id);
      }
      if (r.removed.length) await db.from("transactions").delete().in("id", r.removed.map((x: any) => x.transaction_id));
      cursor = r.next_cursor; more = r.has_more;
    }
    await db.from("plaid_items").update({ cursor, last_synced: new Date().toISOString(), error: null }).eq("item_id", item.item_id);
  } catch (e) {
    await db.from("plaid_items").update({ error: String((e as Error).message ?? e) }).eq("item_id", item.item_id);
    throw e;
  }
}
