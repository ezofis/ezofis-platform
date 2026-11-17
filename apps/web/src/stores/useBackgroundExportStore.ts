import { create } from 'zustand'

/**
 * Exports (staged file -> repository archive) that run after the user has left the review screen.
 * Copying a large file into the folder's storage (EZOFIS, OneDrive, Google Drive, GCP) can take a
 * minute or more, so the upload screen hands the call over here and moves on; the topbar shows what is
 * still running. Lives for the browser tab; the API finishes an export even if the tab closes.
 */
export type BackgroundExport = {
  error?: string
  fileName: string
  /** Stage file id: one export per staged file at a time. */
  id: string
  startedAt: number
  status: BackgroundExportStatus
}

export type BackgroundExportJob = {
  fileName: string
  id: string
  /** Called once the export has finished, successfully or not. */
  onFinished?: (result: { error?: string }) => void
  /** The export call; resolve with `error` set when it failed. */
  run: () => Promise<{ error?: string }>
}

export type BackgroundExportStatus = 'queued' | 'exporting' | 'done' | 'error'

/** Exports running at once; more wait their turn so a bulk export does not flood the API. */
const MAX_PARALLEL = 2
/** Finished rows stay listed this long so the user can see the outcome. */
const KEEP_FINISHED_MS = 8000

type BackgroundExportState = {
  exports: BackgroundExport[]
  clearFinished: () => void
  /** Queue an export; false when that file is already exporting. */
  start: (job: BackgroundExportJob) => boolean
}

const waiting: BackgroundExportJob[] = []
let running = 0

const useBackgroundExportStore = create<BackgroundExportState>((set, get) => {
  const update = (id: string, patch: Partial<BackgroundExport>) =>
    set((state) => ({
      exports: state.exports.map((item) =>
        item.id === id ? { ...item, ...patch } : item,
      ),
    }))

  const remove = (id: string) =>
    set((state) => ({
      exports: state.exports.filter(
        (item) => item.id !== id || !isFinished(item),
      ),
    }))

  const pump = () => {
    while (running < MAX_PARALLEL && waiting.length > 0) {
      const job = waiting.shift()!
      running += 1
      update(job.id, { status: 'exporting' })
      void (async () => {
        let error: string | undefined
        try {
          error = (await job.run()).error || undefined
        } catch (e) {
          error = e instanceof Error ? e.message : String(e)
        }
        running -= 1
        update(job.id, { error, status: error ? 'error' : 'done' })
        try {
          job.onFinished?.({ error })
        } catch (e) {
          console.error(e)
        }
        setTimeout(() => remove(job.id), KEEP_FINISHED_MS)
        pump()
      })()
    }
  }

  return {
    exports: [],
    clearFinished: () =>
      set((state) => ({
        exports: state.exports.filter((item) => !isFinished(item)),
      })),
    start: (job) => {
      const current = get().exports.find((item) => item.id === job.id)
      if (current && !isFinished(current)) return false
      set((state) => ({
        exports: [
          ...state.exports.filter((item) => item.id !== job.id),
          {
            fileName: job.fileName,
            id: job.id,
            startedAt: Date.now(),
            status: 'queued',
          },
        ],
      }))
      waiting.push(job)
      pump()
      return true
    },
  }
})

export const isFinished = (item: BackgroundExport) =>
  item.status === 'done' || item.status === 'error'

export default useBackgroundExportStore
