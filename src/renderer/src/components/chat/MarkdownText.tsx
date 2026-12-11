import { memo, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Check, Copy } from 'lucide-react'
import { SmartLink } from './SmartLink'
import { PreviewableImage } from './PreviewableImage'
import { remarkLinkifyPaths } from '../../lib/remarkLinkifyPaths'

export const MarkdownText = memo(function MarkdownText({ text }: { text: string }): React.JSX.Element {
  return (
    <div className="markdown">
      <Markdown
        remarkPlugins={[remarkGfm, remarkLinkifyPaths]}
        components={{
          a: (props) => <SmartLink href={props.href}>{props.children}</SmartLink>,
          img: ({ src, alt, title, width, height }) => src
            ? <PreviewableImage src={src} alt={alt} title={title} width={width} height={height} />
            : <img alt={alt} title={title} />,
          pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
          code: ({ className, children }) => {
            const isBlock = Boolean(className)
            if (isBlock) return <code className={className}>{children}</code>
            return <code className="inline-code">{children}</code>
          },
          table: ({ children }) => (
            <div className="table-wrap">
              <table>{children}</table>
            </div>
          )
        }}
      >
        {text}
      </Markdown>
    </div>
  )
})

function CodeBlock({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  const text = extractText(children)

  const copy = (): void => {
    void navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 1400)
  }

  return (
    <div className="code-block">
      <button type="button" className="code-copy" onClick={copy} aria-label="Copy code">
        {copied ? <Check size={12} /> : <Copy size={12} />}
      </button>
      <pre>{children}</pre>
    </div>
  )
}

function extractText(node: React.ReactNode): string {
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractText).join('')
  if (node && typeof node === 'object' && 'props' in node) {
    return extractText((node as { props: { children?: React.ReactNode } }).props.children)
  }
  return ''
}
