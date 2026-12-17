// Shared HTTP security header configuration for Express (Node) and Cloudflare Pages / Workers.
// Deploys Content-Security-Policy in report-only mode by default (`CSP_MODE=report-only`),
// and enforces when `CSP_MODE=enforce` is configured after verifying zero violation reports.

export type CspMode = 'report-only' | 'enforce';

export const CSP_POLICY_VALUE = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' https://raw.githubusercontent.com",
  "worker-src 'self'",
  "manifest-src 'self'",
  "media-src 'self' data: blob:",
  "report-uri /api/csp-report"
].join('; ');

export const PERMISSIONS_POLICY_VALUE =
  'camera=(), microphone=(), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=(), midi=(), display-capture=()';

export function resolveCspMode(envMode?: string): CspMode {
  const normalized = String(envMode || '').trim().toLowerCase();
  return normalized === 'enforce' ? 'enforce' : 'report-only';
}

export function buildSecurityHeaders(options?: {
  cspMode?: string;
  includeHsts?: boolean;
}): Record<string, string> {
  const mode = resolveCspMode(options?.cspMode);
  const cspHeaderName =
    mode === 'enforce' ? 'Content-Security-Policy' : 'Content-Security-Policy-Report-Only';

  const headers: Record<string, string> = {
    [cspHeaderName]: CSP_POLICY_VALUE,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': PERMISSIONS_POLICY_VALUE
  };

  if (options?.includeHsts !== false) {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains; preload';
  }

  return headers;
}
