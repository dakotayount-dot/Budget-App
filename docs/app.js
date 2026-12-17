import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { SUPABASE_URL, SUPABASE_KEY } from "./config.js";

const sb = createClient(SUPABASE_URL, SUPABASE_KEY);
const root = document.getElementById("root");
const $ = (i) => document.getElementById(i);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const $$ = (n) => (n < 0 ? "−" : "") + "$" + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const $0 = (n) => (n < 0 ? "−" : "") + "$" + Math.round(Math.abs(n)).toLocaleString("en-US");
const num = (v) => Math.max(0, parseFloat(String(v).replace(/[^0-9.]/g, "")) || 0);
const toast = (msg) => { const t = document.createElement("div"); t.className = "toast"; t.textContent = msg; document.body.append(t); setTimeout(() => t.remove(), 3200); };

const CATS = ["Groceries", "Dining out", "Gas", "Shopping", "Bills & utilities", "Subscriptions", "Kids & family", "Fun", "Other"];
const COL = ["#34e0a1", "#ff8a3d", "#ffd23f", "#3d7bff", "#22d3ee", "#b07cff", "#ff6fae", "#ff5468", "#8b92a5"];
const col = (c) => COL[CATS.indexOf(c)] ?? "#8b92a5";
const dot = (c) => `<span class="dot" style="background:${col(c)}">${esc(c[0])}</span>`;

// Dates are local, never UTC.
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const parse = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d || 1); };
const TODAY = ymd(new Date()), NOW = TODAY.slice(0, 7);
const YDAY = ymd(new Date(Date.now() - 864e5));
const shift = (k, n) => { const d = parse(k); d.setMonth(d.getMonth() + n); return ymd(d).slice(0, 7); };
const mName = (k) => parse(k).toLocaleDateString("en-US", { month: "long", year: "numeric" });
const mShort = (k) => parse(k).toLocaleDateString("en-US", { month: "long" });
const fmtD = (d) => parse(d).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });
const kind = (k) => (k === NOW ? "now" : k < NOW ? "past" : "future");
const DEFAULT_BUDGET = { "Groceries": 650, "Dining out": 180, "Gas": 220, "Shopping": 250, "Bills & utilities": 420, "Subscriptions": 45, "Kids & family": 120, "Fun": 100, "Other": 100 };

let me = null;          // auth user
let D = null;           // household data
const U = (() => { try { return JSON.parse(localStorage.getItem("ui") || "{}"); } catch { return {}; } })();
Object.assign(U, { tab: U.tab || "spend", mon: NOW, filter: "All", q: "", trend: "All", open: null });
const saveUI = () => { try { localStorage.setItem("ui", JSON.stringify({ tab: U.tab })); } catch {} };

/* ---------- data ---------- */
async function load() {
  const since = shift(NOW, -13) + "-01";
  const q = (p) => p.then((r) => { if (r.error) throw r.error; return r.data; });
  const [members, hh, accounts, tx, budgets, rules, goals, settings, banks, nw] = await Promise.all([
    q(sb.from("members").select("*")),
    q(sb.from("households").select("*").single()),
    q(sb.from("accounts").select("*").order("name")),
    q(sb.from("transactions").select("*").gte("date", since).order("date", { ascending: false }).limit(5000)),
    q(sb.from("budgets").select("*")),
    q(sb.from("rules").select("*").order("match")),
    q(sb.from("goals").select("*").order("created_at")),
    q(sb.from("settings").select("*").single()),
    q(sb.rpc("linked_banks")),
    q(sb.from("net_worth").select("*").order("month")),
  ]);
  const buds = {};
  budgets.forEach((b) => { (buds[b.month] ||= {})[b.category] = +b.amount; });
  D = { members, hh, accounts, tx, buds, rules, goals, settings, banks, nw };
  D.acct = Object.fromEntries(accounts.map((a) => [a.id, a]));
  D.name = Object.fromEntries(members.map((m) => [m.user_id, m.display_name]));
  // Save this month's net worth so the chart builds history over time.
  if (accounts.length) {
    const v = netWorth().value;
    sb.from("net_worth").upsert({ household_id: hh.id, month: NOW, value: v }).then(() => {});
    const i = D.nw.findIndex((x) => x.month === NOW);
    if (i >= 0) D.nw[i].value = v; else D.nw.push({ month: NOW, value: v });
  }
}

const spend = () => D.tx.filter((t) => t.kind === "spend" && !D.acct[t.account_id]?.hidden);
const txOf = (k) => spend().filter((t) => t.date.startsWith(k));
const incOf = (k) => D.tx.filter((t) => t.kind === "income" && t.date.startsWith(k) && !D.acct[t.account_id]?.hidden).reduce((a, t) => a - +t.amount, 0);
const byOf = (t) => { const o = D.acct[t.account_id]?.owner_user; return o ? D.name[o] || "Shared" : "Shared"; };
const sums = (k) => {
  const o = Object.fromEntries(CATS.map((c) => [c, 0]));
  txOf(k).forEach((t) => {
    const a = +t.amount, c = CATS.includes(t.category) ? t.category : "Other";
    if (t.split_category && t.split_pct) { o[c] += a * (1 - t.split_pct / 100); o[t.split_category] = (o[t.split_category] || 0) + a * t.split_pct / 100; }
    else o[c] += a;
  });
  return o;
};
const total = (k) => txOf(k).reduce((a, t) => a + +t.amount, 0);
const months = () => D.tx.length ? D.tx[D.tx.length - 1].date.slice(0, 7) : NOW;
const FIRST = () => { const f = months(); return f < shift(NOW, -12) ? shift(NOW, -12) : f; };
const LAST = shift(NOW, 12);
// A month without its own budget follows the closest earlier month that has one.
const budOf = (k) => { const ks = Object.keys(D.buds).filter((x) => x <= k).sort(); return ks.length ? D.buds[ks[ks.length - 1]] : (Object.values(D.buds)[0] || DEFAULT_BUDGET); };
const prevOwn = (k) => { const ks = Object.keys(D.buds).filter((x) => x < k).sort(); return ks.length ? ks[ks.length - 1] : NOW; };
const own = (k) => !!D.buds[k];
const budTotal = (B) => CATS.reduce((a, c) => a + (+B[c] || 0), 0);

const cards = () => D.accounts.filter((a) => a.type === "credit" && !a.hidden);
const cardBal = (a) => Math.max(0, +a.balance || 0);
function netWorth() {
  const assets = D.accounts.filter((a) => a.type === "depository" || a.type === "investment").filter((a) => !a.hidden);
  const debts = D.accounts.filter((a) => a.type === "credit" || a.type === "loan").filter((a) => !a.hidden);
  const at = assets.reduce((x, a) => x + (+a.balance || 0), 0), dt = debts.reduce((x, a) => x + (+a.balance || 0), 0);
  return { assets, debts, at, dt, value: at - dt };
}

// Recurring charges: same store in at least 2 of the last 3 full months with a similar amount.
function recurring() {
  const ms = [1, 2, 3].map((n) => shift(NOW, -n)), out = [];
  const by = {};
  spend().filter((t) => ms.some((m) => t.date.startsWith(m)) || t.date.startsWith(NOW)).forEach((t) => (by[t.merchant] ||= []).push(t));
  for (const [m, list] of Object.entries(by)) {
    const hit = ms.filter((mm) => list.some((t) => t.date.startsWith(mm)));
    if (hit.length < 2) continue;
    const amts = list.map((t) => +t.amount), avg = amts.reduce((a, b) => a + b, 0) / amts.length;
    if (amts.some((a) => Math.abs(a - avg) > Math.max(5, avg * 0.25))) continue;
    if (list.length > hit.length + 2) continue; // too frequent to be a monthly bill (like groceries)
    const last = list[0];
    out.push({ m, a: +last.amount, avg, day: +last.date.slice(8), cat: last.category });
  }
  return out;
}
const nextDue = (day) => { const t = parse(TODAY); let d = new Date(t.getFullYear(), t.getMonth(), day); if (d <= t) d = new Date(t.getFullYear(), t.getMonth() + 1, day); return d; };
const daysTo = (d) => Math.round((d - parse(TODAY)) / 864e5);
const ord = (n) => n + (n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th");

function payoff(total, mode) {
  const b = cards().map((c) => ({ c, apr: +c.apr || 22, bal: cardBal(c), done: 0, int: 0 }));
  let m = 0;
  while (b.some((x) => x.bal > 0.005) && m < 600) {
    m++; let left = total;
    b.forEach((x) => { if (x.bal <= 0) return; const i = x.bal * x.apr / 1200; x.int += i; x.bal += i; });
    const mins = b.map((x) => (x.bal > 0 ? Math.min(x.bal, Math.max(25, x.bal * 0.02 + x.bal * x.apr / 1200)) : 0));
    if (mode === "min") b.forEach((x, i) => { x.bal -= mins[i]; });
    else {
      b.forEach((x, i) => { const p = Math.min(mins[i], left); x.bal -= p; left -= p; });
      b.slice().sort((p, q) => q.apr - p.apr).forEach((x) => { if (x.bal > 0 && left > 0) { const p = Math.min(x.bal, left); x.bal -= p; left -= p; } });
    }
    b.forEach((x) => { if (x.bal <= 0.005 && !x.done) { x.bal = 0; x.done = m; } });
  }
  return { months: m, int: b.reduce((a, x) => a + x.int, 0), cards: b };
}
const inMonths = (n) => { const d = parse(NOW); d.setMonth(d.getMonth() + n); return d.toLocaleDateString("en-US", { month: "short", year: "numeric" }); };

/* ---------- screens ---------- */
function authScreen(mode = "in", msg = "") {
  root.innerHTML = `<form class="auth" id="authf">
    <h1>Household budget</h1>
    <p class="m">${mode === "in" ? "Sign in to see your shared budget." : "Create your login. Each of you gets your own."}</p>
    <input id="email" type="email" autocomplete="email" placeholder="Email" required>
    <input id="pw" type="password" autocomplete="${mode === "in" ? "current-password" : "new-password"}" placeholder="Password (8+ characters)" minlength="8" required>
    <button class="primary" type="submit">${mode === "in" ? "Sign in" : "Create account"}</button>
    <div class="err" id="err">${esc(msg)}</div>
    <button class="link" type="button" id="swap">${mode === "in" ? "New here? Create an account" : "Already have an account? Sign in"}</button>
    ${mode === "in" ? `<button class="link" type="button" id="forgot">Forgot password?</button>` : ""}
  </form>`;
  $("swap").onclick = () => authScreen(mode === "in" ? "up" : "in");
  $("forgot") && ($("forgot").onclick = async () => {
    const e = $("email").value.trim(); if (!e) { $("err").textContent = "Type your email first."; return; }
    await sb.auth.resetPasswordForEmail(e, { redirectTo: location.origin + location.pathname });
    $("err").textContent = "Check your email for a reset link.";
  });
  $("authf").onsubmit = async (ev) => {
    ev.preventDefault();
    const email = $("email").value.trim(), password = $("pw").value;
    const btn = ev.target.querySelector("button[type=submit]"); btn.disabled = true;
    const r = mode === "in" ? await sb.auth.signInWithPassword({ email, password })
      : await sb.auth.signUp({ email, password, options: { emailRedirectTo: location.origin + location.pathname } });
    btn.disabled = false;
    if (r.error) { $("err").textContent = r.error.message; return; }
    if (mode === "up" && !r.data.session) { authScreen("in", "Check your email to confirm your account, then sign in."); return; }
  };
}

function onboardScreen(msg = "") {
  root.innerHTML = `<div class="auth">
    <h1>Welcome!</h1>
    <p class="m">Start a new household, or join your partner's with the invite code from their Settings screen.</p>
    <input id="nm" placeholder="Your first name" autocomplete="given-name">
    <button class="primary" id="start">Start a new household</button>
    <p class="m" style="text-align:center;margin:0">or</p>
    <input id="code" placeholder="Invite code" autocapitalize="characters">
    <button class="primary" id="join">Join with invite code</button>
    <div class="err" id="err">${esc(msg)}</div>
    <button class="link" id="out">Sign out</button></div>`;
  const name = () => $("nm").value.trim() || me.email.split("@")[0];
  $("start").onclick = async () => { const r = await sb.rpc("start_household", { p_name: name() }); if (r.error) return ($("err").textContent = r.error.message); boot(); };
  $("join").onclick = async () => { const r = await sb.rpc("join_household", { p_code: $("code").value, p_name: name() }); if (r.error) return ($("err").textContent = r.error.message); boot(); };
  $("out").onclick = () => sb.auth.signOut();
}

function shell() {
  root.innerHTML = `<div class="phone">
    <div class="top">
      <div class="mnav"><button id="prev" aria-label="Previous month">‹</button><span id="month"></span><button id="next" aria-label="Next month">›</button></div>
      <div class="who"><span id="mtag"></span><span style="display:flex;gap:8px;align-items:center"><span id="whoami"></span><button class="gear" id="gear" aria-label="Settings">⚙</button></span></div>
      <div class="hero"><div class="lbl" id="lbl"></div><div class="big" id="total"></div><div class="sub" id="totsub"></div><div class="meter"><i id="meter"></i></div></div>
    </div>
    <div class="screen" id="screen"></div>
    <nav class="tabs" role="tablist">
      <button role="tab" data-t="spend">Spending</button><button role="tab" data-t="budget">Budget</button>
      <button role="tab" data-t="tx">Activity</button><button role="tab" data-t="plan">Plan</button><button role="tab" data-t="today">Today</button>
    </nav></div>`;
  document.querySelector(".tabs").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; U.tab = b.dataset.t; saveUI(); $("screen").scrollTop = 0; render(); };
  $("prev").onclick = () => { U.mon = shift(U.mon, -1); render(); };
  $("next").onclick = () => { U.mon = shift(U.mon, 1); render(); };
  $("gear").onclick = () => { U.tab = "settings"; render(); };
  bindScreen();
}

function head() {
  const k = U.mon, kd = kind(k), tot = total(k), b = budTotal(budOf(k));
  $("month").textContent = mName(k);
  $("prev").disabled = k <= FIRST(); $("next").disabled = k >= LAST;
  $("mtag").innerHTML = `<span class="pill">${kd === "now" ? "This month" : kd === "past" ? "Past month" : "Upcoming"}</span>`;
  $("whoami").textContent = D.name[me.id] || "";
  if (kd === "future") {
    $("lbl").textContent = "Planned budget"; $("total").textContent = $0(b);
    $("totsub").textContent = own(k) ? "Set just for this month" : "Same as " + mShort(prevOwn(k)) + " until you change it";
    $("meter").style.width = "0%"; return;
  }
  $("lbl").textContent = kd === "now" ? "Spent this month" : "Spent in " + mShort(k);
  $("total").textContent = $0(tot);
  $("totsub").textContent = tot > b ? `of ${$0(b)} budget · ${$0(tot - b)} over` : `of ${$0(b)} budget · ${$0(b - tot)} ${kd === "now" ? "left" : "under"}`;
  $("meter").style.width = Math.min((tot / (b || 1)) * 100, 100) + "%";
}

const futureNote = `<div class="note"><b>This month hasn't started yet</b><span class="m">Purchases will show up here once it begins. You can plan its budget now.</span><div style="margin-top:10px"><button class="btn" data-go="budget">Plan the budget</button></div></div>`;
const noBanks = () => !D.banks.length ? `<div class="note"><b>Connect your bank to get started</b><span class="m">Sign in to Chase and your cards through Plaid's secure screen. The app only gets read-only access.</span><div style="margin-top:10px"><button class="primary" data-link="1">Connect a bank</button></div></div>` : "";

const views = {
  spend() {
    const k = U.mon; if (kind(k) === "future") return futureNote;
    const s = sums(k), list = CATS.slice().sort((a, b) => s[b] - s[a]), tot = list.reduce((x, c) => x + s[c], 0), max = Math.max(...list.map((c) => s[c]), 1);
    const top = list[0]; let ang = 0;
    const R = 60, C = 2 * Math.PI * R, arcs = tot > 0 ? list.filter((c) => s[c] > 0).map((c) => { const f = s[c] / tot, len = Math.max(f * C - 3, 0.5), o = `<circle r="${R}" cx="75" cy="75" fill="none" stroke="${col(c)}" stroke-width="18" stroke-linecap="round" stroke-dasharray="${len} ${C}" stroke-dashoffset="${-ang}" transform="rotate(-90 75 75)"/>`; ang += f * C; return o; }).join("") : `<circle r="${R}" cx="75" cy="75" fill="none" stroke="var(--card2)" stroke-width="18"/>`;
    const pk = shift(k, -1), ps = total(pk), diff = tot - ps, inc = incOf(k), mx = Math.max(inc, tot, 1), left = inc - tot;
    let recap = "";
    if (kind(k) === "past" && tot > 0) {
      const B = budOf(k), bt = budTotal(B), p2 = sums(pk);
      const ch = CATS.map((c) => [c, s[c] - p2[c]]).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 2).filter((x) => Math.abs(x[1]) >= 1);
      const overC = CATS.filter((c) => s[c] > (+B[c] || 0));
      recap = `<div class="recap"><b>${mShort(k)} recap</b><ul>
        <li>Spent ${$0(tot)}, ${tot > bt ? $0(tot - bt) + " over" : $0(bt - tot) + " under"} budget${inc ? `, and kept ${$0(Math.max(left, 0))} of ${$0(inc)} income` : ""}.</li>
        ${ps ? ch.map(([c, d]) => `<li>${esc(c)} ${d > 0 ? "up" : "down"} ${$0(Math.abs(d))} from ${mShort(pk)}.</li>`).join("") : ""}
        <li>${overC.length ? "Over budget in " + overC.map(esc).join(", ") + "." : "Every category stayed within budget."}</li>
        ${D.goals.length ? `<li>Goals: ${D.goals.map((o) => esc(o.name) + " " + Math.min(100, Math.round((o.saved / o.target) * 100)) + "%").join(", ")}.</li>` : ""}</ul></div>`;
    }
    const cmp = ps && kind(k) === "past" ? `<div class="row" style="padding:2px 0 12px"><span class="m">Compared with ${mShort(pk)}</span><span class="${diff > 0 ? "overt" : "left"}">${diff > 0 ? "+" : "−"}${$0(Math.abs(diff))}</span></div>` : "";
    const flow = `<h2 style="margin-top:4px">Cash flow</h2><div class="panel"><div class="flow"><span class="m">In</span><div class="bar"><i style="width:${(inc / mx) * 100}%;background:var(--ok)"></i></div><span class="amt">${$0(inc)}</span>
      <span class="m">Out</span><div class="bar"><i style="width:${(tot / mx) * 100}%;background:var(--acc)"></i></div><span class="amt">${$0(tot)}</span></div>
      <div class="row" style="margin-top:10px"><span class="m">${kind(k) === "now" ? "Left so far" : "Left over"}</span><span class="${left < 0 ? "overt" : "left"}">${$0(left)}</span></div></div>`;
    const ms = [5, 4, 3, 2, 1, 0].map((n) => shift(k, -n)).filter((x) => x >= FIRST()), tc = U.trend;
    const vals = ms.map((m) => (tc === "All" ? total(m) : sums(m)[tc])), tmax = Math.max(...vals, 1);
    const trend = `<h2>${ms.length}-month trend</h2><div class="panel"><div class="chips">${["All", ...CATS].map((c) => `<button data-trend="${esc(c)}" aria-pressed="${tc === c}">${c === "All" ? "Everything" : esc(c)}</button>`).join("")}</div>
      <div class="trend">${ms.map((m, i) => `<div><b>${$0(vals[i])}</b><i style="height:${(vals[i] / tmax) * 100}%;background:${tc === "All" ? "var(--acc)" : col(tc)};opacity:${m === k ? 1 : 0.55}"></i>${mShort(m).slice(0, 3)}</div>`).join("")}</div></div>`;
    const acc = D.accounts.filter((a) => !a.hidden).map((a) => [a, txOf(k).filter((t) => t.account_id === a.id).reduce((x, t) => x + +t.amount, 0)]).filter((x) => x[1]);
    return noBanks() + recap + cmp + flow + `<div class="panel donut"><svg viewBox="0 0 150 150" role="img" aria-label="Spending by category">${arcs}<text x="75" y="72" text-anchor="middle" fill="var(--mute)" font-size="11">${tot ? "Top category" : "No spending yet"}</text><text x="75" y="90" text-anchor="middle" fill="var(--ink)" font-size="15" font-weight="700">${tot ? esc(top) : ""}</text></svg>
      <div class="leg">${list.filter((c) => s[c] > 0).slice(0, 5).map((c) => `<span><i style="background:${col(c)}"></i>${esc(c)} <b style="margin-left:auto">${Math.round((s[c] / tot) * 100)}%</b></span>`).join("")}</div></div>
      <h2>Where the money went</h2><div class="panel">` + list.map((c) => `<div class="row"><span class="cat">${dot(c)}${esc(c)}</span><span class="amt">${$0(s[c])}</span></div><div class="bar"><i style="width:${(s[c] / max) * 100}%;background:${col(c)}"></i></div>`).join("") +
      `</div>${acc.length ? `<h2>By account</h2><div class="panel">` + acc.map(([a, v]) => `<div class="row" style="padding:6px 0"><span>${esc(a.name)}${a.mask ? ` ··${esc(a.mask)}` : ""}</span><span class="amt">${$0(v)}</span></div>`).join("") + `</div>` : ""}` + trend;
  },

  budget() {
    const k = U.mon, kd = kind(k), s = sums(k), B = budOf(k), tot = budTotal(B);
    const intro = kd === "future" ? (own(k) ? `Planned just for ${mShort(k)}. Later months follow it until you change them.` : `Using ${mShort(prevOwn(k))}'s budget. Change any amount to plan ${mShort(k)} on its own.`)
      : kd === "past" ? `How ${mShort(k)} went against its budget. You can still adjust it.` : `Type a new limit and the bars update. You both see the same numbers.`;
    const reset = own(k) && Object.keys(D.buds).some((x) => x < k) ? `<button class="btn" data-reset="1">Match ${mShort(prevOwn(k))} again</button>` : "";
    return `<h2>${mName(k)} budget</h2><p class="m">${intro}</p><div class="panel">` + CATS.map((c, i) => {
      const b = +B[c] || 0, p = b ? (s[c] / b) * 100 : 0, over = s[c] > b;
      const line = kd === "future" ? `<div class="m">${b ? Math.round((b / tot) * 100) + "% of the plan" : "Not budgeted"}</div>`
        : `<div class="m">${$0(s[c])} spent · <span class="${over ? "overt" : "left"}">${over ? $0(s[c] - b) + " over" : $0(b - s[c]) + (kd === "now" ? " left" : " under")}</span></div>`;
      return `<div class="bud"><div><div class="cat">${dot(c)}${esc(c)}</div>${line}</div><input id="b-${i}" inputmode="decimal" aria-label="${esc(c)} budget for ${mName(k)}" value="${b}"></div>
        <div class="bar"><i class="${over && kd !== "future" ? "over" : ""}" style="width:${kd === "future" ? (tot ? (b / tot) * 100 : 0) : Math.min(p, 100)}%;background:${col(c)}"></i></div>`;
    }).join("") + `<div class="row" style="padding-top:4px"><span class="cat">Total</span><span class="amt">${$0(tot)}</span></div></div>${reset}`;
  },

  tx() {
    const k = U.mon; if (kind(k) === "future" && !U.q) return futureNote;
    const f = U.filter, q = U.q.trim().toLowerCase();
    const hit = (t) => t.merchant.toLowerCase().includes(q) || (+t.amount).toFixed(2).includes(q.replace("$", "")) || (t.note || "").toLowerCase().includes(q) || t.category.toLowerCase().includes(q);
    const mine = (t) => D.acct[t.account_id]?.owner_user === me.id;
    const list = (q ? D.tx.filter((t) => t.kind !== "transfer" && hit(t)) : D.tx.filter((t) => t.kind !== "transfer" && t.date.startsWith(k)))
      .filter((t) => f === "All" || (f === "Mine" ? mine(t) : !mine(t)));
    const other = D.members.find((m) => m.user_id !== me.id);
    let last = "";
    return noBanks() + `<div class="chips">${["All", "Mine", "Theirs"].map((x) => `<button data-f="${x}" aria-pressed="${f === x}">${x === "Theirs" ? (other ? esc(other.display_name) + "'s" : "Others") : x === "Mine" ? "Mine" : "Everyone"}</button>`).join("")}</div>
      <input class="search" id="q" type="search" placeholder="Search store, amount, category or note" value="${esc(U.q)}" aria-label="Search purchases">
      <details class="panel"${U.rulesOpen ? " open" : ""} id="rulesbox"><summary>Auto-sort rules (${D.rules.length})</summary>
      <p class="m">New purchases from these stores go straight to their category. Changing a purchase's category below adds a rule too.</p>
      ${D.rules.map((r) => `<div class="row" style="padding:4px 0"><span><b>${esc(r.match)}</b> <span class="m">→ ${esc(r.category)}</span></span><button class="btn" data-rmrule="${r.id}" aria-label="Remove rule for ${esc(r.match)}">✕</button></div>`).join("")}
      <form class="inl" id="rform" style="margin-top:8px"><input id="r-m" placeholder="Store name" style="flex:1;min-width:120px" required><select id="r-c" aria-label="Category">${CATS.map((c) => `<option>${esc(c)}</option>`).join("")}</select><button class="btn" type="submit">Add rule</button></form></details>
      <p class="m">${q ? `${list.length} matches across all months.` : `${list.length} purchases in ${mShort(k)}.`} Tap a purchase to add a note or receipt, split it, or mark it as personal money.</p>` +
      list.map((t) => {
        const h = t.date !== last ? `<div class="date">${fmtD(t.date)}</div>` : ""; last = t.date;
        const op = U.open === t.id, inc = t.kind === "income";
        const flag = [t.note ? "note" : "", t.receipt_path ? "receipt" : ""].filter(Boolean).join(" + ");
        return h + `<div class="tx${op ? " open" : ""}">${dot(inc ? "Other" : t.category)}<button class="tap" data-open="${esc(t.id)}" aria-expanded="${op}"><b>${esc(t.merchant)}</b> <span class="m">· ${esc(D.acct[t.account_id]?.name || "")} · ${esc(byOf(t))}</span>${t.pending ? `<span class="clip">pending</span>` : ""}${flag ? `<span class="clip">${flag}</span>` : ""}${t.personal ? `<span class="tag">personal</span>` : ""}${t.split_category ? `<span class="clip">split ${100 - t.split_pct}/${t.split_pct}</span>` : ""}${q ? `<br><span class="m">${fmtD(t.date)}</span>` : ""}</button>
          <span class="amt ${inc ? "left" : ""}">${inc ? "+" + $$(-t.amount) : $$(+t.amount)}</span>
          ${inc ? `<span class="m" style="grid-column:2">Income</span>` : `<select id="c-${esc(t.id)}" data-cat="${esc(t.id)}" aria-label="Category for ${esc(t.merchant)}">${CATS.map((c) => `<option${c === t.category ? " selected" : ""}>${esc(c)}</option>`).join("")}</select>`}
          ${op ? `<div class="more"><textarea id="n-${esc(t.id)}" data-note="${esc(t.id)}" placeholder="Add a note, like what it was for">${esc(t.note || "")}</textarea>
            <div id="rc-${esc(t.id)}"></div>
            ${inc ? "" : `<div class="inl"><span class="m">Split</span><input id="sp-p" inputmode="decimal" value="${t.split_pct || 50}" aria-label="Percent to second category">% <span class="m">to</span>
            <select id="sp-c" aria-label="Second category">${CATS.filter((c) => c !== t.category).map((c) => `<option${t.split_category === c ? " selected" : ""}>${esc(c)}</option>`).join("")}</select>
            <button class="btn" data-split="${esc(t.id)}">${t.split_category ? "Update split" : "Split"}</button>${t.split_category ? `<button class="btn" data-unsplit="${esc(t.id)}">Undo split</button>` : ""}</div>
            <button class="btn" data-pers="${esc(t.id)}" style="justify-self:start">${t.personal ? "Count as shared spending" : "Count as " + esc(byOf(t) === "Shared" ? D.name[me.id] : byOf(t)) + "'s personal money"}</button>`}
            <div class="row" style="justify-content:flex-start;gap:8px"><label class="file btn">${t.receipt_path ? "Replace receipt" : "Add receipt photo"}<input type="file" accept="image/*" data-rc="${esc(t.id)}"></label>${t.receipt_path ? `<button class="btn" data-rmrc="${esc(t.id)}">Remove</button>` : ""}</div></div>` : ""}</div>`;
      }).join("") + (list.length ? "" : `<div class="empty"><b>Nothing here yet</b><span class="m">${D.banks.length ? "New purchases show up after the next sync." : ""}</span></div>`);
  },

  plan() {
    const N = netWorth(), hist = D.nw.slice(-6), hmax = Math.max(...hist.map((h) => Math.abs(h.value)), 1);
    const nwH = `<h2 style="margin-top:4px">Net worth</h2><div class="panel"><div class="row"><span class="m">What you own minus what you owe</span><span style="font:700 26px 'Inter Tight',sans-serif">${$0(N.value)}</span></div>
      ${hist.length > 1 ? `<div class="trend" style="height:110px">${hist.map((h) => `<div><i style="height:${(Math.max(h.value, 0) / hmax) * 100}%;background:var(--ok);opacity:${h.month === NOW ? 1 : 0.5}"></i>${mShort(h.month).slice(0, 3)}</div>`).join("")}</div>` : `<p class="m">The monthly chart fills in as the months go by.</p>`}
      ${N.assets.map((a) => `<div class="row" style="padding:4px 0"><span>${esc(a.name)}</span><span class="amt">${$0(+a.balance || 0)}</span></div>`).join("")}
      ${N.debts.map((a) => `<div class="row" style="padding:4px 0"><span>${esc(a.name)}</span><span class="amt overt">−${$0(+a.balance || 0)}</span></div>`).join("")}</div>`;

    const pm = D.members.map((m) => {
      const used = txOf(NOW).filter((t) => t.personal && (D.acct[t.account_id]?.owner_user || me.id) === m.user_id).reduce((a, t) => a + +t.amount, 0), al = +m.allowance || 0;
      return `<div class="set"><label for="al-${m.user_id}"><b>${esc(m.display_name)}</b><br><span class="m">${$0(used)} used · <span class="${used > al ? "overt" : "left"}">${used > al ? $0(used - al) + " over" : $0(al - used) + " left"}</span></span></label><input id="al-${m.user_id}" data-allow="${m.user_id}" inputmode="decimal" value="${al}" aria-label="${esc(m.display_name)}'s monthly personal money"></div><div class="bar"><i style="width:${Math.min((used / (al || 1)) * 100, 100)}%;background:var(--ok)"></i></div>`;
    }).join("");

    const rec = recurring(), cancel = D.settings.cancel_subs || [];
    const subs = rec.filter((r) => r.cat === "Subscriptions" || r.avg < 40);
    const billsR = rec.filter((r) => !subs.includes(r)).map((r) => ({ n: r.m, a: r.avg, est: true, d: nextDue(r.day) }));
    const cardBills = cards().map((c) => ({ n: c.name + " payment", a: c.min_payment != null ? +c.min_payment : null, full: cardBal(c), d: c.due_date ? parse(c.due_date) : null, card: 1 })).filter((b) => b.d && b.d >= parse(TODAY));
    const bills = [...billsR, ...cardBills].sort((a, b) => a.d - b.d).slice(0, 10);
    const subTot = subs.filter((x) => !cancel.includes(x.m)).reduce((a, x) => a + x.avg, 0);

    const g = D.goals.map((o) => {
      const p = Math.min((o.saved / o.target) * 100, 100), mleft = o.by_month ? Math.max(1, (parse(o.by_month) - parse(NOW)) / (30.44 * 864e5) | 0) : 0;
      return `<div class="row"><span class="cat">${esc(o.name)}</span><span class="m">${$0(+o.saved)} of ${$0(+o.target)}</span></div>
        <div class="bar"><i style="width:${p}%;background:${p >= 100 ? "var(--ok)" : "var(--acc2)"}"></i></div>
        <div class="row" style="margin:-6px 0 14px"><span class="m">${p >= 100 ? "Goal reached!" : o.by_month ? "By " + mName(o.by_month) + " · " + $0(Math.max(o.target - o.saved, 0) / mleft) + "/mo to get there" : ""}</span><span style="display:flex;gap:6px"><button class="btn" data-add="${o.id}">+ $50</button><button class="btn" data-delg="${o.id}" aria-label="Remove ${esc(o.name)}">✕</button></span></div>`;
    }).join("");

    const P = payoff(+D.settings.debt_payment || 0, "plan"), M = payoff(0, "min");
    const minTot = cards().reduce((a, c) => { const b = cardBal(c), apr = +c.apr || 22; return a + (b > 0 ? Math.max(25, b * 0.02 + (b * apr) / 1200) : 0); }, 0);
    const anyDebt = cards().some((c) => cardBal(c) > 0);
    const plan = !anyDebt ? `<p class="m">No card balances right now. Nice!</p>` : +D.settings.debt_payment >= minTot
      ? `<p style="margin:10px 0 4px"><b>Debt-free by ${inMonths(P.months)}</b> <span class="m">(${P.months} months, ${$0(P.int)} interest)</span></p>
         <p class="m" style="margin:0 0 10px">Paying only minimums takes ${M.months >= 600 ? "over 50 years" : Math.round((M.months / 12) * 10) / 10 + " years"} and costs ${$0(M.int)} in interest. You'd save ${$0(M.int - P.int)}.</p>
         ${P.cards.filter((x) => x.done).sort((a, b) => a.done - b.done).map((x) => `<div class="row" style="padding:3px 0"><span>${esc(x.c.name)} <span class="m">· ${x.apr}% APR${x.c.apr ? "" : " (estimate)"}</span></span><span class="m">paid off ${inMonths(x.done)}</span></div>`).join("")}`
      : `<p class="overt">That's less than the ${$0(minTot)} in minimum payments.</p>`;

    return nwH + `<h2>Personal spending money</h2><div class="panel"><p class="m" style="margin-top:0">Each of you gets a set amount every month to spend however you like. Mark a purchase as personal in Activity.</p>${pm}</div>
      <h2>Upcoming bills</h2><div class="panel">${bills.length ? bills.map((b) => `<div class="row" style="padding:7px 0"><span><b>${esc(b.n)}</b><br><span class="m">${b.d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })} · ${daysTo(b.d) === 0 ? "today" : daysTo(b.d) === 1 ? "tomorrow" : "in " + daysTo(b.d) + " days"}</span></span><span class="amt">${b.card ? (b.a != null ? "min " + $0(b.a) + "<br><span class='m'>" + $0(b.full) + " total</span>" : $0(b.full)) : (b.est ? "about " : "") + $0(b.a)}</span></div>`).join("") : `<p class="m">Bills show up here once the app has seen them repeat for two months.</p>`}</div>
      <h2>Subscriptions</h2><div class="panel">${subs.length ? `<p class="m" style="margin-top:0">${$$(subTot)} a month, ${$0(subTot * 12)} a year. Tap one you want to cancel to set it aside.</p>` +
        subs.map((x) => `<div class="row" style="padding:6px 0"><button class="tap ${cancel.includes(x.m) ? "strike" : ""}" data-sub="${esc(x.m)}"><b>${esc(x.m)}</b> <span class="m">· renews the ${ord(x.day)}</span></button><span class="amt ${cancel.includes(x.m) ? "strike" : ""}">${$$(x.avg)}</span></div>`).join("") +
        (cancel.length ? `<p class="m">Cancelling the crossed-out ones saves ${$0(subs.filter((x) => cancel.includes(x.m)).reduce((a, x) => a + x.avg, 0) * 12)} a year.</p>` : "") : `<p class="m">Repeating charges show up here after two months of history.</p>`}</div>
      <h2>Savings goals</h2><div class="panel">${g || `<p class="m">No goals yet. Add one below.</p>`}
        <form class="form" id="gform"><input id="g-n" class="wide" placeholder="Goal name, like Vacation" required><input id="g-t" inputmode="decimal" placeholder="Target $" required><input id="g-by" type="month" min="${NOW}" value="${shift(NOW, 12)}" aria-label="Target month"><button class="btn wide" type="submit">Add goal</button></form></div>
      <h2>Credit cards</h2><div class="panel">${cards().length ? cards().map((c) => {
        const bal = cardBal(c), lim = +c.credit_limit || 0, u = lim ? (bal / lim) * 100 : 0;
        return `<div class="row"><span class="cat">${esc(c.name)}</span><span class="amt">${$$(bal)}</span></div>${lim ? `<div class="bar"><i style="width:${Math.min(u, 100)}%;background:${u > 30 ? "var(--warn)" : "var(--acc2)"}"></i></div>` : ""}
          <div class="row" style="margin:${lim ? "-6px" : "4px"} 0 14px"><span class="m">${lim ? Math.round(u) + "% of " + $0(lim) + " limit" : ""}</span><span class="m">${c.due_date ? "Due " + parse(c.due_date).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : ""}${c.min_payment != null ? " · min " + $0(+c.min_payment) : ""}</span></div>`;
      }).join("") + `<p class="m" style="margin:0">Paying the full balance by the due date avoids interest. Keeping each card under 30% of its limit helps your credit score.</p>` : `<p class="m">Your credit cards show up here once they're connected.</p>`}</div>
      <h2>Debt payoff planner</h2><div class="panel"><div class="set"><label for="pay">Monthly payment toward all cards</label><input id="pay" inputmode="decimal" value="${+D.settings.debt_payment}"></div>${plan}
        <p class="m" style="margin:8px 0 0">Extra money goes to the card with the highest interest rate first.</p></div>`;
  },

  today() {
    const y = spend().filter((t) => t.date === YDAY), tot = y.reduce((a, t) => a + +t.amount, 0), s = sums(NOW), B = budOf(NOW), A = D.settings;
    const close = CATS.filter((c) => (+B[c] || 0) > 0 && (s[c] / B[c]) * 100 >= +A.alert_pct);
    const big = txOf(NOW).filter((t) => +t.amount >= +A.alert_big);
    const al = [...close.map((c) => `<div class="alert"><span class="ic">!</span><span><b>${esc(c)}</b><br><span class="m">${$0(s[c])} of ${$0(B[c])} budget</span></span><span class="${s[c] > B[c] ? "overt" : "m"}">${Math.round((s[c] / B[c]) * 100)}%</span></div>`),
      ...big.map((t) => `<div class="alert"><span class="ic" style="background:var(--acc)">$</span><span><b>${esc(t.merchant)}</b><br><span class="m">${fmtD(t.date)} · ${esc(byOf(t))}</span></span><span class="amt">${$$(+t.amount)}</span></div>`)];
    return noBanks() + `<div class="note"><b>${y.length ? `Yesterday you spent ${$$(tot)}` : "No purchases yesterday"}</b><span class="m">${fmtD(YDAY)}</span></div>
      ${y.length ? `<h2>Yesterday's purchases</h2><div class="panel">` + y.map((t) => `<div class="tx">${dot(t.category)}<span><b>${esc(t.merchant)}</b> <span class="m">· ${esc(t.category)} · ${esc(byOf(t))}</span></span><span class="amt">${$$(+t.amount)}</span></div>`).join("") + `</div>` : ""}
      <h2>Alerts</h2><div class="panel">${al.length ? al.join("") : `<p class="m">Nothing to flag right now.</p>`}</div>
      <h2>Alert settings</h2><div class="panel"><div class="set"><label for="al-big">Flag any purchase over</label><input id="al-big" inputmode="decimal" value="${+A.alert_big}"></div>
      <div class="set"><label for="al-pct">Warn when a category reaches this % of its budget</label><input id="al-pct" inputmode="decimal" value="${+A.alert_pct}"></div></div>`;
  },

  settings() {
    const other = D.members.filter((m) => m.user_id !== me.id);
    return `<div class="row"><h2 style="margin:4px 0 10px">Settings</h2><button class="btn" data-go="spend">Done</button></div>
      <h2>Banks</h2><div class="panel">${D.banks.map((b) => `<div class="row" style="padding:6px 0"><span><b>${esc(b.institution || "Bank")}</b><br><span class="m">${b.error ? `<span class="overt">${esc(/ITEM_LOGIN_REQUIRED/.test(b.error) ? "Needs you to sign in again" : b.error)}</span>` : b.last_synced ? "Updated " + new Date(b.last_synced).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "Syncing…"}</span></span>${b.error ? `<button class="btn" data-relink="${b.id}">Fix</button>` : ""}</div>`).join("") || `<p class="m">No banks connected yet.</p>`}
        <div class="inl" style="margin-top:10px"><button class="primary" data-link="1">Connect a bank</button>${D.banks.length ? `<button class="btn" data-sync="1">Sync now</button>` : ""}</div></div>
      ${D.accounts.length ? `<h2>Accounts</h2><div class="panel"><p class="m" style="margin-top:0">Pick whose each account is so "Mine" and personal money work. Hide any account you don't want counted.</p>` +
        D.accounts.map((a) => `<div class="row" style="padding:6px 0;flex-wrap:wrap"><span><b>${esc(a.name)}</b>${a.mask ? ` <span class="m">··${esc(a.mask)}</span>` : ""}<br><span class="m">${esc(a.subtype || a.type || "")}</span></span>
          <span class="inl"><select data-owner="${esc(a.id)}" aria-label="Owner of ${esc(a.name)}"><option value="">Shared</option>${D.members.map((m) => `<option value="${m.user_id}"${a.owner_user === m.user_id ? " selected" : ""}>${esc(m.display_name)}</option>`).join("")}</select>
          <button class="btn" data-hide="${esc(a.id)}">${a.hidden ? "Show" : "Hide"}</button></span></div>`).join("") + `</div>` : ""}
      <h2>Household</h2><div class="panel">${other.length ? `<p class="m" style="margin-top:0">Shared with ${other.map((m) => esc(m.display_name)).join(", ")}.</p>` : ""}
        <p class="m" style="margin-top:0">To add your partner, have them open this app, create an account, and enter this invite code:</p><div class="code">${esc(D.hh.invite_code)}</div></div>
      <h2>Notifications</h2><div class="panel"><p class="m" style="margin-top:0">Get the morning summary (yesterday’s purchases, this month so far, and categories near their limit) on this phone around 7 AM. Each of you turns it on from your own phone.</p><button class="btn" data-push="1">Turn on notifications</button></div>
      <div style="margin:18px 0"><button class="btn" data-signout="1">Sign out</button></div>`;
  },
};

function render() {
  head();
  document.querySelectorAll(".tabs button").forEach((b) => b.setAttribute("aria-selected", b.dataset.t === U.tab));
  $("screen").innerHTML = views[U.tab]();
  if (U.open) showReceipt(U.open);
}

async function showReceipt(id) {
  const t = D.tx.find((x) => x.id === id), el = $("rc-" + id);
  if (!t?.receipt_path || !el) return;
  const { data } = await sb.storage.from("receipts").createSignedUrl(t.receipt_path, 3600);
  if (data && $("rc-" + id)) $("rc-" + id).innerHTML = `<img class="rc" src="${esc(data.signedUrl)}" alt="Receipt for ${esc(t.merchant)}">`;
}

/* ---------- writes ---------- */
const hhId = () => D.hh.id;
async function save(p, okMsg) { const r = await p; if (r.error) { toast(r.error.message); return false; } if (okMsg) toast(okMsg); return true; }
const txUpdate = (id, patch) => { const t = D.tx.find((x) => x.id === id); Object.assign(t, patch); return save(sb.from("transactions").update(patch).eq("id", id)); };

async function setCategory(id, c) {
  const t = D.tx.find((x) => x.id === id);
  await txUpdate(id, { category: c, category_locked: true });
  // Remember the store: add a rule and re-sort this month's and later purchases from it.
  const r = await sb.from("rules").upsert({ household_id: hhId(), match: t.merchant, category: c }, { onConflict: "household_id,match" }).select().single();
  if (!r.error) { D.rules = D.rules.filter((x) => x.match !== t.merchant).concat(r.data); }
  const same = D.tx.filter((x) => x.merchant === t.merchant && x.id !== id && x.date >= t.date.slice(0, 7) && !x.category_locked && x.kind === "spend");
  same.forEach((x) => (x.category = c));
  if (same.length) await save(sb.from("transactions").update({ category: c }).in("id", same.map((x) => x.id)));
  render();
}

async function setBudget(cat, v) {
  const k = U.mon, B = { ...budOf(k) }; B[cat] = v; D.buds[k] = B;
  await save(sb.from("budgets").upsert(CATS.map((c) => ({ household_id: hhId(), month: k, category: c, amount: +B[c] || 0 }))));
}

async function uploadReceipt(id, file) {
  const img = await createImageBitmap(file), w = Math.min(1200, img.width), c = document.createElement("canvas");
  c.width = w; c.height = Math.round((img.height * w) / img.width); c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.8));
  const path = `${hhId()}/${id}.jpg`;
  if (!(await save(sb.storage.from("receipts").upload(path, blob, { upsert: true, contentType: "image/jpeg" })))) return;
  await txUpdate(id, { receipt_path: path }); render();
}

async function openPlaid(itemId) {
  if (!window.Plaid) return toast("Couldn't load the bank sign-in. Check your connection.");
  const r = await sb.functions.invoke("plaid-link", { body: itemId ? { item_id: itemId } : {} });
  if (r.error || r.data?.error) return toast("Couldn't start bank sign-in: " + (r.data?.error || r.error.message));
  const handler = window.Plaid.create({
    token: r.data.link_token,
    onSuccess: async (public_token, meta) => {
      if (itemId) { toast("Fixed. Syncing…"); await sync(); return; }
      toast("Connected! Pulling your transactions, this can take a minute…");
      const x = await sb.functions.invoke("plaid-exchange", { body: { public_token, institution: meta.institution?.name } });
      if (x.error || x.data?.error) toast("Connected, but the first sync failed: " + (x.data?.error || x.error.message));
      await load(); render();
    },
  });
  handler.open();
}
async function sync() {
  const r = await sb.functions.invoke("plaid-sync", { body: {} });
  if (r.error || r.data?.error) toast("Sync failed: " + (r.data?.error || r.error.message));
  else if (r.data.errors?.length) toast("Some banks need attention in Settings.");
  await load(); render();
}

function bindScreen() {
  const S = $("screen");
  S.addEventListener("click", async (e) => {
    const q = (a) => e.target.closest(`[data-${a}]`); let x;
    if ((x = q("f"))) { U.filter = x.dataset.f; return render(); }
    if ((x = q("go"))) { U.tab = x.dataset.go; return render(); }
    if ((x = q("trend"))) { U.trend = x.dataset.trend; return render(); }
    if ((x = q("open"))) { U.open = U.open === x.dataset.open ? null : x.dataset.open; return render(); }
    if ((x = q("link"))) return openPlaid();
    if ((x = q("relink"))) { const b = D.banks.find((y) => y.id === x.dataset.relink); const { data } = await sb.from("accounts").select("item_id").limit(1); return openPlaid(b && data?.[0]?.item_id); }
    if ((x = q("sync"))) { toast("Syncing…"); return sync(); }
    if ((x = q("signout"))) return sb.auth.signOut();
    if ((x = q("push"))) return enablePush();
    if ((x = q("reset"))) { const k = U.mon; delete D.buds[k]; await save(sb.from("budgets").delete().eq("household_id", hhId()).eq("month", k)); return render(); }
    if ((x = q("rmrule"))) { const id = x.dataset.rmrule; D.rules = D.rules.filter((r) => r.id !== id); await save(sb.from("rules").delete().eq("id", id)); return render(); }
    if ((x = q("split"))) { const p = Math.min(99, Math.max(1, parseFloat($("sp-p").value) || 50)); await txUpdate(x.dataset.split, { split_category: $("sp-c").value, split_pct: p }); return render(); }
    if ((x = q("unsplit"))) { await txUpdate(x.dataset.unsplit, { split_category: null, split_pct: null }); return render(); }
    if ((x = q("pers"))) { const t = D.tx.find((y) => y.id === x.dataset.pers); await txUpdate(t.id, { personal: !t.personal }); return render(); }
    if ((x = q("rmrc"))) { const t = D.tx.find((y) => y.id === x.dataset.rmrc); await sb.storage.from("receipts").remove([t.receipt_path]); await txUpdate(t.id, { receipt_path: null }); return render(); }
    if ((x = q("sub"))) { const n = x.dataset.sub, c = D.settings.cancel_subs || []; D.settings.cancel_subs = c.includes(n) ? c.filter((y) => y !== n) : [...c, n]; await save(sb.from("settings").update({ cancel_subs: D.settings.cancel_subs }).eq("household_id", hhId())); return render(); }
    if ((x = q("add"))) { const g = D.goals.find((y) => y.id === x.dataset.add); g.saved = +g.saved + 50; await save(sb.from("goals").update({ saved: g.saved }).eq("id", g.id)); return render(); }
    if ((x = q("delg"))) { const id = x.dataset.delg; D.goals = D.goals.filter((y) => y.id !== id); await save(sb.from("goals").delete().eq("id", id)); return render(); }
    if ((x = q("hide"))) { const a = D.acct[x.dataset.hide]; a.hidden = !a.hidden; await save(sb.from("accounts").update({ hidden: a.hidden }).eq("id", a.id)); return render(); }
  });
  S.addEventListener("toggle", (e) => { if (e.target.id === "rulesbox") U.rulesOpen = e.target.open; }, true);
  S.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (e.target.id === "rform") {
      const match = $("r-m").value.trim(), category = $("r-c").value; if (!match) return;
      const r = await sb.from("rules").upsert({ household_id: hhId(), match, category }, { onConflict: "household_id,match" }).select().single();
      if (r.error) return toast(r.error.message);
      D.rules = D.rules.filter((x) => x.match !== match).concat(r.data);
      const hit = D.tx.filter((t) => t.kind === "spend" && t.date >= NOW && !t.category_locked && t.merchant.toLowerCase().includes(match.toLowerCase()));
      hit.forEach((t) => (t.category = category));
      if (hit.length) await save(sb.from("transactions").update({ category }).in("id", hit.map((t) => t.id)));
      U.rulesOpen = true; return render();
    }
    if (e.target.id === "gform") {
      const name = $("g-n").value.trim(), target = num($("g-t").value); if (!name || !target) return;
      const r = await sb.from("goals").insert({ household_id: hhId(), name, target, by_month: $("g-by").value || null }).select().single();
      if (r.error) return toast(r.error.message);
      D.goals.push(r.data); return render();
    }
  });
  let noteTimer;
  S.addEventListener("input", (e) => {
    const t = e.target;
    if (t.id === "q") { U.q = t.value; render(); const n = $("q"); n.focus(); n.setSelectionRange?.(n.value.length, n.value.length); return; }
    if (t.dataset.note) { const id = t.dataset.note, v = t.value; D.tx.find((x) => x.id === id).note = v; clearTimeout(noteTimer); noteTimer = setTimeout(() => save(sb.from("transactions").update({ note: v || null }).eq("id", id)), 600); }
  });
  S.addEventListener("change", async (e) => {
    const t = e.target, refocus = (id) => { render(); $(id)?.focus(); };
    if (t.dataset.cat) return setCategory(t.dataset.cat, t.value);
    if (t.id.startsWith("b-")) { await setBudget(CATS[+t.id.slice(2)], num(t.value)); return refocus(t.id); }
    if (t.dataset.allow) { const m = D.members.find((y) => y.user_id === t.dataset.allow); m.allowance = num(t.value); await save(sb.from("members").update({ allowance: m.allowance }).eq("user_id", m.user_id)); return refocus(t.id); }
    if (t.id === "pay") { D.settings.debt_payment = num(t.value); await save(sb.from("settings").update({ debt_payment: D.settings.debt_payment }).eq("household_id", hhId())); return refocus("pay"); }
    if (t.id === "al-big" || t.id === "al-pct") { const f = t.id === "al-big" ? "alert_big" : "alert_pct"; D.settings[f] = Math.max(1, num(t.value)); await save(sb.from("settings").update({ [f]: D.settings[f] }).eq("household_id", hhId())); return refocus(t.id); }
    if (t.dataset.owner !== undefined) { const a = D.acct[t.dataset.owner]; a.owner_user = t.value || null; await save(sb.from("accounts").update({ owner_user: a.owner_user }).eq("id", a.id)); return render(); }
    if (t.dataset.rc && t.files?.[0]) return uploadReceipt(t.dataset.rc, t.files[0]);
  });
}

/* ---------- notifications (filled in by the push step) ---------- */
const VAPID = "BAyeiuaK_LWbQf6rzXiJv6TMfhHTZ4NPYk689EnaEd3meiRF2elq7J7ONBxqk6NUwGiqBuXCc4wMX3FkTBs0hZY";
async function enablePush() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return toast("On iPhone, add this app to your Home Screen first (Share, then Add to Home Screen), then turn on notifications from there.");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") return toast("Notifications are blocked. Allow them in your phone's settings for this app.");
  const reg = await navigator.serviceWorker.ready;
  const b64 = VAPID.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (VAPID.length % 4)) % 4);
  const key = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
  const j = sub.toJSON();
  if (!(await save(sb.from("push_subscriptions").upsert({ user_id: me.id, endpoint: j.endpoint, keys: j.keys }, { onConflict: "endpoint" })))) return;
  const r = await sb.functions.invoke("daily-summary", { body: { test: true } });
  toast(r.error || r.data?.error ? "Saved, but the test didn't send: " + (r.data?.error || r.error.message) : "You're set! A test summary is on its way. The real one comes every morning around 7.");
}

/* ---------- start ---------- */
async function boot() {
  const { data } = await sb.auth.getSession();
  me = data.session?.user || null;
  if (!me) return authScreen();
  const { data: hh } = await sb.rpc("my_household");
  if (!hh) return onboardScreen();
  try { await load(); } catch (e) { root.innerHTML = `<div class="auth"><h1>Hmm.</h1><p class="err">${esc(e.message)}</p><button class="primary" onclick="location.reload()">Try again</button></div>`; return; }
  shell(); render();
  // Pull fresh transactions in the background each time the app opens.
  if (D.banks.length) sb.functions.invoke("plaid-sync", { body: {} }).then(async () => { await load(); render(); });
}

sb.auth.onAuthStateChange((ev, session) => {
  // Supabase fires SIGNED_IN again when the tab regains focus; only restart when the person actually changes.
  if (ev === "INITIAL_SESSION" || ev === "SIGNED_OUT" || (ev === "SIGNED_IN" && session?.user?.id !== me?.id)) setTimeout(boot, 0);
});
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
