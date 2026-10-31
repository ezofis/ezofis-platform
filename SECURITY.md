# Security

- Report a vulnerability or an exposed secret privately to the platform owners. Do not open a public issue.
- If a secret was committed: **rotate it first**, then remove it from the code. Removing it from git does not make it safe again.
- Secrets live only in Azure App Settings, GitHub Actions secrets or the VM's secret store. Never in files in this repo.
- Every PR runs a secret scan. Dependabot opens PRs for vulnerable dependencies; review them within a week.
