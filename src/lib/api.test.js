import { beforeEach, describe, expect, it, vi } from 'vitest'

// The packaged app marks the window with __TAURI_INTERNALS__, which is what
// makes api.js talk to the backend on 127.0.0.1:5178.
async function loadWithTauri() {
  vi.resetModules()
  globalThis.window = { __TAURI_INTERNALS__: {} }
  return import('./api.js')
}

describe('mediaUrl', () => {
  beforeEach(() => {
    vi.resetModules()
    delete globalThis.window
  })

  it('points site-relative media at the backend', async () => {
    const { mediaUrl } = await loadWithTauri()
    expect(mediaUrl('/api/proxy/te-ye2lwe0M')).toBe('http://127.0.0.1:5178/api/proxy/te-ye2lwe0M')
    expect(mediaUrl('/api/stream-cache/te-ye2lwe0M')).toBe('http://127.0.0.1:5178/api/stream-cache/te-ye2lwe0M')
    expect(mediaUrl('/media/loops/te-ye2lwe0M.mp4')).toBe('http://127.0.0.1:5178/media/loops/te-ye2lwe0M.mp4')
  })

  it('adds the missing slash', async () => {
    const { mediaUrl } = await loadWithTauri()
    expect(mediaUrl('api/proxy/abc')).toBe('http://127.0.0.1:5178/api/proxy/abc')
  })

  it('keeps absolute and in-memory URLs untouched', async () => {
    const { mediaUrl } = await loadWithTauri()
    expect(mediaUrl('https://cdn.example/song.m4a')).toBe('https://cdn.example/song.m4a')
    expect(mediaUrl('blob:http://localhost/1234')).toBe('blob:http://localhost/1234')
    expect(mediaUrl('data:audio/mp4;base64,AAAA')).toBe('data:audio/mp4;base64,AAAA')
  })

  it('returns an empty string for an empty value', async () => {
    const { mediaUrl } = await loadWithTauri()
    expect(mediaUrl('')).toBe('')
    expect(mediaUrl(null)).toBe('')
    expect(mediaUrl(undefined)).toBe('')
  })

  it('leaves the path alone outside the desktop shell', async () => {
    vi.resetModules()
    delete globalThis.window
    const { mediaUrl } = await import('./api.js')
    expect(mediaUrl('/api/proxy/abc')).toBe('/api/proxy/abc')
  })
})
