/**
 * Sites for the agent's navigation scope. A "site" is the registrable domain (`naver.com` for
 * `m.blog.naver.com`, `example.co.kr` for `shop.example.co.kr`), or the host itself for IPs and
 * single-label hosts like `localhost`. Ports and http/https don't make a different site.
 */

/** Second-level labels under which a country code TLD registers domains (co.kr, com.au, ...). */
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'go', 'ac', 'or', 'ne', 're', 'gov', 'edu', 'pe', 'ltd', 'plc', 'mil', 'nhs'])

export function siteOfHost(host: string): string {
  const h = host.toLowerCase().replace(/\.$/, '')
  if (!h.includes('.') || /^[\d.]+$/.test(h) || h.includes(':')) return h
  const labels = h.split('.')
  const n = labels.length
  if (n >= 3 && labels[n - 1].length === 2 && SECOND_LEVEL.has(labels[n - 2])) return labels.slice(-3).join('.')
  return labels.slice(-2).join('.')
}

/** The site of an http(s) URL, or null for anything else (about:, data:, the new-tab page...). */
export function siteOf(url: string): string | null {
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    return siteOfHost(u.hostname)
  } catch {
    return null
  }
}

/** Sites the user named in their question: URLs and bare domains (`naver.com`, `www.coupang.com/...`). */
export function sitesInText(text: string): string[] {
  const found = new Set<string>()
  for (const m of text.matchAll(/https?:\/\/[^\s<>"')\]]+/gi)) {
    const site = siteOf(m[0])
    if (site) found.add(site)
  }
  for (const m of text.matchAll(/(?:^|[^\w@.-])((?:[a-z0-9-]+\.)+[a-z]{2,})(?=$|[^\w-])/gi)) {
    const host = m[1]
    // A file name is not a site.
    if (/\.(txt|png|jpe?g|gif|pdf|zip|md|json|csv|html?|js|ts|docx?|xlsx?|pptx?)$/i.test(host)) continue
    found.add(siteOfHost(host))
  }
  return [...found]
}
