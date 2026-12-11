// Shared tournament credential for this team. A deployment can supply its own value.
const bundledTeamToken = '3906ea78-0bc1-416d-bb23-48894edb8502';

export const defaultTeamToken = process.env.DATS_TEAM_TOKEN?.trim() || bundledTeamToken;

export function resolveTeamToken(value = '') {
  if (typeof value !== 'string') throw new Error('Проверьте токен команды.');
  return value.trim() || defaultTeamToken;
}
