import { useEffect, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import { Dialog } from './Details'
import { Feedback } from './forms'
import { searchEntries, type Library } from './model'
import { EntryRow, type OpenEntry } from './Workspace'

export function CanvasSearch({ library, placed, busy, feedback, onChoose, onClose }: {
  library: Library; placed: ReadonlySet<string>; busy: boolean; feedback: { text: string; error: boolean };
  onChoose: OpenEntry; onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const matches = searchEntries(library.entries.filter((entry) => !entry.archivedAt), library.reflections, query)
  useEffect(() => { input.current?.focus() }, [])

  return <Dialog title="搜索拾念" onClose={onClose}>
    <form onSubmit={(event) => {
      event.preventDefault()
      if (!busy && matches[0]) onChoose(matches[0].entry.id)
    }}>
      <label className="search-box">
        <Search size={19} aria-hidden="true" />
        <span className="sr-only">搜索全库</span>
        <input ref={input} type="search" placeholder="搜标题、正文、链接或感想" value={query}
          onChange={(event) => setQuery(event.target.value)} />
      </label>
    </form>
    <Feedback value={feedback} />
    <div className="canvas-search-results">
      {matches.slice(0, 20).map(({ entry, reflection }) => <EntryRow key={entry.id} entry={entry} reflection={reflection}
        disabled={busy} action={placed.has(entry.id) ? '定位' : '放上画布'} onOpen={onChoose} />)}
      {matches.length === 0 && <p className="muted" role="status">没有匹配的记录。</p>}
      {matches.length > 20 && <p className="muted" role="status">找到 {matches.length} 条，输入更多关键词可以缩小范围。</p>}
    </div>
  </Dialog>
}
