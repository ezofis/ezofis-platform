import { create } from 'zustand'
import type { StorageSwitchStatus } from '@/api/storageSwitch'

/**
 * Folder storage switches (move files to another storage, or switch and delete the old files) started from this
 * browser tab. The switch runs on the server (Hangfire); the topbar polls each folder's progress and shows it
 * ("Moving 12 of 30 files..."). Kept in sessionStorage so a page reload keeps showing a move that is still running.
 */
export type TrackedStorageMove = {
  addedAt: number
  folderName: string
  mode: 'move' | 'replace'
  repositoryId: string
  /** Latest progress from the API; missing until the first poll. */
  status?: StorageSwitchStatus | null
}

type StorageMoveState = {
  moves: TrackedStorageMove[]
  clearFinished: () => void
  remove: (repositoryId: string) => void
  track: (move: Omit<TrackedStorageMove, 'addedAt' | 'status'>) => void
  update: (repositoryId: string, status: StorageSwitchStatus | null) => void
}

const STORAGE_KEY = 'ezofis.storageMoves'
/** A move older than this is dropped on load (the tab was left open for days, or the job never reported). */
const MAX_AGE_MS = 24 * 60 * 60 * 1000

export const isMoveFinished = (move: TrackedStorageMove) =>
  !!move.status && !['Queued', 'Running'].includes(move.status.status)

const load = (): TrackedStorageMove[] => {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY)
    const parsed = raw ? (JSON.parse(raw) as TrackedStorageMove[]) : []
    return Array.isArray(parsed)
      ? parsed.filter((move) => Date.now() - move.addedAt < MAX_AGE_MS)
      : []
  } catch {
    return []
  }
}

const save = (moves: TrackedStorageMove[]) => {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(moves))
  } catch {
    // storage unavailable: the pill still works until the page reloads
  }
}

const useStorageMoveStore = create<StorageMoveState>((set) => {
  const commit = (
    next: (moves: TrackedStorageMove[]) => TrackedStorageMove[],
  ) =>
    set((state) => {
      const moves = next(state.moves)
      save(moves)
      return { moves }
    })

  return {
    moves: load(),
    clearFinished: () =>
      commit((moves) => moves.filter((move) => !isMoveFinished(move))),
    remove: (repositoryId) =>
      commit((moves) =>
        moves.filter((move) => move.repositoryId !== repositoryId),
      ),
    track: (move) =>
      commit((moves) => [
        ...moves.filter((item) => item.repositoryId !== move.repositoryId),
        { ...move, addedAt: Date.now(), status: undefined },
      ]),
    update: (repositoryId, status) =>
      commit((moves) =>
        moves.map((move) =>
          move.repositoryId === repositoryId ? { ...move, status } : move,
        ),
      ),
  }
})

export default useStorageMoveStore
