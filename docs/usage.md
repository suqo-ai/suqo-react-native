# Using `@suqo/react-native`

A guide for apps collecting a SUQO payment from React Native. For the wire protocol this
package implements against the SUQO web app, see `js-checkout/docs/protocol.md` in the
`js-checkout` repo — §8 and the "Host" checklist cover the native-host contract specifically.

## What it is

Your backend creates a **checkout session** through SUQO's API and hands your app its id. This
package opens SUQO's own checkout page for that id in a full-screen sheet, lets the buyer pay,
and tells you how it went.

It makes **no SUQO API calls of its own and holds no credential**. The gateway list, the
payment call, the hand-off to eSewa / Khalti / ConnectIPS / NPS, and the verification all
belong to the page inside the WebView. The session id is the only thing this package knows —
single-use, short-lived, and carrying no buyer details of its own — so nothing sensitive and
nothing long-lived ever sits in your app bundle.

**The session must already have a customer assigned when you create it.** This package has no
way to attach one — there is no buyer-detail field anywhere on `open()` — so a session created
without one mounts the sheet, shows the page's own "can't be paid" explanation, and reports
`onEvent({ type: 'unavailable', reason: 'no-customer' })` rather than ever reaching a payable
state. Assign the customer on your backend, through the checkout-session API, before you hand
the id to `open()`.

```
npm install @suqo/react-native react-native-webview
```

`react-native-webview` is the only native dependency — works in Expo Go and bare React Native
with no config plugin.

## Quick start

Mount the provider once, at your app root:

```tsx
import { SuqoProvider } from '@suqo/react-native'

export default function App() {
  return (
    <SuqoProvider mode="sandbox">
      <Navigation />
    </SuqoProvider>
  )
}
```

`mode="live"` points at `app.suqo.ai`; the default, `"sandbox"`, points at `test.suqo.ai` — so
an app that names neither cannot accidentally take a live payment. Pass `baseUrl` to go
somewhere else entirely (a staging mirror, a local mock server); it overrides `mode` when set.

Then open a payment from anywhere below it:

```tsx
import { useSuqoCheckout } from '@suqo/react-native'

function PayButton({ sessionId }) {
  const { open } = useSuqoCheckout()

  return (
    <Button
      title="Pay"
      onPress={() =>
        open({
          sessionId,
          onSuccess: ({ params, message }) => navigation.replace('Receipt', { params }),
          onFailure: ({ status, message }) => setError(status === 'cancelled' ? null : message),
          onClose: () => {},
        })
      }
    />
  )
}
```

**Exactly one of the three callbacks fires per `open()`.** `open()` also resolves with the
outcome, if you prefer `await` to callbacks:

```tsx
const outcome = await open({ sessionId })
if (outcome.result === 'success') {
  /* … */
}
```

## There is nothing about the buyer here

The checkout session is created on your own backend with your API key, and it must already
carry the buyer by the time you pass its id to `open()` — their name, email and address never
pass through this SDK, never reach the device, and never end up in a log, because there is
nothing for you to validate or supply here. Create the session with a customer attached; this
package cannot attach one for you.

`open()` rejects **before the sheet appears**, for exactly two reasons: a checkout is already
open, or the session id and base URL cannot produce a checkout URL.

## Programmatic API

```ts
const { open, close } = useSuqoCheckout()

open({
  sessionId: 'cks_9f2c41a8',
  onSuccess: (result) => {},  // { sessionId, params, message? }
  onFailure: (result) => {},  // { sessionId, status: 'failed' | 'cancelled', params, message? }
  onClose:   () => {},
}) // => Promise<SuqoOutcome>

close() // dismisses the sheet as though the buyer closed it — a no-op if nothing is open
```

`close()` settles the open session as `{ result: 'closed' }`, the same outcome a buyer gets
from the back button or a hardware back press — so a caller that drives both `open()` and
`close()` sees one consistent shape regardless of who ended the sheet.

A result that arrives from the page **after** you call `close()` (the buyer dismissed, but the
page had already verified the payment with the backend a frame later) still wins: a verified
result always beats an earlier dismissal, because telling the app "nothing happened" while the
buyer's money moved would be the one actionable lie this SDK could tell. Only one outcome is
ever delivered either way.

### `resumeFromUrl` — when the return arrives as a deep link, not an https redirect

Most gateways return the buyer by navigating the WebView to a `redirect_url`/`success_url` on
SUQO's own checkout domain, same-origin as the checkout page, which this package lets load
normally so the page can run its own verification call. Some flows instead hand control back
through an `intent://` or custom-scheme deep link straight into your app — a bank's own app
finishing and launching your app directly, say, rather than navigating to a shared https
domain your app has no way to claim as its own (see the troubleshooting note on App Link
ownership below).

```ts
const { resumeFromUrl } = useSuqoCheckout()

// Wherever your app already receives deep links — `Linking.addEventListener('url', …)`,
// Expo Router's file-based routing, or anything else.
resumeFromUrl('myapp://payment-success?pidx=abc123') // => boolean
```

It does **not** settle the checkout from the deep link's own query string — that would be
exactly the client-trust mistake `classifyNavigation` avoids everywhere else. Only the path,
query and fragment are used; they are combined with the session's own already-resolved
origin, and the WebView re-navigates there — the same `/payment-success` page a normal https
return would have reached, running the same verification call and posting `suqo:result`
itself. The deep link is a transport into that page, never a shortcut around it.

Returns `false` when there is no checkout open to resume into — a deep link arriving with
nothing waiting for it is a no-op, not an error.

### `appSuccessUrl` — a gateway returning straight into this app

`resumeFromUrl` is the *receiving* half of a deep-link return. `appSuccessUrl` is the sending
half — it tells the checkout page itself to ask a gateway for that return, instead of SUQO's
shared checkout domain:

```tsx
<SuqoProvider
  baseUrl={…}
  appSuccessUrl="myapp://payment-success"
  // …
>
```

Used today by eSewa only. Its mobile flow redirects the buyer to whatever URL the checkout
page gives it when booking the payment — without `appSuccessUrl`, that is always SUQO's own
domain, which no single app can claim via Android App Links / iOS Universal Links (the same
problem `resumeFromUrl` exists to work around on the way back). With it set, eSewa hands
control back to **this app directly**, which then calls `resumeFromUrl` with whatever it
received — the two props are meant to be used together.

A plain custom scheme is enough, and is the same value on both platforms —
`myapp://payment-success`, no Android `intent://` wrapper. That wrapper exists only to
preserve a scheme's exact letter-casing past `Linking.openURL`'s own lowercasing (see
`openUrl` above); a scheme you chose yourself has no reason to be mixed-case, so there is
nothing here for the wrapper to protect.

Leave it unset and eSewa — and every other gateway — behaves exactly as it did before this
prop existed.

### Putting it together: letting eSewa return straight into your app

`appSuccessUrl` and `resumeFromUrl` are two ends of one round trip. Neither does anything
alone — `appSuccessUrl` only changes what URL eSewa is told about; something still has to
*receive* that URL when eSewa actually redirects. Here is the whole path, using the names
this package's own example app (`example/`) uses — pick your own scheme and route freely.

**1. Register a custom scheme your app owns.** With Expo, `app.json`:

```json
{ "expo": { "scheme": "myapp" } }
```

Bare React Native: an intent-filter for `myapp` in `AndroidManifest.xml`, and a URL type for
`myapp` in `Info.plist`/`SceneDelegate` on iOS. (See `example/android/app/src/main/AndroidManifest.xml`
and `example/app.json` for exactly what Expo generates from the one line above.)

**2. Pass `appSuccessUrl` to `SuqoProvider`, naming a route inside that scheme:**

```tsx
<SuqoProvider appSuccessUrl="myapp://payment-success" /* … */>
```

**3. Build the route that receives it.** With Expo Router, a file at that path is enough —
`app/payment-success.tsx` maps `myapp://payment-success?pidx=…` straight to this screen, with
`pidx` (and anything else eSewa appended) already parsed out:

```tsx
// app/payment-success.tsx
import { useEffect } from 'react'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useSuqoCheckout } from '@suqo/react-native'

export default function PaymentSuccessDeepLink() {
  const router = useRouter()
  const { resumeFromUrl } = useSuqoCheckout()
  const params = useLocalSearchParams()

  useEffect(() => {
    const query = Object.entries(params)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
      .join('&')
    resumeFromUrl(`/payment-success${query ? `?${query}` : ''}`)
    if (router.canGoBack()) router.back()
    else router.replace('/')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return null
}
```

This route is a pass-through, not a screen the buyer is meant to see: it hands off to
`resumeFromUrl` and gets out of the way. `router.back()` over `router.replace('/')` when
possible, so the screen that actually called `open()` — and is waiting on its outcome — is
the one that resumes, not a fresh instance with no memory of the call.

Using a different navigation library: the only requirement is reaching this code with
whatever URL the OS delivered — `Linking.getInitialURL()` for a cold start,
`Linking.addEventListener('url', …)` for a warm one — and calling `resumeFromUrl(url)` with
it.

**4. Test it without a live eSewa payment.** `example/mock-server.mjs`'s checkout page has a
button — *"Simulate a bank's app returning via deep link, not https"* — that fires an
`intent://…#Intent;scheme=…;end` link at your own app's scheme, landing on step 3's route
exactly as a real return would. Watch `onEvent`/`adb logcat | grep suqo` for
`resume.navigate` to confirm it reached `resumeFromUrl`, followed by the usual
`alive`/`ready`/`settled` sequence once the WebView finishes the real verification call.

## `cancelled` is not `failed`

`onFailure` receives `status: 'cancelled'` when the buyer backed out at the gateway, and
`'failed'` when a payment was attempted and rejected. Check it: a buyer who changed their mind
wants the basket offered again, while a rejected payment is worth looking into. Nothing is
charged in either case.

## `params` is the gateway's, verbatim

Every gateway names its transaction differently — eSewa a signed `data` blob, Khalti a `pidx`,
ConnectIPS a `TXNID`, NPS a `MerchantTxnId`. `params` is passed through with no renaming or
filtering, because you reconcile against whatever your own backend recorded, and normalising
would throw away the only field you can match on.

`message` is what SUQO's backend said when it settled the payment — a separate argument so our
keys never mix into `params`. It is `undefined` when the backend said nothing, so it is never
copy this SDK invented; on a failure it is usually the only place the reason exists.

## The outcome is a signal to navigate, not proof of fulfilment

`onSuccess` fires only after the checkout page verified the payment with SUQO's backend, so
it is a real signal rather than a redirect's claim. Even so, **the webhook is authoritative**.
Treat `onSuccess` as "move the buyer on", and let your own backend decide an order is paid
from its own record.

## Options

| Prop           | Default                   | Notes                                                          |
| -------------- | -------------------------- | --------------------------------------------------------------- |
| `mode`         | `'sandbox'`                | `'live'` → `app.suqo.ai`, `'sandbox'` → `test.suqo.ai`.          |
| `baseUrl`      | —                          | Where SUQO's checkout is served from. Overrides `mode`.         |
| `checkoutPath` | `/c/:id`                   | The route, with `:id` for the checkout session id.               |
| `title`        | `Secure payment`           | Sheet header. The amount and seller are rendered by the page.    |
| `loadingLabel` | `Loading secure checkout`  | The line under the spinner. Pass `''` for a spinner alone.       |
| `insets`       | measured                   | See [Safe-area insets](#safe-area-insets--pass-them-if-you-can). |
| `debug`        | `false`                    | Turns on this package's redacted console logging.                |
| `onEvent`      | —                          | A debug stream for your own logs. Not a payment signal.          |
| `openUrl`      | —                          | Replaces `Linking.openURL` for a bank/wallet handoff. See [below](#openurl--only-for-the-scheme-that-actually-needs-it). |
| `appSuccessUrl` | —                         | This app's own return link, for eSewa. See [below](#appsuccessurl--a-gateway-returning-straight-into-this-app). |
| `theme`         | —                          | `'dark'` for SUQO's built-in dark palette. Overrides every colour option below. See [Theming the embed](#theming-the-embed). |
| `backgroundColor` | —                        | The embed's background colour, 3- or 6-digit hex. See [Theming the embed](#theming-the-embed). |
| `textColor`     | —                          | The embed's text colour, 3- or 6-digit hex. See [Theming the embed](#theming-the-embed). |
| `borderColor`   | —                          | The embed's border colour, 3- or 6-digit hex. See [Theming the embed](#theming-the-embed). |
| `borderSelectedColor` | —                    | The embed's selected-border colour, 3- or 6-digit hex. See [Theming the embed](#theming-the-embed). |
| `primaryColor`  | —                          | The embed's primary/accent colour, 3- or 6-digit hex. See [Theming the embed](#theming-the-embed). |

### Safe-area insets — pass them if you can

Without `insets` the screen measures the safe area with a **platform heuristic**: status-bar
height and a nav-bar estimate on Android, a home-indicator guess on iOS. It is a reasonable
default, not a solved problem.

If your app already has `react-native-safe-area-context`, pass real values:

```tsx
const insets = useSafeAreaInsets()

<SuqoProvider baseUrl={…} insets={{ top: insets.top, bottom: insets.bottom }}>
```

### `onEvent` — every shape it can send

`onEvent` is a debug stream, not a payment signal — use the callbacks on `open()` for that.
Every event carries `sessionId`:

| `type`           | When                                                          |
| ---------------- | -------------------------------------------------------------- |
| `open`           | `open()` was called and the sheet is about to show.             |
| `alive`          | The document loaded and ran scripts.                            |
| `ready`          | The payment block is on screen.                                 |
| `resize`         | `{ height }` — reported, but nothing here is sized by it.       |
| `gateway`        | The page is navigating this WebView to a gateway.                |
| `handoff`        | `{ scheme }` — a bank/wallet deeplink was handed to the OS.      |
| `handoff_failed` | `{ scheme }` — the OS had nothing registered to open it.         |
| `load_timeout`   | `{ stage: 'alive' \| 'ready' }` — a load deadline elapsed.       |
| `load_error`     | The WebView itself failed to load the page.                     |
| `unavailable`    | `{ reason }` — the session cannot be paid at all. See below.     |
| `settled`        | `{ outcome }` — the sheet's one outcome, mirrors what `open()` resolved with. |

### `openUrl` — only for the scheme that actually needs it

Most handoffs need nothing from you: `https://` App Links (eSewa's mobile deeplink included)
and ordinary custom schemes already go through `Linking.openURL` on their own. `openUrl` exists
for one narrow case — a bank app whose scheme is **mixed-case**, like Fonepay's `fonepayApp://`.
`Linking.openURL` lowercases the scheme before building the Android intent, and IntentFilter
matching is case-sensitive, so such an app is unreachable through it even though a browser
opens the same link fine.

A launcher that preserves the scheme as written (`expo-intent-launcher`'s
`startActivityAsync`, for instance) fixes that — but **scope it to the scheme that needs it**.
That kind of launcher typically starts the target activity with
`startActivityForResult` rather than a plain `startActivity`, which puts your activity in a
parent/child relationship with whatever it opens. An https App Link has no casing problem to
work around (`https` is already lowercase), so routing it through the same launcher gains
nothing and risks a gateway that does not expect to be launched "for a result" behaving
differently than it would from a plain tap. Check the scheme and fall through to
`Linking.openURL` for everything that is not the specific mixed-case scheme you are working
around — see `example/src/openUrl.ts` for the pattern this package's own example uses.

### `unavailable` is an event, not a callback

`onUnavailable` does not exist on `open()`. When the session cannot be paid at all —
`'not-found'`, `'expired'`, `'spent'`, `'no-customer'`, `'no-methods'`, `'load-failed'` — the
page renders its own explanation and the buyer dismisses the sheet, which settles as `onClose`.
Routing it through `onFailure` would tell your app a payment was attempted and rejected, when
none was. Catch it via `onEvent({ type: 'unavailable', reason })` if you want to log *why* a
buyer saw an empty sheet — it is usually a sign your own integration created the session wrong
(most often an expired or already-used id, or — specific to this SDK — `'no-customer'`: the
session was created with no buyer attached, which this package has no field to supply after
the fact).

### Theming the embed

Three cases, in priority order:

1. `theme="dark"` — SUQO's built-in dark palette. Overrides every colour prop below.
2. No `theme`, one or more of `backgroundColor` / `textColor` / `borderColor` /
   `borderSelectedColor` / `primaryColor` — the embedded page takes whichever of your colours
   you give it and keeps its own default for the rest.
3. Neither — SUQO's light defaults.

Colours are 3- or 6-digit hex, with or without a leading `#` (`#fff`, `fff`, `#00A86B` all
work). An invalid value is always dropped. Two contrast guards apply on top of that:
`backgroundColor` and `textColor` are checked **as a pair** against WCAG AA (4.5:1) — if you set
only one, it's checked against SUQO's default for the other, and a failing pair drops **both**,
not just the one you set — so a dark `backgroundColor` needs a light `textColor` alongside it,
or it won't take effect at all. `primaryColor` is checked on its own, against the Pay button's
white label (3:1), and dropped alone if it fails. `borderColor` and `borderSelectedColor` have
no contrast check. None of this validation happens in this package — it all happens on the
checkout page's own side, and a value it rejects just falls back to its own default.

It's safe to ship ahead of a SUQO deployment that doesn't yet understand these params: unknown
hash fragments are simply ignored there, so an older checkout keeps rendering its own defaults.

All six props are set once on `<SuqoProvider>`, for the whole app — unlike `sessionId`, there is
no per-call override on `open()`.

## Environments and exports

```ts
import {
  SuqoProvider, useSuqoCheckout,
  LIVE_ORIGIN, SANDBOX_ORIGIN, resolveBaseUrl, DEFAULT_CHECKOUT_PATH,
  SuqoConfigError, VERSION,
} from '@suqo/react-native'
```

`LIVE_ORIGIN` / `SANDBOX_ORIGIN` are the two origins `mode` picks between; `resolveBaseUrl`
is the same resolution `<SuqoProvider>` runs internally (`baseUrl`, else `mode`, defaulting to
sandbox), exported for anywhere else in your app that needs to build a SUQO URL consistently.
`SuqoConfigError` is what `open()` rejects with for both of its two failure reasons — check
`error instanceof SuqoConfigError` rather than matching its message.

## What the buyer sees

A full-height screen slides in with the SUQO payment block inside it: a back button, a title,
and the block filling the rest. The block scrolls — a seller with NPS enabled lists every
supported bank, which runs well past a phone screen.

It is presented as a full-screen `Modal`, not a route in your navigator — nothing to register,
no route name to agree on — and it still behaves like a pushed screen, including Android's
hardware back button. Back, hardware back, or `close()` all dismiss it and report `onClose`.

When the buyer's bank needs its own app, the screen hands the deeplink to the OS and the bank
app opens over yours. Coming back leaves the screen exactly as it was, mid-payment.

## Troubleshooting

**The sheet shows an error panel instead of the payment block.**
One of three load deadlines elapsed — the copy tells you which:

| Panel says | Deadline | Likely cause |
| --- | --- | --- |
| "Couldn't load the payment page" | the WebView itself never finished loading (`load_error`) | no connection, a blocked host |
| "Couldn't reach the payment page" | 12s, no `suqo:alive` | the document loaded but never ran its scripts |
| "The payment page is taking too long" | 25s after `alive`, no `suqo:ready` | the page ran but the block never mounted |

"Try again" remounts the WebView fresh; "Close" settles the session as `closed`, same as a
buyer backing out. Turn on `debug` and read `onEvent` / the forwarded console output before
assuming it is this package rather than the session itself (expired, wrong environment).

**`open()` rejects immediately.**
Either a checkout is already open (call `close()` or wait for the current one to settle before
opening another), or the `sessionId` / resolved `baseUrl` could not build a URL — check you are
not passing an empty string, and that `mode` or `baseUrl` points at the environment the session
was actually created against.

**The buyer paid but the app shows `cancelled`.**
Should not happen: the page only reports `cancelled` from the gateway's own return URL, never
from the WebView closing. If you see it, confirm the checkout page itself is up to date with
`js-checkout`'s protocol (`§5.14` — a closed gateway window is not treated as an outcome) rather
than assuming this SDK invented the status.

**Nothing comes back at all; the sheet just sits there.**
The checkout page is not recognising this as a native host — confirm it still checks for
`window.SuqoWebView` / `window.ReactNativeWebView`, treats a native host as a gateway window
(skips `return_url`), and hands off to gateways in the *same* window rather than a popup. See
[Requirements on the SUQO web app](../README.md#requirements-on-the-suqo-web-app) in the
README.

**A bank/wallet deeplink does nothing.**
Watch for `onEvent({ type: 'handoff_failed', scheme })` — it means the OS had no app
registered for that scheme (the bank app isn't installed, or the scheme is wrong for the
platform you're testing on).
