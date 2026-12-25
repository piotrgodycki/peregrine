'use client';

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <header className="page-head">
      <h1>This page could not be loaded</h1>
      <p className="lead">
        The database or the central service did not answer. The panel’s log says which one.
      </p>
      <p>
        <button type="button" onClick={reset}>
          Try again
        </button>
      </p>
    </header>
  );
}
