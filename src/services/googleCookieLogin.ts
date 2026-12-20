import { registerPlugin } from '@capacitor/core';

export interface GoogleCookieLoginResult {
  success: boolean;
  /** The captured YouTube/Google auth cookie string (SAPISID/SID/...). */
  cookie?: string;
}

export interface GoogleCookieLoginPlugin {
  /**
   * Nocturne-style handover: opens Google's ServiceLogin in a native WebView,
   * captures the auth cookie, and resolves with it. Rejects/resolves
   * `{ success: false }` if the user backs out.
   */
  login(): Promise<GoogleCookieLoginResult>;
  /** Clears the captured YouTube/Google cookies from the cookie jar. */
  logout(): Promise<{ success: boolean }>;
  /** Whether the cookie jar currently holds auth cookies. */
  isLoggedIn(): Promise<{ loggedIn: boolean }>;
}

export const GoogleCookieLogin = registerPlugin<GoogleCookieLoginPlugin>(
  'GoogleCookieLogin',
);