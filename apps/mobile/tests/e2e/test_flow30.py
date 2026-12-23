import os
import asyncio, json, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import wfmock as M
from test_flow1 import handler, SESSION, URL, OUT
from playwright.async_api import async_playwright
# Agents (Try it on the published version), MCP connections (organization switch, setup, my keys) and Help & docs
# (docs.ezofis.com) in the side menu, Settings and the signed-out screens. Mock only: no live server.
def calls(pfx, method=None): return [c for c in M.STATE['calls'] if c[1].startswith(pfx) and (not method or c[0] == method)]
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(); ctx=await b.new_context(viewport={'width':390,'height':844}); await ctx.route('https://dev.ezofis.com/**',handler)
        await ctx.add_init_script("window.__opened=[]; window.open=(u)=>{window.__opened.push(u); return {}};")
        pg=await ctx.new_page(); errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)))
        hs="document.documentElement.scrollWidth <= innerWidth"
        await pg.goto(URL+'#/welcome'); await pg.evaluate("localStorage.clear()")
        # Signed out: the Welcome screen's help link opens docs.ezofis.com
        await pg.goto(URL+'#/welcome'); await pg.reload(); await pg.wait_for_timeout(700)
        await pg.click('.wl-foot button'); print('WELCOME help → docs:', await pg.evaluate("window.__opened") == ['https://docs.ezofis.com/'], 'Help & docs' in await pg.inner_text('.wl-foot'))
        await pg.evaluate(f"localStorage.setItem('ezofis.session', {json.dumps(SESSION)})")
        # Side menu: Agents and Help & docs
        await pg.goto(URL+'#/app/home'); await pg.reload(); await pg.wait_for_timeout(1000)
        await pg.click('.menu-btn'); await pg.wait_for_timeout(400)
        items=[' '.join(x.split()) for x in await pg.locator('.drawer-item').all_inner_texts()]
        print('MENU:', items, '| Agents after Assistant:', items[1].startswith('Agents'), '| Agents highlighted + New:', await pg.locator('.drawer-item.feature .new-pill').count() == 1)
        await pg.screenshot(path=OUT+'agents-menu.png')
        await pg.click('.drawer-item:has-text("Help & docs")'); await pg.wait_for_timeout(300)
        print('MENU help → docs:', (await pg.evaluate("window.__opened"))[-1] == 'https://docs.ezofis.com/')
        await pg.click('.menu-btn'); await pg.wait_for_timeout(300); await pg.click('.drawer-item:has-text("Agents")'); await pg.wait_for_timeout(1000)
        t=await pg.inner_text('.screen')
        print('HINT:', 'To create, edit or manage agents, use EZOFIS in a browser at dev.ezofis.com' in t)
        print('AGENTS list:', 'Invoice check' in t, 'RFQ Qualify' in t, 'Leave request chat' in t, 'Version 6' in t, 'EZOFIS' in t, '3 ready to try' in t, '| no h-scroll:', await pg.evaluate(hs))
        await pg.screenshot(path=OUT+'agents-list.png')
        # Try it: message + a file, answer with checks and steps
        await pg.click('.agent-card:has-text("Invoice check")'); await pg.wait_for_timeout(900)
        t=await pg.inner_text('.screen'); print('AGENT page:', 'Invoice check' in t, 'A test on the published version' in t, 'Add a file' in t, '| no description:', 'Reads an invoice' not in t and await pg.locator('.agent-desc').count() == 0, await pg.locator('textarea').count() == 1)
        await pg.click('[data-testid=agent-run]'); await pg.wait_for_timeout(300)
        print('EMPTY run refused:', 'Write a message or add a file first.' in await pg.inner_text('.screen'), not calls('/agent-builder/agents/invoice-check/draft/try', 'POST'))
        await pg.fill('textarea', 'Please check invoice INV-2026-3005 from Vertex Supply.')
        await pg.set_input_files('input[type=file]', files=[{'name': 'invoice.pdf', 'mimeType': 'application/pdf', 'buffer': M.PDF}])
        await pg.wait_for_timeout(200); print('FILE listed:', 'invoice.pdf' in await pg.inner_text('.agent-compose'))
        await pg.click('[data-testid=agent-run]'); await pg.wait_for_timeout(1200)
        start=calls('/agent-builder/agents/invoice-check/draft/try', 'POST')[0][3]
        print('START body:', start.get('target') == 'published', start.get('message', '').startswith('Please check'), start.get('files') == [{'blob_path': 'test-files/t1/invoice.pdf', 'name': 'invoice.pdf'}], len(calls('/agent-builder/test-files', 'POST')) == 1)
        t=await pg.inner_text('.screen')
        print('ANSWER:', 'Running the published version (6)' in t, 'matches the purchase order' in t, 'Decision' in t, 'approve' in t, 'Invoice amount' in t, '949.2' in t, 'po_matched' in t,
              '| hidden/tech left out:', 'hidden insight' not in t and 'debug' not in t.lower(), '| checks:', 'The invoice total matches the lines.' in t and 'The due date is in the past.' in t, '| done pill:', 'Done' in t)
        print('NESTED clean:', '[]' not in t and '{' not in t, 'Total is gross' in t and 'No' in t, 'Office chair' in t and 'Desk lamp' in t, 'Vendor name' in t and 'Example Supply Co' in t, 'Pages' in t, 'Vendor address' not in t, await pg.locator('.agent-items > li').count() == 2)
        await pg.click('.agent-disc'); await pg.wait_for_timeout(200)
        t=await pg.inner_text('.screen')
        print('RESULT:', 'Checks: 1 passed, 1 failed' in t, 'What the agent did, step by step (3)' in t, 'Matched it to PO-30005.' in t, '| no tabs:', await pg.locator('.agent-tabs').count() == 0)
        print('ADMIN facts:', 'Technical details (administrators only)' in t, 'Done in 9.7 seconds' in t, '15279 in, 636 out' in t, 'reading limit 120,000 · tool rounds 10 · timeout 300 s · temperature 0' in t, 'run-fake-0001' in t)
        print('ACTIONS:', [x.strip() for x in await pg.locator('.agent-actions button').all_inner_texts()], [await x.get_attribute('aria-label') for x in await pg.locator('.agent-actions .agent-ib').all()], '| no h-scroll:', await pg.evaluate(hs))
        await pg.screenshot(path=OUT+'agents-try-answer.png', full_page=True)
        # Save as test case: the right answer starts as the agent's decision
        await pg.click('[data-testid=agent-save]'); await pg.wait_for_timeout(400)
        print('SAVE sheet:', await pg.input_value('.sheet .field:has-text("The right answer") input') == 'approve', (await pg.input_value('.sheet .field:has-text("Name") input')).startswith('Please check invoice'))
        await pg.fill('.sheet .field:has-text("The right answer") input', 'reject'); await pg.click('.sheet .mcp-tick input')
        await pg.click('.sheet button:has-text("Save test case")'); await pg.wait_for_timeout(800)
        sv=M.MCP['saved'][-1]; print('SAVED:', sv['turn'] == 1 and sv['expected'] == {'decision': 'reject'} and sv['important'] is True, await pg.get_attribute('[data-testid=agent-save]', 'aria-label') == 'Saved as a test case')
        # Follow up (icon) opens the conversation view
        await pg.click('[data-testid=agent-follow]'); await pg.wait_for_timeout(400)
        print('CONVERSATION view:', 'Conversation' in await pg.inner_text('.agent-view-h'), await pg.locator('.agent-convo li').count() == 1, await pg.locator('.agent-follow textarea').count() == 1)
        await pg.fill('.agent-follow textarea', 'Why approve?'); await pg.click('[data-testid=agent-send]'); await pg.wait_for_timeout(900)
        turns=calls('/agent-builder/agents/invoice-check/draft/try/s-1/turns', 'POST'); print('TURN:', len(turns) == 1 and turns[0][3] == {'message': 'Why approve?'}, 'Follow-up answered: Why approve?' in await pg.inner_text('.screen'), await pg.locator('.agent-convo li').count() == 2)
        await pg.screenshot(path=OUT+'agents-conversation.png', full_page=True)
        # Back to Try it, then Try again: a new session with the same input and file
        await pg.click('.agent-back'); await pg.wait_for_timeout(200)
        await pg.click('[data-testid=agent-again]'); await pg.wait_for_timeout(1000)
        st=[c for c in calls('/agent-builder/agents/invoice-check/draft/try', 'POST') if c[1] == '/agent-builder/agents/invoice-check/draft/try']
        print('TRY AGAIN:', len(st) == 2 and st[1][3].get('message', '').startswith('Please check') and st[1][3].get('files') == start.get('files'), M.MCP['tries']['s-1']['ended'], await pg.get_attribute('[data-testid=agent-save]', 'aria-label') == 'Save as test case')
        # The menu: Try it, Conversation, Run all cases, New test
        await pg.click('[data-testid=agent-menu]'); await pg.wait_for_timeout(400)
        print('MENU items:', [x.split('\n')[0] for x in await pg.locator('.agent-menu-i').all_inner_texts()])
        await pg.screenshot(path=OUT+'agents-menu-sheet.png')
        await pg.click('.agent-menu-i:has-text("Run all cases")'); await pg.wait_for_timeout(900)
        t=await pg.inner_text('.screen'); print('CASES view:', '3 cases' in t, 'published version (version 6)' in t, await pg.locator('[data-testid=agent-run-all]').count() == 1)
        await pg.click('[data-testid=agent-run-all]'); await pg.wait_for_timeout(700)
        print('EVAL start:', M.MCP['evalStarts'][-1] == {'version_id': 'v-inv-6'}, 'Running 0 of 2 cases' in await pg.inner_text('.screen') or 'Running 1 of 2 cases' in await pg.inner_text('.screen'))
        await pg.wait_for_timeout(9500)
        t=await pg.inner_text('.screen')
        print('EVAL done:', 'Finished' in t, '50%' in t, 'Correct decisions' in t, 'Needs 90%' in t, 'Three chairs' in t, 'Large desk order' in t, 'Right' in t, 'Different' in t, 'Run all cases again' in t)
        await pg.screenshot(path=OUT+'agents-cases-done.png', full_page=True)
        await pg.click('.agent-case:has-text("Large desk order")'); await pg.wait_for_timeout(600)
        t=await pg.inner_text('.sheet'); print('WHY sheet:', 'reject' in t, 'approve' in t, 'limit table' in t, 'Expected' in t)
        await pg.click('.sheet-backdrop', position={'x': 10, 'y': 10}); await pg.wait_for_timeout(300)
        # New test from the menu: an empty form, the session ended
        await pg.click('[data-testid=agent-menu]'); await pg.wait_for_timeout(300); await pg.click('.agent-menu-i:has-text("New test")'); await pg.wait_for_timeout(400)
        print('NEW test:', await pg.input_value('.agent-compose textarea') == '', M.MCP['tries']['s-2']['ended'], await pg.locator('.agent-desc').count() == 0)
        # Leaving ends the session
        await pg.goto(URL+'#/app/agents'); await pg.wait_for_timeout(700)
        # A slow turn answers "running": the page reads the session until it is done
        M.MCP['slow']=True
        await pg.click('.agent-card:has-text("RFQ Qualify")'); await pg.wait_for_timeout(900)
        print('RFQ field input:', await pg.locator('.agent-compose .field input').count() == 1, 'Email' in await pg.inner_text('.agent-compose'))
        await pg.fill('.agent-compose .field input', 'buyer@example.com'); await pg.click('[data-testid=agent-run]'); await pg.wait_for_timeout(700)
        print('RUNNING shown:', 'The agent is working on it' in await pg.inner_text('.screen') and await pg.locator('.agent-compose').count() == 0, calls('/agent-builder/agents/rfq-qualify/draft/try', 'POST')[0][3].get('fields') == {'email': 'buyer@example.com'})
        await pg.wait_for_timeout(7000)
        print('POLLED to done:', 'matches the purchase order' in await pg.inner_text('.screen'), len([c for c in M.STATE['calls'] if c[0] == 'GET' and c[1].startswith('/agent-builder/agents/rfq-qualify/draft/try/s-')]) >= 2)
        M.MCP['slow']=False
        # Chat agent: no composer, sends to the web
        await pg.goto(URL+'#/app/agents/leave-chat'); await pg.wait_for_timeout(900)
        t=await pg.inner_text('.screen'); print('CHAT agent:', 'chat agent' in t, 'dev.ezofis.com' in t, await pg.locator('.agent-compose').count() == 0)
        # No permission to try
        M.MCP['agentStatus']['permissions']=['view']
        await pg.goto(URL+'#/welcome'); await pg.goto(URL+'#/app/agents'); await pg.reload(); await pg.wait_for_timeout(1000)
        print('NO create permission:', 'trying them needs permission' in await pg.inner_text('.screen'))
        M.MCP['agentStatus']['permissions']=['view', 'create', 'edit']
        # Try an agent in the EZOFIS Assistant chat
        await pg.goto(URL+'#/app/home'); await pg.reload(); await pg.wait_for_timeout(1000)
        await pg.click('.asst-plus'); await pg.wait_for_timeout(300)
        await pg.click('.asst-act:has-text("Try an agent")'); await pg.wait_for_timeout(1000)
        t=await pg.inner_text('.sheet'); print('CHAT picker:', 'Invoice check' in t and 'RFQ Qualify' in t, 'Leave request chat' not in t, 'dev.ezofis.com' in t)
        await pg.click('.sheet .ask-pick:has-text("Invoice check")'); await pg.wait_for_timeout(700)
        t=await pg.inner_text('.screen'); print('CHAT intro:', "You're now trying Invoice check" in t, 'Trying Invoice check' in t, await pg.locator('[data-testid=chat-agent-attach]').count() == 1)
        n0=len(M.MCP['tries'])
        await pg.fill('.ask-input', 'Please check invoice INV-2026-3005.')
        await pg.set_input_files('.ask-form input[type=file]', files=[{'name': 'invoice.pdf', 'mimeType': 'application/pdf', 'buffer': M.PDF}])
        print('CHAT file chip:', 'invoice.pdf' in await pg.inner_text('.ask-files'))
        await pg.click('.ask-send'); await pg.wait_for_timeout(1200)
        sid=f's-{n0+1}'; tb=M.MCP['tries'][sid]['bodies'][0]
        t=await pg.inner_text('.screen')
        print('CHAT run:', tb.get('message') == 'Please check invoice INV-2026-3005.' and tb.get('target') == 'published' and len(tb.get('files') or []) == 1, 'matches the purchase order' in t, 'Decision' in t and 'approve' in t, 'Checks: 1 passed, 1 failed' in t, 'invoice.pdf' in await pg.inner_text('.ask-me'), '[]' not in t)
        await pg.screenshot(path=OUT+'chat-agent-answer.png', full_page=True)
        await pg.click('[data-testid=chat-agent-full]'); await pg.wait_for_timeout(400)
        t=await pg.inner_text('.sheet'); print('CHAT full result:', 'What the agent decided' in t, 'Office chair' in t, 'What the agent did, step by step (3)' in t)
        await pg.click('.sheet-backdrop', position={'x': 10, 'y': 10}); await pg.wait_for_timeout(300)
        await pg.fill('.ask-input', 'Why approve?'); await pg.click('.ask-send'); await pg.wait_for_timeout(1000)
        print('CHAT follow-up:', M.MCP['tries'][sid]['bodies'][-1] == {'message': 'Why approve?'}, 'Follow-up answered: Why approve?' in await pg.inner_text('.screen'))
        await pg.locator('[data-testid=chat-agent-again]').last.click(); await pg.wait_for_timeout(1000)
        print('CHAT try again:', M.MCP['tries'][sid]['ended'], f's-{n0+2}' in M.MCP['tries'] and M.MCP['tries'][f's-{n0+2}']['bodies'][0].get('message') == 'Why approve?')
        await pg.click('[data-testid=chat-agent-bar] button'); await pg.wait_for_timeout(300)
        print('CHAT stop trying:', await pg.locator('[data-testid=chat-agent-bar]').count() == 0, M.MCP['tries'][f's-{n0+2}']['ended'], await pg.locator('[data-testid=chat-agent-pick]').count() == 1)
        await pg.click('.ask-new'); await pg.wait_for_timeout(300)
        print('CHAT empty lists agents:', await pg.locator('[data-testid=chat-agents] .ask-pick').count() == 2)
        # Settings: MCP connections and Help & docs
        await pg.goto(URL+'#/app/settings'); await pg.wait_for_timeout(900)
        t=await pg.inner_text('.screen'); print('SETTINGS:', 'MCP connections' in t, 'Help & docs' in t, 'docs.ezofis.com' in t, 'help.ezofis.com' not in t)
        await pg.screenshot(path=OUT+'settings-mcp-docs.png', full_page=True)
        await pg.click('.setting-row:has-text("Help & docs")'); await pg.wait_for_timeout(200); print('SETTINGS help → docs:', (await pg.evaluate("window.__opened"))[-1] == 'https://docs.ezofis.com/')
        await pg.click('.setting-row:has-text("MCP connections")'); await pg.wait_for_timeout(1000)
        t=await pg.inner_text('.screen'); print('MCP off:', 'Off for your organization' in t, 'Allow MCP for this organization' in t, 'Before you turn it on' in t, 'CONNECT YOUR CODING ASSISTANT' not in t.upper())
        await pg.screenshot(path=OUT+'mcp-off.png', full_page=True)
        # Switching on needs the notice ticked
        await pg.click('button[role=switch][aria-label="Allow MCP for this organization"]'); await pg.wait_for_timeout(200)
        print('SAVE blocked until ticked:', await pg.locator('button.btn.primary:has-text("Save")').is_disabled(), 'Tick the notice' in await pg.inner_text('.screen'))
        await pg.click('.notice .mcp-tick input'); await pg.click('.mcp-tools .mcp-tick:has-text("Admin") input')
        await pg.click('button.btn.primary:has-text("Save")'); await pg.wait_for_timeout(1000)
        put=M.MCP['puts'][-1]
        print('PUT:', put['enabled'] is True, put['acknowledge_notice'] is True, put['roles'] == ['r-admin'], 'admin' not in put['toolsets_allowed'] and len(put['toolsets_allowed']) == 10, put['read_only_keys'] is False)
        t=await pg.inner_text('.screen'); print('MCP on:', 'On for your organization' in t, 'mcp.ezofis.com/mcp' in t, 'Accepted by Student Lawyer' in t, 'CONNECT YOUR CODING ASSISTANT' in t.upper(), 'MY MCP KEYS' in t.upper())
        print('KEYS only MCP scopes:', 'Playground' not in t)
        await pg.click('.mcp-seg button:has-text("Codex")'); await pg.wait_for_timeout(200)
        print('CODEX setup:', 'bearer_token_env_var = "EZOFIS_MCP_KEY"' in await pg.inner_text('.screen'))
        # Create a key: the secret shows once
        await pg.click('button:has-text("Create a key")'); await pg.fill('.mcp-step input.input', 'My laptop'); await pg.click('.mcp-seg button:has-text("Read and write")'); await pg.click('.mcp-seg button:has-text("90 days")')
        await pg.click('button:has-text("Create key")'); await pg.wait_for_timeout(900)
        post=calls('/playground/keys', 'POST')[-1][3]; t=await pg.inner_text('.screen')
        print('KEY created:', post == {'name': 'My laptop', 'scope': 'mcp', 'daysValid': 90}, 'ezm_FAKE_SECRET_FOR_TESTS_ONLY' in t, "won't see it again" in t, 'My laptop' in t)
        await pg.screenshot(path=OUT+'mcp-on-key.png', full_page=True)
        await pg.click("button:has-text(\"I've copied it\")"); await pg.wait_for_timeout(200)
        print('SECRET gone:', 'ezm_FAKE_SECRET_FOR_TESTS_ONLY' not in await pg.inner_text('.screen'), 'FAKE_SECRET' not in await pg.evaluate("JSON.stringify(localStorage)"))
        await pg.click('.mcp-key:has-text("My laptop") button:has-text("Revoke")'); await pg.wait_for_timeout(300); await pg.click('.sheet .btn.danger'); await pg.wait_for_timeout(800)
        print('KEY revoked:', bool(calls('/playground/keys/k-2', 'DELETE')), 'My laptop' not in await pg.inner_text('.screen'))
        # Not an admin: no organization switch
        M.MCP['admin']=False
        await pg.goto(URL+'#/app/settings'); await pg.goto(URL+'#/app/settings/mcp'); await pg.wait_for_timeout(1000)
        t=await pg.inner_text('.screen'); print('NON-admin:', 'Allow MCP for this organization' not in t, 'CONNECT YOUR CODING ASSISTANT' in t.upper())
        M.MCP['admin']=True
        # Arabic and 320 px
        await pg.set_viewport_size({'width': 320, 'height': 700}); await pg.evaluate("localStorage.setItem('ezofis.lang','ar')")
        await pg.goto(URL+'#/app/agents'); await pg.reload(); await pg.wait_for_timeout(1000)
        print('AR agents:', await pg.evaluate("document.documentElement.dir") == 'rtl', 'الوكلاء' in await pg.inner_text('.screen'), '| no h-scroll at 320:', await pg.evaluate(hs))
        await pg.screenshot(path=OUT+'agents-ar-320.png')
        await pg.goto(URL+'#/app/settings/mcp'); await pg.wait_for_timeout(1000); print('AR mcp no h-scroll at 320:', await pg.evaluate(hs))
        await pg.evaluate("localStorage.setItem('ezofis.lang','en')")
        # Tablet rail shows Agents
        await pg.set_viewport_size({'width': 1024, 'height': 768}); await pg.goto(URL+'#/app/agents'); await pg.reload(); await pg.wait_for_timeout(1000)
        print('RAIL Agents:', 'Agents' in await pg.inner_text('.rail'))
        await pg.screenshot(path=OUT+'agents-1024.png')
        print('errors', errs); await b.close()
asyncio.run(main())
