import { query } from '../config/database';

/**
 * Scheduled checks share an incident until the retailer recovers. The upsert
 * claims the alert atomically even if the two GitHub schedules overlap.
 * Manual runs, pipeline failures and a complete outage must always fail.
 */
export async function shouldAlert(
  affected: string[],
  total: number,
  event = process.env.GITHUB_EVENT_NAME
): Promise<boolean> {
  if (total === 0 || affected.length === total) return true;
  if (!affected.length) return false;
  if (event !== 'schedule') return true;

  const { rows } = await query<{ supermarket_id: number }>(
    `INSERT INTO scrape_alerts (supermarket_id)
     SELECT DISTINCT id FROM unnest($1::int[]) AS stores(id) ORDER BY id
     ON CONFLICT (supermarket_id) DO UPDATE SET notified_at = CURRENT_TIMESTAMP
     WHERE scrape_alerts.notified_at <= CURRENT_TIMESTAMP - INTERVAL '7 days'
        OR EXISTS (
          SELECT 1 FROM scrape_logs l
          WHERE l.supermarket_id = scrape_alerts.supermarket_id
            AND l.status = 'success' AND l.products_scraped > 0
            AND l.completed_at > scrape_alerts.notified_at
        )
     RETURNING supermarket_id`,
    [affected]
  );
  if (rows.length) {
    console.error('New or weekly grocery alerts for supermarket IDs', rows.map(r => r.supermarket_id));
    return true;
  }
  console.warn(`::warning::Ongoing grocery failures for supermarket IDs ${affected.join(', ')}. Already alerted this week.`);
  return false;
}
