import { createIsolatedDatabase, runTeardown } from '../../database/__tests__/isolatedDatabase';

const integration = process.env.TEST_DATABASE_URL ? describe : describe.skip;
integration('scheduled grocery alerts', () => {
  let query: typeof import('../../config/database').query;
  let closePool: () => Promise<void>;
  let drop: () => Promise<void>;
  let shouldAlert: typeof import('../scrapeAlerts').shouldAlert;

  beforeAll(async () => {
    const db = await createIsolatedDatabase(process.env.TEST_DATABASE_URL!, 'alerts');
    drop = db.drop;
    process.env.DATABASE_URL = db.url;
    const database = await import('../../config/database');
    ({ query, closePool } = database);
    const { applyMigrations } = await import('../../../scripts/migrate');
    const client = await database.getClient();
    try {
      await applyMigrations(client);
    } finally {
      client.release();
    }
    await query(`INSERT INTO countries(name,code,currency_code) VALUES ('Test','ZZ','EUR');
      INSERT INTO supermarkets(country_id,name,website_url,scraper_class)
      SELECT 1, n::text, 'https://test.invalid', 'test' FROM generate_series(1,3) n`);
    ({ shouldAlert } = await import('../scrapeAlerts'));
  }, 30000);
  afterAll(() => runTeardown([closePool, drop]));

  it('shares one alert across overlapping runs, re-arms on success and reminds after a week', async () => {
    const schedule = (...ids: string[]) => shouldAlert(ids, 3, 'schedule');
    expect(await shouldAlert(['1'], 3, 'workflow_dispatch')).toBe(true);
    expect((await Promise.all([schedule('1'), schedule('1')])).sort()).toEqual([false, true]);
    expect(await schedule('1', '2')).toBe(true);
    expect(await schedule('1', '2')).toBe(false);
    await query(`INSERT INTO scrape_logs(supermarket_id,started_at,completed_at,status,products_scraped)
                 VALUES(1,now(),now(),'partial',50)`);
    expect(await schedule('1')).toBe(false);
    expect(await shouldAlert(['1'], 3, 'workflow_dispatch')).toBe(true);
    expect(await shouldAlert(['1', '2'], 2, 'schedule')).toBe(true);
    await query(`INSERT INTO scrape_logs(supermarket_id,started_at,completed_at,status,products_scraped)
                 VALUES(1,now(),now(),'success',50)`);
    expect(await schedule('1')).toBe(true);
    expect(await schedule('1')).toBe(false);
    await query("UPDATE scrape_alerts SET notified_at = now() - interval '7 days' WHERE supermarket_id = 2");
    expect(await schedule('2')).toBe(true);
    expect(await schedule('2')).toBe(false);
  });
});
