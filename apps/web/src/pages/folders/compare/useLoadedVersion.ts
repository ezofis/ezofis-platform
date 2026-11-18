import { useEffect, useRef, useState } from 'react'
import type { ExtractedDocument } from '../utils/documentCompare/types'
import type { DocumentVersion } from '../utils/versionFamily'
import {
  type ComparableDocument,
  openComparableVersion,
  VersionLoadError,
  type VersionLoadErrorCode,
} from '../utils/documentCompare/comparableDocument'

/** Above this the user confirms first: reading the file goes through every page. */
const LARGE_PAGE_COUNT = 150
const LARGE_FILE_BYTES = 40 * 1024 * 1024

export type LoadedVersion = {
  doc: ExtractedDocument
  source: ComparableDocument
}

export type LoadedVersionState =
  | { code: VersionLoadErrorCode; status: 'error' }
  | { fraction: number; status: 'loading' }
  | { pages: number; status: 'large' }
  | { side: LoadedVersion; status: 'ready' }

/**
 * Versions opened on this page, by item id. Switching one viewer to another version loads only
 * that file; a version opened before (on either side) is reused as is.
 */
export const useVersionCache = () => {
  const cache = useRef(new Map<string, LoadedVersion>())
  useEffect(() => {
    const current = cache.current
    return () => {
      for (const loaded of current.values()) loaded.source.destroy()
      current.clear()
    }
  }, [])
  return cache.current
}

export const useLoadedVersion = (
  version: DocumentVersion | null,
  cache: Map<string, LoadedVersion>,
  sheetLabel: (name: string) => string,
) => {
  const [state, setState] = useState<LoadedVersionState>({
    fraction: 0,
    status: 'loading',
  })
  const [attempt, setAttempt] = useState(0)
  const confirmedLarge = useRef(new Set<string>())
  const sheetLabelRef = useRef(sheetLabel)
  sheetLabelRef.current = sheetLabel

  const id = version?.id ?? ''
  const repositoryId = version?.repositoryId ?? ''
  const fileName = version?.fileName ?? ''

  useEffect(() => {
    if (!id) return
    const cached = cache.get(id)
    if (cached) {
      setState({ side: cached, status: 'ready' })
      return
    }
    const controller = new AbortController()
    let opened: ComparableDocument | null = null
    setState({ fraction: 0, status: 'loading' })

    void (async () => {
      try {
        opened = await openComparableVersion(repositoryId, id, fileName, {
          signal: controller.signal,
          sheetLabel: (name) => sheetLabelRef.current(name),
        })
        if (controller.signal.aborted) return
        if (
          !confirmedLarge.current.has(id) &&
          (opened.pageCount > LARGE_PAGE_COUNT ||
            (opened.size ?? 0) > LARGE_FILE_BYTES)
        ) {
          setState({ pages: opened.pageCount, status: 'large' })
          return
        }
        const doc = await opened.extract({
          signal: controller.signal,
          onProgress: (done, total) =>
            setState({
              fraction: total ? done / total : 0,
              status: 'loading',
            }),
        })
        if (controller.signal.aborted) return
        const side = { doc, source: opened }
        cache.set(id, side)
        opened = null // owned by the cache now
        setState({ side, status: 'ready' })
      } catch (error) {
        if (controller.signal.aborted) return
        setState({
          code: error instanceof VersionLoadError ? error.code : 'failed',
          status: 'error',
        })
      }
    })()

    return () => {
      controller.abort()
      // Not cached (cancelled, too large, failed): release it.
      opened?.destroy()
    }
  }, [attempt, cache, fileName, id, repositoryId])

  return {
    state,
    confirmLarge: () => {
      if (id) confirmedLarge.current.add(id)
      setAttempt((value) => value + 1)
    },
    retry: () => setAttempt((value) => value + 1),
  }
}
