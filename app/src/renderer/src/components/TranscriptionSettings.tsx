import { useEffect, useId, useState } from 'react'
import { t } from '../../../shared/i18n'
import { onThisComputer, serverAddress } from '../../../shared/notesAi'
import type { RemoteAsrInput, RemoteAsrState } from '../../../shared/remoteAsr'
import { osWords } from '../keys'
import { CircleAlert, Globe, LoaderCircle } from './Icons'
import { LoadingContent } from './LoadingContent'
import { SettingsActions, SettingsLabel, SettingsStatus } from './SettingsKit'
import { SettingsToggle } from './SettingsToggle'

const hostOf = (url: string) => { try { return new URL(url).host } catch { return url } }

/**
 * Settings → Models → Transcription: a speech-to-text API of the person's own instead of this computer's models.
 * Turning it on, or changing the server, checks it first; turning it off keeps what was typed.
 */
export function TranscriptionSettings() {
  const id = useId()
  const [saved, setSaved] = useState<RemoteAsrState>()
  const [draft, setDraft] = useState<RemoteAsrState>()
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const refresh = () => window.yogurt.remoteAsr.state().then((s) => { setSaved(s); setDraft(s) })
  useEffect(() => { void refresh() }, [])

  const url = draft ? serverAddress(draft.url) : undefined
  const changed = !!draft && !!saved && draft.enabled
    && (!saved.enabled || (url ?? draft.url.trim()) !== saved.url || draft.model.trim() !== saved.model || !!key.trim())
  const save = async (choice: RemoteAsrInput) => {
    if (busy) return
    setBusy(true); setError(undefined)
    try {
      const r = await window.yogurt.remoteAsr.save(choice)
      if (!r.ok) { setError(r.error); return }
      setKey('')
      await refresh()
    } catch { setError(t('Yogurt couldn’t change the transcription settings.')) }
    finally { setBusy(false) }
  }
  /** the two switches count at once, with the server as it was saved */
  const keep = (change: Partial<RemoteAsrInput>) => save({ enabled: saved!.enabled, url: saved!.url, model: saved!.model, fallback: saved!.fallback, ...change })
  const toggle = async () => {
    setError(undefined)
    if (!draft!.enabled) { setDraft({ ...draft!, enabled: true }); return }
    if (saved!.enabled) await keep({ enabled: false })
    else setDraft({ ...draft!, enabled: false })
  }
  const toggleFallback = async () => {
    const fallback = !draft!.fallback
    setDraft({ ...draft!, fallback })
    if (saved!.enabled) await keep({ fallback })
  }
  const field = (name: string) => `${id}-${name}`
  const edit = (change: Partial<RemoteAsrState>) => { setError(undefined); setDraft({ ...draft!, ...change }) }
  const problem = error ?? (!changed ? saved?.problem : undefined)

  return <section aria-labelledby={field('heading')} data-testid="settings-transcription">
    <h2 id={field('heading')} className="settings-section-heading">{t('Transcription')}</h2>
    <LoadingContent pending={!draft} skeleton={<div className="settings-group"><div className="settings-row"><div className="settings-row-copy"><p className="settings-label">{t('Use a remote transcription API')}</p></div></div></div>}>
      {draft && saved && <div className="settings-group">
        <div className="settings-row">
          <div className="settings-row-copy">
            <SettingsLabel htmlFor={field('enabled')}>{t('Use a remote transcription API')}</SettingsLabel>
            <p id={field('enabled-description')} className="settings-description">{t('Transcribes with your own speech-to-text server, through an OpenAI-style API.')}</p>
          </div>
          <SettingsToggle id={field('enabled')} data-testid="remote-asr-toggle" role="switch" aria-checked={draft.enabled} aria-describedby={field('enabled-description')}
            className="settings-toggle" disabled={busy} onClick={toggle}><span className="settings-toggle-knob" /></SettingsToggle>
        </div>
        {draft.enabled && <>
          <div className="settings-row">
            <label htmlFor={field('url')} className="settings-row-copy settings-label">{t('Address')}</label>
            <input id={field('url')} data-testid="remote-asr-url" className="settings-name-field notes-ai-field" type="url" inputMode="url" autoComplete="off" spellCheck={false} disabled={busy}
              placeholder="http://localhost:8000/v1" value={draft.url} onChange={(e) => edit({ url: e.target.value })} />
          </div>
          <div className="settings-row">
            <label htmlFor={field('key')} className="settings-row-copy settings-label">{t('Key (optional)')}</label>
            <input id={field('key')} data-testid="remote-asr-key" className="settings-name-field notes-ai-field" type="password" autoComplete="off" spellCheck={false} disabled={busy}
              placeholder={saved.hasKey && url === saved.url ? '••••••••' : ''} value={key} onChange={(e) => { setError(undefined); setKey(e.target.value) }} />
          </div>
          <div className="settings-row">
            <label htmlFor={field('model')} className="settings-row-copy settings-label">{t('Model')}</label>
            <input id={field('model')} data-testid="remote-asr-model" className="settings-name-field notes-ai-field" autoComplete="off" spellCheck={false} disabled={busy}
              value={draft.model} onChange={(e) => edit({ model: e.target.value })} />
          </div>
          <div className="settings-row">
            <div className="settings-row-copy">
              <SettingsLabel htmlFor={field('fallback')}>{t('Local fallback')}</SettingsLabel>
              <p id={field('fallback-description')} className="settings-description">{osWords({
                mac: t('When the API can’t be reached or doesn’t answer, this Mac transcribes instead.'),
                other: t('When the API can’t be reached or doesn’t answer, this PC transcribes instead.') })}</p>
            </div>
            <SettingsToggle id={field('fallback')} data-testid="remote-asr-fallback" role="switch" aria-checked={draft.fallback} aria-describedby={field('fallback-description')}
              className="settings-toggle" disabled={busy} onClick={toggleFallback}><span className="settings-toggle-knob" /></SettingsToggle>
          </div>
          <div className="settings-row">
            <div className="settings-row-copy">
              <p data-testid="remote-asr-privacy" className="settings-description settings-row-status">
                <Globe size={13} aria-hidden="true" />
                <span>{url && !onThisComputer(url) ? t('Meeting audio, names and custom words go to {address}.', { address: hostOf(url) }) : t('Meeting audio, names and custom words go to this address.')}</span>
              </p>
              {url?.startsWith('http://') && !onThisComputer(url) && <p data-testid="remote-asr-unencrypted" className="settings-description settings-row-status">
                <CircleAlert size={13} aria-hidden="true" />
                <span>{t('This address isn’t encrypted: the audio and your key can be read on the way.')}</span>
              </p>}
              {problem && <SettingsStatus role="alert" data-testid="remote-asr-problem">{problem}</SettingsStatus>}
            </div>
            <SettingsActions className="settings-row-actions">
              {changed && <button type="button" data-testid="remote-asr-save" className="workspace-button primary settings-action" disabled={busy} aria-busy={busy || undefined}
                onClick={() => void save({ enabled: true, url: draft.url, model: draft.model, fallback: draft.fallback, ...(key.trim() ? { key } : {}) })}>
                {busy ? <><LoaderCircle size={13} aria-hidden="true" className="animate-spin motion-reduce:animate-none" />{t('Checking {name}…', { name: hostOf(url ?? draft.url) })}</> : t('Switch to this server')}
              </button>}
            </SettingsActions>
          </div>
        </>}
      </div>}
    </LoadingContent>
  </section>
}
