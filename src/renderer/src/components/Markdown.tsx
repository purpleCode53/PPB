import type { ReactNode } from 'react'

/**
 * A small Markdown renderer for agent answers: paragraphs, headings, lists, quotes, fenced code,
 * tables, and inline code / bold / italic / links. It builds React elements (never raw HTML), so
 * text from the agent or a page can't inject markup. Links open in a new PPB tab.
 */
export function Markdown({ text }: { text: string }): React.JSX.Element {
  return <div className="md">{blocks(text)}</div>
}

function openLink(href: string): void {
  void window.browser.tabs.create(href)
}

const SAFE_URL = /^(https?:|mailto:)/i

function inline(text: string, key = 0): ReactNode[] {
  const out: ReactNode[] = []
  // `code` | **bold** | *italic* / _italic_ | [label](url) | bare URL
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|(?<![\w*])\*([^*\s][^*]*)\*(?!\w)|(?<!\w)_([^_\s][^_]*)_(?!\w)|\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const k = `${key}-${m.index}`
    if (m[1] !== undefined) out.push(<code key={k}>{m[1]}</code>)
    else if (m[2] !== undefined) out.push(<strong key={k}>{inline(m[2], key + 1)}</strong>)
    else if (m[3] !== undefined || m[4] !== undefined) out.push(<em key={k}>{inline(m[3] ?? m[4], key + 1)}</em>)
    else {
      const label = m[5] ?? m[7]
      const href = m[6] ?? m[7]
      out.push(
        SAFE_URL.test(href) ? (
          <a
            key={k}
            href={href}
            title={href}
            onClick={(e) => {
              e.preventDefault()
              openLink(href)
            }}
          >
            {m[5] !== undefined ? inline(label, key + 1) : label}
          </a>
        ) : (
          label
        )
      )
    }
    last = re.lastIndex
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/

function cells(row: string): string[] {
  return row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
}

function blocks(text: string): ReactNode[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const out: ReactNode[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const key = out.length

    // Fenced code (an unclosed fence while streaming runs to the end).
    const fence = /^\s*(```|~~~)\s*([\w+-]*)/.exec(line)
    if (fence) {
      const body: string[] = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++])
      i++
      out.push(
        <pre key={key}>
          <code>{body.join('\n')}</code>
        </pre>
      )
      continue
    }

    if (!line.trim()) {
      i++
      continue
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      const level = Math.min(heading[1].length + 2, 6)
      const Tag = `h${level}` as 'h3' | 'h4' | 'h5' | 'h6'
      out.push(<Tag key={key}>{inline(heading[2])}</Tag>)
      i++
      continue
    }

    if (/^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(line)) {
      out.push(<hr key={key} />)
      i++
      continue
    }

    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      const head = cells(line)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]))
      out.push(
        <div key={key} className="md-table">
          <table>
            <thead>
              <tr>{head.map((c, j) => <th key={j}>{inline(c)}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>{head.map((_, j) => <td key={j}>{inline(r[j] ?? '')}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )
      continue
    }

    if (/^\s*>/.test(line)) {
      const body: string[] = []
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''))
      out.push(<blockquote key={key}>{blocks(body.join('\n'))}</blockquote>)
      continue
    }

    const item = LIST_ITEM.exec(line)
    if (item) {
      const ordered = /\d/.test(item[2])
      const indent = item[1].length
      const items: string[][] = []
      while (i < lines.length) {
        const m = LIST_ITEM.exec(lines[i])
        if (m && m[1].length <= indent) {
          items.push([m[3]])
          i++
        } else if (lines[i].trim() && /^\s+/.test(lines[i]) && items.length) {
          // Continuation or nested list: keep it with the current item, dedented.
          items[items.length - 1].push(lines[i].slice(Math.min(indent + 2, lines[i].search(/\S/))))
          i++
        } else break
      }
      const children = items.map((body, j) => (
        <li key={j}>{body.length === 1 ? inline(body[0]) : blocks(body.join('\n'))}</li>
      ))
      out.push(ordered ? <ol key={key}>{children}</ol> : <ul key={key}>{children}</ul>)
      continue
    }

    // Paragraph: consecutive plain lines, with line breaks kept.
    const para: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s*(```|~~~|#{1,6}\s|>)/.test(lines[i]) &&
      !LIST_ITEM.test(lines[i])
    ) {
      para.push(lines[i++])
    }
    if (para.length === 0) {
      // A line no rule above consumed; show it as text rather than loop on it.
      para.push(lines[i++])
    }
    out.push(
      <p key={key}>
        {para.flatMap((l, j) => (j === 0 ? inline(l, j * 1000) : [<br key={`br${j}`} />, ...inline(l, j * 1000)]))}
      </p>
    )
  }
  return out
}
