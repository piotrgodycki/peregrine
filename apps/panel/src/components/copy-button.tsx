'use client';

import { useState } from 'react';

export function CopyButton({ text }: { text: string }) {
  const [label, setLabel] = useState('Copy');
  return (
    <button
      type="button"
      className="quiet"
      onClick={() => {
        navigator.clipboard.writeText(text).then(
          () => {
            setLabel('Copied');
          },
          () => {
            setLabel('Copying failed');
          },
        );
        setTimeout(() => {
          setLabel('Copy');
        }, 2_000);
      }}
    >
      {label}
    </button>
  );
}
