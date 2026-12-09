-- =====================================================================
-- 0045: switch off all approval policies.
-- Block 1 hides the Approvals screen, so nobody can request or decide an approval. The approval gate (0022, trigger
-- approval_gate on sales_orders) only blocks when a policy is active, so deactivating the policies keeps status changes free.
-- Data only. The Admin approvals screen is hidden, so re-enabling is SQL only: set approval_policies.active = true again.
-- Roll back: update approval_policies set active = true where id = '<id recorded in docs/MIGRATIONS.md when applied>';  (repeat per policy that was active)
-- =====================================================================
update approval_policies set active = false where active;
