-- Apply independently to an existing database, outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_flight_observations_position_time
    ON flight_observations (position_updated_at_utc)
    WHERE position_updated_at_utc IS NOT NULL;
