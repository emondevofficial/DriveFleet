import React, { useEffect } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { ToastProvider } from './context/ToastContext';
import { NavigationProvider, useNavigation } from './context/NavigationContext';
import { Navbar } from './components/layout/Navbar';
import { Footer } from './components/layout/Footer';
import { HomePage } from './pages/HomePage';
import { ExploreCarsPage } from './pages/ExploreCarsPage';
import { CarDetailsPage } from './pages/CarDetailsPage';
import { AddCarPage } from './pages/AddCarPage';
import { MyAddedCarsPage } from './pages/MyAddedCarsPage';
import { MyBookingsPage } from './pages/MyBookingsPage';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { LoadingSpinner } from './components/common/LoadingSpinner';

const PrivateRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, isLoading } = useAuth();
  const { navigate } = useNavigation();

  useEffect(() => {
    if (!isLoading && !user) {
      navigate('/login');
    }
  }, [isLoading, user, navigate]);

  if (isLoading || !user) {
    return (
      <div className="py-16">
        <LoadingSpinner label="Verifying authenticated session..." />
      </div>
    );
  }

  return <>{children}</>;
};

const AppRouter: React.FC = () => {
  const { currentPath, getRouteParams } = useNavigation();
  const { isLoading } = useAuth();

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
        <LoadingSpinner label="Verifying DriveFleet Session..." size="lg" />
      </div>
    );
  }

  const renderContent = () => {
    if (currentPath === '' || currentPath === '/') {
      return <HomePage />;
    }

    if (currentPath === '/cars') {
      return <ExploreCarsPage />;
    }

    const routeParams = getRouteParams();
    if (routeParams.id) {
      return <CarDetailsPage carId={routeParams.id} />;
    }

    if (currentPath === '/add-car') {
      return (
        <PrivateRoute>
          <AddCarPage />
        </PrivateRoute>
      );
    }

    if (currentPath === '/my-cars') {
      return (
        <PrivateRoute>
          <MyAddedCarsPage />
        </PrivateRoute>
      );
    }

    if (currentPath === '/my-bookings') {
      return (
        <PrivateRoute>
          <MyBookingsPage />
        </PrivateRoute>
      );
    }

    if (currentPath === '/login') {
      return <LoginPage />;
    }

    if (currentPath === '/register') {
      return <RegisterPage />;
    }

    return <NotFoundPage />;
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100 transition-colors">
      <Navbar />
      <main className="flex-1">{renderContent()}</main>
      <Footer />
    </div>
  );
};

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <ToastProvider>
          <NavigationProvider>
            <AppRouter />
          </NavigationProvider>
        </ToastProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}
