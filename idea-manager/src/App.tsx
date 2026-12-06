import { useCallback, useEffect, useRef, useState } from 'react'
import { Archive, CircleHelp, Clock3, HardDrive, LayoutGrid, RotateCcw } from 'lucide-react'
import { BackupDialog, EntryDetails } from './Details'
import { recentEntries, type Library } from './model'
import { readLibrary, restoreBackup, writeLibrary } from './storage'
import { IdeasView, LibraryView, RecentView, ReviewView, type Mutate } from './Workspace'

const pages = {
  recent: { label: '最近', icon: Clock3, description: '记录新想法、链接和读书笔记。' },
  ideas: { label: '想法', icon: LayoutGrid, description: '想清楚下一步，从手头的想法里挑一个试试。' },
  library: { label: '资料', icon: Archive, description: '找回保存的链接和摘录，关联到手头的想法。' },
  review: { label: '回顾', icon: RotateCcw, description: '回看几条旧记录，记下现在的看法。' },
} as const

type Page = keyof typeof pages
const pageIds = Object.keys(pages) as Page[]

function currentPage(): Page {
  const hash = window.location.hash.slice(1)
  return pageIds.find((id) => id === hash) ?? 'recent'
}

export function App() {
  const [page, setPage] = useState(currentPage)
  const [library, setLibrary] = useState<Library>()
  const [error, setError] = useState('')
  const [openedId, setOpenedId] = useState('')
  const [backupOpen, setBackupOpen] = useState(false)
  const channel = useRef<BroadcastChannel | null>(null)
  const revision = useRef(0)

  const reload = useCallback(async () => {
    const version = ++revision.current
    try {
      const current = await readLibrary()
      if (version === revision.current) {
        setLibrary(current)
        setError('')
      }
    } catch (cause) {
      if (version === revision.current) setError((cause as Error).message)
    }
  }, [])

  useEffect(() => {
    void reload()
    if (typeof BroadcastChannel !== 'undefined') {
      const connection = new BroadcastChannel('personal-idea-manager')
      channel.current = connection
      connection.onmessage = () => { void reload() }
      return () => { connection.close(); channel.current = null }
    }
  }, [reload])

  useEffect(() => {
    const onHashChange = () => {
      setPage(currentPage())
      setOpenedId('')
      setBackupOpen(false)
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  function applyCommit(next: Library) {
    revision.current += 1
    setLibrary(next)
    setError('')
    channel.current?.postMessage('updated')
  }

  const mutate: Mutate = async (update) => { applyCommit(await writeLibrary(update)) }
  const opened = library?.entries.find((entry) => entry.id === openedId)
  const ordered = library && recentEntries(library.entries)
  const visibleLibrary = library && ordered && { ...library, entries: ordered }

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content" onClick={(event) => {
        event.preventDefault()
        const main = document.getElementById('main-content')
        main?.focus()
        main?.scrollIntoView()
      }}>跳到主要内容</a>
      <aside className="sidebar">
        <a className="brand" href="#recent" aria-label="拾念首页">
          <img src="/icon.svg" width="42" height="42" alt="" />
          <span><strong>拾念</strong><small>个人想法管理</small></span>
        </a>
        <nav className="navigation" aria-label="工作区">
          {pageIds.map((id) => {
            const { label, icon: Icon } = pages[id]
            return <a key={id} href={'#' + id} aria-current={id === page ? 'page' : undefined}>
              <Icon size={19} aria-hidden="true" /><span>{label}</span>
            </a>
          })}
        </nav>
        <div className="sidebar-footer">
          <button className="settings-link" type="button" onClick={() => setBackupOpen(true)}>
            <HardDrive size={18} aria-hidden="true" /><span>备份与恢复</span>
          </button>
          <p><span className="local-dot" aria-hidden="true" />仅在本机保存</p>
        </div>
      </aside>
      <main className="main" id="main-content" tabIndex={-1}>
        <header className="page-heading">
          <div className="heading-copy">
            <h1>{pages[page].label}</h1>
            <p>{pages[page].description}</p>
          </div>
          {page !== 'recent' && <a className="button secondary page-capture" href="#recent">去记录</a>}
        </header>
        {error && <div role="alert" className="load-error">
          <CircleHelp size={20} aria-hidden="true" /><p>{error}</p>
          <button className="button secondary" onClick={() => { void reload() }}>重试</button>
        </div>}
        {!visibleLibrary && !error && <p role="status" className="muted">正在打开本地资料库…</p>}
        {visibleLibrary && page === 'recent' &&
          <RecentView library={visibleLibrary} mutate={mutate} onOpen={setOpenedId}
            onIdeas={() => { window.location.hash = 'ideas' }} onReview={() => { window.location.hash = 'review' }} />}
        {ordered && page === 'ideas' && <IdeasView entries={ordered} onOpen={setOpenedId} />}
        {ordered && page === 'library' && <LibraryView entries={ordered} onOpen={setOpenedId} />}
        {ordered && page === 'review' && <ReviewView entries={ordered} onOpen={setOpenedId} />}
      </main>
      {opened && visibleLibrary && <EntryDetails key={opened.id} entry={opened} library={visibleLibrary}
        onOpen={setOpenedId} onClose={() => setOpenedId('')} mutate={mutate} />}
      {backupOpen && <BackupDialog onClose={() => setBackupOpen(false)}
        onRestore={async (text) => { applyCommit(await restoreBackup(text)) }} />}
    </div>
  )
}
