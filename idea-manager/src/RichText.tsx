import { Fragment } from 'react'
import { markdownInline, parseMarkdown } from './markdown'

function Inline({ text }: { text: string }) {
  return markdownInline(text).map((part, index) => {
    if (part.kind === 'strong') return <strong key={index}>{part.text}</strong>
    if (part.kind === 'code') return <code key={index}>{part.text}</code>
    return <Fragment key={index}>{part.text}</Fragment>
  })
}

export function RichText({ text }: { text: string }) {
  return <div className="rich-text">
    {parseMarkdown(text).map((block, index) => {
      switch (block.kind) {
        case 'heading': {
          const Heading = block.level === 1 ? 'h3' : block.level === 2 ? 'h4' : 'h5'
          return <Heading key={index}><Inline text={block.text} /></Heading>
        }
        case 'code': return <pre key={index}><code>{block.text}</code></pre>
        case 'quote': return <blockquote key={index}><Inline text={block.text} /></blockquote>
        case 'list': {
          const items = block.items.map((item, position) => <li key={position}><Inline text={item} /></li>)
          return block.start === undefined ? <ul key={index}>{items}</ul> : <ol key={index} start={block.start}>{items}</ol>
        }
        case 'table': return <div key={index} className="rich-table-scroll" tabIndex={0} role="region" aria-label="表格，可横向滚动">
          <table>
            <thead><tr>{block.headers.map((header, column) => <th key={column} scope="col"><Inline text={header} /></th>)}</tr></thead>
            <tbody>{block.rows.map((row, position) => <tr key={position}>
              {row.map((cell, column) => <td key={column}><Inline text={cell} /></td>)}
            </tr>)}</tbody>
          </table>
        </div>
        case 'text': return <p key={index}><Inline text={block.text} /></p>
      }
    })}
  </div>
}
