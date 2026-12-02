import { buildHead, STATIC_SEO_ATTR } from '@/services/seo.js'

/**
 * Keeps <head> SEO tags in sync with `getPath()` (see services/seo.js).
 *
 * The generated HTML carries the first route's tags (modules/seo.js); they are
 * handed over to the head manager here so later updates replace them instead
 * of leaving duplicates behind.
 */
export function useSeoHead(getPath) {
  if (import.meta.client) {
    document.querySelectorAll(`[${STATIC_SEO_ATTR}]`).forEach((el) => el.remove())
  }
  useHead(computed(() => buildHead(getPath())))
}
