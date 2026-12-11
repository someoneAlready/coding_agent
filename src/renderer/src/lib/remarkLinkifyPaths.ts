/**
 * remark plugin: turn bare absolute paths and `~/` paths in plain text into
 * markdown links, so chat output like "fixed /Users/me/repo/src/app.ts:42"
 * becomes clickable. Code (block or inline) is never touched — code nodes
 * carry their text in `value`, not in text children.
 */

interface NodeAny {
  type: string
  value?: string
  url?: string
  title?: string | null
  children?: NodeAny[]
}

/**
 * One path segment: not whitespace, brackets, quotes, commas or CJK
 * punctuation (paths in prose run straight into following sentences). The
 * colon stays in so `file.ts:42` links carry their line number.
 */
const SEG = "[^\\s,;!?()<>\\[\\]{}`\"'|\\\\。、；！？…「」『』《》〈〉（），“”‘’]"
/** The path must start after a non-word boundary so URL innards never match. */
const PATH_SOURCE = `(^|[^\\w:/.])((?:/${SEG}+){2,}|~/${SEG}+/${SEG}+)`
/** Punctuation that often trails a path in prose (incl. CJK). */
const TRAILING = /[.,;:!?)\]}'"”』」》、。,;:!?…]+$/

function splitText(value: string): NodeAny[] {
  const out: NodeAny[] = []
  const re = new RegExp(PATH_SOURCE, 'g')
  let last = 0
  let match: RegExpExecArray | null
  while ((match = re.exec(value)) !== null) {
    let path = match[2].replace(TRAILING, '')
    if (path.length < 2 || path.indexOf('/', 1) === -1) continue
    const start = match.index + match[1].length
    const end = start + path.length
    if (start > last) out.push({ type: 'text', value: value.slice(last, start) })
    out.push({ type: 'link', url: path, title: null, children: [{ type: 'text', value: path }] })
    last = end
    re.lastIndex = end
  }
  if (last < value.length) out.push({ type: 'text', value: value.slice(last) })
  return out.length > 0 ? out : [{ type: 'text', value }]
}

export function remarkLinkifyPaths(): (tree: NodeAny) => void {
  return (tree: NodeAny): void => {
    const walk = (node: NodeAny): void => {
      const children = node.children
      if (!Array.isArray(children)) return
      const next: NodeAny[] = []
      for (const child of children) {
        if (child.type === 'text' && typeof child.value === 'string' && child.value.includes('/')) {
          next.push(...splitText(child.value))
        } else {
          walk(child)
          next.push(child)
        }
      }
      node.children = next
    }
    walk(tree)
  }
}
