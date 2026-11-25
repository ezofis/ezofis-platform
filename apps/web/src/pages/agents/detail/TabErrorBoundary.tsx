import { Component, type ReactNode } from 'react'

interface Props {
  children: ReactNode
  /** Shown instead of the tab when it fails to render. */
  fallback: ReactNode
}

/** One broken tab must not blank the whole agent page (design section 7). */
export default class TabErrorBoundary extends Component<
  Props,
  { failed: boolean }
> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}
