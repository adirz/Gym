import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Minus, MoreHorizontal, Plus, X, type LucideIcon } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { t } from '../i18n/translations';
import { useBackButton } from './backButton';

const OPEN_KEY = 'ironpulse.open-sections';
const readOpen = (): Record<string, boolean> => {
  try {
    return JSON.parse(localStorage.getItem(OPEN_KEY) ?? '{}') as Record<string, boolean>;
  } catch {
    return {};
  }
};

/** Open or closed, remembered per section across tabs and restarts. */
export function useRememberedOpen(id: string, initial = false): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => readOpen()[id] ?? initial);
  return [
    open,
    (next) => {
      setOpen(next);
      try {
        localStorage.setItem(OPEN_KEY, JSON.stringify({ ...readOpen(), [id]: next }));
      } catch {
        // Remembering is a nicety; the section still opens
      }
    },
  ];
}

/** A card that shows one line until it is opened. */
export function Section({
  id,
  title,
  summary,
  icon: Icon,
  defaultOpen = false,
  children,
}: {
  id: string;
  title: string;
  summary?: ReactNode;
  icon?: LucideIcon;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useRememberedOpen(id, defaultOpen);
  return (
    <section className="bg-surface-900 border border-slate-800 rounded-2xl">
      <h2>
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="w-full min-h-[3.25rem] px-4 py-3 flex items-center gap-2.5 text-start"
        >
          {Icon && <Icon className="w-4 h-4 text-emerald-400 shrink-0" />}
          <span className="flex-1 min-w-0 flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="font-semibold text-sm text-white">{title}</span>
            {summary && <span className="text-xs text-slate-400">{summary}</span>}
          </span>
          <Chevron open={open} />
        </button>
      </h2>
      {open && <div className="px-4 pb-4 space-y-3">{children}</div>}
    </section>
  );
}

export const Chevron = ({ open }: { open: boolean }) => (
  <ChevronDown className={`w-4 h-4 text-slate-500 shrink-0 transition ${open ? 'rotate-180' : ''}`} />
);

export function MoreButton({
  open,
  onClick,
  label,
  iconOnly = false,
}: {
  open: boolean;
  onClick: () => void;
  label?: string;
  iconOnly?: boolean;
}) {
  const { lang } = useApp();
  const text = open ? t(lang, 'less') : label ?? t(lang, 'more');
  return (
    <button type="button" onClick={onClick} aria-expanded={open} aria-label={iconOnly ? text : undefined} className={`${quietButton} ${iconOnly ? 'shrink-0' : ''}`}>
      <MoreHorizontal className="w-4 h-4 shrink-0" />
      {!iconOnly && text}
    </button>
  );
}

export const quietButton =
  'min-h-[2.5rem] px-3 py-2 rounded-xl bg-surface-800 border border-slate-700 text-xs font-semibold text-slate-200 flex items-center justify-center gap-1.5 disabled:opacity-35';
export const mainButton =
  'w-full min-h-[3rem] px-4 py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-base flex items-center justify-center gap-2 disabled:opacity-40';
export const chip = (active: boolean) =>
  `shrink-0 min-h-[2.25rem] px-3 py-1.5 rounded-xl text-xs font-semibold border transition ${
    active ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50' : 'bg-surface-800 text-slate-300 border-slate-700'
  }`;
export const field =
  'w-full min-w-0 bg-surface-800 border border-slate-700 rounded-xl px-3 py-2.5 text-sm text-white placeholder:text-slate-500';

/** Panel that slides over the page from the bottom. */
export function Sheet({
  title,
  sub,
  onClose,
  top,
  children,
}: {
  title: string;
  sub?: ReactNode;
  onClose: () => void;
  /** Stays in place while the rest scrolls, e.g. a search field. */
  top?: ReactNode;
  children: ReactNode;
}) {
  const { lang } = useApp();
  useBackButton(onClose);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-full max-w-lg bg-surface-900 border border-slate-700 rounded-t-3xl sm:rounded-3xl sheet-height flex flex-col overflow-hidden"
      >
        <div className="ps-4 pe-2 py-2.5 border-b border-slate-800 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h3 className="font-bold text-white text-base">{title}</h3>
            {sub && <p className="text-xs text-slate-400">{sub}</p>}
          </div>
          <button type="button" onClick={onClose} className="p-3 text-slate-400 shrink-0" aria-label={t(lang, 'close')}>
            <X className="w-5 h-5" />
          </button>
        </div>
        {top && <div className="px-4 py-3 border-b border-slate-800 space-y-2.5">{top}</div>}
        <div className="px-4 pt-3 pb-6 overflow-y-auto overscroll-contain space-y-3">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

/** Minus, value, plus. With `onType` the number can also be typed. */
export function Stepper({
  label,
  value,
  unit,
  onStep,
  onType,
  big = false,
}: {
  label: string;
  value: number | string;
  unit?: string;
  onStep: (delta: 1 | -1) => void;
  onType?: (value: number) => void;
  big?: boolean;
}) {
  const button = `shrink-0 ${big ? 'w-11 h-12' : 'w-10 h-10'} flex items-center justify-center text-slate-200 active:bg-surface-700`;
  const size = big ? 'text-lg' : 'text-sm';
  return (
    <div className="min-w-0">
      <div className="text-2xs text-slate-400 mb-1">
        {label}
        {unit && ` (${unit})`}
      </div>
      <div dir="ltr" className="flex items-center rounded-xl bg-surface-800 border border-slate-700 overflow-hidden">
        <button type="button" onClick={() => onStep(-1)} className={button} aria-label={`${label} −`}>
          <Minus className="w-4 h-4" />
        </button>
        {onType ? (
          <TypedNumber value={Number(value)} label={label} onType={onType} className={`flex-1 w-0 min-w-0 self-stretch bg-transparent text-center font-bold text-white ${size}`} />
        ) : (
          <span className={`flex-1 min-w-0 text-center font-bold text-white ${size}`}>{value}</span>
        )}
        <button type="button" onClick={() => onStep(1)} className={button} aria-label={`${label} +`}>
          <Plus className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}

/** Keeps what is being typed ("", "82.") until it is a number, so the field can be cleared. */
function TypedNumber({
  value,
  label,
  onType,
  className,
}: {
  value: number;
  label: string;
  onType: (value: number) => void;
  className: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      type="number"
      inputMode="decimal"
      step="any"
      min={0}
      aria-label={label}
      value={draft ?? value}
      onFocus={(e) => e.target.select()}
      onChange={(e) => {
        setDraft(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value.trim() !== '' && n >= 0) onType(n);
      }}
      onBlur={() => setDraft(null)}
      className={className}
    />
  );
}

/** Steppers side by side while the text is small enough, below each other when it is not. */
export const StepperGrid = ({ children }: { children: ReactNode }) => (
  <div className="grid gap-2.5 text-sm grid-cols-[repeat(auto-fit,minmax(min(100%,9em),1fr))]">{children}</div>
);
