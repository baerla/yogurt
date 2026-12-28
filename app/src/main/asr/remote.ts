/**
 * The Remote Transcription API (shared/remoteAsr.ts): finished chunks go to an OpenAI-style /audio/transcriptions, and
 * what comes back is filtered the same way whisper's lines are. Only finished chunks are sent: never the quick readings
 * of a sentence still being spoken.
 */
import { joinSaid } from '../../shared/said'
import { languageName } from './appleSpeech'
import type { Chunk } from './chunker'
import { linesOf, requestTimeoutMs, wavBytes, type Heard, type Transcribe } from './transcribe'

export type RemoteConfig = { url: string; model: string; key?: string; fallback: boolean }

/** auth: the key was refused; unreachable: no answer; bad: an answer that isn't a transcript */
export class RemoteAsrError extends Error {
  constructor(readonly kind: 'auth' | 'unreachable' | 'bad', message: string) { super(message) }
}

/** failures in a row before the API is left alone for a while */
const FAILURES = 2
export const REMOTE_RETRY_MS = 60_000
/** someone is waiting for dictated words */
export const REMOTE_DICTATION_MS = 10_000

/**
 * Whether it is worth asking the API now. After two failures in a row it is left alone for a minute; a refused key
 * is not tried again until the settings change (reset).
 */
export function createRemoteHealth(now: () => number = Date.now) {
  let failures = 0, retryAt = 0, rejected = false
  return {
    skip: () => rejected || (failures >= FAILURES && now() < retryAt),
    ok() { failures = 0; rejected = false },
    failed(e: unknown) {
      failures++
      retryAt = now() + REMOTE_RETRY_MS
      if (e instanceof RemoteAsrError && e.kind === 'auth') rejected = true
    },
    reset() { failures = 0; retryAt = 0; rejected = false },
    rejected: () => rejected,
    /** the last request failed: ms until the next try is due (Infinity: not until the settings change); undefined: it answers */
    retryIn: (): number | undefined => (rejected ? Infinity : failures ? Math.max(0, retryAt - now()) : undefined),
  }
}
export type RemoteHealth = ReturnType<typeof createRemoteHealth>

type Answer = {
  text?: unknown
  language?: unknown
  segments?: Array<{ start?: unknown; end?: unknown; text?: unknown; avg_logprob?: unknown; no_speech_prob?: unknown }>
  words?: Array<{ word?: unknown; start?: unknown; end?: unknown }>
}

const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined)

/** whisper's name for the language an API reports ("en" or "english"); undefined: it reports none */
function reportedLanguage(x: unknown): string | undefined {
  if (typeof x !== 'string' || !x.trim()) return undefined
  const l = x.trim().toLowerCase()
  return l.length <= 3 ? languageName(l) : l
}

/** an answer as segments on the chunk's time; an answer with only text is one segment over the whole chunk */
export function segmentsOf(body: Answer, seconds: number): Heard[] {
  const within = (t: number) => Math.min(Math.max(t, 0), seconds)
  const segments = Array.isArray(body.segments) ? body.segments : undefined
  const timed = segments?.every((s) => num(s.start) !== undefined && num(s.end) !== undefined && typeof s.text === 'string')
  if (!segments?.length || !timed) {
    if (typeof body.text !== 'string') throw new RemoteAsrError('bad', 'the answer has no text')
    return body.text.trim() ? [{ start: 0, end: seconds, text: body.text }] : []
  }
  const words = (Array.isArray(body.words) ? body.words : [])
    .flatMap((w) => (typeof w.word === 'string' && num(w.start) !== undefined && num(w.end) !== undefined
      ? [{ word: /^\s/.test(w.word) ? w.word : ` ${w.word}`, start: within(w.start as number), end: within(w.end as number) }] : []))
  return segments.map((s, i) => {
    const start = within(s.start as number), end = within(s.end as number)
    // a word belongs to the segment its middle falls in; the last one takes what is left over
    const from = i ? num(segments[i - 1].end) ?? 0 : -Infinity, to = i === segments.length - 1 ? Infinity : s.end as number
    const mine = words.filter((w) => { const mid = (w.start + w.end) / 2; return mid >= from && mid < to })
    const avg = num(s.avg_logprob), silent = num(s.no_speech_prob)
    return { start, end, text: s.text as string, ...(avg !== undefined ? { avg_logprob: avg } : {}), ...(silent !== undefined ? { no_speech_prob: silent } : {}), ...(mine.length ? { words: mine } : {}) }
  })
}

type Ask = { language?: string; prompt?: string; signal?: AbortSignal; timeoutMs?: number; fetchFn?: typeof fetch }

/** One chunk to the API. Throws RemoteAsrError, or the signal's reason when stopped. */
export async function askRemote(c: Pick<RemoteConfig, 'url' | 'model' | 'key'>, samples: Float32Array, o: Ask = {}): Promise<{ segments: Heard[]; language?: string }> {
  const fetchFn = o.fetchFn ?? fetch
  const limit = AbortSignal.timeout(o.timeoutMs ?? requestTimeoutMs(samples.length))
  const signal = o.signal ? AbortSignal.any([o.signal, limit]) : limit
  const wav = new Blob([new Uint8Array(wavBytes(samples))], { type: 'audio/wav' })
  const send = async (format: 'verbose_json' | 'json') => {
    const form = new FormData()
    form.set('file', wav, 'chunk.wav')
    form.set('model', c.model)
    form.set('response_format', format)
    form.set('temperature', '0')
    if (format === 'verbose_json') { form.append('timestamp_granularities[]', 'segment'); form.append('timestamp_granularities[]', 'word') }
    if (o.language) form.set('language', o.language)
    if (o.prompt) form.set('prompt', o.prompt)
    const res = await fetchFn(`${c.url}/audio/transcriptions`, { method: 'POST', body: form, headers: c.key ? { authorization: `Bearer ${c.key}` } : {}, signal })
    return { res, body: await res.text() }
  }
  let res: Response, body: string
  try {
    ({ res, body } = await send('verbose_json'))
    // some models only answer with the text
    if (res.status === 400 && /response_format|verbose_json|timestamp/i.test(body)) ({ res, body } = await send('json'))
  } catch (e) {
    o.signal?.throwIfAborted()
    throw new RemoteAsrError('unreachable', e instanceof Error ? e.message : String(e))
  }
  if (res.status === 401 || res.status === 403) throw new RemoteAsrError('auth', `it answered ${res.status}`)
  if (!res.ok) throw new RemoteAsrError('bad', `it answered ${res.status}: ${body.slice(0, 200)}`)
  let json: Answer
  try { json = JSON.parse(body) } catch { throw new RemoteAsrError('bad', 'the answer is not JSON') }
  if (!json || typeof json !== 'object') throw new RemoteAsrError('bad', 'the answer is not a transcript')
  const language = reportedLanguage(json.language)
  return { segments: segmentsOf(json, samples.length / 16_000), ...(language ? { language } : {}) }
}

/**
 * Transcribes a meeting's chunks with the API. A chunk it can't read goes to this computer's models where the local
 * fallback is on; without it the chunk fails, and the pipeline leaves a gap for the saved recording to fill.
 */
export function createRemoteTranscriber(o: {
  config: RemoteConfig
  health: RemoteHealth
  /** this computer's models, made the first time they are needed; undefined: the fallback is off, or there are none */
  local?: () => Transcribe | undefined
  /** the meeting's names and companies, read for each chunk */
  prompt?: () => string
  /** the language picked (a code); none: the API detects it */
  language?: () => string | undefined
  onLanguage?: (language: string, chars: number) => void
  signal?: AbortSignal
  timeoutMs?: number
  fetchFn?: typeof fetch
}): Transcribe {
  let made: Transcribe | undefined
  const local = () => (made ??= o.local?.())
  return async (c: Chunk, opt) => {
    // no quick readings are sent; while this computer's models stand in, they give them
    if (opt?.partial) return o.health.skip() ? local()?.(c, opt) ?? [] : []
    let failure: unknown
    if (!o.health.skip()) {
      const prompt = o.prompt?.() ?? '', told = o.language?.()
      try {
        const answer = await askRemote(o.config, c.samples, { language: told, prompt, signal: o.signal, timeoutMs: o.timeoutMs, fetchFn: o.fetchFn })
        o.health.ok()
        const lines = linesOf(c, answer.segments, prompt)
        const heard = told ? languageName(told) : answer.language
        if (heard && lines.length) o.onLanguage?.(heard, joinSaid(lines.map((l) => l.text)).length)
        return lines
      } catch (e) {
        o.signal?.throwIfAborted()
        o.health.failed(e)
        failure = e
        console.warn(`ASR ${c.track}: the remote transcription API failed: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    const stand = local()
    if (stand) return stand(c, opt)
    throw failure ?? new RemoteAsrError(o.health.rejected() ? 'auth' : 'unreachable', 'the remote transcription API is not being tried for now')
  }
}
