import { formatSize } from '../lib/attachments';
import type { ChatFile } from '../lib/chat-api';

/** Attachments of a question: images as thumbnails, other files by name. */
export function ChatFiles({
  files,
  onRemove,
}: {
  files: ChatFile[];
  onRemove?: (id: string) => void;
}) {
  if (files.length === 0) return null;
  return (
    <ul className="chat-files">
      {files.map((file) => {
        const url = `/api/chat/files/${file.id}`;
        return (
          <li key={file.id}>
            <a href={url} target="_blank" rel="noreferrer" title={file.name}>
              {file.kind === 'image' && (
                // Not next/image: its optimizer has no session and could not read the file.
                <img src={url} alt="" />
              )}
              <span>{file.name}</span>
            </a>
            <span className="muted">{formatSize(file.size)}</span>
            {onRemove && (
              <button
                type="button"
                className="quiet"
                aria-label={`Remove ${file.name}`}
                onClick={() => {
                  onRemove(file.id);
                }}
              >
                Remove
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
