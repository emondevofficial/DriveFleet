import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { User } from '../types';
import { db } from '../services/db';

interface AuthContextType {
  user: User | null;
  isLoading: boolean;
  login: (email: string, pass: string) => Promise<void>;
  register: (name: string, email: string, pass: string, photoURL?: string) => Promise<void>;
  refreshSession: () => Promise<User | null>;
  linkGoogleAccount: (password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

// Clean up any legacy client-side auth/demo storage artifacts from previous versions
function clearLegacyClientStorage() {
  try {
    const legacyKeys = [
      'drivefleet_jwt_token',
      'drivefleet_current_user',
      'drivefleet_cars_v1',
      'drivefleet_users_v1',
      'drivefleet_bookings_v1',
      'drivefleet_credentials',
      'drivefleet_cars_v2',
      'drivefleet_users_v2',
      'drivefleet_bookings_v2',
      'drivefleet_credentials_v2',
    ];
    for (const key of legacyKeys) {
      localStorage.removeItem(key);
    }
  } catch {
    // ignore storage access issues
  }
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);

  const refreshSession = useCallback(async (): Promise<User | null> => {
    try {
      const currentUser = await db.getCurrentUser();
      setUser(currentUser);
      return currentUser;
    } catch {
      setUser(null);
      return null;
    }
  }, []);

  // Verify HTTPOnly cookie session on page load/reload without prematurely redirecting private routes
  useEffect(() => {
    clearLegacyClientStorage();
    let mounted = true;
    const restoreSession = async () => {
      try {
        const currentUser = await db.getCurrentUser();
        if (mounted) setUser(currentUser);
      } catch {
        if (mounted) setUser(null);
      } finally {
        if (mounted) setIsLoading(false);
      }
    };
    restoreSession();
    return () => {
      mounted = false;
    };
  }, []);

  const login = async (email: string, pass: string) => {
    const authenticatedUser = await db.loginUser(email, pass);
    setUser(authenticatedUser);
  };

  const register = async (name: string, email: string, pass: string, photoURL?: string) => {
    await db.registerUser({ name, email, password: pass, photoURL });
  };

  const linkGoogleAccount = async (password: string) => {
    const linkedUser = await db.linkGoogleAccount(password);
    setUser(linkedUser);
  };

  const logout = async () => {
    try {
      await db.logoutUser();
    } finally {
      setUser(null);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        isLoading,
        login,
        register,
        refreshSession,
        linkGoogleAccount,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
