// Pure, dependency-free helpers for the in-app "prepare Whisper" flow. The
// actual side effects (downloading the model over the network, brew-installing
// whisper-cpp, probing the filesystem) live in the main process; this module
// only owns the model vocabulary, URL construction, mirror ordering, and the
// readiness assessment so the copy + decision logic is unit-testable without
// booting Electron or hitting the network.
//
// Why this exists: a user who downloads the .dmg gets no whisper binary or
// model bundled (the model alone is ~150 MB). Previously they had to run
// `npm run setup` from the repo to get them — impossible for an end user. The
// renderer now exposes one-click "download model" / "install whisper-cpp"
// buttons in Settings; this module is the shared contract between the two
// sides of that flow.

export type WhisperModel = 'tiny' | 'base' | 'small' | 'medium' | 'large-v3'

export const WHISPER_MODELS: WhisperModel[] = ['tiny', 'base', 'small', 'medium', 'large-v3']

export const MODEL_REPO = 'ggerganov/whisper.cpp'

const DEFAULT_MIRROR = 'https://huggingface.co'
const MIRROR_BACKUP = 'https://hf-mirror.com'

export function modelFilename(model: WhisperModel | string): string {
  return `ggml-${model}.bin`
}

export function isValidWhisperModel(m: string): m is WhisperModel {
  return (WHISPER_MODELS as string[]).includes(m)
}

// Ordered list of mirrors to try, primary first. The backup (hf-mirror.com) is
// appended only when it differs from the primary, so a user who already set a
// custom mirror doesn't get duplicate attempts — but a default install still
// gets the China-friendly fallback for free.
export function modelMirrors(primary: string = DEFAULT_MIRROR): string[] {
  const p = primary.replace(/\/$/, '')
  const backup = MIRROR_BACKUP.replace(/\/$/, '')
  return backup === p ? [p] : [p, backup]
}

export function modelDownloadUrl(model: WhisperModel | string, mirror: string): string {
  const base = mirror.replace(/\/$/, '')
  return `${base}/${MODEL_REPO}/resolve/main/${modelFilename(model)}`
}

export interface WhisperDownloadProgress {
  model: WhisperModel | string
  mirror: string
  receivedBytes: number
  // null when the server sent no content-length (we can show bytes downloaded
  // but not a percentage).
  totalBytes: number | null
  percent: number | null
  finished?: boolean
  error?: string
}

// Raw facts the main process collects (file existence, PATH probe, brew
// availability). Kept separate from the assessment so tests can drive every
// branch without touching the real filesystem.
export interface WhisperSetupFacts {
  platform: NodeJS.Platform
  configuredBin: string
  configuredBinExists: boolean
  // Absolute path to the default-named binary if found on PATH, else null.
  defaultBinOnPath: string | null
  model: WhisperModel | string
  modelPath: string
  modelExists: boolean
  modelSizeBytes: number
  hasBrew: boolean
}

export interface WhisperSetupReport {
  platform: NodeJS.Platform
  binPath: string | null
  binReady: boolean
  model: WhisperModel | string
  modelPath: string
  modelReady: boolean
  modelSizeBytes: number
  ready: boolean
  hasBrew: boolean
  // True when the app can install the binary on the user's behalf (mac + brew).
  canAutoInstallBin: boolean
}

export function assessWhisperSetup(f: WhisperSetupFacts): WhisperSetupReport {
  const binPath = f.configuredBinExists ? f.configuredBin : f.defaultBinOnPath
  const binReady = f.configuredBinExists || !!f.defaultBinOnPath
  return {
    platform: f.platform,
    binPath,
    binReady,
    model: f.model,
    modelPath: f.modelPath,
    modelReady: f.modelExists,
    modelSizeBytes: f.modelSizeBytes,
    ready: binReady && f.modelExists,
    hasBrew: f.hasBrew,
    canAutoInstallBin: f.platform === 'darwin' && f.hasBrew
  }
}

export interface WhisperInstallResult {
  ok: boolean
  binPath?: string
  reason?: string
}