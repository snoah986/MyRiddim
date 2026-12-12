<script>
  import WindowControls from '../components/WindowControls.svelte'
  import SearchSuggestions from '../components/SearchSuggestions.svelte'

  export let homeView = 'home'
  export let searchQuery = ''
  export let onSearchChanged = () => {}
  export let searchSuggestions = []
  export let searchSuggestionIndex = -1
  export let onSearchSuggestion = () => {}
  export let onViewChange = () => {}
  export let onCreatePlaylist = () => {}
  export let onOpenSmartCreator = () => {}
  export let onOpenSettings = () => {}
  export let playlists = []
  export let onOpenPlaylist = () => {}
  export let onOpenTheatre = () => {}

  const navItems = [
    ['home', 'Home'],
    ['recent', 'Recently played'],
    ['favorites', 'Favorites'],
    ['discover', 'Discover'],
    ['playlists', 'Library'],
    ['offline', 'Offline'],
    ['stats', 'Listening stats'],
    ['updates', 'Updates'],
  ]
</script>

<div class="shell sidebar-shell">
  <aside class="rail" aria-label="Primary navigation">
    <div class="brand"><span class="brand-mark">♫</span><span>myriddim</span></div>
    <nav class="nav-list" aria-label="Library">
      {#each navItems as item}
        <button class:active={homeView === item[0]} on:click={() => onViewChange(item[0])}>{item[1]}</button>
      {/each}
    </nav>
    <div class="rail-section">
      <div class="rail-section-head"><span>Pinned playlists</span><button on:click={onCreatePlaylist} aria-label="Create playlist">+</button></div>
      <div class="playlist-links">
        {#each playlists.slice(0, 8) as playlist (playlist.id)}
          <button on:click={() => onOpenPlaylist(playlist)} title={playlist.title}>{playlist.title}</button>
        {/each}
        {#if !playlists.length}<span class="muted">No playlists yet</span>{/if}
      </div>
    </div>
    <div class="rail-footer">
      <button class="dsp" on:click={onOpenSettings}><span class="dsp-dot"></span><span>Legion Go DSP</span><small>Settings</small></button>
    </div>
  </aside>
  <div class="shell-main">
    <header class="shell-topbar" data-tauri-drag-region>
      <label class="shell-search" style="-webkit-app-region: no-drag;"><span aria-hidden="true">⌕</span><input style="-webkit-app-region: no-drag;" class="global-search" value={searchQuery} on:input={onSearchChanged} placeholder="Search music" aria-label="Search your library" /><kbd>Ctrl K</kbd>{#if searchQuery.trim()}<SearchSuggestions items={searchSuggestions} activeIndex={searchSuggestionIndex} onSelect={onSearchSuggestion} />{/if}</label>
      <div class="shell-actions" style="-webkit-app-region: no-drag;"><button style="-webkit-app-region: no-drag;" on:click={onCreatePlaylist}>+ Playlist</button><button style="-webkit-app-region: no-drag;" on:click={onOpenSmartCreator}>Smart</button><button style="-webkit-app-region: no-drag;" class="settings" on:click={onOpenSettings} aria-label="Open settings">⚙</button><WindowControls /></div>
    </header>
    <main class="shell-content"><slot /></main>
  </div>
</div>

<style>
  .shell { display: flex; flex: 1 1 auto; min-height: 0; color: var(--text); background: var(--bg); font-family: var(--font); }
  .sidebar-shell { display: grid; grid-template-columns: 248px minmax(0, 1fr); }
  .rail {
    position: sticky;
    top: 0;
    display: flex;
    flex: 0 0 248px;
    height: 100%;
    box-sizing: border-box;
    flex-direction: column;
    padding: 22px 14px 16px;
    border-right: 1px solid var(--line);
    background: var(--bg);
  }
  .brand { display: flex; align-items: center; gap: 10px; padding: 2px 8px 26px; color: var(--text); font-size: 16px; font-weight: 700; letter-spacing: -0.03em; }
  .brand-mark { display: grid; place-items: center; width: 30px; height: 30px; border: 1px solid var(--accent-line); border-radius: 9px; color: var(--accent); background: var(--accent-soft); font-size: 14px; }

  .nav-list { display: flex; flex-direction: column; gap: 2px; }
  .nav-list button, .playlist-links button, .rail-section-head button, .dsp { border: 0; color: var(--dim); background: none; cursor: pointer; text-align: left; font: inherit; }
  .nav-list button { min-height: 42px; padding: 10px 12px; border-radius: 10px; color: var(--dim); font-size: 14px; font-weight: 500; letter-spacing: -0.01em; transition: color var(--ease), background var(--ease); }
  .nav-list button:hover { color: var(--text); background: rgba(255, 255, 255, 0.05); }
  .nav-list button.active { color: var(--accent); background: var(--accent-soft); box-shadow: none; }

  .rail-section { min-height: 0; margin-top: 26px; }
  .rail-section-head { display: flex; align-items: center; justify-content: space-between; padding: 0 10px 10px; color: var(--muted-2); font: 600 11px/1 var(--font); letter-spacing: 0.1em; text-transform: uppercase; }
  .rail-section-head button { width: 24px; height: 24px; border-radius: 8px; color: var(--dim); text-align: center; }
  .rail-section-head button:hover { color: var(--accent); background: var(--accent-soft); }
  .playlist-links { display: flex; max-height: 42vh; flex-direction: column; gap: 2px; overflow: auto; }
  .playlist-links button { overflow: hidden; padding: 9px 10px; border-radius: 8px; color: var(--dim); font-size: 13px; text-overflow: ellipsis; white-space: nowrap; }
  .playlist-links button:hover { color: var(--text); background: rgba(255, 255, 255, 0.05); }
  .muted { padding: 8px 10px; color: var(--muted-2); font-size: 13px; }

  .rail-footer { margin-top: auto; }
  .dsp { display: grid; grid-template-columns: 8px 1fr auto; align-items: center; gap: 8px; width: 100%; min-height: 46px; padding: 10px; border: 1px solid var(--line); border-radius: 14px; color: var(--text); background: rgba(255, 255, 255, 0.04); font-size: 12px; transition: background var(--ease), border-color var(--ease); }
  .dsp:hover { background: rgba(255, 255, 255, 0.07); border-color: var(--hairline-strong); }
  .dsp small { color: var(--dim); font-size: 11px; }
  .dsp-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 10px rgba(184, 255, 44, 0.7); }

  .shell-main { display: flex; flex: 1 1 auto; min-width: 0; min-height: 0; flex-direction: column; }
  .shell-topbar {
    position: sticky;
    top: 0;
    z-index: 20;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 18px;
    min-height: 72px;
    box-sizing: border-box;
    padding: 14px 28px;
    border-bottom: 1px solid var(--line);
    background: rgba(5, 5, 6, 0.86);
    backdrop-filter: blur(20px);
  }
  .shell-search {
    position: relative;
    display: flex;
    flex: 1 1 auto;
    align-items: center;
    gap: 10px;
    width: 100%;
    max-width: min(640px, 62vw);
    padding: 10px 14px;
    border: 1px solid var(--line);
    border-radius: 999px;
    color: var(--dim);
    background: rgba(255, 255, 255, 0.04);
    transition: background var(--ease), border-color var(--ease);
  }
  .shell-search:focus-within { border-color: var(--accent-line); background: rgba(255, 255, 255, 0.06); outline: none; }
  .shell-search input { width: 100%; min-width: 0; border: 0; outline: 0; color: var(--text); background: transparent; font: inherit; font-size: 14px; }
  .shell-search input::placeholder { color: var(--dim); }
  .shell-search kbd { padding: 2px 7px; border-radius: 6px; color: var(--dim); background: rgba(255, 255, 255, 0.06); font: 500 11px var(--font); white-space: nowrap; }
  .shell-actions { display: flex; align-items: center; gap: 6px; }
  .shell-actions button { min-height: 36px; padding: 9px 14px; border: 1px solid var(--line); border-radius: 999px; color: var(--text); background: rgba(255, 255, 255, 0.04); cursor: pointer; font: 500 13px var(--font); transition: color var(--ease), background var(--ease), border-color var(--ease); }
  .shell-actions button:hover { color: var(--accent); border-color: var(--accent-line); background: var(--accent-soft); }
  .shell-actions .settings { border: 0; padding: 8px; color: var(--dim); background: none; font-size: 15px; }
  .shell-content { flex: 1 1 auto; min-width: 0; min-height: 0; overflow-y: auto; scrollbar-gutter: stable; background: var(--bg); }

  @media (max-width: 900px) {
    .sidebar-shell { grid-template-columns: 76px minmax(0, 1fr); }
    .rail { padding: 18px 10px; }
    .brand { justify-content: center; padding-inline: 0; }
    .brand > span:last-child, .nav-list button, .rail-section, .rail-footer { font-size: 0; }
    .brand > span:last-child { display: none; }
    .nav-list button { height: 42px; padding: 0; text-align: center; }
    .nav-list button::first-letter { font-size: 1rem; }
    .shell-topbar { padding-inline: 20px; }
  }
  @media (max-width: 560px) {
    .sidebar-shell { display: block; padding-bottom: 70px; }
    .rail { position: fixed; inset: auto 0 0; z-index: 40; display: flex; height: 62px; flex-direction: row; align-items: center; justify-content: space-around; padding: 6px 8px; border-top: 1px solid var(--line); border-right: 0; }
    .brand, .rail-section, .rail-footer { display: none; }
    .nav-list { display: flex; width: 100%; flex-direction: row; justify-content: space-around; }
    .nav-list button { flex: 1; height: 48px; font-size: 0.58rem; }
    .nav-list button::after { content: attr(aria-label); }
    .shell-topbar { min-height: 62px; padding: 10px 14px; }
    .shell-search { width: 100%; max-width: none; }
    .shell-actions { display: none; }
  }
</style>
