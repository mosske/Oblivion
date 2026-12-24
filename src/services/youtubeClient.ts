import { Innertube } from 'youtubei.js';
import { getStoredYouTubeCookie } from './authService';
import { isNativePlatform, nativeFetchAdapter } from './nativeFetch';

let youtubeInstance: Innertube | null = null;
let activeCookie: string | null = null;

export const getYouTubeClient = async (oauthToken?: string) => {
  const ytAuth = getStoredYouTubeCookie();
  // (Re)create the client when the cookie changes so Nocturne-style cookie
  // login (native) is picked up; otherwise reuse the cached instance.
  if (!youtubeInstance || ytAuth !== activeCookie) {
    // Lite client creation: build the session context locally and skip the
    // remote innertube_config + session-data roundtrips. On the device, the
    // full create() could hang ~21s on those fetches (starving the download
    // queue); downloads and InnerTube calls need no player/session info, and
    // every request overrides the client context anyway (client: YTMUSIC).
    youtubeInstance = await Innertube.create({
      generate_session_locally: true,
      retrieve_innertube_config: false,
      retrieve_player: false,
      ...(ytAuth ? { cookie: ytAuth } : {}),
      // Native: route InnerTube through the NativeHttp bridge (no CORS, Cookie
      // header forwarded verbatim). Web: default fetch (backend proxy path).
      ...(isNativePlatform() ? { fetch: nativeFetchAdapter as any } : {}),
    } as any);
    activeCookie = ytAuth;
    // Set US region and English language by default to prevent regional IP noise
    if (youtubeInstance.session?.context?.client) {
      youtubeInstance.session.context.client.gl = 'US';
      youtubeInstance.session.context.client.hl = 'en';
    }
  }
  
  // Inject OAuth / Access Token if logged in
  if (oauthToken) {
    (youtubeInstance.session.oauth as any).accessToken = oauthToken;
    try {
      youtubeInstance.session.oauth.setTokens({
        access_token: oauthToken,
        refresh_token: '',
        expiry_date: new Date(Date.now() + 3600 * 1000).toISOString(),
      });
    } catch {}
  }

  return youtubeInstance;
};
