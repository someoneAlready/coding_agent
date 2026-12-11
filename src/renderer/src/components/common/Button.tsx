import clsx from 'clsx'
import { forwardRef, type ReactNode } from 'react'

export const Button = forwardRef<
  HTMLButtonElement,
  {
    children: ReactNode
    variant?: 'primary' | 'secondary' | 'ghost' | 'danger'
    size?: 'sm' | 'md'
  } & React.ButtonHTMLAttributes<HTMLButtonElement>
>(function Button({ children, variant = 'secondary', size = 'md', className, ...props }, ref) {
  return (
    <button
      ref={ref}
      className={clsx('btn', `btn--${variant}`, `btn--${size}`, className)}
      type="button"
      {...props}
    >
      {children}
    </button>
  )
})

export function IconButton({
  label,
  children,
  className,
  ...props
}: { label: string; children: ReactNode } & React.ButtonHTMLAttributes<HTMLButtonElement>): React.JSX.Element {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={clsx('icon-btn', className)}
      {...props}
    >
      {children}
    </button>
  )
}

export function Pill({
  children,
  tone = 'neutral',
  title
}: {
  children: ReactNode
  tone?: 'neutral' | 'success' | 'danger' | 'warn' | 'accent'
  title?: string
}): React.JSX.Element {
  return (
    <span className={clsx('pill', `pill--${tone}`)} title={title}>
      {children}
    </span>
  )
}

export function Spinner({ size = 12 }: { size?: number }): React.JSX.Element {
  return <span className="spinner" style={{ width: size, height: size }} aria-label="loading" />
}
