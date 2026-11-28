'use client'

import { useEffect } from 'react'
import { getStoreSettings, saveMonthlyGoal, saveStorePix } from '@/app/actions/settings'
import { getStorePixConfig, hasLocalPixConfig, setStorePixConfig } from '@/lib/pix-config'
import { getMonthlyGoal, hasLocalMonthlyGoal, setMonthlyGoal } from '@/lib/meta-config'

let syncedThisLoad = false

/**
 * Deixa a chave Pix e a meta do mês iguais em todos os aparelhos.
 * Ao abrir o app: o que está no servidor vale e fica guardado no aparelho (para o
 * comprovante e a cobrança lerem na hora). Se o servidor ainda não tem, envia o que
 * este aparelho já tinha salvo (assim nada do que foi configurado antes se perde).
 * Não desenha nada.
 */
export function StoreSettingsSync() {
  useEffect(() => {
    if (syncedThisLoad) return
    syncedThisLoad = true
    ;(async () => {
      const s = await getStoreSettings()
      if (!s.available) return
      if (s.pix) setStorePixConfig(s.pix)
      else if (hasLocalPixConfig() && getStorePixConfig().key) await saveStorePix(getStorePixConfig())
      if (s.monthlyGoal != null) setMonthlyGoal(s.monthlyGoal)
      else if (hasLocalMonthlyGoal()) await saveMonthlyGoal(getMonthlyGoal())
    })().catch(() => {
      // Sem internet ou sessão: o app segue com o que está no aparelho
    })
  }, [])
  return null
}
