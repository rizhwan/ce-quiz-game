// ── Constants ──────────────────────────────────────────────────────────
const PEER_PREFIX = 'rizlab-quiz-';
const AVATARS = ['😀','😎','🤩','🥳','🦊','🐸','🐼','🦄','🐲','🤖','👾','🎭','🚀','⚡','🔥','💎'];
const SCORE_PER_QUESTION = 1000;
const PEER_HOST = 'peer.rizlab.app'; // falls back to public PeerJS server

// ── State ──────────────────────────────────────────────────────────────
let state = {
  screen: 'home',
  isHost: false,
  peer: null,
  connections: [],    // host: list of DataConnections
  hostConn: null,     // player: connection to host
  roomCode: '',
  myId: '',
  myName: '',
  myEmoji: '😀',
  players: [],        // { id, name, emoji, score }
  questions: [],
  currentQ: 0,
  myAnswer: null,
  timerInterval: null,
  timeLeft: 0,
  totalTime: 15,
  answered: new Set(), // host: set of player IDs that answered
  pendingRoom: null,   // room code player wants to join
  customQuizzes: [],   // from localStorage
  editingQuiz: null,
};

// ── Screens ────────────────────────────────────────────────────────────
function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  const el = document.getElementById('screen-' + id);
  if (el) el.classList.add('active');
  state.screen = id;
}

// ── Toast ──────────────────────────────────────────────────────────────
let toastTimer;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2500);
}

// ── Connection Status ──────────────────────────────────────────────────
function setConnStatus(status) {
  const map = {
    connecting:   { icon: '🟡', label: 'Connecting' },
    connected:    { icon: '🟢', label: 'Connected'  },
    disconnected: { icon: '🔴', label: 'Disconnected' },
    error:        { icon: '🔴', label: 'Error'       },
  };
  const s = map[status] || map.connecting;
  const el = document.getElementById('conn-status');
  if (el) { el.textContent = `${s.icon} ${s.label}`; el.dataset.status = status; }
}

function checkWebRTCSupport() {
  if (typeof RTCPeerConnection === 'undefined') {
    toast('⚠️ WebRTC not supported in this browser. Try Chrome or Safari.');
    return false;
  }
  return true;
}

// ── Room Code ──────────────────────────────────────────────────────────
function genCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({length: 5}, () => chars[Math.floor(Math.random() * chars.length)]).join('');
}

function codeToPeerId(code) {
  return PEER_PREFIX + code.toUpperCase();
}

// ── PeerJS ─────────────────────────────────────────────────────────────
function createPeer(id) {
  return new Promise((resolve, reject) => {
    const peer = new Peer(id, {
      debug: 0,
      config: {
        iceServers: [
          { urls: 'stun:stun.l.google.com:19302' },
          { urls: 'stun:global.stun.twilio.com:3478' }
        ]
      }
    });
    peer.on('open', () => resolve(peer));
    peer.on('error', reject);
  });
}

// ── HOST FLOW ──────────────────────────────────────────────────────────
async function startHosting() {
  if (!checkWebRTCSupport()) return;
  const code = genCode();
  const peerId = codeToPeerId(code);
  setConnStatus('connecting');

  try {
    const peer = await createPeer(peerId);
    state.peer = peer;
    state.roomCode = code;
    state.isHost = true;
    state.myId = 'host';
    state.players = [{ id: 'host', name: state.myName, emoji: state.myEmoji, score: 0 }];

    peer.on('connection', conn => {
      conn.on('open', () => {
        state.connections.push(conn);
        conn.on('data', data => handleHostMessage(conn, data));
        conn.on('close', () => {
          state.connections = state.connections.filter(c => c !== conn);
          state.players = state.players.filter(p => p.id !== conn.peer);
          broadcastToPlayers({ type: 'LOBBY_UPDATE', players: state.players });
          renderLobbyPlayers();
        });
      });
    });

    setConnStatus('connected');
    peer.on('disconnected', () => { setConnStatus('disconnected'); peer.reconnect(); });
    peer.on('error', () => setConnStatus('error'));

    showScreen('lobby');
    renderLobby();
  } catch (e) {
    console.error(e);
    setConnStatus('error');
    toast('Could not create room. Check your connection and try again.');
  }
}

function handleHostMessage(conn, data) {
  switch (data.type) {
    case 'JOIN':
      const existing = state.players.find(p => p.id === conn.peer);
      if (!existing) {
        state.players.push({ id: conn.peer, name: data.name, emoji: data.emoji, score: 0 });
      }
      broadcastToPlayers({ type: 'LOBBY_UPDATE', players: state.players });
      renderLobbyPlayers();
      break;

    case 'ANSWER':
      if (data.questionIndex === state.currentQ && !state.answered.has(conn.peer)) {
        state.answered.add(conn.peer);
        const player = state.players.find(p => p.id === conn.peer);
        const q = state.questions[state.currentQ];
        if (player && q && data.answerIndex === q.a) {
          const bonus = Math.round((data.timeRemaining / state.totalTime) * SCORE_PER_QUESTION);
          player.score += SCORE_PER_QUESTION + bonus;
          player._lastDelta = SCORE_PER_QUESTION + bonus;
          player._lastCorrect = true;
        } else if (player) {
          player._lastDelta = 0;
          player._lastCorrect = false;
        }
        updateAnswerDots();
        // Advance early only when ALL players (including host) have answered
        checkAllAnswered();
      }
      break;
  }
}

function checkAllAnswered() {
  // state.answered tracks guest peer IDs + 'host-self'
  // Total expected = all players (host counted as 'host-self')
  const totalExpected = state.players.length; // host + guests
  if (state.answered.size >= totalExpected) {
    clearInterval(state.timerInterval);
    setTimeout(revealAnswer, 400);
  }
}

function broadcastToPlayers(data) {
  state.connections.forEach(conn => {
    try { conn.send(data); } catch(e) {}
  });
}

// ── PLAYER FLOW ─────────────────────────────────────────────────────────
async function joinGame(code) {
  if (!checkWebRTCSupport()) return;
  const peerId = codeToPeerId(code);
  setConnStatus('connecting');
  try {
    // Create peer with random ID
    const myPeerId = PEER_PREFIX + 'p-' + Math.random().toString(36).slice(2, 8);
    const peer = await createPeer(myPeerId);
    state.peer = peer;
    state.isHost = false;
    state.myId = myPeerId;
    state.roomCode = code.toUpperCase();

    const conn = peer.connect(peerId, { reliable: true });
    state.hostConn = conn;

    conn.on('open', () => {
      setConnStatus('connected');
      conn.send({ type: 'JOIN', name: state.myName, emoji: state.myEmoji });
      showScreen('lobby');
      renderLobby();
    });

    conn.on('data', data => handlePlayerMessage(data));

    conn.on('close', () => {
      setConnStatus('disconnected');
      toast('Disconnected from host');
      cleanupPeer();
      showScreen('home');
    });

    conn.on('error', e => {
      setConnStatus('error');
      toast('Connection error — try rejoining');
      console.error(e);
    });

    peer.on('error', e => {
      setConnStatus('error');
      const msg = e.type === 'peer-unavailable'
        ? '❌ Room not found. Double-check the code.'
        : '❌ Could not connect. Check your internet and try again.';
      toast(msg);
      console.error(e);
      cleanupPeer();
      showScreen('join');
    });

    // Timeout: if not connected in 10s
    const connTimeout = setTimeout(() => {
      if (state.screen !== 'lobby') {
        toast('⏱️ Connection timed out. Check the room code.');
        setConnStatus('error');
        cleanupPeer();
        showScreen('join');
      }
    }, 10000);
    conn.on('open', () => clearTimeout(connTimeout));

  } catch (e) {
    console.error(e);
    setConnStatus('error');
    toast('Could not connect. Check the room code.');
  }
}

function handlePlayerMessage(data) {
  switch (data.type) {
    case 'LOBBY_UPDATE':
      state.players = data.players;
      renderLobbyPlayers();
      break;

    case 'GAME_START':
      state.questions = data.questions;
      state.totalTime = data.timePerQuestion;
      state.currentQ = 0;
      state.players = data.players;
      startCountdown(() => showQuestion());
      break;

    case 'QUESTION':
      state.currentQ = data.index;
      showQuestion();
      break;

    case 'ANSWER_REVEAL':
      revealAnswerPlayer(data);
      break;

    case 'SCORES':
      state.players = data.players;
      showScoresScreen(data.isLast);
      break;

    case 'GAME_END':
      clearTimeout(state._endFallback);
      state.players = data.players;
      showEndScreen();
      break;
  }
}

// ── LOBBY ───────────────────────────────────────────────────────────────
function renderLobby() {
  const isHost = state.isHost;
  document.getElementById('lobby-code').textContent = state.roomCode;
  document.getElementById('lobby-start-btn').classList.toggle('hidden', !isHost);
  document.getElementById('lobby-title').textContent = isHost ? 'Your Room' : 'Waiting for host...';
  renderLobbyPlayers();
}

function renderLobbyPlayers() {
  const list = document.getElementById('players-list');
  const count = document.getElementById('player-count');
  count.textContent = state.players.length;
  list.innerHTML = state.players.map(p => `
    <div class="player-item">
      <div class="player-avatar">${p.emoji}</div>
      <span class="player-name">${escHtml(p.name)}</span>
      ${p.id === 'host' ? '<span class="player-host-badge">HOST</span>' : ''}
    </div>
  `).join('');
}

// ── GAME START ──────────────────────────────────────────────────────────
function startGame() {
  if (!state.isHost) return;
  if (state.players.length < 1) { toast('Waiting for players...'); return; }

  const cfg = state._gameConfig;
  let questions;

  if (cfg.category === 'custom' && cfg.customQuiz) {
    questions = cfg.customQuiz.questions.slice(0, cfg.count);
  } else {
    questions = getQuestions(cfg.category, cfg.count);
  }

  if (questions.length === 0) { toast('No questions found!'); return; }
  state.questions = questions;
  state.totalTime = cfg.time;
  state.currentQ = 0;

  // Reset scores
  state.players.forEach(p => { p.score = 0; p._lastDelta = 0; p._lastCorrect = false; });

  broadcastToPlayers({
    type: 'GAME_START',
    questions,
    timePerQuestion: cfg.time,
    players: state.players
  });

  startCountdown(() => showQuestion());
}

function startCountdown(cb) {
  showScreen('game');
  const overlay = document.getElementById('countdown-overlay');
  const num = document.getElementById('countdown-number');
  overlay.classList.remove('hidden');
  let n = 3;
  num.textContent = n;
  Sound.countdownBeep();
  const iv = setInterval(() => {
    n--;
    if (n <= 0) {
      clearInterval(iv);
      overlay.classList.add('hidden');
      Sound.countdownGo();
      cb();
    } else {
      num.textContent = n;
      num.style.animation = 'none';
      requestAnimationFrame(() => { num.style.animation = ''; num.style.animation = 'countPulse 0.8s ease'; });
      Sound.countdownBeep();
    }
  }, 900);
}

// ── QUESTION ────────────────────────────────────────────────────────────
function showQuestion() {
  const q = state.questions[state.currentQ];
  if (!q) return;

  showScreen('game');
  Sound.questionReveal();
  state.myAnswer = null;
  state.answered = new Set();

  // Progress
  const pct = (state.currentQ / state.questions.length) * 100;
  document.getElementById('progress-bar').style.width = pct + '%';
  document.getElementById('question-progress').textContent =
    `Q${state.currentQ + 1} / ${state.questions.length}`;
  document.getElementById('my-score-display').textContent = '⭐ ' +
    (state.players.find(p => p.id === state.myId || (state.isHost && p.id === 'host'))?.score ?? 0);

  // Question text
  document.getElementById('question-text').textContent = q.q;

  // Answers
  const grid = document.getElementById('answers-grid');
  const letters = ['A','B','C','D'];
  grid.innerHTML = q.options.map((opt, i) => `
    <button class="answer-btn" onclick="submitAnswer(${i})" id="ans-${i}">
      <span class="answer-letter">${letters[i]}</span> ${escHtml(opt)}
    </button>
  `).join('');

  // Answer dots (host view)
  updateAnswerDots();
  renderAnswerDots();

  // Timer
  startTimer();

  // Waiting overlay for players - hide it
  document.getElementById('waiting-overlay').classList.add('hidden');
}

function renderAnswerDots() {
  const bar = document.getElementById('player-answers-bar');
  if (!state.isHost) { bar.classList.add('hidden'); return; }
  bar.classList.remove('hidden');
  const nonHost = state.players.filter(p => p.id !== 'host');
  bar.innerHTML = '<span class="pab-label">Answers:</span>' +
    nonHost.map(p => `<div class="pab-dot" id="dot-${p.id.replace(/[^a-z0-9]/gi,'_')}"></div>`).join('');
}

function updateAnswerDots() {
  if (!state.isHost) return;
  state.answered.forEach(id => {
    const dot = document.getElementById('dot-' + id.replace(/[^a-z0-9]/gi,'_'));
    if (dot) dot.classList.add('answered');
  });
}

function startTimer() {
  clearInterval(state.timerInterval);
  state.timeLeft = state.totalTime;
  const timerText = document.getElementById('timer-text');
  const timerBar = document.getElementById('timer-bar');
  const circumference = 138;

  function tick() {
    timerText.textContent = state.timeLeft;
    const ratio = state.timeLeft / state.totalTime;
    timerBar.style.strokeDashoffset = circumference * (1 - ratio);
    timerBar.classList.toggle('urgent', state.timeLeft <= 5);

    if (state.timeLeft <= 0) {
      clearInterval(state.timerInterval);
      if (state.isHost) {
        revealAnswer();
      } else {
        submitAnswer(-1);
      }
      return;
    }
    if (state.timeLeft <= 5) Sound.tickUrgent();
    else Sound.tick();
    state.timeLeft--;
  }

  tick();
  state.timerInterval = setInterval(tick, 1000);
}

function submitAnswer(index) {
  if (state.myAnswer !== null) return; // already answered
  state.myAnswer = index;

  Sound.answerClick();
  // Mark selected
  document.querySelectorAll('.answer-btn').forEach(b => b.disabled = true);
  if (index >= 0) {
    const btn = document.getElementById('ans-' + index);
    if (btn) btn.classList.add('selected');
  }

  if (state.isHost) {
    // Host answers for themselves
    const q = state.questions[state.currentQ];
    const me = state.players.find(p => p.id === 'host');
    if (me) {
      if (index === q.a) {
        const bonus = Math.round((state.timeLeft / state.totalTime) * SCORE_PER_QUESTION);
        me.score += SCORE_PER_QUESTION + bonus;
        me._lastDelta = SCORE_PER_QUESTION + bonus;
        me._lastCorrect = true;
      } else {
        me._lastDelta = 0;
        me._lastCorrect = false;
      }
    }
    state.answered.add('host-self');
    checkAllAnswered();
  } else {
    // Send to host
    state.hostConn.send({
      type: 'ANSWER',
      questionIndex: state.currentQ,
      answerIndex: index,
      timeRemaining: state.timeLeft
    });
  }
}

// ── REVEAL ──────────────────────────────────────────────────────────────
function revealAnswer() {
  clearInterval(state.timerInterval);
  const q = state.questions[state.currentQ];

  // Show correct answer visually
  document.querySelectorAll('.answer-btn').forEach((btn, i) => {
    btn.disabled = true;
    if (i === q.a) btn.classList.add('reveal-correct');
    else if (btn.classList.contains('selected')) btn.classList.add('wrong');
  });

  // Play reveal sound
  const hostMe = state.players.find(p => p.id === 'host');
  if (hostMe && hostMe._lastCorrect) Sound.correct();
  else Sound.wrong();

  // Broadcast reveal + scores to players
  setTimeout(() => {
    const sorted = [...state.players].sort((a,b) => b.score - a.score);
    const isLast = state.currentQ >= state.questions.length - 1;

    broadcastToPlayers({
      type: 'ANSWER_REVEAL',
      correctIndex: q.a,
      myAnswerCorrect: null, // players know their own
    });

    setTimeout(() => {
      broadcastToPlayers({ type: 'SCORES', players: sorted, isLast });
      state.players = sorted;
      showScoresScreen(isLast);
    }, 1000);
  }, 1200);
}

function revealAnswerPlayer(data) {
  clearInterval(state.timerInterval);
  const q = state.questions[state.currentQ];

  document.querySelectorAll('.answer-btn').forEach((btn, i) => {
    btn.disabled = true;
    if (i === q.a) btn.classList.add('reveal-correct');
    else if (btn.classList.contains('selected')) btn.classList.add('wrong');
  });

  // Play sound for player based on their answer
  if (state.myAnswer === q.a) Sound.correct();
  else Sound.wrong();
}

// ── SCORES ──────────────────────────────────────────────────────────────
function showScoresScreen(isLast) {
  showScreen('scores');

  const me = state.players.find(p =>
    state.isHost ? p.id === 'host' : p.id === state.myId
  );

  // Show if I got it right
  const changeEl = document.getElementById('score-change');
  if (me) {
    if (me._lastCorrect) {
      changeEl.className = 'score-change got-it';
      changeEl.textContent = `✅ Correct! +${me._lastDelta} points`;
      Sound.points();
    } else {
      changeEl.className = 'score-change missed';
      changeEl.textContent = `❌ Missed this one`;
    }
  }

  // Leaderboard
  renderLeaderboard('leaderboard');

  // Next button
  const nextBtn = document.getElementById('scores-next-btn');
  nextBtn.textContent = isLast ? '🏆 See Final Results' : '➡️ Next Question';
  nextBtn.onclick = () => {
    if (isLast) {
      showEndScreen();
    } else {
      if (state.isHost) {
        state.currentQ++;
        state.players.forEach(p => { p._lastDelta = 0; p._lastCorrect = false; });
        broadcastToPlayers({ type: 'QUESTION', index: state.currentQ });
        showQuestion();
      } else {
        showScreen('game');
        document.getElementById('waiting-overlay').classList.remove('hidden');
      }
    }
  };
  nextBtn.classList.toggle('hidden', !state.isHost);

  if (!state.isHost) {
    const waitEl = document.getElementById('scores-waiting');
    waitEl.classList.remove('hidden');
    waitEl.textContent = isLast ? '🏆 Game over! Loading results...' : 'Waiting for host...';
    // Fallback: auto-show end screen if host GAME_END message is delayed
    if (isLast) {
      state._endFallback = setTimeout(() => showEndScreen(), 6000);
    }
  } else {
    document.getElementById('scores-waiting').classList.add('hidden');
  }
}

function renderLeaderboard(containerId) {
  const el = document.getElementById(containerId);
  const medals = ['🥇','🥈','🥉'];
  const myId = state.isHost ? 'host' : state.myId;
  el.innerHTML = state.players.map((p, i) => `
    <div class="lb-item ${p.id === myId ? 'lb-me' : ''}">
      <span class="lb-rank">${medals[i] || (i+1)}</span>
      <span class="lb-avatar">${p.emoji}</span>
      <span class="lb-name">${escHtml(p.name)}</span>
      ${p._lastDelta ? `<span class="lb-delta">+${p._lastDelta}</span>` : '<span class="lb-delta"></span>'}
      <span class="lb-score">${p.score}</span>
    </div>
  `).join('');
}

// ── END ─────────────────────────────────────────────────────────────────
function showEndScreen() {
  // Host broadcasts end to all guests — send twice for reliability
  if (state.isHost) {
    broadcastToPlayers({ type: 'GAME_END', players: state.players });
    setTimeout(() => broadcastToPlayers({ type: 'GAME_END', players: state.players }), 1500);
  }
  showScreen('end');
  const winner = state.players[0];
  const myId = state.isHost ? 'host' : state.myId;
  const isWinner = winner && winner.id === myId;
  Sound.fanfare();

  document.getElementById('winner-trophy').textContent = isWinner ? '🏆' : '🎉';
  document.getElementById('winner-name').textContent = winner ? winner.name : 'Everyone';
  document.getElementById('winner-sub').textContent = isWinner
    ? `You won with ${winner.score} points!`
    : `${winner.name} wins with ${winner.score} points`;

  renderLeaderboard('final-leaderboard');

  if (isWinner) launchConfetti();
}

// ── CONFETTI ────────────────────────────────────────────────────────────
function launchConfetti() {
  const canvas = document.getElementById('confetti-canvas');
  const ctx = canvas.getContext('2d');
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  canvas.style.display = 'block';

  const pieces = Array.from({length: 120}, () => ({
    x: Math.random() * canvas.width,
    y: Math.random() * -200,
    r: Math.random() * 6 + 4,
    d: Math.random() * 120 + 30,
    color: ['#7c3aed','#f59e0b','#10b981','#ec4899','#3b82f6','#f97316'][Math.floor(Math.random()*6)],
    tilt: Math.random() * 30 - 10,
    speed: Math.random() * 2 + 1,
  }));

  let frame = 0;
  const MAX = 200;
  function draw() {
    ctx.clearRect(0,0,canvas.width,canvas.height);
    pieces.forEach(p => {
      p.y += p.speed;
      p.x += Math.sin(frame * 0.02 + p.d) * 0.5;
      p.tilt += 0.1;
      ctx.save();
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, p.r, p.r*0.4, p.tilt, 0, Math.PI*2);
      ctx.fill();
      ctx.restore();
    });
    frame++;
    if (frame < MAX) requestAnimationFrame(draw);
    else { ctx.clearRect(0,0,canvas.width,canvas.height); canvas.style.display = 'none'; }
  }
  draw();
}

// ── CUSTOM QUIZ BUILDER ─────────────────────────────────────────────────
function loadCustomQuizzes() {
  try {
    state.customQuizzes = JSON.parse(localStorage.getItem('quizzy_custom') || '[]');
  } catch { state.customQuizzes = []; }
}

function saveCustomQuizzes() {
  localStorage.setItem('quizzy_custom', JSON.stringify(state.customQuizzes));
}

function showBuilderScreen() {
  loadCustomQuizzes();
  showScreen('builder');
  renderMyQuizzes();
}

function renderMyQuizzes() {
  const list = document.getElementById('my-quizzes');
  if (state.customQuizzes.length === 0) {
    list.innerHTML = '<p class="text-center text-muted" style="padding:1rem">No custom quizzes yet. Create one!</p>';
    return;
  }
  list.innerHTML = state.customQuizzes.map((quiz, i) => `
    <div class="quiz-item">
      <span style="font-size:1.3rem">📝</span>
      <span class="quiz-item-name">${escHtml(quiz.name)}</span>
      <span class="quiz-item-count">${quiz.questions.length}q</span>
      <button class="btn btn-sm btn-primary" onclick="playCustomQuiz(${i})">Play</button>
      <button class="btn btn-sm btn-outline" onclick="editCustomQuiz(${i})">Edit</button>
      <button class="btn-icon" onclick="deleteCustomQuiz(${i})">🗑️</button>
    </div>
  `).join('');
}

function newCustomQuiz() {
  state.editingQuiz = { name: 'My Quiz', questions: [] };
  state.editingQuizIndex = -1;
  showEditQuizScreen();
}

function editCustomQuiz(i) {
  state.editingQuiz = JSON.parse(JSON.stringify(state.customQuizzes[i]));
  state.editingQuizIndex = i;
  showEditQuizScreen();
}

function deleteCustomQuiz(i) {
  state.customQuizzes.splice(i, 1);
  saveCustomQuizzes();
  renderMyQuizzes();
}

function playCustomQuiz(i) {
  state._gameConfig = {
    category: 'custom',
    customQuiz: state.customQuizzes[i],
    count: state.customQuizzes[i].questions.length,
    time: 15,
  };
  showScreen('name');
  state._afterName = 'host';
}

function showEditQuizScreen() {
  showScreen('edit-quiz');
  document.getElementById('quiz-name-input').value = state.editingQuiz.name;
  renderQuestionEditors();
}

function renderQuestionEditors() {
  const wrap = document.getElementById('question-editors');
  wrap.innerHTML = '';
  state.editingQuiz.questions.forEach((q, qi) => {
    wrap.appendChild(makeQuestionEditor(q, qi));
  });
}

function makeQuestionEditor(q, qi) {
  const div = document.createElement('div');
  div.className = 'question-editor';
  div.innerHTML = `
    <div class="question-editor-header">
      <h3>Question ${qi + 1}</h3>
      <button class="btn-icon" onclick="removeQuestion(${qi})">🗑️</button>
    </div>
    <div class="form-group">
      <label>Question</label>
      <input class="input" id="qq-${qi}" value="${escAttr(q.q)}" placeholder="Enter your question..." oninput="updateQuestion(${qi},'q',this.value)">
    </div>
    ${[0,1,2,3].map(oi => `
      <div class="option-row">
        <div class="option-letter">${'ABCD'[oi]}</div>
        <input class="input" style="flex:1;padding:0.5rem 0.75rem;font-size:0.9rem"
          id="qo-${qi}-${oi}"
          value="${escAttr(q.options[oi] || '')}"
          placeholder="Option ${oi+1}"
          oninput="updateOption(${qi},${oi},this.value)">
        <button class="option-correct-btn ${q.a === oi ? 'active' : ''}"
          id="qc-${qi}-${oi}"
          onclick="setCorrect(${qi},${oi})"
          title="Mark as correct">✓</button>
      </div>
    `).join('')}
  `;
  return div;
}

function addQuestion() {
  state.editingQuiz.questions.push({ q: '', options: ['','','',''], a: 0 });
  renderQuestionEditors();
  // Scroll to bottom
  setTimeout(() => {
    document.getElementById('question-editors').lastElementChild?.scrollIntoView({behavior:'smooth'});
  }, 50);
}

function removeQuestion(qi) {
  state.editingQuiz.questions.splice(qi, 1);
  renderQuestionEditors();
}

function updateQuestion(qi, key, val) {
  state.editingQuiz.questions[qi][key] = val;
}

function updateOption(qi, oi, val) {
  state.editingQuiz.questions[qi].options[oi] = val;
}

function setCorrect(qi, oi) {
  state.editingQuiz.questions[qi].a = oi;
  // Update UI
  for (let i = 0; i < 4; i++) {
    const btn = document.getElementById(`qc-${qi}-${i}`);
    if (btn) btn.classList.toggle('active', i === oi);
  }
}

function saveQuiz() {
  const name = document.getElementById('quiz-name-input').value.trim() || 'My Quiz';
  state.editingQuiz.name = name;

  // Validate
  const valid = state.editingQuiz.questions.filter(q =>
    q.q.trim() && q.options.every(o => o.trim())
  );
  if (valid.length === 0) { toast('Add at least one complete question'); return; }
  state.editingQuiz.questions = valid;

  if (state.editingQuizIndex >= 0) {
    state.customQuizzes[state.editingQuizIndex] = state.editingQuiz;
  } else {
    state.customQuizzes.push(state.editingQuiz);
  }
  saveCustomQuizzes();
  toast('Quiz saved! ✅');
  showBuilderScreen();
}

// ── COPY ROOM CODE ──────────────────────────────────────────────────────
function copyRoomCode() {
  navigator.clipboard.writeText(state.roomCode).then(() => toast('Room code copied! 📋'));
}

function shareRoomCode() {
  const text = `Join my Quizzy game! Room code: ${state.roomCode} — https://quiz-game.rizhwan.app`;
  if (navigator.share) {
    navigator.share({ title: 'Quizzy', text });
  } else {
    navigator.clipboard.writeText(text).then(() => toast('Link copied!'));
  }
}

// ── CLEANUP ─────────────────────────────────────────────────────────────
function cleanupPeer() {
  clearInterval(state.timerInterval);
  if (state.peer) { try { state.peer.destroy(); } catch(e) {} state.peer = null; }
  state.connections = [];
  state.hostConn = null;
}

function goHome() {
  cleanupPeer();
  state.isHost = false;
  state.players = [];
  state.questions = [];
  state.currentQ = 0;
  state.myAnswer = null;
  showScreen('home');
}

// ── HTML HELPERS ────────────────────────────────────────────────────────
function escHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function escAttr(s) {
  return String(s).replace(/"/g,'&quot;');
}

// ── INIT ────────────────────────────────────────────────────────────────
function initHome() {
  // Category chips on home
  const preview = document.getElementById('category-preview');
  const cats = ['numbers','movies','technology','music','sports','general'];
  preview.innerHTML = cats.map(c => {
    const cat = CATEGORIES[c];
    return `<div class="cat-chip" style="--cat-color:var(--cat-${c})"><span class="cat-chip-emoji">${cat.emoji}</span><span class="cat-chip-name">${cat.label}</span></div>`;
  }).join('');
}

function initCreate() {
  // Build category grid
  const grid = document.getElementById('category-grid');
  const allCats = [
    ...Object.entries(CATEGORIES),
    ['mix', { label: 'Mix All', emoji: '🎲', color: '#7c3aed' }],
    ['custom', { label: 'My Quizzes', emoji: '📝', color: '#14b8a6' }],
  ];
  grid.innerHTML = allCats.map(([key, cat]) => `
    <button class="cat-btn" style="--cat-color:${cat.color}" data-cat="${key}"
      onclick="selectCategory('${key}')">
      <span class="cat-emoji">${cat.emoji}</span>
      <span class="cat-name">${cat.label}</span>
    </button>
  `).join('');
}

function selectCategory(cat) {
  document.querySelectorAll('.cat-btn').forEach(b => b.classList.remove('selected'));
  document.querySelector(`[data-cat="${cat}"]`)?.classList.add('selected');
  state._selectedCat = cat;
}

document.addEventListener('DOMContentLoaded', () => {
  loadCustomQuizzes();
  initHome();
  initCreate();
  showScreen('home');

  // ── HOME
  document.getElementById('btn-create').onclick = () => showScreen('create');
  document.getElementById('btn-join').onclick = () => showScreen('join');
  document.getElementById('btn-my-quizzes').onclick = showBuilderScreen;

  // ── CREATE
  document.getElementById('create-back').onclick = () => showScreen('home');
  document.getElementById('create-start').onclick = () => {
    const cat = state._selectedCat;
    if (!cat) { toast('Pick a category first'); return; }

    if (cat === 'custom') {
      loadCustomQuizzes();
      if (state.customQuizzes.length === 0) {
        toast('No custom quizzes yet!');
        showBuilderScreen();
        return;
      }
      // Show picker - for now use first, or show builder
      showBuilderScreen();
      return;
    }

    const count = parseInt(document.getElementById('q-count').value) || 10;
    const time = parseInt(document.getElementById('q-time').value) || 15;
    state._gameConfig = { category: cat, count, time };
    showScreen('name');
    state._afterName = 'host';
  };

  // ── JOIN
  document.getElementById('join-back').onclick = () => showScreen('home');
  document.getElementById('join-btn').onclick = () => {
    const code = document.getElementById('join-code').value.trim().toUpperCase();
    if (code.length < 3) { toast('Enter a room code'); return; }
    state.pendingRoom = code;
    showScreen('name');
    state._afterName = 'join';
  };

  // ── NAME SCREEN
  document.getElementById('name-back').onclick = () => {
    showScreen(state._afterName === 'join' ? 'join' : 'create');
  };
  document.getElementById('name-confirm').onclick = () => {
    const name = document.getElementById('name-input').value.trim();
    if (!name) { toast('Enter your name'); return; }
    state.myName = name;
    if (state._afterName === 'host') {
      startHosting();
    } else {
      joinGame(state.pendingRoom);
    }
  };

  // Emoji picker
  const emojiPicker = document.getElementById('emoji-picker');
  emojiPicker.innerHTML = AVATARS.map(e =>
    `<button class="emoji-opt ${e === state.myEmoji ? 'selected' : ''}" onclick="pickEmoji('${e}')">${e}</button>`
  ).join('');

  // ── LOBBY
  document.getElementById('lobby-back').onclick = () => {
    cleanupPeer();
    showScreen('home');
  };
  document.getElementById('lobby-start-btn').onclick = startGame;
  document.getElementById('copy-code-btn').onclick = copyRoomCode;
  document.getElementById('share-code-btn').onclick = shareRoomCode;

  // ── SCORES
  // next btn set dynamically

  // ── END
  document.getElementById('play-again-btn').onclick = () => {
    cleanupPeer();
    showScreen('home');
  };

  // ── BUILDER
  document.getElementById('builder-back').onclick = () => showScreen('home');
  document.getElementById('new-quiz-btn').onclick = newCustomQuiz;

  // ── EDIT QUIZ
  document.getElementById('edit-quiz-back').onclick = showBuilderScreen;
  document.getElementById('add-question-btn').onclick = addQuestion;
  document.getElementById('save-quiz-btn').onclick = saveQuiz;
});

function pickEmoji(e) {
  state.myEmoji = e;
  document.querySelectorAll('.emoji-opt').forEach(btn => {
    btn.classList.toggle('selected', btn.textContent === e);
  });
}
