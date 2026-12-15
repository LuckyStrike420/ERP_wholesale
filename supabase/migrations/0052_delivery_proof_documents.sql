-- =====================================================================
-- 0052: proof of delivery and statement of arrival made in the app
-- =====================================================================
-- Two more document types beside the packing list and the delivery note, filled from the order like those:
-- - proof_of_delivery (POD-…): signed by the receiver when we deliver (DAP / DDP)
-- - arrival_statement (SOA-…): the buyer's statement that the goods arrived in another EU country, for 0% VAT on an
--   EXW / FCA delivery (Art. 45a Implementing Regulation (EU) 282/2011)
-- draft_document() is 0035's version plus these types and a few header fields (invoice, VAT numbers, destination).
-- A made document does not complete the "Proof of delivery" step: that waits for the signed scan in its slot.
--
-- Rollback: delete from generated_documents where doc_type in ('proof_of_delivery','arrival_statement'); put back the
-- check (doc_type in ('packing_list','delivery_note')) and draft_document() from 0035.

alter table generated_documents drop constraint if exists generated_documents_doc_type_check;
alter table generated_documents add constraint generated_documents_doc_type_check
  check (doc_type in ('packing_list','delivery_note','proof_of_delivery','arrival_statement'));

create or replace function draft_document(p_order uuid, p_type text) returns jsonb
language plpgsql stable set search_path = public as $$
declare o record; c record; sh record; n int; base text; result jsonb; mode text;
begin
  if p_type not in ('packing_list','delivery_note','proof_of_delivery','arrival_statement') then raise exception 'Unknown document type %', p_type; end if;
  select * into o from sales_orders where id = p_order;
  if not found then raise exception 'Order not found'; end if;
  select * into c from customers where id = o.customer_id;
  select s.* into sh from shipment_orders so join shipments s on s.id = so.shipment_id where so.sales_order_id = p_order limit 1;
  -- how it travels: the shipment's type, or, without a shipment, what the terms say (EXW/FCA: the customer collects)
  mode := coalesce(sh.mode, case when coalesce(o.incoterm, o.order_type) in ('EXW','FCA') then 'pickup'
                                 when coalesce(o.incoterm, o.order_type) in ('DAP','DDP') then 'road' else 'sea_container' end);
  base := case p_type when 'packing_list' then 'PL-' when 'delivery_note' then 'DN-' when 'proof_of_delivery' then 'POD-' else 'SOA-' end || coalesce(o.pi_number, 'draft-' || left(o.id::text, 8));
  select count(*) into n from generated_documents where doc_type = p_type and doc_number like base || '%';
  select jsonb_build_object(
    'doc_type', p_type,
    'doc_number', base || case when n > 0 then '-' || (n + 1) else '' end,
    'doc_date', app_today(),
    'shipment_id', sh.id,
    'header', jsonb_build_object(
      'shipper', concat_ws(E'\n', nullif((select value from app_settings where key = 'company_name'), ''), nullif((select value from app_settings where key = 'company_address'), '')),
      'consignee', concat_ws(E'\n', c.name, nullif(c.address, ''), c.country),
      -- collected from our warehouse: the buyer is not an address we deliver to
      'deliver_to', case when mode = 'pickup' then null else concat_ws(E'\n', c.name, nullif(c.address, ''), c.country) end,
      'pickup_address', case when mode = 'pickup' then concat_ws(E'\n', nullif((select value from app_settings where key = 'company_name'), ''), nullif((select value from app_settings where key = 'warehouse_address'), '')) end,
      'pi_number', o.pi_number, 'customer_po', o.customer_po,
      'terms', concat_ws(' ', coalesce(o.incoterm, o.order_type), nullif(o.delivery_place, '')),
      'mode', mode,
      'forwarder', coalesce(sh.forwarder, sh.carrier), 'carrier', sh.carrier, 'tracking_number', sh.tracking_number,
      'cmr_number', sh.cmr_number, 'pallets', sh.pallets, 'collected_by', sh.collected_by, 'vehicle_plate', sh.vehicle_plate,
      'container_number', sh.container_number, 'seal_number', null, 'bl_number', sh.bl_number,
      'port_loading', nullif(concat_ws(', ', sh.port_loading, sh.port_loading_country), ''), 'port_discharge', nullif(concat_ws(', ', sh.port_discharge, sh.port_discharge_country), ''), 'etd', to_char(sh.etd, 'FMDD Mon YYYY'), 'eta', to_char(sh.eta, 'FMDD Mon YYYY'),
      'shipping_marks', null, 'notes', null)
      -- proof of delivery and statement of arrival: invoice, VAT numbers and where the goods go
      || jsonb_build_object(
      'invoice_number', (select i.invoice_number from invoices i where i.sales_order_id = o.id order by i.invoice_date desc nulls last limit 1),
      'company_vat', nullif((select value from app_settings where key = 'company_vat'), ''),
      'buyer_vat', nullif(trim(c.vat_number), ''),
      'destination_country', country_name(c.country),
      'arrival_place', nullif(concat_ws(', ', nullif(replace(trim(c.address), E'\n', ', '), ''), country_name(c.country)), '')),
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
               'product_id', p.id, 'description', p.name, 'sku', p.sku, 'qty', l.quantity - l.quantity_cancelled,
               'units_per_carton', p.units_per_carton, 'net_kg_carton', p.carton_net_kg, 'gross_kg_carton', p.carton_weight_kg,
               'length_cm', p.carton_length_cm, 'width_cm', p.carton_width_cm, 'height_cm', p.carton_height_cm,
               'cartons', null, 'net_kg', null, 'gross_kg', null, 'cbm', null, 'remarks', null) order by l.line_no)
        from sales_order_lines l join products p on p.id = l.product_id
       where l.sales_order_id = p_order and l.quantity - l.quantity_cancelled > 0), '[]'))
  into result;
  return result;
end $$;
