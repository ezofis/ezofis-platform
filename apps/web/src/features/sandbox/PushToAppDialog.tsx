import { useLingui } from '@lingui/react/macro'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import Icon from '@/components/base/icon/Icon'
import showToast from '@/components/base/toast/showToast'
import type { PushItemKind, PushPreviewItem } from './api'
import { getPushPreview, pushToApp } from './api'
import useSandboxStore from './useSandboxStore'
import './sandbox.css'

const KIND_ICON: Record<PushItemKind, string> = {
  folder: 'lucide:folder',
  form: 'lucide:file-text',
  table: 'lucide:table-2',
  workflow: 'lucide:workflow',
}

/** "Push to App" popup (design: simplePush): what will be sent, then push, then "Pushed to App". */
const PushToAppDialog = () => {
  const { t } = useLingui()
  const target = useSandboxStore((s) => s.pushTarget)
  const setPushTarget = useSandboxStore((s) => s.setPushTarget)
  const loadItemStates = useSandboxStore((s) => s.loadItemStates)
  const load = useSandboxStore((s) => s.load)
  const [items, setItems] = useState<null | PushPreviewItem[]>(null)
  const [phase, setPhase] = useState<'done' | 'pushing' | 'ready'>('ready')

  useEffect(() => {
    if (!target) return
    setItems(null)
    setPhase('ready')
    let alive = true
    void getPushPreview(target.kind, target.id).then(({ data, error }) => {
      if (!alive) return
      if (data) setItems(data)
      else {
        showToast({ message: error, variant: 'error' })
        setPushTarget(null)
      }
    })
    return () => {
      alive = false
    }
  }, [target, setPushTarget])

  if (!target || typeof document === 'undefined') return null

  const kindLabel = (k: PushItemKind) =>
    ({
      folder: t`Folder`,
      form: t`Form`,
      table: t`Table`,
      workflow: t`Workflow`,
    })[k]
  const name = target.name
  const hasNewTable = !!items?.some((it) => it.kind === 'table' && it.isNew)
  const close = () => {
    if (phase !== 'pushing') setPushTarget(null)
  }

  const push = async () => {
    setPhase('pushing')
    const { data, error } = await pushToApp(target.kind, target.id)
    if (!data) {
      setPhase('ready')
      showToast({ message: error, variant: 'error' })
      return
    }
    setPhase('done')
    // The dialog closes by itself; this stays long enough to be read.
    showToast({ message: t`${name} is updated in App.`, variant: 'success' })
    for (const k of ['workflow', 'form', 'folder'] as const)
      void loadItemStates(k, true)
    void load() // the App has setup now: Switch to App appears
    setTimeout(() => setPushTarget(null), 1800)
  }

  return createPortal(
    <div
      className='pp-ov'
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div
        aria-label={t`Push to App`}
        aria-modal='true'
        className='pp'
        role='dialog'
      >
        {phase === 'done' ? (
          <div className='pp-done'>
            <div className='ok'>✓</div>
            <h3>{t`Pushed to App`}</h3>
            <p>
              <b>{name}</b> {t`is updated in App.`}
              <br />
              {t`Documents and requests in App are kept.`}
            </p>
          </div>
        ) : (
          <>
            <div className='pp-top'>
              <button
                aria-label={t`Close`}
                className='pp-x'
                disabled={phase === 'pushing'}
                type='button'
                onClick={close}
              >
                ✕
              </button>
              <div className='pp-badge'>
                <Icon name='lucide:arrow-up' />
              </div>
              <div className='pp-title'>{t`Push to App`}</div>
              <div className='pp-flow'>
                <span className='pp-env'>
                  <i style={{ background: 'var(--sb)' }} />
                  {t`Sandbox`}
                </span>
                <span>→</span>
                <span className='pp-env'>
                  <i style={{ background: 'var(--lv)' }} />
                  {t`App`}
                </span>
              </div>
            </div>
            <div className='pp-body'>
              <span className='pp-lbl'>{t`What will be sent`}</span>
              <div className='pp-list'>
                {items === null ? (
                  <div className='pp-row'>
                    <span className='sub'>{t`Checking what it uses…`}</span>
                  </div>
                ) : (
                  items.map((it) => (
                    <div className='pp-row' key={`${it.kind}-${it.id}`}>
                      <span className='pp-ic'>
                        <Icon name={KIND_ICON[it.kind]} />
                      </span>
                      <div>
                        <b>{it.name || kindLabel(it.kind)}</b>
                        <span className='sub'>
                          {it.isMain
                            ? kindLabel(it.kind)
                            : t`${kindLabel(it.kind)} · needed by ${name}`}
                        </span>
                      </div>
                      <span
                        className={`pp-pill ${it.isMain ? (it.isNew ? 'new' : 'upd') : 'inc'}`}
                      >
                        {it.isMain
                          ? it.isNew
                            ? t`New`
                            : t`Updated`
                          : t`Included`}
                      </span>
                    </div>
                  ))
                )}
              </div>
              <div className='pp-info'>
                <span className='dot'>!</span>
                <div>
                  <b>
                    {items?.some((it) => it.isMain && it.isNew)
                      ? t`Adds it to App`
                      : t`Replaces the copy in App`}
                  </b>
                  <span>{t`Only setup moves. Documents and requests in App are kept.`}</span>{' '}
                  {hasNewTable && (
                    <span>{t`A new table arrives empty. Add or import its rows in App under Tables in the side menu.`}</span>
                  )}
                </div>
              </div>
            </div>
            <div className='pp-foot'>
              <button
                className='pp-btn'
                disabled={phase === 'pushing'}
                type='button'
                onClick={close}
              >
                {t`Cancel`}
              </button>
              <button
                className='pp-btn pr'
                disabled={phase === 'pushing' || items === null}
                type='button'
                onClick={() => void push()}
              >
                {phase === 'pushing' ? (
                  <>
                    <span className='pp-spin' /> {t`Pushing…`}
                  </>
                ) : (
                  <>
                    <Icon name='lucide:arrow-up' /> {t`Push to App`}
                  </>
                )}
              </button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  )
}

export default PushToAppDialog
