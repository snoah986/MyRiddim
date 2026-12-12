<script>
  import { onMount, onDestroy } from 'svelte'
  import { apiFetch } from '../lib/api.js'
  import StatsView from '../pages/StatsView.svelte'
  import UpdatesView from '../pages/UpdatesView.svelte'
  import TrackCard from './TrackCard.svelte'
  import RecentlyPlayedView from '../pages/RecentlyPlayedView.svelte'
  import DiscoverView from '../pages/DiscoverView.svelte'
  import FavoritesView from '../pages/FavoritesView.svelte'
  import TrackContextMenu from './TrackContextMenu.svelte'
  import OfflineView from '../pages/OfflineView.svelte'
  import { createHoverPreview } from '../lib/preview_controller.js'

  export let embedded = false
  export let searchQuery = ''
  export let onSearchChanged = () => {}
  export let searchResults = []
  export let searching = false
  export let searchError = ''
  export let searchSource = 'youtube'
  export let onSourceChange = () => {}
  export let homeView = 'home'
  export let onViewChange = () => {}
  export let sessionState = 'ok'
  export let sessionBannerDismissed = false
  export let onReconnect = () => {}
  export let onDismissSession = () => {}
  export let libraryCached = false
  export let onDismissOffline = () => {}
  export let playlists = []
  export let playlistsError = ''
  export let playlistsLoaded = false
  export let onRetryPlaylists = () => {}
  export let onOpenPlaylist = () => {}
  export let onCreatePlaylist = () => {}
  export let onOpenSmartCreator = () => {}
  export let onOpenSettings = () => {}
  export let smartPlaylists = []
  export let smartPlaylistsLoading = false
  export let smartPlaylistsError = ''
  export let onRefreshSmart = () => {}
  export let onOpenSmartPlaylist = () => {}
  export let stats = { month: '', totalMinutes: 0, monthly: [], heavyRotation: [] }
  export let quickPicks = []
  export let discoverTracks = []
  export let discoverLoading = false
  export let smartMix = []
  export let recommendations = []
  export let currentTrack = null
  export let currentTime = 0
  export let duration = 0
  export let isPlaying = false
  export let volume = 1
  export let loading = false
  export let upNext = []
  export let history = []
  export let persistentHistory = []
  export let recommendationLoading = false
  export let likedTracks = []
  export let likedLoading = false
  export let likedError = ''
  export let onRetryLiked = () => {}
  export let onPlayQueue = () => {}
  export let onPlayTracks = () => {}
  export let onSaveStatsPlaylist = async () => {}
  export let onPlayNext = () => {}
  export let onAddToQueue = () => {}
  export let onAddToPlaylist = () => {}
  export let onStartMix = () => {}
  export let onOpenBrowse = () => {}
  export let onArtworkLoad = () => {}
  export let moods = []
  export let activeMood = null
  export let moodPlaylists = []
  export let moodLoading = false
  export let onOpenMood = () => {}
  export let onOpenMoodPlaylist = () => {}
  export let favoriteArtists = []
  export let mixerArtists = []
  export let rotationTracks = []
  export let recentPlaylists = []
  export let ytmShelves = []
  export let ytmFeedLoading = false
  export let onRetryYtmFeed = () => {}
  export let onOpenArtistEntity = () => {}
  export let onOpenAlbumEntity = () => {}
  export let onOpenRecentPlaylist = () => {}
  export let onCompileArtistMix = () => {}
  export let onToggle = () => {}
  export let onOpenQueue = () => {}
  export let onOpenTheatre = () => {}

  const clean = value => String(value ?? '').replace(/[\\\n\r\t]+/g, ' ').replace(/\s+/g, ' ').trim()
  const key = item => item?.videoId || item?.id || item?.browseId || item?.title
  const trackTitle = item => clean(item?.title || item?.name) || 'Untitled track'
  const trackArtist = item => clean(item?.artist || item?.artists?.[0]?.name || item?.artists?.[0]) || 'Various Artists'
  const trackDuration = value => {
    if (typeof value === 'string' && value.includes(':')) return value
    const seconds = Number(value)
    if (!Number.isFinite(seconds) || seconds <= 0) return ''
    return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`
  }
  const playedAt = item => item?.playedAt || item?.played_at || item?.lastPlayed || item?.last_played || item?.timestamp
  function relativeTime(item) {
    const date = playedAt(item) ? new Date(typeof playedAt(item) === 'number' ? playedAt(item) * 1000 : playedAt(item)).getTime() : NaN
    if (!Number.isFinite(date)) return `${Number(item?.plays || item?.count || 0)} plays`
    const minutes = Math.max(0, Math.floor((Date.now() - date) / 60000))
    if (minutes < 1) return 'now'
    if (minutes < 60) return `${minutes}m ago`
    if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`
    return `${Math.floor(minutes / 1440)}d ago`
  }

  $: songs = searchResults.filter(item => item.type === 'song')
  $: artists = searchResults.filter(item => item.type === 'artist')
  $: albums = searchResults.filter(item => item.type === 'album')
  $: playlistsFound = searchResults.filter(item => item.type === 'playlist')
  $: topResult = searchResults[0]

  const genres = ['All', 'UK Real Rap', 'UK Drill', 'US Trap', 'Melodic Drill', 'Pluggnb', 'Afroswing', 'R&B', 'Wave']
  // Library filter chips, same set and shape as the phone library.
  const libraryFilters = ['All', 'Playlists', 'Albums', 'Downloaded', 'Recaps']
  let libraryFilter = 'All'
  let libraryMenu = null
  function toggleLibraryMenu(event, id) {
    event.stopPropagation()
    event.preventDefault()
    libraryMenu = libraryMenu === id ? null : id
  }
  $: albumRows = (() => {
    const seen = new Map()
    for (const item of [...likedTracks, ...baseTracks]) {
      const name = clean(item?.album)
      if (!name || seen.has(name)) continue
      seen.set(name, { id: item?.albumId || null, name, artist: trackArtist(item), thumbnail: item?.thumbnail || '' })
    }
    return [...seen.values()].slice(0, 40)
  })()
  let activeGenre = 'All'
  let genreTracks = []
  let genreLoading = false
  let shelves = []
  let shelfPage = 0
  let shelvesLoading = false
  let homeScroll
  let likedIds = new Set()
  let menuTrack = null
  let menuType = 'track'
  let menuX = 0
  let menuY = 0

  $: jumpBack = (history.length ? history : persistentHistory).slice(-8).reverse()
  $: baseTracks = activeGenre === 'All' ? (quickPicks.length ? quickPicks : rotationTracks) : genreTracks
  $: shelfItems = shelves.flatMap(shelf => shelf.items || [])
  $: if (likedTracks?.length) likedIds = new Set(likedTracks.map(key).filter(Boolean))

  async function loadGenre(genre) {
    activeGenre = genre
    genreLoading = true
    try {
      const response = await apiFetch(`/api/home/recommendations?genre=${encodeURIComponent(genre)}`)
      const data = await response.json()
      genreTracks = response.ok ? (data.tracks || []) : []
    } catch { genreTracks = [] }
    finally { genreLoading = false }
  }

  async function loadShelves(page = 0) {
    if (shelvesLoading) return
    shelvesLoading = true
    try {
      const response = await apiFetch(`/api/home/shelves?page=${page}`)
      const data = await response.json()
      if (response.ok && Array.isArray(data.shelves)) {
        shelves = page === 0 ? data.shelves : [...shelves, ...data.shelves]
        shelfPage = page
      }
    } catch { /* the home feed remains useful from local shelves */ }
    finally { shelvesLoading = false }
  }

  function onHomeScroll(event) {
    const element = event.currentTarget
    if (element.scrollTop + element.clientHeight >= element.scrollHeight - 420) loadShelves(shelfPage + 1)
  }

  function onShelfScroll(event) {
    const element = event.currentTarget
    if (element.scrollLeft + element.clientWidth >= element.scrollWidth - 400) loadShelves(shelfPage + 1)
  }

  function scrollShelf(node, direction) {
    node?.scrollBy({ left: direction * node.clientWidth * .75, behavior: 'smooth' })
  }

  function play(track, index = 0, list = [track]) {
    if (track) onPlayQueue(list, index)
  }

  function context(event, track) {
    event.preventDefault()
    event.stopPropagation()
    menuTrack = track
    menuType = track?.type || 'track'
    menuX = event.clientX
    menuY = event.clientY
  }

  function openSearch(item) {
    if (item.type === 'song') play(item)
    else if (item.type === 'artist') onOpenArtistEntity(item.id, item.title)
    else if (item.type === 'album') onOpenAlbumEntity(item.id, item.title, item.artist)
    else if (item.type === 'playlist') onOpenPlaylist({ id: item.id, title: item.title })
    else onOpenBrowse(item)
  }

  function openFeedItem(shelf, item) {
    if (!item) return
    if (item.videoId) {
      const list = (shelf?.items || []).filter(entry => entry.videoId)
      const index = Math.max(0, list.findIndex(entry => entry.videoId === item.videoId))
      play(item, index, list)
      return
    }
    if (item.type === 'artist') onOpenArtistEntity(item.id, item.title)
    else if (item.type === 'album') onOpenAlbumEntity(item.id, item.title, item.subtitle)
    else if (item.type === 'playlist') onOpenPlaylist({ id: item.id, title: item.title })
    else onOpenRecentPlaylist(item)
  }

  function openArtist(item) {
    onOpenArtistEntity(item?.artistId || item?.artists?.[0]?.id || null, trackArtist(item))
  }

  function openMenuArtist(item) {
    if (item?.type === 'artist') onOpenArtistEntity(item.id, item.title || item.name)
    else openArtist(item)
  }

  function openMenuAlbum(item) {
    onOpenAlbumEntity(item?.albumId || item?.id || null, item?.title || item?.album || '', trackArtist(item))
  }

  function favoriteFromMenu(item) {
    const event = { stopPropagation() {} }
    toggleLike(event, item)
  }

  async function toggleLike(event, item) {
    event.stopPropagation()
    const id = key(item)
    if (!id) return
    const wasLiked = likedIds.has(id)
    const next = new Set(likedIds)
    if (wasLiked) next.delete(id)
    else next.add(id)
    likedIds = next
    try {
      const response = await apiFetch('/api/library/toggle-favorite', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ item }) })
      if (!response.ok) throw Error()
    } catch {
      const rollback = new Set(likedIds)
      if (wasLiked) rollback.add(id)
      else rollback.delete(id)
      likedIds = rollback
    }
  }  const previewController = createHoverPreview({ fetcher: apiFetch, isPlaying: () => isPlaying })

  function isTrack(item) {
    return !item?.type || item.type === 'song' || Boolean(item?.videoId)
  }

  function startPreview(item, node) {
    previewController.start(item, node)
  }

  function resetPreview() {
    previewController.stop()
  }


  function handleKeydown(event) {
    if (event.key === 'Escape') { menuTrack = null; libraryMenu = null }
  }

  function handleWindowScroll() {
    if (menuTrack) menuTrack = null
    if (libraryMenu) libraryMenu = null
  }

  onMount(() => {
    likedIds = new Set((likedTracks || []).map(key).filter(Boolean))
    if (homeView === 'home') loadShelves(0)
    if (homeView === 'home' && activeGenre !== 'All') loadGenre(activeGenre)
    window.addEventListener('keydown', handleKeydown)
    window.addEventListener('scroll', handleWindowScroll, { passive: true })
  })

  onDestroy(() => {
    previewController.destroy()
    window.removeEventListener('keydown', handleKeydown)
    window.removeEventListener('scroll', handleWindowScroll)
  })
</script>

<div class="home-view" on:scroll={onHomeScroll} bind:this={homeScroll}>
  {#if sessionState === 'expired' && !sessionBannerDismissed}<div class="notice" role="alert"><span>Your YouTube Music session has expired — reconnect with the Chrome sign-in (Settings → Account &amp; Session).</span><button on:click={onReconnect}>Reconnect</button><button class="close" on:click={onDismissSession} aria-label="Dismiss">×</button></div>{/if}
  {#if libraryCached}<div class="notice" role="status"><span>Showing your cached library.</span><button class="close" on:click={onDismissOffline} aria-label="Dismiss">×</button></div>{/if}

  {#if searchQuery.trim()}
    <section class="search-page" aria-label="Search results" aria-busy={searching}>
      <div class="source-switch" role="group" aria-label="Search source"><button class:active={searchSource !== 'soundcloud'} on:click={() => onSourceChange('youtube')}>YouTube</button><button class:active={searchSource === 'soundcloud'} on:click={() => onSourceChange('soundcloud')}>SoundCloud</button></div>
      <header class="search-head"><div><p class="eyebrow">SEARCH</p><h1>{clean(searchQuery)}</h1></div>{#if searching}<span class="searching">Searching…</span>{/if}</header>
      {#if searchError}<p class="error" role="alert">{searchError}</p>{/if}
      {#if searching && !searchResults.length}<p class="empty">Searching…</p>{:else if !searchResults.length && searchSource === 'soundcloud' && !searchError}<p class="empty sc-empty">SoundCloud is not set up on this computer. Add it in Settings, or switch the source back to YouTube.</p>{:else if !searchResults.length}<p class="empty">No results</p>{:else}
        <section class="search-group"><h2>Top Result</h2><button class="top-result" on:click={() => openSearch(topResult)}><span class="search-image">{#if topResult.thumbnail}<img src={topResult.thumbnail} referrerpolicy="no-referrer" alt="" />{:else}♫{/if}</span><span><strong>{clean(topResult.title)}</strong><small>{clean(topResult.type || 'Result')} {topResult.artist ? `· ${clean(topResult.artist)}` : ''}</small></span><b>Open</b></button></section>
        {#if songs.length}<section class="search-group"><h2>Songs <small>{songs.length}</small></h2><div class="search-list">{#each songs as item, index (`${key(item) || 'item'}-${index}`)}<div class="search-row" class:unavailable={item.stream === 'none'}><button class="search-main" on:click={() => play(item)} on:contextmenu={(event) => context(event, item)}><span class="search-image small">{#if item.thumbnail}<img src={item.thumbnail} referrerpolicy="no-referrer" alt="" />{:else}♫{/if}</span><span><strong>{clean(item.title)}<em class="src-tag">{item.source === 'soundcloud' ? 'SC' : 'YT'}</em></strong><small>{#if item.stream === 'preview'}<em class="stream-flag">30s preview</em>{:else if item.stream === 'none'}<em class="stream-flag off">not available</em>{/if}{#if item.artist}<span class="entity" on:click|stopPropagation={() => onOpenArtistEntity(item.artistId || null, item.artist)}>{clean(item.artist)}</span>{/if}{#if item.album}<span class="muted"> · </span><span class="entity" on:click|stopPropagation={() => onOpenAlbumEntity(item.albumId || null, item.album, item.artist)}>{clean(item.album)}</span>{/if}</small></span><time>{clean(item.duration)}</time></button><TrackContextMenu track={item} onPlayNext={onPlayNext} onAddToQueue={onAddToQueue} onAddToPlaylist={onAddToPlaylist} onStartMix={onStartMix} /></div>{/each}</div></section>{/if}
        {#if artists.length}<section class="search-group"><h2>Artists <small>{artists.length}</small></h2><div class="entity-grid">{#each artists as item, index (`${key(item) || 'item'}-${index}`)}<button class="entity-card artist-card" on:click={() => onOpenArtistEntity(item.id, item.title)}><span class="artist-image">{#if item.thumbnail}<img src={item.thumbnail} referrerpolicy="no-referrer" alt="" />{:else}♩{/if}</span><strong>{clean(item.title)}</strong><small>Artist</small></button>{/each}</div></section>{/if}
        {#if albums.length}<section class="search-group"><h2>Albums <small>{albums.length}</small></h2><div class="entity-grid">{#each albums as item, index (`${key(item) || 'item'}-${index}`)}<button class="entity-card" on:click={() => onOpenAlbumEntity(item.id, item.title, item.artist)}><span class="search-image">{#if item.thumbnail}<img src={item.thumbnail} referrerpolicy="no-referrer" alt="" />{:else}♫{/if}</span><strong>{clean(item.title)}</strong><small>{clean(item.artist || 'Album')}</small></button>{/each}</div></section>{/if}
        {#if playlistsFound.length}<section class="search-group"><h2>Playlists <small>{playlistsFound.length}</small></h2><div class="entity-grid">{#each playlistsFound as item, index (`${key(item) || 'item'}-${index}`)}<button class="entity-card" on:click={() => onOpenPlaylist({ id: item.id, title: item.title })}><span class="search-image">{#if item.thumbnail}<img src={item.thumbnail} referrerpolicy="no-referrer" alt="" />{:else}♫{/if}</span><strong>{clean(item.title)}</strong><small>Playlist</small></button>{/each}</div></section>{/if}
      {/if}
    </section>
  {:else if homeView === 'home'}
    <section class="home-feed" aria-label="Home feed">
      <section class="slim-hero" class:collapsed={!currentTrack} aria-label="Now playing">
        {#if currentTrack}<span class="hero-art">{#if currentTrack.thumbnail}<img src={currentTrack.thumbnail} alt="" />{:else}♫{/if}</span><span class="hero-copy"><strong>{trackTitle(currentTrack)}</strong><button on:click|stopPropagation={() => openArtist(currentTrack)}>{trackArtist(currentTrack)}</button><span class="hero-progress"><i style={`width:${duration ? Math.min(100, currentTime / duration * 100) : 0}%`}></i></span><small>{trackDuration(currentTime)} / {trackDuration(duration)}</small></span><button class="hero-icon" on:click={onToggle} aria-label={isPlaying ? 'Pause' : 'Play'}>{isPlaying ? 'Ⅱ' : '▶'}</button><button class="hero-icon" on:click={() => onPlayQueue(upNext, 0)} disabled={!upNext.length} aria-label="Skip to next">▶|</button><button class="hero-icon heart" on:click={(event) => toggleLike(event, currentTrack)} aria-label="Like current track">{likedIds.has(key(currentTrack)) ? '♥' : '♡'}</button>{/if}
      </section>
      <nav class="genre-strip" aria-label="Genres">{#each genres as genre}<button class:active={activeGenre === genre} on:click={() => genre === 'All' ? activeGenre = 'All' : loadGenre(genre)}>{genre}</button>{/each}</nav>
      {#if ytmShelves.length || ytmFeedLoading}
        <section class="ytm-home" aria-label="Your YouTube home">
          <header class="ytm-head"><h2>Your YouTube home</h2><div><span>{ytmFeedLoading ? 'Refreshing…' : `${ytmShelves.length} shelves`}</span><button class="ytm-refresh" on:click={() => onRetryYtmFeed(true)} disabled={ytmFeedLoading} aria-label="Refresh YouTube home">↻</button></div></header>
          {#each ytmShelves as shelf, shelfIndex (`${shelf.id || shelf.title}-${shelfIndex}`)}
            <section class="ytm-shelf">
              <header><h3>{clean(shelf.title)}</h3>{#if shelf.strapline}<span>{clean(shelf.strapline)}</span>{/if}</header>
              <div class="shelf-row">
                {#each shelf.items || [] as item, index (`${item.id || item.title}-${index}`)}
                  <article class="media-card" role="button" tabindex="0" on:click={() => openFeedItem(shelf, item)} on:keydown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openFeedItem(shelf, item) } }} on:contextmenu={(event) => item.videoId && context(event, item)}>
                    <div class:circle-frame={item.type === 'artist'} class="media-frame square">
                      <span class="badge">{(item.type || 'track').toUpperCase()}</span>
                      {#if item.thumbnail}<img src={item.thumbnail} alt="" referrerpolicy="no-referrer" loading="lazy" />{:else}<span>♫</span>{/if}
                    </div>
                    <strong>{clean(item.title)}</strong>
                    <small>{clean(item.subtitle || item.artist || '')}</small>
                  </article>
                {/each}
              </div>
            </section>
          {/each}
        </section>
      {/if}
      <section class="home-section jump-back"><header><h2>Jump Back In</h2><span>{jumpBack.length} recent</span></header><div class="compact-row">{#each jumpBack as item, index (`${key(item) || 'item'}-${index}`)}<article class="compact-card" on:click={() => play(item)} role="button" tabindex="0" on:contextmenu={(event) => context(event, item)}><div class="media-frame">{#if item.thumbnail}<img src={item.thumbnail} alt="" />{:else}♫{/if}<button class="heart-button" on:click={(event) => toggleLike(event, item)} aria-label="Like {trackTitle(item)}">{likedIds.has(key(item)) ? '♥' : '♡'}</button></div><strong>{trackTitle(item)}</strong><small>{relativeTime(item)}</small></article>{/each}</div></section>
      {#if baseTracks.length}<section class="home-section"><header><h2>{activeGenre === 'All' ? 'Quick Picks' : activeGenre}</h2><span>{baseTracks.length} tracks</span></header><div class="shelf-row">{#each baseTracks as item, index (`${key(item) || 'item'}-${index}`)}<article class="media-card track-geometry" on:mouseenter={(event) => startPreview(item, event.currentTarget)} on:mouseleave={resetPreview} on:click={() => play(item, index, baseTracks)} on:contextmenu={(event) => context(event, item)} role="button" tabindex="0"><div class="media-frame widescreen"><span class="badge">TRACK</span>{#if item.thumbnail}<img src={item.thumbnail} alt="" />{:else}♫{/if}<button class="heart-button" on:click={(event) => toggleLike(event, item)} aria-label="Like {trackTitle(item)}">{likedIds.has(key(item)) ? '♥' : '♡'}</button><button class="avatar-badge" on:click|stopPropagation={() => openArtist(item)} aria-label="Open {trackArtist(item)}">{trackArtist(item).slice(0, 1).toUpperCase()}</button></div><strong>{trackTitle(item)}</strong><button class="artist-link" on:click|stopPropagation={() => openArtist(item)}>{trackArtist(item)}</button>{#if trackDuration(item.duration)}<time>{trackDuration(item.duration)}</time>{/if}</article>{/each}</div></section>{/if}
      {#each shelves as shelf, shelfIndex (shelf.id || shelf.title || `shelf-${shelfIndex}`)}<section class="home-section shelf-block"><header><h2>{clean(shelf.title)}</h2><div><span>{(shelf.items || []).length} items</span><button aria-label="Scroll shelf left" on:click={(event) => scrollShelf(event.currentTarget.closest('.home-section').querySelector('.shelf-row'), -1)}>‹</button><button aria-label="Scroll shelf right" on:click={(event) => scrollShelf(event.currentTarget.closest('.home-section').querySelector('.shelf-row'), 1)}>›</button></div></header><div class="shelf-row" on:scroll={onShelfScroll}>{#each shelf.items || [] as item, index (`${key(item) || 'item'}-${index}`)}<article class="media-card" class:artist-geometry={item.type === 'artist'} on:mouseenter={(event) => isTrack(item) && startPreview(item, event.currentTarget)} on:mouseleave={resetPreview} on:click={() => item.type === 'album' ? onOpenAlbumEntity(item.id, item.title, item.artist) : item.type === 'artist' ? onOpenArtistEntity(item.id, item.title) : play(item)} role="button" tabindex="0"><div class:circle-frame={item.type === 'artist'} class="media-frame square"><span class="badge">{item.type === 'artist' ? 'ARTIST' : item.type === 'album' ? 'ALBUM' : 'TRACK'}</span>{#if item.thumbnail}<img src={item.thumbnail} alt="" />{:else}<span>{item.type === 'artist' ? '♩' : '♫'}</span>{/if}<button class="heart-button" on:click={(event) => toggleLike(event, item)} aria-label="Like {clean(item.title)}">{likedIds.has(key(item)) ? '♥' : '♡'}</button></div><strong>{clean(item.title)}</strong><small>{clean(item.subtitle || item.artist || item.year || '')}</small></article>{/each}</div></section>{/each}
      {#if !baseTracks.length && !shelvesLoading}<p class="empty">No recommendations yet</p>{/if}
      {#if shelvesLoading}<p class="feed-loading">Loading more shelves…</p>{/if}
    </section>
  {:else if homeView === 'recent'}
    <RecentlyPlayedView history={history} persistentHistory={persistentHistory} stats={stats} heavyRotation={stats.heavyRotation || rotationTracks} favoriteArtists={favoriteArtists} onPlay={(track) => play(track)} onOpenArtist={onOpenArtistEntity} onOpenAlbum={onOpenAlbumEntity} onAddToQueue={onAddToQueue} />
  {:else if homeView === 'discover'}
    <DiscoverView tracks={[...discoverTracks, ...quickPicks, ...smartMix]} favoriteArtists={favoriteArtists} mixerArtists={mixerArtists} history={history} persistentHistory={persistentHistory} stats={stats} loading={discoverLoading} onCompileMix={onCompileArtistMix} onPlay={(track) => play(track)} onOpenArtist={onOpenArtistEntity} onOpenAlbum={onOpenAlbumEntity} onAddToQueue={onAddToQueue} />
  {:else if homeView === 'stats'}
    <StatsView onPlayTrack={(track) => play(track)} onPlayTracks={onPlayTracks} onSavePlaylist={onSaveStatsPlaylist} onStartMix={onStartMix} />
  {:else if homeView === 'updates'}
    <UpdatesView />
  {:else if homeView === 'playlists'}
    <section class="playlists-section library" aria-label="Library">
      <header class="section-head">
        <div>
          <p class="eyebrow">Your collection</p>
          <h1>Library</h1>
        </div>
        <div class="section-actions">
          <button on:click={() => onCreatePlaylist()}>＋ New playlist</button>
          <button on:click={() => onOpenSmartCreator()}>Smart</button>
        </div>
      </header>
      <div class="lib-chips" role="tablist" aria-label="Library filters">
        {#each libraryFilters as filter}
          <button class="lib-chip" class:active={libraryFilter === filter} role="tab" aria-selected={libraryFilter === filter} on:click={() => { libraryFilter = filter; libraryMenu = null }}>{filter}</button>
        {/each}
      </div>
      {#if libraryFilter === 'Downloaded'}
        <OfflineView embedded likedTracks={likedTracks} history={history} currentTrack={currentTrack} isPlaying={isPlaying} onPlay={(tracks, index) => onPlayQueue(tracks, index)} onPlayNext={onPlayNext} onAddToQueue={onAddToQueue} />
      {:else}
        {#if libraryFilter === 'Albums'}
          {#if albumRows.length}
            <h2 class="pl-sub">Albums <small>{albumRows.length}</small></h2>
            <div class="lib-rows">
              {#each albumRows as album (`${album.name}-${album.id || ''}`)}
                <div class="lib-row">
                  <button class="lib-tap" on:click={() => onOpenAlbumEntity(album.id, album.name, album.artist)}>
                    <span class="lib-art">{#if album.thumbnail}<img src={album.thumbnail} alt="" referrerpolicy="no-referrer" />{:else}♫{/if}</span>
                    <span class="lib-copy"><strong>{album.name}</strong><small>{album.artist}</small></span>
                  </button>
                  <button class="lib-more" aria-label="More options for {album.name}" aria-expanded={libraryMenu === `al-${album.name}`} on:click={(event) => toggleLibraryMenu(event, `al-${album.name}`)}>···</button>
                  {#if libraryMenu === `al-${album.name}`}<div class="lib-menu" role="menu"><button role="menuitem" on:click={() => { libraryMenu = null; onOpenAlbumEntity(album.id, album.name, album.artist) }}>Open album</button></div>{/if}
                </div>
              {/each}
            </div>
          {:else}
            <p class="pl-notice">No albums yet. Albums appear here from the tracks you like and play.</p>
          {/if}
        {:else}
          {#if playlistsError}<p class="pl-notice">{playlistsError} {#if onRetryPlaylists}<button on:click={onRetryPlaylists}>Retry</button>{/if}</p>{/if}
          {#if !playlistsLoaded}
            <p class="pl-notice">Loading playlists…</p>
          {:else if !playlists.length && !smartPlaylists.length}
            <p class="pl-notice">No playlists yet. Create one to get started.</p>
          {/if}
          {#if playlists.length && libraryFilter !== 'Recaps'}
            <h2 class="pl-sub">Playlists <small>{playlists.length}</small></h2>
            <div class="lib-rows">
              {#each playlists as playlist (playlist.id)}
                <div class="lib-row">
                  <button class="lib-tap" on:click={() => onOpenPlaylist(playlist)} title={playlist.title}>
                    <span class="lib-art">{#if playlist.thumbnail}<img src={playlist.thumbnail} alt="" referrerpolicy="no-referrer" />{:else}♫{/if}</span>
                    <span class="lib-copy"><strong>{clean(playlist.title)}</strong><small>{(playlist.count ?? (playlist.tracks?.length ?? 0))} tracks</small></span>
                  </button>
                  <button class="lib-more" aria-label="More options for {clean(playlist.title)}" aria-expanded={libraryMenu === `pl-${playlist.id}`} on:click={(event) => toggleLibraryMenu(event, `pl-${playlist.id}`)}>···</button>
                  {#if libraryMenu === `pl-${playlist.id}`}<div class="lib-menu" role="menu"><button role="menuitem" on:click={() => { libraryMenu = null; onOpenPlaylist(playlist) }}>Open playlist</button></div>{/if}
                </div>
              {/each}
            </div>
          {/if}
          {#if smartPlaylistsLoading}<p class="pl-notice">Loading smart playlists…</p>{:else if smartPlaylistsError}<p class="pl-notice">{smartPlaylistsError} <button on:click={onRefreshSmart}>Refresh</button></p>{:else if smartPlaylists.length}
            <h2 class="pl-sub">Recaps <small>{smartPlaylists.length}</small></h2>
            <div class="lib-rows">
              {#each smartPlaylists as playlist, index (playlist.id || `smart-${index}`)}
                <div class="lib-row">
                  <button class="lib-tap" on:click={() => onOpenSmartPlaylist(playlist)} title={playlist.title}>
                    <span class="lib-art smart-art">✦</span>
                    <span class="lib-copy"><strong>{clean(playlist.title)}</strong><small>{clean(playlist.subtitle || 'Rules-based')} · auto-updating</small></span>
                  </button>
                  <button class="lib-more" aria-label="More options for {clean(playlist.title)}" aria-expanded={libraryMenu === `sm-${playlist.id || index}`} on:click={(event) => toggleLibraryMenu(event, `sm-${playlist.id || index}`)}>···</button>
                  {#if libraryMenu === `sm-${playlist.id || index}`}<div class="lib-menu" role="menu"><button role="menuitem" on:click={() => { libraryMenu = null; onOpenSmartPlaylist(playlist) }}>Play recap</button></div>{/if}
                </div>
              {/each}
            </div>
          {/if}
        {/if}
      {/if}
    </section>
  {:else if homeView === 'offline'}
    <OfflineView likedTracks={likedTracks} history={history} currentTrack={currentTrack} isPlaying={isPlaying} onPlay={(tracks, index) => onPlayQueue(tracks, index)} onPlayNext={onPlayNext} onAddToQueue={onAddToQueue} />
  {:else if homeView === 'favorites'}
    <FavoritesView tracks={likedTracks} loading={likedLoading} error={likedError} onRetry={onRetryLiked} onPlay={onPlayQueue} onOpenArtist={onOpenArtistEntity} onOpenAlbum={onOpenAlbumEntity} onAddToQueue={onAddToQueue} />
  {/if}

  {#if menuTrack}<TrackContextMenu track={menuTrack} entityType={menuType} positioned x={menuX} y={menuY} autoOpen onPlayNext={menuType === 'artist' ? onOpenArtistEntity : onPlayNext} onAddToQueue={onAddToQueue} onAddToPlaylist={onAddToPlaylist} onStartMix={onStartMix} onOpenArtist={openMenuArtist} onOpenAlbum={openMenuAlbum} onFavorite={favoriteFromMenu} />{/if}
</div>

<style>
  .home-view{height:100%;min-height:0;box-sizing:border-box;overflow:auto;background:#000;color:#ffffff;font-family:var(--font)}.notice{display:flex;align-items:center;gap:10px;margin:0 24px 10px;padding:8px 10px;border-bottom:1px solid rgba(255,255,255,.07);color:#8e8e93;font-size:.7rem}.notice button{border:1px solid rgba(255,255,255,.13);border-radius:6px;padding:5px 8px;color:#ffffff;background:#08080a;cursor:pointer;font-size:.64rem}.notice .close{margin-left:auto;border:0;background:transparent;font-size:1rem}.home-feed{padding:14px clamp(14px,3vw,42px) 72px}.slim-hero{display:flex;align-items:center;gap:10px;max-height:72px;min-height:72px;overflow:hidden;border-bottom:1px solid #ffffff12;transition:max-height .25s ease,min-height .25s ease,opacity .25s ease}.slim-hero.collapsed{min-height:0;max-height:0;opacity:0;border:0}.hero-art{width:56px;height:56px;flex:0 0 auto;overflow:hidden;border-radius:8px;background:#111113}.hero-art img{width:100%;height:100%;object-fit:cover}.hero-copy{display:grid;min-width:0;flex:1;grid-template-columns:minmax(0,1fr) auto;gap:2px 8px}.hero-copy strong,.hero-copy button{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.hero-copy button{width:max-content;max-width:100%;border:0;padding:0;color:#8e8e93;background:transparent;cursor:pointer;font:inherit;font-size:.72rem}.hero-copy button:hover{text-decoration:underline;color:#fff}.hero-progress{grid-column:1/2;height:2px;background:#27272a}.hero-progress i{display:block;height:100%;background:#fff}.hero-copy small{grid-column:2/3;grid-row:2;color:#6a6a70;font:500 .58rem ui-monospace,monospace}.hero-icon{width:30px;height:30px;border:1px solid #ffffff1a;border-radius:50%;color:#ffffff;background:#ffffff08;cursor:pointer}.hero-icon:hover{background:#fff;color:#000}.hero-icon:disabled{opacity:.3}.genre-strip{display:flex;gap:7px;overflow-x:auto;padding:12px 0;scrollbar-width:none}.genre-strip::-webkit-scrollbar,.shelf-row::-webkit-scrollbar,.compact-row::-webkit-scrollbar{display:none}.genre-strip button{flex:0 0 auto;padding:7px 12px;border:1px solid transparent;border-radius:999px;color:#8e8e93;background:#ffffff08;cursor:pointer;font-size:.68rem}.genre-strip button:hover{color:#fff}.genre-strip button.active{color:#000;background:#fff}.home-section{margin:14px 0 26px}.home-section header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:9px}.home-section h2{margin:0;font-size:.92rem;letter-spacing:-.02em}.home-section header span{color:#6a6a70;font:500 .6rem ui-monospace,monospace}.home-section header div{display:flex;align-items:center;gap:6px}.home-section header button{width:26px;height:26px;border:1px solid #ffffff12;border-radius:50%;color:#aaa;background:#ffffff08;cursor:pointer}.compact-row,.shelf-row{display:flex;gap:12px;overflow-x:auto;scrollbar-width:none;padding:2px 1px 8px}.compact-card{width:120px;flex:0 0 120px;cursor:pointer}.media-frame{position:relative;overflow:hidden;border:1px solid #ffffff0f;border-radius:9px;background:#111113}.compact-card .media-frame{aspect-ratio:1}.media-frame img{display:block;width:100%;height:100%;object-fit:cover}.compact-card strong,.compact-card small,.media-card strong,.media-card small,.artist-link{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.compact-card strong{margin-top:6px;font-size:.72rem}.compact-card small{margin-top:3px;color:#6a6a70;font:500 .59rem ui-monospace,monospace}.media-card{position:relative;width:180px;flex:0 0 180px;cursor:pointer}.media-card:hover{filter:brightness(1.1)}.media-frame.widescreen{aspect-ratio:16/9}.media-frame.square{aspect-ratio:1}.circle-frame{border-radius:50%;aspect-ratio:1}.circle-frame img{border-radius:50%}.badge{position:absolute;z-index:3;top:6px;left:6px;padding:3px 5px;border-radius:4px;color:#fff;background:#000b;font:600 .48rem ui-monospace,monospace;letter-spacing:.08em}.heart-button{position:absolute;z-index:5;top:6px;right:6px;width:26px;height:26px;border:1px solid #ffffff2b;border-radius:50%;color:#fff;background:#0008;cursor:pointer;backdrop-filter:blur(5px)}.heart-button:hover{transform:scale(1.1)}.media-card strong{margin-top:7px;font-size:.76rem}.media-card small,.artist-link{margin-top:3px;color:#6a6a70;font-size:.64rem}.artist-link{border:0;padding:0;background:none;cursor:pointer;text-align:left}.artist-link:hover{text-decoration:underline;color:#fff}.media-card time{display:block;margin-top:3px;color:#6a6a70;font:500 .58rem ui-monospace,monospace}.hover-video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:1}.avatar-badge{position:absolute;bottom:6px;left:6px;z-index:4;width:25px;height:25px;border:1px solid #fff8;border-radius:50%;color:#fff;background:#222;cursor:pointer;font-size:.6rem}.empty,.feed-loading{padding:28px 0;color:#6a6a70;font-size:.76rem}.search-page,.favorites-page{box-sizing:border-box;overflow:auto;padding:28px clamp(18px,4vw,48px) 48px}.search-head,.favorites-page header{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;margin-bottom:24px}.eyebrow{margin:0 0 6px;color:#6a6a70;font:600 .62rem ui-monospace,SFMono-Regular,monospace;letter-spacing:.15em}.search-head h1,.favorites-page h1{margin:0;font-size:clamp(1.8rem,4vw,2.8rem);letter-spacing:-.06em}.searching{color:#6a6a70;font:500 .68rem ui-monospace,monospace}.search-group{margin:0 0 24px}.search-group h2{display:flex;align-items:baseline;gap:8px;margin:0 0 10px;font-size:.9rem}.search-group h2 small{color:#52525b;font:500 .62rem ui-monospace,monospace}.top-result{display:flex;align-items:center;gap:12px;width:100%;box-sizing:border-box;padding:10px;border:1px solid #ffffff12;border-radius:10px;color:#ffffff;background:#08080a;text-align:left;cursor:pointer}.top-result>span:nth-child(2){display:flex;min-width:0;flex:1;flex-direction:column}.top-result strong,.top-result small,.entity-card strong,.entity-card small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.top-result small{color:#6a6a70;font-size:.68rem}.top-result b{color:#6a6a70;font:500 .62rem ui-monospace,monospace}.search-image{display:grid;place-items:center;width:58px;height:58px;flex:0 0 auto;overflow:hidden;border:1px solid #ffffff12;border-radius:9px;background:#121215;color:#6a6a70}.search-image.small{width:40px;height:40px}.search-image img,.artist-image img{width:100%;height:100%;object-fit:cover}.search-list{overflow:hidden;border:1px solid #ffffff12;border-radius:10px}.search-row{display:flex;align-items:center;border-bottom:1px solid #ffffff0c}.search-main{display:flex;align-items:center;gap:10px;flex:1;min-width:0;padding:8px 10px;border:0;color:#ffffff;background:transparent;text-align:left;cursor:pointer}.search-main>span:nth-child(2){display:flex;min-width:0;flex:1;flex-direction:column}.search-main strong{font-size:.75rem}.search-main small{margin-top:3px;color:#6a6a70;font-size:.65rem}.search-main time{color:#6a6a70;font:500 .62rem ui-monospace,monospace}.entity{cursor:pointer}.entity:hover{color:#fff;text-decoration:underline}.entity-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:14px}.entity-card{min-width:0;padding:0;border:1px solid transparent;color:#ffffff;background:transparent;text-align:left;cursor:pointer}.entity-card>span{display:grid;place-items:center;aspect-ratio:1;overflow:hidden;border-radius:10px;background:#121215}.artist-image{border-radius:50%!important}.entity-card strong,.entity-card small{display:block}.entity-card strong{margin-top:7px;font-size:.74rem}.entity-card small{margin-top:3px;color:#6a6a70;font-size:.62rem}.muted{color:#52525b}.error{color:#fca5a5}
  .playlists-section{padding:24px clamp(16px,3vw,42px) 90px}.playlists-section .section-head{display:flex;align-items:center;justify-content:space-between;gap:14px;margin:0 0 6px}.playlists-section h1{margin:0;font-size:1.3rem;letter-spacing:-.04em}.playlists-section .section-actions{display:flex;gap:8px}.playlists-section .section-actions button{border:1px solid rgba(255,255,255,.13);border-radius:8px;padding:8px 12px;color:#ffffff;background:#ffffff08;cursor:pointer;font:600 .7rem Inter,sans-serif}.playlists-section .section-actions button:hover{background:#fff;color:#000}.pl-sub{display:flex;align-items:center;gap:8px;margin:22px 0 12px;font-size:.95rem;letter-spacing:-.02em}.pl-sub small{color:#6a6a70;font:.6rem ui-monospace,monospace}.pl-notice{display:flex;align-items:center;gap:10px;margin:10px 0;padding:10px 12px;border:1px solid rgba(255,255,255,.07);border-radius:8px;color:#8e8e93;font-size:.74rem}.pl-notice button{border:1px solid rgba(255,255,255,.13);border-radius:6px;padding:4px 9px;color:#ffffff;background:#ffffff08;cursor:pointer;font-size:.66rem}.pl-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:14px}.pl-card{display:flex;flex-direction:column;gap:4px;border:0;padding:10px;border-radius:12px;background:rgba(255,255,255,.03);color:inherit;cursor:pointer;font:inherit;text-align:left;transition:background .18s ease}.pl-card:hover{background:rgba(255,255,255,.08)}.pl-art{display:grid;place-items:center;aspect-ratio:1;width:100%;overflow:hidden;border-radius:10px;color:#6a6a70;font-size:1.6rem;background:#131316}.pl-art img{width:100%;height:100%;object-fit:cover}.pl-art.smart-art{color:#050506;background:linear-gradient(135deg,#e4e4e7,#8e8e93)}.pl-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:.82rem}.ytm-home{margin:20px 0 4px;padding-top:16px;border-top:1px solid rgba(255,255,255,.06)}.ytm-head{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;margin-bottom:8px}.ytm-head h2{margin:0;font-size:1.05rem;letter-spacing:-.03em}.ytm-head>div{display:flex;align-items:center;gap:8px;color:#6a6a70;font:500 .66rem ui-monospace,monospace}.ytm-refresh{display:grid;place-items:center;width:26px;height:26px;border:1px solid rgba(255,255,255,.12);border-radius:50%;color:#d4d4d8;background:rgba(255,255,255,.05);cursor:pointer;font-size:.85rem}.ytm-refresh:hover{color:#fff;background:rgba(255,255,255,.14)}.ytm-refresh:disabled{opacity:.4;cursor:wait}.ytm-shelf{margin:14px 0 2px}.ytm-shelf>header{display:flex;align-items:baseline;gap:10px;margin-bottom:8px}.ytm-shelf h3{margin:0;font-size:.82rem;font-weight:650;letter-spacing:-.01em}.ytm-shelf>header span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#6a6a70;font-size:.68rem}.pl-count{color:#6a6a70;font-size:.66rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .source-switch{display:inline-flex;gap:2px;margin:0 0 14px;padding:3px;border:1px solid rgba(255,255,255,.12);border-radius:999px;background:rgba(255,255,255,.03)}
  .source-switch button{border:0;border-radius:999px;padding:7px 16px;color:#8e8e93;background:transparent;cursor:pointer;font:600 .68rem Inter,sans-serif;letter-spacing:.02em}
  .source-switch button.active{color:#050506;background:#ffffff}
  .src-tag{display:inline-block;margin-left:6px;padding:1px 4px;border:1px solid rgba(255,255,255,.16);border-radius:4px;color:#8b8b93;font:600 .52rem ui-monospace,monospace;letter-spacing:.06em;vertical-align:1px}
  .stream-flag{margin-right:6px;padding:1px 5px;border:1px solid rgba(244,199,106,.45);border-radius:4px;color:#f4c76a;font:600 .52rem ui-monospace,monospace;letter-spacing:.04em}
  .stream-flag.off{border-color:rgba(255,123,123,.45);color:#ff9b9b}
  .search-row.unavailable{opacity:.5}
  /* --- Alpine theme --- */
  .home-view{background:var(--bg);color:var(--text);font-family:var(--font);}
  .notice{margin:0 24px 12px;padding:10px 14px;border:1px solid var(--hairline);border-radius:12px;color:var(--dim);background:rgba(255,255,255,.04);font-size:13px;}
  .notice button{border:1px solid var(--hairline);border-radius:999px;padding:6px 12px;color:var(--text);background:rgba(255,255,255,.05);font-size:12px;font-weight:500;}
  .notice button:hover{color:var(--accent);border-color:var(--accent-line);}
  .home-feed{padding:18px clamp(16px,3vw,40px) 90px;}
  .search-page{padding:18px clamp(16px,3vw,40px) 96px;}
  .eyebrow{color:var(--dim);font:600 12px var(--font);letter-spacing:.04em;text-transform:uppercase;}
  .search-head{margin-bottom:14px;}
  .search-head h1{font-family:var(--font);font-size:22px;font-weight:600;letter-spacing:-.01em;}
  .sc-empty{max-width:46ch;}
  .searching{color:var(--dim);font-size:13px;}
  .source-switch{display:inline-flex;gap:4px;margin:0 0 16px;padding:4px;border:1px solid var(--hairline);border-radius:999px;background:rgba(255,255,255,.04);}
  .source-switch button{padding:8px 18px;border-radius:999px;color:var(--dim);font:500 13px var(--font);transition:color var(--ease),background var(--ease);}
  .source-switch button:hover{color:var(--text);}
  .source-switch button.active{color:var(--accent);background:var(--accent-soft);}
  .search-group{margin:0 0 20px;}
  .search-group h2{display:flex;align-items:center;gap:8px;margin:16px 0 10px;color:var(--text);font:700 15px/1.25 var(--font);letter-spacing:-.015em;}
  .search-group h2 small{color:var(--dim);font-weight:500;}
  .search-list{display:flex;flex-direction:column;gap:2px;padding:6px;border:1px solid var(--hairline);border-radius:14px;background:linear-gradient(180deg,rgba(18,18,21,.86) 0%,rgba(18,18,21,.9) 100%);backdrop-filter:blur(18px);}
  .search-row{border-radius:10px;transition:background var(--ease);}
  .search-row:hover{background:rgba(255,255,255,.05);}
  .search-row.unavailable{opacity:.55;}
  .search-list .search-main{min-height:58px;padding:8px 10px;gap:12px;}
  .search-list .search-main:active{background:rgba(255,255,255,.06);}
  .search-image{border-radius:10px;background:rgba(255,255,255,.06);}
  .search-image.small{width:44px;height:44px;}
  .search-list .search-main strong{color:var(--text);font-size:14px;font-weight:500;}
  .search-list .search-main small{margin-top:3px;color:var(--dim);font-size:12px;}
  .search-list .search-main time{color:var(--dim);font-size:12px;font-variant-numeric:tabular-nums;}
  .entity{color:var(--dim);}
  .entity:hover{color:var(--accent);text-decoration:none;}
  .src-tag{margin-left:6px;padding:1px 6px;border:1px solid var(--hairline);border-radius:999px;color:var(--dim);font:600 10px var(--font);letter-spacing:.04em;vertical-align:1px;}
  .stream-flag{margin-right:6px;padding:1px 7px;border:1px solid var(--accent-line);border-radius:999px;color:var(--accent);background:var(--accent-soft);font:500 11px var(--font);letter-spacing:0;font-style:normal;}
  .stream-flag.off{border-color:var(--hairline);color:var(--dim);background:rgba(255,255,255,.04);}
  .top-result{min-height:76px;padding:12px;border:1px solid var(--hairline);border-radius:14px;color:var(--text);background:rgba(255,255,255,.04);}
  .top-result strong{font-size:15px;font-weight:600;}
  .top-result small{color:var(--dim);font-size:12px;}
  .top-result b{color:var(--accent);font-size:12px;font-weight:500;}
  .entity-card{padding:10px;border:1px solid var(--hairline);border-radius:14px;color:var(--text);background:rgba(255,255,255,.03);}
  .entity-card:hover{background:rgba(255,255,255,.06);}
  .entity-card strong{font-size:13px;font-weight:500;}
  .entity-card small{color:var(--dim);font-size:12px;}
  .empty{color:var(--dim);font-size:14px;}
  .error{padding:10px 14px;border:1px solid var(--hairline);border-radius:12px;color:var(--text);background:rgba(255,255,255,.04);font-size:13px;}
  .slim-hero{min-height:76px;border-bottom:1px solid var(--hairline);}
  .hero-art{border-radius:10px;background:rgba(255,255,255,.06);}
  .hero-copy strong{font-size:14px;font-weight:500;}
  .hero-copy button{color:var(--dim);font-size:12px;}
  .hero-progress{background:rgba(255,255,255,.1);}
  .hero-progress i{background:var(--accent);}
  .hero-copy small{color:var(--dim);font-size:11px;}
  .hero-icon{width:38px;height:38px;border:1px solid var(--hairline);border-radius:999px;color:var(--dim);background:rgba(255,255,255,.04);}
  .hero-icon:hover{color:var(--accent);background:var(--accent-soft);}
  .genre-strip{gap:8px;padding:14px 0;}
  .genre-strip button{padding:8px 14px;border:1px solid var(--hairline);border-radius:999px;color:var(--dim);background:rgba(255,255,255,.03);font:500 13px var(--font);}
  .genre-strip button:hover{color:var(--text);}
  .genre-strip button.active{color:var(--accent);border-color:var(--accent-line);background:var(--accent-soft);}
  .media-frame{border-radius:14px;background:rgba(255,255,255,.05);}
  .media-card strong{color:var(--text);font-size:14px;font-weight:500;}
  .media-card small,.media-card time{color:var(--dim);font-size:12px;}
  .media-card .badge{border:1px solid var(--hairline);border-radius:999px;color:var(--dim);background:rgba(5,5,6,.72);font:500 10px var(--font);letter-spacing:.04em;backdrop-filter:blur(6px);}
  .heart-button{border:1px solid var(--hairline);border-radius:999px;color:var(--dim);background:rgba(5,5,6,.72);backdrop-filter:blur(6px);}
  .heart-button:hover{color:var(--accent);}
  .avatar-badge{background:var(--accent-soft);color:var(--accent);border:1px solid var(--accent-line);}
  .artist-link{color:var(--dim);font-size:12px;}
  .artist-link:hover{color:var(--accent);}
  .home-section header h2{font:700 15px/1.25 var(--font);letter-spacing:-.015em;color:var(--text);}
  .home-section header span{color:var(--dim);font-size:12px;}
  .ytm-home{margin:20px 0 4px;padding-top:16px;border-top:1px solid var(--hairline);}
  .pl-card{padding:12px;border:1px solid var(--hairline);border-radius:14px;background:rgba(255,255,255,.03);}
  .pl-card:hover{background:rgba(255,255,255,.06);}
  .pl-art{border-radius:10px;background:rgba(255,255,255,.06);color:var(--dim);}
  .pl-art.smart-art{color:var(--accent);background:var(--accent-soft);}
  .pl-title{font-size:13px;font-weight:500;}
  .pl-count{color:var(--dim);font-size:12px;}
  .playlists-section h1{font-family:var(--font);font-size:22px;font-weight:600;}
  .playlists-section .section-actions button{border:1px solid var(--hairline);border-radius:999px;padding:9px 14px;color:var(--text);background:rgba(255,255,255,.04);font:500 13px var(--font);}
  .playlists-section .section-actions button:hover{color:var(--accent);border-color:var(--accent-line);background:var(--accent-soft);}
  .pl-notice{border:1px solid var(--hairline);border-radius:12px;color:var(--dim);font-size:13px;}
  .pl-sub{font-size:14px;font-weight:600;}
  .pl-sub small{color:var(--dim);}

  /* --- Library: bold title, chips, 52px rows, no dividers --- */
  .library .section-head{align-items:flex-end;margin-bottom:16px;}
  .library .eyebrow{margin:0 0 6px;color:var(--dim);font-size:11px;font-weight:600;letter-spacing:.1em;text-transform:uppercase;}
  .library h1{color:#fff;font-size:28px;font-weight:700;letter-spacing:-.035em;line-height:1.1;}
  .lib-chips{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 18px;}
  .lib-chip{height:34px;padding:0 15px;border:0;border-radius:999px;color:rgba(255,255,255,.78);background:rgba(255,255,255,.07);cursor:pointer;font:600 13px var(--font);letter-spacing:-.01em;transition:background .15s ease,color .15s ease;}
  .lib-chip:hover{background:rgba(255,255,255,.12);}
  .lib-chip.active{color:#050506;background:#fff;}
  .lib-rows{display:flex;flex-direction:column;}
  .lib-row{position:relative;display:flex;align-items:center;gap:6px;min-height:52px;border-radius:12px;}
  .lib-row:hover{background:rgba(255,255,255,.04);}
  .lib-tap{display:flex;flex:1;min-width:0;align-items:center;gap:12px;padding:2px 4px;border:0;border-radius:12px;color:inherit;background:none;cursor:pointer;text-align:left;}
  .lib-art{display:grid;place-items:center;width:52px;height:52px;flex:0 0 auto;overflow:hidden;border-radius:8px;color:var(--dim);background:var(--surface);font-size:19px;}
  .lib-art img{width:100%;height:100%;object-fit:cover;}
  .lib-art.smart-art{color:#050506;background:linear-gradient(135deg,#e4e4e7,#8e8e93);}
  .lib-copy{display:flex;min-width:0;flex:1;flex-direction:column;}
  .lib-copy strong,.lib-copy small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
  .lib-copy strong{color:#fff;font-size:15px;font-weight:600;letter-spacing:-.01em;}
  .lib-copy small{margin-top:3px;color:var(--dim);font-size:12.5px;}
  .lib-more{display:grid;place-items:center;width:40px;height:40px;flex:0 0 auto;border:0;border-radius:50%;color:var(--dim);background:none;cursor:pointer;opacity:0;font-size:15px;letter-spacing:.1em;transition:opacity .15s ease,background .15s ease;}
  .lib-row:hover .lib-more,.lib-more:focus-visible,.lib-more[aria-expanded='true']{opacity:1;}
  .lib-more:hover{color:#fff;background:rgba(255,255,255,.08);}
  .lib-menu{position:absolute;right:4px;top:calc(100% - 6px);z-index:20;display:flex;min-width:170px;flex-direction:column;gap:2px;padding:6px;border:1px solid var(--line);border-radius:12px;background:rgba(18,18,21,.97);box-shadow:var(--shadow);backdrop-filter:blur(20px);}
  .lib-menu button{border:0;border-radius:8px;padding:10px 12px;color:var(--text);background:transparent;cursor:pointer;text-align:left;font:500 13px var(--font);}
  .lib-menu button:hover{color:var(--accent);background:rgba(255,255,255,.06);}
  .library .pl-sub{margin:16px 0 6px;color:var(--text);font-size:16px;font-weight:700;letter-spacing:-.025em;}
</style>