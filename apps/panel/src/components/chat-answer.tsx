import type { Route } from 'next';
import Link from 'next/link';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { panelPath } from '../lib/chat-stream';

/**
 * An answer's Markdown. HTML in it is shown as text, images are left out and only links to
 * pages of the panel work.
 */
export function ChatAnswer({ text }: { text: string }) {
  return (
    <div className="chat-answer">
      <Markdown
        remarkPlugins={[remarkGfm]}
        disallowedElements={['img']}
        // Relative paths and full addresses are both judged by panelPath below.
        urlTransform={(url) => url}
        components={{
          a: ({ href, children }) => {
            const path = panelPath(href);
            return path ? <Link href={path as Route}>{children}</Link> : <span>{children}</span>;
          },
          table: ({ children }) => (
            <div className="chat-table">
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}
