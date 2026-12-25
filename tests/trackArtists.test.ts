import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tracklistOf } from '../plugins/music/tracks';

const track = (title: string, ...artists: any[]) => ({ position: 'A1', type_: 'track', title, duration: '3:00', artists });

test('a compilation keeps the artist of each track, without the number of a homonym', () => {
  const tracks = tracklistOf({
    artists: [{ name: 'Various', join: '' }],
    tracklist: [track('Maximizing The Audience', { name: 'Wim Mertens', join: '' }), track('Lithium', { name: 'Nirvana (2)', join: '' })]
  });
  assert.deepEqual(tracks, [
    { position: 'A1', title: 'Maximizing The Audience', duration: '3:00', artist: 'Wim Mertens' },
    { position: 'A1', title: 'Lithium', duration: '3:00', artist: 'Nirvana' }
  ]);
});

test('several artists are linked as Discogs links them', () => {
  const [feat, list] = tracklistOf({
    artists: [{ name: 'Various' }],
    tracklist: [
      track('One', { name: 'Santana', join: 'Feat.' }, { name: 'Rob Thomas', join: '' }),
      track('Two', { name: 'A', join: ',' }, { name: 'B (3)', join: '&' }, { name: 'C', join: '' })
    ]
  });
  assert.equal(feat!.artist, 'Santana Feat. Rob Thomas');
  assert.equal(list!.artist, 'A, B & C');
});

test('a track by the artist of the record does not repeat it', () => {
  const tracks = tracklistOf({
    artists: [{ name: 'Simon', join: '&' }, { name: 'Garfunkel', join: '' }],
    tracklist: [track('Duo', { name: 'Simon', join: '&' }, { name: 'Garfunkel', join: '' }), track('Plain'), track('Solo', { name: 'Simon', join: '' })]
  });
  assert.deepEqual(tracks.map(t => t.artist), [undefined, undefined, 'Simon']);
  assert.equal('artist' in tracks[1]!, false);
});

test('a release without a tracklist gives none', () => {
  assert.deepEqual(tracklistOf({}), []);
  assert.deepEqual(tracklistOf(null), []);
});
