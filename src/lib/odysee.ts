export interface OdyseeVideo {
  format: 'odysee';
  id: string;
  name: string;
  claimId: string;
  title: string;
  creator: string;
  image?: string;
  duration?: number;
}

/** Construct player URLs only from validated Odysee claim identifiers. */
export function odyseeUrls(video: OdyseeVideo): { embed: string; external: string } | null {
  // Control characters are rejected on purpose to block unsafe filenames.
  // eslint-disable-next-line no-control-regex
  if (!/^[a-f0-9]{40}$/i.test(video.claimId) || !video.name || video.name === '.' || video.name === '..' || video.name.length > 255 || /[\u0000-\u001f/\\]/.test(video.name)) return null;
  const name = encodeURIComponent(video.name);
  const id = video.claimId.toLowerCase();
  return { embed: `https://odysee.com/$/embed/${name}/${id}`, external: `https://odysee.com/${name}:${id}` };
}
