import { Page } from 'playwright';
import { ScraperConfig } from '../../types/scraper.types';
import { ArbuzScraper, arbuzConfig } from '../kazakhstan/ArbuzScraper';
import { WoolworthsScraper, woolworthsConfig } from '../australia/WoolworthsScraper';

jest.mock('../../config/env', () => ({ config: { scraper: { timeout: 1000 } } }));
jest.mock('../../utils/logger', () => {
  const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  return { logger: log, createPrefixedLogger: () => log };
});

function config(defaults: Partial<ScraperConfig>): ScraperConfig {
  return { ...defaults, supermarketId: '1', categories: defaults.categories!.slice(0, 1),
    maxRetries: 1, waitTimes: { pageLoad: 0, dynamicContent: 0, betweenRequests: 0 } } as ScraperConfig;
}

afterEach(() => jest.restoreAllMocks());

it('renews an expired Arbuz session and resumes the failed page', async () => {
  let active = false;
  const urls: string[] = [];
  jest.spyOn(global, 'fetch').mockImplementation(async input => {
    urls.push(String(input));
    if (!active) return new Response('', { status: 401 });
    return Response.json({ data: { products: { data: [
      { id: '12', name: 'Tea', priceActual: 500, measure: 'шт', isAvailable: true, uri: '/tea' },
    ] } } });
  });
  const scraper = new class extends ArbuzScraper {
    constructor() {
      super(config(arbuzConfig));
      this.page = {
        goto: async () => { active = true; return { status: () => 200 }; },
        evaluate: async (fn: (url: string) => unknown, url: string) => fn(url),
      } as unknown as Page;
    }
    protected async handleAntiBot() {}
  }();
  expect(await scraper.scrapeProductList()).toMatchObject([{ name: 'Tea', price: 500 }]);
  expect(scraper.getCategoryStats().failed).toBe(0);
  const first = 'https://arbuz.kz/api/v1/shop/catalog/225164?where[available][e]=0&limit=40&page=1';
  expect(urls).toEqual([first, first]);
});

function woolworths(status: number, permanent = false) {
  let renewed = false;
  return new class extends WoolworthsScraper {
    constructor() {
      super(config(woolworthsConfig));
      this.page = {
        goto: async () => { renewed = true; return { status: () => 200 }; },
        waitForTimeout: async () => {}, $: async () => null,
        evaluate: async () => renewed && !permanent
          ? { ok: true, status: 200, body: JSON.stringify({ Success: true, TotalRecordCount: 1,
              Bundles: [{ Products: [{ Stockcode: 3, Name: 'Pear', Price: 1.5 }] }] }) }
          : { ok: status === 200, status, body: '<HTML><HEAD><title>Unavailable</title></HEAD></HTML>' },
      } as unknown as Page;
    }
  }();
}

it.each([503, 200])('recovers a Woolworths HTML response (HTTP %i) before retrying', async status => {
  const scraper = woolworths(status);
  expect(await scraper.scrapeProductList()).toMatchObject([{ name: 'Pear', price: 1.5 }]);
});

it('reports persistent HTML as a failed category with HTTP context', async () => {
  const scraper = woolworths(200, true);
  expect(await scraper.scrapeProductList()).toEqual([]);
  expect(scraper.getCategoryErrors()[0].message).toMatch(/HTTP 200.*HTML/);
});

it('stops on an explicit Woolworths access denial', async () => {
  await expect(woolworths(403).scrapeProductList()).rejects.toThrow(/HTTP 403/);
});
