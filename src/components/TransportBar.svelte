<script>
  import { onDestroy, onMount } from 'svelte'
  import TrackContextMenu from './TrackContextMenu.svelte'
  import AudioOutputPicker from './AudioOutputPicker.svelte'

  export let track = null
  export let isPlaying = false
  export let currentTime = 0
  export let duration = 0
  export let volume = 1
  export let shuffle = false
  export let repeat = 'off'
  export let loading = false
  export let onPrevious = () => {}
  export let onToggle = () => {}
  export let onNext = () => {}
  export let onShuffle = () => {}
  export let onRepeat = () => {}
  export let onSeek = () => {}
  export let onVolume = () => {}
  export let onQueue = () => {}
  export let onTheatre = () => {}
  export let onPartyOpen = () => {}
  export let onSleepTimer = () => {}
  export let onPip = () => {}
  export let onPlayNext = () => {}
  export let onAddToQueue = () => {}
  export let onAddToPlaylist = () => {}
  export let onStartMix = () => {}

  const clean = value => String(value ?? '').replace(/[\\\n\r\t]+/g, ' ').replace(/\s+/g, ' ').trim()
  const formatTime = seconds => {
    const total = Math.max(0, Math.round(Number(seconds) || 0))
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
  }
  let moreOpen = false
  let sleepChoice = 30
  let moreRoot = null

  // The actions menu closes the moment it loses the user's attention: outside
  // click, Escape, focus leaving the menu, or the bar scrolling away.
  function closeMore(restoreFocus = false) {
    if (!moreOpen) return
    moreOpen = false
    if (restoreFocus) moreRoot?.querySelector('.more-button')?.focus?.()
  }
  function onDocPointerDown(event) {
    if (moreOpen && moreRoot && !moreRoot.contains(event.target)) closeMore()
  }
  function onDocKeydown(event) { if (event.key === 'Escape') closeMore(true) }
  function onDocScroll() { closeMore() }
  onMount(() => {
    window.addEventListener('pointerdown', onDocPointerDown, true)
    window.addEventListener('keydown', onDocKeydown)
    window.addEventListener('scroll', onDocScroll, { passive: true, capture: true })
  })
  onDestroy(() => {
    window.removeEventListener('pointerdown', onDocPointerDown, true)
    window.removeEventListener('keydown', onDocKeydown)
    window.removeEventListener('scroll', onDocScroll, { capture: true })
  })
  $: seekPercent = duration > 0 ? Math.min(100, Math.max(0, (Number(currentTime) / Number(duration)) * 100)) : 0
</script>

{#if track}
  <section class="transport" aria-label="Now playing">
    <div class="now-playing">
      <div class="now-art">{#if track.thumbnail}<img src={track.thumbnail} referrerpolicy="no-referrer" alt="" />{:else}<span>♫</span>{/if}</div>
      <div class="now-copy"><strong>{clean(track.title)}</strong><span>{clean(track.artist)}</span></div>
      <TrackContextMenu track={track} up onPlayNext={onPlayNext} onAddToQueue={onAddToQueue} onAddToPlaylist={onAddToPlaylist} onStartMix={onStartMix} />
    </div>

    <div class="transport-center">
      <div class="transport-buttons">
        <button class:active={shuffle} class="icon-button" on:click={onShuffle} aria-label="Toggle shuffle" title="Shuffle"><svg viewBox="0 0 24 24"><path d="M4 4h4l12 16h-4M4 20h4l3.2-4.3M16 4h4v4M14.2 8.3 16 4"></path></svg></button>
        <button class="icon-button skip" on:click={onPrevious} aria-label="Previous track" title="Previous"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 5h2v14H6zM20 5v14L9 12z"></path></svg></button>
        <button class="play-button" on:pointerdown|preventDefault={onToggle} aria-label={isPlaying ? 'Pause' : 'Play'}>{#if isPlaying}<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 5h4v14H6zM14 5h4v14h-4z"></path></svg>{:else}<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"></path></svg>{/if}</button>
        <button class="icon-button skip" on:click={onNext} aria-label="Next track" title="Next"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M16 5h2v14h-2zM4 5v14l11-7z"></path></svg></button>
        <button class:active={repeat !== 'off'} class="icon-button" on:click={onRepeat} aria-label={`Repeat: ${repeat}`} title={`Repeat: ${repeat}`}><svg viewBox="0 0 24 24"><path d="m17 2 4 4-4 4M3 11V9a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v2a4 4 0 0 1-4 4H3"></path></svg>{#if repeat === 'one'}<b>1</b>{/if}</button>
      </div>
      <div class="scrubber" style={`--seek:${seekPercent}%`}>
        <span>{formatTime(currentTime)}</span>
        <div class="seek"><input aria-label="Seek" type="range" min="0" max={duration || 0} step=".1" value={currentTime} on:change={onSeek} /></div>
        <span>{formatTime(duration)}</span>
      </div>
    </div>

    <div class="transport-actions" bind:this={moreRoot} on:focusout={(event) => { if (!moreRoot?.contains(event.relatedTarget)) closeMore() }}>
      <label class="volume" aria-label="Volume"><svg viewBox="0 0 24 24"><path d="M4 10v4h4l5 4V6l-5 4H4zm12.5-2a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14"></path></svg><input type="range" min="0" max="1" step=".01" value={volume} on:change={onVolume} /></label>
      <AudioOutputPicker compact />
      <button class="icon-button" class:active={false} on:click={onQueue} aria-label="Open playback queue" title="Queue"><svg viewBox="0 0 24 24"><path d="M4 6h12M4 12h16M4 18h9"></path></svg></button>
      <button class="icon-button" on:click={onTheatre} aria-label="Open Theatre Mode" title="Theatre Mode"><svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="3"></rect><path d="m9 9 5 3-5 3z"></path></svg></button>
      <button class="more-button" on:click={() => moreOpen = !moreOpen} aria-label="More player actions" aria-expanded={moreOpen} title="More actions"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg></button>
      {#if moreOpen}<div class="more-menu" role="menu">
        <button role="menuitem" on:click={() => { moreOpen = false; onTheatre() }}>Theatre Mode</button>
        <button role="menuitem" on:click={() => { moreOpen = false; onPartyOpen() }}>Party Mode</button>
        <button role="menuitem" on:click={() => { moreOpen = false; onAddToPlaylist(track) }}>Add to Playlist</button>
        <button role="menuitem" on:click={() => { sleepChoice = sleepChoice === 30 ? 60 : sleepChoice === 60 ? 0 : 30; onSleepTimer(sleepChoice); moreOpen = false }}>{sleepChoice ? `Sleep Timer · ${sleepChoice}m` : 'Sleep Timer'}</button>
      </div>{/if}
      <button class="icon-button" on:click={onPip} aria-label="Open mini player" title="Mini player"><svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="3"></rect><rect x="12" y="12" width="7" height="6" rx="1.5"></rect></svg></button>
      {#if loading}<span class="loading">Loading…</span>{/if}
    </div>
  </section>
{/if}

<style>
  .transport {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 30;
    display: flex;
    align-items: center;
    gap: 24px;
    min-height: 84px;
    padding: 12px 24px;
    border-top: 1px solid var(--line);
    color: var(--text);
    background: rgba(5, 5, 6, 0.9);
    backdrop-filter: blur(26px) saturate(1.3);
    -webkit-backdrop-filter: blur(26px) saturate(1.3);
    box-shadow: 0 -18px 44px rgba(0, 0, 0, 0.55);
    font-family: var(--font);
  }

  .now-playing { position: relative; display: flex; align-items: center; gap: 12px; width: 250px; min-width: 0; }
  .now-art {
    position: relative;
    display: grid;
    place-items: center;
    width: 50px;
    height: 50px;
    flex: none;
    overflow: hidden;
    border-radius: 8px;
    color: var(--dim);
    background: var(--surface);
  }
  /* Ambient glow from the cover's dominant colours (cached per track). */
  .now-playing::before {
    content: '';
    position: absolute;
    left: -18px;
    top: 50%;
    width: 110px;
    height: 110px;
    transform: translateY(-50%);
    border-radius: 50%;
    background: var(--ambient, transparent);
    opacity: 0.35;
    filter: blur(34px);
    pointer-events: none;
  }
  .now-art img { position: relative; width: 100%; height: 100%; object-fit: cover; }
  .now-copy { position: relative; display: flex; min-width: 0; flex: 1; flex-direction: column; }
  .now-copy strong, .now-copy span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .now-copy strong { color: var(--text); font-size: 14px; font-weight: 600; letter-spacing: -0.01em; }
  .now-copy span { margin-top: 3px; color: var(--dim); font-size: 12px; }

  .transport-center { display: flex; flex: 1; min-width: 260px; flex-direction: column; align-items: center; gap: 6px; }
  .transport-buttons { display: flex; align-items: center; gap: 4px; }
  .icon-button, .play-button {
    position: relative;
    display: grid;
    place-items: center;
    border: 0;
    color: var(--dim);
    background: none;
    cursor: pointer;
    transition: color var(--ease), background var(--ease);
  }
  .icon-button { width: 38px; height: 38px; border-radius: 999px; }
  .icon-button:hover { color: var(--text); background: rgba(255, 255, 255, 0.06); }
  .icon-button.active { color: var(--accent); }
  .icon-button svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
  .icon-button.skip { color: var(--text); }
  .icon-button.skip svg { fill: currentColor; stroke: none; width: 19px; height: 19px; }
  .icon-button b { position: absolute; right: 2px; bottom: 2px; color: var(--accent); font: 600 9px var(--font); }
  .play-button {
    width: 46px;
    height: 46px;
    margin: 0 6px;
    border-radius: 999px;
    color: #050506;
    background: var(--accent);
    box-shadow: 0 0 28px rgba(184, 255, 44, 0.35), 0 6px 18px rgba(0, 0, 0, 0.45);
    transition: transform 120ms ease, box-shadow var(--ease);
  }
  .play-button:hover { transform: scale(1.05); box-shadow: 0 0 34px rgba(184, 255, 44, 0.5); }
  .play-button:active { transform: scale(0.95); }
  .play-button svg { width: 17px; height: 17px; fill: currentColor; }

  .scrubber { display: flex; align-items: center; gap: 10px; width: min(100%, 620px); color: var(--dim); font-size: 11px; font-variant-numeric: tabular-nums; letter-spacing: -0.01em; }
  .scrubber span { width: 38px; text-align: center; }
  .seek { position: relative; display: flex; flex: 1; min-width: 0; align-items: center; height: 22px; }
  .seek::before { content: ''; position: absolute; left: 0; right: 0; height: 3px; border-radius: 99px; background: rgba(255, 255, 255, 0.16); }
  .seek::after { content: ''; position: absolute; left: 0; width: var(--seek, 0%); height: 3px; border-radius: 99px; background: var(--accent); box-shadow: 0 0 12px rgba(184, 255, 44, 0.45); pointer-events: none; }
  .seek input {
    position: relative;
    z-index: 1;
    width: 100%;
    height: 22px;
    margin: 0;
    padding: 0;
    -webkit-appearance: none;
    appearance: none;
    background: transparent;
    outline: none;
    cursor: pointer;
  }
  .seek input::-webkit-slider-runnable-track { height: 22px; background: transparent; }
  .seek input::-webkit-slider-thumb {
    -webkit-appearance: none;
    width: 12px;
    height: 12px;
    margin-top: 5px;
    border-radius: 50%;
    background: #fff;
    box-shadow: 0 0 10px rgba(255, 255, 255, 0.85), 0 1px 3px rgba(0, 0, 0, 0.5);
  }
  .seek input::-moz-range-track { height: 22px; background: transparent; }
  .seek input::-moz-range-thumb { width: 12px; height: 12px; border: 0; border-radius: 50%; background: #fff; box-shadow: 0 0 10px rgba(255, 255, 255, 0.85); }

  .transport-actions { position: relative; display: flex; align-items: center; justify-content: flex-end; gap: 4px; width: 300px; min-width: 0; }
  .more-button { display: grid; place-items: center; width: 38px; height: 38px; border: 0; border-radius: 999px; color: var(--dim); background: none; cursor: pointer; }
  .more-button svg { width: 18px; height: 18px; }
  .more-button:hover, .more-button[aria-expanded='true'] { color: var(--text); background: rgba(255, 255, 255, 0.06); }
  .more-menu { position: absolute; right: 0; bottom: calc(100% + 10px); z-index: 50; display: flex; min-width: 190px; flex-direction: column; gap: 2px; padding: 6px; border: 1px solid var(--line); border-radius: 14px; background: rgba(18, 18, 21, 0.96); box-shadow: var(--shadow); backdrop-filter: blur(20px); }
  .more-menu button { min-height: 40px; border: 0; border-radius: 10px; padding: 10px 12px; color: var(--text); background: transparent; text-align: left; cursor: pointer; font: 500 13px var(--font); }
  .more-menu button:hover { color: var(--accent); background: rgba(255, 255, 255, 0.06); }
  .volume { display: flex; align-items: center; gap: 7px; padding: 0 8px; color: var(--dim); }
  .volume svg { width: 17px; height: 17px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
  .volume input { width: 76px; accent-color: var(--accent); }
  .loading { color: var(--dim); font-size: 11px; white-space: nowrap; }
  :global(.transport .context-trigger) { color: var(--dim); }
  :global(.transport .context-trigger:hover) { color: var(--text); }

  @media (max-width: 980px) {
    .now-playing { width: 200px; }
    .transport-actions { width: 210px; }
    .volume input { width: 56px; }
  }
  @media (max-width: 800px) {
    .transport { left: 8px; right: 8px; bottom: 8px; flex-wrap: wrap; gap: 8px; padding: 9px 12px; border: 1px solid var(--line); border-radius: 22px; }
    .now-playing { width: calc(100% - 50px); }
    .transport-center { order: 3; width: 100%; }
    .transport-actions { position: absolute; top: 15px; right: 12px; width: auto; }
    .volume { display: none; }
    .transport-actions .icon-button { display: none; }
    .transport-actions .icon-button:first-of-type { display: grid; }
  }
</style>
