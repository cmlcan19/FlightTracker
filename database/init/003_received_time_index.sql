-- Used by the consumer's retention cleanup (Retention:Days).
-- The consumer also creates this index automatically on existing databases.
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_flight_observations_received_at
    ON flight_observations (received_at_utc);
