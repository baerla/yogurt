import type { Spoken } from '../../shared/spoken'

/**
 * Parakeet TDT 0.6B v3 (NVIDIA, CC-BY-4.0; run by parakeet-server, the pinned whisper.cpp's own parakeet.h) reads the 25
 * European languages it was trained on better and far faster than whisper. Every other language comes out of it as
 * Latin gibberish, so whisper keeps those. This file is the plain logic: which languages, what its tokens turn into,
 * and how to tell it is reading a language it doesn't know.
 */

/** the languages Parakeet v3 covers: their codes and whisper's names for them (its guesses name languages in full) */
export const PARAKEET_LANGUAGES: Readonly<Record<string, string>> = {
  bg: 'bulgarian', hr: 'croatian', cs: 'czech', da: 'danish', nl: 'dutch', en: 'english', et: 'estonian', fi: 'finnish', fr: 'french',
  de: 'german', el: 'greek', hu: 'hungarian', it: 'italian', lv: 'latvian', lt: 'lithuanian', mt: 'maltese', pl: 'polish',
  pt: 'portuguese', ro: 'romanian', sk: 'slovak', sl: 'slovenian', es: 'spanish', sv: 'swedish', ru: 'russian', uk: 'ukrainian',
}
const NAMES = new Set(Object.values(PARAKEET_LANGUAGES))

/** Does Parakeet know this language? A code ("de"), a locale ("de-AT") or whisper's name for it ("german"). */
export function parakeetCovers(language: string | null | undefined): boolean {
  if (!language) return false
  const l = language.trim().toLowerCase()
  return NAMES.has(l) || Object.hasOwn(PARAKEET_LANGUAGES, l.split(/[-_]/)[0])
}

/**
 * The bigger whisper is wanted next to Parakeet for the spoken language picked: one Parakeet doesn't cover, or
 * Multi-language on a computer whose own language is one (so its first such meeting is already read well).
 */
export const needsWhisper = (spoken: Spoken, locale: string): boolean => !parakeetCovers(spoken === 'multi' ? locale : spoken)

/** YOGURT_ASR=whisper, or "asr": "whisper" in settings.json: Parakeet is never used, as before it existed */
export function asrKillSwitch(env: Record<string, string | undefined>, settings: { asr?: unknown } = {}): string | null {
  if (env.YOGURT_ASR?.trim().toLowerCase() === 'whisper') return 'YOGURT_ASR=whisper'
  if (typeof settings.asr === 'string' && settings.asr.trim().toLowerCase() === 'whisper') return '"asr": "whisper" in settings.json'
  return null
}

/** a token as parakeet-server gives it: SentencePiece text ("▁Hello", "ver", ","), seconds into the audio, log-probability */
export type ParakeetToken = { text: string; start: number; end: number; logprob: number }
/** a line as whisper-server's verbose_json has it, so everything after reads both the same way */
export type HeardSegment = { start: number; end: number; text: string; words?: Array<{ word: string; start: number; end: number }> }

const SPACE = '▁'
const SENTENCE_END = /[.?!…。！？]["'”’)\]」』）】》]*$/

/** the tokens of each word: up to the next one that starts with a space. Control pieces (<unk>, <|…|>) are not text */
function wordTokens(tokens: ParakeetToken[]): ParakeetToken[][] {
  const words: ParakeetToken[][] = []
  for (const t of tokens) {
    if (!t.text || /^<.*>$/.test(t.text)) continue
    if (!words.length || t.text.startsWith(SPACE) || t.text.startsWith(' ')) words.push([t])
    else words.at(-1)!.push(t)
  }
  return words
}
const wordEnd = (word: ParakeetToken[]) => Math.max(...word.map((t) => t.end))

/**
 * Parakeet gives one run of tokens for a chunk. Words are tokens up to the next one that starts with a space, each with
 * its own times; a line ends where a sentence does. Texts start with a space, like whisper's segments and words.
 */
export function parakeetSegments(tokens: ParakeetToken[]): HeardSegment[] {
  const words = wordTokens(tokens).flatMap((some) => {
    const word = some.map((t) => t.text.replaceAll(SPACE, ' ')).join('')
    return word.trim() ? [{ word: word.startsWith(' ') ? word : ` ${word}`, start: some[0].start, end: wordEnd(some) }] : []
  })
  const out: HeardSegment[] = []
  let open: HeardSegment | undefined
  for (const w of words) {
    if (!open) { open = { start: w.start, end: w.end, text: '', words: [] }; out.push(open) }
    open.text += w.word
    open.end = Math.max(open.end, w.end)
    open.words!.push(w)
    if (SENTENCE_END.test(w.word)) open = undefined
  }
  return out
}

/** under this mean log-probability per token, or this many tokens a second, Parakeet is guessing */
export const GARBAGE_LOGPROB = -0.2
export const GARBAGE_TOKENS_PER_S = 1.5
/** a chunk counts for or against the track only when it is this long: shorter ones are flagged by chance (9 of 80 at 5 s, 4 of 80 at 10 s) */
export const GARBAGE_MIN_MS = 5000
/** and someone is clearly talking in it (the chunker's clearMs), not a long faint sound */
export const GARBAGE_MIN_CLEAR_MS = 1000
/** Is this chunk enough to judge Parakeet's reading by? */
export const judgeable = (c: { samples: { length: number }; clearMs?: number }): boolean => c.samples.length / 16 >= GARBAGE_MIN_MS && (c.clearMs ?? 0) >= GARBAGE_MIN_CLEAR_MS
/** this many such chunks in a row and the track goes back to whisper */
export const GARBAGE_CHUNKS = 3

/**
 * Is Parakeet reading a language it doesn't know? Its tokens are then unsure (a low mean log-probability) or few for
 * the time. On whole chunks of about 10 s this flagged every clip of a language it doesn't cover and none it does.
 */
export function garbageSignal(tokens: ParakeetToken[], seconds: number): { flagged: boolean; meanLogprob: number | null; tokensPerSecond: number } {
  const meanLogprob = tokens.length ? tokens.reduce((n, t) => n + t.logprob, 0) / tokens.length : null
  const tokensPerSecond = seconds > 0 ? tokens.length / seconds : 0
  return { flagged: meanLogprob === null || meanLogprob < GARBAGE_LOGPROB || tokensPerSecond < GARBAGE_TOKENS_PER_S, meanLogprob, tokensPerSecond }
}

/**
 * Parakeet has no speech detector: a chime, a notification or a screenshot's shutter on the computer's audio comes out
 * as a word ("Yeah.", "Oh"), where whisper's own detector finds no speech and writes nothing. Such a reading is unsure:
 * of seven system sounds of 0.4 to 0.6 s, six gave means of -0.55 to -1.17 (one gave nothing), while 91 of 96 one-word
 * replies in synthetic voices stayed above -0.5. So a chunk this short read this unsure is given to whisper, which keeps it only where it hears speech.
 */
export const BLIP_MAX_MS = 1500
export const BLIP_LOGPROB = -0.5
export const shortAndUnsure = (c: { samples: { length: number } }, meanLogprob: number | null): boolean =>
  c.samples.length / 16 <= BLIP_MAX_MS && meanLogprob !== null && meanLogprob < BLIP_LOGPROB

/**
 * Counts bad chunks in a row per track: ones Parakeet read like a language it doesn't know, and in which whisper heard
 * such a language too (a noisy room alone makes Parakeet unsure now and then). A good one starts the count again.
 * true: that was the last straw, the track goes back to whisper (and the count starts over).
 */
export function garbageWatch<T extends string = string>() {
  const row = new Map<T, number>()
  return {
    saw(track: T, bad: boolean): boolean {
      if (!bad) { row.set(track, 0); return false }
      const n = (row.get(track) ?? 0) + 1
      row.set(track, n >= GARBAGE_CHUNKS ? 0 : n)
      return n >= GARBAGE_CHUNKS
    },
    reset(track: T) { row.set(track, 0) },
  }
}

const RATE = 16000
/** Parakeet drops sentences on long audio in one pass: never more than this at once */
export const PARAKEET_MAX_PASS_S = 15
const WIN = RATE / 10
/** where a cut may fall: the quietest 100 ms of 2 s around where it would make the passes even */
const SEARCH_S = 2

/**
 * The audio in as few passes as fit in 15 s each, about even, each cut at the quietest 100 ms of the 2 s around an
 * even share. The chunker never gives more than 15 s, so a meeting's chunk is one pass; a dictation comes here whole.
 * Cut at 15 s each time, a take a little longer left its last words a pass of their own, under a second, which
 * Parakeet, with nothing before it, read as nothing or as made-up words ("Yeah."): the end of the dictation was lost.
 * Even passes keep the last one about as long as the others (6.5 s at least).
 */
export function parakeetParts(samples: Float32Array, maxS = PARAKEET_MAX_PASS_S): Array<{ offset: number; samples: Float32Array }> {
  const max = maxS * RATE
  const out: Array<{ offset: number; samples: Float32Array }> = []
  let at = 0
  while (samples.length - at > max) {
    // the cut within a second of an even share; never past 15 s, nor so early that what is left needs another pass
    const rest = samples.length - at, n = Math.ceil(rest / max)
    const end = Math.min(at + max, at + Math.ceil(rest / n) + SEARCH_S * RATE / 2)
    const from = Math.max(end - SEARCH_S * RATE, samples.length - (n - 1) * max)
    let cut = end, quietest = Infinity
    for (let w = from; w + WIN <= end; w += WIN) {
      let e = 0
      for (let i = w; i < w + WIN; i++) e += samples[i] * samples[i]
      if (e < quietest) { quietest = e; cut = w + WIN / 2 }
    }
    out.push({ offset: at, samples: samples.subarray(at, cut) })
    at = cut
  }
  if (samples.length > at || !out.length) out.push({ offset: at, samples: samples.subarray(at) })
  return out
}

/** how much of its neighbours each read of a long take hears on either side */
export const PARAKEET_CONTEXT_S = 2

/** `samples` start at `offset`; `from` and `to` bound the part that is this read's own (all in samples of the whole take) */
export type ParakeetRead = { offset: number; samples: Float32Array; from: number; to: number }

/**
 * What to send for one take. Up to 15 s is one read. A longer one is cut into parts, and each is read with a little of
 * the audio around it: read on its own, a part cut mid-sentence got a full stop at its end, a capital at its start,
 * and could lose the ending of its last word.
 */
export function parakeetReads(samples: Float32Array): ParakeetRead[] {
  if (samples.length <= PARAKEET_MAX_PASS_S * RATE) return [{ offset: 0, samples, from: 0, to: Infinity }]
  const context = PARAKEET_CONTEXT_S * RATE
  const parts = parakeetParts(samples, PARAKEET_MAX_PASS_S - 2 * PARAKEET_CONTEXT_S)
  return parts.map((part, i) => {
    const to = part.offset + part.samples.length
    const offset = Math.max(0, part.offset - context)
    return { offset, samples: samples.subarray(offset, Math.min(samples.length, to + context)), from: part.offset, to: i === parts.length - 1 ? Infinity : to }
  })
}

const bare = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

/** two reads can time a word this differently at most, in seconds: how far before its part a read's own words may begin */
const DRIFT_S = 0.5
/** the model's time step, in seconds */
const FRAME_S = 0.08

/** Is this word of one read the audio of `last`, the word already kept from the read before? A word said twice is not. */
function alreadyKept(word: ParakeetToken[], last: { word: string; end: number }): boolean {
  const start = word[0].start
  // mostly inside the kept word, however it is spelled, or the same word beginning as that one ends
  return (start + wordEnd(word)) / 2 <= last.end || (start <= last.end + FRAME_S && bare(word.map((t) => t.text).join('')) === bare(last.word))
}

/**
 * The tokens of one read that are its own words, in seconds into the read: those beginning before `to` that carry on
 * from `last`, the last word kept. The two reads of a join can put a word on different sides of the cut, so this one
 * also takes a word beginning just before `from` when the earlier read did not keep it.
 * `skippedChars` and `keptChars` say where the kept tokens sit in the read's text, counted without spaces.
 */
export function ownTokens(tokens: ParakeetToken[], from: number, to: number, last?: { word: string; end: number }): { tokens: ParakeetToken[]; skippedChars: number; keptChars: number } {
  const words = wordTokens(tokens)
  let first = words.findIndex((w) => w[0].start >= from - DRIFT_S)
  if (first < 0) first = words.length
  while (last && first < words.length && alreadyKept(words[first], last)) first++
  let end = first
  while (end < words.length && words[end][0].start < to) end++
  const chars = (some: ParakeetToken[][]) => some.flat().reduce((n, t) => n + t.text.replaceAll(SPACE, '').replaceAll(' ', '').length, 0)
  return { tokens: words.slice(first, end).flat(), skippedChars: chars(words.slice(0, first)), keptChars: chars(words.slice(first, end)) }
}

/** `length` characters of `text` after the first `skipped`, spaces not counted and kept as they were */
export function textSpan(text: string, skipped: number, length: number): string {
  const at = [...text.matchAll(/\S/g)].map((m) => m.index!)
  return length ? text.slice(at[skipped] ?? text.length, (at[skipped + length - 1] ?? text.length - 1) + 1) : ''
}
