import { describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (...args: any[]) => any>()
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, fn: (...args: any[]) => any) => handlers.set(name, fn) }, clipboard: {}, safeStorage: {}, app: {} }))
vi.mock('../src/main/paths', () => ({ isPreview: () => false }))
vi.mock('../src/main/sharing', () => ({ createSharing: () => ({ tick: vi.fn() }) }))

describe('sharing switched off', () => {
  it('refuses everything that would upload, and starts no upload timer', async () => {
    vi.useFakeTimers()
    const { hookSharing } = await import('../src/main/sharingIpc')
    const sender = { mainFrame: {} }, event = { sender, senderFrame: sender.mainFrame }
    hookSharing({ store: {} as never, window: () => ({ webContents: sender, isDestroyed: () => false }) as never, busy: () => false })
    for (const method of ['create', 'update', 'retry']) expect(() => handlers.get(`sharing:${method}`)!(event, 'meeting', { days: 7, transcript: false })).toThrow('Sharing unavailable')
    expect(vi.getTimerCount()).toBe(0)
    vi.useRealTimers()
  })
})
