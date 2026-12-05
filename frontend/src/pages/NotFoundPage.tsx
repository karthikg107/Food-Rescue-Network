import { Link } from 'react-router-dom';

export function NotFoundPage() {
  return (
    <section className="state">
      <p className="state-title">Page not found</p>
      <Link to="/">Go to available food</Link>
    </section>
  );
}
