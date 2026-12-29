/**
 * A provider's social pages (providers.social: instagram / tiktok / facebook), as links that are safe to show.
 *
 * What is stored is whatever was typed: '@handle', 'handle', 'instagram.com/handle' or a full address. Only a
 * link on that network's own site is ever returned, so a mistyped or odd value simply shows nothing.
 * The parent app keeps its own copy (frontends/parent/src/lib/socialLinks.ts): the two apps share no code.
 */
export type SocialKey = 'instagram' | 'tiktok' | 'facebook';

export const SOCIAL_KEYS: SocialKey[] = ['instagram', 'tiktok', 'facebook'];

export const SOCIAL_LABEL: Record<SocialKey, string> = { instagram: 'Instagram', tiktok: 'TikTok', facebook: 'Facebook' };

const HOSTS: Record<SocialKey, string[]> = {
  instagram: ['instagram.com'],
  tiktok: ['tiktok.com'],
  facebook: ['facebook.com', 'fb.com', 'fb.watch'],
};

export function socialUrl(key: SocialKey, raw: string | null | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  // A plain handle: letters, numbers, dots, dashes and underscores, with or without the @.
  if (/^@?[\w.-]+$/.test(value) && !/^www\./i.test(value) && !HOSTS[key].some((h) => value.toLowerCase().endsWith(h))) {
    const handle = value.replace(/^@/, '');
    if (!handle) return null;
    return key === 'instagram' ? `https://www.instagram.com/${handle}`
      : key === 'tiktok' ? `https://www.tiktok.com/@${handle}`
      : `https://www.facebook.com/${handle}`;
  }
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    const host = url.hostname.toLowerCase();
    const ours = HOSTS[key].some((h) => host === h || host.endsWith(`.${h}`));
    if (!ours || url.pathname.replace(/\/+$/, '') === '') return null;
    url.protocol = 'https:';
    return url.toString();
  } catch {
    return null;
  }
}

/** The pages a provider has filled in, in the order they are shown. */
export function socialLinks(social: unknown): { key: SocialKey; label: string; url: string }[] {
  const s = (social && typeof social === 'object' ? social : {}) as Partial<Record<SocialKey, string | null>>;
  return (['instagram', 'tiktok', 'facebook'] as const).flatMap((key) => {
    const url = socialUrl(key, typeof s[key] === 'string' ? s[key] : null);
    return url ? [{ key, label: SOCIAL_LABEL[key], url }] : [];
  });
}
