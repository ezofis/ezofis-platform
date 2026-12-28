import os
import asyncio, json, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import wfmock as M
from test_flow1 import handler, SESSION, URL, OUT
from playwright.async_api import async_playwright
# 6.3.5: long choice options stay inside the form, the notification cards keep delete inside the card,
# and Share on a repository file opens EZOFIS sharing (by email, like the web app) instead of "not available".
FIT = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fit_check.js')).read()
LONG = 'admin@example.com,board.review@example.com,legal.team@example.com'

async def main():
    fields = M.FORMS['form-exp']['formJson']['panels'][0]['fields']
    fields.insert(1, {'id': 'rev1', 'label': 'Reviewer', 'type': 'MULTIPLE_CHOICE', 'settings': {'specific': {'optionsType': 'CUSTOM', 'separateOptionsUsing': 'NEWLINE', 'customOptions': LONG + '\nboard.review@example.com,admin@example.com'}}})
    async with async_playwright() as p:
        b = await p.chromium.launch(); errs = []
        for w in (320, 390):
            ctx = await b.new_context(viewport={'width': w, 'height': 700}); await ctx.route('https://dev.ezofis.com/**', handler)
            pg = await ctx.new_page(); pg.on('pageerror', lambda e: errs.append(str(e)))
            await pg.goto(URL + '#/welcome'); await pg.evaluate(f"localStorage.setItem('ezofis.session', {json.dumps(SESSION)})")
            await pg.goto(URL + '#/app/new/' + M.EXP); await pg.reload(); await pg.wait_for_timeout(1800)
            ch = pg.locator('.choice-row .chip', has_text='board.review@example.com').first
            box = await ch.bounding_box(); row = await pg.locator('.choice-row').first.bounding_box()
            print(w, 'OPTIONS shown:', await pg.locator('.choice-row .chip').count() >= 2, '| inside the form:', box and row and box['x'] + box['width'] <= row['x'] + row['width'] + 1)
            await ch.scroll_into_view_if_needed(); await pg.screenshot(path=OUT + f'options-{w}.png')
            print(w, 'NEW REQUEST fits:', await pg.evaluate(FIT))
            await pg.goto(URL + '#/app/notifications'); await pg.wait_for_timeout(1200)
            cards = await pg.evaluate("""() => [...document.querySelectorAll('.notif-row')].map((r) => { const c = r.getBoundingClientRect(); const d = r.querySelector('.notif-del'); const x = d && d.getBoundingClientRect();
              return !x || (x.left >= c.left && x.right <= c.right && x.top >= c.top && x.bottom <= c.bottom); })""")
            print(w, 'NOTIFS delete inside each card:', len(cards) > 0 and all(cards), '| mark all read by the first label:', await pg.locator('.notif-sec .notif-all').count() == 1, '| none in the top bar:', await pg.locator('.topbar .text-btn').count() == 0)
            await pg.screenshot(path=OUT + f'notifs-{w}.png')
            print(w, 'NOTIFS fit:', await pg.evaluate(FIT))
            await ctx.close()
        # Share on a repository file → EZOFIS share sheet → POST .../items/{id}/share
        ctx = await b.new_context(viewport={'width': 390, 'height': 844}); await ctx.route('https://dev.ezofis.com/**', handler)
        pg = await ctx.new_page(); pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(URL + '#/welcome'); await pg.evaluate(f"localStorage.setItem('ezofis.session', {json.dumps(SESSION)})")
        await pg.goto(URL + '#/app/folders/r/repo-ap?tab=files'); await pg.reload(); await pg.wait_for_timeout(1800)
        await pg.locator('button.file-row[aria-label^="Open "]').first.click(); await pg.wait_for_timeout(1500)
        await pg.click('.fv-bar button[aria-label="Share"]'); await pg.wait_for_timeout(400)
        t = await pg.inner_text('body')
        print('SHARE opens EZOFIS sharing:', 'People inside or outside your company' in t, '| no "not available":', "Sharing isn't available" not in t)
        await pg.fill('#sh-email', 'reviewer@example.com'); await pg.click('.sheet button.btn.primary:has-text("Share")'); await pg.wait_for_timeout(800)
        sent = M.STATE.get('shares', [])
        print('SHARE sent:', bool(sent) and sent[-1].get('email') == 'reviewer@example.com', '| shown:', 'SHARED NOW' in (await pg.inner_text('body')).upper())
        await pg.screenshot(path=OUT + 'share-sheet.png')
        await b.close()
        print('errors', errs)

asyncio.run(main())
