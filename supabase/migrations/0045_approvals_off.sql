-- =====================================================================
-- 0045: switch off all approval policies.
-- Block 1 hides the Approvals screen, so nobody can request or decide an approval. The approval gate (0022, trigger
-- approval_gate on sales_orders) only blocks when a policy is active, so deactivating the policies keeps status changes free.
-- Data only: re-enabling is a data change (Admin: set approval_policies.active = true again).
-- Roll back: update approval_policies set active = true where name = 'Low margin';  (any other policy that was active: set it back too)
-- =====================================================================
update approval_policies set active = false where active;
