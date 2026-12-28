import os
import asyncio, json, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import wfmock as M
from test_flow1 import handler, SESSION, URL
from playwright.async_api import async_playwright
# Every screen fits: no text outside its button or pill, nothing past the screen edge, no one-line text cut off
# without "…" (fit_check.js). Phones (320, 390), tablet (1024), and the longer French and right-to-left Arabic texts
# on the smallest phone. Mock only. A wider sweep (360, 768 too): W=320,360,390,768,1024 L=en,fr,ar python3 <this file>
CHECK = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fit_check.js')).read()
SIGNED_IN = ['#/app/home', '#/app/dashboard', '#/app/inbox', '#/app/inbox?tab=completed', '#/app/inbox/' + M.EXP + '~inst-exp-2',
             '#/app/inbox/' + M.AP + '~inst-ap-1', '#/app/new', '#/app/new/' + M.EXP, '#/app/ask', '#/app/folders', '#/app/folders/r/repo-ap',
             '#/app/folders/r/repo-ap?tab=files', '#/app/sign', '#/app/sign/sr-9', '#/app/upload', '#/app/upload?repo=repo-hr',
             '#/app/review?repo=repo-ap', '#/app/notifications', '#/app/settings', '#/app/settings/mcp', '#/app/agents', '#/app/agents/invoice-check']
SIGNED_OUT = ['#/welcome', '#/login']
RUNS = [(l, w) for l in os.environ.get('L', 'en').split(',') for w in map(int, os.environ.get('W', '320,390,1024').split(','))] if os.environ.get('W') or os.environ.get('L') \
       else [('en', 320), ('en', 390), ('en', 1024), ('fr', 320), ('ar', 320)]
async def main():
    found = {}
    async with async_playwright() as p:
        b = await p.chromium.launch(); errs = []
        for lang, w in RUNS:
            ctx = await b.new_context(viewport={'width': w, 'height': 800 if w < 700 else 1000}); await ctx.route('https://dev.ezofis.com/**', handler)
            pg = await ctx.new_page(); pg.on('pageerror', lambda e: errs.append(str(e)))
            await pg.goto(URL + '#/welcome'); await pg.evaluate(f"localStorage.clear(); localStorage.setItem('ezofis.lang', '{lang}')")
            for r in SIGNED_OUT + [None] + SIGNED_IN:
                if r is None: await pg.evaluate(f"localStorage.setItem('ezofis.session', {json.dumps(SESSION)})"); continue
                await pg.goto(URL + r); await pg.reload(); await pg.wait_for_timeout(1200)
                for x in await pg.evaluate(CHECK): found.setdefault((r, x), []).append(f'{lang} {w}')
            await ctx.close()
        await b.close()
    for (r, x), where in sorted(found.items()): print('DOES NOT FIT:', r, '|', x, '|', ', '.join(where))
    print('FIT all screens:', not found, f'({len(SIGNED_IN) + len(SIGNED_OUT)} screens x {len(RUNS)} sizes/languages)')
    print('errors', errs)
asyncio.run(main())
