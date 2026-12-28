/**
 * Settings → Models → Transcription: a speech-to-text API of the person's own, with an OpenAI-style
 * /audio/transcriptions, used in place of the models on this computer. Off unless they turn it on.
 */

/** as Settings shows it: the key goes from Settings to main, never back */
export type RemoteAsrState = {
  enabled: boolean
  url: string
  model: string
  /** this computer's models stand in when the API fails */
  fallback: boolean
  hasKey: boolean
  /** what is wrong with it, in plain words */
  problem?: string
}
export type RemoteAsrInput = { enabled: boolean; url: string; model: string; fallback: boolean; key?: string }
export type RemoteAsrResult = { ok: true } | { ok: false; error: string }
