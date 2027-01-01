/** 会话与稿件的可拖动分栏。移植 mina StageSplit 的拖动手柄和按界面保存的宽度。 */
import { useRef, type ReactNode } from 'react'
import { clampPanelWidth, PANEL_WIDTH } from './place.ts'
import styles from './workspace.module.css'

const KEY_STEP = 2

/**
 * 会话始终挂载，稿件收起、放大或窄窗覆盖时都不丢失输入内容。
 * @param props - 会话、可选的稿件面板及其宽度百分比。
 * @returns 分栏容器。收起稿件时会话居中，右上角显示当前步骤产出。
 */
export function WorkspaceSplit({ children, aside, outputs, expanded, width, resizeLabel, onResize }: {
  readonly children: ReactNode
  readonly outputs?: ReactNode
  readonly aside?: ReactNode
  readonly expanded: boolean
  readonly width: number
  readonly resizeLabel: string
  readonly onResize: (width: number) => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)
  const layout = !aside ? 'conversation' : expanded ? 'manuscript' : 'split'
  return (
    <div className={styles.split} data-layout={layout} ref={root} style={{ '--panel-width': `${String(width)}%` } as React.CSSProperties}>
      <div className={styles.splitMain}>{children}</div>
      {outputs}
      {aside ? (
        <>
          <div
            aria-label={resizeLabel}
            aria-orientation="vertical"
            aria-valuemax={PANEL_WIDTH.max}
            aria-valuemin={PANEL_WIDTH.min}
            aria-valuenow={width}
            className={styles.handle}
            onKeyDown={event => {
              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
              event.preventDefault()
              onResize(clampPanelWidth(width + (event.key === 'ArrowLeft' ? KEY_STEP : -KEY_STEP)))
            }}
            onLostPointerCapture={() => { dragging.current = false }}
            onPointerDown={event => {
              event.currentTarget.setPointerCapture(event.pointerId)
              dragging.current = true
            }}
            onPointerMove={event => {
              const box = root.current?.getBoundingClientRect()
              if (dragging.current && box?.width) onResize(clampPanelWidth((box.right - event.clientX) / box.width * 100))
            }}
            role="separator"
            tabIndex={0}
          />
          <div className={styles.splitAside}>{aside}</div>
        </>
      ) : null}
    </div>
  )
}
