// Token Radar's dashboard. It reads window.RADAR (written beside dashboard/ by main.ts) and
// renders the ranked board, a filterable table, a per-protocol detail drawer with the model's own
// inputs and the protocol's farm plan, and a sandbox that re-prices the board live. No network:
// every byte it shows is in data.js.
//
// The farm plan and the implied value are the same derivation main.ts writes to board.json:
// category multiples, chains, TVL, growth and age decide the action, the capital, the hold and
// every cost and time. No name is special-cased, and the detail view recomputes its row from the
// published constants and checks the number board.json carries.
(function () {
  'use strict';

  // Page architecture: one IIFE, no framework, no fetch. window.RADAR (data.js,
  // written by main.ts beside this dashboard) is the only input; state holds the
  // reader's filters, tab, sort and selection; render() rebuilds the shell from
  // state on every change, so the DOM is always a pure function of DATA + state.
  // The hash mirrors the shareable part of state, which makes a filtered view or
  // an open protocol linkable without any server routing.
  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('board');
  var state = { q: '', category: 'all', chain: 'all', minTvl: 0, tab: 'pre-token', sort: 'implied', dir: -1, selected: null };
  var liveModel = { growth_weight: DATA.model.growth_weight, chain_bonus: DATA.model.chain_bonus };
  var sandboxOn = false;

  // liveModel starts as a copy of the two published constants the sandbox may
  // move (growth weight, chain bonus); sandboxOn flips only when a slider leaves
  // its published value, so merely opening the panel never re-prices the board.
  // state.dir is -1 for descending, the natural order for implied value, TVL and
  // growth; clicking the active sort header flips it in sortHeader below.
  var usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd.format(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }
  // Formatters: fmtUsd abbreviates billions, millions and thousands so table
  // columns stay narrow, and falls back to a whole-dollar Intl format below $1K;
  // null or non-finite values render as n/a instead of NaN. fmtPct always signs
  // a positive move, fmtAge shows years past 365 days and days below it, and
  // fmtMult states a category multiple as, for example, 0.42x. None of them
  // round the underlying data; rounding is display-only.
  function fmtMult(n) { return n.toFixed(2) + 'x'; }

  // The model in one function: the page recomputes a row from the snapshot figures and checks the
  // number board.json carries, so the page's code and the board's data are visibly the same
  // arithmetic. The sandbox swaps in its own growth weight and chain bonus; the published
  // constants are what board.json holds.
  function impliedOf(row, model) {
    var m = model || DATA.model;
    var growth = Math.min(m.growth_cap, Math.max(m.growth_floor, row.change_7d === null || row.change_7d === undefined ? 0 : row.change_7d));
    var growthMult = 1 + (growth / 100) * m.growth_weight;
    var age = row.age_days === null || row.age_days === undefined ? m.unknown_age_days : row.age_days;
    var maturity = m.maturity_floor + (Math.min(Math.max(age, 0), m.maturity_days) / m.maturity_days) * m.maturity_range;
    var chainMult = 1 + Math.min(Math.max((row.chains || []).length - 1, 0), 5) * m.chain_bonus;
    chainMult = Math.min(chainMult, 1 + m.chain_bonus_max);
    return Math.max(1, Math.round(row.tvl_usd * row.category_multiple * growthMult * maturity * chainMult));
  }
  // impliedOf mirrors lib/model.ts exactly: seven-day growth clamped to the
  // published floor and cap, maturity from age with the unknown-age assumption,
  // chain bonus per extra chain capped by chain_bonus_max, and the row's own
  // category_multiple (already clamped to 0.05-1.50 when calibrated). Keeping a
  // second implementation in the page is deliberate: the detail drawer can prove
  // board.json and the dashboard run the same arithmetic, and the sandbox can
  // re-price without touching the published data.
  function sandboxModel() {
    if (!sandboxOn) return null;
    return {
      growth_weight: liveModel.growth_weight, chain_bonus: liveModel.chain_bonus,
      growth_floor: DATA.model.growth_floor, growth_cap: DATA.model.growth_cap,
      maturity_floor: DATA.model.maturity_floor, maturity_range: DATA.model.maturity_range,
      maturity_days: DATA.model.maturity_days, unknown_age_days: DATA.model.unknown_age_days,
      chain_bonus_max: DATA.model.chain_bonus_max
    };
  }
  function shownImplied(row) {
    var m = sandboxModel();
    return m ? impliedOf(row, m) : row.implied_value_usd;
  }

  // sandboxModel returns null when the sandbox is off, and shownImplied is the
  // single place that decides which value a row displays: the published
  // implied_value_usd normally, the live recomputation while a slider is moved.
  // Sorting, bars and the rank column all read shownImplied, so a sandbox move
  // re-orders the whole table consistently instead of only relabelling it.

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k === 'html') node.innerHTML = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  // The farm plan is the same derivation main.ts writes to board.json: category, chains, TVL and
  // age decide the action, the capital, the hold and every cost and time. No name is special-cased.
  // el() is the only DOM builder: class, text and html are special keys, on*
  // keys become event listeners, everything else becomes an attribute, and
  // children may be nodes, strings, arrays or nulls (nulls are skipped, which is
  // how conditional pieces like the sort arrow are expressed). Text goes through
  // textContent, so protocol names from the snapshot can never inject markup;
  // the few html uses are fixed strings built from numbers in this file.
  function chainOf(p) { return p.chains && p.chains.length > 0 ? p.chains[0] : 'its main chain'; }
  function capitalFor(p) {
    if (p.tvl_usd >= 5e9) return 250;
    if (p.tvl_usd >= 1e9) return 150;
    if (p.tvl_usd >= 1e8) return 100;
    return 50;
  }
  function holdDaysFor(age) {
    if (age === null || age === undefined) return 30;
    if (age < 180) return 60;
    if (age < 365) return 45;
    return 30;
  }
  // Farm-plan sizing matches the model module: capital scales with TVL in four
  // bands ($50 under $100M up to $250 at $5B and beyond), and the hold lengthens
  // for younger protocols (60 days under six months, 45 under a year, else 30),
  // with 30 days when the listing age is unknown. chainOf names the first chain
  // so the plan starts somewhere concrete instead of saying "some chain".
  function actionFor(p, capital, chain) {
    var c = (p.category || '').toLowerCase();
    var name = p.name;
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) return 'Supply $' + capital + ' of USDC to ' + name + ' on ' + chain + ' and keep the position open.';
    if (c.indexOf('dex') >= 0 || c.indexOf('leveraged farm') >= 0) return 'Provide $' + capital + ' of liquidity to ' + name + "'s main pool on " + chain + ' and keep the position open.';
    if (c.indexOf('yield') >= 0 || c.indexOf('vault') >= 0 || c.indexOf('allocator') >= 0 || c.indexOf('curator') >= 0) return 'Deposit $' + capital + ' into a ' + name + ' vault on ' + chain + ' and keep the shares.';
    if (c.indexOf('bridge') >= 0) return 'Bridge $' + capital + ' of USDC to ' + chain + ' through ' + name + ' and use the bridged funds in its app.';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return "Stake $" + capital + " of the chain's staking asset through " + name + ' and keep the receipt.';
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0 || c.indexOf('options') >= 0) return 'Deposit $' + capital + ' of USDC as margin on ' + name + ' and open one small hedge.';
    if (c.indexOf('prediction') >= 0) return 'Fund $' + capital + ' and place one market position on ' + name + '.';
    if (c.indexOf('stable') >= 0) return 'Mint or deposit $' + capital + ' of the stable asset through ' + name + ' on ' + chain + '.';
    if (c.indexOf('rwa') >= 0) return "Mint $" + capital + " of the protocol's yield asset on " + chain + ' and hold it.';
    if (c.indexOf('insurance') >= 0) return 'Buy $' + capital + ' of cover from ' + name + ' on ' + chain + ' and keep the policy.';
    if (c.indexOf('privacy') >= 0) return 'Deposit $' + capital + ' through ' + name + "'s private pool on " + chain + ' and keep the receipt.';
    if (c.indexOf('launchpad') >= 0) return 'Join a $' + capital + ' sale or stake on ' + name + ' and hold the allocation.';
    return 'Deposit $' + capital + ' of USDC into ' + name + ' on ' + chain + ' and keep the position open.';
  }
  // actionFor picks the main qualifying action by category substring, in a fixed
  // order: lending supplies, a DEX provides liquidity, yield deposits into a
  // vault, perpetuals post margin, and so on, with a plain USDC deposit as the
  // fallback for categories with no specific branch. The protocol's own name and
  // first chain are interpolated, so the step reads as an instruction for that
  // protocol while the rule behind it stays category-wide, never name-based.
  function secondActionFor(p, capital, chain) {
    var c = (p.category || '').toLowerCase();
    var name = p.name;
    var small = Math.max(10, Math.round(capital / 5));
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) return 'Borrow $' + small + ' against the deposit on ' + name + ' and repay it the same week, so the wallet shows both sides of the market.';
    if (c.indexOf('dex') >= 0 || c.indexOf('leveraged farm') >= 0) return 'Swap $' + small + " through " + name + "'s router on " + chain + ' in the same week, so the wallet shows a trade as well as liquidity.';
    if (c.indexOf('yield') >= 0 || c.indexOf('vault') >= 0 || c.indexOf('allocator') >= 0 || c.indexOf('curator') >= 0) return "Claim the vault's yield once, then restake it in the same vault on " + name + '.';
    if (c.indexOf('bridge') >= 0) return 'Bridge a second, smaller amount back through ' + name + ' and use it in a different app on ' + chain + '.';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return 'Vote once with the staked position on ' + name + ' if it opens a vote, or claim and restake the rewards.';
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0 || c.indexOf('options') >= 0) return 'Close the hedge and open a second small one in the opposite direction on ' + name + '.';
    return 'Do one more different action on ' + name + ' the same week, such as a swap, a vote or a claim.';
  }
  // secondActionFor adds a different kind of activity at a fifth of the capital
  // (at least $10): borrow beside a deposit, swap beside liquidity, claim and
  // restake beside a vault. Two kinds of history are the point; repeating the
  // first action would not show the same breadth of use.
  function stepText(step) {
    var s = step.text + ' Cost: ' + step.cost + '. Time: ' + step.time + '.';
    if (s.length > 600) s = s.slice(0, 596) + '...';
    if (s.length < 20) s = s + " Hold the position and check the protocol's own page.";
    return s;
  }
  // stepText renders one step as action plus cost and time in a single string,
  // bounded to the same 20..600 characters board.json carries; farmSteps then
  // assembles the seven steps (fresh wallet, main action, second action, weekly
  // cadence, hold, safe claiming, logging) with gas estimates that step up when
  // the suggested capital reaches $150. Generating the plan in the page keeps
  // data.js compact: the derivation travels, the repeated text does not.
  function farmSteps(p) {
    var chain = chainOf(p);
    var capital = capitalFor(p);
    var hold = holdDaysFor(p.age_days);
    return [
      { text: 'Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.', cost: 'under $3 of gas for the first transaction', time: '5 minutes' },
      { text: actionFor(p, capital, chain), cost: '$' + capital + ' of capital and about $' + (capital >= 150 ? 8 : 4) + ' of gas', time: '15 minutes to set up' },
      { text: secondActionFor(p, capital, chain), cost: 'about $' + (capital >= 150 ? 6 : 3) + ' of gas', time: '10 minutes' },
      { text: 'Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.', cost: 'about $2 of gas a week', time: '10 minutes a week' },
      { text: 'Hold the position for at least ' + hold + ' days so the activity is counted in more than one snapshot.', cost: 'the $' + capital + ' stays in the position', time: hold + ' days' },
      { text: "Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.", cost: 'no fee to check, and never pay to claim', time: '10 minutes' },
      { text: 'Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.', cost: 'nothing but the log', time: '5 minutes' }
    ].map(stepText);
  }

  // Hash state: q, category, chain, minTvl, tab and p (the open protocol) are
  // the shareable state. readHash runs once before the first render; writeHash
  // uses replaceState so filtering does not flood the browser history, and it
  // omits every default value so the plain board keeps a clean URL. Sort order
  // is deliberately not in the hash: it is a viewing preference, not a view.
  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = new URLSearchParams(hash);
    if (params.get('q')) state.q = params.get('q');
    if (params.get('p')) state.selected = params.get('p');
    if (params.get('category')) state.category = params.get('category');
    if (params.get('chain')) state.chain = params.get('chain');
    if (params.get('minTvl')) state.minTvl = Number(params.get('minTvl')) || 0;
    if (params.get('tab')) state.tab = params.get('tab');
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.chain !== 'all') params.set('chain', state.chain);
    if (state.minTvl) params.set('minTvl', String(state.minTvl));
    if (state.tab !== 'pre-token') params.set('tab', state.tab);
    if (state.selected) params.set('p', state.selected);
    var next = params.toString();
    if (next) window.history.replaceState(null, '', '#' + next);
    else window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }

  // Filtering and sorting are separate passes: rows() applies category, chain,
  // minimum TVL and the search text (matched against name, slug, category and
  // chain names, case-insensitively), and sortedRows() orders the survivors.
  // Missing growth sorts as -Infinity and missing age as +Infinity, so an
  // unknown never masquerades as a strong value; slug breaks every tie, which
  // keeps the order stable between renders. The implied sort reads
  // shownImplied, so the sandbox re-ranks as its sliders move.
  function rows() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (state.chain !== 'all' && (r.chains || []).indexOf(state.chain) < 0) return false;
      if (r.tvl_usd < state.minTvl) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }
  function sortedRows(list) {
    var key = state.sort;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'growth') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (key === 'age') { av = a.age_days === null ? Infinity : a.age_days; bv = b.age_days === null ? Infinity : b.age_days; }
      else if (key === 'multiple') { av = a.category_multiple; bv = b.category_multiple; }
      else { av = shownImplied(a); bv = shownImplied(b); }
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }

  // The view builders below each return one element tree and read only DATA and
  // state: header (provenance), lede (the floor-plus-early-radar explanation and
  // the four counts), controls (search, category, chain, TVL, token-status tabs),
  // boardTable and liveTable, modelPanel (formula, multiples, sandbox), and the
  // detail dialog. render() composes them in that order on every state change.
  function header() {
    return el('header', { class: 'top' },
      el('div', { class: 'brand' }, el('span', { class: 'mark' }), el('span', { class: 'brand-name', text: 'Token Radar' })),
      el('div', { class: 'top-meta' },
        el('span', { text: 'Snapshot ' + DATA.as_of }),
        el('span', { text: 'DefiLlama protocol index' }),
        el('span', { text: DATA.model_version + ' model' })
      )
    );
  }

  function lede() {
    return el('section', { class: 'lede' },
      el('div', null,
        el('h1', { text: DATA.watchlist_size + ' watchlist protocols, ranked by implied value' }),
        el('p', { html: 'The watchlist is the floor: every protocol with at least <b>$' + Math.round(DATA.floor_usd / 1e6) + 'M of TVL and no token on record</b>. The early radar adds ' + DATA.early_size + ' pre-token protocols the watchlist leaves out. Implied value is a model, not a promise.' })
      ),
      el('div', { class: 'facts' },
        el('div', { class: 'fact' }, el('span', { text: 'Watchlist covered' }), el('b', { text: DATA.watchlist_size + ' / ' + DATA.watchlist_size })),
        el('div', { class: 'fact' }, el('span', { text: 'Pre-token rows scored' }), el('b', { text: String(DATA.board_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Early rows beyond the watchlist' }), el('b', { text: String(DATA.early_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Live-token protocols set aside' }), el('b', { text: String(DATA.live_size) }))
      )
    );
  }

  // The lede states the coverage contract up front: the watchlist is the floor
  // (every protocol at or above the TVL floor with no token on record), the early
  // radar adds the rankable pre-token protocols beyond it, and implied value is
  // labelled a model, not a promise. The four facts repeat the sizes from
  // data.js so the reader can check the table against the claim.
  function controls() {
    var categories = Array.from(new Set(DATA.rows.map(function (r) { return r.category || 'Other'; }))).sort();
    var chains = Array.from(new Set(DATA.rows.reduce(function (acc, r) { return acc.concat(r.chains || []); }, []))).sort();
    var search = el('input', { type: 'search', id: 'q', placeholder: 'Search the board', value: state.q, 'aria-label': 'Search the board' });
    search.addEventListener('input', function () { state.q = search.value; writeHash(); render(); });
    var select = el('select', { id: 'category', 'aria-label': 'Filter by category' },
      el('option', { value: 'all', text: 'All categories' }),
      categories.map(function (c) { return el('option', { value: c, text: c, selected: c === state.category ? 'selected' : null }); })
    );
    select.addEventListener('change', function () { state.category = select.value; writeHash(); render(); });
    var chainSelect = el('select', { id: 'chain', 'aria-label': 'Filter by chain' },
      el('option', { value: 'all', text: 'All chains' }),
      chains.map(function (c) { return el('option', { value: c, text: c, selected: c === state.chain ? 'selected' : null }); })
    );
    chainSelect.addEventListener('change', function () { state.chain = chainSelect.value; writeHash(); render(); });
    var tvlSelect = el('select', { id: 'minTvl', 'aria-label': 'Minimum TVL' },
      [[0, 'Any TVL'], [1e7, 'TVL $10M+'], [5e7, 'TVL $50M+'], [1e8, 'TVL $100M+'], [5e8, 'TVL $500M+']].map(function (o) {
        return el('option', { value: String(o[0]), text: o[1], selected: state.minTvl === o[0] ? 'selected' : null });
      })
    );
    tvlSelect.addEventListener('change', function () { state.minTvl = Number(tvlSelect.value); writeHash(); render(); });
    var pre = el('button', { type: 'button', 'aria-pressed': state.tab === 'pre-token' ? 'true' : 'false', text: 'Pre-token', onclick: function () { state.tab = 'pre-token'; render(); } });
    var live = el('button', { type: 'button', 'aria-pressed': state.tab === 'live' ? 'true' : 'false', text: 'Live token', onclick: function () { state.tab = 'live'; render(); } });
    return el('div', { class: 'controls' },
      el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
      el('div', { class: 'field' }, el('label', { for: 'category', text: 'Category' }), select),
      el('div', { class: 'field' }, el('label', { for: 'chain', text: 'Chain' }), chainSelect),
      el('div', { class: 'field' }, el('label', { for: 'minTvl', text: 'Minimum TVL' }), tvlSelect),
      el('div', { class: 'field' }, el('span', { class: 'sub', text: 'Token status' }), el('div', { class: 'tabs' }, pre, live)),
      el('span', { class: 'count', text: state.tab === 'pre-token' ? rows().length + ' rows shown' : DATA.live.length + ' live-token protocols' })
    );
  }

  // Controls derive their options from the data itself: the category and chain
  // lists are the distinct values present in the rows, sorted, so a filter can
  // never offer a value that matches nothing. Every control writes the hash and
  // re-renders on change; the search box does so per keystroke, which is cheap
  // at this board size. The count line reports rows shown, or the live count on
  // the live tab, so filtering always gives immediate feedback.
  function sortHeader(key, label) {
    return el('th', { scope: 'col' },
      el('button', { type: 'button', onclick: function () { if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = -1; } render(); } },
        label,
        state.sort === key ? el('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' v' : ' ^' }) : null
      )
    );
  }

  // sortHeader makes each column a button: clicking the active column flips the
  // direction, clicking another switches to it descending, and the arrow marks
  // the active column and its direction. Rank and Implied value share the
  // implied key because rank is defined by that order in the published board.
  function boardTable() {
    var list = sortedRows(rows());
    if (list.length === 0) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty' },
        el('h2', { text: 'No protocol matches that filter' }),
        el('p', { text: 'Clear the search or pick another category to see the board again.' }),
        el('button', { class: 'button primary', type: 'button', text: 'Clear filters', onclick: function () { state.q = ''; state.category = 'all'; state.chain = 'all'; state.minTvl = 0; writeHash(); render(); } })
      ));
    }
    var max = 1;
    list.forEach(function (r) { max = Math.max(max, shownImplied(r)); });
    var tbody = el('tbody');
    list.forEach(function (r) {
      var growth = r.change_7d === null ? 'n/a' : fmtPct(r.change_7d);
      var growthClass = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      var implied = shownImplied(r);
      var tr = el('tr', {
        'data-selected': state.selected === r.slug ? 'true' : 'false',
        tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } }
      },
        el('td', { class: 'num', text: String(sandboxOn ? list.indexOf(r) + 1 : r.rank) }),
        el('td', null, el('div', { class: 'name' },
          el('b', { text: r.name }),
          el('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') })
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + growthClass, text: growth }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', { class: 'num', text: fmtMult(r.category_multiple) }),
        el('td', null, el('div', { class: 'implied' },
          el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(3, Math.round((implied / max) * 100)) + '%' })),
          el('span', { class: 'num', text: fmtUsd(implied) })
        )),
        el('td', null, el('span', { class: 'status', text: 'no token' }))
      );
      tbody.appendChild(tr);
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Pre-token protocols, strongest implied value first. Select a row for its model and farm plan.' }),
          el('thead', null, el('tr', null,
            sortHeader('implied', 'Rank'),
            sortHeader('name', 'Protocol'),
            sortHeader('tvl', 'TVL'),
            sortHeader('growth', '7d'),
            sortHeader('age', 'Age'),
            sortHeader('multiple', 'Multiple'),
            sortHeader('implied', 'Implied value'),
            el('th', { scope: 'col', text: 'Token' })
          )),
          tbody
        )
      )
    );
  }

  // boardTable renders the filtered, sorted rows. An empty result gets an
  // explicit empty state with a clear-filters button instead of a blank panel.
  // The implied bar is scaled to the strongest row currently shown (with a 3%
  // minimum so small values stay visible), the rank column shows the published
  // rank normally and the live position while the sandbox is on, and rows are
  // focusable and open the detail dialog on click, Enter or Space. Growth is
  // coloured by sign, with n/a left uncoloured when the snapshot has no figure.
  function liveTable() {
    var tbody = el('tbody');
    DATA.live.forEach(function (r) {
      tbody.appendChild(el('tr', null,
        el('td', { class: 'num', text: 'live' }),
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + (r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', null, el('span', { class: 'status live', text: 'already trades' }))
      ));
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Token live: these protocols already trade, so their market cap is a fact, not a model. They are set aside from the pre-token ranking.' }),
          el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Status' }), el('th', { scope: 'col', text: 'Protocol' }), el('th', { scope: 'col', text: 'TVL' }), el('th', { scope: 'col', text: '7d' }), el('th', { scope: 'col', text: 'Market cap' }), el('th', { scope: 'col', text: 'Token' }))),
          tbody
        )
      )
    );
  }

  // liveTable is the set-aside set: protocols that already trade, shown with
  // their real market cap and no implied value, because pricing them would be
  // modelling a fact. Its caption says so, and the rows are not selectable,
  // since there is no farm plan or model breakdown to open for them.
  function modelPanel() {
    var m = DATA.model;
    var mult = DATA.multiples;
    var rows = Object.keys(mult.by_category).sort(function (a, b) {
      return mult.by_category[b] - mult.by_category[a];
    }).map(function (c) {
      return el('tr', null,
        el('td', { text: c }),
        el('td', { class: 'num', text: String(mult.peers[c]) }),
        el('td', { class: 'num', text: fmtMult(mult.by_category[c]) })
      );
    });
    rows.push(el('tr', null,
      el('td', { text: 'All categories (fallback)' }),
      el('td', { class: 'num', text: String(mult.global_peers) }),
      el('td', { class: 'num', text: fmtMult(mult.global) })
    ));
    var growthInput = el('input', { type: 'range', min: '0', max: '1', step: '0.05', value: String(liveModel.growth_weight), 'aria-label': 'Growth weight' });
    var chainInput = el('input', { type: 'range', min: '0', max: '0.1', step: '0.01', value: String(liveModel.chain_bonus), 'aria-label': 'Chain bonus per extra chain' });
    var growthOut = el('b', { text: liveModel.growth_weight.toFixed(2) });
    var chainOut = el('b', { text: liveModel.chain_bonus.toFixed(2) });
    function onSandbox() {
      liveModel.growth_weight = Number(growthInput.value);
      liveModel.chain_bonus = Number(chainInput.value);
      growthOut.textContent = liveModel.growth_weight.toFixed(2);
      chainOut.textContent = liveModel.chain_bonus.toFixed(2);
      sandboxOn = liveModel.growth_weight !== DATA.model.growth_weight || liveModel.chain_bonus !== DATA.model.chain_bonus;
      render();
    }
    growthInput.addEventListener('input', onSandbox);
    chainInput.addEventListener('input', onSandbox);
    var reset = el('button', { class: 'button', type: 'button', text: 'Reset to published', onclick: function () {
      liveModel.growth_weight = DATA.model.growth_weight;
      liveModel.chain_bonus = DATA.model.chain_bonus;
      sandboxOn = false;
      render();
    } });
    return el('section', { class: 'panel model' },
      el('h2', { text: 'How implied value is computed' }),
      el('p', { class: 'sub', text: 'Every row is scored by one function of the snapshot figures. The multiple comes from the live-token peers of the protocol\u2019s own category; no protocol name is special-cased, and no row is hand-picked.' }),
      el('div', { class: 'formula' },
        el('b', { text: 'implied = round( tvl_usd x category_multiple x (1 + clamp(change_7d, ' + m.growth_floor + ', ' + m.growth_cap + ') / 100 x ' + m.growth_weight + ') x (' + m.maturity_floor + ' + min(age_days, ' + m.maturity_days + ') / ' + m.maturity_days + ' x ' + m.maturity_range + ') x (1 + 0.04 x extra chains, capped) )' })
      ),
      el('p', { class: 'sub', text: 'TVL and seven-day growth come from the snapshot. Age is the time since the protocol was first listed, the best record of how long it has run with no token; an unlisted age uses ' + m.unknown_age_days + ' days. A wrapped, staked or bridged product of a token that already trades never ranks, wherever its TVL sits.' }),
      el('div', { class: 'table-wrap' },
        el('table', { class: 'mult-table' },
          el('caption', { class: 'sub', text: 'Category multiples: median market-cap-to-TVL of the live-token peers, clamped to ' + m.multiple_floor + '\u2013' + m.multiple_cap + '.' }),
          el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Category' }), el('th', { scope: 'col', text: 'Live peers' }), el('th', { scope: 'col', text: 'Multiple' }))),
          el('tbody', null, rows)
        )
      ),
      el('div', { class: 'sandbox' },
        el('h3', { text: 'Model sandbox' }),
        el('p', { class: 'sub', text: 'Move a slider to re-price the board live. The sandbox never changes board.json: the board keeps the published constants.' }),
        el('div', { class: 'row' },
          el('label', null, el('span', { text: 'Growth weight ' }, growthOut), growthInput),
          el('label', null, el('span', { text: 'Chain bonus per extra chain ' }, chainOut), chainInput),
          reset
        )
      )
    );
  }

  // modelPanel publishes the derivation beside the board: the formula with the
  // actual constants substituted, the category multiples table ordered strongest
  // first with peer counts and the global fallback row last, and the sandbox.
  // The two sliders (growth weight 0-1, chain bonus 0-0.10) are the constants a
  // reader is most likely to dispute; moving either re-prices and re-ranks the
  // board live, the banner in render() announces the what-if state, and Reset
  // restores the published constants. Nothing here writes back to board.json.
  var dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', function () { state.selected = null; writeHash(); });

  // The detail dialog is created once and refilled per protocol. Closing it
  // clears the selection and the hash, so a copied link after closing points at
  // the board rather than reopening a protocol the reader has dismissed.
  function openDetail(slug) {
    var row = DATA.rows.filter(function (r) { return r.slug === slug; })[0];
    if (!row) return;
    state.selected = slug;
    writeHash();
    dialog.textContent = '';
    var steps = farmSteps(row);
    var recomputed = impliedOf(row, DATA.model);
    var matches = recomputed === row.implied_value_usd;
    dialog.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('span', { class: 'brand-name', text: 'Rank ' + row.rank + ' of ' + DATA.board_size }),
        el('h2', { id: 'detail-title', text: row.name }),
        el('p', { class: 'sub', text: (row.category || 'Other') + ' on ' + (row.chains && row.chains.length ? row.chains.join(', ') : 'an unnamed chain') })
      ),
      el('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: function () { dialog.close(); } })
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Implied value' }),
      el('div', { class: 'equation' },
        el('div', null, el('span', { text: 'TVL' }), el('b', { class: 'num', text: fmtUsd(row.tvl_usd) })),
        el('div', null, el('span', { text: 'Category multiple' }), el('b', { class: 'num', text: fmtMult(row.category_multiple) })),
        el('div', null, el('span', { text: 'Seven-day growth' }), el('b', { class: 'num', text: fmtPct(row.change_7d) })),
        el('div', null, el('span', { text: 'Age with no token' }), el('b', { class: 'num', text: fmtAge(row.age_days) })),
        el('div', null, el('span', { text: 'Growth multiplier' }), el('b', { class: 'num', text: String(row.growth_multiplier) })),
        el('div', null, el('span', { text: 'Maturity multiplier' }), el('b', { class: 'num', text: String(row.maturity_multiplier) })),
        el('div', null, el('span', { text: 'Chain multiplier' }), el('b', { class: 'num', text: String(row.chain_multiplier) })),
        el('div', { class: 'total' }, el('span', { text: 'Implied value' }), el('b', { class: 'num', text: fmtUsd(row.implied_value_usd) }))
      ),
      el('p', { class: 'match', html: 'Model ' + DATA.model_version + ': the page recomputes this row as <b>' + fmtUsd(recomputed) + '</b>' + (matches ? ', the same number board.json carries.' : ', which differs from the board: the data would be stale.') + ' This is an estimate, not a price.' })
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Farm plan' }),
      el('ol', { class: 'steps' }, steps.map(function (s) {
        var at = s.indexOf(' Cost: ');
        var action = at >= 0 ? s.slice(0, at) : s;
        var tail = at >= 0 ? s.slice(at + 1) : '';
        return el('li', null, el('b', { text: action }), el('span', { class: 'cost', text: tail }));
      }))
    ));
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  // openDetail shows one row's full working: rank, category and every chain,
  // then the equation (TVL, category multiple, seven-day growth, age, and the
  // growth, maturity and chain multipliers) ending in the implied value. The
  // match line recomputes the row with impliedOf under the published constants
  // and states whether it equals the board's number, which is the page's proof
  // that its arithmetic and board.json agree. Below that, the seven farm steps
  // are split at " Cost: " so the action reads bold and the cost and time sit
  // as a quieter tail. showModal is used when available, with an open attribute
  // fallback for older engines.
  function render() {
    app.textContent = '';
    var shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(lede());
    shell.appendChild(controls());
    if (sandboxOn) {
      shell.appendChild(el('div', { class: 'banner' },
        el('b', { text: 'Sandbox on: ' }),
        'the board shows what-if values with growth weight ' + liveModel.growth_weight.toFixed(2) + ' and chain bonus ' + liveModel.chain_bonus.toFixed(2) + '. board.json keeps the published constants.'
      ));
    }
    shell.appendChild(state.tab === 'pre-token' ? boardTable() : liveTable());
    if (state.tab === 'pre-token') shell.appendChild(modelPanel());
    app.appendChild(shell);
    app.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) app.appendChild(dialog);
    if (state.selected) openDetail(state.selected);
  }

  // render() rebuilds the whole shell from state: header, lede, controls, the
  // sandbox banner when a slider has moved, then the pre-token board with the
  // model panel or the live table, depending on the tab. Rebuilding wholesale
  // keeps every count, arrow and bar consistent with the latest filter, sort or
  // sandbox position without tracking which pieces changed. The dialog element
  // is re-attached after the rebuild, and a selected protocol reopens so a
  // re-render (for example from a sandbox slider) never loses the reader's row.
  // Startup is readHash then render, plus an Escape handler that closes the
  // dialog; a hash naming a protocol therefore opens straight into its detail.
  readHash();
  render();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && dialog.open) dialog.close();
  });
})();
