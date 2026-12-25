/** Error boundary keeping a Documents render failure visible and retryable. */
import { Component, type ErrorInfo, type ReactNode } from 'react'
import styles from './documents.module.css'

/** Props for `RenderErrorBoundary`. */
export interface RenderErrorBoundaryProps {
  /** Guarded region, used in the diagnostic log and the fallback test id. */
  readonly area: 'workspace' | 'editor'
  readonly message: string
  readonly retryLabel: string
  /** A change of this value clears a captured failure. */
  readonly resetKey?: string | undefined
  /** Called before the children mount again after the retry button. */
  readonly onRetry?: () => void
  readonly children: ReactNode
}

/**
 * Replace a crashed subtree with a localized error and a retry button.
 * The slot renderer's boundary would otherwise empty the whole main panel.
 */
export class RenderErrorBoundary extends Component<RenderErrorBoundaryProps, { readonly failed: boolean }> {
  override state = { failed: false }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error(`hua-ui-documents: ${this.props.area} render failed`, error, info.componentStack)
  }

  override componentDidUpdate(previous: RenderErrorBoundaryProps): void {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) this.setState({ failed: false })
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children
    return (
      <div className={styles.stateBox} role="alert" data-testid={`documents-render-error-${this.props.area}`}>
        <p className={styles.stateTitle}>{this.props.message}</p>
        <button
          type="button"
          className={styles.secondaryButton}
          onClick={() => {
            this.props.onRetry?.()
            this.setState({ failed: false })
          }}
        >
          {this.props.retryLabel}
        </button>
      </div>
    )
  }
}
