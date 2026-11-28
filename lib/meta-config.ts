/**
 * Monthly sales goal ("meta do mês") configuration for Amo Fit.
 * Stored in the browser so the store can set its own target without a backend change.
 */

import { SETTINGS_EVENT } from '@/lib/pix-config'

const STORAGE_KEY_META = 'amofit_monthly_goal'

/**
 * Retrieves the stored monthly sales goal in BRL.
 *
 * @returns The goal amount, or 0 when none is configured.
 */
export function getMonthlyGoal(): number {
  if (typeof window === 'undefined') return 0
  try {
    const raw = localStorage.getItem(STORAGE_KEY_META)
    const value = raw ? Number(raw) : 0
    return Number.isFinite(value) && value > 0 ? value : 0
  } catch {
    return 0
  }
}

/**
 * Persists the monthly sales goal into browser local storage.
 *
 * @param goal The goal amount in BRL (0 clears it).
 */
export function setMonthlyGoal(goal: number): void {
  if (typeof window === 'undefined') return
  try {
    if (Number.isFinite(goal) && goal > 0) {
      localStorage.setItem(STORAGE_KEY_META, String(goal))
    } else {
      localStorage.removeItem(STORAGE_KEY_META)
    }
  } catch {
    // Graceful fallback for restricted storage environments
  }
  window.dispatchEvent(new Event(SETTINGS_EVENT))
}

/** Há meta salva neste aparelho (de antes de ir para o servidor)? */
export function hasLocalMonthlyGoal(): boolean {
  return getMonthlyGoal() > 0
}
