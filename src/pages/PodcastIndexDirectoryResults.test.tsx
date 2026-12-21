import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { PodcastIndexDirectoryResults } from './PodcastsPage';
import type { PodcastShow } from '@/hooks/usePodcasts';

const show = (overrides: Partial<PodcastShow> & Pick<PodcastShow, 'id' | 'title'>): PodcastShow => ({
  source: 'podcast-index',
  medium: 'podcast',
  feedId: 100,
  ...overrides,
});

function renderResults(shows: PodcastShow[]) {
  return render(
    <MemoryRouter>
      <PodcastIndexDirectoryResults shows={shows} onSelectShow={vi.fn()} />
    </MemoryRouter>,
  );
}

describe('PodcastIndexDirectoryResults', () => {
  it('separates music feeds from podcast shows and labels them Music', () => {
    renderResults([
      show({ id: 'podcast-index:1', feedId: 1, title: 'The Interview Hour', publisher: 'Host Name' }),
      show({ id: 'podcast-index:2', feedId: 2, title: 'Night Drive', publisher: 'Synth Artist', medium: 'music' }),
    ]);

    const showsSection = screen.getByRole('region', { name: /Podcast shows/i });
    expect(within(showsSection).getByText('The Interview Hour')).toBeInTheDocument();
    expect(within(showsSection).queryByText('Night Drive')).not.toBeInTheDocument();

    const musicSection = screen.getByRole('region', { name: /^Music/i });
    expect(within(musicSection).getByText('Night Drive')).toBeInTheDocument();
    expect(within(musicSection).queryByText('The Interview Hour')).not.toBeInTheDocument();

    const musicLink = within(musicSection).getByRole('link', { name: /Night Drive/ });
    expect(musicLink).toHaveAttribute('href', '/tuniverse/artist/2');
    expect(within(musicLink).getByText('Music')).toBeInTheDocument();
  });

  it('shows only the Podcast shows section when every result is a podcast', () => {
    renderResults([show({ id: 'podcast-index:1', title: 'Only Show' })]);
    expect(screen.getByRole('region', { name: /Podcast shows/i })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /^Music/i })).not.toBeInTheDocument();
  });

  it('shows only the Music section when every result is music', () => {
    renderResults([show({ id: 'podcast-index:2', feedId: 2, title: 'Only Album', medium: 'music' })]);
    expect(screen.queryByRole('region', { name: /Podcast shows/i })).not.toBeInTheDocument();
    const musicSection = screen.getByRole('region', { name: /^Music/i });
    expect(within(musicSection).getByText('Only Album')).toBeInTheDocument();
    expect(within(musicSection).getAllByText('Music').length).toBeGreaterThan(0);
  });
});
