/**
 * URL construction and navigation classification. Pure — no React, no React Native.
 *
 * @packageDocumentation
 */

import { SuqoConfigError } from './errors'

/**
 * The embedded checkout route, with `:id` standing in for the checkout session id.
 *
 * Configurable because this route is owned by a different repo and may be renamed. The
 * default is the route that exists today.
 */
export const DEFAULT_CHECKOUT_PATH = '/c/:id'

/** Where a live checkout is served from. */
export const LIVE_ORIGIN = 'https://app.suqo.ai'

/** Where a sandbox checkout is served from. */
export const SANDBOX_ORIGIN = 'https://test.suqo.ai'

/** The two checkout environments a merchant can pick between without naming a URL. */
export type CheckoutMode = 'live' | 'sandbox'

function originForMode(mode: CheckoutMode | undefined): string {
  return mode === 'live' ? LIVE_ORIGIN : SANDBOX_ORIGIN
}

/**
 * Resolves the base URL `{@link buildCheckoutUrl}` loads.
 *
 * An explicit `baseUrl` always wins — it is how an app points at something other than
 * `app.suqo.ai` / `test.suqo.ai` (a staging mirror, a local mock server). Otherwise `mode`
 * picks between {@link LIVE_ORIGIN} and {@link SANDBOX_ORIGIN}, defaulting to sandbox so an
 * app that names neither cannot accidentally take a live payment.
 */
export function resolveBaseUrl(baseUrl: string | undefined, mode?: CheckoutMode): string {
  if (typeof baseUrl === 'string' && baseUrl.trim() !== '') return baseUrl
  return originForMode(mode)
}

/**
 * The URL the sheet loads.
 *
 * Nothing is appended to the query string, ever. NPS appends its own return parameters with
 * a literal `?` rather than `&`, so anything added to a query string that reaches a gateway
 * comes back mangled and swallows the gateway's own transaction id. That constraint is why
 * the browser SDK puts its host origin in the URL hash, and it applies equally here.
 */
export function buildCheckoutUrl(
  baseUrl: string,
  sessionId: string,
  checkoutPath: string = DEFAULT_CHECKOUT_PATH
): string {
  const trimmed = baseUrl.trim()
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new SuqoConfigError(
      `baseUrl must be an http(s) URL — received ${JSON.stringify(baseUrl)}`
    )
  }
  if (!sessionId.trim()) {
    throw new SuqoConfigError('sessionId is required')
  }

  const origin = trimmed.replace(/\/+$/, '')
  const path = checkoutPath.includes(':id')
    ? checkoutPath.replace(':id', encodeURIComponent(sessionId))
    : `${checkoutPath.replace(/\/+$/, '')}/${encodeURIComponent(sessionId)}`

  return origin + (path.startsWith('/') ? path : `/${path}`)
}

/** Exact names the frame's `src/lib/embed/theme.ts` reads off its own URL hash. */
export const THEME_HASH_PARAMS = [
  'theme',
  'backgroundColor',
  'textColor',
  'borderColor',
  'borderSelectedColor',
  'primaryColor',
] as const

interface HashParams {
  appSuccessUrl?: string | undefined
  theme?: string | undefined
  backgroundColor?: string | undefined
  textColor?: string | undefined
  borderColor?: string | undefined
  borderSelectedColor?: string | undefined
  primaryColor?: string | undefined
}

/**
 * Appends the app's own return link and/or the embed's theme/colour options onto the checkout
 * URL, as `#appSuccessUrl=<encoded>&theme=<encoded>&...`.
 *
 * Rides in the hash, not the query string, for the same reason the browser SDK puts its host
 * origin there: NPS appends its own return parameters with a literal `?` rather than `&`, so
 * anything added to a query string that reaches a gateway comes back mangled. A hash never
 * leaves the WebView. The theme/colour params ride the same hash for the same reason — none of
 * them survive a gateway's own `?`-joined return parameters either.
 *
 * Every field is trimmed, URL-encoded and otherwise unvalidated — hex-checking and
 * contrast-guarding are the checkout page's job (`theme.ts`); this function only has to get
 * the string there intact. A field that is undefined or blank/whitespace-only is skipped
 * entirely: most integrations need nothing here, and an empty `#theme=` would be worse than no
 * hash at all, something present for the checkout page to fail trying to use.
 */
export function withHashParams(url: string, params: HashParams): string {
  const entries: string[] = []

  const appSuccessUrl = params.appSuccessUrl
  if (typeof appSuccessUrl === 'string' && appSuccessUrl.trim() !== '') {
    entries.push(`appSuccessUrl=${encodeURIComponent(appSuccessUrl.trim())}`)
  }

  for (const key of THEME_HASH_PARAMS) {
    const value = params[key]
    if (typeof value === 'string' && value.trim() !== '') {
      entries.push(`${key}=${encodeURIComponent(value.trim())}`)
    }
  }

  if (entries.length === 0) return url
  return `${url}#${entries.join('&')}`
}

const HTTP_ORIGIN_RE = /^https?:\/\/[^/?#]*/i
const SCHEME_AUTHORITY_RE = /^([a-z][a-z0-9+.-]*):\/\//i

/**
 * The scheme, host and port of an http(s) URL — everything up to the first `/`, `?` or `#`.
 * Returns the input unchanged if it is not an http(s) URL with an origin to extract.
 *
 * Used to rebase a deep link onto the checkout session's actual, already-trusted origin —
 * see `resumeFromUrl` on `SuqoCheckoutHandle`. Only ever applied to a session's own url,
 * which `buildCheckoutUrl` already guarantees is http(s) — never to the deep link itself,
 * which typically names no real host at all (see `pathAndQueryOf`).
 */
export function originOf(url: string): string {
  const trimmed = url.trim()
  const match = HTTP_ORIGIN_RE.exec(trimmed)
  return match ? match[0] : trimmed
}

/**
 * Everything after the origin: path, query and fragment.
 *
 * For an http(s) URL this strips the scheme and host like {@link originOf}'s complement. For
 * anything else — a custom scheme, which is what a deep link actually is — there is no real
 * host to strip: `myapp://payment-success?x=1` has nothing resembling DNS between `://` and
 * the query string, so the whole remainder is the path, exactly how `Linking`/Expo Router
 * already route such a link (`myapp://profile/123` → route `/profile/123`, not host
 * `profile` path `/123`). Treating `payment-success` as an authority component and
 * discarding it the way a strict URL parser would is the one thing this function exists to
 * avoid.
 */
export function pathAndQueryOf(url: string): string {
  const trimmed = url.trim()
  const match = SCHEME_AUTHORITY_RE.exec(trimmed)
  if (!match) return trimmed // no scheme/authority marker: already a bare path

  const scheme = (match[1] ?? '').toLowerCase()
  const rest = trimmed.slice(match[0].length)
  if (scheme === 'http' || scheme === 'https') {
    return rest.replace(/^[^/?#]*/, '')
  }
  return rest.startsWith('/') ? rest : `/${rest}`
}

/** What the WebView should do with a navigation it is about to start. */
export type Navigation =
  /** Let the WebView load it. */
  | { kind: 'allow' }
  /** Hand it to the OS — a bank or wallet app. The WebView cannot resolve these itself. */
  | { kind: 'handoff'; scheme: string }
  /** Neither load nor hand off. A scheme with no business in a payment flow. */
  | { kind: 'block'; scheme: string }

/** Schemes that must never reach a navigation sink or `Linking.openURL`. */
const BLOCKED_SCHEMES = new Set(['javascript', 'data', 'file', 'blob'])

const SCHEME_RE = /^([a-z][a-z0-9+.-]*):/i

/** Host of an absolute URL, lowercased; undefined for anything unparseable. No WHATWG `URL` — this
 * package runs in bare React Native, which does not polyfill it. */
const HOST_RE = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/?#@]*@)?([^/?#:]+)/i

function hostOf(url: string): string | undefined {
  return HOST_RE.exec(url.trim())?.[1]?.toLowerCase()
}

/**
 * https hosts that mean "hand this to the OS", not "load it as a page".
 *
 * eSewa's mobile `deeplink` is an https App Link rather than a custom scheme like Fonepay's
 * `fonepayApp://` — so unlike a custom scheme, a WebView's navigation delegate has no signal
 * in the URL itself telling it this is an app handoff and not a normal page load. Left as
 * `allow`, the single-use link gets requested by the WebView's own navigation before Android
 * ever hands it to the eSewa app (iOS's WKWebView catches the Universal Link earlier in the
 * same navigation and does not have this problem) — the app then opens to report the link
 * already spent. Listed here so it is lifted to `Linking.openURL` before the WebView ever
 * requests it, same as every other handoff.
 */
const APP_LINK_HANDOFF_HOSTS = new Set(['rc-links.esewa.com.np', 'links.esewa.com.np'])

/**
 * Classifies a navigation.
 *
 * The interesting case is `handoff`. Fonepay hands off to bank apps through custom-protocol
 * deeplinks (`fonepayApp://…`) and, on Android, `intent://` URLs. A WebView resolves
 * neither — an `intent://` navigation inside one simply fails, and an unhandled custom
 * scheme does nothing at all. Both have to be lifted out to the OS, which is the single
 * reason this function exists rather than the WebView being left to itself.
 *
 * Only the custom-scheme form reaches `Linking.openURL` as written. An `intent://` URL is
 * rewritten first — React Native's `Linking` cannot launch one — by `intentTargets` in
 * `handoff.ts`, which is where that whole story lives.
 *
 * Return pages are deliberately **allowed** to load. `/payment-success` is what posts the
 * verification call; intercepting it to read the outcome off the query string would skip
 * verification entirely and report a payment nobody confirmed.
 */
export function classifyNavigation(url: string): Navigation {
  const match = SCHEME_RE.exec(url.trim())
  if (!match) return { kind: 'allow' } // relative or scheme-less: same-document

  const scheme = (match[1] ?? '').toLowerCase()
  if (scheme === 'http' || scheme === 'https') {
    const host = hostOf(url)
    if (host && APP_LINK_HANDOFF_HOSTS.has(host)) return { kind: 'handoff', scheme }
    return { kind: 'allow' }
  }
  if (scheme === 'about') return { kind: 'allow' } // about:blank, the initial load
  if (BLOCKED_SCHEMES.has(scheme)) return { kind: 'block', scheme }
  return { kind: 'handoff', scheme }
}

/** Whether `url` needs the OS rather than the WebView. */
export function isAppHandoff(url: string): boolean {
  return classifyNavigation(url).kind === 'handoff'
}
