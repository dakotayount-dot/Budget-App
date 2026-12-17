// Sends each person the morning summary as a phone notification.
// Called by pg_cron at 7 AM Eastern (x-cron-key header), or by the app with {test:true} to send one to yourself now.
import webpush from "npm:web-push@3.6.7";
import { admin, caller, cors, json } from "../_shared/plaid.ts";

const TZ = "America/New_York";
const day = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: TZ }); // YYYY-MM-DD
const money = (n: number) => "$" + Math.round(n).toLocaleString("en-US");

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const db = admin();
  try {
    const body = await req.json().catch(() => ({}));
    const key = req.headers.get("x-cron-key");
    let households: string[] = [], onlyUser: string | null = null;
    if (key && (await db.rpc("cron_key_ok", { k: key })).data === true) {
      households = ((await db.from("households").select("id")).data ?? []).map((h) => h.id);
    } else {
      const c = await caller(req, db);
      households = [c.householdId]; onlyUser = c.userId;
      if (!body.test) return json({ error: "Only test sends are allowed from the app" }, 400);
    }

    const pub = (await db.rpc("private_config", { k: "vapid_public" })).data;
    const priv = (await db.rpc("private_config", { k: "vapid_private" })).data;
    webpush.setVapidDetails("https://dakotayount-dot.github.io/Budget-App/", pub, priv);

    const now = new Date(), yday = day(new Date(now.getTime() - 864e5)), month = day(now).slice(0, 7);
    let sent = 0;
    for (const hh of households) {
      const { data: tx } = await db.from("transactions").select("date,merchant,amount,category,kind,account_id").eq("household_id", hh).eq("kind", "spend").gte("date", month + "-01");
      const { data: hidden } = await db.from("accounts").select("id").eq("household_id", hh).eq("hidden", true);
      const hid = new Set((hidden ?? []).map((a) => a.id));
      const spend = (tx ?? []).filter((t) => !hid.has(t.account_id));
      const { data: ytx } = await db.from("transactions").select("merchant,amount,account_id").eq("household_id", hh).eq("kind", "spend").eq("date", yday);
      const y = (ytx ?? []).filter((t) => !hid.has(t.account_id));
      const ytot = y.reduce((a, t) => a + +t.amount, 0);

      // This month's budget: the latest month set on or before now.
      const { data: buds } = await db.from("budgets").select("month,category,amount").eq("household_id", hh).lte("month", month).order("month", { ascending: false });
      const bm = buds?.[0]?.month, B: Record<string, number> = {};
      (buds ?? []).filter((b) => b.month === bm).forEach((b) => (B[b.category] = +b.amount));
      const { data: st } = await db.from("settings").select("alert_pct").eq("household_id", hh).single();
      const s: Record<string, number> = {};
      spend.forEach((t) => (s[t.category] = (s[t.category] ?? 0) + +t.amount));
      const close = Object.keys(B).filter((c) => B[c] > 0 && ((s[c] ?? 0) / B[c]) * 100 >= (st?.alert_pct ?? 90));
      const mtot = spend.reduce((a, t) => a + +t.amount, 0), btot = Object.values(B).reduce((a, b) => a + b, 0);

      const top = y.sort((a, b) => b.amount - a.amount).slice(0, 3).map((t) => `${t.merchant} ${money(+t.amount)}`).join(", ");
      const title = y.length ? `Yesterday: ${money(ytot)} on ${y.length} purchase${y.length > 1 ? "s" : ""}` : "No purchases yesterday";
      const lines = [top, `${money(mtot)} of ${money(btot)} spent this month.`, close.length ? `Near the limit: ${close.join(", ")}.` : ""].filter(Boolean);
      const payload = JSON.stringify({ title, body: lines.join(" "), url: "https://dakotayount-dot.github.io/Budget-App/" });

      const { data: members } = await db.from("members").select("user_id").eq("household_id", hh);
      const ids = (members ?? []).map((m) => m.user_id).filter((u) => !onlyUser || u === onlyUser);
      const { data: subs } = await db.from("push_subscriptions").select("id,endpoint,keys").in("user_id", ids);
      for (const sub of subs ?? []) {
        try { await webpush.sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, payload); sent++; }
        catch (e) { if ([404, 410].includes((e as any).statusCode)) await db.from("push_subscriptions").delete().eq("id", sub.id); }
      }
    }
    return json({ sent });
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
});
