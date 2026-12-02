import { useEffect } from 'react'
import { useLocalSearchParams, useRouter } from 'expo-router'

import { useSuqoCheckout } from '@suqo/react-native'

import { useEventLog } from '../src/EventLog'

/**
 * Where a return lands when it arrives as a deep link straight into this app —
 * `suqoexample://payment-success?...` — rather than the WebView navigating there itself via
 * an https redirect. eSewa's own app, for instance, could hand control back this way instead
 * of through SUQO's shared checkout domain.
 *
 * This route decides nothing and settles nothing: it hands the same path and query the deep
 * link carried to `resumeFromUrl`, which re-navigates the open checkout's WebView to this
 * session's own `/payment-success` — the exact page a normal https return would have
 * reached, running the exact same verification call and posting `suqo:result` itself. A deep
 * link here is a transport into that already-trusted flow, never a shortcut around it.
 *
 * Not a screen the buyer is meant to see — it hands off and gets out of the way immediately.
 */
export default function PaymentSuccessDeepLink() {
  const router = useRouter()
  const { resumeFromUrl } = useSuqoCheckout()
  const params = useLocalSearchParams()
  const { push } = useEventLog()

  useEffect(() => {
    const query = Object.entries(params)
      .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
      .join('&')
    const path = `/payment-success${query ? `?${query}` : ''}`

    const resumed = resumeFromUrl(path)
    push(`deep link: ${path} → ${resumed ? 'resumed' : 'no open checkout'}`)

    // Prefer returning to the screen that actually called open() — it still holds the
    // outcome it's waiting on. `replace` would mount a fresh instance instead, with no
    // memory of that call, only reachable at all because the deep link arrived while the
    // app had nothing else open.
    if (router.canGoBack()) router.back()
    else router.replace('/')
    // Intentionally once: this route exists for the single deep link that opened it, not to
    // react to every re-render `resumeFromUrl`'s changing identity would otherwise cause.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return null
}
