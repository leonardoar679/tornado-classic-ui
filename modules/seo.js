/**
 * Build-time SEO for the static (ssr: false) site:
 *  - prerenders each static route to its own HTML file (compliance.html, about.html, ...)
 *    instead of serving every URL the same index.html, and writes that route's
 *    title, description, canonical, social tags and structured data into it
 *  - writes robots.txt and sitemap.xml to the site root
 * The metadata itself lives in services/seo.js.
 */
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defineNuxtModule, useLogger } from '@nuxt/kit'

import {
  buildRobotsTxt,
  buildSitemapXml,
  getPrerenderRoutes,
  getSiteUrl,
  getSkippedRoutes,
  injectSeoHead,
  routeToSeoPath
} from '../services/seo.js'

export default defineNuxtModule({
  meta: { name: 'seo' },
  setup(_, nuxt) {
    const logger = useLogger('seo')

    nuxt.hook('nitro:config', (config) => {
      config.prerender ||= {}
      config.prerender.routes = [...new Set([...(config.prerender.routes || []), ...getPrerenderRoutes()])]
      // `nuxt generate` also adds every static page by itself; keep routes that ship
      // their own file (static/451.html) from being overwritten by the app shell
      const skip = getSkippedRoutes()
      config.prerender.ignore = [...(config.prerender.ignore || []), (route) => skip.includes(route)]
      // /compliance -> compliance.html (not compliance/index.html): static hosts then
      // serve the URL the app links to without a trailing-slash redirect
      config.prerender.autoSubfolderIndex = false
    })

    nuxt.hook('nitro:init', (nitro) => {
      nitro.hooks.hook('prerender:generate', (route) => {
        if (route.error || typeof route.contents !== 'string' || !route.fileName?.endsWith('.html')) {
          return
        }
        route.contents = injectSeoHead(route.contents, routeToSeoPath(route.route))
      })
    })

    nuxt.hook('nitro:build:public-assets', async (nitro) => {
      const publicDir = nitro.options.output.publicDir
      await writeFile(join(publicDir, 'robots.txt'), buildRobotsTxt())

      const sitemap = buildSitemapXml()
      if (sitemap) {
        await writeFile(join(publicDir, 'sitemap.xml'), sitemap)
      }
      if (!getSiteUrl()) {
        logger.warn(
          'SITE_URL is not set: canonical links, social preview images and sitemap.xml were left out. ' +
            'Set it to the production origin, e.g. SITE_URL=https://example.org'
        )
      }
    })
  }
})
