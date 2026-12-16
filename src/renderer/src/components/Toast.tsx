import { useToast } from '../store/toast'

export default function ToastViewport(): JSX.Element {
  const toasts = useToast((s) => s.toasts)
  const remove = useToast((s) => s.remove)
  return (
    <div className="toast-viewport">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.type}`} onClick={() => remove(t.id)}>
          <span className="toast-icon">
            {t.type === 'success' ? '✓' : t.type === 'error' ? '✕' : t.type === 'warn' ? '!' : 'i'}
          </span>
          <span className="toast-text">{t.text}</span>
        </div>
      ))}
    </div>
  )
}