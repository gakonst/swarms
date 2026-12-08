-- Reconcile pre-per-swarm-wallet gateway contributions into spent_before so
-- D1 remaining matches the live per-swarm wallet spendable balance (pool_left).
update swarms set spent_before = spent_before + max(0, min(
  coalesce((select sum(cast(amount as integer)) from contributions where swarm = swarms.id), 0) - (spent_before + pool_spent + sponsor_spent) - (pool_left + sponsor_left),
  coalesce((select sum(cast(amount as integer)) from contributions where swarm = swarms.id and created_at < 1796680000000), 0) - spent_before
));
