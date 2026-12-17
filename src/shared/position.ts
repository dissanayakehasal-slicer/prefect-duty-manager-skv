const positionTitles: Record<string, string> = {
  head: 'Head Prefect',
  deputy_head: 'Deputy Head Prefect',
  games_captain: 'Games Captain',
  deputy_games_captain: 'Deputy Games Captain'
};

export function formatPosition(position: unknown) {
  const value = String(position ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!value) return '';
  if (positionTitles[value]) return positionTitles[value];
  return value.replace(/_/g, ' ').replace(/\b[a-z]/g, letter => letter.toUpperCase());
}
