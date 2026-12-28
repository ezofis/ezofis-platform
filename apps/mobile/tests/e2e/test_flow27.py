import os
import asyncio, json, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import wfmock as M
from test_flow1 import handler, SESSION, URL, OUT, H
from playwright.async_api import async_playwright
# Signed-out screens: Welcome (first time) and Welcome back (remembered account), and "Continue as …" going straight
# to the password of the last organization. Mock only; fake @example.com data.
EMAIL = 'student.lawyer@example.com'
TENANTS = {'tenants': [{'tenantId': 't0', 'name': 'Other Org', 'role': 'User', 'databaseName': 'never-show'}, {'tenantId': 't1', 'name': 'EZOFIS Admin', 'role': 'Lawyers'}], 'requiresOrgSelection': True}
LOGINS = []
O365 = 'very.long.office365.person.name@subsidiary-company-example.example.com'
async def auth_handler(route):
    u = route.request.url
    if route.request.method == 'OPTIONS': return await route.fulfill(status=204, headers=H)
    if '/auth/tenants' in u: return await route.fulfill(status=200, headers=H, body=json.dumps(TENANTS))
    if '/auth/ezofis/login' in u:
        body = json.loads(route.request.post_data or '{}')
        LOGINS.append({'tenant': route.request.headers.get('x-tenant-id'), **body})
        if body.get('email') == O365: return await route.fulfill(status=401, headers=H, body=json.dumps({'error': 'You should login with Microsoft.'}))
        return await route.fulfill(status=200, headers=H, body=json.dumps({'userId': 'u1', 'accessToken': 'jwt', 'tokenType': 'Bearer', 'expiresIn': 86400}))
    return await handler(route)
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(); ctx=await b.new_context(viewport={'width':390,'height':844}); await ctx.route('https://dev.ezofis.com/**', auth_handler)
        pg=await ctx.new_page(); errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(URL+'#/welcome'); await pg.evaluate("localStorage.clear()"); await pg.reload(); await pg.wait_for_timeout(900)
        t=await pg.inner_text('.wl')
        btns=[' '.join(x.split()) for x in await pg.locator('.wl-actions button').all_inner_texts()]
        print('WELCOME first time:', await pg.locator('.wl-mark').count() == 1, 'one question away' in t, '| buttons:', btns, '| no Get started / banner:', 'Get started' not in t and await pg.locator('.banner').count() == 0)
        print('WELCOME logos kept:', await pg.locator('.sso svg rect').count() == 4, await pg.locator('.sso svg path[fill="#4285F4"]').count() == 1, '| no h-scroll:', await pg.evaluate("document.documentElement.scrollWidth <= innerWidth"))
        await pg.screenshot(path=OUT+'welcome-new.png')
        await pg.click('.wl-dots button >> nth=2'); await pg.wait_for_timeout(300); print('WELCOME dots switch the line:', 'File it with AI' in await pg.inner_text('.wl-msg'))
        await pg.click('.wl-actions .sso:has-text("Google")'); await pg.wait_for_timeout(700)
        print('GOOGLE on the web preview explains the native build:', '#/login?via=google' in pg.url, await pg.locator('.sheet:has-text("Sign in with Google")').count() == 1)
        await pg.goto(URL+'#/welcome'); await pg.wait_for_timeout(500)
        await pg.click('.wl-actions .btn.primary'); await pg.wait_for_timeout(500); print('EMAIL opens sign-in:', pg.url.endswith('#/login'), await pg.input_value('#em') == '')
        # sign in with a password: the phone remembers email, organization and method (never the token or password)
        await pg.fill('#em', EMAIL); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(700)
        await pg.click('button:has-text("EZOFIS Admin")'); await pg.wait_for_timeout(500)
        await pg.fill('input[type=password]', 'not-a-real-password'); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(1500)
        last=json.loads(await pg.evaluate("localStorage.getItem('ezofis.lastLogin')") or '{}')
        print('SIGNED IN:', '#/app/' in pg.url, '| remembered:', last.get('email') == EMAIL, last.get('tenantId') == 't1', last.get('tenantName') == 'EZOFIS Admin', last.get('via') == 'password', '| no secrets:', not any(k in json.dumps(last) for k in ('jwt', 'not-a-real-password', 'never-show')))
        # sign out → Welcome back
        await pg.evaluate("localStorage.removeItem('ezofis.session')"); await pg.goto(URL+'#/welcome'); await pg.reload(); await pg.wait_for_timeout(900)
        t=await pg.inner_text('.wl')
        print('WELCOME BACK:', await pg.locator('.wl.back').count() == 1, 'Welcome back, ' in t, 'EZOFIS Admin' in t, EMAIL in t, 'Continue as Student' in t, 'Use a different account' in t)
        await pg.screenshot(path=OUT+'welcome-back.png')
        n=len(LOGINS); await pg.click('.wl-continue'); await pg.wait_for_timeout(1200)
        print('CONTINUE goes to the password of the last organization:', pg.url.endswith('#/login?continue=1'), 'Enter password' in await pg.inner_text('.screen'), '| no org choice:', 'Other Org' not in await pg.inner_text('.screen'))
        await pg.fill('input[type=password]', 'not-a-real-password'); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(1500)
        print('CONTINUE signs in to t1:', '#/app/' in pg.url, len(LOGINS) == n + 1 and LOGINS[-1]['tenant'] == 't1')
        # different account → first-time Welcome, memory cleared
        await pg.evaluate("localStorage.removeItem('ezofis.session')"); await pg.goto(URL+'#/welcome'); await pg.reload(); await pg.wait_for_timeout(800)
        await pg.click('.wl-other'); await pg.wait_for_timeout(400)
        print('DIFFERENT ACCOUNT:', await pg.locator('.wl.back').count() == 0 and await pg.locator('.wl-mark').count() == 1, await pg.evaluate("!localStorage.getItem('ezofis.lastLogin')"))
        # small phone and tablet
        await pg.evaluate(f"localStorage.setItem('ezofis.lastLogin', {json.dumps(json.dumps({'email': EMAIL, 'tenantId': 't1', 'tenantName': 'EZOFIS Admin', 'via': 'password'}))})")
        for w in (320, 1024):
            await pg.set_viewport_size({'width': w, 'height': 700 if w == 320 else 768}); await pg.goto(URL+'#/welcome'); await pg.reload(); await pg.wait_for_timeout(600)
            print(f'{w} no h-scroll:', await pg.evaluate("document.documentElement.scrollWidth <= innerWidth"), '| continue visible:', await pg.locator('.wl-continue').is_visible())
        # an Office 365 account at the password step: the server's "You should login with Microsoft." names the right way in
        await pg.set_viewport_size({'width': 320, 'height': 700}); await pg.evaluate("localStorage.clear()")
        await pg.goto(URL+'#/login'); await pg.reload(); await pg.wait_for_timeout(700)
        await pg.fill('#em', O365); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(700)
        await pg.click('button:has-text("EZOFIS Admin")'); await pg.wait_for_timeout(500)
        await pg.fill('input[type=password]', 'not-a-real-password'); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(1200)
        t=await pg.inner_text('.screen')
        print('O365 NEEDS PROVIDER:', await pg.locator('[data-testid=needs-provider]').count() == 1, 'signs in with Microsoft' in t, 'Email or password is incorrect' not in t, '| password box gone:', await pg.locator('input[type=password]').count() == 0, '| ms button:', await pg.locator('.sso:has-text("Microsoft")').count() >= 1 or "isn't available" in t, '| 320 no h-scroll:', await pg.evaluate("document.documentElement.scrollWidth <= innerWidth"))
        await pg.screenshot(path=OUT+'needs-microsoft-320.png')
        # a remembered account whose "name" is its email: Welcome back shows a first name, the email once, nothing runs off
        await pg.evaluate(f"localStorage.setItem('ezofis.lastLogin', {json.dumps(json.dumps({'email': O365, 'name': O365, 'tenantId': 't1', 'tenantName': O365, 'via': 'password'}))})")
        await pg.goto(URL+'#/welcome'); await pg.reload(); await pg.wait_for_timeout(700)
        t=await pg.inner_text('.wl')
        print('WELCOME BACK long email:', 'Welcome back, Very' in t, t.count(O365) == 1, '| 320 no h-scroll:', await pg.evaluate("document.documentElement.scrollWidth <= innerWidth"), await pg.evaluate("[...document.querySelectorAll('.wl *')].every(e => e.getBoundingClientRect().right <= innerWidth + 1)"))
        await pg.screenshot(path=OUT+'welcome-back-long-320.png')
        print('errors', errs); await b.close()
asyncio.run(main())
