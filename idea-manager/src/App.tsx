import { useCallback, useEffect, useRef, useState } from 'react'
import { Archive, CircleHelp, HardDrive, LogOut, NotebookPen, RotateCcw, Settings2, StickyNote } from 'lucide-react'
import { BackupDialog, Dialog, EntryDetails } from './Details'
import { Connections } from './Connections'
import { CanvasView } from './CanvasView'
import { exportBackup, isEmptyLibrary, recentEntries, type Library } from './model'
import { readLegacyLibrary, readLibrary, restoreBackup, writeLibrary, type Snapshot } from './storage'
import { Feedback, useFormAction } from './forms'
import { LibraryView, ReviewView, type Mutate } from './Workspace'

const pages = {
  canvas: { label: '想法画布', icon: StickyNote, description: '' },
  library: { label: '资料', icon: Archive, description: '查找想法、随记、链接和读书笔记。' },
} as const

type Page = keyof typeof pages
const pageIds = Object.keys(pages) as Page[]

function currentPage(): Page {
  const hash = window.location.hash.slice(1)
  return pageIds.find((id) => id === hash) ?? 'canvas'
}

export function App({ cloudSignOut, pendingMobileWrites = 0, mobileRevision }: {
  cloudSignOut?: () => Promise<void>
  pendingMobileWrites?: number
  mobileRevision?: number
}) {
  const [page, setPage] = useState(currentPage)
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const library = snapshot?.library
  const [error, setError] = useState('')
  const [openedId, setOpenedId] = useState('')
  const [reviewOpen, setReviewOpen] = useState(() => window.location.hash === '#review')
  const [backupOpen, setBackupOpen] = useState(false)
  const [connectionsOpen, setConnectionsOpen] = useState(false)
  const [legacy, setLegacy] = useState<Library>()
  const [legacyChecked, setLegacyChecked] = useState(false)
  const [legacyDismissed, setLegacyDismissed] = useState(false)
  const migration = useFormAction()
  const logout = useFormAction()
  const requestNumber = useRef(0)
  const snapshotRef = useRef<Snapshot | undefined>(undefined)

  useEffect(() => {
    if (cloudSignOut) { setLegacyChecked(true); return }
    void readLegacyLibrary().then(setLegacy).catch(() => undefined).finally(() => setLegacyChecked(true))
  }, [])

  const reload = useCallback(async () => {
    const version = ++requestNumber.current
    try {
      const current = await readLibrary(snapshotRef.current?.revision)
      if (version === requestNumber.current) {
        if (current) {
          setSnapshot(current)
          snapshotRef.current = current
        }
        setError('')
      }
    } catch (cause) {
      if (version === requestNumber.current) setError((cause as Error).message)
    }
  }, [])

  useEffect(() => {
    if (openedId || backupOpen || connectionsOpen) {
      requestNumber.current += 1
      return
    }
    void reload()
    const refresh = () => { if (document.visibilityState === 'visible') void reload() }
    const timer = window.setInterval(refresh, cloudSignOut ? 10_000 : 2500)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [reload, openedId, backupOpen, connectionsOpen, cloudSignOut, mobileRevision])

  useEffect(() => {
    const onHashChange = () => {
      setPage(currentPage())
      setOpenedId('')
      setReviewOpen(window.location.hash === '#review')
      setBackupOpen(false)
      setConnectionsOpen(false)
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  function applyCommit(next: Snapshot) {
    requestNumber.current += 1
    snapshotRef.current = next
    setSnapshot(next)
    setError('')
  }

  const mutate: Mutate = async (command) => {
    const current = snapshotRef.current
    if (!current) throw new Error('正在读取资料库。')
    const result = await writeLibrary(command, current.revision)
    applyCommit(result)
    return { id: result.id }
  }

  const opened = library?.entries.find((entry) => entry.id === openedId)
  const ordered = library && recentEntries(library.entries)
  const visibleLibrary = library && ordered && { ...library, entries: ordered }
  const canMigrate = legacy && legacy.entries.length > 0 && library && isEmptyLibrary(library) && !legacyDismissed
  const showWorkspace = legacyChecked && !canMigrate

  return (
    <div className={'app-shell' + (cloudSignOut && page === 'canvas' ? ' compact-cloud-canvas' : '')}>
      <a className="skip-link" href="#main-content" onClick={(event) => {
        event.preventDefault()
        const main = document.getElementById('main-content')
        main?.focus()
        main?.scrollIntoView()
      }}>跳到主要内容</a>
      <aside className="sidebar">
        <a className="brand" href="#canvas" aria-label="拾念首页">
          <img src="/icon.svg" width="42" height="42" alt="" />
          <span><strong>拾念</strong><small>个人想法管理</small></span>
        </a>
        <nav className="navigation" aria-label="工作区">
          {pageIds.map((id) => {
            const { label, icon: Icon } = pages[id]
            return <a key={id} href={'#' + id} aria-current={id === page ? 'page' : undefined}>
              <Icon size={19} aria-hidden="true" /><span>{id === 'canvas' ? '画布' : label}</span>
            </a>
          })}
        </nav>
        <div className="sidebar-footer">
          <button className="settings-link" type="button" onClick={() => setBackupOpen(true)}>
            <HardDrive size={18} aria-hidden="true" /><span>备份与恢复</span>
          </button>
          <button className="settings-link" type="button" onClick={() => setConnectionsOpen(true)}>
            <Settings2 size={18} aria-hidden="true" /><span>连接设置</span>
          </button>
          {cloudSignOut && <>
            <a className="settings-link return-mobile-capture" href="#mobile"><NotebookPen size={18} aria-hidden="true" /><span>随手记</span></a>
            <button className="settings-link" type="button" disabled={logout.busy} onClick={() => { void logout.run(cloudSignOut, '') }}>
              <LogOut size={18} aria-hidden="true" /><span>退出登录</span>
            </button>
            <Feedback value={logout.feedback} />
          </>}
          <p><span className="local-dot" aria-hidden="true" />{cloudSignOut ? '私人云资料库' : '本机 SQLite'}</p>
        </div>
      </aside>
      <main className={page === 'canvas' ? 'main canvas-main' : 'main'} id="main-content" tabIndex={-1}>
        <header className="page-heading">
          <div className="heading-copy">
            <h1>{pages[page].label}</h1>
            {pages[page].description && <p>{pages[page].description}</p>}
          </div>
          {page === 'canvas' && ordered && <button className="button secondary" type="button" onClick={() => setReviewOpen(true)}>
            <RotateCcw size={17} aria-hidden="true" />回顾
          </button>}
        </header>
        {pendingMobileWrites > 0 && <p className="mobile-sync" role="status">{pendingMobileWrites} 条手机记录待同步</p>}
        {error && <div role="alert" className="load-error">
          <CircleHelp size={20} aria-hidden="true" /><p>{error}</p>
          <button className="button secondary" onClick={() => { void reload() }}>重试</button>
        </div>}
        {!visibleLibrary && !error && <p role="status" className="muted">正在打开资料库…</p>}
        {canMigrate && <section className="panel migration-panel">
          <h2>导入旧浏览器资料库</h2>
          <p>本浏览器有 {legacy.entries.length} 条记录。导入会保留时间、关联和感想，原浏览器资料仍可导出。</p>
          <div className="form-actions">
            <button className="button secondary" disabled={migration.busy} onClick={() => setLegacyDismissed(true)}>稍后导入</button>
            <button className="button primary" disabled={migration.busy} onClick={() => {
              void migration.run(async () => {
                if (!snapshotRef.current) throw new Error('正在读取资料库。')
                applyCommit(await restoreBackup(exportBackup(legacy), snapshotRef.current.revision))
              }, '已迁移旧浏览器数据。')
            }}>导入到本机 SQLite</button>
          </div>
        </section>}
        <Feedback value={migration.feedback} />
        {showWorkspace && visibleLibrary && page === 'canvas' &&
          <CanvasView library={visibleLibrary} onOpen={setOpenedId} mutate={mutate} />}
        {showWorkspace && visibleLibrary && page === 'library' && <LibraryView library={visibleLibrary} onOpen={setOpenedId} mutate={mutate} />}
      </main>
      {showWorkspace && reviewOpen && visibleLibrary && !opened && <Dialog title="回顾" onClose={() => {
        setReviewOpen(false)
        if (window.location.hash === '#review') window.history.replaceState(null, '', '#canvas')
      }}>
        <ReviewView library={visibleLibrary} onOpen={setOpenedId} mutate={mutate} />
      </Dialog>}
      {opened && visibleLibrary && <EntryDetails key={opened.id} entry={opened} library={visibleLibrary} reviewing={reviewOpen}
        onOpen={setOpenedId} onClose={() => setOpenedId('')} mutate={mutate} />}
      {backupOpen && <BackupDialog onClose={() => setBackupOpen(false)}
        onRestore={async (text) => {
          if (!snapshotRef.current) throw new Error('正在读取资料库。')
          applyCommit(await restoreBackup(text, snapshotRef.current.revision))
        }} />}
      {connectionsOpen && <Connections onClose={() => setConnectionsOpen(false)} />}
    </div>
  )
}
