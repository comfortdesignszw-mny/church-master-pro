export interface SafeJsonResult<T = Record<string, any>> {
  data: T | null;
  rawText: string;
  isJson: boolean;
}

const RETRYABLE_STATUS_CODES = new Set([429, 502, 503, 504]);

export async function parseJsonSafely<T = Record<string, any>>(
  res: Response
): Promise<SafeJsonResult<T>> {
  const rawText = await res.text().catch(() => '');
  if (!rawText) {
    return { data: null, rawText: '', isJson: false };
  }
  try {
    const parsed = JSON.parse(rawText);
    if (parsed && typeof parsed === 'object') {
      return { data: parsed as T, rawText, isJson: true };
    }
    return { data: null, rawText, isJson: false };
  } catch {
    return { data: null, rawText, isJson: false };
  }
}

export async function fetchWithRetry(
  input: RequestInfo | URL,
  init: RequestInit = {},
  options?: { maxAttempts?: number; baseDelayMs?: number }
): Promise<Response> {
  const maxAttempts = Math.max(1, options?.maxAttempts ?? 4);
  const baseDelayMs = options?.baseDelayMs ?? 650;

  const mergedHeaders = new Headers(init.headers || {});
  if (!mergedHeaders.has('X-Requested-With')) {
    mergedHeaders.set('X-Requested-With', 'XMLHttpRequest');
  }

  const finalInit: RequestInit = {
    ...init,
    credentials: init.credentials ?? 'include',
    headers: mergedHeaders
  };

  let lastError: unknown = null;
  let lastResponse: Response | null = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const res = await fetch(input, finalInit);
      if (!RETRYABLE_STATUS_CODES.has(res.status) || attempt === maxAttempts - 1) {
        return res;
      }
      lastResponse = res;
    } catch (err) {
      lastError = err;
      if (attempt === maxAttempts - 1) {
        throw err;
      }
    }

    const waitMs = baseDelayMs * (attempt + 1);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }

  if (lastResponse) return lastResponse;
  throw lastError instanceof Error ? lastError : new Error('Network request failed');
}
