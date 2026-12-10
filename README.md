# @suqo/react-native

Collect a SUQO payment on a full-screen checkout screen. No gateway integration, no payment
UI to build.

[docs/usage.md](./docs/usage.md) covers the same ground as this README with more detail —
every `onEvent` shape, the full options table, and troubleshooting. The wire protocol this
package implements against the SUQO web app is `js-checkout/docs/protocol.md` in the
`js-checkout` repo.

```
npm install @suqo/react-native react-native-webview
```

`react-native-webview` is the only native dependency, so this works in Expo Go and in bare
React Native with no extra configuration — no Reanimated, no Gesture Handler, no config
plugin.

## What it does, and what it does not

Your backend already creates the checkout session through SUQO's API and holds its id. This
package takes that id, opens SUQO's own checkout page for it in a sheet, and tells you how the
payment went.

It makes **no SUQO API calls of its own and holds no credential**. The gateway list, the
payment call, the hand-off to eSewa / Khalti / ConnectIPS / NPS and the verification all belong
to the page inside the WebView. The session id is the only thing this package knows — and it is
single-use, short-lived, and carries no buyer details of its own, so nothing sensitive and
nothing long-lived ever sits in your app bundle.

**Create the session with a customer already attached.** There is no field anywhere on `open()`
for one — this package cannot attach a buyer after the fact. A session created without one
mounts the sheet, shows the page's own "can't be paid" explanation, and reports
`onEvent({ type: 'unavailable', reason: 'no-customer' })` rather than ever becoming payable.

## Usage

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

`mode="live"` points at `app.suqo.ai` instead. Pass `baseUrl` to go somewhere else entirely — a
staging mirror, a local mock server — it overrides `mode` when set.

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
outcome, if you prefer `await`:

```tsx
const outcome = await open({ sessionId })
if (outcome.result === 'success') {
  /* … */
}
```

`useSuqoCheckout()` also returns `close()`, which dismisses the sheet as though the buyer
closed it — a no-op if nothing is open. It settles the open session as `{ result: 'closed' }`,
the same outcome the back button produces, so a caller driving both sees one consistent shape
regardless of who ended it. A verified result that arrives a moment later still wins over an
earlier `close()` — the page already confirmed the payment with the backend by then, and
reporting `closed` would tell the app nothing happened while the buyer's money moved.

### There is nothing about the buyer here

A checkout session is created on your own backend with your API key, and it already carries
the buyer. Their name, email and address never pass through this SDK, never reach the device,
and never end up in a log — which also means there is nothing for you to validate before
opening the sheet.

`open()` rejects **before the sheet appears** for exactly two reasons: a checkout is already
open, or the session id and base URL cannot produce a checkout URL.

### `cancelled` is not `failed`

`onFailure` receives `status: 'cancelled'` when the buyer backed out at the gateway, and
`'failed'` when a payment was attempted and rejected. Check it: a buyer who changed their
mind wants the basket offered again, while a rejected payment is worth looking into. Nothing
is charged in either case.

### `params` is the gateway's, verbatim

Every gateway names its transaction differently — eSewa a signed `data` blob, Khalti a
`pidx`, ConnectIPS a `TXNID`, NPS a `MerchantTxnId`. `params` is passed through with no
renaming or filtering, because you reconcile against whatever your own backend recorded, and
normalising would throw away the only field you can match on.

`message` is what SUQO's backend said when it settled the payment. It is a separate argument
so our keys never mix into `params`, and it is `undefined` when the backend said nothing —
so it is never copy this SDK invented. On a failure it is usually the only place the reason
exists.

### A session that can't be paid at all is not a failure

There is no `onUnavailable` callback. When the session is `'not-found'`, `'expired'`,
`'spent'`, `'no-customer'`, `'no-methods'` or failed to `'load-failed'`, the page shows its own
explanation and the buyer dismisses the sheet, which settles as `onClose` — routing it through
`onFailure` would claim a payment was attempted and rejected when none was. Pass `onEvent` and
watch for `{ type: 'unavailable', reason }` if you want to know *why* in your own logs; it is
usually a sign the session itself was created wrong.

## The outcome is a signal to navigate, not proof of fulfilment

`onSuccess` fires only after the checkout page verified the payment with SUQO's backend, so
it is a real signal rather than a redirect's claim. Even so, **the webhook is authoritative**.
Treat `onSuccess` as "move the buyer on", and let your own backend decide that an order is
paid from its own record. That is true of every payment integration and it is worth stating
plainly here.

## Options

| Prop            | Default                    | Notes                                                         |
| --------------- | -------------------------- | ------------------------------------------------------------- |
| `mode`          | `'sandbox'`                | `'live'` → `app.suqo.ai`, `'sandbox'` → `test.suqo.ai`.        |
| `baseUrl`       | —                          | Where SUQO's checkout is served from. Overrides `mode`.        |
| `checkoutPath`  | `/c/:id`                   | The route, with `:id` for the checkout session id.            |
| `title`         | `Secure payment`           | Sheet header. The amount and seller are rendered by the page. |
| `loadingLabel`  | `Loading secure checkout`  | The line under the spinner. Pass `''` for a spinner alone.    |
| `insets`        | measured                   | See below.                                                    |
| `debug`         | `false`                    | Turns on this package's redacted console logging.             |
| `onEvent`       | —                          | A debug stream for your own logs. Not a payment signal.       |
| `openUrl`       | —                          | Replaces `Linking.openURL`, only for a mixed-case-scheme bank app. See [docs/usage.md](./docs/usage.md#openurl--only-for-the-scheme-that-actually-needs-it). |
| `appSuccessUrl` | —                          | This app's own return link, for eSewa. See [docs/usage.md](./docs/usage.md#appsuccessurl--a-gateway-returning-straight-into-this-app). |
| `theme`         | —                          | `'dark'` for SUQO's built-in dark palette. Overrides every colour option below. See [Theming the embed](#theming-the-embed). |
| `backgroundColor` | —                        | The embed's background colour, 3- or 6-digit hex. See [Theming the embed](#theming-the-embed). |
| `textColor`     | —                          | The embed's text colour, 3- or 6-digit hex. See [Theming the embed](#theming-the-embed). |
| `borderColor`   | —                          | The embed's border colour, 3- or 6-digit hex. See [Theming the embed](#theming-the-embed). |
| `borderSelectedColor` | —                    | The embed's selected-border colour, 3- or 6-digit hex. See [Theming the embed](#theming-the-embed). |
| `primaryColor`  | —                          | The embed's primary/accent colour, 3- or 6-digit hex. See [Theming the embed](#theming-the-embed). |

### Safe-area insets — pass them if you can

Without `insets` the screen measures the safe area with a **platform heuristic**: status-bar
height and a nav-bar estimate on Android, a home-indicator guess on iOS. It is a reasonable
default, not a solved problem, and taking `react-native-safe-area-context` as a peer
dependency would have cost every consumer an install and two providers.

If your app already has it, pass real values:

```tsx
const insets = useSafeAreaInsets()

<SuqoProvider baseUrl={…} insets={{ top: insets.top, bottom: insets.bottom }}>
```

## Theming the embed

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

## What the buyer sees

A full-height screen slides in with the SUQO payment block inside it: a back button, a title,
and the block filling the rest. The block scrolls — a seller with NPS enabled lists every
supported bank, which runs well past a phone screen.

It is presented as a full-screen `Modal`, not a route in your navigator, so there is nothing
to register and no route name to agree on — and it still behaves like a pushed screen,
including Android's hardware back button. Back, hardware back, or `close()` all dismiss it
and report `onClose`.

When the buyer's bank needs its own app, the screen hands the deeplink to the OS and the bank
app opens over yours. Coming back leaves the screen exactly as it was, mid-payment.

## Requirements on the SUQO web app

This package is one half of a protocol; `js-checkout/docs/protocol.md` is the contract. The
page at
`/c/<sessionId>` must:

- recognise a native host and route its messages through the injected bridge — it checks for
  `window.SuqoWebView`, then `window.ReactNativeWebView`, which `react-native-webview`
  provides, so nothing is required from this side,
- deliver `suqo:result` over that channel after verifying with the backend,
- treat a native host as a gateway window, so it does not follow the seller's `return_url`
  inside the screen,
- allow the document to scroll when hosted natively (`data-suqo-embed="native"`), since the
  screen cannot grow past the display,
- hand off to gateways in the **same** window rather than opening a popup,
- post `suqo:alive` from the route's layout and `suqo:ready` from the block. Sending both from
  the same place collapses the two load deadlines into one and the alive deadline stops
  meaning anything.

All of these are satisfied by the app today. A page without them loads and renders but reports
nothing back — the screen sits there until the buyer dismisses it.

## Logging

`debug` prints redacted lines only: session ids, URLs and gateway params are scrubbed by shape
as well as by key name, because an id interpolated into a message never arrives under a name a
deny-list could catch. Redaction runs before the enabled check, so debug output cannot
leak anything default output would not.

## Development

```bash
npm install
npm run typecheck    # src against real RN types, tests against the stubs
npm test
npm run lint
npm run build

cd example && npm install && npx expo start
```

The example runs with **no backend at all** — see `example/README.md`.

`npm install` also installs a pre-push hook that blocks pushes to `main` and runs the checks
above. Releases are cut from conventional commits by a release PR; see [RELEASING.md](RELEASING.md).

## License

MIT
