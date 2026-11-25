import type { Working } from '../../../../shared/types'

export const DECISION_PATCHES = {
  reset: {
    destination: 'unresolved',
    spotify: null,
    localPending: false,
    reviewDeferred: false,
    local: null,
    excluded: false,
  },
  exclude: { excluded: true },
  restore: { excluded: false },
  defer: {
    destination: 'unresolved',
    localPending: false,
    reviewDeferred: true,
  },
  localPending: {
    destination: 'unresolved',
    localPending: true,
    reviewDeferred: false,
  },
} satisfies Record<string, Partial<Working>>

export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type.toLowerCase()
    return !['checkbox', 'radio', 'button', 'submit', 'reset'].includes(type)
  }
  return false
}

export function isInteractiveSpaceTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (isEditableEventTarget(target)) return true
  return Boolean(
    target.closest(
      'button, a, summary, input, select, textarea, [role="button"], [role="checkbox"], [role="switch"], [role="tab"], [role="menuitem"], [role="option"]',
    ),
  )
}
