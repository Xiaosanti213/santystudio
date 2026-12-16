import { useEffect } from 'react'
import { useStore } from './store/useStore'
import { useSettings } from './store/settings'
import Home from './pages/Home'
import Recorder from './pages/Recorder'
import Editor from './pages/Editor'
import Settings from './pages/Settings'
import ToastViewport from './components/Toast'
import { dispatchHotkeyAction } from './recording-controller'

export default function App(): JSX.Element {
  const view = useStore((s) => s.view)
  const project = useStore((s) => s.project)
  const setView = useStore((s) => s.setView)
  const setProject = useStore((s) => s.setProject)
  const loadSettings = useSettings((s) => s.load)

  useEffect(() => {
    loadSettings()
    window.api.listProjects().catch(() => {})
  }, [loadSettings])

  // Global hotkey listener lives at the root so it always has a receiver, even
  // when the Recorder page is not mounted (Home/Editor). A "start" press with
  // no active Recorder navigates to the recorder view; pause/stop are delegated
  // to the mounted Recorder via the controller registry.
  useEffect(() => {
    if (typeof window.api?.onRecordHotkey !== 'function') return
    const off = window.api.onRecordHotkey((action) => {
      const handled = dispatchHotkeyAction(action)
      if (!handled && action === 'toggle-record') {
        setView('recorder')
      }
    })
    return off
  }, [setView])

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand" onClick={() => { setProject(null); setView('home') }}>
          <span className="logo">S</span>
          <span className="brand-name">SantyStudio</span>
        </div>
        <div className="topbar-actions">
          {view === 'recorder' && <span className="hint">选择屏幕后开始录制</span>}
          {view === 'editor' && project && <span className="hint">{project.name}</span>}
          {view !== 'settings' && (
            <button className="btn ghost" title="设置" onClick={() => setView('settings')}>⚙ 设置</button>
          )}
          {view !== 'home' && view !== 'settings' && (
            <button className="btn ghost" onClick={() => setView('home')}>← 返回</button>
          )}
        </div>
      </header>
      <main className="view">
        {view === 'home' && <Home />}
        {view === 'recorder' && <Recorder />}
        {view === 'editor' && <Editor />}
        {view === 'settings' && <Settings />}
      </main>
      <ToastViewport />
    </div>
  )
}