# Sonichoice Accounts

Daily expenses and revenue for every Sonichoice branch, in one book.

Replaces three paper sheets — a daily expense grid per branch, a revenue
ledger, and a monthly per-branch roll-up — with a single daily entry that the
other two are computed from.

```bash
npm install
npm run dev     # localhost:3000
```

The app talks to the accounts API
(`https://accounts-api.sonichoicelogistics.com`), proxied through
`/api/v1` on its own origin — see `next.config.ts`. Set `ACCOUNTS_API_URL` in
`.env.local` to use a different server. Sign in with an account an admin has
created for you on that server.

See [CLAUDE.md](CLAUDE.md) for the data model, the decisions behind it, how
the app talks to the API, and what the accounting team has and has not
confirmed.
