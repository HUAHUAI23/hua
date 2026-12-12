/** 声明媒体表单当前所处的容器，供表单内的浮层决定自己开在哪里。 */
import { createContext, useContext, useMemo, type ReactNode } from 'react'

export interface ComposerSurfaceValue {
  /**
   * 有界容器（对话框、侧栏）提供它，表单里的 AI 入口就交给容器去开：
   * 浮层会被 portal 到容器外面盖住容器本身，而且对话框的滚动锁定会让
   * 浮层里的对话滚不动。画布不提供，浮层照旧。
   */
  openAssistant?: (() => void) | undefined
}

const ComposerSurfaceContext = createContext<ComposerSurfaceValue>({})

export function ComposerSurfaceProvider({
  children,
  openAssistant,
}: {
  children: ReactNode
  openAssistant?: (() => void) | undefined
}) {
  const value = useMemo<ComposerSurfaceValue>(() => ({ openAssistant }), [openAssistant])
  return <ComposerSurfaceContext.Provider value={value}>{children}</ComposerSurfaceContext.Provider>
}

export const useComposerSurface = (): ComposerSurfaceValue => useContext(ComposerSurfaceContext)
