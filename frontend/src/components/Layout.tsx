import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { USING_MOCK_API } from '../api';
import { addShortLivedListing, resetMockData } from '../api/mockApi';
import type { Role } from '../api/types';
import { DEMO_USERS } from '../auth/demoUsers';
import { useUser } from '../auth/UserContext';

const NAV: { to: string; label: string; roles: Role[] }[] = [
  { to: '/', label: 'Browse food', roles: ['RECIPIENT', 'PROVIDER', 'ADMIN'] },
  { to: '/my-reservations', label: 'My reservations', roles: ['RECIPIENT'] },
  { to: '/provider', label: 'My listings', roles: ['PROVIDER', 'ADMIN'] },
  { to: '/provider/listings/new', label: 'New listing', roles: ['PROVIDER', 'ADMIN'] },
  { to: '/admin/impact', label: 'Impact', roles: ['ADMIN'] },
];

export function Layout() {
  const { user, switchUser } = useUser();
  const navigate = useNavigate();

  return (
    <div className="app">
      <header className="header">
        <div className="header-inner">
          <NavLink to="/" className="brand">
            Food Rescue Network
          </NavLink>
          <nav className="nav" aria-label="Main">
            {NAV.filter((n) => n.roles.includes(user.role)).map((n) => (
              <NavLink key={n.to} to={n.to} end>
                {n.label}
              </NavLink>
            ))}
          </nav>
          <label className="user-switch">
            <span>Signed in as</span>
            <select
              value={user.id}
              onChange={(e) => {
                switchUser(Number(e.target.value));
                navigate('/');
              }}
            >
              {DEMO_USERS.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.displayName} ({u.role.toLowerCase()})
                </option>
              ))}
            </select>
          </label>
        </div>
      </header>

      {USING_MOCK_API && (
        <div className="mock-banner">
          Demo mode: using sample data stored in this browser, not the live API.{' '}
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              resetMockData();
              window.location.reload();
            }}
          >
            Reset demo data
          </button>
          {' · '}
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              addShortLivedListing();
              window.location.reload();
            }}
          >
            Add 3-minute demo listing
          </button>
        </div>
      )}

      <main className="main">
        <Outlet />
      </main>

      <footer className="footer">
        Course prototype with fictional demo data. Food safety, allergens, dietary suitability and
        recipient identity are not checked. Use your own judgement before eating anything.
      </footer>
    </div>
  );
}
