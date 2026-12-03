import { Field } from '../ui/primitives';

/**
 * A native colour picker dressed as a control: the swatch shows the chosen colour and the hex
 * value sits beside it. The value is the stored colour of a stage or tag, so it is the one place
 * on these screens where a literal colour is data rather than styling.
 */
export function ColorField({ id, value, onChange, label = 'Color' }: {
  id: string; value: string; onChange: (next: string) => void; label?: string;
}) {
  return (
    <Field label={label} htmlFor={id}>
      <span className="relative flex h-8 items-center gap-2 rounded-ctl border border-line-strong bg-surface pl-1 pr-2.5 shadow-[var(--shadow-1)] focus-within:border-brand focus-within:shadow-[0_0_0_3px_var(--brand-soft)] max-sm:h-10">
        <input
          id={id}
          type="color"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="h-6 w-6 shrink-0 cursor-pointer appearance-none overflow-hidden rounded-[4px] border-0 bg-transparent p-0 [&::-moz-color-swatch]:rounded-[4px] [&::-moz-color-swatch]:border-0 [&::-webkit-color-swatch-wrapper]:p-0 [&::-webkit-color-swatch]:rounded-[4px] [&::-webkit-color-swatch]:border-0"
        />
        <span className="font-code text-meta uppercase text-fg-muted" aria-hidden="true">{value}</span>
      </span>
    </Field>
  );
}
