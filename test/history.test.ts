import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeProject } from '../src/shared/defaults.ts'
import type { ProjectMeta } from '../src/shared/types.ts'

const g = globalThis as unknown as { window?: { api: { saveProject: (m: ProjectMeta) => Promise<boolean> } } }
g.window = { api: { saveProject: async () => true } }

const { useStore } = await import('../src/renderer/src/store/useStore.ts')
const { useHistory } = await import('../src/renderer/src/store/history.ts')

function seed(): ProjectMeta {
  return normalizeProject({
    id: 'test-' + Math.random().toString(36).slice(2),
    name: 't',
    videoPath: '/tmp/x.mp4',
    duration: 10,
    width: 1920,
    height: 1080,
    subtitles: [
      { id: 'a', text: 'a', start: 0, end: 1 },
      { id: 'b', text: 'b', start: 2, end: 3 }
    ]
  })
}

before(() => {
  useStore.setState({ project: seed() })
  useHistory.getState().reset()
})

test('commit + undo restores previous state', () => {
  const p = useStore.getState().project!
  useStore.setState({ project: { ...p, removedSubs: [] } })
  useHistory.getState().reset()

  useHistory.getState().commit({ removedSubs: ['a'] })
  assert.deepEqual(useStore.getState().project!.removedSubs, ['a'])
  assert.equal(useHistory.getState().canUndo(), true)

  useHistory.getState().undo()
  assert.deepEqual(useStore.getState().project!.removedSubs, [])
  assert.equal(useHistory.getState().canRedo(), true)

  useHistory.getState().redo()
  assert.deepEqual(useStore.getState().project!.removedSubs, ['a'])
})

test('begin/live/commit produces a single history entry for a drag', () => {
  const p = useStore.getState().project!
  useStore.setState({ project: { ...p, masks: [] } })
  useHistory.getState().reset()
  assert.equal(useHistory.getState().canUndo(), false)

  useHistory.getState().begin()
  useHistory.getState().live({ masks: [{ id: 'm1', x: 0, y: 0, w: 0.1, h: 0.1, start: 0, end: 5, type: 'blur' as const }] })
  useHistory.getState().live({ masks: [{ id: 'm1', x: 0.2, y: 0, w: 0.1, h: 0.1, start: 0, end: 5, type: 'blur' as const }] })
  assert.equal(useStore.getState().project!.masks[0].x, 0.2)
  // begin snapshotted once; live did not add entries
  let undos = 0
  while (useHistory.getState().canUndo()) {
    useHistory.getState().undo()
    undos++
  }
  assert.equal(undos, 1)
})

test('commit pushes past and clears future', () => {
  const p = useStore.getState().project!
  useStore.setState({ project: { ...p, zoomKeyframes: [] } })
  useHistory.getState().reset()

  useHistory.getState().commit({ zoomKeyframes: [{ t: 1, zoom: 1.2, cx: 0.5, cy: 0.5 }] })
  useHistory.getState().undo()
  assert.equal(useHistory.getState().canRedo(), true)

  useHistory.getState().commit({ zoomKeyframes: [{ t: 2, zoom: 1.1, cx: 0.5, cy: 0.5 }] })
  assert.equal(useHistory.getState().canRedo(), false)
  assert.equal(useStore.getState().project!.zoomKeyframes![0].t, 2)
})