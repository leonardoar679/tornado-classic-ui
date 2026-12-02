/**
 * Search and social metadata for every route. One source for both:
 *  - the build: modules/seo.js writes it into each prerendered page's HTML
 *    (what crawlers that do not run JavaScript see) and emits robots.txt and
 *    sitemap.xml
 *  - the app: app.vue keeps <head> in sync on client-side navigation (what
 *    Google sees after rendering)
 *
 * SITE_URL (build-time env, e.g. https://example.org) is the production origin.
 * Canonical links, og:url/og:image and the sitemap need absolute URLs on the
 * real domain, so they are left out when it is not set.
 *
 * Plain ESM with relative imports only: it is loaded by Node at build time.
 */
import { ABOUT_FAQ } from '../constants/about.js'

export const SITE_NAME = 'Tornado Cash'
export const STATIC_SEO_ATTR = 'data-seo-static'

const OG_IMAGE = { path: '/og-image.png', width: 1200, height: 630 }
const OG_IMAGE_ALT = 'Tornado Cash: non-custodial privacy tool for Ethereum'

export const DEFAULT_DESCRIPTION =
  'Tornado Cash is a non-custodial Ethereum privacy tool. Deposit ETH or tokens, then withdraw to any address with a zero-knowledge proof for anonymous transfers.'

// Google ignores the keywords meta tag; kept for other engines and directories.
const KEYWORDS = [
  'Tornado Cash',
  'privacy tool',
  'crypto privacy',
  'anonymous Ethereum transactions',
  'Ethereum mixer',
  'ETH mixer',
  'crypto mixer',
  'anonymity',
  'zero-knowledge proof',
  'zk-SNARK',
  'non-custodial',
  'TORN'
]

/**
 * Static routes. `sitemap: false` pages stay reachable but are not listed;
 * `noindex` pages ask search engines not to index them; `prerender: false`
 * routes get no generated HTML file (e.g. /451 already ships as static/451.html).
 */
export const SEO_PAGES = {
  '/': {
    title: 'Tornado Cash: Private, Non-Custodial Ethereum Transactions',
    description: DEFAULT_DESCRIPTION
  },
  '/about': {
    title: 'What Is Tornado Cash? How the Ethereum Privacy Tool Works',
    description:
      'How Tornado Cash uses zero-knowledge proofs for anonymous Ethereum transactions: deposits, notes, withdrawals, relayers, privacy tips and FAQ.'
  },
  '/compliance': {
    title: 'Tornado Cash Compliance Tool: Prove the Source of Your Funds',
    description:
      'Prove the source of your funds: paste your Tornado Cash note to generate a report linking your deposit and withdrawal for exchanges or auditors.'
  },
  '/nova': {
    title: 'Tornado Cash Nova: Private Transfers of Any Amount',
    description:
      'Tornado Cash Nova on Gnosis Chain: deposit any amount of ETH, send it privately to other users with shielded transfers and withdraw to Ethereum or Gnosis.'
  },
  '/governance': {
    title: 'Tornado Cash Governance: TORN DAO Proposals and Voting',
    description:
      'Browse and vote on Tornado Cash governance proposals. TORN holders decide protocol changes through on-chain voting.'
  },
  '/account': {
    title: 'Note Account | Tornado Cash',
    description: DEFAULT_DESCRIPTION,
    noindex: true
  },
  '/governance/create': {
    title: 'Create Proposal | Tornado Cash Governance',
    description: DEFAULT_DESCRIPTION,
    noindex: true
  },
  '/451': {
    title: 'Unavailable | Tornado Cash',
    description: DEFAULT_DESCRIPTION,
    noindex: true,
    prerender: false
  }
}

export function getSiteUrl() {
  // replaced at build time in the client bundle (see ENV_KEYS in nuxt.config.js)
  const url = process.env.SITE_URL
  return url ? String(url).trim().replace(/\/+$/, '') : ''
}

export function normalizePath(path = '/') {
  const clean = String(path).split(/[?#]/)[0].replace(/\/+$/, '')
  return clean || '/'
}

/**
 * `path` null is the SPA fallback page (200.html) that some hosts serve for any
 * path without its own file: generic and indexable, with no canonical, because
 * the real route is only known once the app runs. Unknown paths otherwise get
 * noindex: they are the 404 page.
 */
export function getPageSeo(path) {
  if (path == null) {
    return { path: null, title: SEO_PAGES['/'].title, description: DEFAULT_DESCRIPTION }
  }

  const p = normalizePath(path)

  if (SEO_PAGES[p]) {
    return { path: p, ...SEO_PAGES[p] }
  }

  if (/^\/governance\/\d+$/.test(p)) {
    return {
      path: p,
      title: 'Governance Proposal | Tornado Cash',
      description: SEO_PAGES['/governance'].description
    }
  }

  // anything else is the 404 page (the SPA host answers every path with 200)
  return { path: p, title: SITE_NAME, description: DEFAULT_DESCRIPTION, noindex: true }
}

export function getPrerenderRoutes() {
  return Object.keys(SEO_PAGES).filter((path) => SEO_PAGES[path].prerender !== false)
}

/**
 * Maps a prerendered route to the page whose head it gets. Generated files
 * that are not plain routes:
 * - /index.html is a second write of the home page file (same as /)
 * - 200.html is the SPA fallback for real routes without their own file
 *   (generic head: null), 404.html the page for missing paths (noindex)
 */
export function routeToSeoPath(route) {
  const special = { '/index.html': '/', '/200.html': null, '/404.html': '/404' }
  return route in special ? special[route] : route
}

export function getSkippedRoutes() {
  return Object.keys(SEO_PAGES).filter((path) => SEO_PAGES[path].prerender === false)
}

export function getSitemapRoutes() {
  return Object.keys(SEO_PAGES).filter(
    (path) => !SEO_PAGES[path].noindex && SEO_PAGES[path].sitemap !== false
  )
}

function absoluteUrl(site, path) {
  return site + (path === '/' ? '/' : path)
}

function getStructuredData(page, site) {
  if (page.path === '/') {
    const website = { '@type': 'WebSite', name: SITE_NAME, description: page.description, inLanguage: 'en' }
    const app = {
      '@type': 'WebApplication',
      name: SITE_NAME,
      description: page.description,
      applicationCategory: 'FinanceApplication',
      operatingSystem: 'Any (web browser)',
      browserRequirements: 'Requires JavaScript and an Ethereum wallet such as MetaMask',
      isAccessibleForFree: true
    }
    if (site) {
      website.url = absoluteUrl(site, '/')
      app.url = absoluteUrl(site, '/')
    }
    return { '@context': 'https://schema.org', '@graph': [website, app] }
  }

  if (page.path === '/about') {
    return {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: ABOUT_FAQ.map(({ question, answer }) => ({
        '@type': 'Question',
        name: question,
        acceptedAnswer: { '@type': 'Answer', text: answer }
      }))
    }
  }

  return null
}

// JSON inside <script>: `<` escaped so content can never close the tag
function toJsonLd(data) {
  return JSON.stringify(data).replace(/</g, '\\u003c')
}

/** Head for a route, in the shape useHead() accepts. */
export function buildHead(path) {
  const page = getPageSeo(path)
  const site = getSiteUrl()

  const meta = [
    { name: 'description', content: page.description },
    { name: 'robots', content: page.noindex ? 'noindex, follow' : 'index, follow, max-image-preview:large' },
    { property: 'og:site_name', content: SITE_NAME },
    { property: 'og:type', content: 'website' },
    { property: 'og:title', content: page.title },
    { property: 'og:description', content: page.description },
    { name: 'twitter:card', content: 'summary_large_image' },
    { name: 'twitter:title', content: page.title },
    { name: 'twitter:description', content: page.description }
  ]
  const link = []

  if (site) {
    const image = site + OG_IMAGE.path
    if (page.path) {
      meta.push({ property: 'og:url', content: absoluteUrl(site, page.path) })
    }
    meta.push(
      { property: 'og:image', content: image },
      { property: 'og:image:width', content: String(OG_IMAGE.width) },
      { property: 'og:image:height', content: String(OG_IMAGE.height) },
      { property: 'og:image:alt', content: OG_IMAGE_ALT },
      { name: 'twitter:image', content: image },
      { name: 'twitter:image:alt', content: OG_IMAGE_ALT }
    )
    if (page.path && !page.noindex) {
      link.push({ rel: 'canonical', href: absoluteUrl(site, page.path) })
    }
  }

  if (page.path === '/') {
    meta.push({ name: 'keywords', content: KEYWORDS.join(', ') })
  }

  const structuredData = getStructuredData(page, site)
  const script = structuredData
    ? [{ key: 'seo-structured-data', type: 'application/ld+json', innerHTML: toJsonLd(structuredData) }]
    : []

  return { title: page.title, meta, link, script }
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function renderAttrs(attrs) {
  return Object.entries(attrs)
    .map(([name, value]) => `${name}="${escapeHtml(value)}"`)
    .join(' ')
}

/** The same head as static HTML, marked so the app can replace it on startup. */
export function renderHeadHtml(path) {
  const { title, meta, link, script } = buildHead(path)
  const mark = STATIC_SEO_ATTR

  return [
    `<title ${mark}>${escapeHtml(title)}</title>`,
    ...meta.map((m) => `<meta ${renderAttrs(m)} ${mark}>`),
    ...link.map((l) => `<link ${renderAttrs(l)} ${mark}>`),
    ...script.map((s) => `<script type="${s.type}" ${mark}>${s.innerHTML}</script>`)
  ].join('\n')
}

/** Puts the route's head into a generated page, replacing any <title>. */
export function injectSeoHead(html, path) {
  const withoutTitle = html.replace(/<title[^>]*>[\s\S]*?<\/title>/i, '')
  return withoutTitle.replace(/<\/head>/i, `${renderHeadHtml(path)}\n</head>`)
}

export function buildRobotsTxt() {
  const site = getSiteUrl()
  const lines = [
    'User-agent: *',
    'Allow: /',
    // large data files (event caches, proving keys) that are not pages
    'Disallow: /events/',
    'Disallow: /trees/',
    'Disallow: /*.zip$'
  ]
  if (site) {
    lines.push('', `Sitemap: ${site}/sitemap.xml`)
  }
  return lines.join('\n') + '\n'
}

export function buildSitemapXml() {
  const site = getSiteUrl()
  if (!site) {
    return null
  }
  const urls = getSitemapRoutes()
    .map((path) => `  <url><loc>${escapeHtml(absoluteUrl(site, path))}</loc></url>`)
    .join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`
}
