import { test } from 'node:test'
import assert from 'node:assert/strict'
import { attachRecordingChunks, finishRecordingChunks } from '../src/renderer/src/lib/recording-chunks.ts'

class FakeRecorder extends EventTarget {
  state: 'recording' | 'inactive' = 'recording'
  finalChunk = new Blob(['tail'])

  emit(blob: Blob): void {
    const event = new Event('dataavailable')
    Object.defineProperty(event, 'data', { value: blob })
    this.dispatchEvent(event)
  }

  stop(): void {
    this.state = 'inactive'
    this.emit(this.finalChunk)
    this.dispatchEvent(new Event('stop'))
  }
}

test('stop waits for final data and sends chunks in recording order', async () => {
  const recorder = new FakeRecorder()
  const sent: string[] = []
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const first = new Blob(['first'])
  const read = first.arrayBuffer.bind(first)
  first.arrayBuffer = async () => { await gate; return read() }
  const finish = attachRecordingChunks(recorder as unknown as MediaRecorder, 'session', (id, chunk) => {
    assert.equal(id, 'session')
    sent.push(Buffer.from(chunk).toString())
  })
  recorder.emit(first)
  let done = false
  const stopping = finishRecordingChunks([finish]).then(() => { done = true })
  await Promise.resolve()
  assert.equal(done, false)
  release()
  await stopping
  assert.deepEqual(sent, ['first', 'tail'])
})

test('chunk conversion errors are reported after all recorders stop', async () => {
  const failed = new FakeRecorder()
  failed.finalChunk.arrayBuffer = async () => { throw new Error('read failed') }
  const other = new FakeRecorder()
  const sent: string[] = []
  const a = attachRecordingChunks(failed as unknown as MediaRecorder, 's', () => {})
  const b = attachRecordingChunks(other as unknown as MediaRecorder, 's', (_id, chunk) => {
    sent.push(Buffer.from(chunk).toString())
  })
  await assert.rejects(finishRecordingChunks([a, b]), /read failed/)
  assert.deepEqual(sent, ['tail'])
})
