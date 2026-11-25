/** Canvas helpers shared by the PDF, image and Word readers. */

export const MM_PER_PT = 25.4 / 72
export const MM_PER_PX96 = 25.4 / 96

export const makeCanvas = (width: number, height: number) => {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  return canvas
}

export const context2d = (canvas: HTMLCanvasElement) => {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Canvas is not available')
  return ctx
}

/** Copy scaled so its longest side is at most `max` pixels. */
export const fitCanvas = (
  source: CanvasImageSource & { height: number; width: number },
  max: number,
) => {
  const ratio = Math.min(1, max / Math.max(source.width, source.height))
  const canvas = makeCanvas(source.width * ratio, source.height * ratio)
  const ctx = context2d(canvas)
  ctx.fillStyle = '#FFFFFF'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
  return canvas
}

const hasTransparency = (canvas: HTMLCanvasElement) => {
  const { data } = context2d(canvas).getImageData(
    0,
    0,
    canvas.width,
    canvas.height,
  )
  const step = Math.max(4, Math.floor(data.length / 4 / 20000) * 4)
  for (let i = 3; i < data.length; i += step) if (data[i] < 250) return true
  return false
}

/**
 * Data URL for an image shown `widthMm` wide: about 200 dpi at most, JPEG
 * unless it has see-through parts. Keeps the template JSON small.
 */
export const toDataUrl = (canvas: HTMLCanvasElement, widthMm: number) => {
  const maxPx = Math.max(64, Math.min(1600, (widthMm / 25.4) * 200))
  let out = canvas
  if (canvas.width > maxPx) {
    const ratio = maxPx / canvas.width
    out = makeCanvas(canvas.width * ratio, canvas.height * ratio)
    const ctx = context2d(out)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(canvas, 0, 0, out.width, out.height)
  }
  return hasTransparency(out)
    ? out.toDataURL('image/png')
    : out.toDataURL('image/jpeg', 0.9)
}

/** Part of a canvas (pixel box) as a new canvas. */
export const cropCanvas = (
  source: HTMLCanvasElement,
  x: number,
  y: number,
  width: number,
  height: number,
) => {
  const sx = Math.max(0, Math.floor(x))
  const sy = Math.max(0, Math.floor(y))
  const w = Math.min(source.width - sx, Math.ceil(width))
  const h = Math.min(source.height - sy, Math.ceil(height))
  const canvas = makeCanvas(w, h)
  context2d(canvas).drawImage(source, sx, sy, w, h, 0, 0, w, h)
  return canvas
}

export const loadImageFile = (file: Blob) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('Image could not be read'))
    }
    img.src = url
  })

export const loadImageUrl = (src: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Image could not be read'))
    img.src = src
  })

/** Gives the browser a moment to paint between heavy steps. */
export const nextFrame = () =>
  new Promise<void>((resolve) => {
    // A hidden tab pauses animation frames, so a timer also ends the wait.
    const timer = setTimeout(resolve, 50)
    if (typeof requestAnimationFrame === 'function')
      requestAnimationFrame(() => {
        clearTimeout(timer)
        resolve()
      })
  })
