import { create } from 'zustand'

export type ToastType = 'info' | 'success' | 'error' | 'warn'

export interface Toast {
  id: number
  type: ToastType
  text: string
}

interface ToastState {
  toasts: Toast[]
  push: (text: string, type?: ToastType) => void
  remove: (id: number) => void
}

let seq = 0

export const useToast = create<ToastState>((set) => ({
  toasts: [],
  push: (text, type = 'info') => {
    const id = ++seq
    set((s) => ({ toasts: [...s.toasts, { id, type, text }] }))
    const ttl = type === 'error' ? 6000 : 3200
    setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
    }, ttl)
  },
  remove: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
}))

export const toast = {
  info: (t: string): void => useToast.getState().push(t, 'info'),
  success: (t: string): void => useToast.getState().push(t, 'success'),
  error: (t: string): void => useToast.getState().push(t, 'error'),
  warn: (t: string): void => useToast.getState().push(t, 'warn')
}