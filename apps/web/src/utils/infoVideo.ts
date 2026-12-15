export const DEFAULT_INFO_VIDEO_URL =
  'https://app.supademo.com/embed/clxbirpmz0rgat2oea5devc2m'

export const isEmbedVideo = (url: string) =>
  /youtube\.com|youtu\.be|vimeo\.com|supademo\.com|\/embed\//i.test(url)

export const embedSrc = (url: string) => {
  const youtube = url.match(
    /(?:youtube\.com\/(?:watch\?v=|embed\/)|youtu\.be\/)([\w-]{6,})/i,
  )
  if (youtube?.[1]) return `https://www.youtube.com/embed/${youtube[1]}`
  const vimeo = url.match(/vimeo\.com\/(\d+)/i)
  if (vimeo?.[1]) return `https://player.vimeo.com/video/${vimeo[1]}`
  return url
}
