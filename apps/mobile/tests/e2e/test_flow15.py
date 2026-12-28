import os
import asyncio, json, sys, re
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import wfmock as M
from test_flow1 import handler, SESSION, URL, OUT
from playwright.async_api import async_playwright
# MOBILE_APP_REPOSITORY_API (mocked): intelligent upload, AI summary (inline), file menu, signing, shared with me.
def calls(p): return [c for c in M.STATE['calls'] if c[1].startswith(p)]
async def text(pg, sel='.main'): return await pg.inner_text(sel)
async def no_hscroll(pg): return await pg.evaluate("document.documentElement.scrollWidth <= innerWidth && document.querySelector('.main').scrollWidth <= document.querySelector('.main').clientWidth + 1")
async def open_file(pg, repo, name):
    await pg.goto(URL + '#/app/folders'); await pg.wait_for_timeout(300)
    await pg.goto(URL + f'#/app/folders/r/{repo}?tab=files'); await pg.wait_for_timeout(900)
    await pg.click(f'.file-row:has-text("{name}")'); await pg.wait_for_timeout(1500)
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(); ctx=await b.new_context(viewport={'width':390,'height':844}); await ctx.route('https://dev.ezofis.com/**',handler)
        await ctx.grant_permissions(['clipboard-read', 'clipboard-write'])
        pg=await ctx.new_page(); errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(URL+'#/welcome'); await pg.evaluate(f"localStorage.setItem('ezofis.session', {json.dumps(SESSION)})")
        # Home + Folders entry points
        await pg.goto(URL+'#/app/dashboard'); await pg.reload(); await pg.wait_for_timeout(1000)
        print('DASHBOARD has no to-sign card (Folders keeps the list):', '2 documents to sign' not in await text(pg))
        await pg.goto(URL+'#/app/folders'); await pg.wait_for_timeout(1000); t=await text(pg)
        print('FOLDERS to-sign + shared:', '2 documents to sign' in t, 'SHARED WITH ME' in t.upper(), 'Vertex Holdings' in t)
        await pg.screenshot(path=OUT+'doc-folders.png', full_page=True)
        await pg.click('.file-row:has-text("INV-2026-4002")'); await pg.wait_for_timeout(1500)
        fc=[c for c in calls('/repositories/repo-ap/items/it-2') if c[1].endswith('/file')][-1]
        print('SHARED open:', await pg.locator('.fv canvas').count(), fc[2].get('shareToken'), await pg.locator('.fv-ai').count() == 0)
        await pg.click('.fv-bar button[aria-label="Close"]')
        # 1 intelligent upload
        await pg.goto(URL+'#/app/upload'); await pg.wait_for_timeout(800)
        print('SMART default on:', await pg.get_attribute('button[aria-label="Intelligent upload"]', 'aria-checked'), 'AI picks the folder' in await pg.inner_text('[data-testid=up-dest]'))
        acc_p=await pg.get_attribute('input[aria-label="Choose photos"]', 'accept'); acc_f=await pg.get_attribute('input[aria-label="Choose files"]', 'accept') or ''
        print('PICKERS: photos only images:', acc_p == 'image/*', '| files only documents:', 'application/pdf' in acc_f and 'image/*' not in acc_f and 'image/jpeg' not in acc_f and 'image/png' not in acc_f)
        await pg.set_input_files('input[aria-label="Choose files"]', files=[{'name':'invoice-x.pdf','mimeType':'application/pdf','buffer':M.PDF},{'name':'mystery.pdf','mimeType':'application/pdf','buffer':M.PDF}])
        await pg.click('.bottombar .btn.primary:has-text("with AI")'); await pg.wait_for_timeout(900)
        t=await text(pg); print('CLASSIFY:', M.STATE['classify'][-1], 'AI suggests' in t.upper() or 'AI SUGGESTS' in t.upper(), 'Accounts Payable' in t, '92%' in t, 'Expense Claims' in t)
        await pg.screenshot(path=OUT+'smart-choose.png', full_page=True)
        await pg.click('.smart .btn.primary:has-text("Continue")'); await pg.wait_for_timeout(900)
        t=await text(pg); print('OCR fields:', M.STATE['smartOcr'][-1], '6 of 9 details found' in t, await pg.input_value('#sm-Supplier'), await pg.input_value('[id="sm-Invoice Date"]'), 'OCR Text' not in t)
        await pg.fill('[id="sm-Invoice Number"]', 'INV-2026-6001-B'); await pg.screenshot(path=OUT+'smart-review.png', full_page=True)
        await pg.click('.smart .btn.primary:has-text("Save to folder")'); await pg.wait_for_timeout(1200)
        st=M.STATE['smartStage'][-1]; ex=M.STATE['exports'][-1]
        sv=[f['value'] for f in M.STATE['stageSaves'][-1]['fields'] if f['name']=='Invoice Number']
        print('STAGE+ARCHIVE:', st['repositoryId'], st['metadata'].get('Invoice Number'), st['ocrText'], sv, ex['status'], {f['name']: f['value'] for f in ex['fields']}.get('Invoice Number'))
        t=await text(pg); print('DONE:', 'Saved to Accounts Payable' in t, 'Next file' in t)
        await pg.click('.smart .btn.primary:has-text("Next file")'); await pg.wait_for_timeout(900)
        t=await text(pg); print('AI failed -> manual:', "couldn't place this file" in t, await pg.is_disabled('.smart .btn.primary:has-text("Continue")'))
        await pg.click('.smart button.input'); await pg.click('.sheet .opt:has-text("HR Letters")'); await pg.wait_for_timeout(200)
        print('MANUAL folder:', not await pg.is_disabled('.smart .btn.primary:has-text("Continue")'))
        await pg.click('.smart .text-btn:has-text("Stop")'); await pg.wait_for_timeout(300)
        # a folder chosen first (or opened from a folder): no AI folder guess, OCR runs for that folder. A folder without
        # detail fields saves without the empty fields call the API refuses ("fields is required").
        keep=M.REPO_FIELDS['repo-hr']; M.REPO_FIELDS['repo-hr']=[]; M.STATE['ocrEmpty']=True; nc=len(M.STATE.get('classify', [])); ns=len(M.STATE.get('stageSaves', [])); ne=len(M.STATE.get('exports', []))
        await pg.goto(URL+'#/app/upload?repo=repo-hr'); await pg.wait_for_timeout(900)
        print('FOLDER from the link:', 'HR Letters' in await pg.inner_text('[data-testid=up-dest]'), 'Change' in await pg.inner_text('[data-testid=up-dest]'))
        await pg.set_input_files('input[aria-label="Choose photos"]', files=[{'name':'letter-photo.png','mimeType':'image/png','buffer':M.PDF}])
        await pg.click('.bottombar .btn.primary:has-text("with AI")'); await pg.wait_for_timeout(1200)
        t=await text(pg); print('SMART into the folder:', len(M.STATE.get('classify', [])) == nc, M.STATE['smartStage'][-1]['repositoryId'] == 'repo-hr', 'has no details to fill in' in t, await pg.locator('[data-testid=smart-manual]').count() == 1, '| another folder:', await pg.locator('.smart .text-btn:has-text("Choose another folder")').count() == 1)
        await pg.click('.smart .btn.primary:has-text("Save to folder")'); await pg.wait_for_timeout(1200)
        t=await text(pg); print('NO-FIELDS save:', 'Saved to HR Letters' in t, 'fields is required' not in t, len(M.STATE.get('stageSaves', [])) == ns, len(M.STATE['exports']) == ne + 1)
        await pg.set_viewport_size({'width': 320, 'height': 640}); await pg.wait_for_timeout(200)
        print('DONE buttons fit at 320:', await pg.evaluate("[...document.querySelectorAll('.smart .btn, .smart-done *')].every(e => e.getBoundingClientRect().right <= innerWidth + 1 && e.scrollWidth <= e.clientWidth + 1)"))
        await pg.screenshot(path=OUT+'smart-done-320.png'); await pg.set_viewport_size({'width': 390, 'height': 844})
        await pg.click('.smart .btn.primary:has-text("Done")'); await pg.wait_for_timeout(900)
        t=await text(pg); print('AFTER save, no leftover draft:', 'Drafts' not in t)
        M.REPO_FIELDS['repo-hr']=keep; M.STATE['ocrEmpty']=False
        # 2 AI summary (structured, highlights, no HTML)
        await open_file(pg, 'repo-ap', 'INV-2026-4001')
        await pg.click('.fv-ai'); await pg.wait_for_timeout(900)
        t=await pg.inner_text('.fv-ai-sec'); hl=await pg.locator('.sum-card b.hl').count()
        print('AI SUMMARY:', 'Industrial Supplies Invoice' in t, 'KEY FACTS' in t.upper(), hl >= 2, '<b>' not in t and await pg.locator('.sum-card script').count() == 0,'1 AI credit used' in t, '86%' in t)
        print('AI SUMMARY in the page (no overlay):', await pg.locator('.sheet').count() == 0, await pg.locator('.fv .fv-ai-sec .sum-card').count() == 1)
        await pg.screenshot(path=OUT+'ai-summary.png')
        # 3, 4 the file menu has no Share text button, Request signature or Edit details (share icon at the top instead)
        acts=[' '.join(x.split()) for x in await pg.locator('.fv-actions button').all_inner_texts()]
        print('FILE MENU:', acts, '| no Share / Request signature / Edit details:', not any(x in acts for x in ('Share', 'Request signature', 'Edit details')), '| share icon:', await pg.locator('.fv-bar button[aria-label="Share"]').count() == 1)
        await pg.click('.fv-bar button[aria-label="Close"]'); await pg.wait_for_timeout(300)
        await pg.goto(URL+'#/app/folders/r/repo-exp'); await pg.wait_for_timeout(900); await pg.click('.file-row:has-text("Taxi receipt")'); await pg.wait_for_timeout(1200)
        print('NO PERMISSION hides Delete:', await pg.locator('.fv-actions').count() == 0, '| share icon still there:', await pg.locator('.fv-bar button[aria-label="Share"]').count() == 1)
        # 5 signing
        await pg.goto(URL+'#/app/sign'); await pg.wait_for_timeout(900); t=await text(pg)
        print('TO SIGN list:', await pg.locator('.file-row').count(), 'Waiting for an earlier signer' in t)
        await pg.screenshot(path=OUT+'to-sign.png')
        await pg.click('.file-row:has-text("INV-2026-4100")'); await pg.wait_for_timeout(1500)
        print('WAITING signer:', 'earlier signer' in await text(pg), await pg.locator('.bottombar').count() == 0)
        await pg.goto(URL+'#/app/sign/sr-9'); await pg.wait_for_timeout(2000)
        await pg.click('.bottombar .btn.primary:has-text("Draw signature")'); await pg.wait_for_timeout(400)
        box=await pg.locator('.sigpad').bounding_box()
        await pg.mouse.move(box['x']+40, box['y']+120); await pg.mouse.down()
        for i in range(12): await pg.mouse.move(box['x']+40+i*18, box['y']+120-(i%3)*18)
        await pg.mouse.up(); await pg.screenshot(path=OUT+'sign-pad.png')
        await pg.click('.sheet .btn.primary:has-text("Use signature")'); await pg.wait_for_timeout(400)
        pb=await pg.locator('.sign-page >> nth=0').bounding_box()
        await pg.mouse.click(pb['x']+pb['width']*0.6, pb['y']+pb['height']*0.7); await pg.wait_for_timeout(300)
        print('PLACED:', await pg.locator('.sig-stamp').count(), (await pg.inner_text('.bottombar')).strip())
        await pg.screenshot(path=OUT+'sign-placed.png')
        await pg.click('.bottombar .btn.primary'); await pg.wait_for_timeout(900)
        s=M.STATE['signed'][-1]
        print('SIGN body:', s['id'], s['pageNumber'], all(isinstance(s[k], (int, float)) for k in ('x', 'y', 'width', 'height')), 0 <= s['x'] <= 300, 0 <= s['y'] <= 200, s['width'] <= 160, s['signatureImageBase64'].startswith('data:image/png;base64,'), bool(s.get('signedAtClientUtc')), pg.url.endswith('#/app/sign'))
        await pg.click('.file-row:has-text("PO-31001")'); await pg.wait_for_timeout(1500)
        await pg.click('.bottombar .btn:has-text("Decline")'); await pg.fill('#dc-r', 'Amount is wrong'); await pg.click('.sheet .btn.danger'); await pg.wait_for_timeout(800)
        print('DECLINE:', M.STATE['declined'][-1])
        # layout
        for w,h,u in ((320,640,'#/app/upload'),(320,640,'#/app/sign'),(1024,768,'#/app/folders')):
            await pg.set_viewport_size({'width':w,'height':h}); await pg.goto(URL+u); await pg.wait_for_timeout(800)
            print(f'{w} {u} no h-scroll:', await no_hscroll(pg))
        print('errors', errs); await b.close()
asyncio.run(main())
