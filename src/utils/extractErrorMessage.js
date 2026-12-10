/**
 * Normalizes Axios/HTTP/Runtime error payloads into a concise plain-text string.
 * Prevents rendering error objects (React Error #31) or raw HTML 502 error pages.
 */
export function extractErrorMessage(err, fallback = 'Request failed. Please try again.') {
  const status = err?.response?.status;
  const data = err?.response?.data;
  const raw = data?.error ?? data?.message ?? err?.message;

  if (raw && typeof raw === 'object') {
    const nested = raw.message || raw.error || raw.detail || raw.code;
    if (typeof nested === 'string' && nested.trim()) {
      return nested.trim();
    }
  }

  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('<!DOCTYPE') || trimmed.startsWith('<html') || trimmed.startsWith('<')) {
      return status === 502 || status === 503 || status === 504
        ? `Service temporarily unavailable (${status}). Please retry in a few seconds.`
        : `Server returned an unexpected response (${status || 'error'}).`;
    }
    if (trimmed.length > 0) return trimmed;
  }

  if (status === 502 || status === 503 || status === 504) {
    return `Service temporarily unavailable (${status}). Please retry in a few seconds.`;
  }

  return fallback;
}
