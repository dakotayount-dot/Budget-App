# Household Budget

A shared budgeting app for two people: bank and card purchases come in automatically through Plaid, get sorted into categories, and show up against a monthly budget on both phones.

- `docs/` is the app itself (plain HTML, CSS and JavaScript, hosted with GitHub Pages). Add it to your phone's home screen from the browser's share menu.
- `supabase/migrations/` sets up the database with row-level security, so each household only sees its own data.
- `supabase/functions/` holds the server code that talks to Plaid. The Plaid keys live only in Supabase's function secrets (`PLAID_CLIENT_ID`, `PLAID_SECRET`).

## How data moves

1. In the app, **Connect a bank** opens Plaid's sign-in screen. Plaid hands back a one-time token.
2. `plaid-exchange` swaps it for a permanent access token, stores it server-side, and pulls up to two years of transactions.
3. `plaid-sync` pulls new transactions whenever Plaid's webhook says there are some, when the app opens, and once a day on a schedule.
