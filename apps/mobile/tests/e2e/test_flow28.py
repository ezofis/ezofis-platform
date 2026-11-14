import os
import asyncio, json, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import wfmock as M
from test_flow1 import handler, SESSION, URL, OUT, H
from playwright.async_api import async_playwright
# Refresh tokens (API: POST /auth/refresh, /auth/refresh/revoke): a mobile sign-in stays signed in past the 1-day
# access token, one refresh at a time, a 401 is retried once with a new token, a refused refresh ends the session,
# sign-out revokes. Mock only; fake tokens and @example.com data.
EMAIL = 'student.lawyer@example.com'
A = {'refresh': [], 'revoke': [], 'refreshMode': 'ok', 'next': 0, 'inbox401': 0, 'loginRefresh': True, 'slow': 0}
def pair():
    A['next'] += 1
    return {'userId': 'u1', 'accessToken': 'jwt', 'tokenType': 'Bearer', 'expiresIn': 86400, 'refreshToken': f'rt-{A["next"]}', 'refreshExpiresIn': 2592000}
async def auth_handler(route):
    req = route.request; u = req.url
    if req.method == 'OPTIONS': return await route.fulfill(status=204, headers=H)
    if '/auth/tenants' in u: return await route.fulfill(status=200, headers=H, body=json.dumps({'tenants': [{'tenantId': 't1', 'name': 'EZOFIS Admin', 'role': 'Lawyers'}]}))
    if '/auth/ezofis/login' in u:
        b = pair() if A['loginRefresh'] else {k: v for k, v in pair().items() if not k.startswith('refresh')}
        return await route.fulfill(status=200, headers=H, body=json.dumps(b))
    if u.endswith('/auth/refresh'):
        body = json.loads(req.post_data or '{}'); A['refresh'].append({'token': body.get('refreshToken'), 'tenant': req.headers.get('x-tenant-id')})
        if A['slow']: await asyncio.sleep(A['slow'])
        if A['refreshMode'] == 'ended': return await route.fulfill(status=401, headers=H, body=json.dumps({'error': 'Your session has ended. Sign in again.'}))
        return await route.fulfill(status=200, headers=H, body=json.dumps(pair()))
    if u.endswith('/auth/refresh/revoke'):
        A['revoke'].append(json.loads(req.post_data or '{}').get('refreshToken')); return await route.fulfill(status=204, headers=H)
    if 'inbox' in u.lower() and A['inbox401'] > 0:
        A['inbox401'] -= 1; return await route.fulfill(status=401, headers=H, body=json.dumps({'message': 'Unauthorized'}))
    return await handler(route)
def stored(js): return json.loads(js or 'null') or {}
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(); ctx=await b.new_context(viewport={'width':390,'height':844}); await ctx.route('https://cloud.ezofis.com/**', auth_handler)
        pg=await ctx.new_page(); errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)))
        sess = lambda: pg.evaluate("localStorage.getItem('ezofis.session')")
        # 1 sign in: the refresh token is kept with the session, never in the remembered account
        await pg.goto(URL+'#/welcome'); await pg.evaluate("localStorage.clear()"); await pg.goto(URL+'#/login'); await pg.reload(); await pg.wait_for_timeout(700)
        await pg.fill('#em', EMAIL); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(800)
        await pg.fill('input[type=password]', 'not-a-real-password'); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(1500)
        s = stored(await sess()); last = await pg.evaluate("localStorage.getItem('ezofis.lastLogin')")
        print('SIGN IN keeps the refresh token:', s.get('refreshToken') == 'rt-1', s.get('refreshExpiresAt', 0) > time.time() * 1000 + 29 * 86400e3, '| not in lastLogin:', 'rt-' not in (last or ''))
        # 2 access token ran out (a day later), refresh token still good: reopen → still signed in, refreshed once
        s['expiresAt'] = int(time.time() * 1000) - 60000
        await pg.evaluate(f"localStorage.setItem('ezofis.session', {json.dumps(json.dumps(s))})")
        n = len(A['refresh']); await pg.goto(URL+'#/'); await pg.reload(); await pg.wait_for_timeout(3000)
        s2 = stored(await sess())
        print('REOPEN after a day stays signed in:', '#/app/' in pg.url, '| refreshed once with rt-1:', [r['token'] for r in A['refresh'][n:]] == ['rt-1'], A['refresh'][-1]['tenant'] == 't1', '| rotated:', s2.get('refreshToken') == 'rt-2', s2.get('expiresAt', 0) > time.time() * 1000 + 23 * 3600e3)
        await pg.goto(URL+'#/app/inbox'); await pg.wait_for_timeout(1500); print('INBOX loads:', await pg.locator('.req-card, .card-row, .live-card, .file-row').count() > 0 or 'EXP-2026' in await pg.inner_text('body'))
        # 3 a 401 on a call → one refresh, the call is sent again and works
        n = len(A['refresh']); A['inbox401'] = 1
        await pg.click('button[aria-label="Refresh"]'); await pg.wait_for_timeout(2000)
        print('401 → refresh + retry:', len(A['refresh']) == n + 1, '| still signed in:', pg.url.endswith('#/app/inbox'), 'EXP-2026' in await pg.inner_text('body'))
        # 4 several calls at once with an expiring token: only one refresh request (the API would end the sign-in otherwise)
        s = stored(await sess()); s['expiresAt'] = int(time.time() * 1000) + 30000
        await pg.evaluate(f"localStorage.setItem('ezofis.session', {json.dumps(json.dumps(s))})")
        n = len(A['refresh']); A['slow'] = 1.0
        await pg.goto(URL+'#/app/home'); await pg.wait_for_timeout(3500); A['slow'] = 0
        print('ONE refresh for many calls:', len(A['refresh']) - n == 1, [r['token'] for r in A['refresh'][n:]])
        # 5 sign-out revokes the current refresh token on the server
        cur = stored(await sess()).get('refreshToken')
        await pg.goto(URL+'#/app/settings'); await pg.wait_for_timeout(800)
        await pg.click('.setting-row:has-text("Sign out")'); await pg.wait_for_timeout(400)
        if await pg.locator('.sheet .btn.danger').count(): await pg.click('.sheet .btn.danger')
        await pg.wait_for_timeout(1000)
        print('SIGN OUT revokes:', A['revoke'][-1:] == [cur], '| session gone:', not await sess(), pg.url.endswith('#/welcome'))
        # 6 refresh refused (ended / revoked on the server) → Welcome back, the refresh token is dropped
        A['refreshMode'] = 'ended'
        s = {**json.loads(SESSION), 'expiresAt': int(time.time() * 1000) - 1000, 'refreshToken': 'rt-old', 'refreshExpiresAt': int(time.time() * 1000) + 86400e3}
        await pg.evaluate(f"localStorage.setItem('ezofis.session', {json.dumps(json.dumps(s))})")
        await pg.goto(URL+'#/app/inbox'); await pg.reload(); await pg.wait_for_timeout(3000)
        s3 = stored(await sess())
        print('REFUSED refresh ends the session:', pg.url.endswith('#/welcome'), '| token dropped:', 'rt-old' not in json.dumps(s3))
        A['refreshMode'] = 'ok'
        # 7 an API without refresh tokens: sign-in works as before, nothing stored, no refresh calls
        A['loginRefresh'] = False; n = len(A['refresh'])
        await pg.evaluate("localStorage.clear()"); await pg.goto(URL+'#/login'); await pg.reload(); await pg.wait_for_timeout(700)
        await pg.fill('#em', EMAIL); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(800)
        await pg.fill('input[type=password]', 'not-a-real-password'); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(1800)
        s4 = stored(await sess())
        print('NO refresh token from the API: works as before:', '#/app/' in pg.url, 'refreshToken' not in s4, len(A['refresh']) == n)
        print('errors', errs); await b.close()
asyncio.run(main())
