import { Link } from 'react-router-dom';
import { useDocumentTitle } from '../lib/useDocumentTitle';

export function NotFoundPage() {
  useDocumentTitle('Page not found');
  return (
    <section className="state">
      <h1 className="state-title">Page not found</h1>
      <Link to="/">Go to available food</Link>
    </section>
  );
}
