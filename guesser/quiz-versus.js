'use strict';

/**
 * quiz-versus.js — 対抗早押しクイズ UI・文字送り・効果音制御
 */

(function () {
  const LS_MUTE_KEY = 'genshin-quiz-versus-muted';
  const LS_NAME_KEY = 'genshin-quiz-versus-name';
  const LS_SESSION_PREFIX = 'genshin-quiz-versus-session-';

  let currentSnap = null;
  let typewriterRaf = null;
  let lastActionSeenId = 0;
  let isMuted = localStorage.getItem(LS_MUTE_KEY) === '1';

  // -------------------------------------------------------------------------
  // 効果音 (Web Audio API — 外部ファイル不要)
  // -------------------------------------------------------------------------
  const QuizSFX = {
    ctx: null,
    getCtx() {
      if (isMuted) return null;
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) this.ctx = new AC();
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    },
    tone(freq, startOffset, duration, type = 'sine', gainVal = 0.14) {
      const ctx = this.getCtx();
      if (!ctx) return;
      const now = ctx.currentTime + startOffset;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(gainVal, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + duration);
    },
    playQuestion() {
      this.tone(523.25, 0, 0.09, 'triangle', 0.12);
      this.tone(659.25, 0.08, 0.14, 'triangle', 0.14);
    },
    playBuzz() {
      this.tone(987.77, 0, 0.07, 'square', 0.11);
      this.tone(1318.51, 0.05, 0.2, 'square', 0.12);
    },
    playReady() {
      this.tone(783.99, 0, 0.08, 'sine', 0.11);
    },
    playCorrect() {
      this.tone(659.25, 0, 0.11, 'sine', 0.15);
      this.tone(523.25, 0.1, 0.11, 'sine', 0.15);
      this.tone(1046.5, 0.2, 0.28, 'sine', 0.17);
    },
    playWrong() {
      this.tone(185, 0, 0.14, 'sawtooth', 0.1);
      this.tone(146.83, 0.14, 0.24, 'sawtooth', 0.1);
    },
    playWin() {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
        this.tone(f, i * 0.09, 0.3, 'triangle', 0.15);
      });
    },
  };

  // -------------------------------------------------------------------------
  // 初期化 & モード切替
  // -------------------------------------------------------------------------
  document.addEventListener('DOMContentLoaded', () => {
    initQuizVersus();
  });

  function initQuizVersus() {
    if (!window.QuizMultiplayer) return;

    window.QuizMultiplayer.init({
      onRoomState: handleRoomState,
      onTimer: handleTimerUpdate,
      onPhaseChanged: handlePhaseChanged,
      onStamp: () => renderStamps(),
      onDisconnect: () => {
        showNotice('ホストとの接続が切断されました。', 'error');
      },
      onError: err => {
        showNotice(err.message || '通信エラーが発生しました。', 'error');
      },
    });

    bindVersusEvents();
    syncMuteButtons();

    const savedName = localStorage.getItem(LS_NAME_KEY);
    if (savedName) {
      const nInput = document.getElementById('qvPlayerNameInput');
      if (nInput) nInput.value = savedName;
    }

    const params = new URLSearchParams(location.search);
    const roomParam = params.get('room');
    if (roomParam || params.get('mode') === 'versus') {
      switchTopMode('versus');
      if (roomParam) {
        const codeEl = document.getElementById('qvJoinCodeInput');
        if (codeEl) codeEl.value = roomParam.trim().toUpperCase();
      }
    }

    window.addEventListener('beforeunload', () => {
      window.QuizMultiplayer.leaveRoom();
    });
  }

  function switchTopMode(mode) {
    const isVersus = mode === 'versus';
    document.querySelectorAll('[data-topmode]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.topmode === mode);
    });

    const soloCards = ['quizSetupCard', 'quizPlayCard', 'quizResultCard'];
    soloCards.forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      if (isVersus) {
        el.dataset.prevHidden = el.classList.contains('hidden') ? '1' : '0';
        el.classList.add('hidden');
      } else {
        if (id === 'quizSetupCard' && !el.dataset.prevHidden) {
          el.classList.remove('hidden');
        } else if (el.dataset.prevHidden === '0') {
          el.classList.remove('hidden');
        }
      }
    });

    document.getElementById('quizVersusRoot')?.classList.toggle('hidden', !isVersus);
  }

  function bindVersusEvents() {
    document.querySelectorAll('[data-topmode]').forEach(btn => {
      btn.addEventListener('click', () => switchTopMode(btn.dataset.topmode));
    });

    document.getElementById('qvCreateRoomBtn')?.addEventListener('click', handleCreateRoom);
    document.getElementById('qvJoinRoomBtn')?.addEventListener('click', handleJoinRoom);
    document.getElementById('qvJoinCodeInput')?.addEventListener('keydown', e => {
      if (e.key === 'Enter') handleJoinRoom();
    });

    document.getElementById('qvCopyCodeBtn')?.addEventListener('click', () => {
      if (!currentSnap) return;
      navigator.clipboard.writeText(currentSnap.roomCode).then(() => flashBtn('qvCopyCodeBtn', 'コピー完了！'));
    });

    document.getElementById('qvCopyInviteBtn')?.addEventListener('click', () => {
      if (!currentSnap) return;
      const url = new URL(window.location.href);
      url.search = '';
      url.searchParams.set('room', currentSnap.roomCode);
      navigator.clipboard.writeText(url.toString()).then(() => flashBtn('qvCopyInviteBtn', 'リンクコピー完了！'));
    });

    document.getElementById('qvLeaveRoomBtn')?.addEventListener('click', () => {
      if (!confirm('ルームから退出しますか？')) return;
      window.QuizMultiplayer.leaveRoom();
      currentSnap = null;
      showVersusScreen('entry');
    });

    document.querySelectorAll('.qv-mute-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        isMuted = !isMuted;
        localStorage.setItem(LS_MUTE_KEY, isMuted ? '1' : '0');
        syncMuteButtons();
      });
    });

    document.getElementById('qvSelfRenameBtn')?.addEventListener('click', async () => {
      const val = document.getElementById('qvSelfNameInput')?.value.trim();
      if (!val) return;
      localStorage.setItem(LS_NAME_KEY, val);
      try {
        await window.QuizMultiplayer.renamePlayer(val);
        flashBtn('qvSelfRenameBtn', '変更しました');
      } catch (e) {
        showNotice(e.message, 'error');
      }
    });

    const ruleIds = ['qvRuleTeamCount', 'qvRuleKind', 'qvRuleQuestionCount', 'qvRuleDisplayMode', 'qvRuleHideQuestion', 'qvRulePenalty'];
    ruleIds.forEach(id => {
      document.getElementById(id)?.addEventListener('change', pushHostRules);
    });

    document.getElementById('qvShuffleBtn')?.addEventListener('click', async () => {
      try {
        await window.QuizMultiplayer.shuffleTeams();
      } catch (e) {
        showNotice(e.message, 'error');
      }
    });

    document.getElementById('qvStartGameBtn')?.addEventListener('click', async () => {
      try {
        await pushHostRules();
        await window.QuizMultiplayer.startGame();
      } catch (e) {
        showNotice(e.message, 'error');
      }
    });

    document.getElementById('qvBuzzBtn')?.addEventListener('click', triggerBuzz);
    document.getElementById('qvReadyBtn')?.addEventListener('click', async () => {
      try {
        await window.QuizMultiplayer.confirmAnswerReady();
      } catch (e) {
        showNotice(e.message, 'error');
      }
    });
    document.getElementById('qvNextRoundBtn')?.addEventListener('click', async () => {
      try {
        await window.QuizMultiplayer.advanceAfterResult();
      } catch (e) {
        showNotice(e.message, 'error');
      }
    });

    document.addEventListener('keydown', e => {
      if (!currentSnap || currentSnap.status !== 'playing') return;
      if (document.getElementById('quizVersusRoot')?.classList.contains('hidden')) return;
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;

      if (e.code === 'Space' && currentSnap.phase === 'buzzing') {
        e.preventDefault();
        triggerBuzz();
      } else if (e.code === 'Enter' && currentSnap.phase === 'answering_ready' && currentSnap.self?.isBuzzing) {
        e.preventDefault();
        window.QuizMultiplayer.confirmAnswerReady().catch(() => {});
      }
    });

    document.querySelectorAll('[data-qvstamp]').forEach(btn => {
      btn.addEventListener('click', () => {
        window.QuizMultiplayer.sendStamp(btn.dataset.qvstamp).catch(() => {});
      });
    });

    document.getElementById('qvBackLobbyBtn')?.addEventListener('click', async () => {
      try {
        await window.QuizMultiplayer.returnToLobby();
      } catch (e) {
        showNotice(e.message, 'error');
      }
    });
    document.getElementById('qvCopyResultBtn')?.addEventListener('click', () => {
      navigator.clipboard.writeText(buildShareText()).then(() => flashBtn('qvCopyResultBtn', 'コピーしました！'));
    });
    document.getElementById('qvShareResultBtn')?.addEventListener('click', () => {
      window.open(`https://twitter.com/intent/tweet?text=${encodeURIComponent(buildShareText())}`, '_blank', 'noopener,noreferrer');
    });
  }

  // -------------------------------------------------------------------------
  // 問題生成・判定コールバック（ホスト側で使用）
  // -------------------------------------------------------------------------
  function getVarietyList() {
    if (typeof window.getQuizVarietyQuestions === 'function') {
      const list = window.getQuizVarietyQuestions();
      if (Array.isArray(list) && list.length > 0) return list;
    }
    try {
      const cached = localStorage.getItem('genshin-guesser-variety-quiz-v1');
      return cached ? JSON.parse(cached) : [];
    } catch (e) {
      return [];
    }
  }

  function shuffle(arr) {
    const c = [...arr];
    for (let i = c.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [c[i], c[j]] = [c[j], c[i]];
    }
    return c;
  }

  function generateQuestionForRoom(rules, usedKeys) {
    const varietyList = getVarietyList();
    let kind = rules.kind;

    if (kind === 'all') {
      if (varietyList.length > 0 && Math.random() < 0.5) kind = 'variety';
      else kind = 'data_mix';
    }
    if (kind === 'variety' && varietyList.length === 0) {
      kind = 'data_mix';
    }

    if (kind === 'variety') {
      let candidates = varietyList.filter(v => !usedKeys.has(`v:${v.id || v.question}`));
      if (candidates.length === 0) candidates = varietyList;
      const v = candidates[Math.floor(Math.random() * candidates.length)];
      const dummies = (v.dummyChoices || []).filter(Boolean).slice(0, 3);
      return {
        uniqueKey: `v:${v.id || v.question}`,
        kind: 'variety',
        question: v.question,
        answer: v.answer,
        acceptAnswers: v.acceptAnswers || [],
        choices: shuffle([v.answer, ...dummies]),
        choiceDetails: [],
        hintIcons: [],
        explanation: v.explanation || `正解は「${v.answer}」です。`,
      };
    }

    const genreMap = {
      data_mix: 'mix',
      data_char: 'character',
      data_weapon: 'weapon',
    };
    const dataGenre = genreMap[kind] || 'mix';

    for (let i = 0; i < 15; i++) {
      const q = window.GenshinQuizEngine.generateDataQuestion(dataGenre, Math.random, '../files');
      if (!q) continue;
      const key = `d:${q.subType}:${q.answer}:${q.attrKey || ''}`;
      if (!usedKeys.has(key) || i === 14) {
        q.uniqueKey = key;
        return q;
      }
    }
    return null;
  }

  function checkAnswerForRoom(q, userInput) {
    return window.GenshinQuizEngine.checkQuizAnswer(q, userInput, 'easy');
  }

  // -------------------------------------------------------------------------
  // ルーム作成・参加
  // -------------------------------------------------------------------------
  async function handleCreateRoom() {
    const btn = document.getElementById('qvCreateRoomBtn');
    const name = document.getElementById('qvPlayerNameInput')?.value.trim() || 'プレイヤー1';
    localStorage.setItem(LS_NAME_KEY, name);
    clearNotice();
    if (btn) btn.disabled = true;

    try {
      const res = await window.QuizMultiplayer.createRoom({
        hostName: name,
        rules: {},
        questionGenerator: generateQuestionForRoom,
        answerChecker: checkAnswerForRoom,
      });
      saveSessionKey(res.roomCode, res.playerKey);
      showVersusScreen('lobby');
    } catch (e) {
      showNotice(e.message, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function handleJoinRoom() {
    const btn = document.getElementById('qvJoinRoomBtn');
    const name = document.getElementById('qvPlayerNameInput')?.value.trim() || 'プレイヤー';
    const code = (document.getElementById('qvJoinCodeInput')?.value || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(code)) {
      showNotice('6桁の英数字ルームコードを入力してください。', 'error');
      return;
    }
    localStorage.setItem(LS_NAME_KEY, name);
    clearNotice();
    if (btn) btn.disabled = true;

    try {
      const storedKey = sessionStorage.getItem(LS_SESSION_PREFIX + code) || undefined;
      const res = await window.QuizMultiplayer.joinRoom({ code, playerName: name, playerKey: storedKey });
      saveSessionKey(res.roomCode, res.playerKey);
      showVersusScreen('lobby');
    } catch (e) {
      sessionStorage.removeItem(LS_SESSION_PREFIX + code);
      showNotice(e.message, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function pushHostRules() {
    if (!currentSnap || !currentSnap.self?.isHost) return;
    const teamCount = Number(document.getElementById('qvRuleTeamCount')?.value || 2);
    const kind = document.getElementById('qvRuleKind')?.value || 'all';
    const qInput = document.getElementById('qvRuleQuestionCount');
    const questionCount = Math.max(1, Math.min(100, Math.round(Number(qInput?.value || 10))));
    if (qInput) qInput.value = String(questionCount);

    const displayMode = document.getElementById('qvRuleDisplayMode')?.value || 'typewriter';
    const hideQuestionOnBuzz = document.getElementById('qvRuleHideQuestion')?.value === 'hide';
    const pInput = document.getElementById('qvRulePenalty');
    const missPenalty = Math.max(0, Math.min(100, Number(pInput?.value || 0) || 0));
    if (pInput) pInput.value = String(missPenalty);

    try {
      await window.QuizMultiplayer.updateRules({
        teamCount,
        kind,
        questionCount,
        displayMode,
        hideQuestionOnBuzz,
        missPenalty,
      });
    } catch (e) {
      showNotice(e.message, 'error');
    }
  }

  async function triggerBuzz() {
    if (!currentSnap || currentSnap.phase !== 'buzzing') return;
    const btn = document.getElementById('qvBuzzBtn');
    if (btn && btn.disabled) return;
    try {
      await window.QuizMultiplayer.buzz();
    } catch (e) {
      showNotice(e.message, 'error');
    }
  }

  // -------------------------------------------------------------------------
  // 状態受信 & 画面レンダリング
  // -------------------------------------------------------------------------
  function handleRoomState(snap) {
    if (!snap) return;
    currentSnap = snap;
    clearNotice();

    if (snap.lastAction && snap.lastAction.id > lastActionSeenId) {
      lastActionSeenId = snap.lastAction.id;
      playSfxForAction(snap.lastAction);
    }

    if (snap.status === 'lobby') {
      stopTypewriter();
      showVersusScreen('lobby');
      renderLobby(snap);
    } else if (snap.status === 'playing') {
      showVersusScreen('play');
      renderPlay(snap);
    } else if (snap.status === 'finished') {
      stopTypewriter();
      showVersusScreen('result');
      renderResult(snap);
    }
    renderStamps(snap);
  }

  function handlePhaseChanged(payload) {
    if (!payload) return;
    if (payload.phase === 'round_started' || payload.phase === 'sudden_death_started') {
      QuizSFX.playQuestion();
    }
  }

  function playSfxForAction(action) {
    if (!action || !action.type) return;
    if (action.type === 'game_started' || action.type === 'round_started' || action.type === 'sudden_death_started') {
      QuizSFX.playQuestion();
    } else if (action.type === 'player_buzzed') {
      QuizSFX.playBuzz();
    } else if (action.type === 'answer_choices_opened') {
      QuizSFX.playReady();
    } else if (action.type === 'player_wrong' || action.type === 'answer_timeout') {
      QuizSFX.playWrong();
    } else if (action.type === 'round_ended') {
      if (action.reason === 'correct') QuizSFX.playCorrect();
      else QuizSFX.playWrong();
    } else if (action.type === 'game_ended') {
      QuizSFX.playWin();
    }
  }

  function handleTimerUpdate(payload) {
    if (!currentSnap || currentSnap.status !== 'playing') return;
    currentSnap.remainingSeconds = payload.remainingSeconds;
    const el = document.getElementById('qvTimerText');
    if (el) el.textContent = `残り ${payload.remainingSeconds} 秒`;
  }

  function showVersusScreen(name) {
    document.getElementById('qvEntryCard')?.classList.toggle('hidden', name !== 'entry');
    document.getElementById('qvLobbyCard')?.classList.toggle('hidden', name !== 'lobby');
    document.getElementById('qvPlayCard')?.classList.toggle('hidden', name !== 'play');
    document.getElementById('qvResultCard')?.classList.toggle('hidden', name !== 'result');
  }

  // -------------------------------------------------------------------------
  // ロビー描画
  // -------------------------------------------------------------------------
  function renderLobby(snap) {
    const isHost = !!snap.self?.isHost;
    const codeEl = document.getElementById('qvRoomCodeDisplay');
    if (codeEl) codeEl.textContent = snap.roomCode;

    const selfInput = document.getElementById('qvSelfNameInput');
    if (selfInput && document.activeElement !== selfInput && snap.self) {
      selfInput.value = snap.self.name;
    }

    const ruleFields = [
      ['qvRuleTeamCount', String(snap.rules.teamCount)],
      ['qvRuleKind', snap.rules.kind],
      ['qvRuleQuestionCount', String(snap.rules.questionCount)],
      ['qvRuleDisplayMode', snap.rules.displayMode],
      ['qvRuleHideQuestion', snap.rules.hideQuestionOnBuzz ? 'hide' : 'show'],
      ['qvRulePenalty', String(snap.rules.missPenalty)],
    ];
    ruleFields.forEach(([id, val]) => {
      const el = document.getElementById(id);
      if (!el) return;
      if (document.activeElement !== el) el.value = val;
      el.disabled = !isHost;
    });

    document.getElementById('qvShuffleBtn')?.classList.toggle('hidden', !isHost);
    document.getElementById('qvStartGameBtn')?.classList.toggle('hidden', !isHost);
    document.getElementById('qvGuestWaitHint')?.classList.toggle('hidden', isHost);

    const grid = document.getElementById('qvTeamsGrid');
    if (grid) {
      grid.innerHTML = '';
      snap.teams.forEach(team => {
        const members = snap.players.filter(p => p.teamIndex === team.index);
        const isMyTeam = snap.self?.teamIndex === team.index;
        const canRenameTeam = isHost || isMyTeam;

        const card = document.createElement('div');
        card.className = `qv-team-card ${isMyTeam ? 'is-mine' : ''}`;
        card.style.borderColor = team.color.hex;
        card.style.background = team.color.bg;

        const header = document.createElement('div');
        header.className = 'qv-team-header';

        const dot = document.createElement('span');
        dot.className = 'qv-team-dot';
        dot.style.background = team.color.hex;
        header.appendChild(dot);

        if (canRenameTeam) {
          const nameInput = document.createElement('input');
          nameInput.type = 'text';
          nameInput.className = 'qv-team-name-input';
          nameInput.value = team.name;
          nameInput.maxLength = 16;

          const saveBtn = document.createElement('button');
          saveBtn.type = 'button';
          saveBtn.className = 'icon-btn qv-mini-btn';
          saveBtn.textContent = '名称変更';
          saveBtn.onclick = () => {
            window.QuizMultiplayer.renameTeam(team.index, nameInput.value).catch(e => showNotice(e.message, 'error'));
          };
          header.append(nameInput, saveBtn);
        } else {
          const title = document.createElement('strong');
          title.textContent = team.name;
          header.appendChild(title);
        }

        const memberList = document.createElement('div');
        memberList.className = 'qv-member-list';
        if (members.length === 0) {
          const empty = document.createElement('span');
          empty.className = 'qv-empty-seat';
          empty.textContent = 'メンバーなし（最低1人必要）';
          memberList.appendChild(empty);
        } else {
          members.forEach(m => {
            const chip = document.createElement('span');
            chip.className = `qv-member-chip ${m.isSelf ? 'self' : ''}`;
            chip.textContent = `${m.isHost ? '👑 ' : ''}${m.name}${m.isSelf ? ' (あなた)' : ''}`;
            memberList.appendChild(chip);
          });
        }

        const joinBtn = document.createElement('button');
        joinBtn.type = 'button';
        joinBtn.className = 'icon-btn qv-join-team-btn';
        joinBtn.textContent = isMyTeam ? '✔ 参加中' : 'このチームへ入る';
        joinBtn.disabled = isMyTeam;
        joinBtn.onclick = () => {
          window.QuizMultiplayer.moveTeam(team.index).catch(e => showNotice(e.message, 'error'));
        };

        card.append(header, memberList, joinBtn);
        grid.appendChild(card);
      });

      const specs = snap.players.filter(p => p.teamIndex === -1);
      const isSpec = snap.self?.teamIndex === -1;
      const specCard = document.createElement('div');
      specCard.className = `qv-team-card qv-spectator-card ${isSpec ? 'is-mine' : ''}`;
      specCard.innerHTML = `<div class="qv-team-header"><strong>👀 観戦（進行専用も可）</strong></div>`;

      const specList = document.createElement('div');
      specList.className = 'qv-member-list';
      if (specs.length === 0) {
        specList.innerHTML = `<span class="qv-empty-seat">観戦者なし</span>`;
      } else {
        specs.forEach(m => {
          const chip = document.createElement('span');
          chip.className = `qv-member-chip ${m.isSelf ? 'self' : ''}`;
          chip.textContent = `${m.isHost ? '👑 ' : ''}${m.name}${m.isSelf ? ' (あなた)' : ''}`;
          specList.appendChild(chip);
        });
      }

      const specBtn = document.createElement('button');
      specBtn.type = 'button';
      specBtn.className = 'icon-btn qv-join-team-btn';
      specBtn.textContent = isSpec ? '✔ 観戦中' : '観戦に回る';
      specBtn.disabled = isSpec;
      specBtn.onclick = () => {
        window.QuizMultiplayer.moveTeam(-1).catch(e => showNotice(e.message, 'error'));
      };
      specCard.append(specList, specBtn);
      grid.appendChild(specCard);
    }

    const startBtn = document.getElementById('qvStartGameBtn');
    if (startBtn && isHost) {
      const allReady = snap.teams.every(t => t.memberCount >= 1);
      startBtn.disabled = !allReady;
      startBtn.textContent = allReady ? '🎮 早押しクイズ開始！' : '全チームに1人以上必要です';
    }
  }

  // -------------------------------------------------------------------------
  // プレイ画面描画
  // -------------------------------------------------------------------------
  function renderPlay(snap) {
    const roundLabel = snap.isSuddenDeath
      ? `🔥 サドンデス 第${snap.roundNumber - snap.rules.questionCount}問`
      : `第 ${snap.roundNumber} / ${snap.rules.questionCount} 問`;
    const roundBadge = document.getElementById('qvRoundBadge');
    if (roundBadge) roundBadge.textContent = roundLabel;

    const phaseLabels = {
      buzzing: '早押し受付中',
      answering_ready: '解答準備（3秒）',
      answering_choices: '解答中（7秒）',
      round_result: '解答発表',
    };
    const phaseBadge = document.getElementById('qvPhaseBadge');
    if (phaseBadge) phaseBadge.textContent = phaseLabels[snap.phase] || '';
    const timerText = document.getElementById('qvTimerText');
    if (timerText) timerText.textContent = `残り ${snap.remainingSeconds ?? 0} 秒`;

    const board = document.getElementById('qvScoreboard');
    if (board) {
      board.innerHTML = '';
      snap.teams.forEach(t => {
        const isLocked = snap.lockedTeamIndex === t.index;
        const isBuzzing = snap.buzzTeamIndex === t.index;
        const isOutSudden = snap.isSuddenDeath && !snap.suddenDeathTeamIndices.includes(t.index);
        const isMine = snap.self?.teamIndex === t.index;

        const pill = document.createElement('div');
        pill.className = `qv-score-pill ${isMine ? 'mine' : ''} ${isBuzzing ? 'buzzing' : ''} ${isLocked ? 'locked' : ''} ${isOutSudden ? 'out' : ''}`;
        pill.style.borderColor = t.color.hex;
        pill.style.background = t.color.bg;

        let badge = '';
        if (isBuzzing) badge = ' ⚡';
        else if (isLocked) badge = ' ❌お手付き';
        else if (isOutSudden) badge = ' (観戦)';

        pill.innerHTML = `<span class="qv-score-team">${escapeHtml(t.name)}${badge}</span><strong class="qv-score-val">${t.score} pt</strong>`;
        board.appendChild(pill);
      });
    }

    const iconsRow = document.getElementById('qvIconsRow');
    if (iconsRow) {
      iconsRow.innerHTML = '';
      if (snap.question?.hintIcons?.length) {
        snap.question.hintIcons.forEach(ic => {
          const chip = document.createElement('div');
          chip.className = 'quiz-hint-chip';
          const img = document.createElement('img');
          img.src = ic.url;
          img.alt = ic.label;
          img.onerror = () => chip.remove();
          const sp = document.createElement('span');
          sp.textContent = ic.label;
          chip.append(img, sp);
          iconsRow.appendChild(chip);
        });
        iconsRow.classList.remove('hidden');
      } else {
        iconsRow.classList.add('hidden');
      }
    }

    const qTextEl = document.getElementById('qvQuestionText');
    if (qTextEl) {
      if (snap.phase === 'round_result' && snap.roundResult) {
        stopTypewriter();
        qTextEl.textContent = snap.roundResult.question;
      } else if (snap.question?.hiddenByRule) {
        stopTypewriter();
        qTextEl.textContent = '🙈 早押し解答中のため問題文は非表示です';
      } else if (snap.question) {
        if (snap.rules.displayMode === 'typewriter') {
          if (snap.phase === 'buzzing') {
            startTypewriter(snap);
          } else {
            stopTypewriter();
            qTextEl.textContent = snap.question.question.slice(0, snap.question.revealBaseCount);
          }
        } else {
          stopTypewriter();
          qTextEl.textContent = snap.question.question;
        }
      }
    }

    const buzzArea = document.getElementById('qvBuzzArea');
    const readyArea = document.getElementById('qvReadyArea');
    const choicesArea = document.getElementById('qvChoicesArea');
    const statusMsg = document.getElementById('qvWaitStatusMsg');
    const resultBox = document.getElementById('qvRoundResultBox');
    const nextBtn = document.getElementById('qvNextRoundBtn');

    buzzArea?.classList.add('hidden');
    readyArea?.classList.add('hidden');
    choicesArea?.classList.add('hidden');
    statusMsg?.classList.add('hidden');
    resultBox?.classList.add('hidden');
    nextBtn?.classList.add('hidden');

    if (snap.phase !== 'answering_choices') {
      const cg = document.getElementById('qvChoicesGrid');
      if (cg) {
        cg.innerHTML = '';
        cg.dataset.renderedTag = '';
      }
    }

    const myTeam = snap.self?.teamIndex ?? -1;
    const isSpectator = myTeam < 0;
    const isSuddenExcluded = snap.isSuddenDeath && !snap.suddenDeathTeamIndices.includes(myTeam);
    const isMyTeamLocked = snap.lockedTeamIndex === myTeam;
    const isMyBuzz = !!snap.self?.isBuzzing;

    if (snap.phase === 'buzzing') {
      buzzArea?.classList.remove('hidden');
      const buzzBtn = document.getElementById('qvBuzzBtn');
      const buzzHint = document.getElementById('qvBuzzHint');
      const missPrefix = (snap.lastAction?.type === 'player_wrong' || snap.lastAction?.type === 'answer_timeout')
        ? `❌ ${snap.lastAction.playerName} が不正解！ `
        : '';

      if (buzzBtn && buzzHint) {
        if (isSpectator) {
          buzzBtn.disabled = true;
          buzzHint.textContent = `${missPrefix}👀 観戦中のため早押しできません。`;
        } else if (isSuddenExcluded) {
          buzzBtn.disabled = true;
          buzzHint.textContent = `${missPrefix}🔥 同点チーム同士のサドンデス決戦中です。`;
        } else if (isMyTeamLocked) {
          buzzBtn.disabled = true;
          buzzHint.textContent = `${missPrefix}あなたのチームはお手付き中です（別チームが誤答すると解除されます）。`;
        } else {
          buzzBtn.disabled = false;
          buzzHint.textContent = `${missPrefix}💡 分かったらボタンまたは Space キーで早押し！`;
        }
      }
    } else if (snap.phase === 'answering_ready') {
      if (isMyBuzz) {
        readyArea?.classList.remove('hidden');
        const rc = document.getElementById('qvReadyCountText');
        if (rc) rc.textContent = `${snap.remainingSeconds}秒後に自動で選択肢が表示されます`;
      } else if (statusMsg) {
        statusMsg.classList.remove('hidden');
        const bTeam = snap.teams[snap.buzzTeamIndex]?.name || '';
        statusMsg.textContent = `⚡ ${snap.buzzPlayerName}（${bTeam}）が早押ししました！解答準備中…`;
      }
    } else if (snap.phase === 'answering_choices') {
      if (isMyBuzz) {
        choicesArea?.classList.remove('hidden');
        renderChoiceButtons(snap);
      } else if (statusMsg) {
        statusMsg.classList.remove('hidden');
        const bTeam = snap.teams[snap.buzzTeamIndex]?.name || '';
        statusMsg.textContent = `💭 ${snap.buzzPlayerName}（${bTeam}）が解答中…（選んだ選択肢は他チームには見えません）`;
      }
    } else if (snap.phase === 'round_result' && snap.roundResult && resultBox) {
      const rr = snap.roundResult;
      resultBox.classList.remove('hidden');
      const isWin = rr.reason === 'correct';
      resultBox.className = `quiz-feedback ${isWin ? 'correct' : 'wrong'}`;

      const timeStr = (isWin && rr.buzzTimeSec !== null && rr.buzzTimeSec !== undefined)
        ? `⚡ 早押しタイム: ${Number(rr.buzzTimeSec).toFixed(2)}秒`
        : '';

      const head = isWin
        ? `⭕ ${rr.winnerName}（${rr.winnerTeamName}）が正解！`
        : (rr.reason === 'budget_exhausted' ? '⌛ 制限時間終了！誰も正解できませんでした。' : '⏰ 時間切れ！誰も早押ししませんでした。');

      resultBox.innerHTML = `<strong>${escapeHtml(head)}</strong><br>
        正解：<b>${escapeHtml(rr.answer)}</b><br>
        ${escapeHtml(rr.explanation)}${timeStr ? `<br><span>${escapeHtml(timeStr)}</span>` : ''}`;

      if (snap.self?.isHost) {
        nextBtn?.classList.remove('hidden');
      }
    }
  }

  function renderChoiceButtons(snap) {
    const grid = document.getElementById('qvChoicesGrid');
    if (!grid) return;
    const tag = `${snap.roundNumber}-${snap.lastAction?.id || ''}`;
    if (grid.dataset.renderedTag === tag && grid.children.length > 0) return;
    grid.dataset.renderedTag = tag;
    grid.innerHTML = '';

    const items = (snap.question?.choiceDetails?.length)
      ? snap.question.choiceDetails
      : (snap.question?.choices || []).map(c => ({ label: c, iconUrl: '' }));

    items.forEach(c => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'quiz-choice-btn';
      if (c.iconUrl) {
        btn.classList.add('has-icon');
        const img = document.createElement('img');
        img.src = c.iconUrl;
        img.alt = c.label;
        img.className = 'quiz-choice-icon';
        img.onerror = () => { img.remove(); btn.classList.remove('has-icon'); };
        btn.appendChild(img);
      }
      const sp = document.createElement('span');
      sp.textContent = c.label;
      btn.appendChild(sp);

      btn.onclick = async () => {
        grid.querySelectorAll('button').forEach(b => { b.disabled = true; });
        try {
          await window.QuizMultiplayer.submitAnswer(c.label);
        } catch (e) {
          showNotice(e.message, 'error');
        }
      };
      grid.appendChild(btn);
    });
  }

  // -------------------------------------------------------------------------
  // 文字送りアニメーション
  // -------------------------------------------------------------------------
  function startTypewriter(snap) {
    stopTypewriter();
    const qTextEl = document.getElementById('qvQuestionText');
    if (!qTextEl || !snap.question) return;

    const fullText = snap.question.question || '';
    const baseCount = snap.question.revealBaseCount || 1;
    const speed = snap.question.revealCharsPerSec || 9;
    const serverElapsedMs = snap.question.revealElapsedMs || 0;
    const clientStart = performance.now();

    const step = () => {
      const localElapsedMs = performance.now() - clientStart;
      const totalElapsedSec = (serverElapsedMs + localElapsedMs) / 1000;
      const count = Math.min(fullText.length, Math.max(1, baseCount + Math.floor(totalElapsedSec * speed)));
      qTextEl.textContent = fullText.slice(0, count);
      if (count < fullText.length) {
        typewriterRaf = requestAnimationFrame(step);
      } else {
        typewriterRaf = null;
      }
    };
    step();
  }

  function stopTypewriter() {
    if (typewriterRaf) {
      cancelAnimationFrame(typewriterRaf);
      typewriterRaf = null;
    }
  }

  // -------------------------------------------------------------------------
  // 最終リザルト描画
  // -------------------------------------------------------------------------
  function renderResult(snap) {
    const winTeam = snap.teams.find(t => t.index === snap.winnerTeamIndex);
    const titleEl = document.getElementById('qvFinalWinnerTitle');
    if (titleEl) {
      titleEl.textContent = winTeam ? `🏆 優勝：${winTeam.name}（${winTeam.score} pt）` : '🏁 試合終了';
      if (winTeam) titleEl.style.color = winTeam.color.hex;
    }

    const sortedTeams = [...snap.teams].sort((a, b) => b.score - a.score || a.index - b.index);
    const rankBox = document.getElementById('qvFinalStandings');
    if (rankBox) {
      rankBox.innerHTML = '';
      sortedTeams.forEach((team, idx) => {
        const members = snap.players
          .filter(p => p.teamIndex === team.index)
          .sort((a, b) => b.score - a.score || b.correctCount - a.correctCount);

        const card = document.createElement('div');
        card.className = 'qv-result-team-card';
        card.style.borderLeft = `5px solid ${team.color.hex}`;

        const head = document.createElement('div');
        head.className = 'qv-result-team-head';
        head.innerHTML = `<span>${idx === 0 ? '👑' : `${idx + 1}位`} <strong>${escapeHtml(team.name)}</strong></span>
          <strong>${team.score} pt</strong>`;

        const mList = document.createElement('div');
        mList.className = 'qv-result-members';
        members.forEach(m => {
          const row = document.createElement('div');
          row.className = 'qv-result-member-row';
          row.innerHTML = `<span>${escapeHtml(m.name)}${m.isSelf ? ' (あなた)' : ''}</span>
            <span><strong>${m.score} pt</strong>（⭕ ${m.correctCount}問 / ❌ ${m.missCount}回）</span>`;
          mList.appendChild(row);
        });

        card.append(head, mList);
        rankBox.appendChild(card);
      });
    }

    const histBox = document.getElementById('qvFinalHistory');
    if (histBox) {
      histBox.innerHTML = '';
      (snap.history || []).forEach(h => {
        const div = document.createElement('div');
        const ok = h.reason === 'correct';
        div.className = `quiz-history-item ${ok ? 'ok' : 'ng'}`;
        const tag = h.isSuddenDeath ? '[サドンデス] ' : '';
        const who = ok ? `⭕ ${h.winnerName}（${h.winnerTeamName}）` : '⏰ 正解者なし';
        const tStr = (ok && h.buzzTimeSec != null) ? ` / ⚡ ${Number(h.buzzTimeSec).toFixed(2)}秒` : '';
        div.innerHTML = `<b>Q${h.roundNumber}. ${tag}</b>${escapeHtml(h.question)}<br>
          <span>${escapeHtml(who)} / 正解: <b>${escapeHtml(h.answer)}</b>${escapeHtml(tStr)}</span>`;
        histBox.appendChild(div);
      });
    }

    const isHost = !!snap.self?.isHost;
    document.getElementById('qvBackLobbyBtn')?.classList.toggle('hidden', !isHost);
    document.getElementById('qvGuestResultWait')?.classList.toggle('hidden', isHost);
  }

  function renderStamps(snapArg) {
    const snap = snapArg || currentSnap;
    const timelines = document.querySelectorAll('.qv-stamp-timeline');
    if (!timelines.length || !snap) return;
    const recent = (snap.stamps || []).slice().reverse().slice(0, 12);
    timelines.forEach(timeline => {
      timeline.innerHTML = '';
      recent.forEach(st => {
        const item = document.createElement('div');
        item.className = 'stamp-timeline-item';
        item.textContent = `${st.playerName}（${st.teamName}）：${st.stamp}`;
        timeline.appendChild(item);
      });
    });
  }

  function buildShareText() {
    if (!currentSnap) return '';
    const sorted = [...currentSnap.teams].sort((a, b) => b.score - a.score);
    const lines = ['#GenshinGuesser 対抗早押しクイズ'];
    sorted.forEach((t, i) => {
      lines.push(`${i === 0 ? '👑' : `${i + 1}位`} ${t.name}: ${t.score}pt`);
    });
    lines.push('https://rakiku.github.io/Genshinguesser/guesser/quiz.html');
    return lines.join('\n');
  }

  // -------------------------------------------------------------------------
  // ユーティリティ
  // -------------------------------------------------------------------------
  function saveSessionKey(code, playerKey) {
    try { sessionStorage.setItem(LS_SESSION_PREFIX + code, playerKey); } catch (e) { /* noop */ }
  }

  function syncMuteButtons() {
    document.querySelectorAll('.qv-mute-btn').forEach(btn => {
      btn.textContent = isMuted ? '🔇 SE: OFF' : '🔊 SE: ON';
    });
  }

  function showNotice(msg, type = 'error') {
    const el = document.getElementById('qvNoticeBox');
    if (!el) return;
    el.textContent = msg;
    el.className = `qv-notice ${type}`;
    el.classList.remove('hidden');
  }

  function clearNotice() {
    document.getElementById('qvNoticeBox')?.classList.add('hidden');
  }

  function flashBtn(id, text) {
    const btn = document.getElementById(id);
    if (!btn) return;
    const orig = btn.dataset.orig || btn.textContent;
    btn.dataset.orig = orig;
    btn.textContent = text;
    setTimeout(() => { btn.textContent = orig; }, 1600);
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
})();
