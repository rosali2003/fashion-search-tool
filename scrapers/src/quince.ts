/**
 * Quince scraper — server-rendered Next.js data, no browser needed.
 *
 * quince.com is not Shopify (`/products.json` 404s), but every product page is
 * server-rendered with its full data in `__NEXT_DATA__`: title, per-variant price,
 * sizes, the per-colour image gallery, a merchandising classification and the
 * DETAILS / SIZE & FIT copy. So one plain GET per product is enough.
 *
 * Product URLs come from the sitemap (`/sitemap_pdps.xml`), which lists every
 * product page, about 5,500 of them across all departments. robots.txt allows
 * `/women/*`; the only product-ish path it disallows is `/p/*`, which this never
 * requests.
 *
 * Filtering happens twice:
 *
 * 1. By URL slug, before fetching. About half of `/women/` is jewelry, shoes,
 *    bags and sunglasses, and each page is ~1 MB, so a cheap slug check saves
 *    hundreds of pointless requests.
 * 2. By the page's own `classification.division`, after fetching. That is the
 *    authoritative check: clothing is 'Womens' or 'Plus', everything else is
 *    'Accessories'. The slug pass only has to be good enough to save requests.
 *
 * Petite, plus, tall and maternity versions of a garment are separate product
 * pages with the same name and nearly the same photos, so they are skipped:
 * they would show up as duplicates in search.
 */

import { decodeEntities, extractFibers, stripHtml } from './jsonld.js'
import { normalizeSize, normalizeSizes, parseHeightCm } from './types.js'
import type { ScrapedProduct } from './types.js'
import { downloadImages, randomDelay, saveProducts } from './utils.js'

const BRAND = 'quince'
const BASE_URL = 'https://www.quince.com'
const SITEMAP_URL = `${BASE_URL}/sitemap_pdps.xml`
const MAX_PRODUCTS = 100
const MAX_IMAGES = 8

/**
 * Most products allowed from one department (Sweaters, Dresses and Skirts…).
 *
 * The sitemap groups products by line, so taking the first 100 garments in
 * sitemap order would be dominated by whichever department is listed first.
 */
const MAX_PER_DEPARTMENT = 20

/**
 * Quince serves originals at ~1.8 MB. Its image CDN resizes on `w`, and 1200px is
 * still well above what the gallery or the vision pass uses.
 */
const IMAGE_WIDTH = 1200

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
}

/** Divisions that are clothing. Accessories (shoes, bags, jewelry) is not. */
const GARMENT_DIVISIONS = new Set(['womens', 'plus'])

/**
 * Clothing-division departments that are still not wanted. Intimates is mostly
 * underwear multi-packs ("Organic Cotton Hipster (6-pack)"), which the catalog's
 * category rules would file as shorts.
 */
const EXCLUDED_DEPARTMENTS = new Set(['intimates', 'scrubs'])

/** Slug words that are never clothing. Matched as whole hyphen-separated words. */
const NON_GARMENT_SLUG_RE =
  /(^|-)(14k|18k|gold|silver|vermeil|diamond|diamonds|ring|rings|earring|earrings|necklace|bracelet|pendant|charm|hoop|hoops|stud|studs|sunglasses|bag|tote|wallet|wristlet|clutch|crossbody|backpack|sneaker|sneakers|boot|boots|sandal|sandals|loafer|loafers|flat|flats|mule|mules|heel|heels|slingback|slipper|slippers|scarf|hat|beanie|glove|gloves|belt|sock|socks|bra|bralette|underwear|brief|briefs|thong|bikini|swim|swimsuit|pajama|pajamas|robe|watch|keychain)(-|$)/

/** Size-range and maternity duplicates of a garment listed elsewhere. */
const VARIANT_LINE_SLUG_RE = /(^|-)(petite|plus-size|extended-sizes|tall|maternity|nursing)(-|$)/

// ── Page data shapes (only the fields used) ───────────────────────────────────

interface AttributeValue {
  localisedValue?: string
  multiValues?: Array<{ value: string }>
}

interface QuinceVariant {
  id: number
  price: number // dollars
  status?: string
  vdas?: { size?: string; color?: string }
  media?: { mediaList?: string[] }
}

interface PurchaseData {
  title: string
  gender?: string
  productTypeName?: string
  vdas?: Array<{ key: string; values: Array<{ value: string }> }>
  attributeValues?: Record<string, AttributeValue | undefined>
  variants?: QuinceVariant[]
  classification?: Record<string, { name?: string } | undefined>
  selection?: { variantId?: number }
}

interface GalleryData {
  media?: {
    mediaAssets?: Record<string, { media?: { type?: string; content?: { url?: string } } }>
  }
}

// ── Sitemap ───────────────────────────────────────────────────────────────────

async function womenSlugs(): Promise<string[]> {
  const res = await fetch(SITEMAP_URL, { headers: HEADERS })

  if (!res.ok) {
    throw new Error(`sitemap returned HTTP ${res.status}`)
  }

  const xml = await res.text()
  const slugs: string[] = []

  for (const m of xml.matchAll(/<loc>https:\/\/www\.quince\.com\/women\/([^<]+)<\/loc>/g)) {
    const slug = decodeEntities(m[1]).trim()

    if (slug && !slugs.includes(slug)) {
      slugs.push(slug)
    }
  }

  return slugs
}

// ── Page parsing ──────────────────────────────────────────────────────────────

/** Depth-first search for the first object holding `key`. */
function findKey<T>(node: unknown, key: string): T | null {
  if (Array.isArray(node)) {
    for (const v of node) {
      const hit = findKey<T>(v, key)

      if (hit) {
        return hit
      }
    }
  } else if (node && typeof node === 'object') {
    const obj = node as Record<string, unknown>

    if (key in obj && obj[key]) {
      return obj[key] as T
    }

    for (const v of Object.values(obj)) {
      const hit = findKey<T>(v, key)

      if (hit) {
        return hit
      }
    }
  }

  return null
}

function nextData(html: string): unknown {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)

  return m ? JSON.parse(m[1]) : null
}

function listItems(html: string | undefined): string[] {
  if (!html) {
    return []
  }

  return [...html.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => stripHtml(m[1])).filter(Boolean)
}

function richText(av: PurchaseData['attributeValues'], key: string): string | undefined {
  return av?.[key]?.localisedValue
}

/**
 * The fibre composition, read one DETAILS bullet at a time.
 *
 * The whole block cannot go through `extractFibers` at once: the regex takes the
 * first percentage it sees, and a lining bullet ("Fully lined with 100% Cupro")
 * or a certification bullet can come first. Bullets are tried in order, so the
 * shell composition, which Quince lists first, wins.
 *
 * When no bullet carries percentages, the coarse `fabrication` tag ("Cashmere",
 * "Modal/Rayon") is better than nothing: the normaliser can still read a fibre
 * from it, just without the blend.
 */
function materialFrom(details: string[], av: PurchaseData['attributeValues']): string | null {
  for (const line of details) {
    const fibers = extractFibers(line)

    if (fibers) {
      return fibers
    }
  }

  const fabrication = av?.fabrication?.multiValues?.map((v) => v.value).filter(Boolean) ?? []

  return fabrication.length > 0 ? fabrication.join(', ').toLowerCase() : null
}

const SIZE_WORDS: Record<string, string> = {
  'extra extra small': 'XXS',
  'extra small': 'XS',
  small: 'S',
  medium: 'M',
  large: 'L',
  'extra large': 'XL',
  'extra extra large': 'XXL',
}

/** "Model is 5'10" and wearing a size small in black" -> height and size. */
function modelFrom(fitLines: string[]): { heightCm: number | null; size: string | null } {
  const line = fitLines.find((l) => /model is/i.test(l))

  if (!line) {
    return { heightCm: null, size: null }
  }

  const heightCm = parseHeightCm(line)
  // Both phrasings appear: "wearing a size small regular in black" and "in size
  // S". Word sizes are listed longest first so "extra small" is not read as "small".
  const sizeText = line.match(
    /\bsize\s+(extra extra small|extra small|small|medium|extra extra large|extra large|large|[a-z0-9]+)\b/i,
  )?.[1]
  const size = sizeText
    ? (SIZE_WORDS[sizeText.toLowerCase()] ?? normalizeSize(sizeText.replace(/\s+/g, '')))
    : null

  return { heightCm, size }
}

/** Fit copy without the model line, which is already captured as structured data. */
function fitNotesFrom(fitLines: string[]): string | null {
  const notes = fitLines.filter((l) => !/model is/i.test(l))

  return notes.length > 0 ? notes.join(' ') : null
}

function withWidth(url: string): string {
  const u = new URL(url.startsWith('//') ? `https:${url}` : url)

  u.searchParams.set('w', String(IMAGE_WIDTH))

  return u.toString()
}

type Parsed =
  | { ok: true; product: Omit<ScrapedProduct, 'local_image_paths'>; department: string }
  | { ok: false; reason: string }

function parseProductPage(html: string, productUrl: string): Parsed {
  const data = nextData(html)
  const purchase = findKey<PurchaseData>(data, 'productPurchaseV2Data')
  const gallery = findKey<GalleryData>(data, 'productGalleryV2Data')

  if (!purchase) {
    return { ok: false, reason: 'no product data on page' }
  }

  const division = purchase.classification?.division?.name ?? ''
  const department = purchase.classification?.department?.name ?? 'Unknown'

  if (!GARMENT_DIVISIONS.has(division.toLowerCase())) {
    return { ok: false, reason: `division ${division || 'unknown'}` }
  }

  if (EXCLUDED_DEPARTMENTS.has(department.toLowerCase())) {
    return { ok: false, reason: `department ${department}` }
  }

  if (purchase.gender && purchase.gender !== 'female' && purchase.gender !== 'unisex') {
    return { ok: false, reason: `gender ${purchase.gender}` }
  }

  const variants = (purchase.variants ?? []).filter((v) => v.status !== 'INACTIVE')

  if (variants.length === 0) {
    return { ok: false, reason: 'no active variants' }
  }

  // The colour the page opens on. Its gallery is one colourway, which is what the
  // vision pass expects: mixing colourways makes "what colour is this" ambiguous.
  const selected =
    variants.find((v) => v.id === purchase.selection?.variantId) ??
    variants.find((v) => (v.media?.mediaList?.length ?? 0) > 0) ??
    variants[0]

  const assets = gallery?.media?.mediaAssets ?? {}
  const imageUrls = (selected.media?.mediaList ?? [])
    .map((id) => assets[id]?.media)
    .filter((m) => m?.type === 'IMAGE' && m.content?.url)
    .map((m) => withWidth(m!.content!.url!))
    .slice(0, MAX_IMAGES)

  if (imageUrls.length === 0) {
    return { ok: false, reason: 'no images' }
  }

  const av = purchase.attributeValues
  const details = listItems(richText(av, 'details'))
  const fitLines = listItems(richText(av, 'sizeAndFit'))
  const description = stripHtml(richText(av, 'description') ?? '')
  const model = modelFrom(fitLines)

  const sizeValues =
    purchase.vdas?.find((d) => d.key === 'size')?.values.map((v) => v.value) ??
    variants.map((v) => v.vdas?.size)

  // Description plus the non-material details, so search can match on "button
  // front" or "lined" — Quince puts most garment facts in the bullets.
  const fullDescription = [description, ...details].filter(Boolean).join(' ') || null

  return {
    ok: true,
    department,
    product: {
      brand: BRAND,
      name: decodeEntities(purchase.title).trim(),
      description: fullDescription,
      material: materialFrom(details, av),
      price_cents: Number.isFinite(selected.price) ? Math.round(selected.price * 100) : null,
      product_url: productUrl,
      image_urls: imageUrls,
      scraped_at: new Date().toISOString(),
      size_range: normalizeSizes(sizeValues),
      model_height_cm: model.heightCm,
      model_size: model.size,
      fit_notes: fitNotesFrom(fitLines),
    },
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function scrapeQuince(maxProducts: number): Promise<ScrapedProduct[]> {
  const slugs = await womenSlugs()
  const candidates = slugs.filter(
    (s) => !NON_GARMENT_SLUG_RE.test(s) && !VARIANT_LINE_SLUG_RE.test(s),
  )

  console.log(
    `Sitemap: ${slugs.length} women's pages, ${candidates.length} left after skipping accessories and size-range duplicates.`,
  )

  const products: ScrapedProduct[] = []
  const perDepartment = new Map<string, number>()
  const seenNames = new Set<string>()
  const rejected = new Map<string, number>()
  let fetched = 0

  for (const slug of candidates) {
    if (products.length >= maxProducts) {
      break
    }

    const productUrl = `${BASE_URL}/women/${slug}`

    let html: string

    try {
      const res = await fetch(productUrl, { headers: HEADERS })

      fetched++

      if (!res.ok) {
        console.warn(`  ✗ ${slug}: HTTP ${res.status}`)

        // Repeated 403/429 means the site is pushing back: stop rather than hammer.
        if (res.status === 403 || res.status === 429) {
          console.error('  Quince is refusing requests; stopping early.')
          break
        }

        continue
      }

      html = await res.text()
    } catch (e) {
      console.warn(`  ✗ ${slug}: ${e}`)
      continue
    }

    let parsed: Parsed

    try {
      parsed = parseProductPage(html, productUrl)
    } catch (e) {
      parsed = { ok: false, reason: `parse error: ${e}` }
    }

    if (!parsed.ok) {
      rejected.set(parsed.reason, (rejected.get(parsed.reason) ?? 0) + 1)
      await randomDelay(600, 1500)
      continue
    }

    const { product, department } = parsed
    const nameKey = product.name.toLowerCase()
    const count = perDepartment.get(department) ?? 0

    if (seenNames.has(nameKey) || count >= MAX_PER_DEPARTMENT) {
      await randomDelay(600, 1500)
      continue
    }

    seenNames.add(nameKey)
    perDepartment.set(department, count + 1)

    console.log(
      `  Processing: ${product.name} [${department}] (${product.image_urls.length} images)`,
    )
    const localPaths = await downloadImages(product.image_urls, BRAND, slug, productUrl)

    products.push({ ...product, local_image_paths: localPaths })

    await randomDelay(1000, 2500)
  }

  console.log(`\nFetched ${fetched} product pages to keep ${products.length} women's garments.`)

  if (rejected.size > 0) {
    console.log(`Skipped after fetching: ${[...rejected].map(([r, n]) => `${r} ×${n}`).join(', ')}`)
  }

  console.log(`By department: ${[...perDepartment].map(([d, n]) => `${d} ${n}`).join(', ')}`)

  return products
}

async function run() {
  console.log('Quince scraper starting (Next.js page data, no browser)...')
  const max = Number(process.env.QUINCE_MAX) || MAX_PRODUCTS
  const products = await scrapeQuince(max)

  if (products.length === 0) {
    console.error('No products scraped — Quince may have changed its page data.')
    console.error(`Check that ${BASE_URL}/women/<slug> still has a __NEXT_DATA__ script.`)
    process.exit(1)
  }

  saveProducts(BRAND, products)
}

run().catch((e) => {
  console.error(e)
  process.exit(1)
})
