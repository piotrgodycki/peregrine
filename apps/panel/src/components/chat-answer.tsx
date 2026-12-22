import Link from 'next/link';
import { isValidElement } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { parseChart } from '../lib/chart';
import { panelPath } from '../lib/chat-stream';
import { ChatChart } from './chat-chart';

/**
 * An answer's Markdown. HTML in it is shown as text, images are left out and only links to
 * pages of the panel work. Blocks of code in the language "chart" are drawn.
 */
export function ChatAnswer({ text, writing }: { text: string; writing: boolean }) {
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
            return path ? <Link href={path}>{children}</Link> : <span>{children}</span>;
          },
          pre: ({ children }) => {
            const source = chartSource(children);
            const chart = source === undefined ? undefined : parseChart(source);
            if (chart) return <ChatChart chart={chart} />;
            // Until its last line arrives, a chart is not readable.
            if (source !== undefined && writing) return <p className="muted">Drawing a chart…</p>;
            return <pre>{children}</pre>;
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

/** The text of a ```chart block, or undefined for other code. */
function chartSource(code: React.ReactNode): string | undefined {
  if (!isValidElement<{ className?: string; children?: React.ReactNode }>(code)) return undefined;
  const { className, children } = code.props;
  if (!className?.split(' ').includes('language-chart')) return undefined;
  return typeof children === 'string' ? children : '';
}
