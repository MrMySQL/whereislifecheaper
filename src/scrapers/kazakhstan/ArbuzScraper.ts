import { BaseScraper } from '../base/BaseScraper';
import { ProductData, ScraperConfig, CategoryConfig } from '../../types/scraper.types';

/**
 * Arbuz.kz categories configuration
 */
export const arbuzCategories: CategoryConfig[] = [
  { id: '225164', name: 'Fruits & Vegetables', url: '/api/v1/shop/catalog/225164' },
  { id: '225161', name: 'Dairy & Eggs', url: '/api/v1/shop/catalog/225161' },
  { id: '225162', name: 'Meat & Poultry', url: '/api/v1/shop/catalog/225162' },
  { id: '225752', name: 'Fish & Seafood', url: '/api/v1/shop/catalog/225752' },
  { id: '225167', name: 'Deli Meats', url: '/api/v1/shop/catalog/225167' },
  { id: '225183', name: 'Frozen Foods', url: '/api/v1/shop/catalog/225183' },
  { id: '14', name: 'Beverages', url: '/api/v1/shop/catalog/14' },
  { id: '225165', name: 'Bread & Bakery', url: '/api/v1/shop/catalog/225165' },
  { id: '225166', name: 'Snacks & Sweets', url: '/api/v1/shop/catalog/225166' },
  { id: '225169', name: 'Pasta, Rice & Grains', url: '/api/v1/shop/catalog/225169' },
  { id: '225602', name: 'Snacks', url: '/api/v1/shop/catalog/225602' },
  { id: '19', name: 'Baby & Kids', url: '/api/v1/shop/catalog/19' },
  { id: '16', name: 'Household & Cleaning', url: '/api/v1/shop/catalog/16' },
  { id: '224407', name: 'Personal Care', url: '/api/v1/shop/catalog/224407' },
  { id: '20', name: 'Pet Supplies', url: '/api/v1/shop/catalog/20' },
];

/**
 * Arbuz scraper configuration
 */
export const arbuzConfig: Partial<ScraperConfig> = {
  name: 'Arbuz',
  baseUrl: 'https://arbuz.kz',
  categories: arbuzCategories,
  selectors: {
    // Not used for API-based scraping, kept for compatibility
    productCard: '.product-card',
    productName: '.product-title',
    productPrice: '.product-price',
    productImage: '.product-image img',
    productUrl: 'a',
  },
  waitTimes: {
    pageLoad: 5000,
    dynamicContent: 3000,
    betweenRequests: 1500,
  },
  maxRetries: 3,
  concurrentPages: 1,
};

/**
 * Arbuz.kz API response types
 */
interface ArbuzApiResponse {
  data: {
    id: string;
    name: string;
    products: {
      data: ArbuzProduct[];
    };
    catalogs?: ArbuzCatalog[];
  };
  $layout?: unknown;
}

interface ArbuzCatalog {
  id: string;
  name: string;
  uri: string;
}

interface ArbuzProduct {
  id: string;
  name: string;
  brandName?: string;
  measure: string; // 'шт', 'кг', 'г', 'л', 'мл'
  weight?: string;
  priceActual: number;
  pricePrevious?: number;
  discount?: string;
  isAvailable: boolean;
  uri: string;
  image?: string;
  barcode?: string;
}

/**
 * Scraper for Arbuz.kz Kazakhstan (arbuz.kz)
 * Uses the REST API for efficient data extraction
 * Browser context is needed to establish session and obtain auth token
 */
export class ArbuzScraper extends BaseScraper {
  private readonly API_BASE = 'https://arbuz.kz/api/v1';
  private readonly CITY = 'almaty'; // Hardcoded to Almaty (largest city)

  constructor(config: ScraperConfig) {
    super(config);
  }

  /**
   * Initialize the scraper with browser (needed to establish session)
   */
  async initialize(): Promise<void> {
    this.logger.info(`Initializing Arbuz.kz API scraper...`);
    this.startTime = Date.now();

    // Launch browser to handle session establishment
    await this.launchBrowser();
    this.page = await this.createPage({ useBrowserUserAgent: true });

    await this.establishSession();
    this.logger.info('Arbuz.kz API scraper initialized');
  }

  private async establishSession(): Promise<void> {
    if (!this.page) throw new Error('Page not initialized');
    this.logger.info('Navigating to Arbuz.kz homepage to establish session...');
    const response = await this.page.goto(`${this.config.baseUrl}/ru/${this.CITY}`, { waitUntil: 'domcontentloaded' });
    if (response && response.status() >= 400) {
      throw new Error(`Arbuz storefront HTTP ${response.status()}`);
    }
    await this.waitForDynamicContent();

    // Handle any anti-bot measures
    await this.handleAntiBot();
  }

  /**
   * Scrape a single category using REST API
   */
  protected async scrapeCategory(category: CategoryConfig): Promise<ProductData[]> {
    return this.scrapeCategoryViaApi(category);
  }

  /**
   * Scrape a single category using REST API with pagination
   */
  private async scrapeCategoryViaApi(category: CategoryConfig): Promise<ProductData[]> {
    const { id: categoryId, name: categoryName } = category;
    const products: ProductData[] = [];
    let page = 1;
    const limit = 40;
    let hasMore = true;

    while (hasMore) {
      try {
        await this.waitBetweenRequests();

        const pageData = await this.fetchCategoryPage(categoryId, page, limit);

        // API response structure: { data: { products: { data: [...] }, ... }, $layout: ... }
        const productsArray = pageData.data?.products?.data;
        if (!Array.isArray(productsArray)) {
          throw new Error('Unexpected API response: no products array');
        }

        if (productsArray.length === 0) {
          hasMore = false;
          break;
        }

        const pageProducts = this.parseProducts(productsArray);

        // Save products after each page via callback
        if (this.onPageScraped && pageProducts.length > 0) {
          const savedCount = await this.onPageScraped(pageProducts, {
            categoryId,
            categoryName,
            pageNumber: page,
            totalProductsOnPage: pageProducts.length,
          });
          this.logger.info(
            `Page ${page} of ${categoryName}: Saved ${savedCount}/${pageProducts.length} products`
          );
        }

        products.push(...pageProducts);

        // Check if we should continue pagination
        if (productsArray.length < limit) {
          hasMore = false;
        } else {
          page++;
        }
      } catch (error) {
        // Giving the category up; BaseScraper decides whether that lost it
        // or truncated it.
        this.failCategory(category, error, this.categoryPageUrl(categoryId, page, limit));
        hasMore = false;
      }
    }

    this.logger.info(`Category ${categoryName}: Scraped ${products.length} products across ${page} pages`);
    return products;
  }

  /**
   * Fetch a single category page from the API using browser context
   */
  private async fetchCategoryPage(
    categoryId: string,
    page: number,
    limit: number
  ): Promise<ArbuzApiResponse> {
    if (!this.page) {
      throw new Error('Page not initialized');
    }

    const url = this.categoryPageUrl(categoryId, page, limit);

    // Keep catalog requests in the same browser session as the Almaty storefront.
    const request = () => this.page!.evaluate(async (catalogUrl: string) => {
      const res = await fetch(catalogUrl, {
        headers: { Accept: 'application/json', 'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8' },
        signal: AbortSignal.timeout(30000),
      });
      return { status: res.status, statusText: res.statusText, data: res.ok ? await res.json() : null };
    }, url);
    let response = await request();
    // Sessions can expire hundreds of pages into a run. Renew through the
    // normal storefront once, retaining the exact category and page.
    if (response.status === 401) {
      await this.establishSession();
      response = await request();
    }
    if (!response.data) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`);
    }
    return response.data as ArbuzApiResponse;
  }

  private categoryPageUrl(categoryId: string, page: number, limit: number): string {
    return `${this.API_BASE}/shop/catalog/${categoryId}?where[available][e]=0&limit=${limit}&page=${page}`;
  }

  /**
   * Parse API product data into ProductData format
   */
  private parseProducts(apiProducts: ArbuzProduct[]): ProductData[] {
    const products: ProductData[] = [];

    if (!apiProducts || !Array.isArray(apiProducts)) {
      // logError, not a warning: a category that ends with no products after
      // this must count as lost, and BaseScraper only sees the error buffer.
      this.logError('Unexpected API response: no products array');
      return products;
    }

    for (const item of apiProducts) {
      try {
        // Skip unavailable products
        if (!item.isAvailable) {
          continue;
        }

        const price = item.priceActual;
        const originalPrice = item.pricePrevious && item.pricePrevious > 0
          ? item.pricePrevious
          : undefined;
        const isOnSale = !!originalPrice && originalPrice > price;

        // Parse unit information from measure field
        const { unit, unitQuantity } = this.parseUnit(item.measure, item.weight, item.name);

        // Build product URL
        const productUrl = item.uri.startsWith('http')
          ? item.uri
          : `${this.config.baseUrl}${item.uri}`;

        // Build image URL with proper dimensions (replace %w and %h placeholders)
        let imageUrl: string | undefined;
        if (item.image) {
          const processedImage = item.image
            .replace(/%w/g, '200')
            .replace(/%h/g, '200');
          imageUrl = processedImage.startsWith('http')
            ? processedImage
            : `${this.config.baseUrl}${processedImage}`;
        }

        const product: ProductData = {
          name: item.name,
          price,
          currency: 'KZT',
          originalPrice,
          isOnSale,
          imageUrl,
          productUrl,
          brand: item.brandName,
          unit,
          unitQuantity,
          isAvailable: true,
          externalId: item.id,
        };

        products.push(product);
        this.productsScraped++;
      } catch (error) {
        this.productsFailed++;
        this.logger.debug(`Failed to parse product: ${item.name}`, error);
      }
    }

    return products;
  }

  /**
   * Parse Arbuz unit format to standard format
   * Russian units: шт (pieces), кг (kg), г (g), л (l), мл (ml)
   */
  private parseUnit(
    measure: string,
    weight?: string,
    name?: string
  ): { unit?: string; unitQuantity?: number } {
    // Map Russian units to standard units
    const unitMap: Record<string, string> = {
      'шт': 'pieces',
      'кг': 'kg',
      'г': 'g',
      'л': 'l',
      'мл': 'ml',
    };

    const unit = unitMap[measure] || measure;

    // Try to extract quantity from weight field (e.g., "1 шт", "500 г", "1.5 кг")
    if (weight) {
      const quantityMatch = weight.match(/^([\d.,]+)\s*/);
      if (quantityMatch) {
        const quantity = parseFloat(quantityMatch[1].replace(',', '.'));
        if (!isNaN(quantity)) {
          return { unit, unitQuantity: quantity };
        }
      }
    }

    // Try to extract quantity from product name (e.g., "Молоко 1 л", "Сахар 1 кг")
    if (name) {
      // Match patterns like "500 г", "1 кг", "1.5 л", "250 мл"
      const nameMatch = name.match(/([\d.,]+)\s*(кг|г|л|мл|шт)/i);
      if (nameMatch) {
        const quantity = parseFloat(nameMatch[1].replace(',', '.'));
        const extractedUnit = unitMap[nameMatch[2].toLowerCase()] || nameMatch[2].toLowerCase();
        if (!isNaN(quantity)) {
          return { unit: extractedUnit, unitQuantity: quantity };
        }
      }
    }

    // Default to 1 for pieces
    if (unit === 'pieces') {
      return { unit, unitQuantity: 1 };
    }

    return { unit, unitQuantity: undefined };
  }

  /**
   * Scrape detailed product information (not needed for API-based scraping)
   */
  async scrapeProductDetails(url: string): Promise<ProductData> {
    // For API-based scraping, we get all details from the list endpoint
    // This method is kept for interface compatibility
    throw new Error(`scrapeProductDetails not implemented for API-based scraper. URL: ${url}`);
  }

  /**
   * Cleanup resources
   */
  async cleanup(): Promise<void> {
    this.logger.info(`Cleaning up Arbuz.kz API scraper...`);
    await this.closeBrowser();

    const stats = this.getStats();
    this.logger.info('Arbuz.kz scraping completed:', stats);
  }
}
