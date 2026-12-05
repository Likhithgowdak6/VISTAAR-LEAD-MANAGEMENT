/**
 * Pieces shared by the platform admin's AI screens: the sub-navigation, a plain data table, a
 * labelled figure, and the managed-cost block.
 *
 * COST IS NEVER ONE UNLABELLED NUMBER. What a provider reported it charged, what Vistaar
 * estimates from its configured token rates, and what cannot be priced at all are shown
 * separately, and customer-key usage is excluded from all three (the customer's provider bills
 * them for it, not Vistaar).
 */
import { type ReactNode } from 'react';

import { formatMoney, type ManagedCost } from '../../api/aiCredits';
import { Link } from './router';
import { useRouter } from './routing';
import { cx, formatCount, headingText, mutedText } from './kit';

const TABS = [
  { to: '/admin/ai', label: 'Usage', sections: ['ai', 'ai-workspace'] },
  { to: '/admin/ai/pricing', label: 'Pricing', sections: ['ai-pricing'] },
  { to: '/admin/ai/calculator', label: 'Credit calculator', sections: ['ai-calculator'] },
];

export const AiTabs = () => {
  const { route } = useRouter();
  return (
    <nav aria-label="AI usage and credits" className="mb-4 flex flex-wrap items-center gap-1 rounded-2xl bg-slate-100 p-1 dark:bg-slate-900 sm:inline-flex">
      {TABS.map((tab) => {
        const current = tab.sections.includes(route.section);
        return (
          <Link key={tab.to} to={tab.to} ariaCurrent={current ? 'page' : undefined}
            className={cx(
              'inline-flex min-h-[2.25rem] items-center rounded-xl px-3 text-sm font-semibold transition-colors duration-150',
              current
                ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white',
            )}>
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
};

export interface Column<T> {
  label: string;
  render: (row: T) => ReactNode;
  align?: 'left' | 'right';
  className?: string;
}

export function DataTable<T>({ caption, rows, columns, empty, rowKey, minWidth = 640 }: {
  caption: string;
  rows: T[];
  columns: Column<T>[];
  empty: string;
  rowKey: (row: T, index: number) => string;
  minWidth?: number;
}) {
  if (rows.length === 0) return <p className={cx('py-3', mutedText)}>{empty}</p>;
  return (
    <div className="-mx-4 overflow-x-auto sm:-mx-5">
      <table className="w-full border-separate border-spacing-0 text-sm" style={{ minWidth }}>
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="text-xs font-semibold text-slate-600 dark:text-slate-400">
            {columns.map((column) => (
              <th key={column.label} scope="col"
                className={cx('whitespace-nowrap border-b border-slate-200 px-3 py-2 first:pl-4 last:pr-4 dark:border-slate-800 sm:first:pl-5 sm:last:pr-5',
                  column.align === 'left' ? 'text-left' : 'text-right')}>
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={rowKey(row, index)} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
              {columns.map((column) => (
                <td key={column.label}
                  className={cx('whitespace-nowrap border-b border-slate-100 px-3 py-2.5 tabular-nums first:pl-4 last:pr-4 dark:border-slate-800/70 sm:first:pl-5 sm:last:pr-5',
                    column.align === 'left' ? 'text-left' : 'text-right', column.className)}>
                  {column.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One labelled number. The label says the unit; the value is never coloured to mean good or bad. */
export const Figure = ({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) => (
  <div className="min-w-0">
    <dt className="truncate text-xs font-semibold text-slate-600 dark:text-slate-400">{label}</dt>
    <dd className={cx('mt-0.5 text-lg font-semibold tabular-nums', headingText)}>{value}</dd>
    {hint ? <dd className="text-xs text-slate-600 dark:text-slate-400">{hint}</dd> : null}
  </div>
);

const amounts = (rows: { currency: string; amount: number }[]) =>
  rows.length === 0 ? 'None' : rows.map((row) => formatMoney(row.amount, row.currency)).join(' + ');

export const ManagedCostBlock = ({ cost }: { cost: ManagedCost }) => (
  <div className="grid gap-3">
    <dl className="grid gap-4 sm:grid-cols-3">
      <Figure label="Provider-reported" value={amounts(cost.providerReported)}
        hint="What the provider said it charged (OpenRouter reports this)." />
      <Figure label="Estimated" value={amounts(cost.estimated)}
        hint="Tokens × the provider rate in force that day." />
      <Figure label="Unavailable" value={`${formatCount(cost.unavailableRequests)} requests`}
        hint="No rate configured for the model, or no token report." />
    </dl>
    {cost.unpricedModels.length > 0 ? (
      <p className={mutedText}>
        No provider rate yet for {cost.unpricedModels.map((model) => <code key={model} className="mx-0.5 rounded bg-slate-100 px-1 text-xs dark:bg-slate-800">{model}</code>)}.
        Add one under Pricing to estimate these.
      </p>
    ) : null}
    <p className="text-xs text-slate-600 dark:text-slate-400">
      Vistaar Credits (managed) requests only. Usage on a customer's own API key is billed to them by their provider and is not included.
      The three figures are never added together: they are different kinds of number, and may be in different currencies.
    </p>
  </div>
);
