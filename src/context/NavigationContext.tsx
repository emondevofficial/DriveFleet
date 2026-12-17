import React, { createContext, useContext, useState, useEffect } from 'react';

interface NavigationContextType {
  currentPath: string;
  navigate: (path: string) => void;
  getRouteParams: () => { id?: string };
}

const NavigationContext = createContext<NavigationContextType | undefined>(undefined);

export const NavigationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const getInitialPath = () => {
    const pathname = window.location.pathname || '/';
    if (pathname === '/' && window.location.hash.startsWith('#/')) {
      return window.location.hash.slice(1);
    }
    return pathname;
  };

  const [currentPath, setCurrentPath] = useState<string>(getInitialPath);

  useEffect(() => {
    const handlePopState = () => {
      setCurrentPath(window.location.pathname || '/');
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  const navigate = (path: string) => {
    if (path === currentPath) return;
    window.history.pushState({}, '', path);
    setCurrentPath(path);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const getRouteParams = (): { id?: string } => {
    const matchCar = currentPath.match(/^\/cars\/([a-zA-Z0-9_-]+)$/);
    if (matchCar) {
      return { id: matchCar[1] };
    }
    return {};
  };

  return (
    <NavigationContext.Provider value={{ currentPath, navigate, getRouteParams }}>
      {children}
    </NavigationContext.Provider>
  );
};

export const useNavigation = () => {
  const context = useContext(NavigationContext);
  if (!context) {
    throw new Error('useNavigation must be used within NavigationProvider');
  }
  return context;
};
