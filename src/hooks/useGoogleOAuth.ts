import { useCallback, useEffect, useRef, useState } from 'react';
import { db } from '../services/db';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { useNavigation } from '../context/NavigationContext';

export function useGoogleOAuth() {
  const { refreshSession } = useAuth();
  const { showToast } = useToast();
  const { navigate } = useNavigation();

  const [isGoogleLoading, setIsGoogleLoading] = useState(false);
  const [googleError, setGoogleError] = useState('');
  const [pendingLinkEmail, setPendingLinkEmail] = useState<string | null>(null);

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    const handleMessage = async (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!popupRef.current || event.source !== popupRef.current) return;

      const data = event.data as { type?: string; error?: string; email?: string } | undefined;
      if (!data?.type) return;

      if (data.type === 'OAUTH_AUTH_SUCCESS') {
        stopPolling();
        popupRef.current = null;
        const user = await refreshSession();
        setIsGoogleLoading(false);
        if (user) {
          showToast('Signed in successfully with Google.', 'success');
          navigate('/');
        } else {
          setGoogleError('Google sign-in completed, but session cookie could not be verified.');
        }
      } else if (data.type === 'OAUTH_LINK_REQUIRED') {
        stopPolling();
        popupRef.current = null;
        setIsGoogleLoading(false);
        setPendingLinkEmail(data.email || '');
        showToast('Confirm your existing account password to link Google Sign-In.', 'info');
      } else if (data.type === 'OAUTH_AUTH_ERROR') {
        stopPolling();
        popupRef.current = null;
        setIsGoogleLoading(false);
        const msg = data.error || 'Google authentication was cancelled or failed.';
        setGoogleError(msg);
        showToast(msg, 'error');
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPolling();
    };
  }, [navigate, refreshSession, showToast, stopPolling]);

  const startGoogleLogin = async () => {
    setGoogleError('');
    setPendingLinkEmail(null);
    setIsGoogleLoading(true);

    try {
      const authUrl = await db.getGoogleOAuthUrl();
      const popup = window.open(authUrl, 'google_oauth_popup', 'width=520,height=650');

      if (!popup) {
        setIsGoogleLoading(false);
        const msg = 'Popup blocked. Please allow popups in your browser to sign in with Google.';
        setGoogleError(msg);
        showToast(msg, 'error');
        return;
      }

      popupRef.current = popup;
      stopPolling();
      pollTimerRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopPolling();
        popupRef.current = null;
        setIsGoogleLoading(false);
        const currentUser = await refreshSession();
        if (currentUser) {
          showToast('Signed in successfully with Google.', 'success');
          navigate('/');
        }
      }, 500);
    } catch (err: unknown) {
      setIsGoogleLoading(false);
      const msg = err instanceof Error ? err.message : 'Unable to start Google Sign-In.';
      setGoogleError(msg);
      showToast(msg, 'error');
    }
  };

  return {
    isGoogleLoading,
    googleError,
    pendingLinkEmail,
    clearPendingLink: () => setPendingLinkEmail(null),
    startGoogleLogin,
  };
}
