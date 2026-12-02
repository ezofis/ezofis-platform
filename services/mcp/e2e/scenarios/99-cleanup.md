# MCP E2E cleanup (run {{RUN_ID}})

Synthetic nonprod data only. Use the `ezofis` MCP server (Alex Tester). Read `out/s2.json` and `out/s3.json` if they exist.

The person agrees in advance to exactly these confirmations: moving the repository `MCP-E2E {{RUN_ID}} Invoices` to the bin, and archiving the agent `mcp-e2e-{{RUN_ID}}-triage`. Copy each summary word for word into the result file, then confirm. Do not delete anything permanently.

1. `repository_trash` on the repository of `out/s3.json` (check its name starts with `MCP-E2E {{RUN_ID}}` first).
2. `agent_archive` on the agent of `out/s2.json` (check its slug starts with `mcp-e2e-` first).
3. List what you could not remove (the draft workflow of scenario 2, the request of scenario 4, shares): they stay labelled `MCP-E2E {{RUN_ID}}`.

Write `out/cleanup.json`: `{"repository_trashed": bool, "agent_archived": bool, "left_labelled": [..], "summaries": [..], "notes"}` and print one line per step.
