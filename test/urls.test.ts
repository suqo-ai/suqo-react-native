import { describe, expect, it } from 'vitest'

import { SuqoConfigError } from '../src/errors'
import {
  buildCheckoutUrl,
  classifyNavigation,
  isAppHandoff,
  LIVE_ORIGIN,
  originOf,
  pathAndQueryOf,
  resolveBaseUrl,
  SANDBOX_ORIGIN,
  withHashParams,
} from '../src/urls'

describe('buildCheckoutUrl', () => {
  it('builds the default embedded checkout route', () => {
    expect(buildCheckoutUrl('https://test.suqo.ai', 'abc-123')).toBe(
      'https://test.suqo.ai/c/abc-123'
    )
  })

  it('tolerates a trailing slash on the base url', () => {
    expect(buildCheckoutUrl('https://test.suqo.ai/', 'abc-123')).toBe(
      'https://test.suqo.ai/c/abc-123'
    )
  })

  it('substitutes :id anywhere in a custom path', () => {
    expect(buildCheckoutUrl('https://test.suqo.ai', 'abc', '/ec/:id')).toBe(
      'https://test.suqo.ai/ec/abc'
    )
  })

  it('appends the id to a custom path that has no :id placeholder', () => {
    expect(buildCheckoutUrl('https://test.suqo.ai', 'abc', '/ec')).toBe(
      'https://test.suqo.ai/ec/abc'
    )
  })

  it('percent-encodes the subscription id', () => {
    expect(buildCheckoutUrl('https://test.suqo.ai', 'a b/c')).toBe(
      'https://test.suqo.ai/c/a%20b%2Fc'
    )
  })

  it('appends nothing to the query string', () => {
    // NPS appends its own return params with a literal `?` rather than `&`, so anything in
    // the query string comes back mangled and swallows the gateway's transaction id.
    expect(buildCheckoutUrl('https://test.suqo.ai', 'abc')).not.toContain('?')
  })

  it('refuses a non-http base url', () => {
    expect(() => buildCheckoutUrl('javascript:alert(1)', 'abc')).toThrow(SuqoConfigError)
    expect(() => buildCheckoutUrl('test.suqo.ai', 'abc')).toThrow(SuqoConfigError)
  })

  it('refuses a blank subscription id', () => {
    expect(() => buildCheckoutUrl('https://test.suqo.ai', '  ')).toThrow(SuqoConfigError)
  })
})

describe('withHashParams', () => {
  const CHECKOUT_URL = 'https://test.suqo.ai/c/abc-123'

  it("appends the app's own return link as a hash, not a query param", () => {
    expect(withHashParams(CHECKOUT_URL, { appSuccessUrl: 'suqoexample://payment-success' })).toBe(
      `${CHECKOUT_URL}#appSuccessUrl=suqoexample%3A%2F%2Fpayment-success`
    )
  })

  it('percent-encodes a value that itself carries a fragment, like an intent:// wrapper', () => {
    const value = 'intent://payment-success#Intent;scheme=suqoexample;end'
    const result = withHashParams(CHECKOUT_URL, { appSuccessUrl: value })
    // Encoded once as a whole: the inner `#` must not start a second, real fragment that
    // swallows the query-parsing regex on the other end.
    expect(result).toBe(`${CHECKOUT_URL}#appSuccessUrl=${encodeURIComponent(value)}`)
    expect(result.indexOf('#')).toBe(result.lastIndexOf('#'))
  })

  it('leaves the url unchanged when nothing is given', () => {
    expect(withHashParams(CHECKOUT_URL, {})).toBe(CHECKOUT_URL)
    expect(withHashParams(CHECKOUT_URL, { appSuccessUrl: '' })).toBe(CHECKOUT_URL)
    expect(withHashParams(CHECKOUT_URL, { appSuccessUrl: '   ' })).toBe(CHECKOUT_URL)
  })

  it('appends a single theme param', () => {
    expect(withHashParams(CHECKOUT_URL, { theme: 'dark' })).toBe(`${CHECKOUT_URL}#theme=dark`)
  })

  it('appends multiple colour params in THEME_HASH_PARAMS order', () => {
    expect(
      withHashParams(CHECKOUT_URL, { backgroundColor: '#101010', textColor: '#FFFFFF' })
    ).toBe(`${CHECKOUT_URL}#backgroundColor=%23101010&textColor=%23FFFFFF`)
  })

  it('skips an empty or whitespace-only colour value, not emitting the key at all', () => {
    expect(withHashParams(CHECKOUT_URL, { theme: '' })).toBe(CHECKOUT_URL)
    expect(withHashParams(CHECKOUT_URL, { primaryColor: '   ' })).toBe(CHECKOUT_URL)
  })

  it('percent-encodes a colour value containing structural URL characters', () => {
    const result = withHashParams(CHECKOUT_URL, { primaryColor: '#00A86B&evil=1' })
    expect(result).toBe(`${CHECKOUT_URL}#primaryColor=${encodeURIComponent('#00A86B&evil=1')}`)
    expect(result.split('#').length).toBe(2) // exactly one '#', no second fragment opened
  })

  it('joins appSuccessUrl and theme params with one # and &, not two #s', () => {
    const result = withHashParams(CHECKOUT_URL, {
      appSuccessUrl: 'suqoexample://payment-success',
      theme: 'dark',
    })
    expect(result.startsWith(`${CHECKOUT_URL}#appSuccessUrl=`)).toBe(true)
    expect(result.endsWith('&theme=dark')).toBe(true)
    expect(result.split('#').length).toBe(2)
  })
})

describe('resolveBaseUrl', () => {
  it('defaults to the sandbox origin when neither baseUrl nor mode is given', () => {
    expect(resolveBaseUrl(undefined)).toBe(SANDBOX_ORIGIN)
    expect(resolveBaseUrl(undefined, undefined)).toBe(SANDBOX_ORIGIN)
  })

  it('picks the origin for mode when no explicit baseUrl is given', () => {
    expect(resolveBaseUrl(undefined, 'live')).toBe(LIVE_ORIGIN)
    expect(resolveBaseUrl(undefined, 'sandbox')).toBe(SANDBOX_ORIGIN)
    expect(resolveBaseUrl('', 'live')).toBe(LIVE_ORIGIN)
  })

  it('lets an explicit baseUrl override mode', () => {
    expect(resolveBaseUrl('http://localhost:8787', 'live')).toBe('http://localhost:8787')
  })
})

describe('classifyNavigation', () => {
  it('allows http and https', () => {
    expect(classifyNavigation('https://test.suqo.ai/c/x')).toEqual({
      kind: 'allow',
    })
    expect(classifyNavigation('http://localhost:3000/x')).toEqual({ kind: 'allow' })
  })

  it('allows the return pages, which must load so they can verify', () => {
    // Reading the outcome off the return URL instead would skip the verification call that
    // page makes, and report a payment nobody confirmed.
    expect(classifyNavigation('https://test.suqo.ai/payment-success?pidx=abc')).toEqual({
      kind: 'allow',
    })
    expect(classifyNavigation('https://test.suqo.ai/payment-failure?status=cancelled')).toEqual({
      kind: 'allow',
    })
  })

  it('allows about:blank, the initial load', () => {
    expect(classifyNavigation('about:blank')).toEqual({ kind: 'allow' })
  })

  it('allows a scheme-less, same-document navigation', () => {
    expect(classifyNavigation('/payment-success')).toEqual({ kind: 'allow' })
  })

  it('hands a wallet deeplink to the OS', () => {
    expect(classifyNavigation('fonepayApp://payment/?emandate=abc%3D%3D')).toEqual({
      kind: 'handoff',
      scheme: 'fonepayapp',
    })
  })

  it('hands eSewa\'s https App Link to the OS rather than letting the WebView load it', () => {
    expect(classifyNavigation('https://rc-links.esewa.com.np/pay/VkQ=')).toEqual({
      kind: 'handoff',
      scheme: 'https',
    })
    expect(classifyNavigation('https://links.esewa.com.np/pay/VkQ=')).toEqual({
      kind: 'handoff',
      scheme: 'https',
    })
  })

  it('does not hand off an unrelated https host that merely contains "esewa"', () => {
    expect(classifyNavigation('https://notesewa.com.np/pay/x')).toEqual({ kind: 'allow' })
    expect(classifyNavigation('https://rc-links.esewa.com.np.evil.test/pay/x')).toEqual({
      kind: 'allow',
    })
  })

  it('hands an Android intent url to the OS', () => {
    expect(classifyNavigation('intent://payment/?emandate=x#Intent;scheme=fonepayApp;end')).toEqual(
      { kind: 'handoff', scheme: 'intent' }
    )
  })

  it('blocks schemes with no business in a payment flow', () => {
    expect(classifyNavigation('javascript:alert(1)')).toEqual({
      kind: 'block',
      scheme: 'javascript',
    })
    expect(classifyNavigation('data:text/html,<h1>x')).toEqual({ kind: 'block', scheme: 'data' })
    expect(classifyNavigation('file:///etc/passwd')).toEqual({ kind: 'block', scheme: 'file' })
  })

  it('never hands a blocked scheme to the OS', () => {
    expect(isAppHandoff('javascript:alert(1)')).toBe(false)
    expect(isAppHandoff('data:text/html,x')).toBe(false)
  })
})

describe('originOf', () => {
  it('extracts scheme, host and port from an http(s) url', () => {
    expect(originOf('https://test.suqo.ai/c/abc?x=1#y')).toBe('https://test.suqo.ai')
    expect(originOf('http://10.0.2.2:3000/c/abc')).toBe('http://10.0.2.2:3000')
  })

  it('returns a bare path unchanged, having nothing to extract', () => {
    expect(originOf('/payment-success?pidx=1')).toBe('/payment-success?pidx=1')
  })
})

describe('pathAndQueryOf', () => {
  it('strips the origin of an http(s) url, keeping path, query and fragment', () => {
    expect(pathAndQueryOf('https://test.suqo.ai/payment-success?pidx=abc#frag')).toBe(
      '/payment-success?pidx=abc#frag'
    )
  })

  it('returns a bare path unchanged', () => {
    expect(pathAndQueryOf('/payment-success?pidx=1')).toBe('/payment-success?pidx=1')
  })

  it('treats a custom scheme\'s whole remainder as the path, not an authority', () => {
    // `suqoexample://payment-success?pidx=1` has no real host to strip — "payment-success"
    // is the path Linking/Expo Router already route to, not a hostname a strict URL parser
    // would discard.
    expect(pathAndQueryOf('suqoexample://payment-success?pidx=1')).toBe(
      '/payment-success?pidx=1'
    )
  })

  it('adds the leading slash a bare custom-scheme remainder is missing', () => {
    expect(pathAndQueryOf('suqoexample://payment-success')).toBe('/payment-success')
  })

  it('rebuilds a trusted checkout URL from a deep link with no real origin', () => {
    const deepLink = 'suqoexample://payment-success?pidx=mock123'
    expect(originOf('https://test.suqo.ai/c/abc') + pathAndQueryOf(deepLink)).toBe(
      'https://test.suqo.ai/payment-success?pidx=mock123'
    )
  })
})
