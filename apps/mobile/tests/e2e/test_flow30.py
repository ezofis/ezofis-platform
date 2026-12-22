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
        print('MENU:', items)
        await pg.screenshot(path=OUT+'agents-menu.png')
        await pg.click('.drawer-item:has-text("Help & docs")'); await pg.wait_for_timeout(300)
        print('MENU help → docs:', (await pg.evaluate("window.__opened"))[-1] == 'https://docs.ezofis.com/')
        await pg.click('.menu-btn'); await pg.wait_for_timeout(300); await pg.click('.drawer-item:has-text("Agents")'); await pg.wait_for_timeout(1000)
        t=await pg.inner_text('.screen')
        print('AGENTS list:', 'Invoice check' in t, 'RFQ Qualify' in t, 'Leave request chat' in t, 'Version 6' in t, 'EZOFIS' in t, '3 ready to try' in t, '| no h-scroll:', await pg.evaluate(hs))
        await pg.screenshot(path=OUT+'agents-list.png')
        # Try it: message + a file, answer with checks and steps
        await pg.click('.agent-card:has-text("Invoice check")'); await pg.wait_for_timeout(900)
        t=await pg.inner_text('.screen'); print('AGENT page:', 'Invoice check' in t, 'published version as a test' in t, 'Add a file' in t, await pg.locator('textarea').count() == 1)
        await pg.click('button:has-text("Run")'); await pg.wait_for_timeout(300)
        print('EMPTY run refused:', 'Write a message or add a file first.' in await pg.inner_text('.screen'), not calls('/agent-builder/agents/invoice-check/draft/try', 'POST'))
        await pg.fill('textarea', 'Please check invoice INV-2026-3005 from Vertex Supply.')
        await pg.set_input_files('input[type=file]', files=[{'name': 'invoice.pdf', 'mimeType': 'application/pdf', 'buffer': M.PDF}])
        await pg.wait_for_timeout(200); print('FILE listed:', 'invoice.pdf' in await pg.inner_text('.agent-compose'))
        await pg.click('button:has-text("Run")'); await pg.wait_for_timeout(1200)
        start=calls('/agent-builder/agents/invoice-check/draft/try', 'POST')[0][3]
        print('START body:', start.get('target') == 'published', start.get('message', '').startswith('Please check'), start.get('files') == [{'blob_path': 'test-files/t1/invoice.pdf', 'name': 'invoice.pdf'}], len(calls('/agent-builder/test-files', 'POST')) == 1)
        t=await pg.inner_text('.screen')
        print('ANSWER:', 'Running the published version (6)' in t, 'matches the purchase order' in t, 'Decision' in t, 'approve' in t, 'Invoice amount' in t, '949.2' in t, 'po_matched' in t,
              '| hidden/tech left out:', 'hidden insight' not in t and 'debug' not in t.lower(), '| checks:', 'The invoice total matches the lines.' in t and 'The due date is in the past.' in t, '| done pill:', 'Done' in t)
        await pg.click('button:has-text("How it got there")'); await pg.wait_for_timeout(200); print('STEPS:', 'Matched it to PO-30005.' in await pg.inner_text('.screen'))
        await pg.screenshot(path=OUT+'agents-try-answer.png', full_page=True)
        # Follow-up in the same session
        print('FOLLOW-UP box:', 'FOLLOW UP' in (await pg.inner_text('.agent-compose')).upper(), await pg.locator('.agent-compose input[type=file]').count() == 0)
        await pg.fill('textarea', 'Why approve?'); await pg.click('.agent-compose button:has-text("Send")'); await pg.wait_for_timeout(900)
        turns=calls('/agent-builder/agents/invoice-check/draft/try/s-1/turns', 'POST'); print('TURN:', len(turns) == 1 and turns[0][3] == {'message': 'Why approve?'}, 'Follow-up answered: Why approve?' in await pg.inner_text('.screen'))
        # Leaving ends the session
        await pg.click('button[aria-label="Back"]:visible'); await pg.wait_for_timeout(700)
        print('LEAVE ends session:', M.MCP['tries']['s-1']['ended'], bool(calls('/agent-builder/agents/invoice-check/draft/try/s-1', 'DELETE')))
        # A slow turn answers "running": the page reads the session until it is done
        M.MCP['slow']=True
        await pg.click('.agent-card:has-text("RFQ Qualify")'); await pg.wait_for_timeout(900)
        print('RFQ field input:', await pg.locator('.agent-compose .field input').count() == 1, 'Email' in await pg.inner_text('.agent-compose'))
        await pg.fill('.agent-compose .field input', 'buyer@example.com'); await pg.click('button:has-text("Run")'); await pg.wait_for_timeout(700)
        print('RUNNING shown:', 'Working on it' in await pg.inner_text('.screen'), calls('/agent-builder/agents/rfq-qualify/draft/try', 'POST')[0][3].get('fields') == {'email': 'buyer@example.com'})
        await pg.wait_for_timeout(7000)
        print('POLLED to done:', 'matches the purchase order' in await pg.inner_text('.screen'), len(calls('/agent-builder/agents/rfq-qualify/draft/try/s-2', 'GET')) >= 2)
        M.MCP['slow']=False
        # Chat agent: no composer, sends to the web
        await pg.goto(URL+'#/app/agents/leave-chat'); await pg.wait_for_timeout(900)
        t=await pg.inner_text('.screen'); print('CHAT agent:', 'chat agent' in t, 'dev.ezofis.com' in t, await pg.locator('.agent-compose').count() == 0)
        # No permission to try
        M.MCP['agentStatus']['permissions']=['view']
        await pg.goto(URL+'#/welcome'); await pg.goto(URL+'#/app/agents'); await pg.reload(); await pg.wait_for_timeout(1000)
        print('NO create permission:', 'trying them needs permission' in await pg.inner_text('.screen'))
        M.MCP['agentStatus']['permissions']=['view', 'create', 'edit']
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
