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
