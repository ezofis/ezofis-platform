import os
import asyncio, json, sys, re
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import wfmock as M
from test_flow1 import handler, SESSION, URL, OUT
from playwright.async_api import async_playwright
# Assistant landing (design "B · Minimal") and the side menu, signed in against the mock (no live calls).
def chats(): return M.STATE.get('chat', [])
async def no_hscroll(pg): return await pg.evaluate("document.documentElement.scrollWidth <= innerWidth")
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(); ctx=await b.new_context(viewport={'width':390,'height':844}); await ctx.route('https://dev.ezofis.com/**',handler)
        pg=await ctx.new_page(); errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(URL+'#/welcome'); await pg.evaluate(f"localStorage.setItem('ezofis.session', {json.dumps(SESSION)})")
        await pg.goto(URL+'#/app/home'); await pg.reload(); await pg.wait_for_timeout(1500)
        t=await pg.inner_text('.asst')
        status=' '.join((await pg.inner_text('.asst-status')).split())
        print('LANDING greeting:', bool(re.search(r'Good (morning|afternoon|evening), ', t)), '| status:', status)
        print('LANDING counts from the API:', bool(re.search(r'\d+ requests are waiting for you, 2 new today\.', status)), '| to sign line:', 'to sign' in status)
        print('LANDING actions hidden by default:', await pg.locator('.asst-act').count() == 0, '| + collapsed:', await pg.get_attribute('.asst-plus', 'aria-expanded') == 'false')
        await pg.click('.asst-plus'); await pg.wait_for_timeout(300)
        print('LANDING + shows actions:', await pg.locator('.asst-act').all_inner_texts(), '| expanded:', await pg.get_attribute('.asst-plus', 'aria-expanded') == 'true')
        await pg.screenshot(path=OUT+'landing-actions.png')
        await pg.click('.asst-plus'); await pg.wait_for_timeout(300); a1=await pg.locator('.asst-act').count() == 0
        await pg.click('.asst-plus'); await pg.wait_for_timeout(300); await pg.keyboard.press('Escape'); await pg.wait_for_timeout(300); a2=await pg.locator('.asst-act').count() == 0
        await pg.click('.asst-plus'); await pg.wait_for_timeout(300); await pg.mouse.click(195, 300); await pg.wait_for_timeout(300); a3=await pg.locator('.asst-act').count() == 0
        await pg.click('.asst-plus'); await pg.wait_for_timeout(300); await pg.click('.asst-composer input'); await pg.wait_for_timeout(300); a4=await pg.locator('.asst-act').count() == 0
        print('LANDING actions close on + / Escape / tap outside / typing:', a1, a2, a3, a4)
        print('LANDING no bottom tabs / no dashboard figures:', await pg.locator('.bottomnav').count() == 0, 'Quick actions' not in t, '| no h-scroll:', await no_hscroll(pg))
        await pg.screenshot(path=OUT+'landing.png')
        # first-level actions
        for label, want in (('Review my pending requests', '#/app/inbox'), ('Find a document', '#/app/ask'), ('Start a new request', '#/app/new')):
            await pg.goto(URL+'#/app/home'); await pg.wait_for_timeout(700); await pg.click('.asst-plus'); await pg.wait_for_timeout(300); await pg.click(f'.asst-act:has-text("{label}")'); await pg.wait_for_timeout(700)
            print(f'ACTION {label}:', pg.url.endswith(want))
        # the message box hands the question to the full chat
        await pg.goto(URL+'#/app/home'); await pg.wait_for_timeout(700)
        print('ASK send disabled when empty:', await pg.locator('.asst-send').is_disabled())
        n0=len(chats()); await pg.fill('.asst-composer input', 'show invoices from vertex'); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(1500)
        print('ASK opens the chat:', '#/app/ask' in pg.url, '| question sent once:', len(chats()) == n0 + 1 and chats()[-1].get('message') == 'show invoices from vertex')
        # menu: Assistant + Dashboard; Dashboard keeps the figures
        await pg.goto(URL+'#/app/home'); await pg.wait_for_timeout(700); await pg.click('.menu-btn'); await pg.wait_for_timeout(400)
        items=[' '.join((await x.inner_text()).split()) for x in await pg.locator('.drawer-item').all()]
        print('MENU:', items)
        print('MENU has Assistant + Dashboard, no Ask AI entry:', items[0] == 'Assistant' and [i for i in items if not i.startswith('Agents')][1] == 'Dashboard' and not any('Ask' in i for i in items))
        print('MENU no To sign / Notifications rows, Sign out at the bottom:', not any(i.startswith(('To sign', 'Notifications', 'Settings')) for i in items[:-1]), items[-1] == 'Sign out')
        print('MENU bell + settings in the header:', await pg.locator('.drawer-tool[aria-label^="Notifications"]').count() == 1, await pg.locator('.drawer-tool[aria-label="Settings"]').count() == 1)
        await pg.click('.drawer-item.signout'); await pg.wait_for_timeout(400)
        print('SIGN OUT asks first:', await pg.locator('.sheet:has-text("Sign out of EZOFIS?")').count() == 1, '| still signed in:', pg.url.endswith('#/app/home'))
        await pg.click('.sheet .btn:has-text("Cancel")'); await pg.wait_for_timeout(300)
        for u in ('#/app/inbox', '#/app/folders', '#/app/settings', '#/app/dashboard'):
            await pg.goto(URL+u); await pg.wait_for_timeout(700); print('ASSISTANT ✨ on', u, await pg.locator('.asst-btn').count() >= 1)
        await pg.click('.asst-btn'); await pg.wait_for_timeout(500); print('ASSISTANT ✨ opens the assistant:', '#/app/home' in pg.url)
        # suggestions follow the page the assistant was opened from (+ menu open on arrival)
        async def acts(): return [' '.join(x.split()) for x in await pg.locator('.asst-act').all_inner_texts()]
        for u, want, title in (('#/app/folders', 'Show documents uploaded this week', 'For your folders'), ('#/app/inbox', 'Which requests are overdue?', 'For your requests'), ('#/app/settings', 'Review my pending requests', None)):
            await pg.goto(URL+u); await pg.wait_for_timeout(700); await pg.click('.asst-btn'); await pg.wait_for_timeout(500)
            a=await acts(); h=await pg.locator('.asst-acts-h').all_inner_texts()
            print('PAGE-AWARE', u, '| open on arrival:', bool(a) if title else not a, '| title:', (h[0].lower() == title.lower()) if title else h == [], '| suggestion:', want in a if title else True)
            if title == 'For your folders': await pg.screenshot(path=OUT+'assistant-from-folders.png')
            if not title: await pg.click('.asst-plus'); await pg.wait_for_timeout(300); print('PAGE-AWARE generic on +:', want in await acts())
        n0=len(chats()); await pg.goto(URL+'#/app/folders'); await pg.wait_for_timeout(700); await pg.click('.asst-btn'); await pg.wait_for_timeout(500)
        await pg.click('.asst-act:has-text("Show documents uploaded this week")'); await pg.wait_for_timeout(1500)
        print('PAGE-AWARE question asked:', '#/app/ask' in pg.url, len(chats()) == n0 + 1 and chats()[-1].get('message') == 'Show documents uploaded this week')
        await pg.screenshot(path=OUT+'assistant-asked.png')
        await pg.goto(URL+'#/app/home'); await pg.wait_for_timeout(700)
        await pg.click('.menu-btn'); await pg.wait_for_timeout(400)
        await pg.click('.drawer-item:has-text("Dashboard")'); await pg.wait_for_timeout(1200)
        print('DASHBOARD old home:', pg.url.endswith('#/app/dashboard'), await pg.locator('.update-card').count() == 1)
        dash=await pg.inner_text('.screen')
        print('DASHBOARD only updates / quick actions / dashboard:', 'Quick actions' in dash, 'Dashboard' in dash, await pg.locator('.askai').count() == 0, 'Ask AI' not in dash, 'to sign' not in dash.lower())
        # small phone and tablet
        await pg.set_viewport_size({'width': 320, 'height': 568}); await pg.goto(URL+'#/app/home'); await pg.wait_for_timeout(800)
        print('320 composer visible:', await pg.locator('.asst-composer').is_visible(), '| no h-scroll:', await no_hscroll(pg))
        await pg.set_viewport_size({'width': 1024, 'height': 768}); await pg.wait_for_timeout(400)
        print('1024 rail:', [' '.join(x.split()) for x in await pg.locator('.rail-item').all_inner_texts()][:2], '| no ☰:', not await pg.locator('.menu-btn').first.is_visible())
        print('errors', errs); await b.close()
asyncio.run(main())
