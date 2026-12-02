// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ABOUT_FAQ } from '@/constants/about.js'
import {
  buildHead,
  buildRobotsTxt,
  buildSitemapXml,
  getPrerenderRoutes,
  getSkippedRoutes,
  injectSeoHead,
  renderHeadHtml,
  routeToSeoPath,
  SEO_PAGES
} from '@/services/seo.js'

const SITE = 'https://example.org'
const meta = (head, key) => head.meta.find((m) => m.name === key || m.property === key)?.content
const canonical = (head) => head.link.find((l) => l.rel === 'canonical')?.href
const jsonLd = (head) => JSON.parse(head.script[0].innerHTML)

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('per-route head', () => {
  it('gives the home page its title, description, canonical, social tags and structured data', () => {
    vi.stubEnv('SITE_URL', `${SITE}/`) // trailing slash is tolerated
    const head = buildHead('/')

    expect(head.title).toBe(SEO_PAGES['/'].title)
    expect(meta(head, 'description')).toMatch(/privacy tool/)
    expect(meta(head, 'robots')).toMatch(/^index/)
    expect(canonical(head)).toBe(`${SITE}/`)
    expect(meta(head, 'og:url')).toBe(`${SITE}/`)
    expect(meta(head, 'og:image')).toBe(`${SITE}/og-image.png`)
    expect(meta(head, 'twitter:card')).toBe('summary_large_image')
    expect(meta(head, 'keywords')).toMatch(/Tornado Cash/)

    const types = jsonLd(head)['@graph'].map((node) => node['@type'])
    expect(types).toEqual(['WebSite', 'WebApplication'])
    expect(jsonLd(head)['@graph'][0].url).toBe(`${SITE}/`)
  })

  it('normalizes the path for canonical URLs', () => {
    vi.stubEnv('SITE_URL', SITE)
    const head = buildHead('/compliance/?foo=1#bar')

    expect(head.title).toBe(SEO_PAGES['/compliance'].title)
    expect(canonical(head)).toBe(`${SITE}/compliance`)
  })

  it('marks private, utility and unknown pages noindex, without a canonical', () => {
    vi.stubEnv('SITE_URL', SITE)
    for (const path of ['/account', '/governance/create', '/451', '/no-such-page']) {
      const head = buildHead(path)
      expect(meta(head, 'robots'), path).toMatch(/^noindex/)
      expect(canonical(head), path).toBeUndefined()
    }
  })

  it('keeps governance proposals indexable', () => {
    vi.stubEnv('SITE_URL', SITE)
    const head = buildHead('/governance/42')

    expect(meta(head, 'robots')).toMatch(/^index/)
    expect(canonical(head)).toBe(`${SITE}/governance/42`)
  })

  it('publishes the visible FAQ as FAQPage structured data on /about', () => {
    const data = jsonLd(buildHead('/about'))

    expect(data['@type']).toBe('FAQPage')
    expect(data.mainEntity).toHaveLength(ABOUT_FAQ.length)
    expect(data.mainEntity[0].name).toBe(ABOUT_FAQ[0].question)
    expect(data.mainEntity[0].acceptedAnswer.text).toBe(ABOUT_FAQ[0].answer)
  })

  it('omits absolute URLs when SITE_URL is not set', () => {
    vi.stubEnv('SITE_URL', '')
    const head = buildHead('/')

    expect(canonical(head)).toBeUndefined()
    expect(meta(head, 'og:url')).toBeUndefined()
    expect(meta(head, 'og:image')).toBeUndefined()
    expect(meta(head, 'description')).toBeTruthy()
  })

  it('gives the SPA fallback page (path null) a generic, indexable head without a canonical', () => {
    vi.stubEnv('SITE_URL', SITE)
    const head = buildHead(null)

    expect(meta(head, 'robots')).toMatch(/^index/)
    expect(canonical(head)).toBeUndefined()
    expect(meta(head, 'og:url')).toBeUndefined()
    expect(head.script).toEqual([])
  })
})

describe('generated HTML', () => {
  const shell =
    '<!DOCTYPE html><html><head><meta charset="utf-8"><title>old</title></head><body></body></html>'

  it('replaces the title and adds marked tags inside <head>', () => {
    vi.stubEnv('SITE_URL', SITE)
    const html = injectSeoHead(shell, '/compliance')

    expect(html).not.toContain('<title>old</title>')
    expect(html.match(/<title/g)).toHaveLength(1)
    expect(html).toContain(`<link rel="canonical" href="${SITE}/compliance" data-seo-static>`)
    expect(html.indexOf('data-seo-static')).toBeLessThan(html.indexOf('</head>'))
  })

  it('escapes attribute values and keeps JSON-LD from closing its script tag', () => {
    vi.stubEnv('SITE_URL', 'https://example.org/?a="b"&c=<d>')
    const html = renderHeadHtml('/about')

    expect(html).not.toContain('"b"&c')
    expect(html).toContain('&quot;b&quot;&amp;c=&lt;d&gt;')
    expect(html.match(/<\/script>/g)).toHaveLength(1)
  })

  it('prerenders every static route except the ones that ship their own file', () => {
    expect(getPrerenderRoutes()).toEqual(
      expect.arrayContaining(['/', '/about', '/compliance', '/governance'])
    )
    expect(getPrerenderRoutes()).not.toContain('/451')
    expect(getSkippedRoutes()).toEqual(['/451'])
  })

  it('gives /index.html (a second write of the home page file) the home head, not noindex', () => {
    vi.stubEnv('SITE_URL', SITE)
    const html = injectSeoHead(shell, routeToSeoPath('/index.html'))

    expect(html).toContain('content="index, follow')
    expect(html).toContain(`<link rel="canonical" href="${SITE}/" data-seo-static>`)
    expect(routeToSeoPath('/200.html')).toBeNull()
    expect(routeToSeoPath('/404.html')).toBe('/404')
    expect(routeToSeoPath('/about')).toBe('/about')
  })
})

describe('robots.txt and sitemap.xml', () => {
  it('lists only indexable pages in the sitemap and points robots.txt at it', () => {
    vi.stubEnv('SITE_URL', SITE)
    const sitemap = buildSitemapXml()
    const locs = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1])

    expect(locs).toEqual([
      `${SITE}/`,
      `${SITE}/about`,
      `${SITE}/compliance`,
      `${SITE}/nova`,
      `${SITE}/governance`
    ])
    expect(buildRobotsTxt()).toContain(`Sitemap: ${SITE}/sitemap.xml`)
    expect(buildRobotsTxt()).toMatch(/^User-agent: \*\nAllow: \//)
  })

  it('skips the sitemap without SITE_URL', () => {
    vi.stubEnv('SITE_URL', '')

    expect(buildSitemapXml()).toBeNull()
    expect(buildRobotsTxt()).not.toContain('Sitemap:')
  })
})
