<script>
  import { onDestroy, onMount } from 'svelte'
  import { audio, getAudioOutputs } from '../lib/audio.js'

  export let compact = false
  let outputs = []
  let selectedDevice = ''
  let supported = true
  let busy = false
  let deviceChangeHandler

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

  async function chooseOutput(event) {
    const deviceId = event.currentTarget.value
    if (!deviceId || busy) return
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

  onMount(() => {
    refreshOutputs()
    deviceChangeHandler = () => refreshOutputs()
    navigator.mediaDevices?.addEventListener?.('devicechange', deviceChangeHandler)
  })

  onDestroy(() => {
    navigator.mediaDevices?.removeEventListener?.('devicechange', deviceChangeHandler)
  })
</script>

{#if supported && outputs.length > 0}
  <label class:compact class="output-picker" aria-label="Audio output">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4h4l5 4V6l-5 4H4zM16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14" /></svg>
    <select value={selectedDevice} on:change={chooseOutput} disabled={busy} aria-label="Audio output device">
      {#each outputs as device, index}
        <option value={device.deviceId}>{device.label || (index === 0 ? 'This computer' : `Output ${index + 1}`)}</option>
      {/each}
    </select>
  </label>
{/if}

<style>
  /* Compact Spotify-Connect-style device pill, same shape as the phone UI. */
  .output-picker {
    display: inline-flex; align-items: center; gap: 7px; min-width: 0; height: 34px; padding: 0 12px;
    border: 1px solid var(--line); border-radius: 999px; color: rgba(255,255,255,.9);
    background: rgba(255,255,255,.05); backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(20px);
    cursor: pointer; transition: background var(--ease), border-color var(--ease);
  }
  .output-picker:hover { background: rgba(255,255,255,.09); }
  .output-picker svg { width:14px; height:14px; flex:0 0 auto; fill:none; stroke:currentColor; stroke-width:1.9; stroke-linecap:round; stroke-linejoin:round; }
  .output-picker select {
    min-width:0; max-width:150px; border:0; padding:0 14px 0 0; color:inherit; background:transparent;
    outline:none; cursor:pointer; font:600 12px var(--font); letter-spacing:-.01em;
    appearance:none; -webkit-appearance:none;
    background-image: linear-gradient(45deg, transparent 50%, var(--dim) 50%), linear-gradient(135deg, var(--dim) 50%, transparent 50%);
    background-position: calc(100% - 7px) 52%, calc(100% - 3px) 52%;
    background-size: 4px 4px, 4px 4px; background-repeat: no-repeat;
  }
  .output-picker select:focus-visible { outline:2px solid #fff; outline-offset:2px; }
  .output-picker select:disabled { cursor:wait; opacity:.6; }
  .output-picker.compact { width:auto; }
  .output-picker.compact select { width:auto; min-width:7.5em; flex:0 0 auto; padding:0 14px 0 0; color:inherit; background-color:transparent; }
  .output-picker.compact select option { color:#050506; }
</style>
