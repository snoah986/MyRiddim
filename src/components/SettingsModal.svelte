<script>
  import { onMount } from 'svelte'
  import { settings, updateSetting } from '../lib/settings.js'
  import { apiFetch } from '../lib/api.js'

  export let onClose = () => {}
  export let guest = false
  export let onDisconnect = () => {}
  export let onSwitchAccount = () => {}
  export let onToast = () => {}
  export let onDataRefresh = () => {}

  const APP_VERSION = 'v1.2.0-production'
  const BACKEND_PORT = 5178

  let cacheInfo = { count: 0, sizeBytes: 0 }
  let backendOk = false
  let backendSession = 'ok'
  let clearing = false
  let cleared = false
  let savingLimit = false
  let limitSaved = false
  let accountName = ''
  let accountHandle = ''
  let accountPhoto = ''
  let accountBusy = false
  let accountCached = false
  const packagedShell = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
  let updateSupported = false
  let updateChecking = false
  let updateAvailable = null
  let updateResult = null
  let updateError = ''
  let updateInstalling = false
  let updateProgress = 0
  let updateContentLength = 0
  let remoteEnabled = false
  let remoteCode = ''
  let remoteUrl = ''
  let remoteDevices = 0
  let remoteExpires = 0
  let remoteError = ''
  let remoteLink = ''
  let remoteSite = ''
  let remoteQr = ''
  let remoteBusy = false
  let diagnosticBusy = false

  // The QR carries the code and this desktop's live address, so one scan pairs
  // the phone even before the registry has caught up.
  $: if (remoteLink) {
    const link = remoteLink
    // The QR encoder loads only when a pairing link exists.
    import('qrcode').then(({ default: QRCode }) => QRCode.toDataURL(link, { width: 280, margin: 1, color: { dark: '#141110', light: '#ffffff' } }))
      .then((url) => { if (link === remoteLink) remoteQr = url })
      .catch(() => { if (link === remoteLink) remoteQr = '' })
  }
  let diagnosticDone = false

  const formatBytes = bytes => {
    if (!Number.isFinite(bytes)) return '0 B'
    const units = ['B', 'KB', 'MB', 'GB']
    let value = bytes
    let i = 0
    while (value >= 1024 && i < units.length - 1) { value /= 1024; i += 1 }
    return `${value.toFixed(value >= 10 || i === 0 ? 0 : 1)} ${units[i]}`
  }
  const cacheBytes = () => cacheInfo.size_bytes ?? cacheInfo.sizeBytes ?? 0
  const cachePct = () => $settings.cacheLimitMb > 0 ? Math.min(100, (cacheBytes() / ($settings.cacheLimitMb * 1024 * 1024)) * 100) : 0

  onMount(async () => {
    readRemoteStatus()
    try {
      const [settingsRes, healthRes, accountRes] = await Promise.all([apiFetch('/api/settings'), apiFetch('/api/health'), apiFetch('/api/account')])
      try {
        const accountData = await accountRes.json()
        if (accountData.account) {
          accountName = accountData.account.name || ''
          accountHandle = accountData.account.handle || ''
          accountPhoto = accountData.account.photo || ''
          accountCached = accountData.cached === true
        }
      } catch { /* account info is best-effort */ }
      if (settingsRes.ok) {
        const data = await settingsRes.json()
        if (data.cache) cacheInfo = data.cache
        if (data.cache_limit_bytes) updateSetting('cacheLimitMb', Math.max(16, Math.round(data.cache_limit_bytes / 1024 / 1024)))
        if (data.quality) updateSetting('quality', data.quality)
      }
      // "expired" still means the backend itself is reachable (it reports the
      // lapsed session honestly), so it counts as online.
      const healthData = await healthRes.json()
      backendOk = healthRes.ok && ['ok', 'expired'].includes(healthData.status)
      backendSession = healthData.session || healthData.status
      updateSupported = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
      if (updateSupported) checkForUpdates({ silent: true })
    } catch {
      backendOk = false
      updateSupported = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
      if (updateSupported) checkForUpdates({ silent: true })
    }
  })

  async function copyDiagnostics() {
    diagnosticBusy = true
    diagnosticDone = false
    try {
      const response = await apiFetch('/api/diagnostics/report')
      const data = await response.json()
      const text = JSON.stringify(data, null, 2)
      try { await navigator.clipboard.writeText(text); diagnosticDone = true; onToast('Diagnostic report copied') }
      catch {
        const blob = new Blob([text], { type: 'application/json' })
        const link = document.createElement('a')
        link.href = URL.createObjectURL(blob)
        link.download = `myriddim-diagnostics-${new Date().toISOString().slice(0, 10)}.json`
        link.click()
        diagnosticDone = true
        onToast('Diagnostic report saved')
      }
      setTimeout(() => { diagnosticDone = false }, 4000)
    } catch { onToast('Could not build the report') }
    finally { diagnosticBusy = false }
  }

  // Auto-update is switched off: there is no signed updater key in this
  // build, so a packaged install updates by running a new installer. Source
  // checkouts keep the local Git bridge, which needs a one-time nonce.
  async function checkForUpdates({ silent = false } = {}) {
    updateSupported = !packagedShell
    updateChecking = true
    updateError = ''
    updateResult = null
    updateAvailable = null
    try {
      if (packagedShell) {
        if (!silent) onToast('Install a newer version with the installer')
        return
      }

      // Source/dev installs use the local Flask bridge. It refuses dirty or
      // diverged checkouts and uses --ff-only, so an update cannot overwrite
      // uncommitted work or silently create a merge. The bridge accepts only a
      // local caller holding a nonce issued just before this call.
      const nonceResponse = await apiFetch('/api/system/update/nonce', { method: 'POST' })
      const nonceData = nonceResponse.ok ? await nonceResponse.json().catch(() => null) : null
      if (!nonceData?.nonce) throw Error('The update service is not reachable from this build.')
      const response = await apiFetch('/api/system/update', { method: 'POST', headers: { 'X-Update-Nonce': nonceData.nonce } })
      let data = null
      try { data = await response.json() } catch { data = null }
      updateResult = data
      if (!response.ok || !data?.success) {
        updateError = data?.message || `Update check failed (${response.status})`
        if (!silent) onToast(updateError)
        return
      }
      if (!silent) onToast(data.updated ? `Updated to ${data.commit}` : data.message || 'You are up to date')
    } catch (error) {
      updateAvailable = null
      updateResult = null
      updateError = error?.message || 'Could not contact the update service.'
      if (!silent) onToast('Could not check for updates')
    } finally {
      updateChecking = false
    }
  }

  function reloadAfterUpdate() {
    window.location.reload()
  }

  async function installUpdate() {
    if (!updateAvailable || updateInstalling) return
    updateInstalling = true
    updateProgress = 0
    updateContentLength = 0
    try {
      await updateAvailable.downloadAndInstall(event => {
        if (event.event === 'Started') updateContentLength = event.data.contentLength || 0
        if (event.event === 'Progress' && updateContentLength) updateProgress = Math.min(100, (updateProgress + (event.data.chunkLength / updateContentLength) * 100))
        if (event.event === 'Finished') updateProgress = 100
      })
      const { relaunch } = await import('@tauri-apps/plugin-process')
      await relaunch()
    } catch (error) {
      updateError = error?.message || 'Could not install the update.'
      onToast('Could not install update')
      updateInstalling = false
    }
  }

  async function saveCacheLimit() {
    const mb = Number($settings.cacheLimitMb)
    if (!Number.isFinite(mb) || mb < 16 || mb > 65536) { onToast('Cache limit must be between 16 and 65536 MB'); return }
    savingLimit = true
    try {
      const response = await apiFetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cache_limit_bytes: Math.round(mb * 1024 * 1024) }) })
      if (!response.ok) throw Error()
      const data = await response.json()
      if (data.cache) cacheInfo = data.cache
      limitSaved = true
      setTimeout(() => { limitSaved = false }, 1800)
      onToast('Cache limit saved')
    } catch { onToast('Could not save cache limit') } finally { savingLimit = false }
  }

  async function clearCache() {
    clearing = true
    try {
      const response = await apiFetch('/api/settings/cache/clear', { method: 'POST' })
      if (!response.ok) throw Error()
      const data = await response.json()
      if (data.cache) cacheInfo = data.cache
      cleared = true
      setTimeout(() => { cleared = false }, 2000)
    } catch { onToast('Could not clear cache') } finally { clearing = false }
  }

  async function loadAccount() {
    accountBusy = true
    try {
      const response = await apiFetch('/api/account')
      const data = await response.json()
      if (data.account) {
        accountName = data.account.name || ''
        accountHandle = data.account.handle || ''
        accountPhoto = data.account.photo || ''
        accountCached = data.cached === true
      }
    } catch { /* account details are best-effort */ } finally { accountBusy = false }
  }

  async function exportStats() {
    try {
      const response = await apiFetch('/api/stats/export')
      if (!response.ok) throw Error()
      const data = await response.json()
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `ytm-listening-stats-${new Date().toISOString().slice(0, 10)}.json`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
      onToast(`Exported ${data.count} listening events`)
    } catch { onToast('Could not export stats') }
  }

  async function readRemoteStatus() {
    try {
      const response = await apiFetch('/api/remote/access')
      const data = await response.json()
      remoteEnabled = !!data.enabled
      remoteCode = data.code || ''
      remoteUrl = data.url || ''
      remoteDevices = data.devices || 0
      remoteExpires = data.expires_in || 0
      remoteError = data.enabled ? (data.error || '') : ''
      remoteLink = data.link || ''
      remoteSite = data.site || ''
    } catch { /* the bridge is optional for the rest of settings */ }
  }

  async function enableRemote() {
    if (remoteBusy) return
    remoteBusy = true
    remoteError = ''
    try {
      const response = await apiFetch('/api/remote/access/start', { method: 'POST' })
      const data = await response.json()
      if (!response.ok) throw Error(data.error || 'Phone control could not start')
      remoteEnabled = true
      remoteCode = data.code || ''
      remoteLink = data.link || ''
      remoteSite = data.site || ''
      // The public address appears a few seconds after the tunnel starts.
      for (let attempt = 0; attempt < 20 && !remoteUrl; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 1000))
        await readRemoteStatus()
        if (!remoteEnabled) break
      }
      if (remoteEnabled && !remoteUrl) remoteError = remoteError || 'The link is still starting. Leave this open — the address appears here.'
      if (remoteUrl) onToast('Phone control is on')
    } catch (error) {
      remoteError = error?.message || 'Phone control could not start'
      onToast('Could not enable phone control')
    } finally { remoteBusy = false }
  }

  async function pauseRemote() {
    remoteBusy = true
    try {
      await apiFetch('/api/remote/access/pause', { method: 'POST' })
      remoteEnabled = false; remoteUrl = ''; remoteExpires = 0; remoteError = ''
      onToast('Phone link closed — pairing kept')
    } catch { onToast('Could not close the link') } finally { remoteBusy = false }
  }

  async function lockRemote() {
    remoteBusy = true
    try {
      await apiFetch('/api/remote/access/lock', { method: 'POST' })
      remoteEnabled = false; remoteCode = ''; remoteUrl = ''; remoteDevices = 0; remoteExpires = 0; remoteError = ''
      onToast('Phone control locked')
    } catch { onToast('Could not lock phone control') } finally { remoteBusy = false }
  }

  async function newRemoteCode() {
    try {
      const response = await apiFetch('/api/remote/access/code', { method: 'POST' })
      const data = await response.json()
      if (!response.ok) throw Error()
      remoteCode = data.code || ''
      onToast('New pairing code')
    } catch { onToast('Could not create a new code') }
  }

  async function copyRemoteLink() {
    if (!remoteUrl) return
    const link = remoteLink || `${remoteUrl}/mobile`
    try { await navigator.clipboard.writeText(link); onToast('Link copied') } catch { onToast(link) }
  }

  function resetLocalData() {
    if (!confirm('Reset all local settings and reload the app?')) return
    localStorage.clear()
    location.reload()
  }
</script>

<div class="backdrop" on:click|self={onClose}>
  <div class="sheet" role="dialog" aria-modal="true" aria-label="Settings">
    <header class="sheet-head">
      <div>
        <p class="eyebrow">CONTROL CENTER</p>
        <h2>Settings</h2>
      </div>
      <button class="close" on:click={onClose} aria-label="Close settings">×</button>
    </header>

    <div class="scroll">
      <!-- Playback & Streaming -->
      <section class="group">
        <h3 class="group-title">Playback &amp; Streaming</h3>
        <div class="row">
          <div class="row-label"><strong>Playback quality</strong><small>High uses WebM Opus, Medium uses M4A AAC, Data Saver caps the bitrate. Applies to the next track.</small></div>
          <div class="seg" role="group" aria-label="Playback quality">
            <button class:active={$settings.quality === 'high'} on:click={() => updateSetting('quality', 'high')}>High</button>
            <button class:active={$settings.quality === 'medium'} on:click={() => updateSetting('quality', 'medium')}>Medium</button>
            <button class:active={$settings.quality === 'low'} on:click={() => updateSetting('quality', 'low')}>Data Saver</button>
          </div>
        </div>
        <div class="row">
          <div class="row-label"><strong>Gapless crossfade</strong><small>Smoothly fades the next track in before the current one ends.</small></div>
          <label class="switch"><input type="checkbox" checked={$settings.crossfade} on:change={event => updateSetting('crossfade', event.currentTarget.checked)} /><span></span></label>
        </div>
        <div class="row sub" class:disabled={!$settings.crossfade}>
          <div class="row-label"><strong>Crossfade duration</strong><small>{$settings.crossfadeDuration || 0}s overlap</small></div>
          <input class="slider" type="range" min="0" max="30" step="0.5" value={$settings.crossfadeDuration} disabled={!$settings.crossfade} on:input={event => updateSetting('crossfadeDuration', Number(event.currentTarget.value))} aria-label="Crossfade duration in seconds" />
        </div>
        <div class="row">
          <div class="row-label"><strong>Instant queue flush</strong><small>Use one click instead of holding the trash control for 0.8 seconds.</small></div>
          <label class="switch"><input type="checkbox" checked={$settings.instantQueueFlush} on:change={event => updateSetting('instantQueueFlush', event.currentTarget.checked)} /><span></span></label>
        </div>
        <div class="row">
          <div class="row-label"><strong>Report plays to YouTube Music</strong><small>Off by default. When on, each listen is written to your YouTube Music history so its recommendations learn from what you play. It sends the track id to Google.</small></div>
          <label class="switch"><input type="checkbox" checked={$settings.scrobble === true} on:change={event => updateSetting('scrobble', event.currentTarget.checked)} /><span></span></label>
        </div>
        <div class="row">
          <div class="row-label"><strong>Volume normalization</strong><small>Levels track loudness automatically via Web Audio (ReplayGain-style).</small></div>
          <label class="switch"><input type="checkbox" checked={$settings.volumeNormalize} on:change={event => updateSetting('volumeNormalize', event.currentTarget.checked)} /><span></span></label>
        </div>
      </section>

      <!-- App Shell -->
      <section class="group">
        <h3 class="group-title">App Shell</h3>
        <div class="row">
          <div class="row-label"><strong>Workspace layout</strong><small>Choose the navigation density that fits your screen.</small></div>
          <div class="seg shell-seg" role="group" aria-label="Workspace layout">
            <button class:active={$settings.shellLayout === 'sidebar'} on:click={() => updateSetting('shellLayout', 'sidebar')}>Sidebar</button>
            <button class:active={$settings.shellLayout === 'topbar'} on:click={() => updateSetting('shellLayout', 'topbar')}>Topbar</button>
            <button class:active={$settings.shellLayout === 'handheld'} on:click={() => updateSetting('shellLayout', 'handheld')}>Handheld</button>
          </div>
        </div>
      </section>

      <!-- Visuals & Motion -->
      <section class="group">
        <h3 class="group-title">Visuals &amp; Motion</h3>
        <div class="row">
          <div class="row-label"><strong>Reduce motion</strong><small>Disables ambient drift, card tilt, and decorative animations.</small></div>
          <label class="switch"><input type="checkbox" checked={$settings.reduceMotion} on:change={event => updateSetting('reduceMotion', event.currentTarget.checked)} /><span></span></label>
        </div>
        <div class="row">
          <div class="row-label"><strong>Theatre dynamic ambient</strong><small>Blurred, drifting artwork backdrop in Theatre Mode. Off uses a clean dark canvas.</small></div>
          <label class="switch"><input type="checkbox" checked={$settings.dynamicAmbient !== false} on:change={event => updateSetting('dynamicAmbient', event.currentTarget.checked)} /><span></span></label>
        </div>
      </section>

      <!-- Storage & Caching -->
      <section class="group">
        <h3 class="group-title">Storage &amp; Caching</h3>
        <div class="row">
          <div class="row-label"><strong>Audio cache</strong><small>{cacheInfo.count} files · {formatBytes(cacheBytes())}</small></div>
          <div class="cache-vis">
            <div class="cache-bar"><i style="width: {cachePct()}%"></i></div>
            <span class="cache-copy">Using {formatBytes(cacheBytes())} of {$settings.cacheLimitMb} MB limit</span>
          </div>
        </div>
        <div class="row sub">
          <div class="row-label"><strong>Cache size limit</strong><small>LRU ceiling (16–65536 MB). Oldest files evict automatically.</small></div>
          <div class="limit-row">
            <input type="number" min="16" max="65536" value={$settings.cacheLimitMb} on:input={event => updateSetting('cacheLimitMb', Number(event.currentTarget.value) || 0)} aria-label="Cache size limit in megabytes" />
            <span class="unit">MB</span>
            <button class="ghost" on:click={saveCacheLimit} disabled={savingLimit}>{savingLimit ? 'Saving…' : (limitSaved ? 'Saved ✓' : 'Save')}</button>
          </div>
        </div>
        <div class="row sub">
          <div class="row-label"><strong>Clear cached audio</strong><small>Frees disk space; tracks re-download on next play.</small></div>
          <button class="ghost warn" on:click={clearCache} disabled={clearing}>{cleared ? 'Cleared!' : (clearing ? 'Clearing…' : 'Clear cache')}</button>
        </div>
      </section>

      {#if !guest}
      <!-- Account & Session -->
      <section class="group">
        <h3 class="group-title">Account &amp; Session</h3>
        <div class="row account-row">
          <div class="row-label account-id">
            {#if accountPhoto}<img class="account-photo" src={accountPhoto} alt="" referrerpolicy="no-referrer" />{:else}<span class="account-photo fallback" aria-hidden="true">♫</span>{/if}
            <strong>{accountName || 'YouTube Music'}</strong>
            <small>{backendSession === 'expired' ? `${accountName ? `Last known: ${accountName}. ` : ''}Saved session has lapsed — press Disconnect, then use the one-click Connect button.` : (accountName ? `Connected as ${accountName}${accountHandle ? ` · ${accountHandle}` : ''}` : 'No account details available yet.')}</small>
          </div>
          <div class="account-actions">
            <button class="ghost" on:click={loadAccount} disabled={accountBusy}>{accountBusy ? 'Checking…' : 'Refresh details'}</button>
            <span class="badge" class:warn={backendSession === 'expired'}><i></i>{backendSession === 'expired' ? 'Session expired' : 'Connected'}</span>
          </div>
        </div>
        <div class="row sub">
          <div class="row-label"><strong>Export listening stats</strong><small>Download every recorded listen from the local SQLite database as JSON.</small></div>
          <button class="ghost" on:click={exportStats}>Export JSON</button>
        </div>
        <div class="row sub">
          <div class="row-label"><strong>YouTube account</strong><small>Disconnect returns to the Connect screen but keeps the saved Chrome sign-in. Use a different account clears that sign-in first, so Chrome asks which account to use on the next connect.</small></div>
          <div class="account-actions">
            <button class="ghost" on:click={onSwitchAccount}>Use a different account</button>
            <button class="ghost warn" on:click={onDisconnect}>Disconnect</button>
          </div>
        </div>
      </section>

      <!-- Phone Control -->
      <section class="group">
        <h3 class="group-title">Phone Control</h3>
        <div class="row sub">
          <div class="row-label"><strong>Pair a phone</strong><small>Scan the QR code once with the phone camera. The phone saves the pairing and reconnects by itself after that, even on mobile data. Lock now closes the link and unpairs every phone.</small></div>
        </div>
        <div class="row">
          <div class="row-label">
            <strong>{remoteEnabled ? 'Phone control is on' : 'Control from your phone'}</strong>
            <small>
              {#if remoteEnabled}
                {#if remoteSite}Open <code>{remoteSite}</code> on the phone — the link below pairs it in one tap and reconnects automatically after that.{:else if remoteError}{remoteError}{:else}Opening a private link…{/if}
              {:else}
                Off. Nothing is reachable from outside this computer until you enable it.
              {/if}
            </small>
          </div>
          <div class="account-actions">
            {#if remoteEnabled}
              <button class="ghost" on:click={pauseRemote} disabled={remoteBusy}>Pause</button>
              <button class="ghost warn" on:click={lockRemote} disabled={remoteBusy}>{remoteBusy ? 'Locking…' : 'Lock now'}</button>
            {:else}
              <button class="ghost" on:click={enableRemote} disabled={remoteBusy}>{remoteBusy ? 'Opening…' : 'Enable'}</button>
            {/if}
          </div>
        </div>
        {#if remoteEnabled}
          <div class="row sub remote-qr">
            <div class="row-label">
              <strong>Scan from inside the app</strong>
              <small>Open the app on the phone, tap Scan QR code, then point the camera here. One scan pairs the phone and saves it — after that it reconnects by itself.</small>
            </div>
            {#if remoteQr}<img src={remoteQr} alt="Pairing QR code" />{/if}
          </div>
          <div class="row sub">
            <div class="row-label">
              <strong class="remote-code">{remoteCode || '······'}</strong>
              <small>{remoteDevices} phone{remoteDevices === 1 ? '' : 's'} paired · {remoteLink ? 'link ready' : 'starting link'} · code stays valid until you press New code</small>
            </div>
            <div class="account-actions">
              <button class="ghost" on:click={newRemoteCode} disabled={remoteBusy}>New code</button>
              <button class="ghost" on:click={copyRemoteLink} disabled={!remoteUrl && !remoteLink}>Copy link</button>
            </div>
          </div>
        {/if}
      </section>
      {/if}

      <!-- Software Updates -->
      <section class="group">
        <h3 class="group-title">Software Updates</h3>
        <div class="row">
          <div class="row-label"><strong>Freebuff Desktop</strong><small>{#if updateResult?.updated}Updated to commit {updateResult.commit}. Reload to apply.{:else if updateResult && !updateResult.updated && updateResult.success}{updateResult.message}{:else if updateError}{updateError}{:else if updateSupported}Checks the local Git checkout (source install only).{/if}{#if packagedShell}This build installs updates by running a newer installer. Automatic updates are off.{/if}</small></div>
          {#if updateAvailable}
            <button class="ghost" on:click={installUpdate} disabled={updateInstalling}>{updateInstalling ? (updateProgress ? `Installing ${Math.round(updateProgress)}%` : 'Installing…') : 'Install update'}</button>
          {:else if updateResult?.updated}
            <button class="ghost" on:click={reloadAfterUpdate}>Reload to apply</button>
          {:else if !packagedShell}
            <button class="ghost" on:click={() => checkForUpdates()} disabled={updateChecking}>{updateChecking ? 'Checking…' : 'Check for updates'}</button>
          {/if}
        </div>
        {#if updateInstalling && updateContentLength}<div class="update-progress" aria-label="Update download progress"><i style={`width: ${updateProgress}%`}></i></div>{/if}
      </section>

      <!-- Advanced Diagnostics -->
      <section class="group">
        <h3 class="group-title">Advanced Diagnostics</h3>
        <div class="row">
          <div class="row-label"><strong>Backend</strong><small>Local Flask bridge · port {BACKEND_PORT}</small></div>
          <span class="badge" class:down={!backendOk}><i></i>{backendOk ? 'Online' : 'Offline'}</span>
        </div>
        <div class="row">
          <div class="row-label"><strong>Diagnostic report</strong><small>App, OS, yt-dlp version, cache state, phone link and the last 250 log lines. Tokens and cookies are removed.</small></div>
          <button class="ghost" on:click={copyDiagnostics} disabled={diagnosticBusy}>{diagnosticBusy ? 'Collecting…' : (diagnosticDone ? 'Copied ✓' : 'Copy report')}</button>
        </div>
        <div class="row">
          <div class="row-label"><strong>App version</strong><small>{APP_VERSION}</small></div>
          <span class="version">{APP_VERSION}</span>
        </div>
        <div class="row sub">
          <div class="row-label"><strong>Reset local data</strong><small>Clears stored settings and reloads. Your YouTube account is unaffected.</small></div>
          <button class="ghost danger" on:click={resetLocalData}>Reset</button>
        </div>
      </section>
    </div>
  </div>
</div>

<style>
  /* Settings — riddim desktop design system (OLED black, acid lime). */
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 90;
    display: grid;
    place-items: center;
    background: rgba(5, 5, 6, 0.78);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    animation: fadeIn 180ms ease;
  }
  @keyframes fadeIn { from { opacity: 0; } }

  .sheet {
    display: flex;
    width: min(760px, 94vw);
    max-height: min(86vh, 820px);
    flex-direction: column;
    overflow: hidden;
    border: 1px solid var(--line);
    border-radius: 22px;
    color: var(--text);
    background: var(--surface);
    box-shadow: 0 30px 80px rgba(0, 0, 0, 0.7);
    font-family: var(--font);
    animation: rise 220ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  @keyframes rise { from { opacity: 0; transform: translateY(14px) scale(0.98); } }

  .sheet-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 24px 28px 18px;
  }
  .sheet-head h2 {
    margin: 0;
    color: var(--text);
    font-size: 26px;
    font-weight: 700;
    letter-spacing: -0.03em;
    line-height: 1.1;
  }
  .eyebrow {
    margin: 0 0 6px;
    color: var(--dim);
    font: 600 11px var(--font);
    letter-spacing: 0.12em;
    text-transform: uppercase;
  }
  .close {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    flex: 0 0 auto;
    border: 1px solid var(--line);
    border-radius: 999px;
    color: var(--dim);
    background: rgba(255, 255, 255, 0.05);
    cursor: pointer;
    font-size: 18px;
    line-height: 1;
    transition: background var(--ease), color var(--ease);
  }
  .close:hover { color: var(--text); background: rgba(255, 255, 255, 0.1); }

  .scroll {
    overflow-y: auto;
    padding: 6px 28px 30px;
    scrollbar-width: thin;
    scrollbar-color: rgba(255, 255, 255, 0.16) transparent;
  }

  .group { padding: 22px 0 18px; border-bottom: 1px solid var(--line); }
  .group:last-of-type { border-bottom: 0; }
  .group-title {
    margin: 0 0 6px;
    color: var(--dim);
    font: 700 11px var(--font);
    letter-spacing: 0.12em;
    text-transform: uppercase;
  }

  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 22px;
    padding: 14px 2px;
  }
  /* Sub rows group under their parent without a hairline on every row. */
  .row.sub {
    margin: 2px 0;
    padding: 12px 14px;
    border-radius: 12px;
    background: rgba(255, 255, 255, 0.03);
  }
  .row.disabled { opacity: 0.45; pointer-events: none; }
  .row-label { min-width: 0; }
  .row-label strong { display: block; color: var(--text); font-size: 14px; font-weight: 600; letter-spacing: -0.01em; }
  .row-label small { display: block; margin-top: 4px; color: var(--dim); font-size: 12.5px; line-height: 1.5; }
  .row-label code {
    padding: 1px 6px;
    border-radius: 6px;
    color: var(--accent);
    background: var(--accent-soft);
    font-size: 11.5px;
  }

  /* Segmented control: solid white active pill, as on the phone. */
  .seg {
    display: flex;
    flex: 0 0 auto;
    gap: 4px;
    padding: 4px;
    border-radius: 999px;
    background: var(--surface-2);
  }
  .seg button {
    min-height: 34px;
    padding: 8px 16px;
    border: 0;
    border-radius: 999px;
    color: var(--dim);
    background: transparent;
    cursor: pointer;
    font: 600 13px var(--font);
    transition: color var(--ease), background var(--ease);
  }
  .seg button:hover { color: var(--text); }
  .seg button.active { color: #050506; background: #fff; }
  .shell-seg button { padding-inline: 12px; }

  .switch { position: relative; display: inline-flex; flex: 0 0 auto; align-items: center; cursor: pointer; }
  .switch input { position: absolute; opacity: 0; }
  .switch span { width: 44px; height: 26px; border-radius: 999px; background: rgba(255, 255, 255, 0.14); transition: background 200ms ease; }
  .switch span::after { content: ''; position: absolute; top: 4px; left: 4px; width: 18px; height: 18px; border-radius: 50%; background: #fff; transition: transform 200ms ease, background 200ms ease; }
  .switch input:checked + span { background: var(--accent); box-shadow: 0 0 18px rgba(184, 255, 44, 0.28); }
  .switch input:checked + span::after { transform: translateX(18px); background: #050506; }
  .switch input:focus-visible + span { outline: 2px solid var(--accent-line); outline-offset: 2px; }

  .slider { width: 190px; flex: 0 0 auto; accent-color: var(--accent); }

  .cache-vis { flex: 1; min-width: 0; max-width: 260px; }
  .cache-bar { height: 5px; overflow: hidden; border-radius: 99px; background: rgba(255, 255, 255, 0.12); }
  .cache-bar i {
    display: block;
    height: 100%;
    border-radius: 99px;
    background: var(--accent);
    box-shadow: 0 0 12px rgba(184, 255, 44, 0.4);
    transition: width 300ms ease;
  }
  .cache-copy { display: block; margin-top: 8px; color: var(--dim); font-size: 11.5px; }

  .limit-row { display: flex; flex: 0 0 auto; align-items: center; gap: 8px; }
  .limit-row input {
    width: 88px;
    padding: 9px 12px;
    border: 1px solid var(--line);
    border-radius: 999px;
    color: var(--text);
    background: var(--surface-2);
    font: 500 13px var(--font);
    outline: none;
  }
  .limit-row input:focus-visible { border-color: var(--accent-line); }
  .limit-row .unit { color: var(--dim); font-size: 12px; }

  .ghost {
    min-height: 38px;
    padding: 9px 16px;
    border: 1px solid var(--line);
    border-radius: 999px;
    color: var(--text);
    background: rgba(255, 255, 255, 0.05);
    cursor: pointer;
    font: 600 13px var(--font);
    white-space: nowrap;
    transition: color var(--ease), background var(--ease), border-color var(--ease);
  }
  .ghost:hover:not(:disabled) { color: var(--accent); border-color: var(--accent-line); background: var(--accent-soft); }
  .ghost:disabled { opacity: 0.5; cursor: default; }
  .ghost.warn { color: #f7b955; border-color: rgba(247, 185, 85, 0.28); background: rgba(247, 185, 85, 0.08); }
  .ghost.warn:hover:not(:disabled) { color: #ffd08a; background: rgba(247, 185, 85, 0.16); }
  .ghost.danger { color: #ff8b95; border-color: rgba(255, 90, 90, 0.28); background: rgba(255, 90, 90, 0.08); }
  .ghost.danger:hover:not(:disabled) { background: rgba(255, 90, 90, 0.16); }

  .account-row { align-items: flex-start; }
  .account-id { display: grid; grid-template-columns: 38px minmax(0, 1fr); column-gap: 12px; align-items: center; }
  .account-photo { grid-row: 1 / span 2; width: 38px; height: 38px; border-radius: 50%; object-fit: cover; background: var(--surface-2); }
  .account-photo.fallback { display: grid; place-items: center; color: var(--dim); font-size: 15px; }
  .account-actions { display: flex; flex: 0 0 auto; align-items: center; gap: 8px; }

  .badge {
    display: inline-flex;
    flex: 0 0 auto;
    align-items: center;
    gap: 7px;
    padding: 5px 12px;
    border-radius: 999px;
    color: var(--accent);
    background: var(--accent-soft);
    font: 600 12px var(--font);
  }
  .badge i { width: 7px; height: 7px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 9px rgba(184, 255, 44, 0.8); }
  .badge.warn { color: #f7b955; background: rgba(247, 185, 85, 0.12); }
  .badge.warn i { background: #f7b955; box-shadow: none; }
  .badge.down { color: #ff8b95; background: rgba(255, 90, 90, 0.12); }
  .badge.down i { background: #ff8b95; box-shadow: none; }

  .remote-code { display: block; font: 700 24px ui-monospace, SFMono-Regular, monospace; letter-spacing: 0.28em; color: var(--accent); }
  .remote-qr { align-items: flex-start; gap: 18px; }
  .remote-qr img { width: 168px; height: 168px; flex: 0 0 auto; padding: 8px; border-radius: 14px; background: #fff; }

  .version { flex: 0 0 auto; padding: 4px 10px; border-radius: 999px; color: var(--dim); background: rgba(255, 255, 255, 0.05); font: 500 11px ui-monospace, SFMono-Regular, monospace; }

  .update-progress { height: 5px; margin: 0 2px 2px; overflow: hidden; border-radius: 99px; background: rgba(255, 255, 255, 0.12); }
  .update-progress i { display: block; height: 100%; border-radius: inherit; background: var(--accent); transition: width 200ms ease; }

  @media (max-width: 620px) {
    .sheet { max-height: 92vh; border-radius: 18px; }
    .sheet-head { padding: 20px 20px 14px; }
    .scroll { padding: 4px 20px 24px; }
    .row { flex-wrap: wrap; gap: 12px; }
    .seg { width: 100%; }
    .seg button { flex: 1; }
    .slider { width: 100%; }
    .account-actions { flex-wrap: wrap; }
  }
</style>