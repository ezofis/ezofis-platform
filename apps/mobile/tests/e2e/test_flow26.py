import os
import asyncio, json, sys, re
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import wfmock as M
from test_flow1 import handler, SESSION, URL, OUT
from playwright.async_api import async_playwright
# Polish: long workflow action labels fit, Refresh spins until the API answers, no Copy on AI answers,
# long search text ends with "…". Mock only, no live calls.
LONG_ACT = 'Approve and send to finance for final payment processing'
LONG_Q = 'invoice from northwind traders for the march consignment shipped to warehouse'
for r in M.META[M.EXP]['workflowJson']['rules']:
    if r.get('proceedAction') == 'Approve': r['proceedAction'] = r['action'] = LONG_ACT
SLOW = {'on': False}
async def slow_handler(route):
    if SLOW['on'] and 'inbox' in route.request.url.lower(): await asyncio.sleep(2.0)
    return await handler(route)
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(); ctx=await b.new_context(viewport={'width':390,'height':844}); await ctx.route('https://cloud.ezofis.com/**',slow_handler)
        pg=await ctx.new_page(); errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(URL+'#/welcome'); await pg.evaluate(f"localStorage.setItem('ezofis.session', {json.dumps(SESSION)})")
        # 19: long action label
        for w in (390, 320):
            await pg.set_viewport_size({'width': w, 'height': 760})
            await pg.goto(URL+'#/app/inbox/'+M.EXP+'~inst-exp-2'); await pg.reload(); await pg.wait_for_timeout(1500)
            fit = await pg.evaluate("""() => [...document.querySelectorAll('.actionbar .act-btn')].map(b => { const l = b.querySelector('.act-label'); const lh = parseFloat(getComputedStyle(l).lineHeight); return { t: b.title, fits: b.scrollWidth <= b.clientWidth + 1 && l.getBoundingClientRect().height <= lh * 3 + 2, lines: Math.round(l.getBoundingClientRect().height / lh), full: l.scrollHeight <= l.clientHeight + 1 }; })""")
            longb = [f for f in fit if f['t'] == LONG_ACT]
            print(f'ACTIONS {w}: long label shown:', bool(longb), '| no label wider than its button, <= 3 lines:', all(f['fits'] for f in fit), '| lines:', [f['lines'] for f in fit], '| long label in full at 390:', all(f['full'] for f in longb) if w == 390 else 'n/a (ends with …)')
            await pg.screenshot(path=OUT+f'actions-long-{w}.png')
        await pg.set_viewport_size({'width': 390, 'height': 844})
        # 20: refresh spins until the slow inbox call answers
        await pg.goto(URL+'#/app/inbox'); await pg.wait_for_timeout(1500)
        SLOW['on'] = True
        await pg.click('button[aria-label="Refresh"]'); await pg.wait_for_timeout(300)
        s1 = await pg.locator('.icon-btn.spinning[aria-busy="true"]').count() == 1
        await pg.wait_for_timeout(1000); s2 = await pg.locator('.icon-btn.spinning').count() == 1
        await pg.wait_for_timeout(2500); s3 = await pg.locator('.icon-btn.spinning').count() == 0
        SLOW['on'] = False
        print('REFRESH spins at once / still while waiting / stops after the answer:', s1, s2, s3, '| label back:', await pg.locator('button[aria-label="Refresh"]').count() == 1)
        await pg.click('button[aria-label="Refresh"]'); await pg.wait_for_timeout(200); s4 = await pg.locator('.icon-btn.spinning').count() == 1
        await pg.wait_for_timeout(1200); print('REFRESH fast answer still shows a short spin then stops:', s4, await pg.locator('.icon-btn.spinning').count() == 0)
        # 21: no Copy on AI answers
        await pg.goto(URL+'#/app/ask?q='+'show%20invoices%20from%20vertex'); await pg.wait_for_timeout(2000)
        t = await pg.inner_text('.main')
        print('ASK answer shown:', await pg.locator('.ask-tag').count() > 0, '| no Copy:', await pg.locator('.ask-tool').count() == 0 and 'Copy' not in t)
        # 22: long folder search ends with "…"
        await pg.goto(URL+'#/app/folders/r/repo-ap'); await pg.wait_for_timeout(1200)
        await pg.click('button[aria-label^="Search"]'); await pg.keyboard.type(LONG_Q); await pg.wait_for_timeout(1200)
        e = await pg.inner_text('.empty'); quoted = re.search(r'“(.*)”', e)
        print('SEARCH long text clipped:', bool(quoted) and quoted.group(1).endswith('…') and len(quoted.group(1)) <= 50, '| no h-scroll:', await pg.evaluate("document.documentElement.scrollWidth <= innerWidth"))
        await pg.screenshot(path=OUT+'search-long.png')
        print('errors', errs); await b.close()
asyncio.run(main())
