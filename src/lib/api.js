const TAURI_API_BASE = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
  ? 'http://127.0.0.1:5178'
  : ''

export function apiUrl(path) {
  const normalizedPath = String(path).startsWith('/') ? path : `/${path}`
  return `${TAURI_API_BASE}${normalizedPath}`
}

export function apiFetch(path, options) {
  return fetch(apiUrl(path), options)
}

// Media paths come back from the backend as site-relative strings such as
// /api/proxy/<id>. The packaged app is loaded from the Tauri asset origin, so a
// relative path would resolve there and 404; every media URL goes through this
// helper to point at the backend that actually serves the bytes.
export function mediaUrl(url) {
  const value = String(url ?? '').trim()
  if (!value) return ''
  if (/^(https?:|blob:|data:)/i.test(value)) return value
  return apiUrl(value)
}
