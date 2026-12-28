/**
 * Callback ref: publishes the element's scrollbar width as `--scrollbar-width`,
 * so right padding can subtract it and line up with the top bar.
 */
const trackScrollbarWidth = (element: HTMLElement | null) => {
  if (!element) return

  const observer = new ResizeObserver(() => {
    element.style.setProperty(
      '--scrollbar-width',
      `${element.offsetWidth - element.clientWidth}px`,
    )
  })
  observer.observe(element)

  return () => observer.disconnect()
}

export default trackScrollbarWidth
