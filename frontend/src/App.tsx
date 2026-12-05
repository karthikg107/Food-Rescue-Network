import { BrowserRouter, Route, Routes, useParams } from 'react-router-dom';
import { UserProvider } from './auth/UserContext';
import { Layout } from './components/Layout';
import { RequireRole } from './components/RequireRole';
import { BrowsePage } from './pages/BrowsePage';
import { ImpactPage } from './pages/ImpactPage';
import { ListingDetailPage } from './pages/ListingDetailPage';
import { ListingFormPage } from './pages/ListingFormPage';
import { MyReservationsPage } from './pages/MyReservationsPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { ProviderDashboardPage } from './pages/ProviderDashboardPage';

/** Remount the form when switching between "new" and "edit", so state resets. */
function ListingFormRoute() {
  const { id } = useParams();
  return <ListingFormPage key={id ?? 'new'} />;
}

export default function App() {
  return (
    <UserProvider>
      <BrowserRouter>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<BrowsePage />} />
            <Route path="listings/:id" element={<ListingDetailPage />} />
            <Route
              path="my-reservations"
              element={
                <RequireRole roles={['RECIPIENT']}>
                  <MyReservationsPage />
                </RequireRole>
              }
            />
            <Route
              path="provider"
              element={
                <RequireRole roles={['PROVIDER', 'ADMIN']}>
                  <ProviderDashboardPage />
                </RequireRole>
              }
            />
            <Route
              path="provider/listings/new"
              element={
                <RequireRole roles={['PROVIDER', 'ADMIN']}>
                  <ListingFormRoute />
                </RequireRole>
              }
            />
            <Route
              path="provider/listings/:id/edit"
              element={
                <RequireRole roles={['PROVIDER', 'ADMIN']}>
                  <ListingFormRoute />
                </RequireRole>
              }
            />
            <Route
              path="admin/impact"
              element={
                <RequireRole roles={['ADMIN']}>
                  <ImpactPage />
                </RequireRole>
              }
            />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </UserProvider>
  );
}
