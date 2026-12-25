import { artistsOf, cleanName } from './pressing';

/** A track as Discogs lists it, in the fields the plugin stores. */
export interface DiscogsTrack {
  position: string;
  title: string;
  duration: string;
  artist?: string;
}

/** The artists of one track as a line, linked by the words Discogs puts between them ("A Feat. B"). */
function trackArtist(track: any): string {
  const artists: any[] = (Array.isArray(track?.artists) ? track.artists : []).filter((a: any) => cleanName(a?.name));
  return artists.map((a, i) => {
    const join = String(a.join || ',').trim();
    const link = i === artists.length - 1 ? '' : /^[,;]?$/.test(join) ? ', ' : ` ${join} `;
    return cleanName(a.name) + link;
  }).join('');
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The tracklist of a Discogs release. A track carries its artist only when it is not the
 * release's own, as on a compilation or a split: anywhere else it would say the same name
 * on every line.
 */
export function tracklistOf(release: any): DiscogsTrack[] {
  const releaseArtist = artistsOf(release);
  const releaseLine = trackArtist(release);
  return (Array.isArray(release?.tracklist) ? release.tracklist : []).map((track: any) => {
    const artist = trackArtist(track);
    const own = artist && !same(artist, releaseArtist) && !same(artist, releaseLine);
    return {
      position: String(track?.position ?? ''),
      title: String(track?.title ?? ''),
      duration: String(track?.duration ?? ''),
      ...(own ? { artist } : {})
    };
  });
}
