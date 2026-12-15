// Discogs format descriptors treated as "format" (vs. colour/variant), music-specific.
export const STANDARD_FORMAT_TERMS: string[] = [
  'Vinyl', 'LP', 'Album', 'Reissue', 'Repress', 'Stereo', 'Gatefold',
  '12"', '10"', '7"', 'Limited Edition', 'Compilation', 'Deluxe Edition', 'Numbered', 'Promo',
  // What a record is and how it plays: format words, not a colour or an edition.
  '33 ⅓ RPM', '45 RPM', '78 RPM', 'EP', 'Single', 'Maxi-Single', 'Mini-Album', 'Mono'
];

/** The currencies Discogs quotes prices in (its curr_abbr). It refuses any other. */
export const DISCOGS_CURRENCIES = ['EUR', 'USD', 'GBP', 'AUD', 'BRL', 'CAD', 'CHF', 'JPY', 'MXN', 'NZD', 'SEK', 'ZAR'];
