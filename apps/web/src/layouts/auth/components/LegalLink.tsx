import type { ReactNode } from 'react'
import cn from '@/utils/cn'

interface Props {
  children: ReactNode
  href: string
  className?: string
}

/** A legal page link. Opens in a new tab so nobody loses their sign-up progress. */
const LegalLink = ({ children, className, href }: Props) => (
  <a
    href={href}
    rel='noopener noreferrer'
    target='_blank'
    className={cn(
      'text-primary-9 underline underline-offset-2 transition-opacity hover:opacity-80 active:opacity-70',
      className,
    )}
  >
    {children}
  </a>
)

LegalLink.displayName = 'LegalLink'
export default LegalLink
