import { Track, Album, Playlist, User } from "../types";
import { getInMemoryToken } from "./authService";
import { innertubeClientActive, innertubeContentActive, searchClient, type ClientSearchItem } from "./innertubeOps";

/** Map a client InnerTube search item to the backend result shape. */
export function mapClientSearchItem(it: ClientSearchItem): any {
  const videoId = it.youtubeVideoId || (it.type === "track" ? it.id : undefined);
  return {
    id: it.id,
    youtubeVideoId: videoId,
    playlistId: it.playlistId,
    channelId: it.channelId,
    title: it.title,
    artist: it.artist || "Unknown Artist",
    album: "",
    type: it.type === "playlist" ? "track" : it.type,
    coverUrl: it.coverUrl,
    audioUrl: videoId ? `/api/youtube/stream/${videoId}` : undefined,
    genre: "Music",
    playsCount: 0,
  };
}

/**
 * YouTube search that transparently uses client-side InnerTube on native
 * (Nocturne style) and the backend proxy otherwise. Always resolves to
 * { results: [...] } — never throws.
 */
export async function ytSearchJson(
  query: string,
  type: string,
  authHeaders: Record<string, string>,
): Promise<{ results: any[] }> {
  if (innertubeContentActive()) {
    try {
      const items = await searchClient(query, type);
      return { results: items.map(mapClientSearchItem) };
    } catch (err) {
      console.warn("Client InnerTube search failed (home feed):", err);
      return { results: [] };
    }
  }
  try {
    const res = await fetch(
      `/api/youtube/search?q=${encodeURIComponent(query)}&type=${encodeURIComponent(type)}`,
      { headers: authHeaders },
    );
    if (res.ok) {
      const data = await res.json().catch(() => ({ results: [] }));
      return { results: data.results || [] };
    }
  } catch (err) {
    console.warn("Backend search failed (home feed):", err);
  }
  return { results: [] };
}

export const OBLIVION_PLAYBACK_HISTORY_KEY = "OBLIVION_PLAYBACK_HISTORY";

export interface PlaybackHistoryItem extends Track {
  playedAt?: number;
  mediaType?: "song" | "video";
}

/**
 * Retrieves the local playback history from localStorage.
 */
export function getPlaybackHistory(): PlaybackHistoryItem[] {
  try {
    const raw = localStorage.getItem(OBLIVION_PLAYBACK_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((item) => item && (item.id || item.youtubeVideoId));
    }
  } catch (err) {
    console.warn("Failed to parse OBLIVION_PLAYBACK_HISTORY:", err);
  }
  return [];
}

/**
 * Records a track or video into the local playback history.
 */
export function recordPlaybackHistory(track: Track, mediaType?: "song" | "video") {
  if (!track) return;
  try {
    const trId = track.id || track.youtubeVideoId;
    if (!trId) return;

    const existing = getPlaybackHistory();
    const filtered = existing.filter((item) => (item.id || item.youtubeVideoId) !== trId);

    const isVideo = mediaType === "video" || track.isVideo || Boolean(track.channelTitle && !track.album);

    filtered.unshift({
      ...track,
      id: trId,
      playedAt: Date.now(),
      mediaType: isVideo ? "video" : "song",
    });

    localStorage.setItem(OBLIVION_PLAYBACK_HISTORY_KEY, JSON.stringify(filtered.slice(0, 60)));
  } catch (err) {
    console.warn("Failed to record OBLIVION_PLAYBACK_HISTORY:", err);
  }
}

/**
 * Extracts unique artist names from the user's library playlists and tracks.
 */
export function extractUserLibraryArtists(playlists: Playlist[]): string[] {
  const artists = new Set<string>();

  if (Array.isArray(playlists)) {
    for (const pl of playlists) {
      if (pl.artist && typeof pl.artist === "string") {
        const clean = pl.artist.trim();
        if (clean && clean.toLowerCase() !== "youtube" && clean.toLowerCase() !== "various artists") {
          artists.add(clean);
        }
      }
      if (Array.isArray(pl.tracks)) {
        for (const t of pl.tracks) {
          if (t && t.artist && typeof t.artist === "string") {
            const clean = t.artist.trim();
            if (clean && clean.toLowerCase() !== "unknown artist") {
              artists.add(clean);
            }
          }
        }
      }
    }
  }

  // Also extract from playback history
  const history = getPlaybackHistory();
  for (const h of history.slice(0, 20)) {
    if (h.artist && typeof h.artist === "string" && h.artist !== "Unknown Artist") {
      artists.add(h.artist.trim());
    }
  }

  return Array.from(artists);
}

export interface CuratedGenreItem {
  id: string;
  title: string;
  query: string;
  color: string;
  matchedFromUser?: boolean;
}

const ALL_GENRES_CATALOG: CuratedGenreItem[] = [
  { id: "jazz", title: "Jazz & Blues", query: "Smooth Jazz and Blues Classics", color: "from-amber-700 to-amber-900" },
  { id: "kpop", title: "K-Pop", query: "Top K-Pop Music Hits Official", color: "from-violet-500 to-fuchsia-600" },
  { id: "funk", title: "Funk & Soul", query: "Classic Funk and Soul Grooves", color: "from-orange-600 to-amber-800" },
  { id: "gaming", title: "Gaming OST", query: "Epic Gaming Soundtracks and OST", color: "from-purple-600 to-indigo-950" },
  { id: "classical", title: "Classical", query: "Top Classical Music Masterpieces", color: "from-slate-700 to-zinc-900" },
  { id: "rnb", title: "R&B", query: "Top R&B Soul Hits", color: "from-pink-600 to-purple-800" },
  { id: "pop", title: "Pop Hits", query: "Top Pop Music Hits", color: "from-pink-500 to-rose-600" },
  { id: "hiphop", title: "Hip-Hop & Rap", query: "Top Hip Hop Rap Hits Official", color: "from-amber-600 to-orange-700" },
  { id: "rock", title: "Rock & Alternative", query: "Top Rock Alternative Hits", color: "from-red-700 to-zinc-900" },
  { id: "electronic", title: "Electronic / EDM", query: "Top EDM Electronic Dance Music", color: "from-cyan-500 to-blue-700" },
  { id: "lofi", title: "Lo-Fi & Chill", query: "Lofi hip hop chill beats to study relax", color: "from-teal-700 to-indigo-800" },
  { id: "indie", title: "Indie", query: "Top Indie Pop Rock Music", color: "from-emerald-600 to-teal-700" },
];

/**
 * Detects genres user listens to from their playlist titles and tracks.
 */
export function extractUserLibraryGenres(playlists: Playlist[]): CuratedGenreItem[] {
  const combinedText = playlists
    .map((p) => `${p.title} ${p.description || ""} ${p.tracks?.map((t) => `${t.title} ${t.artist}`).join(" ") || ""}`)
    .join(" ")
    .toLowerCase();

  const matched: CuratedGenreItem[] = [];
  const unmatched: CuratedGenreItem[] = [];

  for (const g of ALL_GENRES_CATALOG) {
    const key = g.id.toLowerCase();
    const titleKey = g.title.toLowerCase();
    if (combinedText.includes(key) || combinedText.includes(titleKey) || (key === "gaming" && combinedText.includes("ost"))) {
      matched.push({ ...g, matchedFromUser: true });
    } else {
      unmatched.push(g);
    }
  }

  // Prioritize matched genres, then fill up to 8 total
  return [...matched, ...unmatched].slice(0, 8);
}

export interface MusicVideoItem extends Track {
  matchedSource?: string;
  matchedType?: "artist" | "playlist" | "recommended";
}

export interface HomePodcastItem {
  id: string;
  youtubeVideoId: string;
  title: string;
  channelTitle: string;
  coverUrl: string;
  durationText?: string;
  duration?: number;
  description?: string;
  sourceReason?: string;
  isSubscribed?: boolean;
}

export interface PersonalizedHomeData {
  jumpBackIn: Playlist[];
  listenAgain: PlaybackHistoryItem[];
  musicVideos: MusicVideoItem[];
  podcasts: HomePodcastItem[];
  newReleasesForYou: Album[];
  quickPicks: Playlist[];
  communityPlaylists: Playlist[];
  livePerformances: Track[];
  albumsForYou: Album[];
  musicGenres: CuratedGenreItem[];
  moodFilters: string[];
}

/**
 * Fetches all dynamic personalized sections for an authenticated user.
 */
export async function fetchPersonalizedHomeFeed(
  user: User | null | undefined,
  playlists: Playlist[],
  activeMood = "All"
): Promise<PersonalizedHomeData> {
  let activeToken = user?.accessToken || getInMemoryToken() || "";
  if (!activeToken) {
    try {
      const saved = localStorage.getItem("oblivion_saved_user");
      if (saved) {
        const parsed = JSON.parse(saved);
        activeToken = parsed?.accessToken || "";
      }
    } catch {}
  }

  const authHeaders: Record<string, string> = {};
  if (activeToken) {
    authHeaders["Authorization"] = `Bearer ${activeToken}`;
  }

  // 1. Jump Back In: user playlists with actual tracks (top 4-6)
  const validUserPlaylists = (playlists || []).filter(
    (p) => p && ((Array.isArray(p.tracks) && p.tracks.length > 0) || (p.tracksCount && p.tracksCount > 0))
  );

  const jumpBackIn: Playlist[] = validUserPlaylists.slice(0, 6);

  // 2. Quick Picks: shortcuts to favorite user playlists
  const quickPicks: Playlist[] = validUserPlaylists.slice(0, 8);

  // 3. Listen Again: from local playback history
  const history = getPlaybackHistory();
  let listenAgain = history.slice(0, 16);

  // If local history is small, fetch recent liked/popular songs to fill
  if (listenAgain.length < 6 && validUserPlaylists.length > 0) {
    const fallbackTracks: Track[] = [];
    for (const pl of validUserPlaylists) {
      if (Array.isArray(pl.tracks)) {
        for (const t of pl.tracks) {
          if (t && !listenAgain.some((item) => (item.id || item.youtubeVideoId) === (t.id || t.youtubeVideoId))) {
            fallbackTracks.push({ ...t, isVideo: false });
          }
        }
      }
    }
    listenAgain = [...listenAgain, ...fallbackTracks].slice(0, 16);
  }

  // 4. Extract Artists and Playlists from user library
  const userArtists = extractUserLibraryArtists(playlists);
  const primaryArtists = userArtists.slice(0, 4);

  // Extract meaningful playlist names and tracks for video discovery
  const userPlaylistNames: string[] = [];
  const playlistSampleTracks: { title: string; artist: string; playlistTitle: string }[] = [];

  for (const pl of validUserPlaylists) {
    if (pl && pl.title && typeof pl.title === "string") {
      const cleanTitle = pl.title.trim();
      const lower = cleanTitle.toLowerCase();
      if (cleanTitle && lower !== "liked music" && lower !== "favorites" && !cleanTitle.startsWith("pl_")) {
        userPlaylistNames.push(cleanTitle);
      }
    }
    if (Array.isArray(pl.tracks)) {
      for (const t of pl.tracks.slice(0, 4)) {
        if (t && t.title && t.artist && t.artist !== "Unknown Artist") {
          playlistSampleTracks.push({
            title: t.title,
            artist: t.artist,
            playlistTitle: pl.title || "Playlist",
          });
        }
      }
    }
  }

  // 5. Query dynamic recommendations in parallel

  // Music Videos queries tailored to user's playlists and artists
  const musicVideoQueries: Promise<{ results: any[]; source: string; type: "artist" | "playlist" | "recommended" }>[] = [];

  // Query 1: Top artist official music video
  if (primaryArtists.length > 0) {
    const a1 = primaryArtists[0];
    musicVideoQueries.push(
      ytSearchJson(`${a1} official music video`, "video", authHeaders)
        .then((data) => ({ results: data.results || [], source: a1, type: "artist" as const }))
        .catch(() => ({ results: [], source: a1, type: "artist" as const }))
    );
  }

  // Query 2: Second top artist official music video
  if (primaryArtists.length > 1) {
    const a2 = primaryArtists[1];
    musicVideoQueries.push(
      ytSearchJson(`${a2} official music video`, "video", authHeaders)
        .then((data) => ({ results: data.results || [], source: a2, type: "artist" as const }))
        .catch(() => ({ results: [], source: a2, type: "artist" as const }))
    );
  }

  // Query 3: Based on user's playlists or playlist tracks
  if (userPlaylistNames.length > 0) {
    const plName = userPlaylistNames[0];
    musicVideoQueries.push(
      ytSearchJson(`${plName} music video`, "video", authHeaders)
        .then((data) => ({ results: data.results || [], source: plName, type: "playlist" as const }))
        .catch(() => ({ results: [], source: plName, type: "playlist" as const }))
    );
  } else if (playlistSampleTracks.length > 0) {
    const sample = playlistSampleTracks[0];
    musicVideoQueries.push(
      ytSearchJson(`${sample.artist} ${sample.title} official music video`, "video", authHeaders)
        .then((data) => ({ results: data.results || [], source: sample.playlistTitle, type: "playlist" as const }))
        .catch(() => ({ results: [], source: sample.playlistTitle, type: "playlist" as const }))
    );
  }

  // Query 4: Additional artist or playlist track
  if (primaryArtists.length > 2) {
    const a3 = primaryArtists[2];
    musicVideoQueries.push(
      ytSearchJson(`${a3} official music video`, "video", authHeaders)
        .then((data) => ({ results: data.results || [], source: a3, type: "artist" as const }))
        .catch(() => ({ results: [], source: a3, type: "artist" as const }))
    );
  } else if (userPlaylistNames.length > 1) {
    const plName2 = userPlaylistNames[1];
    musicVideoQueries.push(
      ytSearchJson(`${plName2} music video`, "video", authHeaders)
        .then((data) => ({ results: data.results || [], source: plName2, type: "playlist" as const }))
        .catch(() => ({ results: [], source: plName2, type: "playlist" as const }))
    );
  }

  // Fallback if empty library
  if (primaryArtists.length === 0 && userPlaylistNames.length === 0) {
    musicVideoQueries.push(
      ytSearchJson("Top Official Music Videos 2026", "video", authHeaders)
        .then((data) => ({ results: data.results || [], source: "Trending", type: "recommended" as const }))
        .catch(() => ({ results: [], source: "Trending", type: "recommended" as const }))
    );
  }

  const searchQueries: Promise<any>[] = [];

  // A. New releases for you (matching user's artists)
  const newReleasesQuery = primaryArtists.length > 0
    ? `${primaryArtists[0]} new album 2026`
    : "New Music Releases 2026 Album Official";
  searchQueries.push(
    ytSearchJson(newReleasesQuery, "album", authHeaders)
  );

  // B. Live performances by user's artists
  const liveQuery = primaryArtists.length > 0
    ? `${primaryArtists[0]} live concert performance official music video`
    : "Top live concert performance official music video";
  searchQueries.push(
    ytSearchJson(liveQuery, "track", authHeaders)
  );

  // C. Albums for you (matching user's artists)
  const albumQuery = primaryArtists.length > 1
    ? `${primaryArtists[1]} full album`
    : primaryArtists.length > 0
    ? `${primaryArtists[0]} full album`
    : "Best albums of all time music";
  searchQueries.push(
    ytSearchJson(albumQuery, "album", authHeaders)
  );

  // D. From the community (public playlists with actual tracks matching user's artists)
  const communityQuery = primaryArtists.length > 0
    ? `${primaryArtists[0]} playlist hits`
    : "Top Hits Playlist 2026";
  searchQueries.push(
    ytSearchJson(communityQuery, "playlist", authHeaders)
  );

  // E. Podcasts for You: latest episodes from subscribed podcasters & regular watch history
  const podcastsPromise = fetchPersonalizedPodcasts(authHeaders, history);

  const [musicVideoGroups, newReleasesRes, liveRes, albumsRes, communityRes, podcasts] = await Promise.all([
    Promise.all(musicVideoQueries),
    ...searchQueries,
    podcastsPromise,
  ]);

  // Aggregate music videos
  const musicVideos: MusicVideoItem[] = [];
  const seenVideoIds = new Set<string>();

  for (const group of musicVideoGroups) {
    if (!group || !Array.isArray(group.results)) continue;
    for (const item of group.results) {
      const vId = item.id || item.youtubeVideoId;
      if (!vId || seenVideoIds.has(vId)) continue;
      seenVideoIds.add(vId);
      musicVideos.push({
        ...item,
        id: vId,
        youtubeVideoId: vId,
        isVideo: true,
        mediaType: "video",
        coverUrl: item.coverUrl || `https://i.ytimg.com/vi/${vId}/hqdefault.jpg`,
        matchedSource: group.source,
        matchedType: group.type,
      });
    }
  }

  const newReleasesForYou: Album[] = (newReleasesRes?.results || [])
    .filter((a: any) => a && (a.id || a.playlistId) && a.tracksCount !== 0)
    .slice(0, 10);

  const livePerformances: Track[] = (liveRes?.results || [])
    .filter((t: any) => t && (t.id || t.youtubeVideoId))
    .map((t: any) => ({ ...t, isVideo: true }))
    .slice(0, 10);

  const albumsForYou: Album[] = (albumsRes?.results || [])
    .filter((a: any) => a && (a.id || a.playlistId) && a.tracksCount !== 0)
    .slice(0, 10);

  const communityPlaylists: Playlist[] = (communityRes?.results || [])
    .filter((p: any) => p && (p.id || p.playlistId) && !p.id?.startsWith("pl_"))
    .map((p: any) => ({
      id: p.id || p.playlistId,
      title: p.title || "Community Playlist",
      description: p.artist ? `Curated by ${p.artist}` : "Curated YouTube Playlist",
      coverUrl: p.coverUrl || "",
      tracksCount: p.tracksCount || 25,
      tracks: [],
    }))
    .slice(0, 8);

  // 6. Music Genres personalized
  const musicGenres = extractUserLibraryGenres(playlists);

  return {
    jumpBackIn,
    listenAgain,
    musicVideos: musicVideos.slice(0, 16),
    podcasts: podcasts || [],
    newReleasesForYou,
    quickPicks,
    communityPlaylists,
    livePerformances,
    albumsForYou,
    musicGenres,
    moodFilters: ["All", "Relax", "Workout", "Focus", "Energize", "Commute", "Party", "Romance", "Sleep"],
  };
}

/**
 * Fetches latest podcast episodes tailored to podcasters the user is subscribed to
 * and channels/podcasters they watch on a regular basis (derived from playback history).
 */
export async function fetchPersonalizedPodcasts(
  authHeaders: Record<string, string>,
  history: PlaybackHistoryItem[]
): Promise<HomePodcastItem[]> {
  const podcasts: HomePodcastItem[] = [];
  const seenIds = new Set<string>();

  // 1. Fetch user subscriptions if available (client InnerTube path skips:
  // no subscriptions browse wired yet; history-based targets still work).
  let subscriptions: { channelId: string; title: string; description: string; coverUrl: string }[] = [];
  if (!innertubeClientActive()) {
    try {
      const subRes = await fetch("/api/youtube/subscriptions", { headers: authHeaders });
      if (subRes.ok) {
        const subData = await subRes.json();
        subscriptions = subData.subscriptions || [];
      }
    } catch (err) {
      console.warn("Could not fetch user subscriptions for podcasts:", err);
    }
  }

  // 2. Identify channels/podcasters watched on a regular basis from history
  const channelWatchCount: Record<string, number> = {};
  const podcastKeywords = [
    "podcast",
    "interview",
    "episode",
    "show",
    "talk",
    "conversation",
    "discussion",
    "breakdown",
    "tiny desk",
    "sessions",
    "experience",
  ];

  for (const item of history) {
    const candidateName = item.channelTitle || item.uploader || item.artist;
    if (
      candidateName &&
      candidateName !== "Unknown Artist" &&
      candidateName.toLowerCase() !== "youtube" &&
      candidateName.toLowerCase() !== "various artists"
    ) {
      const lowerTitle = (item.title || "").toLowerCase();
      const isPodcastTitle = podcastKeywords.some((kw) => lowerTitle.includes(kw));
      const weight = item.isVideo || item.mediaType === "video" || isPodcastTitle || (item.duration && item.duration > 600) ? 2 : 1;
      channelWatchCount[candidateName] = (channelWatchCount[candidateName] || 0) + weight;
    }
  }

  // Sort channels by watch frequency
  const frequentChannels = Object.entries(channelWatchCount)
    .sort((a, b) => b[1] - a[1])
    .map(([name]) => name);

  // 3. Build target podcasters: Subscribed first, then frequent watch history
  interface PodcasterTarget {
    name: string;
    sourceReason: string;
    isSubscribed: boolean;
  }

  const targets: PodcasterTarget[] = [];
  const addedNames = new Set<string>();

  // A. From user subscriptions
  for (const sub of subscriptions.slice(0, 4)) {
    const key = sub.title.toLowerCase().trim();
    if (!addedNames.has(key)) {
      targets.push({
        name: sub.title,
        sourceReason: "Subscribed Podcaster",
        isSubscribed: true,
      });
      addedNames.add(key);
    }
  }

  // B. From frequent watch history
  for (const name of frequentChannels.slice(0, 4)) {
    const key = name.toLowerCase().trim();
    if (!addedNames.has(key)) {
      targets.push({
        name,
        sourceReason: "Frequently Watched",
        isSubscribed: false,
      });
      addedNames.add(key);
    }
  }

  // C. Curated high-caliber musical & cultural podcast fallbacks for new users
  const defaultPodcasters = [
    { name: "Song Exploder", sourceReason: "Artist Deep-Dive", isSubscribed: false },
    { name: "NPR Music Tiny Desk", sourceReason: "Live Acoustic Shows", isSubscribed: false },
    { name: "Lex Fridman Podcast", sourceReason: "Long-form In-depth Conversations", isSubscribed: false },
    { name: "Tape Notes Podcast", sourceReason: "Studio Music Production", isSubscribed: false },
    { name: "The Joe Rogan Experience", sourceReason: "Popular Talk Show", isSubscribed: false },
  ];

  for (const def of defaultPodcasters) {
    if (targets.length >= 4) break;
    const key = def.name.toLowerCase().trim();
    if (!addedNames.has(key)) {
      targets.push(def);
      addedNames.add(key);
    }
  }

  // 4. Query YouTube in parallel for recent full podcast episodes
  const queries = targets.slice(0, 4).map(async (t) => {
    try {
      const q = `${t.name} podcast full episode latest`;
      const data = await ytSearchJson(q, "video", authHeaders);
      return (data.results || []).slice(0, 4).map((item: any) => ({
        ...item,
        channelTitle: t.name,
        sourceReason: t.sourceReason,
        isSubscribed: t.isSubscribed,
      }));
    } catch {
      return [];
    }
  });

  const queryResults = await Promise.all(queries);

  for (const group of queryResults) {
    for (const item of group) {
      const vId = item.id || item.youtubeVideoId;
      if (!vId || seenIds.has(vId)) continue;
      seenIds.add(vId);

      podcasts.push({
        id: vId,
        youtubeVideoId: vId,
        title: item.title || "Podcast Episode",
        channelTitle: item.channelTitle || item.artist || item.uploader || "Podcaster",
        coverUrl: item.coverUrl || `https://i.ytimg.com/vi/${vId}/hqdefault.jpg`,
        durationText: item.durationText,
        duration: item.duration,
        description: item.album || item.description || "Full Episode & Discussion",
        sourceReason: item.sourceReason,
        isSubscribed: item.isSubscribed,
      });
    }
  }

  return podcasts.slice(0, 16);
}
