import { type ClassValue, clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'

/**
 * 合并 Tailwind CSS 类名
 * 使用 clsx 处理条件类名，使用 tailwind-merge 合并冲突的 Tailwind 类
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}

/** 全局可替换等宽字体栈（与 frontend/src/styles/fonts.css 中 HadiceMono 对齐） */
export const MONO_FONT_FAMILY =
  "'HadiceMono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace"

/** 菜单高亮块滑动（主菜单/便捷工具共用）：快速平滑指数缓出，无过冲 */
export const NAV_HIGHLIGHT_MS = 220
export const NAV_HIGHLIGHT_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'
export const NAV_HIGHLIGHT_CLS = 'bg-primary/12 ring-1 ring-inset ring-primary/25 dark:bg-primary/25 dark:ring-primary/45'

