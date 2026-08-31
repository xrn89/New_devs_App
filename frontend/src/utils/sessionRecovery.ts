/**
 * Session Recovery Utility
 * 
 * Handles recovery of Supabase sessions from localStorage
 */

import { supabase } from '../lib/supabase';
import { Session } from '@supabase/supabase-js';

// Storage key the local auth client actually writes to (localAuthClient.ts's
// private `storageKey`). This app never writes a Supabase-style
// `sb-<project>-auth-token` key, so recovery must not look for one.
const AUTH_STORAGE_KEY = 'base360-auth-token';

export class SessionRecovery {
  private static instance: SessionRecovery;
  private recoveryPromise: Promise<Session | null> | null = null;
  private recoveryStartTime: number | null = null;
  
  private constructor() {}
  
  static getInstance(): SessionRecovery {
    if (!SessionRecovery.instance) {
      SessionRecovery.instance = new SessionRecovery();
    }
    return SessionRecovery.instance;
  }
  
  /**
   * Attempts to recover a session from localStorage
   * This should be called on app initialization before any auth checks
   */
  async recoverSession(): Promise<Session | null> {
    if (typeof window !== 'undefined' && (window as any).__isLoggingOut) {
      console.log('[SessionRecovery] Skipping recovery - logout in progress');
      return null;
    }

    // If recovery is already in progress, check for timeout
    if (this.recoveryPromise) {
      const now = Date.now();
      // If recovery has been running for more than 10 seconds, reset it
      if (this.recoveryStartTime && now - this.recoveryStartTime > 10000) {
        console.log('[SessionRecovery] Recovery timeout - resetting');
        this.recoveryPromise = null;
        this.recoveryStartTime = null;
      } else {
        console.log('[SessionRecovery] Recovery already in progress, returning existing promise');
        return this.recoveryPromise;
      }
    }
    
    // Start new recovery
    this.recoveryStartTime = Date.now();

    // Create a new recovery promise with a timeout as a last-resort safety
    // net (e.g. a hung network request), not as the normal outcome. The
    // timer must be cancelled once real recovery finishes so it never fires
    // - and never logs - after the fact.
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<null>((resolve) => {
      timeoutId = setTimeout(() => {
        console.log('[SessionRecovery] Recovery timeout after 10s');
        resolve(null);
      }, 10000);
    });

    this.recoveryPromise = Promise.race([
      this.performRecovery(),
      timeoutPromise
    ]);

    try {
      const result = await this.recoveryPromise;
      return result;
    } finally {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
      // Clear the promise after completion
      this.recoveryPromise = null;
      this.recoveryStartTime = null;
    }
  }
  
  private async performRecovery(): Promise<Session | null> {

    try {
      console.log('[SessionRecovery] Attempting to recover session from storage...');

      // Ask the auth client for its current, already-validated session.
      // localAuthClient.getSession() loads from its own storage key on
      // construction and verifies the token against /api/v1/auth/me.
      const { data: { session }, error } = await supabase.auth.getSession();

      if (error) {
        console.error('[SessionRecovery] Error getting session:', error);
        return null;
      }

      if (session) {
        console.log('[SessionRecovery] Session recovered successfully');
        return session;
      }

      // No in-memory session on the client. Fall back to reading the local
      // client's own storage key directly - this app never writes a
      // Supabase-style `sb-<project>-auth-token` key, so that is the only
      // key worth checking.
      console.log('[SessionRecovery] No session from getSession, checking localStorage directly...');

      const storedData = localStorage.getItem(AUTH_STORAGE_KEY);

      if (storedData) {
        try {
          const parsed = JSON.parse(storedData);

          if (parsed?.access_token) {
            console.log('[SessionRecovery] Found stored session, restoring via auth client...');

            const { error: restoreError } = await supabase.auth.setSession(parsed);

            if (!restoreError) {
              console.log('[SessionRecovery] Session restored from localStorage');
              return parsed as Session;
            } else {
              console.error('[SessionRecovery] Failed to restore session:', restoreError);
            }
          }
        } catch (e) {
          console.error('[SessionRecovery] Failed to parse stored session:', e);
        }
      }

      console.log('[SessionRecovery] No recoverable session found');
      return null;
    } catch (error) {
      console.error('[SessionRecovery] Recovery error:', error);
      return null;
    }
  }
  
  /**
   * Ensures a session is properly persisted to localStorage
   */
  async persistSession(session: Session): Promise<void> {
    try {
      console.log('[SessionRecovery] Persisting session to storage...');
      
      await supabase.auth.setSession({
        access_token: session.access_token,
        refresh_token: session.refresh_token
      });
      
      console.log('[SessionRecovery] Session persisted successfully');
    } catch (error) {
      console.error('[SessionRecovery] Failed to persist session:', error);
    }
  }
  
  /**
   * Clears any stored session data
   */
  clearStoredSession(): void {
    try {
      localStorage.removeItem(AUTH_STORAGE_KEY);
      console.log('[SessionRecovery] Stored session cleared');
    } catch (error) {
      console.error('[SessionRecovery] Failed to clear stored session:', error);
    }
  }

  /**
   * Alias for recoverSession to maintain compatibility with AuthContext
   * Returns user object wrapped for compatibility with legacy code
   */
  async tryRecover(): Promise<{ user: any } | null> {
    if (typeof window !== 'undefined' && (window as any).__isLoggingOut) {
      console.log('[SessionRecovery] Skipping tryRecover - logout in progress');
      return null;
    }

    try {
      const session = await this.recoverSession();
      if (session && session.user) {
        return { user: session.user };
      }
      return null;
    } catch (error) {
      console.error('[SessionRecovery] tryRecover failed:', error);
      return null;
    }
  }
}

export const sessionRecovery = SessionRecovery.getInstance();