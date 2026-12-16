/**
 * Product page: the batches in stock with their € purchase price (the batch on the order line decides), and the
 * customers with their own price for this product. The standard $ and € prices stay in the form above.
 */
import { useRows } from "@/app/store";
import { Link } from "@/app/router";
import { customerPath } from "@/app/paths";
import { Pill, Section } from "@/app/ui";
import { date, money, pct, qty } from "@/app/format";
import { MarginCell } from "@/modules/parties/CustomerPrices";

const th = "px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-gray-500";
const td = "px-3 py-2 tabular-nums";

export function ProductPrices({ product }: { product: any }) {
  const batches = useRows("v_batches_in_stock", { eq: { product_id: product.id } }).rows
    .slice().sort((a, b) => Number(b.ships_next) - Number(a.ships_next) || String(a.received_date ?? "9999").localeCompare(String(b.received_date ?? "9999")));
  const prices = useRows("v_customer_prices", { eq: { product_id: product.id } }).rows;
  const std = product.sale_price_exw != null ? Number(product.sale_price_exw) : null;

  const costOf = (b: any, price: number) => {
    const basis = b.cost_basis != null ? Number(b.cost_basis) : null, share = b.share_above_basis != null ? Number(b.share_above_basis) : 0;
    if (basis == null && !share) return null;
    return (basis ?? 0) + (price - (basis ?? 0)) * share + Number(b.landed_per_unit ?? 0);
  };
  const purchase = (b: any) => b.cost_basis == null ? null : Number(b.cost_basis);

  const main = prices.filter(r => r.moq == null);
  const steps = (r: any) => prices.filter(x => x.moq != null && x.customer_id === r.customer_id && x.order_type === r.order_type).sort((a, b) => a.moq - b.moq);
  const onlySteps = prices.filter(x => x.moq != null && !main.some(r => r.customer_id === x.customer_id && r.order_type === x.order_type));
  const listed = [...main, ...onlySteps.filter((x, i, a) => a.findIndex(y => y.customer_id === x.customer_id && y.order_type === x.order_type) === i)]
    .sort((a, b) => a.customer_name.localeCompare(b.customer_name) || a.order_type.localeCompare(b.order_type));
  const cur = (t: string) => t === "EXW" ? "EUR" : "USD";

  return <>
    {batches.length > 0 && <Section title="Batches in stock · € EXW purchase price" sub="The batch on the order line decides the purchase price. The Prices tab of a customer calculates with the batch that ships next.">
      <div className="overflow-x-auto"><table className="w-full text-sm">
        <thead><tr className="text-left"><th className={th}>Batch</th><th className={th}>Received</th><th className={`${th} text-right`}>In stock</th>
          <th className={`${th} text-right`}>Purchase / pc</th><th className={`${th} text-right`}>Landed costs / pc</th><th className={`${th} text-right`}>Total / pc</th>
          {std != null && <th className={`${th} text-right`}>Margin at standard {money(std, "EUR")}</th>}</tr></thead>
        <tbody>{batches.map(b => {
          const landed = Number(b.landed_per_unit ?? 0); const atStd = std != null ? costOf(b, std) : null;
          const share = b.share_above_basis != null && Number(b.share_above_basis) > 0;
          return <tr key={b.batch_item_id} className="border-t border-gray-100">
            <td className={td}><span className="font-semibold text-gray-900">{b.batch_number}</span> {b.ships_next && <Pill tone="green">ships next</Pill>}</td>
            <td className={td}>{date(b.received_date)}</td>
            <td className={`${td} text-right`}>{qty(b.stock)}</td>
            <td className={`${td} text-right`}>{purchase(b) == null ? <span className="text-amber-700">not set</span> : money(purchase(b), "EUR")}
              <div className="text-[11px] text-gray-500">{share ? `+ ${pct(b.share_above_basis, 0)} of the margin` : "fixed"}</div></td>
            <td className={`${td} text-right`}>{money(landed, "EUR")}{landed === 0 && <div className="text-[11px] text-gray-500">none booked yet</div>}</td>
            <td className={`${td} text-right font-semibold`}>{share ? <span className="font-normal text-gray-500">depends on price</span> : purchase(b) == null ? "–" : money(purchase(b)! + landed, "EUR")}</td>
            {std != null && <td className={`${td} text-right`}>{atStd == null ? "–" : <MarginCell margin={std - atStd} marginPct={std ? (std - atStd) / std : null} cur="EUR" />}</td>}
          </tr>;
        })}</tbody>
      </table></div>
    </Section>}
    <Section title="Customers with their own price" sub={listed.length ? `${new Set(listed.map(r => r.customer_id)).size} customer(s). Prices are set on the customer's Prices tab.` : undefined}>
      {listed.length === 0 ? <p className="px-4 py-6 text-center text-sm text-gray-500">No customer has an own price for this product. Everyone gets the standard price.</p> :
      <div className="overflow-x-auto"><table className="w-full text-sm">
        <thead><tr className="text-left"><th className={th}>Customer</th><th className={th}>Currency</th><th className={`${th} text-right`}>Customer price</th>
          <th className={`${th} text-right`}>vs standard</th><th className={`${th} text-right`}>Margin</th><th className={th}>Quantity price</th></tr></thead>
        <tbody>{listed.map(r => {
          const isMain = r.moq == null; const s = r.standard_price != null ? Number(r.standard_price) : null;
          return <tr key={r.id} className="border-t border-gray-100">
            <td className={td}><Link to={customerPath({ name: r.customer_name }, "?tab=prices")} className="font-medium text-indigo-600 hover:underline">{r.customer_name}</Link></td>
            <td className={td}><Pill tone={r.order_type === "EXW" ? "green" : "sky"}>{r.order_type === "EXW" ? "€ EXW" : "$ FOB"}</Pill></td>
            <td className={`${td} text-right`}>{isMain ? money(r.sale_price, cur(r.order_type)) : "–"}</td>
            <td className={`${td} text-right text-gray-500`}>{isMain && s ? `${Number(r.sale_price) < s ? "−" : "+"}${Math.abs((Number(r.sale_price) - s) / s * 100).toFixed(1)}%` : "–"}</td>
            <td className={`${td} text-right`}>{isMain ? <MarginCell margin={r.margin} marginPct={r.margin_pct} cur={cur(r.order_type)} /> : "–"}</td>
            <td className={td}>{steps(r).map(x => <div key={x.id}>{money(x.sale_price, cur(x.order_type))} from {qty(x.moq)} pcs</div>)}{!steps(r).length && <span className="text-gray-400">—</span>}</td>
          </tr>;
        })}</tbody>
      </table></div>}
    </Section>
  </>;
}
