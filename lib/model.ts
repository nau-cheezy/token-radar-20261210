// Token Radar's model (radar-2): one sealed snapshot in, one ranked board out.
//
// The board ranks every pre-token protocol the snapshot carries that is not a wrapped, staked or
// bridged product of a token that already trades: the snapshot's whole watchlist (the floor, never
// a ceiling) plus every other protocol that passes the same rule, below the floor or above it.
// A protocol is pre-token when its record carries no token (no market cap, no CoinGecko id, no
// symbol); the live-token protocols are kept apart and shown with the market's own values.
//
// Implied value is calibrated on the snapshot's own live-token peers, never on a hand-kept list
// of names. For each category, the multiple is the median market-cap-to-TVL ratio of the live-token
// protocols in that category (at least three peers); a category with too few peers falls back to
// the global median across all live-token protocols. Both are clamped to a sane band, so one
// outlier cannot set a category's price:
//
//   multiple   = clamp(median(mcap_usd / tvl_usd of live peers in the category), 0.05, 1.50)
//   growth     = clamp(change_7d, -60, 120) per cent
//   growthMult = 1 + (growth / 100) x 0.5
//   maturity   = 0.6 + min(age_days, 1095) / 1095 x 0.4   (age_days unknown: 365)
//   chainsMult = 1 + 0.04 x min(chains - 1, 5)
//   implied    = max(1, round(tvl_usd x multiple x growthMult x maturity x chainsMult))
//
// Age is the time since DefiLlama first listed the protocol: the best record of how long it has
// run with no token. Chain diversity counts because a protocol live on several chains has more
// places to launch from, but it is capped so it can never dominate the value. No protocol name
// is ever special-cased: the same function scores every row.

// Reading guide for this file, top to bottom:
//   1. The input shapes (SnapshotProtocol, Snapshot) mirror the sealed snapshot exactly;
//      nothing is fetched, inferred from a name, or read from the clock at score time.
//   2. MODEL holds every tunable constant in one place, so the dashboard, the sandbox
//      and board.json all state the same numbers the scorer actually used.
//   3. The output shapes (BoardRow, RadarRow, LiveRow, RadarData) separate the gate's
//      full board from the compact dataset the static page renders.
//   4. The scoring path is categoryMultiples -> multipleFor -> impliedValue ->
//      buildBoard, with farmSteps attached per row and boardIssue as the last check.
// Keeping the derivation in one pure module is what lets main.ts, the dashboard's
// recomputation and the sandbox agree byte for byte on a row's implied value.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

// Field notes on the snapshot record: slug is the stable identity used for watchlist
// coverage and for tie-breaking, while name is display text that only the product
// filters inspect. category may be null, and a null category simply has no peer set
// of its own, so multipleFor falls back to the global multiple for that row.
// chains is a list of chain names; only its length feeds the value model, and its
// first entry names where the farm plan starts. tvl_usd is the base the multiple
// scales, change_7d is the seven-day percentage move, and mcap_usd, gecko_id and
// symbol together decide whether a token already trades. listed_at anchors the age
// calculation; when it is missing the model assumes unknown_age_days instead of
// treating the protocol as brand new or infinitely old.

/** The model's constants, as the dashboard states them and the sandbox may vary them. */
export interface ModelConstants {
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  chain_bonus: number;
  chain_bonus_max: number;
  multiple_floor: number;
  multiple_cap: number;
  min_peers: number;
}

// Why these constants: growth_weight 0.5 means a clamped +120% week lifts value by
// 60% and a clamped -60% week cuts it by 30%, strong but never decisive on its own.
// The growth clamp itself stops one vertical week from pricing a protocol as if the
// move were permanent. maturity runs from 0.6 at listing to 1.0 at three years
// (1095 days), so age can discount a young protocol by up to 40% but never erase it.
// chain_bonus adds 4% per extra chain up to a 20% ceiling, rewarding reach without
// letting chain count outrank TVL. The multiple band 0.05-1.50 and min_peers 3 are
// covered where categoryMultiples calibrates them below.
export const MODEL: ModelConstants = {
  growth_weight: 0.5,
  growth_floor: -60,
  growth_cap: 120,
  maturity_floor: 0.6,
  maturity_range: 0.4,
  maturity_days: 1095,
  unknown_age_days: 365,
  chain_bonus: 0.04,
  chain_bonus_max: 0.2,
  multiple_floor: 0.05,
  multiple_cap: 1.5,
  min_peers: 3,
};

/** The model's version label: the dashboard names it and the board's rows carry it. */
export const MODEL_VERSION = 'radar-2';

/** How many live-token protocols the Live token view carries, by market cap. */
export const LIVE_ROWS = 24;

// MODEL_VERSION is a label, not a switch: the scorer never branches on it. It exists
// so a reader of board.json or the dashboard can tell which derivation produced the
// numbers, and so a future radar-3 cannot silently reuse radar-2 rows. LIVE_ROWS
// caps the live-token view at the 24 largest by market cap; those rows are context
// for the multiples, not contestants, so a longer list would only slow the page.

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    category_multiple: number;
    multiple_peers: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    chain_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

// BoardRow deliberately repeats the snapshot fields beside the scored fields. The
// gate can then verify coverage, ordering and farm steps from board.json alone,
// without reopening the sealed input. The nested model object records the exact
// multiple, peer count and three multipliers behind implied_value_usd, which is
// what makes a row auditable: tvl x multiple x growth x maturity x chains, rounded,
// must reproduce the headline number. token_status is the literal 'pre-token'
// because a live-token protocol can never enter this shape.

/** The dashboard's compact view of one row, with farm plans generated in the page. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  category_multiple: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  chain_multiplier: number;
}

/** A live-token protocol: it already trades, so the board shows the market's own value. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** The category multiples the model calibrated, for the dashboard's table and sandbox. */
export interface Multiples {
  global: number;
  global_peers: number;
  by_category: Record<string, number>;
  peers: Record<string, number>;
}

// RadarRow is BoardRow minus what the page can re-derive: farm steps are generated
// in the browser from category, chains, TVL and age, and the peer count stays in
// board.json. Flattening the multipliers onto the row keeps data.js small while
// still letting the detail drawer show its working. LiveRow is narrower still:
// a live protocol needs no age or implied value, only the market's own figures.
// Multiples carries both the global fallback and the per-category table with peer
// counts, so the dashboard can show how much evidence backs each multiple.

/** Everything the dashboard needs: the board, the live set, the multiples and the model. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  multiples: Multiples;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: RadarRow[];
  live: LiveRow[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

// RadarData is the whole page in one object: provenance (as_of, source, floor_usd),
// the published constants, the calibrated multiples, the three sizes the lede
// quotes (watchlist, board, early, live) and the two row sets. Because main.ts
// writes it as data.js in one assignment, the dashboard needs no fetch, no parsing
// of board.json and no network at all; opening the file is enough.

const DAY_MS = 86_400_000;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

// Small numeric helpers. finite() is the model's guard against a missing or
// malformed change_7d: anything that is not a finite number scores as the fallback
// (zero growth) rather than poisoning the product with NaN. round4 keeps published
// multipliers at four decimals so board.json, data.js and the page's recomputation
// compare equal instead of differing in the fifteenth digit.

/** The median of a sorted list of numbers. */
function median(sorted: number[]): number {
  const n = sorted.length;
  if (n === 0) return NaN;
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

// median() expects its input already sorted; both callers sort first. The median,
// not the mean, is the point: one live peer trading at fifty times its TVL should
// not drag a whole category's multiple with it. An even peer count averages the two
// middle ratios, and an empty list yields NaN, which the clamp in
// categoryMultiples then bounds rather than letting it reach a row.
// ageDays parses both dates at UTC midnight so a timezone can never shift an age
// by a day, floors to whole days, and clamps a future listing date at zero instead
// of returning a negative age that would shrink the maturity multiplier.

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** A whole word wrapped, staked or staking in a name: a wrapped or staked product. */
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

/** A name that begins with an exchange's name: the exchange's own product, not a new launch. */
const EXCHANGE_START = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

/** Categories that are a wrapped, staked or bridged product by definition. */
const PRODUCT_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

// The three name filters below encode one idea: a wrapped, staked or bridged
// product of a token that already trades is not a future launch, however large its
// TVL. VERSIONED catches release-suffixed pools, WRAPPED_WORD catches the product
// words anywhere in the name, and EXCHANGE_START catches an exchange's own staking
// or earn product wearing the exchange's brand. PRODUCT_CATEGORIES covers the
// categories that are products by definition, where the name may say nothing.
// These are rules about kinds of protocol, never a list of favoured or banned
// names, so a new protocol is judged by the same tests as every existing row.

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/**
 * Whether a protocol is one the board may rank: pre-token, and not a wrapped, staked or bridged
 * product of a token that already trades — the same rule the house's watchlist applies, extended
 * to every row instead of only the floor. A versioned pool, an exchange's own product and a
 * category that is a product by definition are all left out.
 */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) return false;
  if (VERSIONED.test(p.name)) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  if (EXCHANGE_START.test(p.name)) return false;
  return true;
}

/**
 * The category multiples, calibrated from the snapshot's live-token protocols: for each category
 * the median market-cap-to-TVL ratio of its live peers (at least `min_peers` of them), clamped to
 * the model's band; a thin category falls back to the global median over all live protocols.
 */
// Calibration details: a live peer must have a positive market cap and positive
// TVL, because a zero or missing figure would produce a meaningless ratio, and CEX
// rows are excluded because an exchange token's value says nothing about a DeFi
// protocol's. Each category needs at least min_peers (3) live peers before its own
// median is trusted; below that, one protocol's ratio would be an anecdote, so the
// category is simply absent from by_category and multipleFor uses the global
// median. Both medians are clamped to 0.05-1.50: the floor stops a category of
// distressed tokens pricing a healthy protocol near zero, and the cap stops a
// category trading above its TVL from inflating every pre-token peer past it.
// Categories are visited in sorted order so the published table is deterministic.
export function categoryMultiples(snapshot: Snapshot, model: ModelConstants = MODEL): Multiples {
  const live = snapshot.protocols.filter((p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && p.category !== 'CEX');
  const ratios = live.map((p) => p.mcap_usd! / p.tvl_usd).sort((a, b) => a - b);
  const global = Math.min(model.multiple_cap, Math.max(model.multiple_floor, median(ratios)));
  const byCategory: Record<string, number> = {};
  const peers: Record<string, number> = {};
  const perCategory = new Map<string, number[]>();
  for (const p of live) {
    const list = perCategory.get(p.category!) ?? [];
    list.push(p.mcap_usd! / p.tvl_usd);
    perCategory.set(p.category!, list);
  }
  for (const [category, values] of [...perCategory.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (values.length < model.min_peers) continue;
    values.sort((a, b) => a - b);
    byCategory[category] = round4(Math.min(model.multiple_cap, Math.max(model.multiple_floor, median(values))));
    peers[category] = values.length;
  }
  return { global: round4(global), global_peers: live.length, by_category: byCategory, peers };
}

/** The multiple one protocol is priced at: its category's, or the global fallback. */
export function multipleFor(p: SnapshotProtocol, multiples: Multiples): { multiple: number; peers: number } {
  const own = p.category !== null ? multiples.by_category[p.category] : undefined;
  if (own !== undefined) return { multiple: own, peers: multiples.peers[p.category!] ?? 0 };
  return { multiple: multiples.global, peers: multiples.global_peers };
}

// multipleFor is where the fallback becomes visible in the output: peers reports
// the category's live-peer count when a category multiple was used, and the global
// peer count when it was not, so a reader can see whether a row was priced by its
// own neighbourhood or by the whole market. A null category takes the global path
// for the same reason a thin category does: no local evidence, no local price.

/** The multipliers and the implied value one protocol gets under `model`. */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  multiples: Multiples,
  model: ModelConstants,
): { implied: number; multiple: number; peers: number; growthPct: number; growthMult: number; maturityMult: number; chainMult: number; age: number | null } {
  // The three adjustments, in order. Growth: the seven-day move is clamped to
  // -60..+120 percent, then halved by growth_weight, so momentum tilts the value
  // between 0.70x and 1.60x. Maturity: age is capped at maturity_days (three
  // years) before scaling, so a five-year-old protocol and a three-year-old one
  // score alike, and an unknown age uses the one-year assumption rather than the
  // floor. Chains: only chains beyond the first count, at most five of them, and
  // the total bonus is capped again by chain_bonus_max, which is what the sandbox
  // slider can move. The product is rounded to whole dollars with a $1 floor, so
  // implied_value_usd is always a positive safe integer for the gate.
  const age = ageDays(asOf, protocol.listed_at);
  const { multiple, peers } = multipleFor(protocol, multiples);
  const rawGrowth = finite(protocol.change_7d, 0);
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const maturityMult = model.maturity_floor + (Math.min(Math.max(ageForModel, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
  const chainCount = Math.max(0, protocol.chains.length - 1);
  const chainMult = 1 + Math.min(chainCount, 5) * model.chain_bonus;
  const cappedChainMult = Math.min(chainMult, 1 + model.chain_bonus_max);
  const implied = Math.max(1, Math.round(protocol.tvl_usd * multiple * growthMult * maturityMult * cappedChainMult));
  return { implied, multiple, peers, growthPct, growthMult, maturityMult, chainMult: round4(cappedChainMult), age };
}

/** The snapshot's protocol by slug. */
function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

// bySlug indexes the snapshot once so watchlist coverage is a map lookup per slug
// instead of a scan per slug; with hundreds of protocols either would run, but the
// map also makes the coverage rule obvious: a watchlist slug resolves to exactly
// the record the snapshot carries, or to nothing.

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const multiples = categoryMultiples(snapshot, model);
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  // The watchlist is the floor: every slug, even one the snapshot no longer carries (it cannot,
  // but the board's coverage is the gate's row and is never gambled on a missing record).
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  // The early radar: every other rankable pre-token protocol, below the floor or above it. The
  // watchlist rule is applied to all of them, so a wrapped, staked or bridged product never
  // ranks, wherever its TVL sits.
  for (const p of snapshot.protocols) {
    if (!chosen.has(p.slug) && isRankable(p)) chosen.set(p.slug, p);
  }

  // Selection is a union, deduplicated by slug in a Map: watchlist rows first
  // (the floor, included even if a filter would have excluded them, because the
  // watchlist is the house's own list), then every rankable pre-token protocol
  // the snapshot carries. Scoring happens only after selection, so no protocol
  // is priced and then dropped. The sort is implied value descending with slug
  // ascending as the tie-break, which makes equal values order identically on
  // every run and every machine; ranks are then simply positions 1..n.
  const scored = [...chosen.values()].map((p) => {
    const v = impliedValue(p, snapshot.as_of, multiples, model);
    return { p, ...v };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    age_days: s.age,
    implied_value_usd: s.implied,
    model: {
      category_multiple: s.multiple,
      multiple_peers: s.peers,
      growth_pct: s.growthPct,
      growth_multiplier: round4(s.growthMult),
      maturity_multiplier: round4(s.maturityMult),
      chain_multiplier: s.chainMult,
      age_days: s.age,
    },
    farm_steps: farmSteps(s.p, s.age).map(stepText),
  }));
}

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

// stepText is the gate's length contract in one place: every farm step is a single
// string of 20..600 characters carrying its action, cost and time. The truncation
// keeps the cost and time visible by cutting the tail, and the padding branch
// exists so a future shorter step template cannot slip under the minimum.

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

// Farm-plan sizing: capitalFor scales the suggested position with the protocol's
// own TVL (50 to 250 dollars), because a dust position in a giant protocol and a
// large position in a small one are both the wrong signal. holdDaysFor asks
// younger protocols for a longer hold (60 days under six months, 45 under a year,
// 30 after), since a young protocol's snapshot window is still being established.
// chainOf names the first listed chain so the plan starts somewhere concrete.

/** The category's main action, in the words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain} and keep the position open.`;
  if (c.includes('dex') || c.includes('leveraged farm')) return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`;
  if (c.includes('yield') || c.includes('vault') || c.includes('allocator') || c.includes('curator')) return `Deposit $${capital} into a ${name} vault on ${chain} and keep the shares.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds in its app.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt.`;
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('options')) return `Deposit $${capital} of USDC as margin on ${name} and open one small hedge.`;
  if (c.includes('prediction')) return `Fund $${capital} and place one market position on ${name}.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  if (c.includes('rwa')) return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy.`;
  if (c.includes('privacy')) return `Deposit $${capital} through ${name}'s private pool on ${chain} and keep the receipt.`;
  if (c.includes('launchpad')) return `Join a $${capital} sale or stake on ${name} and hold the allocation.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/** A second, different qualifying action, so the wallet shows two kinds of activity. */
function secondActionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Borrow $${Math.max(10, Math.round(capital / 5))} against the deposit on ${name} and repay it the same week, so the wallet shows both sides of the market.`;
  if (c.includes('dex') || c.includes('leveraged farm')) return `Swap $${Math.max(10, Math.round(capital / 5))} through ${name}'s router on ${chain} in the same week, so the wallet shows a trade as well as liquidity.`;
  if (c.includes('yield') || c.includes('vault') || c.includes('allocator') || c.includes('curator')) return `Claim the vault's yield once, then restake it in the same vault on ${name}.`;
  if (c.includes('bridge')) return `Bridge a second, smaller amount back through ${name} and use it in a different app on ${chain}.`;
  if (c.includes('staking') || c.includes('restak')) return `Vote once with the staked position on ${name} if it opens a vote, or claim and restake the rewards.`;
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('options')) return `Close the hedge and open a second small one in the opposite direction on ${name}.`;
  return `Do one more different action on ${name} the same week, such as a swap, a vote or a claim.`;
}

/**
 * A protocol's farm plan: seven steps, each an action with a cost and a time. The plan is
 * derived from the protocol's own record (category, chains, TVL, age), never from a hand-written
 * list of names.
 */
// actionFor and secondActionFor branch on category substrings, checked in a fixed
// order so a category mentioning two ideas gets the first matching action. The
// second action is deliberately a different kind of activity (borrow against the
// deposit, swap beside the liquidity, claim and restake) because two kinds of
// on-chain history read as a user where one repeated deposit reads as a script.
// Categories with no specific branch fall through to a plain USDC deposit and a
// generic second action, so every ranked row still gets a complete plan.
// The seven steps then run wallet hygiene, main action, second action, weekly
// cadence, hold, safe claiming and logging, with gas estimates tied to capital.
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  return [
    {
      text: `Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.`,
      cost: 'under $3 of gas for the first transaction',
      time: '5 minutes',
    },
    {
      text: actionFor(p, capital, chain),
      cost: `$${capital} of capital and about $${capital >= 150 ? 8 : 4} of gas`,
      time: '15 minutes to set up',
    },
    {
      text: secondActionFor(p, capital, chain),
      cost: `about $${capital >= 150 ? 6 : 3} of gas`,
      time: '10 minutes',
    },
    {
      text: `Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.`,
      cost: 'about $2 of gas a week',
      time: '10 minutes a week',
    },
    {
      text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`,
      cost: `the $${capital} stays in the position`,
      time: `${hold} days`,
    },
    {
      text: `Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.`,
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: `Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
}

/** The live-token protocols, by market cap, for the dashboard's Live token view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

// liveRows is the mirror image of the board: protocols that already trade, CEX
// excluded, ordered by market cap with TVL as the tie-break, capped at LIVE_ROWS.
// They are shown with the market's own values precisely because no model is
// needed, and they double as the peer set the multiples were calibrated from.

/** A board row's compact form for data.js, with the farm plan generated in the page. */
export function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    category_multiple: row.model.category_multiple,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    chain_multiplier: row.model.chain_multiplier,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const multiples = categoryMultiples(snapshot, model);
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    multiples,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    rows: board.map(radarRow),
    live,
  };
  return { board, radar };
}

// buildRadar assembles both outputs from one pass so they cannot disagree: the
// board the gate checks and the radar dataset the page renders come from the same
// scored rows. early_size counts board rows outside the watchlist, which is the
// number the lede quotes as the early radar's contribution beyond the floor.

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

// parseSnapshot is strict about identity and lenient about decoration: slug, name
// and a finite TVL are required, while category, chains and the token fields are
// coerced to null or empty when absent or mistyped. That split matches how the
// model uses them: a missing category only loses a local multiple, but a missing
// slug would break coverage and tie-breaking. Every refusal names the field, so
// a bad sealed input fails loudly in main.ts instead of scoring a partial board.

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  if (board.length < 100) return `the board holds ${board.length} rows, under the 100 the gate needs`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

// boardIssue re-checks, from the finished board alone, the properties the gate
// will check: every watchlist slug present, at least 100 rows, ranks exactly
// 1..n, implied values non-increasing, not all rows sharing one value, farm steps
// within 3..12 per row and 20..600 characters each, and positive safe-integer
// implied values. Returning the first problem as a sentence lets main.ts refuse
// before writing anything, so a bad board never leaves half an output behind.
// dataScript then serialises the radar dataset as a single window.RADAR
// assignment; JSON.stringify's key order follows the object construction above,
// which is fixed, so identical snapshots produce identical data.js bytes.

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
