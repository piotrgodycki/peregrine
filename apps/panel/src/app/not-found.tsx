import Link from 'next/link';

export default function NotFound() {
  return (
    <>
      <h1>Not found</h1>
      <p className="muted">
        It may have been removed from the configuration. <Link href="/">Back to projects</Link>
      </p>
    </>
  );
}
