<script>
  import { onMount } from 'svelte'
  import { apiFetch } from '../lib/api.js'

  export let embedded = false
  export let likedTracks = []
  export let history = []
  export let currentTrack = null
  export let isPlaying = false
  export let onPlay = () => {}
  export let onPlayNext = () => {}
  export let onAddToQueue = () => {}

  const clean = value => String(value ?? '').replace(/[\\\n\r\t]+/g, ' ').replace(/\s+/g, ' ').trim()
  const trackKey = item => item?.videoId || item?.id

  let cache = { count: 0, size_bytes: 0 }
  let status = {}
  let loading = true
  let error = ''

  const fmtBytes = bytes => {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
    const units = ['B', 'KB', 'MB', 'GB']
    let value = bytes
    let i = 0
    while (value >= 1024 && i < units.length - 1) { value /= 1024; i += 1 }
    return `${value.toFixed(value >= 10 || i === 0 ? 0 : 1)} ${units[i]}`
  }
  const seconds = value => {
    if (typeof value === 'number' && Number.isFinite(value)) return value
    const parts = String(value ?? '').split(':').map(Number)
    if (parts.length > 1 && parts.every(Number.isFinite)) return parts.reduce((total, part) => total * 60 + part, 0)
    const number = Number(value)
    return Number.isFinite(number) ? number : 0
  }
  const fmtTime = value => {
    const total = Math.max(0, Math.round(seconds(value)))
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
  }

  // The same local audio cache the phone downloads from. Ask the backend which
  // of the library's tracks already have a saved file.
  const candidates = () => {
    const seen = new Set()
    const list = []
    for (const track of [...likedTracks, ...[...history].reverse(), ...(currentTrack ? [currentTrack] : [])]) {
      const id = trackKey(track)
      if (!id || seen.has(id) || track.source === 'soundcloud') continue
      seen.add(id)
      list.push(track)
    }
    return list
  }

  async function load() {
    loading = true
    error = ''
    try {
      const list = candidates()
      const ids = list.map(trackKey).filter(id => /^[A-Za-z0-9_-]{11}$/.test(id)).slice(0, 100)
      const [settingsRes, downloadsRes] = await Promise.all([
        apiFetch('/api/settings').catch(() => null),
        ids.length ? apiFetch(`/api/downloads?ids=${encodeURIComponent(ids.join(','))}`) : null,
      ])
      if (settingsRes?.ok) {
        const data = await settingsRes.json().catch(() => ({}))
        if (data.cache) cache = data.cache
      }
      if (downloadsRes?.ok) {
        const data = await downloadsRes.json().catch(() => ({}))
        status = data.tracks || {}
        if (data.cache) cache = data.cache
      }
    } catch (err) {
      error = 'Could not read the local store.'
    } finally {
      loading = false
    }
  }

  onMount(load)

  $: offlineTracks = candidates().filter(track => status[trackKey(track)]?.cached)
  $: pendingTracks = candidates().filter(track => !status[trackKey(track)]?.cached).slice(0, 12)
  $: cacheBytes = cache.size_bytes ?? cache.sizeBytes ?? 0
</script>

<section class="offline" class:embedded aria-label="Offline">
  {#if !embedded}<header class="screen-head">
    <div>
      <p class="eyebrow">Saved on this computer</p>
      <h1>Offline</h1>
    </div>
    <button class="refresh" on:click={load} disabled={loading}>{loading ? 'Checking…' : 'Refresh'}</button>
  </header>{/if}

  <div class="cache-card">
    <div class="cache-copy">
      <strong>{cache.count ?? offlineTracks.length} saved {((cache.count ?? offlineTracks.length) === 1) ? 'track' : 'tracks'}</strong>
      <span>{fmtBytes(cacheBytes)} in the local store · downloads finish in the background</span>
    </div>
    <button class="play-all" on:click={() => offlineTracks[0] && onPlay(offlineTracks, 0)} disabled={!offlineTracks.length} aria-label="Play saved tracks">▶ Play</button>
  </div>

  {#if error}<p class="empty" role="alert">{error}</p>{/if}

  {#if loading}
    <div class="skeleton-list" aria-hidden="true">
      {#each Array(5) as _}<div class="skeleton-row"><i class="sk-art"></i><span class="sk-lines"><i></i><i></i></span></div>{/each}
    </div>
  {:else if offlineTracks.length}
    <h2 class="section-label">Saved tracks <span>{offlineTracks.length}</span></h2>
    <div class="rows">
      {#each offlineTracks as track, index (trackKey(track))}
        <div class="row" class:current={currentTrack?.videoId === trackKey(track)}>
          <button class="row-main" on:click={() => onPlay(offlineTracks, index)} aria-label={`Play ${clean(track.title)}`}>
            <span class="art">{#if track.thumbnail}<img src={track.thumbnail} referrerpolicy="no-referrer" alt="" />{:else}♫{/if}</span>
            <span class="copy">
              <strong>{clean(track.title)}</strong>
              <small><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v10M8 10.5l4 4 4-4M5 19h14" /></svg>{clean(track.artist) || 'Unknown artist'}</small>
            </span>
            {#if fmtTime(track.duration)}<time>{fmtTime(track.duration)}</time>{/if}
          </button>
          <button class="row-action" on:click={() => onAddToQueue(track)} aria-label={`Add ${clean(track.title)} to queue`} title="Add to queue">＋</button>
          <button class="row-action" on:click={() => onPlayNext(track)} aria-label={`Play ${clean(track.title)} next`} title="Play next">→</button>
        </div>
      {/each}
    </div>
  {:else}
    <p class="empty">No saved tracks yet. Downloads from the phone and played tracks fill this list.</p>
  {/if}

  {#if !loading && pendingTracks.length}
    <h2 class="section-label">Not saved yet <span>{pendingTracks.length}</span></h2>
    <div class="rows">
      {#each pendingTracks as track, index (trackKey(track))}
        <div class="row pending">
          <button class="row-main" on:click={() => onPlay(pendingTracks, index)} aria-label={`Play ${clean(track.title)}`}>
            <span class="art">{#if track.thumbnail}<img src={track.thumbnail} referrerpolicy="no-referrer" alt="" />{:else}♫{/if}</span>
            <span class="copy"><strong>{clean(track.title)}</strong><small>{clean(track.artist) || 'Unknown artist'}</small></span>
            <span class="state">{isPlaying && currentTrack?.videoId === trackKey(track) ? 'Playing' : 'Streams'}</span>
          </button>
        </div>
      {/each}
    </div>
  {/if}
</section>

<style>
  .offline { box-sizing: border-box; min-height: 100%; padding: 26px clamp(18px, 3vw, 42px) 110px; color: var(--text); background: var(--bg); font-family: var(--font); }
  .offline.embedded { min-height: 0; padding: 0 0 40px; }
  .screen-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; margin-bottom: 20px; }
  .eyebrow { margin: 0 0 6px; color: var(--dim); font-size: 11px; font-weight: 600; letter-spacing: 0.1em; text-transform: uppercase; }
  .screen-head h1 { margin: 0; color: #fff; font-size: 28px; font-weight: 700; letter-spacing: -0.035em; line-height: 1.1; }
  .refresh { height: 34px; padding: 0 14px; border: 1px solid var(--line); border-radius: 999px; color: var(--text); background: rgba(255, 255, 255, 0.05); cursor: pointer; font: 600 12px var(--font); }
  .refresh:hover { background: rgba(255, 255, 255, 0.09); }
  .refresh:disabled { opacity: 0.6; cursor: default; }
  .cache-card { display: flex; align-items: center; gap: 16px; margin-bottom: 22px; padding: 18px 20px; border: 1px solid var(--line); border-radius: 16px; background: rgba(255, 255, 255, 0.03); }
  .cache-copy { display: flex; min-width: 0; flex: 1; flex-direction: column; gap: 4px; }
  .cache-copy strong { color: #fff; font-size: 15px; font-weight: 600; letter-spacing: -0.01em; }
  .cache-copy span { color: var(--dim); font-size: 12.5px; }
  .play-all { height: 38px; padding: 0 18px; border: 0; border-radius: 999px; color: #050506; background: var(--accent); cursor: pointer; font: 700 13px var(--font); box-shadow: 0 0 24px rgba(184, 255, 44, 0.28); }
  .play-all:disabled { opacity: 0.4; cursor: default; box-shadow: none; }
  .section-label { display: flex; align-items: center; gap: 8px; margin: 22px 0 8px; color: var(--text); font-size: 16px; font-weight: 700; letter-spacing: -0.025em; }
  .section-label span { color: var(--dim); font-size: 12px; font-weight: 500; }
  .rows { display: flex; flex-direction: column; }
  .row { display: flex; align-items: center; gap: 4px; min-height: 52px; padding: 2px 4px; border-radius: 12px; }
  .row:hover { background: rgba(255, 255, 255, 0.04); }
  .row.current { background: var(--accent-soft); }
  .row.pending { opacity: 0.62; }
  .row-main { display: flex; flex: 1; min-width: 0; align-items: center; gap: 12px; padding: 6px 4px; border: 0; border-radius: 12px; color: inherit; background: none; cursor: pointer; text-align: left; }
  .art { display: grid; place-items: center; width: 48px; height: 48px; flex: 0 0 auto; overflow: hidden; border-radius: 8px; color: var(--dim); background: var(--surface); font-size: 18px; }
  .art img { width: 100%; height: 100%; object-fit: cover; }
  .copy { display: flex; min-width: 0; flex: 1; flex-direction: column; }
  .copy strong, .copy small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .copy strong { color: #fff; font-size: 14.5px; font-weight: 600; letter-spacing: -0.01em; }
  .row.current .copy strong { color: var(--accent); }
  .copy small { display: flex; align-items: center; gap: 5px; margin-top: 3px; color: var(--dim); font-size: 12.5px; }
  .copy small svg { width: 12px; height: 12px; flex: 0 0 auto; fill: none; stroke: var(--accent); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .row-main time { color: var(--dim); font-size: 11px; font-variant-numeric: tabular-nums; }
  .state { flex: 0 0 auto; color: var(--muted-2); font-size: 10.5px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; }
  .row-action { display: grid; place-items: center; width: 36px; height: 36px; flex: 0 0 auto; border: 0; border-radius: 50%; color: var(--dim); background: none; cursor: pointer; opacity: 0; transition: opacity var(--ease), background var(--ease); }
  .row:hover .row-action, .row-action:focus-visible { opacity: 1; }
  .row-action:hover { color: var(--text); background: rgba(255, 255, 255, 0.08); }
  .empty { margin: 20px 0; padding: 28px 12px; color: var(--dim); font-size: 13.5px; line-height: 1.55; text-align: center; }
  .skeleton-list { display: grid; gap: 4px; }
  .skeleton-row { display: flex; align-items: center; gap: 12px; padding: 6px 4px; }
  .sk-art, .sk-lines i { display: block; background: linear-gradient(90deg, rgba(255,255,255,.05), rgba(255,255,255,.12), rgba(255,255,255,.05)); background-size: 200% 100%; animation: shine 1.2s linear infinite; }
  .sk-art { width: 48px; height: 48px; border-radius: 8px; }
  .sk-lines { flex: 1; display: grid; gap: 8px; }
  .sk-lines i { height: 11px; border-radius: 6px; }
  .sk-lines i:last-child { width: 38%; height: 9px; opacity: .7; }
  @keyframes shine { from { background-position: 200% 0; } to { background-position: -200% 0; } }
</style>
