import Link from 'next/link';

export default function NotFound() {
  return (
    <header className="page-head">
      <h1>Page not found</h1>
      <p className="lead">
        It may have been removed from the configuration, or you do not have access to its project.
      </p>
      <p>
        <Link href="/" className="button">
          Go to the overview
        </Link>
      </p>
    </header>
  );
}
