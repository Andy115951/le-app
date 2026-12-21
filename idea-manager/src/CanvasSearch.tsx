import { useEffect, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import { Dialog } from './Details'
import { matchesText, recentEntries, type Entry } from './model'
import { EntryRow, type OpenEntry } from './Workspace'

export function CanvasSearch({ entries, onChoose, onClose }: {
  entries: Entry[]; onChoose: OpenEntry; onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const terms = query.toLocaleLowerCase().trim().split(/\s+/u).filter(Boolean)
  const matches = recentEntries(entries).filter((entry) => matchesText(terms, entry))
  useEffect(() => { input.current?.focus() }, [])

  return <Dialog title="查找画布卡片" onClose={onClose}>
    <form onSubmit={(event) => {
      event.preventDefault()
      if (matches[0]) onChoose(matches[0].id)
    }}>
      <label className="search-box">
        <Search size={19} aria-hidden="true" />
        <span className="sr-only">搜索画布卡片</span>
        <input ref={input} type="search" placeholder="搜想法、随记、链接或书摘" value={query}
          onChange={(event) => setQuery(event.target.value)} />
      </label>
    </form>
    <div className="canvas-search-results">
      {matches.slice(0, 20).map((entry) => <EntryRow key={entry.id} entry={entry} onOpen={onChoose} />)}
      {matches.length === 0 && <p className="muted" role="status">没有匹配的卡片。</p>}
      {matches.length > 20 && <p className="muted" role="status">找到 {matches.length} 张，输入更多关键词可以缩小范围。</p>}
    </div>
  </Dialog>
}
