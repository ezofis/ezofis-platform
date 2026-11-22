# Agent Builder: web-service tools and agent tools

What an operator needs to know (Phase 4, P4-6 b and c). The contract is `contracts/agent-builder/tools-api.md`.

## Setting up (once per environment)
1. **Connector secret key on the agents app.** The API encrypts secret fields of a connector with `ConnectorSecrets__Key`. A web-service tool reads a saved secret by name, so the agents app needs the **same value** as the App Setting `CONNECTOR_SECRETS_KEY` (and `CONNECTOR_SECRETS_PREVIOUS_KEYS` while a key is being rotated). If it is unset, a tool that needs a secret fails with a plain message; fields stored as plain text still work.
2. **Where a person saves the secret.** In the web app's Connector settings: a connector (any provider) whose configuration has a field such as `apiKey`. The tool names the connector and the field; the value is never copied into the agent, a prompt, a run record or an error.
3. **Optional operator deny-list**: `AGENT_BUILDER_HTTP_DENY` (comma-separated host names, `*.suffix`, CIDR networks) on top of the built-in block of private, loopback, link-local, cloud-metadata and other non-public addresses.
4. **Tenant switches** (a tenant administrator, in the Tools section): *Allow plain http addresses* (default off) and *Let the Test button call the real service* (default off).

## What the platform guarantees
* A tool can only call the hosts on its own allow-list, and never an address that is not on the public internet. The host name is resolved by the platform on every call, every resolved address is checked, and the connection goes to the address that was checked (no DNS rebinding). Redirects are followed only to another allowed host and re-checked.
* Time (25 s max), response size (1 MB max), call counts (per tool and 30 per run) are capped. Only the inputs the tool declares can be substituted. Secrets are redacted from results, traces and errors.
* An agent tool runs another published agent of the same tenant as a real run (its own checks and required tools apply); nesting is limited to 2 levels by default (3 at most), circles are refused, and the child's tokens count in the parent's budget.

## Things to know
* **The connector table keeps most fields as plain text.** The API only encrypts `serviceAccountKey` today (other readers need the others in plain text), so an `apiKey` field is stored readable in the tenant database, as it is for the connectors that exist now. Reading it for a tool changes nothing about that. Encrypting more field names is a separate change.
* The Test button on a web service tool makes **one real call** when an administrator allowed it (a web service cannot be tried any other way). An agent tool's *Ask the agent* makes one real run and uses model tokens.
* A cancelled agent-tool call (timeout) leaves the child run `running` until the reaper marks it `abandoned` (default 1 hour).
