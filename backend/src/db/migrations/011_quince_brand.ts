import { sql, type Kysely } from 'kysely'

/**
 * Register Quince in the brand registry.
 *
 * `products.brand` has a foreign key to `brands`, so ingest rejects a brand's
 * products until its row exists. Fourteen days to start: Quince adds products
 * continuously rather than in dated drops, and each product page is ~1 MB, so a
 * gentle cadence is the polite default. Tune with `pnpm brands set quince ...`.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    insert into brands (slug, display_name, site_url, refresh_frequency, notes)
    values (
      'quince',
      'Quince',
      'https://www.quince.com',
      interval '14 days',
      'Server-rendered page data via the product sitemap; no browser.'
    )
    on conflict (slug) do nothing
  `.execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Only removable while no products reference it; the foreign key enforces that.
  await sql`delete from brands where slug = 'quince'`.execute(db)
}
