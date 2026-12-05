/** "14 of 20 portions left" with a small bar. */
export function Portions({ available, offered }: { available: number; offered: number }) {
  const pct = offered > 0 ? Math.round((available / offered) * 100) : 0;
  return (
    <div className="portions">
      <span>
        <strong>{available}</strong> of {offered} portion{offered === 1 ? '' : 's'} left
      </span>
      <div className="bar" role="presentation">
        <div className="bar-fill" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
