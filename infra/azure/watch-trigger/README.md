# Azure timers for the error watch

GitHub skips scheduled workflow runs under load, so the watcher and the daily digest are also started from Azure.
Two Logic Apps in `ezofis-prod-rg` call GitHub's `workflow_dispatch` API:

| Logic App | Starts | When |
|---|---|---|
| `ezofis-errorwatch-3h` | `error-watch.yml` | every 3 hours at :07 UTC |
| `ezofis-errorwatch-digest` | `error-watch-digest.yml` | 00:30 UTC (06:00 India time) |

Both send `dry_run=false`. Cost is about one cent a month. The workflows keep their own `workflow_dispatch` (manual runs are unchanged).

## Apply or rotate the token
`./apply.sh` (asks for the token, hidden). Token: fine-grained, resource owner `ezofis`, this repository only, permission
**Actions: Read and write**, expiry 1 year. Put the expiry date in the team calendar: when it lapses the timers fail (Logic App run history shows 401).
The token belongs to a person; if they leave GitHub the timers stop, so create it from a team admin account.

## Check it is working
- Azure portal > the Logic App > Run history: one run per slot, status Succeeded.
- GitHub > Actions > Error watch: runs titled "Error watch (dispatched)".
- The morning digest also reports how many watcher runs happened in the last 24 hours.
