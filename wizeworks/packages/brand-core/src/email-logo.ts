// The picture a platform email puts in its masthead: `<BRAND>_EMAIL_LOGO`.
//
// The masthead set the product's NAME as styled type (`PlatformWordmark`), which
// is a fair copy of sparx — its mark is its letterforms with an Ember "x" — and
// is not Piggles' logo at all: the pink dot over the "i" is drawn, not typed.
// Inline SVG would carry it, but Gmail and Outlook strip SVG from mail, so a
// mail-safe logo has to be a hosted raster. This is where that raster is named.
//
// Configuration rather than a lookup for RULE #0: this layer names no brand.
// The file is hosted by the brand's own site (sparx.works, meetpiggles.com), so
// it ships and versions with the brand that owns the art.
//
// The picture is drawn for the masthead INK — light letterforms on the dark
// band — so it is a masthead asset, not a general-purpose logo.

export interface BrandEmailLogo {
  /** Absolute https URL of the raster (PNG). */
  url: string;
  /** DISPLAY width in CSS px. The file is drawn at 3x for sharp screens. */
  width: number;
  /** DISPLAY height in CSS px. */
  height: number;
}

function readEnv(name: string): string | null {
  if (typeof process === 'undefined') return null;
  const value = process.env[name];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function isSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 600;
}

function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * One brand's email masthead logo, or null.
 *
 * Null on anything malformed, never a throw: the masthead then sets the name as
 * type, which is what every email had before this existed. A logo that fails to
 * parse is a cosmetic miss; an email worker that throws is a queue that stops.
 * An `http:` URL is refused too — mail clients block mixed content, and a
 * blocked picture is a broken-image icon where the brand should be.
 */
export function resolveEmailLogo(brand: string | null | undefined): BrandEmailLogo | null {
  const key = (brand ?? '').trim().toLowerCase() || 'sparx';
  const raw = readEnv(`${key.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_EMAIL_LOGO`);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { url, width, height } = parsed as Record<string, unknown>;
    if (!isHttpsUrl(url) || !isSize(width) || !isSize(height)) return null;
    return { url, width, height };
  } catch {
    return null;
  }
}
