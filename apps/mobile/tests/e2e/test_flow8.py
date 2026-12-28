import os
import asyncio, json, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import wfmock as M
from test_flow1 import handler, SESSION, URL, OUT
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(); ctx=await b.new_context(viewport={'width':390,'height':844}); await ctx.route('https://dev.ezofis.com/**',handler)
        pg=await ctx.new_page(); errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(URL+'#/welcome'); await pg.evaluate(f"localStorage.setItem('ezofis.session', {json.dumps(SESSION)})")
        await pg.goto(URL+'#/app/inbox/'+M.AP+'~inst-ap-1'); await pg.wait_for_timeout(1000)
        await pg.click('button[aria-label="Open INV-2026-3005.pdf"]'); await pg.wait_for_timeout(2500)
        g=await pg.evaluate("()=>{const r=e=>e.getBoundingClientRect(); const s=document.querySelector('.fv-scroll'), p=document.querySelector('.fv-preview'), m=document.querySelector('.fv-meta'); return {scrollH: Math.round(r(s).height), preview: Math.round(r(p).height), metaTopVisible: Math.round(r(s).bottom - r(m).top), canScroll: s.scrollHeight > s.clientHeight}}")
        print('LAYOUT', g, 'ratio', round(g['preview']/g['scrollH'],2))
        t=await pg.inner_text('.fv'); print('META:', 'Invoice No' in t, 'Matched Status' in t, 'Ocr' not in t and 'Tenant' not in t and 'Storage' not in t, '| icons:', await pg.locator('.fv-bar button[aria-label="Download"]').count(), await pg.locator('.fv-bar button[aria-label="Share"]').count(), '| canvas', await pg.locator('.fv canvas').count())
        await pg.screenshot(path=OUT+'fv-live.png')
        await pg.evaluate("document.querySelector('.fv-scroll').scrollTo(0, 99999)"); await pg.wait_for_timeout(300); await pg.screenshot(path=OUT+'fv-live-scrolled.png')
        t=await pg.inner_text('.fv-ai-sec'); print('AI section:', 'From the AI agent' in t, 'Duplicate' in t, '| one button (no inline one):', await pg.locator('.fv-ai-sec button.btn.primary').count()==0, await pg.locator('.fv-ai').count()==1, '| no overlay:', await pg.locator('.sheet').count()==0)
        async def slow(route): await asyncio.sleep(1.5); await route.fallback()
        await pg.route('**/ai-summary', slow)
        print('AI hint short:', 'Uses 1 AI credit the first time.' in t, 'opening it again is free' not in t)
        await pg.click('.fv-ai'); await pg.wait_for_timeout(500)
        t=await pg.inner_text('.fv-ai-sec'); print('AI busy line:', await pg.locator('[data-testid=sum-busy]').count() == 1, 'Summarising' in t, 'Reading the document' not in t, 'AI credit the first time' not in t, '| footer hidden while busy:', await pg.locator('.fv-ai').count() == 0)
        await pg.wait_for_timeout(1800)
        t=await pg.inner_text('.fv-ai-sec'); print('AI generated:', 'Vertex Industrial Supply' in t, 'calls', M.STATE.get('aiSum'))
        await pg.screenshot(path=OUT+'fv-ai.png')
        print('AI after:', await pg.locator('[data-testid=sum-busy]').count() == 0, 'AI credit the first time' not in await pg.inner_text('.fv-ai-sec'), '| footer hidden with a result:', await pg.locator('.fv-ai').count() == 0)
        # Download in a browser: an <a download> file
        async with pg.expect_download() as dl: await pg.click('.fv-bar button[aria-label="Download"]')
        d=await dl.value; print('DOWNLOAD browser:', d.suggested_filename == 'INV-2026-3005.pdf', 'Downloading INV-2026-3005.pdf' in await pg.inner_text('body'))
        print('still on the file:', await pg.locator('.sheet').count()==0, await pg.locator('.fv').count()==1)
        # sample folders file
        pg2=await ctx.new_page(); await pg2.goto(URL+'#/welcome'); await pg2.evaluate('localStorage.clear()'); await pg2.goto(URL+'#/app/folders'); await pg2.reload(); await pg2.wait_for_timeout(800)
        link=await pg2.evaluate("()=>{const a=[...document.querySelectorAll('button,a')].find(x=>/\\.pdf/i.test(x.textContent)); if(a){a.click(); return a.textContent.slice(0,40)} return null}"); await pg2.wait_for_timeout(600)
        print('sample opened:', link, pg2.url.split('#')[1]); await pg2.screenshot(path=OUT+'fv-sample.png')
        # Test APK shell (Android WebView on file://): the file goes through prompt('ezofis:save', 'name\nmime\nbase64')
        ctx3=await b.new_context(viewport={'width':390,'height':844}, user_agent='Mozilla/5.0 (Linux; Android 14; wv) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36'); await ctx3.route('https://dev.ezofis.com/**',handler)
        pg3=await ctx3.new_page(); pg3.on('pageerror', lambda e: errs.append(str(e)))
        await pg3.goto(URL+'#/welcome'); await pg3.evaluate(f"localStorage.setItem('ezofis.session', {json.dumps(SESSION)})")
        await pg3.goto(URL+'#/app/inbox/'+M.AP+'~inst-ap-1'); await pg3.wait_for_timeout(1000)
        await pg3.evaluate("window.__p=[]; window.prompt=(c,a)=>{ if(c==='ezofis:save'){ const x=String(a).split('\\n'); window.__p.push([c,x[0],x[1],x[2].length]); return 'saved'; } return null; }")
        await pg3.click('button[aria-label="Open INV-2026-3005.pdf"]'); await pg3.wait_for_timeout(2500)
        await pg3.click('.fv-bar button[aria-label="Download"]'); await pg3.wait_for_timeout(800)
        sp=await pg3.evaluate('window.__p'); print('DOWNLOAD test APK:', len(sp) == 1 and sp[0][1] == 'INV-2026-3005.pdf' and sp[0][2] == 'application/pdf' and sp[0][3] > 100, 'Saved to Downloads › EZOFIS.' in await pg3.inner_text('body'))
        await ctx3.close()
        print('errors', errs); await b.close()
asyncio.run(main())
