import { describe, expect, it } from 'vitest'
import { asrKillSwitch, garbageSignal, garbageWatch, GARBAGE_CHUNKS, judgeable, shortAndUnsure, PARAKEET_LANGUAGES, PARAKEET_MAX_PASS_S, parakeetCovers, needsWhisper, ownTokens, parakeetParts, parakeetReads, parakeetSegments, textSpan, type ParakeetToken } from '../src/main/asr/parakeet'
import { engineFor } from '../src/main/asr/routes'
import { wholeSegments } from '../src/main/asr/transcribe'
import { chunker, type Chunk } from '../src/main/asr/chunker'

const tok = (text: string, start: number, end: number, logprob = -0.01): ParakeetToken => ({ text, start, end, logprob })

describe('the languages Parakeet covers', () => {
  it('is the 25 of Parakeet TDT v3', () => {
    expect(Object.keys(PARAKEET_LANGUAGES).sort()).toEqual(['bg', 'cs', 'da', 'de', 'el', 'en', 'es', 'et', 'fi', 'fr', 'hr', 'hu', 'it', 'lt', 'lv', 'mt', 'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sv', 'uk'])
  })
  it('knows them by code, by locale and by the name whisper gives its guesses', () => {
    for (const l of ['en', 'de', 'EN', 'de-AT', 'pt_BR', 'english', 'German', 'ukrainian', 'slovenian']) expect(parakeetCovers(l), l).toBe(true)
  })
  it('leaves every other language to whisper', () => {
    for (const l of ['ja', 'zh', 'ar', 'hi', 'ko', 'tr', 'japanese', 'chinese', 'arabic', 'hindi', 'norwegian', 'catalan', 'auto', '', undefined, null]) expect(parakeetCovers(l), String(l)).toBe(false)
  })
})

describe('which engine reads a track', () => {
  it('Parakeet for English only and for a track heard in a language it covers', () => {
    expect(engineFor({ parakeet: true, language: 'en' }).engine).toBe('parakeet')
    expect(engineFor({ parakeet: true, language: 'german' }).engine).toBe('parakeet')
  })
  it('whisper for other languages, and while the language is not known', () => {
    expect(engineFor({ parakeet: true, language: 'japanese' })).toMatchObject({ engine: 'whisper', why: expect.stringContaining('japanese') })
    expect(engineFor({ parakeet: true }).engine).toBe('whisper')
  })
  it('whisper when Parakeet is not there (not downloaded yet, too slow here, switched off), whatever the language', () => {
    expect(engineFor({ parakeet: false, language: 'en' }).engine).toBe('whisper')
  })
  it('whisper for a track Parakeet read as gibberish', () => {
    expect(engineFor({ parakeet: true, language: 'en', fellBack: true }).engine).toBe('whisper')
  })
})

describe('the kill switch', () => {
  it('YOGURT_ASR=whisper, or "asr": "whisper" in the settings file, turns Parakeet off and says which', () => {
    expect(asrKillSwitch({ YOGURT_ASR: 'whisper' })).toBe('YOGURT_ASR=whisper')
    expect(asrKillSwitch({ YOGURT_ASR: ' Whisper ' })).toBeTruthy()
    expect(asrKillSwitch({}, { asr: 'whisper' })).toContain('settings.json')
  })
  it('anything else leaves it on', () => {
    expect(asrKillSwitch({})).toBeNull()
    expect(asrKillSwitch({ YOGURT_ASR: 'parakeet' }, { asr: 'auto' })).toBeNull()
    expect(asrKillSwitch({ YOGURT_ASR: '' }, { asr: 1 })).toBeNull()
  })
})

describe("Parakeet's tokens as lines", () => {
  const tokens = [tok('▁H', 0.64, 0.96), tok('owe', 0.96, 1.28), tok('ver', 1.28, 1.52), tok(',', 1.52, 1.52), tok('▁due', 1.76, 2.08), tok('▁to', 2.08, 2.16), tok('▁it', 2.2, 2.3), tok('.', 2.3, 2.3),
    tok('▁Is', 3.0, 3.2), tok('▁that', 3.2, 3.5), tok('▁so', 3.5, 3.8), tok('?', 3.8, 3.8), tok('▁Yes', 4.4, 4.9)]
  it('a line per sentence, with times, each starting with a space like whisper\'s', () => {
    const segs = parakeetSegments(tokens)
    expect(segs.map((s) => s.text)).toEqual([' However, due to it.', ' Is that so?', ' Yes'])
    expect(segs.map((s) => [s.start, s.end])).toEqual([[0.64, 2.3], [3.0, 3.8], [4.4, 4.9]])
  })
  it('words with their own times, pieces of a word and its punctuation joined', () => {
    const [first] = parakeetSegments(tokens)
    expect(first.words).toEqual([{ word: ' However,', start: 0.64, end: 1.52 }, { word: ' due', start: 1.76, end: 2.08 }, { word: ' to', start: 2.08, end: 2.16 }, { word: ' it.', start: 2.2, end: 2.3 }])
  })
  it('stays whole through the split-word join whisper needs (no line is glued to the one before)', () => {
    const segs = parakeetSegments(tokens)
    expect(wholeSegments(segs).map((s) => s.text)).toEqual(segs.map((s) => s.text))
  })
  it('nothing heard is no lines; control pieces are not text', () => {
    expect(parakeetSegments([])).toEqual([])
    expect(parakeetSegments([tok('<unk>', 0, 0.1), tok('▁Hi', 0.2, 0.4)]).map((s) => s.text)).toEqual([' Hi'])
  })
  it('an abbreviation\'s full stop inside a word ends no line', () => {
    expect(parakeetSegments([tok('▁v', 0, 0.1), tok('1.', 0.1, 0.2), tok('5', 0.2, 0.3), tok('▁is', 0.4, 0.5), tok('▁out', 0.5, 0.6), tok('.', 0.6, 0.6)]).map((s) => s.text)).toEqual([' v1.5 is out.'])
  })
  it('a Chinese or Japanese full stop ends a line too', () => {
    const segs = parakeetSegments([tok('▁你好', 0.1, 0.3), tok('。', 0.3, 0.3), tok('▁再见', 0.6, 0.9), tok('！', 0.9, 0.9), tok('▁好', 1.2, 1.4), tok('吗', 1.4, 1.6), tok('？', 1.6, 1.6)])
    expect(segs.map((s) => s.text)).toEqual([' 你好。', ' 再见！', ' 好吗？'])
    expect(segs.map((s) => [s.start, s.end])).toEqual([[0.1, 0.3], [0.6, 0.9], [1.2, 1.6]])
  })
})

describe('the sign that Parakeet is reading a language it does not know', () => {
  const sure = Array.from({ length: 36 }, (_, i) => tok('▁a', i * 0.25, i * 0.25 + 0.2, -0.004))
  it('sure tokens at a talking pace are fine', () => {
    expect(garbageSignal(sure, 10)).toMatchObject({ flagged: false, tokensPerSecond: 3.6 })
  })
  it('unsure tokens (a mean log-probability under -0.2) are flagged', () => {
    const r = garbageSignal(sure.map((t) => ({ ...t, logprob: -0.76 })), 10)
    expect(r.flagged).toBe(true)
    expect(r.meanLogprob).toBeCloseTo(-0.76)
  })
  it('too few tokens for the time (under 1.5 a second) are flagged, and so is none at all', () => {
    expect(garbageSignal(sure.slice(0, 14), 10).flagged).toBe(true)
    expect(garbageSignal(sure.slice(0, 15), 10).flagged).toBe(false)
    expect(garbageSignal([], 10)).toMatchObject({ flagged: true, meanLogprob: null })
  })
})

describe('falling back to whisper', () => {
  it('takes several bad chunks in a row', () => {
    const w = garbageWatch()
    expect(GARBAGE_CHUNKS).toBe(3)
    expect(w.saw('them', true)).toBe(false)
    expect(w.saw('them', true)).toBe(false)
    expect(w.saw('them', true)).toBe(true)
  })
  it('a good chunk in between starts the count again', () => {
    const w = garbageWatch()
    w.saw('them', true); w.saw('them', true)
    expect(w.saw('them', false)).toBe(false)
    expect(w.saw('them', true)).toBe(false)
    expect(w.saw('them', true)).toBe(false)
    expect(w.saw('them', true)).toBe(true)
  })
  it('each track is counted on its own, and the count starts over after a fall back', () => {
    const w = garbageWatch()
    w.saw('them', true); w.saw('them', true)
    expect(w.saw('me', true)).toBe(false)
    expect(w.saw('them', true)).toBe(true)
    expect(w.saw('them', true)).toBe(false)
  })
  it('only chunks of 5 s or more with someone clearly talking are judged: shorter ones are flagged by chance', () => {
    const chunk = (seconds: number, clearMs?: number) => ({ samples: new Float32Array(seconds * 16000), clearMs })
    expect(judgeable(chunk(10, 4000))).toBe(true)
    expect(judgeable(chunk(5, 1000))).toBe(true)
    expect(judgeable(chunk(4.9, 4000))).toBe(false)
    // a long faint sound, and a chunk nobody measured
    expect(judgeable(chunk(12, 300))).toBe(false)
    expect(judgeable(chunk(12))).toBe(false)
  })
  it('a sound of a second or so that Parakeet is unsure of is not taken at its word; a sure short reply, and anything longer, is', () => {
    const chunk = (seconds: number) => ({ samples: new Float32Array(seconds * 16000) })
    // a chime read as "Yeah.": an unsure first piece, then pieces that follow from it
    const chime = [-1.41, -0.0001, -0.69], reply = [-0.03, -0.001, -0.15]
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
    expect(shortAndUnsure(chunk(0.7), mean(chime))).toBe(true)
    expect(shortAndUnsure(chunk(0.8), -1.17)).toBe(true)
    expect(shortAndUnsure(chunk(0.7), mean(reply))).toBe(false)
    expect(shortAndUnsure(chunk(1.5), -0.51)).toBe(true)
    expect(shortAndUnsure(chunk(1.5), -0.5)).toBe(false)
    // a sentence: the track's own check is for those (judgeable)
    expect(shortAndUnsure(chunk(1.6), -1.2)).toBe(false)
    // nothing read: nothing to doubt
    expect(shortAndUnsure(chunk(0.7), null)).toBe(false)
  })
})

describe('how much audio Parakeet gets at once', () => {
  const noise = (seconds: number) => Float32Array.from({ length: seconds * 16000 }, (_, i) => Math.sin(i / 7) * 0.3)
  it('15 s or less goes in one pass', () => {
    expect(PARAKEET_MAX_PASS_S).toBe(15)
    const one = parakeetParts(noise(15))
    expect(one).toHaveLength(1)
    expect(one[0]).toMatchObject({ offset: 0 })
    expect(one[0].samples.length).toBe(15 * 16000)
  })
  it('longer audio is cut into passes of 15 s at most, at the quietest spot of each one\'s last 2 s, losing nothing', () => {
    const x = noise(40)
    // a pause from 13.5 s to 13.9 s
    x.fill(0, 13.5 * 16000, 13.9 * 16000)
    const passes = parakeetParts(x)
    expect(passes.length).toBeGreaterThanOrEqual(3)
    for (const p of passes) expect(p.samples.length).toBeLessThanOrEqual(15 * 16000)
    expect(passes[1].offset / 16000).toBeGreaterThanOrEqual(13.5)
    expect(passes[1].offset / 16000).toBeLessThanOrEqual(13.9)
    expect(passes.reduce((n, p) => n + p.samples.length, 0)).toBe(x.length)
    passes.reduce((at, p) => { expect(p.offset).toBe(at); return at + p.samples.length }, 0)
  })
  it('a long dictation\'s last words never end up in a short last pass of their own', () => {
    // Cut at 15 s, a 15.6 s take left 0.6 s alone: real Parakeet read "…moved by a week, and copy the" as
    // "…moved by a week." (and 15.3 s as "…a week. And then I'm not sure."). Even passes keep the last one about as
    // long as the others.
    for (const seconds of [15.3, 15.6, 16, 29.5, 31, 46]) {
      const passes = parakeetParts(noise(seconds))
      expect(passes.length).toBe(Math.ceil(seconds / 15))
      for (const p of passes) expect(p.samples.length).toBeLessThanOrEqual(15 * 16000)
      expect(passes.at(-1)!.samples.length / 16000).toBeGreaterThanOrEqual(6.5)
    }
  })
  it('the chunker itself never hands over more than 15 s, however long someone talks', () => {
    const chunks: Chunk[] = []
    const cut = chunker((c) => chunks.push(c))
    const talk = noise(50)
    for (let i = 0; i < talk.length; i += 1600) cut.push('them', i / 16, talk.subarray(i, i + 1600))
    cut.flush()
    expect(chunks.length).toBeGreaterThanOrEqual(4)
    for (const c of chunks) expect(c.samples.length / 16000).toBeLessThanOrEqual(PARAKEET_MAX_PASS_S)
  })
})

describe('the bigger whisper next to Parakeet', () => {
  it('is wanted for a language picked that Parakeet does not cover, and for Multi-language on a computer in one', () => {
    expect(needsWhisper('en', 'ja-JP')).toBe(false)
    expect(needsWhisper('es', 'ja-JP')).toBe(false)
    expect(needsWhisper('ja', 'en-US')).toBe(true)
    expect(needsWhisper('multi', 'en-US')).toBe(false)
    expect(needsWhisper('multi', 'ja-JP')).toBe(true)
  })
})

describe('a long take, read in overlapping parts', () => {
  const t = (text: string, start: number): ParakeetToken => ({ text, start, end: start + 0.2, logprob: -0.01 })

  it('is one read up to 15 s', () => {
    expect(parakeetReads(new Float32Array(15 * 16000))).toMatchObject([{ offset: 0, from: 0, to: Infinity }])
  })
  it('hears 2 s either side of each part, in reads of 15 s at most, and the parts leave no gap', () => {
    for (const seconds of [15.1, 30, 47, 600]) {
      const samples = new Float32Array(Math.round(seconds * 16000))
      const reads = parakeetReads(samples)
      expect(reads[0].from).toBe(0)
      expect(reads.at(-1)!.to).toBe(Infinity)
      reads.forEach((r, i) => {
        expect(r.samples.length).toBeLessThanOrEqual(15 * 16000)
        expect(r.offset).toBe(Math.max(0, r.from - 2 * 16000))
        if (i) expect(r.from).toBe(reads[i - 1].to)
      })
    }
  })
  it('keeps the words that begin in its part, whole', () => {
    const tokens = [t('▁not', 0.5), t('▁fin', 1.9), t('ished', 2.1), t('▁yet', 2.5), t('.', 2.7), t('▁Then', 9)]
    expect(ownTokens(tokens, 1, 5, { word: ' not', end: 0.7 }).tokens.map((x) => x.text)).toEqual(['▁fin', 'ished', '▁yet', '.'])
  })
  const kept = (word: string, start: number) => ({ word, start, end: start + 0.2 })
  const words = (some: ParakeetToken[]) => some.map((x) => x.text)

  it('drops a first word that is the audio of the last one kept', () => {
    const tokens = [t('▁the', 2.01), t('▁features', 2.4)]
    expect(words(ownTokens(tokens, 2, 5, kept(' The,', 1.95)).tokens)).toEqual(['▁features'])
    expect(words(ownTokens(tokens, 2, 5, kept(' a', 1.95)).tokens)).toEqual(['▁features'])
    expect(ownTokens(tokens, 2, 5, kept(' of', 1.7)).tokens).toHaveLength(2)
  })
  it('keeps a word the earlier read put after the cut and this one before it', () => {
    const tokens = [t('▁is', 1.4), t('▁not', 1.9), t('▁done', 2.3)]
    expect(words(ownTokens(tokens, 2, 5, kept(' is', 1.4)).tokens)).toEqual(['▁not', '▁done'])
  })
  it('keeps a word that was really said twice across the cut', () => {
    const tokens = [t('▁sehr', 1.7), t('▁sehr', 2.2), t('▁gut', 2.6)]
    expect(words(ownTokens(tokens, 2, 5, kept(' sehr,', 1.7)).tokens)).toEqual(['▁sehr', '▁gut'])
  })
  it('keeps a number written after a lone space apart from the word before', () => {
    expect(parakeetSegments([t('▁at', 0), t('▁', 0.4), t('10', 0.5)])[0].text).toBe(' at 10')
  })
  it("takes the same words from the read's own text, with its spacing", () => {
    const text = 'Meet at 10 then go.'
    const own = ownTokens([t('▁Meet', 0), t('▁at', 1), t('10', 1.5), t('▁then', 3), t('▁go', 4), t('.', 4.2)], 1, 3.5)
    expect(textSpan(text, own.skippedChars, own.keptChars)).toBe('at 10 then')
    expect(textSpan(text, 0, 0)).toBe('')
  })
})
