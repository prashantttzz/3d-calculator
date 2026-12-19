import { fmtDate, validUntil, type CustomerQuote } from '../lib/customerQuote';
import { fmtMoney } from '../lib/pricing';

interface Props {
  cq: CustomerQuote;
  /** Shop logo (data: URL); left out of share links to keep them short. */
  logo?: string;
  /** Snapshot of the 3D view. */
  thumb?: string | null;
  className?: string;
}

/** The customer-facing quote: printed to PDF and shown for share links. */
export function QuoteDocument({ cq, logo, thumb, className = '' }: Props) {
  const money = (n: number) => fmtMoney(n, cq.currency);
  const until = validUntil(cq);
  const shopName = cq.shop.name || '3D print quote';

  return (
    <article className={`quote-doc ${className}`} aria-label={`Quote ${cq.no}`}>
      <header className="quote-doc__head">
        <div className="quote-doc__shop">
          {logo ? (
            <img src={logo} alt="" className="quote-doc__logo" width="48" height="48" />
          ) : (
            <span className="quote-doc__mark" aria-hidden="true">
              {shopName.trim().charAt(0).toUpperCase()}
            </span>
          )}
          <div>
            <p className="quote-doc__shopname">{shopName}</p>
            {cq.shop.contact && <p className="quote-doc__contact">{cq.shop.contact}</p>}
          </div>
        </div>
        <dl className="quote-doc__meta">
          <div>
            <dt>Quote</dt>
            <dd>{cq.no}</dd>
          </div>
          <div>
            <dt>Date</dt>
            <dd>{fmtDate(cq.date)}</dd>
          </div>
          {until && (
            <div>
              <dt>Valid until</dt>
              <dd>{fmtDate(until)}</dd>
            </div>
          )}
        </dl>
      </header>

      <section className="quote-doc__model" aria-label="Model">
        {thumb && <img src={thumb} alt="" className="quote-doc__thumb" width="160" height="160" />}
        <div className="quote-doc__specs">
          <h2 className="quote-doc__name">{cq.model}</h2>
          <dl>
            {cq.specs.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      {cq.parts && cq.parts.length > 0 && (
        <table className="quote-doc__lines quote-doc__parts">
          <caption className="visually-hidden">Files in this quote</caption>
          <thead>
            <tr>
              <th scope="col">File</th>
              <th scope="col">Qty</th>
              {cq.parts.some((p) => p.price !== null) && <th scope="col">Price</th>}
            </tr>
          </thead>
          <tbody>
            {cq.parts.map((p, i) => (
              <tr key={`${p.name}-${i}`}>
                <th scope="row">
                  {p.name}
                  {p.detail && <small>{p.detail}</small>}
                </th>
                <td>{p.qty}</td>
                {p.price !== null && <td>{money(p.price)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <table className="quote-doc__lines">
        <caption className="visually-hidden">Price</caption>
        {cq.lines.length > 0 && (
          <thead>
            <tr>
              <th scope="col">Description</th>
              <th scope="col">Amount</th>
            </tr>
          </thead>
        )}
        <tbody>
          {cq.lines.map(([label, detail, amount]) => (
            <tr key={label}>
              <th scope="row">
                {label}
                {detail && <small>{detail}</small>}
              </th>
              <td className={amount < 0 ? 'is-discount' : undefined}>
                {amount < 0 ? '−' : ''}
                {money(Math.abs(amount))}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">
              Total
              {cq.qty > 1 && !cq.parts && <small>{money(cq.perUnit)} each</small>}
            </th>
            <td>{money(cq.total)}</td>
          </tr>
        </tfoot>
      </table>

      <footer className="quote-doc__foot">
        {cq.notes && <p>{cq.notes}</p>}
        <p className="quote-doc__fine">
          {cq.exact ? 'Weight and print time measured by slicing your file.' : 'Estimated price: the final price may change slightly after slicing.'}
          {until ? ` Prices valid until ${fmtDate(until)}.` : ''}
        </p>
      </footer>
    </article>
  );
}
