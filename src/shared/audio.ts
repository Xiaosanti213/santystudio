export interface AudioCleanupOptions {
  denoise?: boolean
  normalize?: boolean
}

// Sidechain ducking: when the voice track rises above this RMS level the music
// gain is pulled toward `DUCK_FLOOR * base`. Shared by the live preview (which
// meters the voice with an AnalyserNode) so the audition follows the same
// curve the export applies via ffmpeg's sidechaincompress.
export const DUCK_THRESHOLD = 0.02
export const DUCK_KNEE_MULT = 4
export const DUCK_FLOOR = 0.2
export const DUCK_ATTACK = 0.02
export const DUCK_RELEASE = 0.35
// ffmpeg's sidechaincompress takes threshold as a linear amplitude in
// [0.000976563, 1]; 0.02 linear ≈ -34 dBFS, matching the preview curve.

// Pure gain curve for the preview's meter-driven ducking. `level` is the
// voice RMS in [0,1]; returns the music gain in [0,1]. Below threshold the
// music plays at `base`; at/above `threshold * DUCK_KNEE_MULT` it is fully
// ducked to `base * floor`; between them a soft linear knee bridges the two.
export function computeDuckGain(
  level: number,
  base: number,
  floor = DUCK_FLOOR,
  threshold = DUCK_THRESHOLD
): number {
  if (level <= threshold) return base
  const knee = threshold * DUCK_KNEE_MULT
  if (level >= knee) return base * floor
  const t = (level - threshold) / (knee - threshold)
  return base * (1 + (floor - 1) * t)
}

// Build the ffmpeg audio filtergraph lines for the cleanup stage. Pure function
// of the options so it can be unit-tested; the export applies it to [rawa] and
// maps the result as the final audio track.
//
// Order: denoise first, then loudness-normalize. Denoising can change the
// perceived loudness, so normalising last guarantees the output lands on the
// target loudness (EBU R128: I=-16 LUFS, true-peak -1.5 dBTP, LRA 11) regardless
// of what afftdn did to the gain.
//
// When nothing is enabled, returns an empty list so the caller can map [rawa]
// directly and keep the filtergraph minimal.
export function buildAudioFilterChain(
  input: string,
  output: string,
  opts: AudioCleanupOptions
): string[] {
  const lines: string[] = []
  let src = input
  if (opts.denoise) {
    const dst = `${output}_dn`
    lines.push(`[${src}]afftdn=nr=12:nf=-40[${dst}];`)
    src = dst
  }
  if (opts.normalize) {
    lines.push(`[${src}]loudnorm=I=-16:TP=-1.5:LRA=11[${output}];`)
    src = output
  }
  if (src !== output) {
    // No filter was applied: alias input → output so callers can always map the
    // output label without branching.
    lines.push(`[${src}]anull[${output}];`)
  }
  return lines
}