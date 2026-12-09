import ReactMarkdown from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { remarkEmojiShortcodes } from '../../utils/remarkEmojiShortcodes';
import { useEmojiShortcodeNames } from '../../utils/emojiShortcodes';

// A bio is short profile prose: paragraphs, bold, italics, strikethrough,
// inline code, links, lists and quotes (what the "About me" editor's toolbar
// offers, `BioEditor`). Anything else it contains (headings, code blocks,
// tables, images) is unwrapped to its text, so a bio never breaks the card's
// layout. It is parsed the way a chat message is (GFM, so a bare URL becomes
// a link), and `:shortcode:` text renders as emoji the same way it does in chat.

const ALLOWED_ELEMENTS = ['p', 'strong', 'em', 'del', 'a', 'br', 'code', 'ul', 'ol', 'li', 'blockquote'];
const REMARK_PLUGINS = [remarkGfm, remarkEmojiShortcodes];
const COMPONENTS: Components = {
  a: ({ href, children }) => (
    <a data-icon-motion="press" href={href} target="_blank" rel="noopener noreferrer">{children}</a>
  ),
};

// The container keeps `pre-wrap`, so the single newline markdown leaves
// between two paragraphs is their whole separation (no margins). Lists and
// quotes drop it for their own markup, where those newlines would show as
// blank lines, and their text gets it back.
const BIO_CLASSES = [
  'text-ui-label text-txt-secondary mt-1 whitespace-pre-wrap break-words leading-relaxed',
  '[&_strong]:font-semibold [&_strong]:text-txt-primary [&_em]:italic [&_del]:opacity-70',
  '[&_a]:text-accent-primary [&_a]:underline',
  '[&_code]:rounded [&_code]:bg-wash/[0.08] [&_code]:px-1 [&_code]:py-px [&_code]:font-mono [&_code]:text-[0.9em] [&_code]:text-txt-primary',
  '[&_ul]:list-disc [&_ol]:list-decimal [&_ul]:pl-5 [&_ol]:pl-5 [&_ul]:whitespace-normal [&_ol]:whitespace-normal [&_li]:whitespace-pre-wrap',
  '[&_blockquote]:border-l-2 [&_blockquote]:border-wash/20 [&_blockquote]:pl-2.5 [&_blockquote]:text-txt-tertiary [&_blockquote]:whitespace-normal [&_blockquote_p]:whitespace-pre-wrap',
].join(' ');

interface ProfileBioProps {
  bio: string;
}

/** The "About me" text of a profile, as the profile card and the full profile show it. */
export function ProfileBio({ bio }: ProfileBioProps) {
  useEmojiShortcodeNames();
  return (
    <div className={BIO_CLASSES}>
      <ReactMarkdown
        allowedElements={ALLOWED_ELEMENTS}
        unwrapDisallowed
        remarkPlugins={REMARK_PLUGINS}
        components={COMPONENTS}
      >
        {bio}
      </ReactMarkdown>
    </div>
  );
}
