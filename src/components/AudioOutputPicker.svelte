<script>
  import { onDestroy, onMount } from 'svelte'
  import { audio, getAudioOutputs } from '../lib/audio.js'

  export let compact = false
  let outputs = []
  let selectedDevice = ''
  let supported = true
  let busy = false
  let open = false
  let picker = null
  let trigger = null
  let deviceChangeHandler

  const labelFor = (device, index) => device.label || (index === 0 ? 'This computer' : `Output ${index + 1}`)
  $: currentLabel = labelFor(outputs.find(device => device.deviceId === selectedDevice) || outputs[0] || {}, 0)

  async function refreshOutputs() {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      supported = false
      return
    }
    outputs = await getAudioOutputs()
    if (!outputs.some(device => device.deviceId === selectedDevice)) {
      selectedDevice = outputs[0]?.deviceId || ''
    }
  }

  function close(restoreFocus = false) {
    open = false
    if (restoreFocus) trigger?.focus?.()
  }

  async function toggle() {
    if (busy) return
    if (open) { close(); return }
    await refreshOutputs()
    open = true
  }

  async function chooseOutput(deviceId) {
    close(true)
    if (!deviceId || deviceId === selectedDevice || busy) return
    busy = true
    try {
      await audio.setOutputDevice(deviceId)
      selectedDevice = deviceId
    } catch {
      // Unsupported or permission-blocked webviews keep the current route.
      await refreshOutputs()
    } finally {
      busy = false
    }
  }

  function onPointerDown(event) {
    if (!open) return
    if (picker && !picker.contains(event.target)) close()
  }

  function onKeydown(event) {
    if (!open) return
    if (event.key === 'Escape') {
      event.preventDefault()
      close(true)
    }
  }

  function onFocusOut(event) {
    if (!open) return
    if (picker && !picker.contains(event.relatedTarget)) close()
  }

  function onWindowScroll() {
    if (open) close()
  }

  onMount(() => {
    refreshOutputs()
    deviceChangeHandler = () => refreshOutputs()
    navigator.mediaDevices?.addEventListener?.('devicechange', deviceChangeHandler)
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeydown)
    window.addEventListener('scroll', onWindowScroll, { passive: true, capture: true })
    window.addEventListener('resize', onWindowScroll)
  })

  onDestroy(() => {
    navigator.mediaDevices?.removeEventListener?.('devicechange', deviceChangeHandler)
    window.removeEventListener('pointerdown', onPointerDown, true)
    window.removeEventListener('keydown', onKeydown)
    window.removeEventListener('scroll', onWindowScroll, { capture: true })
    window.removeEventListener('resize', onWindowScroll)
  })
</script>

{#if supported && outputs.length > 0}
  <div class:compact class="output-picker" bind:this={picker} on:focusout={onFocusOut}>
    <button
      type="button"
      class="pill"
      bind:this={trigger}
      aria-haspopup="listbox"
      aria-expanded={open}
      aria-label="Audio output: {currentLabel}"
      title="Audio output"
      disabled={busy}
      on:click={toggle}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4h4l5 4V6l-5 4H4zM16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14" /></svg>
      <span class="pill-label">{currentLabel}</span>
      <svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
    </button>
    {#if open}
      <div class="output-menu" role="listbox" aria-label="Audio output devices" tabindex="-1">
        {#each outputs as device, index}
          <button
            type="button"
            role="option"
            aria-selected={device.deviceId === selectedDevice}
            class:selected={device.deviceId === selectedDevice}
            on:click={() => chooseOutput(device.deviceId)}
          >{labelFor(device, index)}</button>
        {/each}
      </div>
    {/if}
  </div>
{/if}

<style>
  /* Compact Spotify-Connect-style device pill, same shape as the phone UI. */
  .output-picker {
    position: relative;
    display: inline-flex;
    align-items: center;
    min-width: 0;
  }
  .pill {
    display: inline-flex; align-items: center; gap: 7px; min-width: 0; height: 34px; padding: 0 10px 0 12px;
    border: 1px solid var(--line); border-radius: 999px; color: rgba(255,255,255,.9);
    background: rgba(255,255,255,.05); backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(20px);
    cursor: pointer; font: 600 12px var(--font); letter-spacing: -.01em;
    transition: background var(--ease), border-color var(--ease);
  }
  .pill:hover { background: rgba(255,255,255,.09); }
  .pill[aria-expanded='true'] { border-color: var(--accent); color: var(--accent); }
  .pill:disabled { cursor: wait; opacity: .6; }
  .pill svg { width: 14px; height: 14px; flex: 0 0 auto; fill: none; stroke: currentColor; stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round; }
  .pill .chev { width: 12px; height: 12px; opacity: .7; }
  .pill-label { max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .output-picker.compact .pill-label { min-width: 7.5em; }
  .output-menu {
    position: absolute; right: 0; bottom: calc(100% + 10px); z-index: 60;
    display: flex; min-width: 190px; max-width: 260px; flex-direction: column; gap: 2px; padding: 6px;
    border: 1px solid var(--hairline); border-radius: 14px;
    background: rgba(18,18,21,.96); box-shadow: var(--shadow); backdrop-filter: blur(20px);
  }
  .output-menu button {
    min-height: 38px; border: 0; border-radius: 10px; padding: 9px 11px;
    color: var(--text); background: transparent; text-align: left; cursor: pointer;
    font: 500 13px var(--font); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .output-menu button:hover { color: var(--accent); background: var(--accent-soft); }
  .output-menu button.selected { color: var(--accent); }
</style>
