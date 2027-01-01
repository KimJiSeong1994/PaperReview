/* eslint-disable react-refresh/only-export-components */
import { createContext, startTransition, useContext, useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { TrialSession } from './TrialSession';
import { verifyToken } from '../api/client';

interface AuthContextValue {
  isAuthenticated: boolean;
  userRole: string;
  verificationError: boolean;
  retryVerification: () => void;
  sessionExpired: boolean;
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

  const [verificationError, setVerificationError] = useState(false);
  const [verificationAttempt, setVerificationAttempt] = useState(0);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [trialSession, setTrialSession] = useState(0);

  useEffect(() => {
    function changed(event: StorageEvent) {
      if (event.key === null || event.key === 'access_token' || event.key === 'username') {
        setTrialSession(n => n + 1);
      }
    }
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, []);

  // A timeout or 5xx cannot establish that a session is invalid. Ignore
  // responses for an old account if the user signs in or out in the meantime.
  useEffect(() => {
    const token = localStorage.getItem('access_token');
    if (!token) return;
    let active = true;
    const current = () => active && localStorage.getItem('access_token') === token;
    const expire = () => {
      localStorage.removeItem('access_token');
      localStorage.removeItem('username');
      localStorage.removeItem('user_role');
      window.dispatchEvent(new Event('auth:logout'));
    };
    verifyToken(token)
      .then(data => {
        if (!current()) return;
        if (data.valid === false) {
          expire();
          return;
        }
        setVerificationError(false);
        setIsAuthenticated(true);
        setUserRole(data.role || 'user');
        localStorage.setItem('user_role', data.role || 'user');
      })
      .catch(error => {
        if (!current()) return;
        const status = error?.response?.status;
        if (status === 401 || status === 403) expire();
        else setVerificationError(true);
      });
    return () => { active = false; };
  }, [verificationAttempt]);

  const retryVerification = () => {
    setVerificationError(false);
    setVerificationAttempt(previous => previous + 1);
  };

  // Listen for forced logout from API interceptor (e.g. expired/invalid token)
  useEffect(() => {
    const handleForceLogout = () => {
      setTrialSession(n => n + 1);
      setSessionExpired(true);
      setVerificationError(false);
      setIsAuthenticated(false);
      setUserRole('user');
      setShowLoginModal(true);
    };
    window.addEventListener('auth:logout', handleForceLogout);
    return () => window.removeEventListener('auth:logout', handleForceLogout);
  }, []);

  const login = () => {
    setTrialSession(n => n + 1);
    setSessionExpired(false);
    setVerificationError(false);
    setIsAuthenticated(true);
    const role = localStorage.getItem('user_role') || 'user';
    setUserRole(role);
    setShowLoginModal(false);
    // navigate는 호출자가 필요 시 직접 수행 (컨텍스트에 따라 다를 수 있으므로)
  };

  const logout = () => {
    setTrialSession(n => n + 1);
    setSessionExpired(false);
    setVerificationError(false);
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
      value={{ isAuthenticated, userRole, showLoginModal, setShowLoginModal, login, logout,
        verificationError, retryVerification, sessionExpired }}
    >
      <TrialSession session={trialSession}>{children}</TrialSession>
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
