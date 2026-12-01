# MCP E2E scenario 1: session (run {{RUN_ID}})

You are testing the EZOFIS MCP server on nonprod, with synthetic data only. Use only the `ezofis` MCP server in this scenario. Change nothing in EZOFIS.

1. Call `ezofis_session`. Note the person (name, email), the organization, the key scope and which toolsets are on.
2. Look at the EZOFIS tools you have been given. Note whether Account tools (for example `me_session`) and Agents tools (for example `agents_overview`) are among them, and how many EZOFIS tools you see in total.
3. Call `ezofis_find_tools` with query `upload invoice`. Note the tool names it returns, in order.
4. Call `me_session` (Account) and note whether it answers.

Write `out/s1.json` with exactly these keys:
`{"person_name", "person_email", "organization", "key_scope", "toolsets_on": [..], "account_tools_listed": bool, "agents_tools_listed": bool, "tool_count": number, "find_upload_invoice": [names], "file_upload_start_found": bool, "me_session_ok": bool, "notes": "anything odd"}`

Then print one line per step: ok / failed and why.
