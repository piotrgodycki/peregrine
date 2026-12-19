/*
 * One ordering for every ecosystem, close enough for inventory queries such as
 * "below 15.2.0". Vulnerability matching uses each advisory's own ranges instead.
 *
 * - numeric segments compare as numbers (15.10 > 15.2);
 * - words known as pre-release markers (alpha, beta, rc, snapshot, M1...) sort before
 *   the release; any other trailing word (`-jre`, `ubuntu3`) sorts after it;
 * - a Debian epoch (`1:`) wins over everything after it.
 */

const PRE_RELEASE_RANK = new Map([
  ['snapshot', 0],
  ['dev', 1],
  ['alpha', 2],
  ['a', 2],
  ['beta', 3],
  ['b', 3],
  ['m', 4],
  ['milestone', 4],
  ['canary', 5],
  ['next', 5],
  ['pre', 6],
  ['preview', 6],
  ['rc', 7],
  ['cr', 7],
]);

type Token = number | string;

export function compareVersions(a: string, b: string): number {
  const [epochA, restA] = splitEpoch(a);
  const [epochB, restB] = splitEpoch(b);
  if (epochA !== epochB) return epochA - epochB;

  const left = tokenize(restA);
  const right = tokenize(restB);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const order = compareTokens(left[i], right[i]);
    if (order !== 0) return Math.sign(order);
  }
  return 0;
}

function splitEpoch(version: string): [number, string] {
  const match = /^(\d+):(.+)$/.exec(version);
  if (match) return [Number(match[1]), match[2] ?? ''];
  return [0, version.replace(/^v(?=\d)/i, '')];
}

function tokenize(version: string): Token[] {
  return (version.toLowerCase().match(/\d+|[a-z]+/g) ?? []).map((part) =>
    /^\d/.test(part) ? Number(part) : part,
  );
}

/** A missing token is the end of a shorter version: `15.2` equals `15.2.0`. */
function compareTokens(left: Token | undefined, right: Token | undefined): number {
  if (left === undefined && right === undefined) return 0;
  if (left === undefined) return -compareTokens(right, undefined);
  if (right === undefined) {
    if (typeof left === 'number') return left === 0 ? 0 : 1;
    return PRE_RELEASE_RANK.has(left) ? -1 : 1;
  }
  if (typeof left === 'number' && typeof right === 'number') return left - right;
  if (typeof left === 'number') return PRE_RELEASE_RANK.has(right as string) ? 1 : -1;
  if (typeof right === 'number') return PRE_RELEASE_RANK.has(left) ? -1 : 1;
  return compareWords(left, right);
}

function compareWords(left: string, right: string): number {
  const leftRank = PRE_RELEASE_RANK.get(left);
  const rightRank = PRE_RELEASE_RANK.get(right);
  if (leftRank !== undefined && rightRank !== undefined) return leftRank - rightRank;
  if (leftRank !== undefined) return -1;
  if (rightRank !== undefined) return 1;
  return left.localeCompare(right);
}
