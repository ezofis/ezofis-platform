/**
 * Whether the invoice screen's preview is still on its way, so it shows loading and not "No document preview
 * available". That message is only true once the request and its attachment list have arrived with nothing to show.
 */
export const isPreviewPending = (state: {
  attachmentCount: number
  attachmentsFetched: boolean
  fileLoading: boolean
  fileMissing: boolean
  requestLoading: boolean
}) =>
  state.fileLoading ||
  state.requestLoading ||
  !state.attachmentsFetched ||
  // There is a file to show and it has not failed: it is still being picked or downloaded.
  (state.attachmentCount > 0 && !state.fileMissing)
