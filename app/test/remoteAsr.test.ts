import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askRemote, createRemoteHealth, createRemoteTranscriber, REMOTE_RETRY_MS, segmentsOf, type RemoteConfig } from '../src/main/asr/remote'
import { createRemoteAsrSettings } from '../src/main/asr/remoteSettings'
import type { Chunk } from '../src/main/asr/chunker'
import type { Transcribe } from '../src/main/asr/transcribe'
import { loadSettings } from '../src/main/settings'
import { openStore } from '../src/main/store'
import { createSavedTranscriptions } from '../src/main/savedTranscription'

type Request = { path: string; authorization?: string; form: FormData }
let server: Server, url: string, asked: Request[], reply: (r: Request) => { status?: number; body: unknown }

const GOOD = { text: 'ask not what your country can do', language: 'english', segments: [{ start: 0.2, end: 1.8, text: ' ask not what your country can do' }], words: [{ word: 'ask', start: 0.2, end: 0.5 }] }

beforeEach(async () => {
  asked = []
  reply = () => ({ body: GOOD })
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const form = await new Response(Buffer.concat(chunks), { headers: { 'content-type': req.headers['content-type']! } }).formData()
    const r: Request = { path: req.url!, authorization: req.headers.authorization, form }
    asked.push(r)
    const { status = 200, body } = reply(r)
    res.writeHead(status, { 'content-type': 'application/json' }).end(typeof body === 'string' ? body : JSON.stringify(body))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
})
afterEach(() => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()) }))

const chunk: Chunk = { track: 'them', startMs: 5000, samples: new Float32Array(32_000).fill(0.1) }
const config = (o: Partial<RemoteConfig> = {}): RemoteConfig => ({ url, model: 'parakeet', key: 'secret', fallback: true, ...o })
const local: Transcribe = async (c) => [{ track: c.track, startMs: c.startMs, endMs: c.startMs + 1, text: 'from this computer' }]

describe('a request', () => {
  it('sends the chunk the OpenAI way, with the key, language and prompt', async () => {
    await askRemote(config(), chunk.samples, { language: 'de', prompt: 'Sam' })
    expect(asked[0].path).toBe('/v1/audio/transcriptions')
    expect(asked[0].authorization).toBe('Bearer secret')
    const f = asked[0].form
    expect([f.get('model'), f.get('response_format'), f.get('language'), f.get('prompt')]).toEqual(['parakeet', 'verbose_json', 'de', 'Sam'])
    expect(f.getAll('timestamp_granularities[]')).toEqual(['segment', 'word'])
    expect((f.get('file') as File).size).toBe(44 + chunk.samples.length * 2)
  })
  it('asks again for plain text when the server has no verbose_json', async () => {
    reply = (r) => (r.form.get('response_format') === 'verbose_json' ? { status: 400, body: { error: 'response_format not supported' } } : { body: { text: 'hello' } })
    await expect(askRemote(config(), chunk.samples)).resolves.toEqual({ segments: [{ start: 0, end: 2, text: 'hello' }] })
  })
  it('tells a refused key from a server that is not there or answers nonsense', async () => {
    reply = () => ({ status: 401, body: {} })
    await expect(askRemote(config(), chunk.samples)).rejects.toMatchObject({ kind: 'auth' })
    reply = () => ({ body: '<html>' })
    await expect(askRemote(config(), chunk.samples)).rejects.toMatchObject({ kind: 'bad' })
    await expect(askRemote(config({ url: 'http://127.0.0.1:1/v1' }), chunk.samples)).rejects.toMatchObject({ kind: 'unreachable' })
  })
  it('gives each segment its own words and keeps times inside the chunk', () => {
    const s = segmentsOf({ segments: [{ start: 0, end: 1, text: ' one' }, { start: 1, end: 9, text: ' two' }], words: [{ word: 'one', start: 0.1, end: 0.5 }, { word: 'two', start: 1.2, end: 1.5 }] }, 2)
    expect(s.map((x) => [x.end, x.words?.map((w) => w.word)])).toEqual([[1, [' one']], [2, [' two']]])
    expect(segmentsOf({ text: '  ' }, 2)).toEqual([])
    expect(() => segmentsOf({}, 2)).toThrow()
  })
})

describe('transcribing a meeting', () => {
  it('puts lines on meeting time and notes the language', async () => {
    const heard: string[] = []
    const read = createRemoteTranscriber({ config: config(), health: createRemoteHealth(), local: () => local, onLanguage: (l) => heard.push(l) })
    expect(await read(chunk)).toMatchObject([{ track: 'them', startMs: 5200, endMs: 6800, text: 'ask not what your country can do' }])
    expect(heard).toEqual(['english'])
  })
  it('never sends a sentence still being spoken', async () => {
    const read = createRemoteTranscriber({ config: config(), health: createRemoteHealth(), local: () => local })
    expect(await read(chunk, { partial: true })).toEqual([])
    expect(asked).toHaveLength(0)
  })
  it('uses this computer when the server fails, leaves it alone after two failures and tries again after a minute', async () => {
    let now = 0
    const make = vi.fn(() => local)
    const read = createRemoteTranscriber({ config: config(), health: createRemoteHealth(() => now), local: make })
    reply = () => ({ status: 500, body: {} })
    for (let i = 0; i < 3; i++) expect((await read(chunk))[0].text).toBe('from this computer')
    expect(asked).toHaveLength(2)
    now = REMOTE_RETRY_MS
    reply = () => ({ body: GOOD })
    expect((await read(chunk))[0].text).toContain('country')
    expect(make).toHaveBeenCalledOnce()
  })
  it('fails the chunk without the fallback, so its audio is read again later', async () => {
    const read = createRemoteTranscriber({ config: config({ fallback: false }), health: createRemoteHealth() })
    reply = () => ({ status: 500, body: {} })
    for (let i = 0; i < 3; i++) await expect(read(chunk)).rejects.toThrow()
    expect(asked).toHaveLength(2)
  })
  it('stops asking once the key is refused', async () => {
    let now = 0
    const health = createRemoteHealth(() => now)
    const read = createRemoteTranscriber({ config: config(), health, local: () => local })
    reply = () => ({ status: 401, body: {} })
    await read(chunk); now = REMOTE_RETRY_MS * 10; await read(chunk)
    expect(asked).toHaveLength(1)
    expect(health.retryIn()).toBe(Infinity)
  })
})

describe('settings', () => {
  const dirs: string[] = []
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))
  const setup = () => {
    const dir = mkdtempSync(join(tmpdir(), 'yogurt-remote-'))
    dirs.push(dir)
    const file = join(dir, 'settings.json'), changed = vi.fn()
    return { file, changed, settings: createRemoteAsrSettings({ file, changed, seal: (p) => `sealed:${p}`, open: (s) => s.slice(7), clip: () => new Float32Array(16_000) }) }
  }
  const input = () => ({ enabled: true, url, model: 'parakeet', fallback: true, key: 'secret' })

  it('saves the server only when it answers, with the key sealed and never given back', async () => {
    const { file, settings } = setup()
    reply = () => ({ status: 401, body: {} })
    expect(await settings.save(input())).toMatchObject({ ok: false })
    expect(loadSettings(file).remoteAsr).toBeUndefined()
    reply = () => ({ body: GOOD })
    expect(await settings.save(input())).toEqual({ ok: true })
    expect(loadSettings(file).remoteAsr?.key).toBe('sealed:secret')
    expect(settings.state()).toEqual({ enabled: true, url, model: 'parakeet', fallback: true, hasKey: true })
    expect(settings.config()).toMatchObject({ key: 'secret' })
  })
  it('changes the fallback and turns off without asking the server, keeping what was typed', async () => {
    const { settings } = setup()
    await settings.save(input())
    reply = () => ({ status: 500, body: {} })
    expect(await settings.save({ ...input(), key: undefined, fallback: false })).toEqual({ ok: true })
    expect(await settings.save({ ...input(), key: undefined, enabled: false })).toEqual({ ok: true })
    expect(asked).toHaveLength(1)
    expect(settings.config()).toBeUndefined()
    expect(settings.state()).toMatchObject({ enabled: false, url, model: 'parakeet', hasKey: true })
  })
  it('never sends a saved key to another address', async () => {
    const { settings } = setup()
    await settings.save(input())
    await settings.save({ ...input(), key: undefined, url: url.replace('127.0.0.1', 'localhost') })
    expect(asked[1]?.authorization).toBeUndefined()
  })
})

describe('a saved recording without the fallback', () => {
  it('waits for the server and is tried again by itself', async () => {
    const store = openStore(':memory:')
    const id = store.createMeeting({ title: 'Planning', startedAt: 100, endedAt: 200, state: 'stopped', attendees: [], eventId: null, app: null }).id
    let wait: number | undefined
    const transcribe = vi.fn(async () => { if (transcribe.mock.calls.length > 1) { wait = undefined; return true } wait = 20; setTimeout(() => { wait = 0 }, 10); return false })
    const jobs = createSavedTranscriptions({ store, ready: () => true, recording: () => false, tracks: async () => ({ them: (async function* () { yield new Float32Array(1600) })() }),
      transcribe, summarize: () => {}, changed: () => {}, remoteWait: () => wait })
    await jobs.start(id)
    await vi.waitFor(() => expect(store.meeting(id)?.transcriptionState).toBe('waiting-remote'))
    await vi.waitFor(() => expect(store.meeting(id)?.transcriptionState).toBe('done'), { timeout: 3000 })
    expect(transcribe).toHaveBeenCalledTimes(2)
    jobs.shutdown(); store.close()
  })
})
