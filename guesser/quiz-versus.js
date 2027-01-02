'use strict';

/**
 * quiz-versus.js — 対抗早押しクイズ UI・文字送り・メディア制御・効果音制御
 */

(function () {
  const LS_MUTE_KEY = 'genshin-quiz-versus-muted';
  const LS_STREAMER_KEY = 'genshin-quiz-versus-streamer';
  const LS_NAME_KEY = 'genshin-quiz-versus-name';
  const LS_SESSION_PREFIX = 'genshin-quiz-versus-session-';
  const LS_AUDIO_VOLUME_KEY = 'genshin-quiz-audio-volume';
  const LS_AUDIO_MUTED_KEY = 'genshin-quiz-audio-muted';
  const DEFAULT_AUDIO_VOLUME = 0.15;

  function getSavedAudioVolume() {
    try {
      const raw = localStorage.getItem(LS_AUDIO_VOLUME_KEY);
      if (raw === null) return DEFAULT_AUDIO_VOLUME;
      const num = Number(raw);
      if (!Number.isFinite(num)) return DEFAULT_AUDIO_VOLUME;
      return Math.min(1, Math.max(0, num));
    } catch (e) {
      return DEFAULT_AUDIO_VOLUME;
    }
  }

  function getSavedAudioMuted() {
    try {
      return localStorage.getItem(LS_AUDIO_MUTED_KEY) === '1';
    } catch (e) {
      return false;
    }
  }

  let currentSnap = null;
  let typewriterRaf = null;
  let lastActionSeenId = 0;
  let isMuted = localStorage.getItem(LS_MUTE_KEY) === '1';
  let isStreamerMode = localStorage.getItem(LS_STREAMER_KEY) === '1';
  let currentMediaKey = '';
  let bgmSyncedForRound = 0;
  let bgmEndedAutoTriggeredRound = 0;
  let inviteEpochParam = null;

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

  function isNamecardUrl(url) {
    return String(url || '').includes('Characters_Namecard');
  }

  function sanitizeLabelText(raw) {
    return String(raw || '')
      .replace(/\.(mp3|ogg|wav|m4a|flac|webm)$/i, '')
      .replace(/\s*\[[^\]]*\]?/g, '')
      .replace(/-360p$/i, '')
      .trim();
  }

  document.addEventListener('DOMContentLoaded', () => {
    initQuizVersus();
  });

  function initQuizVersus() {
    if (!window.QuizMultiplayer) return;

    window.QuizMultiplayer.setQuestionCallbacks(generateQuestionForRoom, checkAnswerForRoom);
    window.QuizMultiplayer.init({
      onRoomState: handleRoomState,
      onTimer: handleTimerUpdate,
      onPhaseChanged: handlePhaseChanged,
      onStamp: entry => appendStampAndRender(entry),
      onHostMigrated: ({ becameHost }) => {
        showNotice(
          becameHost ? '👑 あなたが新しいホストを引き継ぎました！' : '👑 ホストが交代しました。ゲームを続行します。',
          'info'
        );
      },
      onKicked: ({ reason, roomCode }) => {
        stopTypewriter();
        stopVersusMedia();
        if (roomCode) {
          try { sessionStorage.removeItem(LS_SESSION_PREFIX + roomCode); } catch (e) { /* noop */ }
        }
        currentSnap = null;
        showVersusScreen('entry');
        showNotice(reason || 'ホストによりルームから退出させられました。', 'error');
      },
      onDisconnect: () => {
        stopVersusMedia();
        showNotice('ホストとの接続が切断されました。', 'error');
      },
      onError: err => {
        showNotice(err.message || '通信エラーが発生しました。', 'error');
      },
    });

    bindVersusEvents();
    syncMuteButtons();
    syncStreamerUI();

    const savedName = localStorage.getItem(LS_NAME_KEY);
    if (savedName) {
      const nInput = document.getElementById('qvPlayerNameInput');
      if (nInput) nInput.value = savedName;
    }

    const params = new URLSearchParams(location.search);
    const roomParam = params.get('room');
    const eParam = params.get('e');
    if (eParam && Number(eParam) >= 1) inviteEpochParam = Number(eParam);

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
      if (currentSnap.epoch && currentSnap.epoch > 1) {
        url.searchParams.set('e', String(currentSnap.epoch));
      }
      navigator.clipboard.writeText(url.toString()).then(() => flashBtn('qvCopyInviteBtn', 'リンクコピー完了！'));
    });

    const handleLeave = async () => {
      if (!confirm('ルームから退出しますか？')) return;
      stopVersusMedia();
      await window.QuizMultiplayer.leaveRoom();
      currentSnap = null;
      showVersusScreen('entry');
    };
    document.getElementById('qvLeaveRoomBtn')?.addEventListener('click', handleLeave);
    document.getElementById('qvLeavePlayBtn')?.addEventListener('click', handleLeave);

    document.querySelectorAll('.qv-mute-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        isMuted = !isMuted;
        localStorage.setItem(LS_MUTE_KEY, isMuted ? '1' : '0');
        syncMuteButtons();
      });
    });

    document.querySelectorAll('.qv-streamer-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        isStreamerMode = !isStreamerMode;
        localStorage.setItem(LS_STREAMER_KEY, isStreamerMode ? '1' : '0');
        syncStreamerUI();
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

    const ruleIds = [
      'qvRuleTeamCount', 'qvRuleKind', 'qvRuleQuestionCount',
      'qvRuleDisplayMode', 'qvRuleMode', 'qvRuleHideQuestion', 'qvRulePenalty', 'qvRuleLifeLimit',
    ];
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

    document.getElementById('qvHostTransferPlayBtn')?.addEventListener('click', async () => {
      const sel = document.getElementById('qvHostTransferSelect');
      const targetId = sel?.value;
      if (!targetId) return;
      if (!confirm('選択したプレイヤーにホスト権限を譲りますか？')) return;
      try {
        await window.QuizMultiplayer.transferHost(targetId);
      } catch (e) {
        showNotice(e.message, 'error');
      }
    });

    const hostBar = document.getElementById('qvHostPlayBar');
    if (hostBar && !document.getElementById('qvHostKickPlayBtn')) {
      const kickBtn = document.createElement('button');
      kickBtn.type = 'button';
      kickBtn.id = 'qvHostKickPlayBtn';
      kickBtn.className = 'icon-btn qv-mini-btn qv-kick-chip-btn';
      kickBtn.textContent = '🚫 キック';
      kickBtn.onclick = async () => {
        const sel = document.getElementById('qvHostTransferSelect');
        const targetId = sel?.value;
        if (!targetId) return;
        const p = currentSnap?.players?.find(x => x.id === targetId);
        if (!confirm(`${p ? p.name : '選択したプレイヤー'} をルームからキックしますか？`)) return;
        try {
          await window.QuizMultiplayer.kickPlayer(targetId);
        } catch (e) {
          showNotice(e.message, 'error');
        }
      };
      hostBar.appendChild(kickBtn);
    }

    document.getElementById('qvBuzzBtn')?.addEventListener('click', triggerBuzz);
    document.getElementById('qvWaitStatusMsg')?.addEventListener('click', () => {
      if (currentSnap && canSendLateBuzz(currentSnap)) {
        triggerBuzz();
      }
    });

    document.getElementById('qvReadyBtn')?.addEventListener('click', async () => {
      try {
        await window.QuizMultiplayer.confirmAnswerReady();
      } catch (e) {
        showNotice(e.message, 'error');
      }
    });

    document.addEventListener('keydown', e => {
      if (!currentSnap || currentSnap.status !== 'playing') return;
      if (document.getElementById('quizVersusRoot')?.classList.contains('hidden')) return;
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;

      if (
        e.code === 'Space' &&
        currentSnap.phase !== 'preparing' &&
        !currentSnap.bgmWaiting &&
        (currentSnap.phase === 'buzzing' || canSendLateBuzz(currentSnap))
      ) {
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

  function canSendLateBuzz(snap) {
    if (!snap || snap.phase !== 'answering_ready') return false;
    const myTeam = snap.self?.teamIndex ?? -1;
    if (myTeam < 0) return false;
    if (snap.self?.isSpectator || snap.self?.isBuzzing) return false;
    if (snap.teams[myTeam]?.eliminated) return false;
    if (snap.lockedTeamIndex === myTeam) return false;
    if (snap.buzzTeamIndex === myTeam) return false;
    if (snap.isSuddenDeath && !snap.suddenDeathTeamIndices.includes(myTeam)) return false;
    const rec = snap.buzzRecordsByTeam?.[myTeam];
    if (rec && rec.buzzPhaseId === snap.buzzPhaseId) return false;
    return true;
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

  function getBgmList() {
    if (typeof window.getQuizBgmQuestions === 'function') {
      const list = window.getQuizBgmQuestions();
      if (Array.isArray(list) && list.length > 0) {
        return list.filter(item => item && item.answer && !/\[[^\]]*\]?/.test(item.answer));
      }
    }
    return getVarietyList().filter(v => Boolean(v && v.audioUrl && v.answer && !/\[[^\]]*\]?/.test(v.answer)));
  }

  function shuffle(arr) {
    const c = [...arr];
    for (let i = c.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [c[i], c[j]] = [c[j], c[i]];
    }
    return c;
  }

  function buildVarietyRoomQuestion(v, kindName, prefix) {
    if (typeof window.buildGenshinVarietyQuestion === 'function') {
      const built = window.buildGenshinVarietyQuestion(v, kindName);
      const cleanedChoices = Array.isArray(built.choices)
        ? built.choices.map(c => sanitizeLabelText(c)).filter(Boolean)
        : [];
      return {
        uniqueKey: `${prefix}:${v.id || v.question}`,
        kind: built.kind,
        question: built.question,
        answer: sanitizeLabelText(built.answer),
        showChoicesBeforeBuzz: Boolean(built.showChoicesBeforeBuzz),
        acceptAnswers: built.acceptAnswers || [],
        choices: cleanedChoices,
        choiceDetails: built.choiceDetails || [],
        hintIcons: built.hintIcons || [],
        media: built.media ? {
          imageUrl: built.media.imageUrl || '',
          audioUrl: built.media.audioUrl || '',
          videoUrl: built.media.videoUrl || '',
          isSilhouette: Boolean(built.media.isSilhouette),
        } : null,
        explanation: built.explanation,
      };
    }

    const dummies = (v.dummyChoices || [])
      .filter(Boolean)
      .map(d => sanitizeLabelText(d))
      .filter(Boolean)
      .slice(0, 3);
    const ans = sanitizeLabelText(v.answer);
    return {
      uniqueKey: `${prefix}:${v.id || v.question}`,
      kind: kindName,
      question: v.question,
      answer: ans,
      showChoicesBeforeBuzz: Boolean(v.showChoicesBeforeBuzz),
      acceptAnswers: v.acceptAnswers || [],
      choices: shuffle([ans, ...dummies]),
      choiceDetails: [],
      hintIcons: [],
      media: (v.imageUrl || v.audioUrl || v.videoUrl) ? {
        imageUrl: v.imageUrl || '',
        audioUrl: v.audioUrl || '',
        videoUrl: v.videoUrl || '',
        isSilhouette: Boolean(v.isSilhouette),
      } : null,
      explanation: v.explanation || `正解は「${ans}」です。`,
    };
  }

  function generateQuestionForRoom(rules, usedKeys) {
    const varietyList = getVarietyList();
    const bgmList = getBgmList();
    let kind = rules.kind;

    if (kind === 'all') {
      if (varietyList.length > 0 && Math.random() < 0.5) kind = 'variety';
      else kind = 'data_mix';
    }
    if (kind === 'variety' && varietyList.length === 0) {
      kind = 'data_mix';
    }

    if (kind === 'bgm') {
      if (bgmList.length === 0) return null;
      let candidates = bgmList.filter(v => !usedKeys.has(`bgm:${v.id || v.question}`));
      if (candidates.length === 0) candidates = bgmList;
      const v = candidates[Math.floor(Math.random() * candidates.length)];
      return buildVarietyRoomQuestion(v, 'bgm', 'bgm');
    }

    if (kind === 'variety') {
      let candidates = varietyList.filter(v => !usedKeys.has(`v:${v.id || v.question}`));
      if (candidates.length === 0) candidates = varietyList;
      const v = candidates[window.GenshinQuizEngine.pickIndex(candidates, rules.difficultyMode || 'normal')];
      return buildVarietyRoomQuestion(v, 'variety', 'v');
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
      const res = await window.QuizMultiplayer.joinRoom({
        code,
        playerName: name,
        playerKey: storedKey,
        epoch: inviteEpochParam,
      });
      inviteEpochParam = null;
      saveSessionKey(res.roomCode, res.playerKey);
      showVersusScreen('lobby');
    } catch (e) {
      sessionStorage.removeItem(LS_SESSION_PREFIX + code);
      if (inviteEpochParam) {
        inviteEpochParam = null;
        try {
          const res2 = await window.QuizMultiplayer.joinRoom({ code, playerName: name });
          saveSessionKey(res2.roomCode, res2.playerKey);
          showVersusScreen('lobby');
          return;
        } catch (e2) {
          showNotice(e2.message, 'error');
          return;
        }
      }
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

    const lInput = document.getElementById('qvRuleLifeLimit');
    const lifeLimit = Math.max(0, Math.min(20, Math.round(Number(lInput?.value || 0) || 0)));
    if (lInput) lInput.value = String(lifeLimit);

    try {
      await window.QuizMultiplayer.updateRules({
        teamCount,
        kind,
        questionCount,
        displayMode,
        hideQuestionOnBuzz,
        difficultyMode: document.getElementById('qvRuleMode')?.value || 'normal',
        missPenalty,
        lifeLimit,
      });
    } catch (e) {
      showNotice(e.message, 'error');
    }
  }

  async function triggerBuzz() {
    if (!currentSnap || currentSnap.status !== 'playing' || currentSnap.phase === 'preparing' || currentSnap.bgmWaiting) return;
    if (currentSnap.phase !== 'buzzing' && !canSendLateBuzz(currentSnap)) return;
    const btn = document.getElementById('qvBuzzBtn');
    if (currentSnap.phase === 'buzzing' && btn && btn.disabled) return;
    try {
      await window.QuizMultiplayer.buzz(currentSnap.buzzPhaseId);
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

    if (snap.lastAction && snap.lastAction.id > lastActionSeenId) {
      lastActionSeenId = snap.lastAction.id;
      playSfxForAction(snap.lastAction);
    }

    if (snap.status === 'playing' && snap.question?.media) {
      window.QuizMultiplayer.prepareRoundAssets?.(snap.roundNumber, snap.question.media);
    }

    if (snap.status === 'lobby') {
      stopTypewriter();
      stopVersusMedia();
      showVersusScreen('lobby');
      renderLobby(snap);
    } else if (snap.status === 'playing') {
      showVersusScreen('play');
      renderPlay(snap);
    } else if (snap.status === 'finished') {
      stopTypewriter();
      stopVersusMedia();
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
    if (payload.bgmPlayStartAt) {
      currentSnap.bgmPlayStartAt = payload.bgmPlayStartAt;
    }
    const el = document.getElementById('qvTimerText');
    if (el) {
      el.textContent = currentSnap.phase === 'preparing'
        ? `同期待機 ${payload.remainingSeconds} 秒`
        : `残り ${payload.remainingSeconds} 秒`;
    }

    if (currentSnap.phase === 'round_result') {
      const cd = document.getElementById('qvResultCountdown');
      if (cd) {
        cd.textContent = currentSnap.resultWaitingHostOrAudio
          ? '🎵 曲が終わるか「次の問題へ」を押すまで再生を続けます…'
          : `あと ${payload.remainingSeconds} 秒で自動進行します…`;
      }
    }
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
    syncStreamerUI();

    const selfInput = document.getElementById('qvSelfNameInput');
    if (selfInput && document.activeElement !== selfInput && snap.self) {
      selfInput.value = snap.self.name;
    }

    const ruleFields = [
      ['qvRuleTeamCount', String(snap.rules.teamCount)],
      ['qvRuleKind', snap.rules.kind],
      ['qvRuleQuestionCount', String(snap.rules.questionCount)],
      ['qvRuleDisplayMode', snap.rules.displayMode],
      ['qvRuleMode', snap.rules.difficultyMode || 'normal'],
      ['qvRuleHideQuestion', snap.rules.hideQuestionOnBuzz ? 'hide' : 'show'],
      ['qvRulePenalty', String(snap.rules.missPenalty)],
      ['qvRuleLifeLimit', String(snap.rules.lifeLimit || 0)],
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

        const handicapBox = document.createElement('div');
        handicapBox.className = 'qv-handicap-box';

        const makeHField = (labelText, val, min, max, step, onChange) => {
          const lbl = document.createElement('label');
          lbl.className = 'qv-handicap-field';
          lbl.textContent = labelText;
          const inp = document.createElement('input');
          inp.type = 'number';
          inp.value = String(val);
          inp.min = String(min);
          inp.max = String(max);
          inp.step = String(step);
          inp.disabled = !isHost;
          inp.onchange = () => onChange(Number(inp.value));
          lbl.appendChild(inp);
          return { lbl, inp };
        };

        const fScore = makeHField('初期pt', team.handicapScore || 0, -50, 50, 0.5, v => {
          window.QuizMultiplayer.setTeamHandicap(team.index, v, fLife.inp.value, fMult.inp.value)
            .catch(e => showNotice(e.message, 'error'));
        });
        const fLife = makeHField('ﾗｲﾌ±', team.handicapLife || 0, -5, 10, 1, v => {
          window.QuizMultiplayer.setTeamHandicap(team.index, fScore.inp.value, v, fMult.inp.value)
            .catch(e => showNotice(e.message, 'error'));
        });
        const fMult = makeHField('倍率×', team.scoreMultiplier || 1, 0.1, 10, 0.5, v => {
          window.QuizMultiplayer.setTeamHandicap(team.index, fScore.inp.value, fLife.inp.value, v)
            .catch(e => showNotice(e.message, 'error'));
        });
        handicapBox.append(fScore.lbl, fLife.lbl, fMult.lbl);

        const memberList = document.createElement('div');
        memberList.className = 'qv-member-list';
        if (members.length === 0) {
          const empty = document.createElement('span');
          empty.className = 'qv-empty-seat';
          empty.textContent = 'メンバーなし（最低1人必要）';
          memberList.appendChild(empty);
        } else {
          members.forEach(m => {
            memberList.appendChild(buildMemberChip(m, isHost));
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

        card.append(header, handicapBox, memberList, joinBtn);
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
        specs.forEach(m => specList.appendChild(buildMemberChip(m, isHost)));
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
      const hasBgmError = snap.rules.kind === 'bgm' && getBgmList().length === 0;
      startBtn.disabled = !allReady || hasBgmError;
      if (hasBgmError) startBtn.textContent = 'BGMクイズ問題が未登録です';
      else startBtn.textContent = allReady ? '🎮 早押しクイズ開始！' : '全チームに1人以上必要です';
    }
  }

  function buildMemberChip(m, isHost) {
    const chip = document.createElement('span');
    chip.className = `qv-member-chip ${m.isSelf ? 'self' : ''} ${!m.connected ? 'disconnected' : ''}`;
    const label = document.createElement('span');
    const connMark = !m.connected ? '🔌 ' : '';
    label.textContent = `${connMark}${m.isHost ? '👑 ' : ''}${m.name}${m.isSelf ? ' (あなた)' : ''}${!m.connected ? ' [切断]' : ''}`;
    chip.appendChild(label);

    if (isHost && !m.isSelf) {
      if (m.connected) {
        const trBtn = document.createElement('button');
        trBtn.type = 'button';
        trBtn.className = 'qv-transfer-chip-btn';
        trBtn.title = 'この人にホストを譲る';
        trBtn.textContent = '👑譲る';
        trBtn.onclick = () => {
          if (!confirm(`${m.name} さんにホストを譲りますか？`)) return;
          window.QuizMultiplayer.transferHost(m.id).catch(e => showNotice(e.message, 'error'));
        };
        chip.appendChild(trBtn);
      }

      const kickBtn = document.createElement('button');
      kickBtn.type = 'button';
      kickBtn.className = 'qv-kick-chip-btn';
      kickBtn.title = 'この人をルームからキックする';
      kickBtn.textContent = '🚫';
      kickBtn.onclick = () => {
        if (!confirm(`${m.name} さんをルームからキック（除外）しますか？`)) return;
        window.QuizMultiplayer.kickPlayer(m.id).catch(e => showNotice(e.message, 'error'));
      };
      chip.appendChild(kickBtn);
    }
    return chip;
  }

  // -------------------------------------------------------------------------
  // プレイ画面描画
  // -------------------------------------------------------------------------
  function renderPlay(snap) {
    syncStreamerUI();

    const roundLabel = snap.isSuddenDeath
      ? `🔥 サドンデス 第${snap.roundNumber - snap.rules.questionCount}問`
      : `第 ${snap.roundNumber} / ${snap.rules.questionCount} 問`;
    const roundBadge = document.getElementById('qvRoundBadge');
    if (roundBadge) roundBadge.textContent = roundLabel;

    const preloadTxt = snap.preloadStatus
      ? `素材同期中 ${snap.preloadStatus.readyCount}/${snap.preloadStatus.totalCount}`
      : '素材同期中';
    const phaseLabels = {
      preparing: preloadTxt,
      buzzing: snap.bgmWaiting ? `BGM待機（${snap.bgmWaitingSeconds || 3}秒）` : '早押し受付中',
      answering_ready: '解答準備（3秒）',
      answering_choices: '解答中（7秒）',
      round_result: '解答発表',
    };
    const phaseBadge = document.getElementById('qvPhaseBadge');
    if (phaseBadge) phaseBadge.textContent = phaseLabels[snap.phase] || '';
    const timerText = document.getElementById('qvTimerText');
    if (timerText) {
      timerText.textContent = snap.phase === 'preparing'
        ? `同期待機 ${snap.remainingSeconds ?? 0} 秒`
        : `残り ${snap.remainingSeconds ?? 0} 秒`;
    }

    const hostBar = document.getElementById('qvHostPlayBar');
    const hostSel = document.getElementById('qvHostTransferSelect');
    if (hostBar && hostSel) {
      const others = snap.players.filter(p => !p.isSelf);
      if (snap.self?.isHost && others.length > 0) {
        const prevVal = hostSel.value;
        hostSel.innerHTML = '';
        others.forEach(p => {
          const opt = document.createElement('option');
          opt.value = p.id;
          opt.textContent = p.connected ? p.name : `${p.name} [切断]`;
          hostSel.appendChild(opt);
        });
        if (others.some(o => o.id === prevVal)) hostSel.value = prevVal;
        hostBar.classList.remove('hidden');
      } else {
        hostBar.classList.add('hidden');
      }
    }

    const board = document.getElementById('qvScoreboard');
    if (board) {
      board.innerHTML = '';
      snap.teams.forEach(t => {
        const isLocked = snap.lockedTeamIndex === t.index;
        const isBuzzing = snap.buzzTeamIndex === t.index;
        const isOutSudden = snap.isSuddenDeath && !snap.suddenDeathTeamIndices.includes(t.index);
        const isEliminated = Boolean(t.eliminated);
        const isMine = snap.self?.teamIndex === t.index;

        const pill = document.createElement('div');
        pill.className = `qv-score-pill ${isMine ? 'mine' : ''} ${isBuzzing ? 'buzzing' : ''} ${isLocked ? 'locked' : ''} ${isOutSudden ? 'out' : ''} ${isEliminated ? 'eliminated' : ''}`;
        pill.style.borderColor = t.color.hex;
        pill.style.background = t.color.bg;

        let badge = '';
        if (isEliminated) badge = ' 💀脱落';
        else if (isBuzzing) badge = ' ⚡';
        else if (isLocked) badge = ' ❌お手付き';
        else if (isOutSudden) badge = ' (観戦)';

        const lifeHtml = (snap.rules.lifeLimit > 0 && t.life !== null)
          ? `<span>❤️×${t.life}</span>`
          : '';
        const multHtml = t.scoreMultiplier && t.scoreMultiplier !== 1
          ? `<span>×${t.scoreMultiplier}</span>`
          : '';

        const rec = snap.buzzRecordsByTeam?.[t.index];
        let timeHtml = '';
        if (rec) {
          if (rec.isWinner) {
            timeHtml = `<div class="qv-score-time is-win">⚡ ${escapeHtml(rec.playerName)}: ${Number(rec.timeSec).toFixed(2)}秒</div>`;
          } else {
            timeHtml = `<div class="qv-score-time is-late">⏱ ${escapeHtml(rec.playerName)}: ${Number(rec.timeSec).toFixed(2)}秒 (+${Number(rec.diffSec).toFixed(2)}s)</div>`;
          }
        }

        pill.innerHTML = `
          <div class="qv-score-top">
            <span class="qv-score-team">${escapeHtml(t.name)}${badge}</span>
            <strong class="qv-score-val">${t.score} pt</strong>
          </div>
          ${(lifeHtml || multHtml) ? `<div class="qv-score-sub">${lifeHtml}${multHtml}</div>` : ''}
          ${timeHtml}
        `;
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

    renderVersusMedia(snap);

    const qTextEl = document.getElementById('qvQuestionText');
    if (qTextEl) {
      if (snap.phase === 'round_result' && snap.roundResult) {
        stopTypewriter();
        qTextEl.textContent = snap.roundResult.question;
      } else if (snap.phase === 'preparing') {
        stopTypewriter();
        qTextEl.textContent = '⏳ 画像・BGMを読み込み中… 全員の準備が整い次第スタートします';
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

    const textChoicesEl = document.getElementById('qvTextChoices');
    if (textChoicesEl) {
      const hasPreChoiceImages = Boolean(
        snap.question?.choiceDetails &&
        snap.question.choiceDetails.some(c => isNamecardUrl(c.iconUrl))
      );
      const showPreChoices = Boolean(
        (snap.phase !== 'round_result' && snap.phase !== 'preparing' &&
          (snap.question?.isChoiceQuestion || hasPreChoiceImages) &&
          !snap.question?.hiddenByRule &&
          Array.isArray(snap.question?.choices) &&
          snap.question.choices.length > 0) ||
        (snap.phase === 'round_result' && hasPreChoiceImages)
      );

      if (showPreChoices) {
        const myWrong = new Set((snap.myTeamWrongChoices || []).map(x => sanitizeLabelText(x)));
        textChoicesEl.innerHTML = '';
        textChoicesEl.classList.toggle('is-namecard-preview-grid', hasPreChoiceImages);

        if (hasPreChoiceImages) {
          snap.question.choiceDetails.forEach(c => {
            const cleanLbl = sanitizeLabelText(c.label);
            const isWrong = snap.phase !== 'round_result' && myWrong.has(cleanLbl);
            const div = document.createElement('div');
            div.className = `quiz-text-choice-item is-namecard-preview-item${isWrong ? ' is-team-wrong' : ''}`;
            const num = document.createElement('strong');
            num.textContent = `${cleanLbl}.`;
            const img = document.createElement('img');
            img.src = c.iconUrl;
            img.alt = `選択肢 ${cleanLbl}`;
            img.className = 'quiz-text-choice-img';
            img.onerror = () => img.remove();
            div.append(num, img);
            if (isWrong) {
              const b = document.createElement('span');
              b.className = 'qv-wrong-badge';
              b.textContent = '❌ 味方誤答済';
              div.appendChild(b);
            }
            textChoicesEl.appendChild(div);
          });
        } else {
          snap.question.choices.forEach((choice, idx) => {
            const cleanChoice = sanitizeLabelText(choice);
            const isWrong = myWrong.has(cleanChoice);
            const div = document.createElement('div');
            div.className = `quiz-text-choice-item${isWrong ? ' is-team-wrong' : ''}`;
            const sp = document.createElement('span');
            sp.textContent = `${idx + 1}. ${cleanChoice}`;
            div.appendChild(sp);
            if (isWrong) {
              const b = document.createElement('span');
              b.className = 'qv-wrong-badge';
              b.textContent = '❌ 味方誤答済';
              div.appendChild(b);
            }
            textChoicesEl.appendChild(div);
          });
        }
        textChoicesEl.classList.remove('hidden');
      } else {
        textChoicesEl.classList.add('hidden');
        textChoicesEl.classList.remove('is-namecard-preview-grid');
        textChoicesEl.innerHTML = '';
      }
    }

    const buzzArea = document.getElementById('qvBuzzArea');
    const readyArea = document.getElementById('qvReadyArea');
    const choicesArea = document.getElementById('qvChoicesArea');
    const statusMsg = document.getElementById('qvWaitStatusMsg');
    const specPanel = document.getElementById('qvSpectatorPanel');
    const resultBox = document.getElementById('qvRoundResultBox');

    buzzArea?.classList.add('hidden');
    readyArea?.classList.add('hidden');
    choicesArea?.classList.add('hidden');
    statusMsg?.classList.add('hidden');
    specPanel?.classList.add('hidden');
    resultBox?.classList.add('hidden');

    if (snap.phase !== 'answering_choices') {
      const cg = document.getElementById('qvChoicesGrid');
      if (cg) {
        cg.innerHTML = '';
        cg.dataset.renderedTag = '';
        cg.classList.remove('is-namecard-grid');
      }
    }

    const myTeam = snap.self?.teamIndex ?? -1;
    const isSpectator = Boolean(snap.self?.isSpectator);
    const myTeamEliminated = myTeam >= 0 && Boolean(snap.teams[myTeam]?.eliminated);
    const isSuddenExcluded = snap.isSuddenDeath && !snap.suddenDeathTeamIndices.includes(myTeam);
    const isMyTeamLocked = snap.lockedTeamIndex === myTeam;
    const isMyBuzz = !!snap.self?.isBuzzing;

    if (snap.phase === 'preparing') {
      buzzArea?.classList.remove('hidden');
      const buzzBtn = document.getElementById('qvBuzzBtn');
      const buzzHint = document.getElementById('qvBuzzHint');
      if (buzzBtn) buzzBtn.disabled = true;
      if (buzzHint) {
        const pStatus = snap.preloadStatus;
        const countTxt = pStatus ? `（準備完了 ${pStatus.readyCount}/${pStatus.totalCount} 人）` : '';
        buzzHint.textContent = `⏳ 画像・BGMを先読み中です${countTxt}…`;
      }
    } else if (snap.phase === 'buzzing') {
      buzzArea?.classList.remove('hidden');
      const buzzBtn = document.getElementById('qvBuzzBtn');
      const buzzHint = document.getElementById('qvBuzzHint');
      const missPrefix = buildMissNoticeText(snap);

      if (buzzBtn && buzzHint) {
        if (snap.bgmWaiting) {
          buzzBtn.disabled = true;
          buzzHint.textContent = `${missPrefix}⏳ BGM再生開始まであと ${snap.bgmWaitingSeconds || 3} 秒（早押し待機中）…`;
        } else if (myTeamEliminated) {
          buzzBtn.disabled = true;
          buzzHint.textContent = `${missPrefix}💀 ライフが0になったため脱落しました（観戦中）。`;
        } else if (isSpectator) {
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
        const myRec = myTeam >= 0 ? snap.buzzRecordsByTeam?.[myTeam] : null;
        if (myRec && myRec.buzzPhaseId === snap.buzzPhaseId && !myRec.isWinner) {
          statusMsg.textContent = `⚡ ${snap.buzzPlayerName}（${bTeam}）が早押し！ ／ ⏱ あなたのチーム: ${Number(myRec.timeSec).toFixed(2)}秒 (+${Number(myRec.diffSec).toFixed(2)}秒差)`;
        } else if (canSendLateBuzz(snap)) {
          statusMsg.textContent = `⚡ ${snap.buzzPlayerName}（${bTeam}）が早押し！ （僅差で押した場合は Space またはここをタップで秒数差を計測）`;
        } else {
          statusMsg.textContent = `⚡ ${snap.buzzPlayerName}（${bTeam}）が早押ししました！解答準備中…`;
        }
      }
      if (isSpectator) renderSpectatorPanel(snap);
    } else if (snap.phase === 'answering_choices') {
      if (isMyBuzz) {
        choicesArea?.classList.remove('hidden');
        renderChoiceButtons(snap);
      } else if (statusMsg) {
        statusMsg.classList.remove('hidden');
        const bTeam = snap.teams[snap.buzzTeamIndex]?.name || '';
        statusMsg.textContent = `💭 ${snap.buzzPlayerName}（${bTeam}）が解答中…（選んだ選択肢は他チームには見えません）`;
      }
      if (isSpectator) renderSpectatorPanel(snap);
    } else if (snap.phase === 'round_result' && snap.roundResult && resultBox) {
      const rr = snap.roundResult;
      resultBox.classList.remove('hidden');
      const isWin = rr.reason === 'correct';
      resultBox.className = `quiz-feedback ${isWin ? 'correct' : 'wrong'}`;

      const timeStr = (isWin && rr.buzzTimeSec !== null && rr.buzzTimeSec !== undefined)
        ? `⚡ 早押しタイム: ${Number(rr.buzzTimeSec).toFixed(2)}秒`
        : '';

      let head = '⏰ 時間切れ！誰も早押ししませんでした。';
      if (isWin) {
        head = `⭕ ${rr.winnerName}（${rr.winnerTeamName}）が正解！`;
      } else if (rr.reason === 'elimination_end') {
        head = '💀 脱落チームが発生し、勝負が決着しました！';
      } else if (rr.reason === 'budget_exhausted') {
        head = '⌛ 制限時間終了！誰も正解できませんでした。';
      }

      const missHtml = (snap.spectatorMissLog && snap.spectatorMissLog.length > 0)
        ? `<div style="margin-top:.4rem; font-size:.82rem; opacity:.9;">${snap.spectatorMissLog.map(m =>
          `<div>❌ ${escapeHtml(m.playerName)}（${escapeHtml(m.teamName)}）: ${m.choice ? escapeHtml(sanitizeLabelText(m.choice)) : '時間切れ'}</div>`
        ).join('')}</div>`
        : '';

      const isBgmRound = Boolean(snap.isBgmRound || rr.media?.audioUrl);
      let countdownHtml = '';
      if (isBgmRound && snap.resultWaitingHostOrAudio) {
        const hostBtnHtml = snap.self?.isHost
          ? `<div style="margin-top:.45rem;"><button type="button" class="icon-btn" id="qvBgmNextBtn">⏭ 次の問題へ（5秒後に進行）</button></div>`
          : `<div style="font-size:.78rem; color:#ccc; margin-top:.25rem;">ホストの操作または曲終了を待っています…</div>`;
        countdownHtml = `<div id="qvResultCountdown" style="margin-top:.5rem; font-size:.82rem; color:var(--accent); font-weight:700;">🎵 曲が終わるか「次の問題へ」を押すまで再生を続けます…</div>${hostBtnHtml}`;
      } else {
        countdownHtml = `<div id="qvResultCountdown" style="margin-top:.5rem; font-size:.82rem; color:var(--accent); font-weight:700;">あと ${snap.remainingSeconds ?? 5} 秒で自動進行します…</div>`;
      }

      resultBox.innerHTML = `<strong>${escapeHtml(head)}</strong><br>
        正解：<b>${escapeHtml(sanitizeLabelText(rr.answer))}</b><br>
        ${escapeHtml(rr.explanation)}${timeStr ? `<br><span>${escapeHtml(timeStr)}</span>` : ''}
        ${missHtml}
        ${countdownHtml}`;

      document.getElementById('qvBgmNextBtn')?.addEventListener('click', async e => {
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          await window.QuizMultiplayer.bgmNext();
        } catch (err) {
          btn.disabled = false;
          showNotice(err.message, 'error');
        }
      });
    }
  }

  function buildMissNoticeText(snap) {
    const act = snap.lastAction;
    if (!act || (act.type !== 'player_wrong' && act.type !== 'answer_timeout')) return '';
    const myTeam = snap.self?.teamIndex ?? -1;
    if (act.teamIndex === myTeam && (snap.myTeamWrongChoices || []).length > 0) {
      const lastW = sanitizeLabelText(snap.myTeamWrongChoices[snap.myTeamWrongChoices.length - 1]);
      return `❌ ${act.playerName} が「${lastW}」を選んで不正解！ `;
    }
    return `❌ ${act.playerName} が不正解！ `;
  }

  function renderVersusMedia(snap) {
    const box = document.getElementById('qvMediaBox');
    if (!box) return;

    const media = snap.phase === 'round_result'
      ? (snap.roundResult?.media || snap.question?.media)
      : snap.question?.media;

    if (!media || (!media.imageUrl && !media.audioUrl && !media.videoUrl)) {
      if (currentMediaKey !== '') {
        stopVersusMedia();
        box.innerHTML = '';
        box.classList.add('hidden');
        currentMediaKey = '';
        bgmSyncedForRound = 0;
        bgmEndedAutoTriggeredRound = 0;
      }
      return;
    }

    const key = `${snap.roundNumber}|${media.imageUrl}|${media.audioUrl}|${media.videoUrl}`;
    if (currentMediaKey !== key) {
      stopVersusMedia();
      box.innerHTML = '';
      currentMediaKey = key;
      bgmSyncedForRound = 0;
      bgmEndedAutoTriggeredRound = 0;

      if (media.imageUrl) {
        const img = document.createElement('img');
        img.alt = '問題画像';
        img.id = 'qvMediaImg';
        const ncClass = isNamecardUrl(media.imageUrl) ? ' is-namecard-img' : '';
        const silClass = media.isSilhouette ? ' is-silhouette' : '';
        img.className = `quiz-media-img${ncClass}${silClass}`;
        img.dataset.originalSrc = media.imageUrl;
        img.onerror = () => img.remove();
        box.appendChild(img);
        img.src = media.imageUrl;
      }

      if (media.audioUrl) {
        const badge = document.createElement('span');
        badge.className = 'quiz-bgm-badge';
        badge.id = 'qvBgmBadge';
        badge.textContent = '🎶 BGM再生中';

        const audio = document.createElement('audio');
        audio.src = media.audioUrl;
        audio.preload = 'auto';
        audio.volume = getSavedAudioVolume();
        audio.muted = getSavedAudioMuted();
        audio.controls = true;
        audio.className = 'quiz-media-audio';
        audio.id = 'qvMediaAudio';
        audio.addEventListener('volumechange', () => {
          try {
            localStorage.setItem(LS_AUDIO_VOLUME_KEY, String(audio.volume));
            localStorage.setItem(LS_AUDIO_MUTED_KEY, audio.muted ? '1' : '0');
          } catch (e) { /* noop */ }
        });
        audio.addEventListener('ended', () => {
          if (
            currentSnap &&
            currentSnap.status === 'playing' &&
            currentSnap.phase === 'round_result' &&
            currentSnap.self?.isHost &&
            currentSnap.resultWaitingHostOrAudio &&
            bgmEndedAutoTriggeredRound !== currentSnap.roundNumber
          ) {
            bgmEndedAutoTriggeredRound = currentSnap.roundNumber;
            window.QuizMultiplayer.bgmNext().catch(() => {});
          }
        });
        box.append(badge, audio);
      }

      if (media.videoUrl) {
        const video = document.createElement('video');
        video.src = media.videoUrl;
        video.controls = true;
        video.playsInline = true;
        video.className = 'quiz-media-video';
        video.id = 'qvMediaVideo';
        box.appendChild(video);
      }

      box.classList.remove('hidden');
    }

    const imgEl = document.getElementById('qvMediaImg');
    if (imgEl) {
      if ((snap.question?.hiddenByRule || snap.phase === 'preparing') && snap.phase !== 'round_result') {
        imgEl.classList.add('hidden');
      } else {
        imgEl.classList.remove('hidden');
      }
        if (snap.phase === 'round_result' || !media.isSilhouette) {
        if (window.revealQuizSilhouette) window.revealQuizSilhouette(imgEl);
        else {
          imgEl.classList.remove('is-silhouette', 'is-sil-ready', 'is-sil-fallback');
          imgEl.classList.add('is-revealed');
        }
      } else {
          if (window.applyQuizSilhouette) window.applyQuizSilhouette(imgEl);
          else {
            imgEl.classList.add('is-silhouette', 'is-sil-fallback');
            imgEl.classList.remove('is-revealed');
          }
        }
    }

    const audioEl = document.getElementById('qvMediaAudio');
    const bgmBadge = document.getElementById('qvBgmBadge');
    if (audioEl) {
      const isBgmRound = Boolean(snap.isBgmRound || media.audioUrl);

      if (snap.phase === 'preparing') {
        window.QuizMultiplayer.clearBgmSyncTimers?.();
        if (!audioEl.paused) {
          try { audioEl.pause(); } catch (e) { /* noop */ }
        }
        if (bgmBadge) bgmBadge.textContent = '⏳ BGM先読み・同期待機中…';
      } else if (snap.phase === 'buzzing') {
        if (snap.bgmWaiting) {
          audioEl.loop = isBgmRound;
          if (!audioEl.paused) {
            try { audioEl.pause(); } catch (e) { /* noop */ }
          }
          if (bgmBadge) {
            bgmBadge.textContent = `⏳ BGM再生開始まであと ${snap.bgmWaitingSeconds || 3} 秒…`;
          }
          if (snap.bgmPlayStartAt && bgmSyncedForRound !== snap.roundNumber) {
            bgmSyncedForRound = snap.roundNumber;
            window.QuizMultiplayer.syncAudioToPlayStartAt?.(audioEl, snap.bgmPlayStartAt, () => {
              if (bgmBadge) {
                bgmBadge.textContent = isBgmRound
                  ? '🎶 BGMループ再生中（早押しで一時停止）'
                  : '🎶 BGM再生中（早押しで停止）';
              }
            });
          }
        } else {
          audioEl.loop = isBgmRound;
          if (snap.bgmPlayStartAt && bgmSyncedForRound !== snap.roundNumber) {
            bgmSyncedForRound = snap.roundNumber;
            window.QuizMultiplayer.syncAudioToPlayStartAt?.(audioEl, snap.bgmPlayStartAt, () => {
              if (bgmBadge) {
                bgmBadge.textContent = isBgmRound
                  ? '🎶 BGMループ再生中（早押しで一時停止）'
                  : '🎶 BGM再生中（早押しで停止）';
              }
            });
          } else {
            if (bgmBadge) {
              bgmBadge.textContent = isBgmRound
                ? '🎶 BGMループ再生中（早押しで一時停止）'
                : '🎶 BGM再生中（早押しで停止）';
            }
            if (audioEl.paused) audioEl.play().catch(() => {});
          }
        }
      } else if (snap.phase === 'round_result') {
        window.QuizMultiplayer.clearBgmSyncTimers?.();
        audioEl.loop = false;
        if (bgmBadge) {
          bgmBadge.textContent = '🎶 解説中：BGM再生継続中（ループなし）';
        }
        if (audioEl.paused && !audioEl.ended) {
          audioEl.play().catch(() => {});
        }
      } else {
        window.QuizMultiplayer.clearBgmSyncTimers?.();
        if (bgmBadge) bgmBadge.textContent = '⏸ BGM一時停止中';
        if (!audioEl.paused) {
          try { audioEl.pause(); } catch (e) { /* noop */ }
        }
      }
    }
  }

  function stopVersusMedia() {
    window.QuizMultiplayer.clearBgmSyncTimers?.();
    bgmSyncedForRound = 0;
    bgmEndedAutoTriggeredRound = 0;
    const audio = document.getElementById('qvMediaAudio');
    if (audio) {
      try {
        audio.pause();
        audio.currentTime = 0;
      } catch (e) { /* noop */ }
    }
    const video = document.getElementById('qvMediaVideo');
    if (video) { try { video.pause(); } catch (e) { /* noop */ } }
  }

  function renderSpectatorPanel(snap) {
    const panel = document.getElementById('qvSpectatorPanel');
    const grid = document.getElementById('qvSpectatorChoicesGrid');
    const logEl = document.getElementById('qvSpectatorMissLog');
    if (!panel || !grid || !logEl) return;

    const items = (snap.question?.choiceDetails?.length)
      ? snap.question.choiceDetails.map(c => ({ ...c, label: sanitizeLabelText(c.label) }))
      : (snap.question?.choices || []).map(c => ({ label: sanitizeLabelText(c), iconUrl: '' }));

    const hasNamecard = items.some(c => isNamecardUrl(c.iconUrl));
    grid.classList.toggle('is-namecard-grid', hasNamecard);
    grid.innerHTML = '';
    items.forEach(c => {
      const div = document.createElement('div');
      div.className = 'quiz-choice-btn is-spectator-choice';
      if (c.iconUrl) {
        div.classList.add('has-icon');
        if (isNamecardUrl(c.iconUrl)) div.classList.add('is-namecard-choice');
        const img = document.createElement('img');
        img.src = c.iconUrl;
        img.alt = c.label;
        img.className = 'quiz-choice-icon';
        img.onerror = () => { img.remove(); div.classList.remove('has-icon', 'is-namecard-choice'); };
        div.appendChild(img);
      }
      const sp = document.createElement('span');
      sp.textContent = c.label;
      div.appendChild(sp);
      grid.appendChild(div);
    });

    const logs = snap.spectatorMissLog || [];
    logEl.innerHTML = logs.map(m =>
      `<div>❌ ${escapeHtml(m.playerName)}（${escapeHtml(m.teamName)}）が ${m.choice ? `「${escapeHtml(sanitizeLabelText(m.choice))}」を選んで` : ''}不正解</div>`
    ).join('');

    panel.classList.remove('hidden');
  }

  function renderChoiceButtons(snap) {
    const grid = document.getElementById('qvChoicesGrid');
    if (!grid) return;
    const wrongSet = new Set((snap.myTeamWrongChoices || []).map(x => sanitizeLabelText(x)));
    const tag = `${snap.roundNumber}-${snap.buzzPlayerName}-${Array.from(wrongSet).join(',')}`;
    if (grid.dataset.renderedTag === tag && grid.children.length > 0) return;
    grid.dataset.renderedTag = tag;
    grid.innerHTML = '';

    const items = (snap.question?.choiceDetails?.length)
      ? snap.question.choiceDetails.map(c => ({ ...c, label: sanitizeLabelText(c.label) }))
      : (snap.question?.choices || []).map(c => ({ label: sanitizeLabelText(c), iconUrl: '' }));

    const hasNamecard = items.some(c => isNamecardUrl(c.iconUrl));
    grid.classList.toggle('is-namecard-grid', hasNamecard);

    items.forEach(c => {
      const isTeamWrong = wrongSet.has(c.label);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `quiz-choice-btn${isTeamWrong ? ' is-team-wrong' : ''}`;
      if (isTeamWrong) btn.disabled = true;

      if (c.iconUrl) {
        btn.classList.add('has-icon');
        if (isNamecardUrl(c.iconUrl)) btn.classList.add('is-namecard-choice');
        const img = document.createElement('img');
        img.src = c.iconUrl;
        img.alt = c.label;
        img.className = 'quiz-choice-icon';
        img.onerror = () => { img.remove(); btn.classList.remove('has-icon', 'is-namecard-choice'); };
        btn.appendChild(img);
      }

      const sp = document.createElement('span');
      sp.textContent = c.label;
      btn.appendChild(sp);

      if (isTeamWrong) {
        const badge = document.createElement('span');
        badge.className = 'qv-wrong-badge';
        badge.textContent = '❌ 誤答済';
        btn.appendChild(badge);
      } else {
        btn.onclick = async () => {
          grid.querySelectorAll('button').forEach(b => { b.disabled = true; });
          try {
            await window.QuizMultiplayer.submitAnswer(c.label);
          } catch (e) {
            showNotice(e.message, 'error');
          }
        };
      }
      grid.appendChild(btn);
    });
  }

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

  function renderResult(snap) {
    const winTeam = snap.teams.find(t => t.index === snap.winnerTeamIndex);
    const titleEl = document.getElementById('qvFinalWinnerTitle');
    if (titleEl) {
      titleEl.textContent = winTeam ? `🏆 優勝：${winTeam.name}（${winTeam.score} pt）` : '🏁 試合終了';
      if (winTeam) titleEl.style.color = winTeam.color.hex;
    }

    const sortedTeams = [...snap.teams].sort((a, b) => {
      if (a.eliminated !== b.eliminated) return a.eliminated ? 1 : -1;
      return b.score - a.score || a.index - b.index;
    });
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

        const elimTag = team.eliminated ? ' 💀脱落' : '';
        const head = document.createElement('div');
        head.className = 'qv-result-team-head';
        head.innerHTML = `<span>${idx === 0 ? '👑' : `${idx + 1}位`} <strong>${escapeHtml(team.name)}</strong>${elimTag}</span>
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
          <span>${escapeHtml(who)} / 正解: <b>${escapeHtml(sanitizeLabelText(h.answer))}</b>${escapeHtml(tStr)}</span>`;
        histBox.appendChild(div);
      });
    }

    const isHost = !!snap.self?.isHost;
    document.getElementById('qvBackLobbyBtn')?.classList.toggle('hidden', !isHost);
    document.getElementById('qvGuestResultWait')?.classList.toggle('hidden', isHost);
  }

  function appendStampAndRender(entry) {
    if (currentSnap && entry) {
      if (!Array.isArray(currentSnap.stamps)) currentSnap.stamps = [];
      currentSnap.stamps.push(entry);
      currentSnap.stamps = currentSnap.stamps.slice(-25);
    }
    renderStamps(currentSnap);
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

  function saveSessionKey(code, playerKey) {
    try { sessionStorage.setItem(LS_SESSION_PREFIX + code, playerKey); } catch (e) { /* noop */ }
  }

  function syncMuteButtons() {
    document.querySelectorAll('.qv-mute-btn').forEach(btn => {
      btn.textContent = isMuted ? '🔇 SE: OFF' : '🔊 SE: ON';
    });
  }

  function syncStreamerUI() {
    document.querySelectorAll('.qv-streamer-btn').forEach(btn => {
      btn.textContent = isStreamerMode ? '🎥 配信者モード: ON' : '🎥 配信者モード: OFF';
      btn.classList.toggle('active', isStreamerMode);
    });

    const codeBadge = document.getElementById('qvRoomCodeDisplay');
    if (codeBadge && currentSnap) {
      codeBadge.textContent = isStreamerMode ? '******' : currentSnap.roomCode;
    }

    const joinInput = document.getElementById('qvJoinCodeInput');
    if (joinInput) {
      joinInput.type = isStreamerMode ? 'password' : 'text';
    }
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
