export function attachRecordingChunks(
  recorder: MediaRecorder,
  sessionId: string,
  send: (sessionId: string, chunk: ArrayBuffer) => void
): () => Promise<void> {
  let pending = Promise.resolve()
  let failure: unknown
  const stopped = new Promise<void>((resolve) => {
    recorder.addEventListener('stop', () => resolve(), { once: true })
  })
  recorder.addEventListener('error', () => {
    failure ??= new Error('媒体录制器发生错误')
  })
  recorder.addEventListener('dataavailable', (event: BlobEvent) => {
    if (event.data.size === 0) return
    pending = pending.then(async () => {
      try {
        send(sessionId, await event.data.arrayBuffer())
      } catch (error) {
        failure ??= error
      }
    })
  })
  return async () => {
    if (recorder.state !== 'inactive') recorder.stop()
    await stopped
    await pending
    if (failure) throw failure
  }
}

export async function finishRecordingChunks(writers: (() => Promise<void>)[]): Promise<void> {
  const results = await Promise.allSettled(writers.map((finish) => finish()))
  const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
  if (failure) throw failure.reason
}
