import { t } from '../../shared/i18n'
import { serverAddress } from '../../shared/notesAi'
import type { RemoteAsrInput, RemoteAsrResult, RemoteAsrState } from '../../shared/remoteAsr'
import { loadSettings, updateSettings } from '../settings'
import { askRemote, createRemoteHealth, RemoteAsrError, type RemoteConfig, type RemoteHealth } from './remote'

/** a server may load its model on the first request */
const TEST_MS = 120_000

const inPlainWords = (e: unknown): string => {
  const kind = e instanceof RemoteAsrError ? e.kind : 'bad'
  if (kind === 'auth') return t('The remote transcription API rejected the key.')
  if (kind === 'unreachable') return t('The remote transcription API can’t be reached.')
  return t('The remote transcription API answered with something Yogurt can’t read: {reason}', { reason: e instanceof Error ? e.message : String(e) })
}

/**
 * Settings → Models → Transcription. Turning it on, or changing the address, model or key while it is on, sends a short
 * bundled clip first: the choice is saved only when a transcript comes back.
 */
export function createRemoteAsrSettings(d: {
  /** settings.json */
  file: string
  seal: (plain: string) => string
  open: (sealed: string) => string
  /** the bundled clip's samples */
  clip: () => Float32Array
  /** the choice changed: waiting transcripts try again */
  changed: () => void
  health?: RemoteHealth
  fetchFn?: typeof fetch
  testMs?: number
}) {
  const health = d.health ?? createRemoteHealth()
  const saved = () => loadSettings(d.file).remoteAsr
  /** the saved key, only for the address it was saved with */
  const keyFor = (url: string): string | undefined => {
    const s = saved()
    return s?.url === url && s.key ? d.open(s.key) : undefined
  }
  return {
    health,
    /** the API to use, or undefined: this computer transcribes */
    config(): RemoteConfig | undefined {
      const s = saved()
      if (!s?.enabled) return undefined
      const key = keyFor(s.url)
      return { url: s.url, model: s.model, fallback: s.fallback, ...(key ? { key } : {}) }
    },
    state(): RemoteAsrState {
      const s = saved()
      const problem = !s?.enabled ? undefined : health.rejected() ? t('The remote transcription API rejected the key.')
        : health.retryIn() !== undefined ? t('The remote transcription API can’t be reached.') : undefined
      return { enabled: !!s?.enabled, url: s?.url ?? '', model: s?.model ?? '', fallback: s?.fallback ?? true, hasKey: !!s?.key, ...(problem ? { problem } : {}) }
    },
    async save(input: RemoteAsrInput): Promise<RemoteAsrResult> {
      const failed = (error: string): RemoteAsrResult => ({ ok: false, error })
      const before = saved()
      const url = input.url.trim() ? serverAddress(input.url) : ''
      const model = input.model.trim()
      if (url === undefined || (input.enabled && !url)) return failed(t('Enter the server’s address, starting with http:// or https://.'))
      if (input.enabled && !model) return failed(t('Enter a model.'))
      const key = input.key?.trim() || keyFor(url)
      // the fallback alone changes nothing about the server, so it needs no test
      const sameServer = !!before?.enabled && before.url === url && before.model === model && !input.key?.trim()
      if (input.enabled && !sameServer) {
        try {
          await askRemote({ url, model, key }, d.clip(), { timeoutMs: d.testMs ?? TEST_MS, fetchFn: d.fetchFn })
        } catch (e) {
          console.warn('ASR the remote transcription API failed its test', e)
          return failed(inPlainWords(e))
        }
      }
      updateSettings(d.file, { remoteAsr: { enabled: input.enabled, url, model, fallback: input.fallback, ...(key ? { key: d.seal(key) } : {}) } })
      if (!sameServer) health.reset()
      console.info('ASR', input.enabled ? `a remote transcription API transcribes (local fallback ${input.fallback ? 'on' : 'off'})` : 'this computer transcribes')
      d.changed()
      return { ok: true }
    },
  }
}
export type RemoteAsrSettings = ReturnType<typeof createRemoteAsrSettings>
