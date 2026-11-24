-- =====================================================================
-- 0041: document slots per kind of order, grouped as financial / logistics / artwork.
-- - doc_slots.po_rule: any | with_po (the order is bought on one of our POs) | without_po (sold from own stock)
--   A FOB order is always bought on a PO, so its with_po slots show before the PO exists.
-- - doc_slots.category: financial | logistics | artwork | other (the Documents tab switches between them)
-- - made_in_app also: 'pi' (our PI is sent: the order has a PI#) and 'purchase_order' (our PO exists for the order)
-- - The set from Sander (24 Nov 2026):
--   EXW with PO: customer PO, our PI, our PO, supplier PI, our CI, supplier CI, packing list, CMR, proof of delivery,
--                customer payment proof, our payment proof, other
--   EXW from own stock: customer PO, our PI, our CI, packing list, CMR, proof of delivery, customer payment proof, other
--   FOB: customer PO, our PI, our PO, supplier PI, our CI, supplier CI, packing list, draft BL, telex BL,
--        customer / our deposit payment, customer / our balance payment, printing proofs (artwork)
--   "EXW" covers all terms from NL stock (EXW, FCA, DAP, DDP); DAP/DDP keep the transport invoice.
--   The signed-PI and certificate slots are switched off; files in "PI (signed)" move to "Our PI".
-- Roll back: re-create v_order_doc_slots from 0036, drop the two columns, restore the made_in_app check and the slots.
-- =====================================================================
alter table doc_slots add column po_rule text not null default 'any' check (po_rule in ('any','with_po','without_po'));
alter table doc_slots add column category text not null default 'other' check (category in ('financial','logistics','artwork','other'));
alter table doc_slots drop constraint doc_slots_made_in_app_check;
alter table doc_slots add constraint doc_slots_made_in_app_check check (made_in_app in ('pi','purchase_order','packing_list','delivery_note','invoice'));

insert into doc_slots (code, label, terms, required_from, stored_on, made_in_app, po_rule, category, sort, hint) values
  ('customer_po',              'Customer PO',                '{FOB,EXW,FCA,DAP,DDP}', 'pi_sent',          'order',          null,             'any',     'financial', 10, 'The purchase order the customer sent us'),
  ('our_pi',                   'Our PI',                     '{FOB,EXW,FCA,DAP,DDP}', 'pi_sent',          'order',          'pi',             'any',     'financial', 15, 'Counts as present once the PI is sent from the app; upload a signed copy here if you have one'),
  ('our_po',                   'Our PO',                     '{FOB,EXW,FCA,DAP,DDP}', 'in_production',    'purchase_order', 'purchase_order', 'with_po', 'financial', 20, 'Counts as present once the order is on one of our POs'),
  ('supplier_pi',              'Supplier PI',                '{FOB,EXW,FCA,DAP,DDP}', 'in_production',    'purchase_order', null,             'with_po', 'financial', 25, 'Kept on the purchase order, so every order on that PO shares it'),
  ('commercial_invoice',       'Our commercial invoice',     '{FOB,EXW,FCA,DAP,DDP}', 'shipped',          'order',          'invoice',        'any',     'financial', 30, 'Counts as present once the invoice is registered in the app'),
  ('supplier_ci',              'Supplier commercial invoice','{FOB,EXW,FCA,DAP,DDP}', 'shipped',          'purchase_order', null,             'with_po', 'financial', 35, 'Kept on the purchase order'),
  ('payment_proof',            'Customer payment proof',     '{EXW,FCA,DAP,DDP}',     null,               'order',          null,             'any',     'financial', 40, null),
  ('our_payment_proof',        'Our payment proof',          '{EXW,FCA,DAP,DDP}',     null,               'purchase_order', null,             'with_po', 'financial', 45, 'What we paid the supplier'),
  ('customer_deposit_payment', 'Customer deposit payment',   '{FOB}',                 'deposit_received', 'order',          null,             'any',     'financial', 40, null),
  ('our_deposit_payment',      'Our deposit payment',        '{FOB}',                 'in_production',    'purchase_order', null,             'with_po', 'financial', 42, 'Our deposit to the factory'),
  ('customer_balance_payment', 'Customer balance payment',   '{FOB}',                 'delivered',        'order',          null,             'any',     'financial', 44, null),
  ('our_balance_payment',      'Our balance payment',        '{FOB}',                 'shipped',          'purchase_order', null,             'with_po', 'financial', 46, 'Our balance to the factory'),
  ('packing_list',             'Packing list',               '{FOB,EXW,FCA,DAP,DDP}', 'ready_to_ship',    'order',          'packing_list',   'any',     'logistics', 50, 'Counts as present once a packing list is saved in the app'),
  ('bl',                       'Draft bill of lading',       '{FOB}',                 'shipped',          'shipment',       null,             'any',     'logistics', 60, 'Kept on the shipment, so every order in the container shares it'),
  ('telex_bl',                 'Telex bill of lading',       '{FOB}',                 'delivered',        'shipment',       null,             'any',     'logistics', 62, 'The telex release, kept on the shipment'),
  ('cmr',                      'CMR / waybill',              '{EXW,FCA,DAP,DDP}',     'shipped',          'shipment',       null,             'any',     'logistics', 60, 'Kept on the shipment or pick-up'),
  ('pol',                      'Proof of delivery',          '{EXW,FCA,DAP,DDP}',     'delivered',        'order',          null,             'any',     'logistics', 70, 'Signed by the customer: proof the goods left the Netherlands or arrived'),
  ('transport_invoice',        'Transport invoice',          '{DAP,DDP}',             'delivered',        'order',          null,             'any',     'logistics', 75, 'The forwarder''s or carrier''s invoice'),
  ('other',                    'Other',                      '{FOB,EXW,FCA,DAP,DDP}', null,               'order',          null,             'any',     'other',    900, 'Anything else'),
  -- printing proofs for production in China: optional, switch one to "needed from In production" in Admin when it must be there
  ('art_master_carton',  'Master carton',                '{FOB}', null, 'purchase_order', null, 'any', 'artwork', 200, 'Print proof of the outer (shipping) carton'),
  ('art_inner_carton',   'Inner carton',                 '{FOB}', null, 'purchase_order', null, 'any', 'artwork', 205, 'Print proof of the inner carton'),
  ('art_retail_box',     'Retail box / gift box',        '{FOB}', null, 'purchase_order', null, 'any', 'artwork', 210, 'Print proof of the consumer packaging'),
  ('art_manual',         'Instruction manual',           '{FOB}', null, 'purchase_order', null, 'any', 'artwork', 215, null),
  ('art_rating_label',   'Rating label',                 '{FOB}', null, 'purchase_order', null, 'any', 'artwork', 220, 'Technical data / CE / WEEE label'),
  ('art_product_print',  'Logo / print on the product',  '{FOB}', null, 'purchase_order', null, 'any', 'artwork', 225, 'Silkscreen, embossing or sticker on the product itself'),
  ('art_barcode',        'Barcode / EAN label',          '{FOB}', null, 'purchase_order', null, 'any', 'artwork', 230, null),
  ('art_warning_label',  'Warning & safety labels',      '{FOB}', null, 'purchase_order', null, 'any', 'artwork', 235, 'Polybag warning, choking hazard, safety instructions'),
  ('art_warranty_card',  'Warranty card / insert',       '{FOB}', null, 'purchase_order', null, 'any', 'artwork', 240, null),
  ('art_shipping_marks', 'Shipping marks',               '{FOB}', null, 'purchase_order', null, 'any', 'artwork', 245, 'Side and main marks on the master carton')
on conflict (code) do update set label = excluded.label, terms = excluded.terms, required_from = excluded.required_from, stored_on = excluded.stored_on,
  made_in_app = excluded.made_in_app, po_rule = excluded.po_rule, category = excluded.category, sort = excluded.sort, hint = excluded.hint, active = true;

update attachments set slot = 'our_pi' where slot = 'pi_signed';
update order_doc_waivers w set slot = 'our_pi' where slot = 'pi_signed' and not exists (select 1 from order_doc_waivers x where x.sales_order_id = w.sales_order_id and x.slot = 'our_pi');
update doc_slots set active = false where code in ('pi_signed','certificate');

create or replace view v_order_doc_slots with (security_invoker = true) as
select o.id as sales_order_id, o.pi_number, o.status, ds.code, ds.label, ds.sort, ds.stored_on, ds.made_in_app, ds.hint,
       ds.required_from, rs.label as required_from_label, rs.rank as required_rank,
       (ds.required_from is not null) as is_required,
       (ds.required_from is not null and os.rank >= rs.rank and o.status <> 'cancelled') as due_now,
       f.files, m.made, w.reason as waived_reason,
       case when f.files > 0 or m.made then 'present' when w.sales_order_id is not null then 'waived' else 'missing' end as state,
       ds.category, ds.po_rule
  from sales_orders o
  join order_statuses os on os.code = o.status
  cross join lateral (select exists (select 1 from sales_order_lines l where l.sales_order_id = o.id and l.purchase_order_id is not null) as has_po) hp
  join doc_slots ds on ds.active and coalesce(o.incoterm, o.order_type) = any (ds.terms)
                   and (ds.po_rule = 'any' or (ds.po_rule = 'with_po') = (hp.has_po or coalesce(o.incoterm, o.order_type) = 'FOB'))
  left join order_statuses rs on rs.code = ds.required_from
  left join order_doc_waivers w on w.sales_order_id = o.id and w.slot = ds.code
  cross join lateral (select count(*)::int as files from attachments a where a.slot = ds.code and (
         (a.entity_table = 'sales_orders' and a.entity_id = o.id)
      or (a.entity_table = 'shipments' and a.entity_id in (select x.shipment_id from shipment_orders x where x.sales_order_id = o.id))
      or (a.entity_table = 'purchase_orders' and a.entity_id in (select l.purchase_order_id from sales_order_lines l where l.sales_order_id = o.id and l.purchase_order_id is not null)))) f
  cross join lateral (select case ds.made_in_app
         when 'pi' then o.pi_number is not null and o.status <> 'draft'
         when 'purchase_order' then hp.has_po
         when 'invoice' then exists (select 1 from invoices i where i.sales_order_id = o.id)
         when 'packing_list' then exists (select 1 from generated_documents g where g.sales_order_id = o.id and g.doc_type = 'packing_list')
         when 'delivery_note' then exists (select 1 from generated_documents g where g.sales_order_id = o.id and g.doc_type = 'delivery_note')
         else false end as made) m;
