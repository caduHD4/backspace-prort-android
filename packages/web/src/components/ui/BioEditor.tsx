import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ProfileBio } from './ProfileBio';

/** The longest "About me" the server accepts (`bio_too_long`), in characters. */
export const BIO_MAX_LENGTH = 190;

type Mode = 'write' | 'preview';

/** One toolbar action: wrap the selection, or prefix every selected line. */
type Format =
  | { kind: 'wrap'; before: string; after: string; placeholderKey: 'text' | 'link' | 'code' }
  | { kind: 'line'; prefix: string };

interface ToolDef {
  id: 'bold' | 'italic' | 'strike' | 'code' | 'link' | 'list' | 'quote';
  format: Format;
  /** Ctrl/Cmd + this key applies it. */
  shortcut?: string;
  icon: ReactNode;
}

const svg = (children: ReactNode) => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);

const TOOLS: ToolDef[] = [
  { id: 'bold', shortcut: 'b', format: { kind: 'wrap', before: '**', after: '**', placeholderKey: 'text' }, icon: svg(<path d="M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z" />) },
  { id: 'italic', shortcut: 'i', format: { kind: 'wrap', before: '*', after: '*', placeholderKey: 'text' }, icon: svg(<path d="M14 5h-4M14 19h-4M14 5l-4 14" />) },
  { id: 'strike', format: { kind: 'wrap', before: '~~', after: '~~', placeholderKey: 'text' }, icon: svg(<><path d="M5 12h14" /><path d="M16 7a4 3 0 0 0-8 0c0 4 8 3 8 7a4 3 0 0 1-8 0" /></>) },
  { id: 'code', shortcut: 'e', format: { kind: 'wrap', before: '`', after: '`', placeholderKey: 'code' }, icon: svg(<path d="m9 8-4 4 4 4M15 8l4 4-4 4" />) },
  { id: 'link', shortcut: 'k', format: { kind: 'wrap', before: '[', after: '](https://)', placeholderKey: 'link' }, icon: svg(<path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" />) },
  { id: 'list', format: { kind: 'line', prefix: '- ' }, icon: svg(<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" />) },
  { id: 'quote', format: { kind: 'line', prefix: '> ' }, icon: svg(<path d="M4 6h3v5H4zM4 11c0 3 1 5 3 6M13 6h3v5h-3zM13 11c0 3 1 5 3 6" />) },
];

/**
 * The result of applying `format` to `value` with `start..end` selected, and
 * where the selection goes afterwards. Wrapping an empty selection inserts a
 * placeholder and selects it, so typing replaces it.
 */
export function applyBioFormat(
  value: string,
  start: number,
  end: number,
  format: Format,
  placeholder: string,
): { value: string; start: number; end: number } {
  if (format.kind === 'wrap') {
    const selected = value.slice(start, end) || placeholder;
    const next = value.slice(0, start) + format.before + selected + format.after + value.slice(end);
    const selStart = start + format.before.length;
    return { value: next, start: selStart, end: selStart + selected.length };
  }
  const lineStart = value.lastIndexOf('\n', start - 1) + 1;
  const block = value.slice(lineStart, end);
  const lines = block.split('\n');
  const allPrefixed = lines.every((line) => line.startsWith(format.prefix));
  const changed = lines.map((line) => (allPrefixed ? line.slice(format.prefix.length) : format.prefix + line)).join('\n');
  const next = value.slice(0, lineStart) + changed + value.slice(end);
  return { value: next, start: lineStart, end: lineStart + changed.length };
}

interface BioEditorProps {
  value: string;
  onChange: (value: string) => void;
  /** Focus the text area when it mounts (the inline editor on a profile). */
  autoFocus?: boolean;
  /** Shown when the field is empty. */
  placeholder?: string;
  /** Accessible name of the text area. */
  label: string;
  onSubmit?: () => void;
  onCancel?: () => void;
}

/**
 * The "About me" editor: a Markdown text area with a formatting toolbar and a
 * Write / Preview switch. The preview renders exactly what a profile shows
 * (`ProfileBio`), so what is allowed there (bold, italic, strikethrough,
 * inline code, links, lists, quotes, `:emoji:`) is what the toolbar offers.
 */
export function BioEditor({ value, onChange, autoFocus = false, placeholder, label, onSubmit, onCancel }: BioEditorProps) {
  const { t } = useTranslation('settings');
  const [mode, setMode] = useState<Mode>('write');
  const areaRef = useRef<HTMLTextAreaElement>(null);

  const apply = (tool: ToolDef) => {
    const area = areaRef.current;
    if (!area) return;
    const placeholderText = t(`account.profile.bio.placeholders.${tool.format.kind === 'wrap' ? tool.format.placeholderKey : 'text'}`);
    const result = applyBioFormat(value, area.selectionStart, area.selectionEnd, tool.format, placeholderText);
    if (result.value.length > BIO_MAX_LENGTH) return;
    onChange(result.value);
    // Restore the selection once React has written the new value.
    requestAnimationFrame(() => {
      area.focus();
      area.setSelectionRange(result.start, result.end);
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      const tool = TOOLS.find((item) => item.shortcut === event.key.toLowerCase());
      if (tool) {
        event.preventDefault();
        apply(tool);
        return;
      }
      if (event.key === 'Enter' && onSubmit) {
        event.preventDefault();
        onSubmit();
        return;
      }
    }
    if (event.key === 'Escape' && onCancel) {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    }
  };

  const tab = (id: Mode, text: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={mode === id}
      onClick={() => setMode(id)}
      className={`rounded-md px-2.5 py-1 text-ui-caption font-medium transition-colors ${mode === id ? 'bg-accent-primary/20 text-txt-primary' : 'text-txt-tertiary hover:text-txt-primary'}`}
    >
      {text}
    </button>
  );

  return (
    <div className="rounded-lg bg-surface-input focus-within:ring-2 focus-within:ring-accent-primary/60">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-wash/[0.06] px-2 py-1.5">
        <div role="tablist" aria-label={label} className="flex gap-1">
          {tab('write', t('account.profile.bio.write'))}
          {tab('preview', t('account.profile.bio.preview'))}
        </div>
        {mode === 'write' && (
          <div role="toolbar" aria-label={t('account.profile.bio.toolbar')} className="flex items-center gap-0.5">
            {TOOLS.map((tool) => {
              const name = t(`account.profile.bio.tools.${tool.id}`);
              const title = tool.shortcut ? `${name} (Ctrl+${tool.shortcut.toUpperCase()})` : name;
              return (
                <button
                  key={tool.id}
                  type="button"
                  aria-label={name}
                  title={title}
                  // Keep the text area's selection: a click must not move focus first.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => apply(tool)}
                  className="rounded p-1.5 text-txt-tertiary transition-colors hover:bg-wash/[0.08] hover:text-txt-primary"
                >
                  {tool.icon}
                </button>
              );
            })}
          </div>
        )}
      </div>
      {mode === 'write' ? (
        <textarea
          ref={areaRef}
          value={value}
          onChange={(event) => { if (event.target.value.length <= BIO_MAX_LENGTH) onChange(event.target.value); }}
          onKeyDown={handleKeyDown}
          autoFocus={autoFocus}
          rows={4}
          maxLength={BIO_MAX_LENGTH}
          placeholder={placeholder}
          aria-label={label}
          className="input-embedded block w-full resize-y min-h-[88px] bg-transparent px-3 py-2"
        />
      ) : (
        <div className="min-h-[88px] px-3 py-2" aria-live="polite">
          {value.trim()
            ? <ProfileBio bio={value} />
            : <p className="text-ui-label text-txt-tertiary">{t('account.profile.bio.emptyPreview')}</p>}
        </div>
      )}
      <div className="flex items-center justify-between gap-2 px-3 pb-1.5 text-ui-micro text-txt-tertiary">
        <span>{t('account.profile.bio.markdownHint')}</span>
        <span className={value.length >= BIO_MAX_LENGTH ? 'text-accent-rose' : undefined}>
          {t('account.profile.bio.counter', { used: value.length, max: BIO_MAX_LENGTH })}
        </span>
      </div>
    </div>
  );
}
