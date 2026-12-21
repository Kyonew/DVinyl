/**
 * Consoles whose games come on a cartridge (or a card); every other one is taken for a
 * disc, their CD add-ons and CD models included. From mdemauroy's work on #271.
 */
const CARTRIDGE_PLATFORMS = /\b(nes|famicom|snes|super nintendo|nintendo entertainment|nintendo 64|n64|game ?boy|gba|ds|3ds|switch|virtual boy|mega ?drive|genesis|master system|game gear|sg-1000|32x|atari|lynx|jaguar|coleco|intellivision|vectrex|odyssey|neo ?geo(?! ?cd)|pc ?engine(?! ?cd)|turbografx(?!-? ?cd)|wonderswan|pok[eé]mon mini|pico)\b/i;

export function isCartridgePlatform(platform: unknown): boolean {
  return CARTRIDGE_PLATFORMS.test(String(platform ?? ''));
}
