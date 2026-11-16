import os
import asyncio, json, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import wfmock as M
from test_flow1 import handler, SESSION, URL, OUT
from playwright.async_api import async_playwright
# Languages (src/i18n.js): English, Arabic (right to left), Hindi, French. The picker in Settings, the choice kept
# after a restart, the main screens translated, Arabic mirrored, no sideways scroll. Mock only.
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(); ctx=await b.new_context(viewport={'width':390,'height':844}); await ctx.route('https://cloud.ezofis.com/**',handler)
        pg=await ctx.new_page(); errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)))
        hs="document.documentElement.scrollWidth <= innerWidth"
        await pg.goto(URL+'#/welcome'); await pg.evaluate("localStorage.clear()"); await pg.evaluate(f"localStorage.setItem('ezofis.session', {json.dumps(SESSION)})")
        await pg.goto(URL+'#/app/settings'); await pg.reload(); await pg.wait_for_timeout(1200)
        print('DEFAULT English (headless browser):', await pg.evaluate("[document.documentElement.lang, document.documentElement.dir]") == ['en', 'ltr'], 'PREFERENCES' in (await pg.inner_text('.screen')).upper())
        await pg.click('.setting-row:has-text("Language")'); await pg.wait_for_timeout(300)
        print('PICKER:', [' '.join(x.split()) for x in await pg.locator('.sheet .opt').all_inner_texts()], '| no Tamil:', 'Tamil' not in await pg.inner_text('.sheet'))
        # Arabic
        await pg.click('.sheet .opt[lang="ar"]'); await pg.wait_for_timeout(500)
        t=await pg.inner_text('.screen')
        print('AR settings:', await pg.evaluate("[document.documentElement.lang, document.documentElement.dir]") == ['ar', 'rtl'], 'الإعدادات' in t, 'التفضيلات' in t, 'تسجيل الخروج' in t, '| no h-scroll:', await pg.evaluate(hs))
        await pg.reload(); await pg.wait_for_timeout(1200)
        print('AR kept after restart:', await pg.evaluate("localStorage.getItem('ezofis.lang')") == 'ar', 'الإعدادات' in await pg.inner_text('.screen'))
        await pg.screenshot(path=OUT+'lang-ar-settings.png')
        await pg.goto(URL+'#/app/home'); await pg.wait_for_timeout(1200)
        t=await pg.inner_text('.asst')
        print('AR assistant:', 'مساعد EZOFIS' in t, any(g in t for g in ('صباح الخير', 'مساء الخير')), 'بانتظارك' in t, '| placeholder:', await pg.get_attribute('.asst-composer input', 'placeholder'))
        await pg.screenshot(path=OUT+'lang-ar-assistant.png')
        await pg.click('.menu-btn'); await pg.wait_for_timeout(500)
        items=[' '.join(x.split()) for x in await pg.locator('.drawer-item').all_inner_texts()]
        box=await pg.locator('.drawer').bounding_box()
        print('AR menu:', items, '| from the right:', box['x'] > 30)
        await pg.screenshot(path=OUT+'lang-ar-menu.png')
        await pg.keyboard.press('Escape'); await pg.goto(URL+'#/app/dashboard'); await pg.wait_for_timeout(1500)
        t=await pg.inner_text('.screen'); print('AR dashboard:', 'تحديثات لك' in t, 'إجراءات سريعة' in t, 'لوحة المعلومات' in t, '| no h-scroll:', await pg.evaluate(hs))
        await pg.screenshot(path=OUT+'lang-ar-dashboard.png')
        # Hindi, at 320 px (Devanagari runs longer)
        await pg.set_viewport_size({'width': 320, 'height': 700})
        await pg.evaluate("localStorage.setItem('ezofis.lang', 'hi')"); await pg.goto(URL+'#/app/home'); await pg.reload(); await pg.wait_for_timeout(1200)
        t=await pg.inner_text('.asst')
        print('HI assistant:', await pg.evaluate("[document.documentElement.lang, document.documentElement.dir]") == ['hi', 'ltr'], 'EZOFIS असिस्टेंट' in t, 'प्रतीक्षा' in t, '| no h-scroll at 320:', await pg.evaluate(hs))
        await pg.screenshot(path=OUT+'lang-hi-assistant.png')
        await pg.goto(URL+'#/app/dashboard'); await pg.wait_for_timeout(1500); print('HI dashboard no h-scroll at 320:', await pg.evaluate(hs), 'त्वरित कार्रवाइयाँ' in await pg.inner_text('.screen'))
        # French: signed-out screens and sign-in
        await pg.set_viewport_size({'width': 390, 'height': 844})
        await pg.evaluate("localStorage.removeItem('ezofis.session'); localStorage.removeItem('ezofis.lastLogin'); localStorage.setItem('ezofis.lang', 'fr')")
        await pg.goto(URL+'#/welcome'); await pg.reload(); await pg.wait_for_timeout(900)
        btns=[' '.join(x.split()) for x in await pg.locator('.wl-actions button').all_inner_texts()]
        print('FR welcome:', btns, 'Votre travail' in await pg.inner_text('.wl'))
        await pg.click('.wl-actions .btn.primary'); await pg.wait_for_timeout(500)
        t=await pg.inner_text('.screen'); print('FR sign-in:', 'Se connecter' in t, 'E-mail professionnel' in t)
        await pg.click('button[type=submit]'); await pg.wait_for_timeout(300)
        print('FR error message translated:', 'Saisissez votre e-mail professionnel' in await pg.inner_text('.screen'))
        # Back to English: everything as before
        await pg.evaluate("localStorage.setItem('ezofis.lang', 'en')"); await pg.goto(URL+'#/welcome'); await pg.reload(); await pg.wait_for_timeout(800)
        print('EN again:', await pg.evaluate("[document.documentElement.lang, document.documentElement.dir]") == ['en', 'ltr'], 'Continue with email' in await pg.inner_text('.wl'))
        print('errors', errs); await b.close()
asyncio.run(main())
