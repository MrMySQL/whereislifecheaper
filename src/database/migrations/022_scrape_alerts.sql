-- One notification per supermarket across the scrape and freshness workflows.
CREATE TABLE IF NOT EXISTS scrape_alerts (
    supermarket_id INTEGER PRIMARY KEY REFERENCES supermarkets(id) ON DELETE CASCADE,
    notified_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
