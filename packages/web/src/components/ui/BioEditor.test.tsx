import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { applyBioFormat, BioEditor, BIO_MAX_LENGTH } from './BioEditor';

const wrap = (before: string, after: string) => ({ kind: 'wrap' as const, before, after, placeholderKey: 'text' as const });

describe('applyBioFormat', () => {
  it('wraps the selection and keeps it selected', () => {
    expect(applyBioFormat('hello world', 6, 11, wrap('**', '**'), 'text')).toEqual({ value: 'hello **world**', start: 8, end: 13 });
  });

  it('inserts a selected placeholder when nothing is selected', () => {
    expect(applyBioFormat('hi ', 3, 3, wrap('[', '](https://)'), 'link text')).toEqual({ value: 'hi [link text](https://)', start: 4, end: 13 });
  });

  it('prefixes every selected line, and removes the prefix when all lines have it', () => {
    const listed = applyBioFormat('one\ntwo', 1, 6, { kind: 'line', prefix: '- ' }, '');
    expect(listed.value).toBe('- one\n- two');
    expect(applyBioFormat(listed.value, 0, listed.value.length, { kind: 'line', prefix: '- ' }, '').value).toBe('one\ntwo');
  });
});

function Harness({ initial = '' }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  return <BioEditor value={value} onChange={setValue} label="About me" />;
}

describe('BioEditor', () => {
  it('formats with the toolbar and previews what a profile shows', () => {
    render(<Harness initial="hey" />);
    const area = screen.getByRole('textbox', { name: 'About me' }) as HTMLTextAreaElement;
    area.setSelectionRange(0, 3);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 0; });
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
    expect(area.value).toBe('**hey**');
    fireEvent.click(screen.getByRole('tab', { name: 'Preview' }));
    expect(screen.getByText('hey').tagName).toBe('STRONG');
    vi.unstubAllGlobals();
  });

  it('refuses text past the limit', () => {
    render(<Harness initial={'a'.repeat(BIO_MAX_LENGTH)} />);
    const area = screen.getByRole('textbox', { name: 'About me' }) as HTMLTextAreaElement;
    fireEvent.change(area, { target: { value: 'a'.repeat(BIO_MAX_LENGTH + 1) } });
    expect(area.value).toHaveLength(BIO_MAX_LENGTH);
  });
});
