import { memo, Fragment, type ReactNode } from 'react';
import { Lexer, type Token, type Tokens } from 'marked';

// Only construct known React elements. Provider HTML and media never become DOM or fetches.
function nodes(tokens: Token[]): ReactNode {
  return tokens.map((token, i) => <Fragment key={i}>{renderToken(token)}</Fragment>);
}

function renderToken(token: Token): ReactNode {
  const children = () =>
    'tokens' in token && token.tokens
      ? nodes(token.tokens)
      : 'text' in token
        ? token.text
        : token.raw;
  switch (token.type) {
    case 'space':
      return null;
    case 'text':
      return children();
    case 'escape':
      return token.text;
    case 'paragraph':
      return <p>{children()}</p>;
    case 'heading':
      return <h4>{children()}</h4>;
    case 'strong':
      return <strong>{children()}</strong>;
    case 'em':
      return <em>{children()}</em>;
    case 'del':
      return <del>{children()}</del>;
    case 'br':
      return <br />;
    case 'hr':
      return <hr />;
    case 'blockquote':
      return <blockquote>{children()}</blockquote>;
    case 'codespan':
      return <code>{token.text}</code>;
    case 'code':
      return (
        <pre>
          <code>{token.text}</code>
        </pre>
      );
    case 'image':
      return token.text;
    case 'link': {
      const url = URL.parse(token.href);
      return url && url.protocol === 'https:' && !url.username && !url.password ? (
        <a href={url.href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
          {children()}
        </a>
      ) : (
        children()
      );
    }
    case 'list': {
      const list = token as Tokens.List;
      const items = list.items.map((item, i) => (
        <li key={i}>
          {item.task ? (item.checked ? '☑ ' : '☐ ') : null}
          {nodes(item.tokens)}
        </li>
      ));
      return list.ordered ? <ol start={list.start || 1}>{items}</ol> : <ul>{items}</ul>;
    }
    case 'table': {
      const table = token as Tokens.Table;
      return (
        <div className="chat-table">
          <table>
            <thead>
              <tr>
                {table.header.map((cell, i) => (
                  <th key={i}>{nodes(cell.tokens)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, i) => (
                <tr key={i}>
                  {row.map((cell, j) => (
                    <td key={j}>{nodes(cell.tokens)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    default:
      return token.raw;
  }
}

/** Closes marks the agent has opened but not finished, so half-written text does not show them. */
export function closeMarkdown(text: string): string {
  if ((text.match(/^```/gm)?.length ?? 0) % 2 === 1) return text;
  const start = text.lastIndexOf('\n') + 1;
  let line = text
    .slice(start)
    .replace(/\[([^\]]*)\]\([^)]*$/, '$1')
    .trimEnd();
  for (const mark of ['`', '**']) {
    if (line.split(mark).length % 2 === 1) continue;
    line = line.endsWith(mark) ? line.slice(0, -mark.length) : line + mark;
  }
  return (text.slice(0, start) + line).trimEnd();
}

export const ChatMarkdown = memo(function ChatMarkdown({ text }: { text: string }) {
  let content: ReactNode = text;
  try {
    content = nodes(Lexer.lex(text, { gfm: true, breaks: true }));
  } catch {
    // Retain readable source if a malformed or deeply nested response exceeds parser limits.
  }
  return <div className="chat-markdown">{content}</div>;
});
