/** How embedded form code shows: in the page, or as a button that opens it over the page. */
export type EmbedKind = 'inline' | 'popup'

const escapeHtml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')

/** Code to paste into a web page: the form in a frame, or a button that opens it over the page. */
export const buildEmbedCode = (options: {
  buttonText: string
  height: number
  kind: EmbedKind
  title: string
  url: string
}) => {
  const src = escapeHtml(options.url)
  const title = escapeHtml(options.title)
  if (options.kind === 'inline') {
    return `<iframe src="${src}" title="${title}" width="100%" height="${options.height}" style="border:0" allow="camera; geolocation"></iframe>`
  }
  // The script lives in the button, so there is nothing else to load.
  const js = (value: string) =>
    escapeHtml(JSON.stringify(value).replaceAll("'", '\\u0027'))
  return (
    `<button type="button" onclick="(function(){var d=document.createElement('div');` +
    `d.style.cssText='position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.45)';` +
    `d.onclick=function(e){if(e.target===d)d.remove()};var f=document.createElement('iframe');` +
    `f.src=${js(options.url)};f.title=${js(options.title)};` +
    `f.style.cssText='width:min(760px,94vw);height:min(${options.height}px,90vh);border:0;border-radius:12px;background:white';` +
    `d.appendChild(f);document.body.appendChild(d)})()">${escapeHtml(options.buttonText)}</button>`
  )
}
