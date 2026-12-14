import { createContext, useCallback, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import { SuqoConfigError } from './errors'
import type { OpenUrl } from './handoff'
import { log, setDebug } from './log'
import type { CheckoutSession } from './session'
import { createSession } from './session'
import type { SuqoCheckoutOptions, SuqoEvent, SuqoInsets, SuqoOutcome } from './types'
import {
  buildCheckoutUrl,
  DEFAULT_CHECKOUT_PATH,
  originOf,
  pathAndQueryOf,
  resolveBaseUrl,
  withHashParams,
} from './urls'
import type { CheckoutMode } from './urls'
import { CheckoutScreen } from './ui/CheckoutScreen'

export interface SuqoProviderProps {
  /** `'live'` → `app.suqo.ai`, `'sandbox'` → `test.suqo.ai`. Defaults to `'sandbox'`. */
  mode?: CheckoutMode
  /** Where the SUQO checkout is served from, e.g. `https://test.suqo.ai`. Overrides `mode`. */
  baseUrl?: string
  /**
   * The checkout route, with `:id` standing in for the subscription id.
   *
   * Configurable because the route belongs to the SUQO web app, which this package does not
   * ship. The default is the route that exists today.
   */
  checkoutPath?: string
  /** Screen header title. The amount and the seller are rendered by the page, not here. */
  title?: string
  /**
   * The line under the spinner while the page loads.
   *
   * Separate from `title` because it is the one piece of copy a buyer reads before anything
   * of the seller's is on screen, and an app with its own voice — or its own language — has
   * nothing else to change it with.
   */
  loadingLabel?: string
  /**
   * Exact safe-area insets.
   *
   * Recommended for any app that already has `react-native-safe-area-context`. Without it
   * the screen falls back to a platform heuristic — a reasonable default, not a substitute
   * for real measurements.
   */
  insets?: SuqoInsets
  /** Turns on this package's redacted console logging. */
  debug?: boolean
  /** A debug stream for the host's own logging. Not a payment signal — the callbacks are. */
  onEvent?: (event: SuqoEvent) => void
  /**
   * Replaces `Linking.openURL` when a bank or wallet app is launched.
   *
   * Needed only on Android, and only for a bank whose app registers a mixed-case scheme:
   * `Linking` lowercases the scheme and IntentFilter matching is case-sensitive, so such an
   * app cannot be reached through it. See {@link OpenUrl} for what an implementation must
   * do. Leave unset and the launch goes through `Linking` as before.
   */
  openUrl?: OpenUrl
  /**
   * This app's own return link, for a gateway that can hand control back to it directly
   * instead of SUQO's shared checkout domain — which no single app can claim ownership of
   * via Android App Links / iOS Universal Links.
   *
   * Used today by eSewa only, and only when set: its mobile flow redirects to whatever URL
   * the checkout page gives it, and without this that is always SUQO's own domain. A plain
   * custom scheme is enough on both platforms — `myapp://payment-success`, no Android
   * `intent://` wrapper needed, since that wrapper exists only to preserve a scheme's exact
   * case and a scheme you chose yourself has no reason to be mixed-case. Reaches the
   * checkout page as `#appSuccessUrl=<encoded>` on the checkout URL, the same way the browser
   * SDK passes its own host origin — in the hash, so a gateway's own return parameters can
   * never corrupt it.
   *
   * Leave unset and eSewa (and every other gateway) behaves exactly as it did before this
   * existed.
   */
  appSuccessUrl?: string
  /**
   * Renders the embedded checkout in SUQO's built-in dark palette. Overrides every colour
   * option below. See README.md "Theming the embed" for the full contract and priority order.
   *
   * There is no per-call override for this, unlike `sessionId` — it is set once here, for the
   * whole app.
   */
  theme?: string
  /** The embed's background colour, 3- or 6-digit hex. See README.md "Theming the embed". */
  backgroundColor?: string
  /** The embed's text colour, 3- or 6-digit hex. See README.md "Theming the embed". */
  textColor?: string
  /** The embed's border colour, 3- or 6-digit hex. See README.md "Theming the embed". */
  borderColor?: string
  /**
   * The embed's selected-border colour, 3- or 6-digit hex. See README.md "Theming the embed".
   */
  borderSelectedColor?: string
  /** The embed's primary/accent colour, 3- or 6-digit hex. See README.md "Theming the embed". */
  primaryColor?: string
  children: ReactNode
}

/** What {@link useSuqoCheckout} returns. */
export interface SuqoCheckoutHandle {
  /**
   * Opens the payment sheet. Resolves with the outcome, and calls exactly one of the three
   * callbacks. Rejects when a checkout is already open, or when the session id or base URL
   * cannot produce a checkout URL — both before anything is shown.
   */
  open(options: SuqoCheckoutOptions): Promise<SuqoOutcome>
  /** Closes the sheet as though the buyer dismissed it. */
  close(): void
  /**
   * Re-navigates the active checkout's WebView to a URL delivered outside it — an
   * `intent://`/custom-scheme deep link the OS handed to this app directly (a return from a
   * bank's own app, say), rather than a `suqo:result` message posted from inside the
   * checkout page.
   *
   * Only `url`'s path, query and fragment are used; they are combined with the session's
   * own, already-resolved origin — a deep link typically carries no real origin of its own
   * (a custom scheme is not a host), and even if it did, the session's origin is the only
   * one ever trusted. This is a transport for those query parameters into the checkout
   * page's own return route, never a shortcut around it: the page still runs the same
   * verification call and still posts `suqo:result` itself once it has, exactly as it would
   * reaching that route by a normal in-page navigation. Nothing here settles the checkout
   * directly from `url`'s own contents.
   *
   * Returns `false`, and logs under `debug`, when there is no checkout open to resume.
   */
  resumeFromUrl(url: string): boolean
}

export const SuqoContext = createContext<SuqoCheckoutHandle | null>(null)

/** The session and the URL it resolved to, kept together so one render sees both. */
interface ActiveCheckout {
  session: CheckoutSession
  url: string
}

/**
 * Mounted once, at the app root. Owns the payment screen, so there is exactly one of it
 * however many callers use `open()`.
 *
 * It holds no credential. The subscription id passed to `open()` is the only thing
 * identifying the payment, and the page inside the WebView is what exchanges it for a
 * scoped, short-lived payment token — so nothing long-lived reaches the app bundle.
 */
export function SuqoProvider({
  mode,
  baseUrl,
  checkoutPath = DEFAULT_CHECKOUT_PATH,
  title = 'Secure payment',
  loadingLabel = 'Loading secure checkout',
  insets,
  debug = false,
  onEvent,
  openUrl,
  appSuccessUrl,
  theme,
  backgroundColor,
  textColor,
  borderColor,
  borderSelectedColor,
  primaryColor,
  children,
}: SuqoProviderProps) {
  // Applied during render rather than in an effect so a log from the first `open()` in a
  // child's own effect is not missed. Idempotent: it sets one module-level boolean.
  setDebug(debug)

  const [active, setActive] = useState<ActiveCheckout | null>(null)
  // The URL actually shown, once `resumeFromUrl` has redirected the WebView away from the
  // checkout URL `open()` built. Reset on every new `open()` so a previous session's resumed
  // location never leaks into the next one's first render.
  const [resumedUrl, setResumedUrl] = useState<string | null>(null)
  /**
   * Bumped by `close()`, watched by the sheet.
   *
   * A signal rather than an imperative handle: routing programmatic close through the same
   * path as the back button is what keeps "exactly one outcome, after the exit animation"
   * true for both.
   */
  const [closeSignal, setCloseSignal] = useState(0)
  // Read by `open()` so a second call is rejected without waiting for a state flush.
  const openRef = useRef(false)

  const open = useCallback(
    (options: SuqoCheckoutOptions): Promise<SuqoOutcome> => {
      if (openRef.current) {
        // Two payments at once has no coherent meaning: there is one screen, and the second
        // would either steal the first's WebView or sit invisibly behind it.
        return Promise.reject(
          new SuqoConfigError('a checkout is already open — close it before opening another')
        )
      }

      // Validated synchronously, before anything is shown. Surfaced as a rejection so the
      // caller has one failure channel instead of two.
      let next: ActiveCheckout
      try {
        next = {
          session: createSession(options, onEvent),
          url: withHashParams(
            buildCheckoutUrl(resolveBaseUrl(baseUrl, mode), options.sessionId, checkoutPath),
            {
              appSuccessUrl,
              theme,
              backgroundColor,
              textColor,
              borderColor,
              borderSelectedColor,
              primaryColor,
            }
          ),
        }
      } catch (error) {
        return Promise.reject(error)
      }

      openRef.current = true
      setActive(next)
      setResumedUrl(null)
      return next.session.promise
    },
    [
      baseUrl,
      mode,
      checkoutPath,
      onEvent,
      appSuccessUrl,
      theme,
      backgroundColor,
      textColor,
      borderColor,
      borderSelectedColor,
      primaryColor,
    ]
  )

  const close = useCallback(() => {
    if (!openRef.current) return
    setCloseSignal((value) => value + 1)
  }, [])

  const resumeFromUrl = useCallback(
    (url: string): boolean => {
      if (!active) {
        log('resume.ignored', { reason: 'no active session' })
        return false
      }
      const target = originOf(active.url) + pathAndQueryOf(url)
      log('resume.navigate', { url: target })
      setResumedUrl(target)
      return true
    },
    [active]
  )

  const value = useMemo<SuqoCheckoutHandle>(
    () => ({ open, close, resumeFromUrl }),
    [open, close, resumeFromUrl]
  )

  const onDismissed = useCallback(() => {
    openRef.current = false
    setActive(null)
  }, [])

  return (
    <SuqoContext.Provider value={value}>
      {children}
      <CheckoutScreen
        session={active?.session ?? null}
        url={resumedUrl ?? active?.url ?? ''}
        title={title}
        loadingLabel={loadingLabel}
        debug={debug}
        closeSignal={closeSignal}
        {...(insets ? { insets } : {})}
        {...(onEvent ? { onEvent } : {})}
        {...(openUrl ? { openUrl } : {})}
        onDismissed={onDismissed}
      />
    </SuqoContext.Provider>
  )
}
