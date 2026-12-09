import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isHidden } from '../web/src/app/hidden.ts';

test('hidden modules: unused pages are hidden, kept ones are not', () => {
  for (const p of ['/approvals', '/approvals/all', '/reports', '/reports/custom/abc', '/commissions', '/commissions/12ab',
                   '/prices', '/prices/new', '/customers/health', '/admin/permissions', '/admin/approvals', '/admin/approvals/new'])
    assert.equal(isHidden(p), true, p);
  for (const p of ['/', '/orders', '/orders/26169', '/customers', '/customers/jml', '/payments', '/tasks', '/costs/new', '/costs/abc',
                   '/stock/assemblies', '/admin', '/admin/validation-rules', '/admin/document-slots', '/products/x', '/pricesx'])
    assert.equal(isHidden(p), false, p);
});
