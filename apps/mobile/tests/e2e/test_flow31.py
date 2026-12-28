import os
import asyncio, json, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import wfmock as M
from test_flow1 import handler, SESSION, URL, OUT
from playwright.async_api import async_playwright
# Request title from the workflow settings (settings.general.requestTitleFields / requestTitleField, as the web): the
# configured field (its id, or a label in older workflows) with a value replaces the request number in the inbox list and on the request page; the
# request number stays under it and in search. A workflow without the setting keeps the request number. Mock only.
async def main():
    g = M.META[M.AP]['workflowJson']['settings']['general']
    g['requestTitleField'] = 'kv1'   # the form field's id, as the workflow builder saves it (REQ-193 leaves it empty:
                                     # an AP workflow then shows the invoice number, as the web)
    for r in M.STATE['inbox']:
        if r.get('referenceNumber') == 'REQ-194': r['formData'] = {'kv1': 'INV-FORM-0001'}
    async with async_playwright() as p:
        b = await p.chromium.launch(); ctx = await b.new_context(viewport={'width': 360, 'height': 780}); await ctx.route('https://dev.ezofis.com/**', handler)
        pg = await ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(URL + '#/welcome'); await pg.evaluate(f"localStorage.setItem('ezofis.session', {json.dumps(SESSION)})")
        await pg.goto(URL + '#/app/inbox'); await pg.reload(); await pg.wait_for_timeout(1500)
        heads = [' '.join(x.split()) for x in await pg.locator('.card .ct').all_inner_texts()]
        print('TITLES:', any(h.startswith('INV-FORM-0001') for h in heads), any(h.startswith('INV-2026-3005') for h in heads), '| no REQ-194 / REQ-193 as title:', not any(h.startswith(('REQ-194', 'REQ-193')) for h in heads), '| other workflow keeps the number:', any(h.startswith('EXP-2026-92') for h in heads))
        await pg.screenshot(path=OUT + 'request-title-list.png')
        await pg.goto(URL + '#/app/inbox/' + M.AP + '~inst-ap-1'); await pg.wait_for_timeout(1200)
        print('DETAIL header:', await pg.inner_text('.topbar-title .t') == 'INV-FORM-0001', 'REQ-194' in await pg.inner_text('.topbar-title .s'))
        print('errors', errs); await b.close()
asyncio.run(main())
