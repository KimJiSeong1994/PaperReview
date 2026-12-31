/* eslint-disable react-refresh/only-export-components */
import { createContext, startTransition, useContext, useState, useEffect } from 'react';
import { isAxiosError } from 'axios';
import { useNavigate } from 'react-router-dom';
import { verifyToken } from '../api/client';

interface AuthContextValue {
  isAuthenticated: boolean;
  userRole: string;
  showLoginModal: boolean;
  setShowLoginModal: (show: boolean) => void;
  login: () => void;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate();

  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(
    () => !!localStorage.getItem('access_token')
  );
  const [userRole, setUserRole] = useState<string>(
    () => localStorage.getItem('user_role') || 'user'
  );
  const [showLoginModal, setShowLoginModal] = useState(false);

  // Verify token on mount
  useEffect(() => {
    const token = localStorage.getItem('access_token');
    if (token) {
      verifyToken(token)
        .then((data) => {
          setIsAuthenticated(true);
          setUserRole(data.role || 'user');
          localStorage.setItem('user_role', data.role || 'user');
        })
        .catch((error) => {
          // Only the server's own rejection ends the session. A restart (502),
          // the per-IP limit (429) or a dropped connection says nothing about the
          // token, and a really expired one still 401s on the next API call.
          if (!isAxiosError(error) || error.response?.status !== 401) return;
          localStorage.removeItem('access_token');
          localStorage.removeItem('username');
          localStorage.removeItem('user_role');
          setIsAuthenticated(false);
          setUserRole('user');
        });
    }
  }, []);

  // Listen for forced logout from API interceptor (e.g. expired/invalid token)
  useEffect(() => {
    const handleForceLogout = () => {
      setIsAuthenticated(false);
      setUserRole('user');
      setShowLoginModal(true);
    };
    window.addEventListener('auth:logout', handleForceLogout);
    return () => window.removeEventListener('auth:logout', handleForceLogout);
  }, []);

  const login = () => {
    setIsAuthenticated(true);
    const role = localStorage.getItem('user_role') || 'user';
    setUserRole(role);
    setShowLoginModal(false);
    // navigate는 호출자가 필요 시 직접 수행 (컨텍스트에 따라 다를 수 있으므로)
  };

  const logout = () => {
    localStorage.removeItem('access_token');
    localStorage.removeItem('username');
    localStorage.removeItem('user_role');
    // navigate() updates inside a transition. Signing out in the same one keeps a
    // members-only page from showing its sign-in prompt on the way home.
    startTransition(() => {
      setIsAuthenticated(false);
      setUserRole('user');
      navigate('/');
    });
  };

  return (
    <AuthContext.Provider
      value={{ isAuthenticated, userRole, showLoginModal, setShowLoginModal, login, logout }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

/** Optional read for public surfaces that are also rendered in isolation by tests. */
export function useOptionalAuth(): AuthContextValue | null {
  return useContext(AuthContext);
}
