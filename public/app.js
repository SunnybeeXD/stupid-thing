import { verifyHand } from '/shared/engine.js';

// ---------- helpers ----------
const $ = (sel) => document.querySelector(sel);
const money = (cents) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const SUIT = { S: '♠', H: '♥', D: '♦', C: '♣' };
const TXN_LABEL = { SIGNUP_BONUS: 'Welcome bonus', DEPOSIT: 'Deposit', WITHDRAWAL: 'Withdrawal', BET: 'Bet', PAYOUT: 'Payout' };
const OUTCOME_TEXT = { BLACKJACK: 'Blackjack! 🎉', WIN: 'You win!', PUSH: 'Push', LOSE: 'Dealer wins' };

async function api(path, body) {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'same-origin',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// ---------- state ----------
const state = { user: null, balance: 0, bet: 0, game: null, busy: false, authMode: 'login', commitment: null };

// ---------- auth ----------
function setAuthMode(mode) {
  state.authMode = mode;
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.mode === mode));
  $('#auth-submit').textContent = mode === 'login' ? 'Log in' : 'Create account';
  $('#auth-hint').textContent = mode === 'register'
    ? 'Username: 3–20 letters, numbers or _. Password: at least 8 characters. You start with $1,000.'
    : '';
  $('#auth-form').password.autocomplete = mode === 'login' ? 'current-password' : 'new-password';
  $('#auth-error').textContent = '';
}

document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => setAuthMode(t.dataset.mode)));

$('#auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  $('#auth-error').textContent = '';
  $('#auth-submit').disabled = true;
  try {
    const { user } = await api(`/api/auth/${state.authMode}`, { username: f.username.value.trim(), password: f.password.value });
    f.reset();
    enterApp(user);
  } catch (err) {
    $('#auth-error').textContent = err.message;
  } finally {
    $('#auth-submit').disabled = false;
  }
});

$('#logout-btn').addEventListener('click', async () => {
  await api('/api/auth/logout', {}).catch(() => {});
  showAuth();
});

function showAuth() {
  state.user = null;
  $('#app-view').classList.add('hidden');
  closeWallet();
  $('#auth-view').classList.remove('hidden');
  setAuthMode('login');
}

async function enterApp(user) {
  state.user = user;
  setBalance(user.balance);
  $('#username').textContent = user.username;
  $('#auth-view').classList.add('hidden');
  $('#app-view').classList.remove('hidden');
  $('#client-seed').value = randomSeed();
  $('#fair-result').replaceChildren();
  const [{ game }] = await Promise.all([api('/api/game/current'), loadCommitment()]);
  state.game = game;
  state.bet = 0;
  render();
}

// ---------- game ----------
function setBalance(cents) {
  state.balance = cents;
  $('#balance').textContent = money(cents);
  $('#wallet-balance').textContent = money(cents);
}

function cardEl(card) {
  const el = document.createElement('div');
  if (card.hidden) {
    el.className = 'card back';
    return el;
  }
  const suit = SUIT[card.s];
  el.className = `card ${card.s === 'H' || card.s === 'D' ? 'red' : ''}`;
  el.innerHTML = `<div class="corner">${card.r}<br>${suit}</div><div class="pip">${suit}</div><div class="corner bottom">${card.r}<br>${suit}</div>`;
  return el;
}

const scoreText = (v) => (v ? (v.soft && v.total < 21 ? `${v.total - 10}/${v.total}` : `${v.total}`) : '');

function render() {
  const g = state.game;
  const active = g?.status === 'ACTIVE';

  $('#dealer-hand').replaceChildren(...(g?.dealer ?? []).map(cardEl));
  $('#player-hand').replaceChildren(...(g?.player ?? []).map(cardEl));
  $('#dealer-score').textContent = g ? scoreText(g.dealerValue) : '';
  $('#player-score').textContent = g ? scoreText(g.playerValue) : '';
  $('#bet-tag').textContent = g ? money(g.bet) : '';

  const banner = $('#banner');
  banner.className = 'banner';
  if (g && !active) {
    const net = g.payout - g.bet;
    banner.textContent = `${OUTCOME_TEXT[g.outcome]}${net > 0 ? `  +${money(net)}` : net < 0 ? `  −${money(-net)}` : ''}`;
    if (g.outcome === 'LOSE') banner.classList.add('lose');
    if (g.outcome === 'PUSH') banner.classList.add('push');
  } else {
    banner.textContent = g ? '' : 'Place your bet';
  }

  const revealed = g && !active && g.fairness?.serverSeed;
  $('#fair-last').classList.toggle('hidden', !revealed);
  if (revealed) $('#fair-last-id').textContent = g.id;

  $('#betting-controls').classList.toggle('hidden', active);
  $('#play-controls').classList.toggle('hidden', !active);
  document.querySelectorAll('[data-action]').forEach((b) => {
    b.disabled = state.busy || !g?.actions.includes(b.dataset.action);
  });

  $('#bet-amount').textContent = money(state.bet);
  $('#deal-btn').disabled = state.busy || state.bet < 100 || state.bet > state.balance;
  document.querySelectorAll('[data-chip]').forEach((c) => {
    c.disabled = state.busy || state.bet + Number(c.dataset.chip) > Math.min(state.balance, 500_000);
  });
}

document.querySelectorAll('[data-chip]').forEach((c) =>
  c.addEventListener('click', () => {
    state.bet += Number(c.dataset.chip);
    $('#game-error').textContent = '';
    render();
  }),
);
$('#clear-bet').addEventListener('click', () => {
  state.bet = 0;
  render();
});

async function gameCall(path, body = {}) {
  if (state.busy) return false;
  state.busy = true;
  $('#game-error').textContent = '';
  render();
  try {
    const game = await api(path, body);
    state.game = game;
    setBalance(game.balance);
    return true;
  } catch (err) {
    if (err.status === 401) {
      showAuth();
      return false;
    }
    $('#game-error').textContent = err.message;
    return false;
  } finally {
    state.busy = false;
    render();
  }
}

$('#deal-btn').addEventListener('click', async () => {
  const clientSeed = $('#client-seed').value.trim();
  if (!/^[\x21-\x7E]{1,64}$/.test(clientSeed)) {
    $('#game-error').textContent = 'Your seed must be 1–64 characters, with no spaces.';
    return;
  }
  $('#fair-result').replaceChildren();
  const ok = await gameCall('/api/game/start', { bet: state.bet, clientSeed, serverSeedHash: state.commitment });
  // Fresh seed for the next hand; the server has already committed to its next seed.
  if (ok) $('#client-seed').value = randomSeed();
  await loadCommitment().catch(() => {});
});
document.querySelectorAll('[data-action]').forEach((b) =>
  b.addEventListener('click', () => gameCall(`/api/game/${b.dataset.action}`)),
);

// ---------- provably fair ----------
function randomSeed() {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function loadCommitment() {
  const { serverSeedHash } = await api('/api/game/fairness');
  state.commitment = serverSeedHash;
  $('#fair-hash').textContent = serverSeedHash;
}

$('#new-seed').addEventListener('click', () => {
  $('#client-seed').value = randomSeed();
});

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Re-run a finished hand in the browser and show each check. */
async function showVerification(hand, container) {
  container.replaceChildren(el('div', 'meta', 'Verifying…'));
  if (!crypto.subtle) {
    container.replaceChildren(el('div', 'verify-box bad', 'Verification needs the site to be opened over HTTPS.'));
    return;
  }
  const r = await verifyHand({
    serverSeed: hand.serverSeed,
    serverSeedHash: hand.serverSeedHash,
    clientSeed: hand.clientSeed,
    player: hand.player,
    dealer: hand.dealer,
    doubled: hand.doubled,
    bet: hand.bet,
    outcome: hand.outcome,
    payout: hand.payout,
  });
  const box = el('div', `verify-box ${r.ok ? 'ok' : 'bad'}`);
  box.append(el('strong', '', r.ok ? 'This hand was fair.' : 'This hand did NOT verify.'));
  const list = el('ul', 'checks');
  for (const [pass, text] of [
    [r.hashMatches, 'The revealed server seed matches the hash shown before the hand'],
    [r.playerCardsMatch, 'Your cards came off the shuffled shoe in order'],
    [r.dealerCardsMatch, "The dealer's cards came off the shoe and follow the dealer rules"],
    [r.resultMatches, `The result (${OUTCOME_TEXT[r.expected.outcome]}) and payout (${money(r.expected.payout)}) are correct`],
  ]) list.append(el('li', pass ? 'ok' : 'bad', text));
  box.append(list);
  const seeds = el('div', 'seeds');
  for (const [label, value] of [
    ['Server seed', hand.serverSeed],
    ['Server seed hash', hand.serverSeedHash],
    ['Your seed', hand.clientSeed],
  ]) {
    const line = el('div', '', `${label}: `);
    line.append(el('code', '', value));
    seeds.append(line);
  }
  box.append(seeds);
  container.replaceChildren(box);
}

$('#verify-last').addEventListener('click', () => {
  const g = state.game;
  showVerification({ ...g, ...g.fairness }, $('#fair-result')).catch((err) => {
    $('#fair-result').replaceChildren(el('div', 'verify-box bad', err.message));
  });
});

function renderHands(games) {
  $('#hands').replaceChildren(
    ...games.map((h) => {
      const li = el('li');
      const row = el('div', 'row');
      const info = el('div', '', `#${h.id} · ${OUTCOME_TEXT[h.outcome]}`);
      info.append(el('div', 'meta', `Bet ${money(h.bet)} · returned ${money(h.payout)} · ${new Date(h.createdAt).toLocaleString()}`));
      row.append(info);
      const result = el('div');
      if (h.serverSeed) {
        const btn = el('button', 'btn small', 'Verify');
        btn.type = 'button';
        btn.addEventListener('click', () =>
          showVerification(h, result).catch((err) => result.replaceChildren(el('div', 'verify-box bad', err.message))),
        );
        row.append(btn);
      } else {
        row.append(el('span', 'meta', 'No fairness data'));
      }
      li.append(row, result);
      return li;
    }),
  );
}

// ---------- wallet ----------
async function loadWallet() {
  const [w, history] = await Promise.all([api('/api/wallet?limit=30'), api('/api/game/history')]);
  renderHands(history.games);
  setBalance(w.balance);
  const s = w.summary;
  $('#wallet-summary').innerHTML = `
    <div><span>Deposited</span>${money(s.deposited)}</div>
    <div><span>Withdrawn</span>${money(s.withdrawn)}</div>
    <div><span>Total wagered</span>${money(s.wagered)}</div>
    <div><span>Net from games</span>${money(s.netGaming)}</div>`;
  $('#txns').replaceChildren(
    ...w.transactions.map((t) => {
      const li = document.createElement('li');
      const when = new Date(t.createdAt).toLocaleString();
      li.innerHTML = `<div>${TXN_LABEL[t.type]}${t.gameId ? ` · hand #${t.gameId}` : ''}<div class="meta">${when}</div></div>
        <div style="text-align:right"><span class="${t.amount >= 0 ? 'pos' : 'neg'}">${t.amount >= 0 ? '+' : '−'}${money(Math.abs(t.amount))}</span>
        <div class="meta">${money(t.balanceAfter)}</div></div>`;
      return li;
    }),
  );
  render();
}

function openWallet() {
  $('#wallet').classList.remove('hidden');
  $('#scrim').classList.remove('hidden');
  $('#wallet-error').textContent = '';
  loadWallet().catch((err) => (err.status === 401 ? showAuth() : ($('#wallet-error').textContent = err.message)));
}
function closeWallet() {
  $('#wallet').classList.add('hidden');
  $('#scrim').classList.add('hidden');
}
$('#wallet-btn').addEventListener('click', openWallet);
$('#wallet-close').addEventListener('click', closeWallet);
$('#scrim').addEventListener('click', closeWallet);

$('#money-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const op = e.submitter?.dataset.op || 'deposit';
  const amount = Math.round(parseFloat(e.target.amount.value) * 100);
  $('#wallet-error').textContent = '';
  if (!Number.isFinite(amount) || amount < 100) {
    $('#wallet-error').textContent = 'Minimum amount is $1.00';
    return;
  }
  try {
    const { balance } = await api(`/api/wallet/${op}`, { amount });
    setBalance(balance);
    e.target.reset();
    await loadWallet();
  } catch (err) {
    $('#wallet-error').textContent = err.message;
  }
});

// ---------- boot ----------
api('/api/auth/me')
  .then(({ user }) => enterApp(user))
  .catch(() => showAuth());
