(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory();
    return;
  }
  const mod = factory();
  root.QuizRoomManager = mod.QuizRoomManager;
  root.ALLOWED_QUIZ_STAMPS = mod.ALLOWED_QUIZ_STAMPS;
  root.DEFAULT_QUIZ_RULES = mod.DEFAULT_QUIZ_RULES;
  root.QUIZ_TEAM_COLORS = mod.QUIZ_TEAM_COLORS;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

  const DEFAULT_QUIZ_RULES = Object.freeze({
    teamCount: 2,              // 2〜6
    kind: 'all',               // 'all' | 'data_mix' | 'data_char' | 'data_weapon' | 'variety'
    questionCount: 10,         // 自由入力 (1〜100)
    displayMode: 'typewriter', // 'typewriter' | 'instant'
    hideQuestionOnBuzz: true,  // true (見えなくなる) | false (見える)
    missPenalty: 0,            // 自由記入 (0以上)
  });

  const QUIZ_TEAM_COLORS = Object.freeze([
    { id: 'red',    label: 'レッド',   hex: '#f85149', bg: 'rgba(248, 81, 73, 0.14)' },
    { id: 'blue',   label: 'ブルー',   hex: '#58a6ff', bg: 'rgba(88, 166, 255, 0.14)' },
    { id: 'green',  label: 'グリーン', hex: '#3fb950', bg: 'rgba(63, 185, 80, 0.14)' },
    { id: 'gold',   label: 'ゴールド', hex: '#d29922', bg: 'rgba(210, 153, 34, 0.14)' },
    { id: 'purple', label: 'パープル', hex: '#bc8cff', bg: 'rgba(188, 140, 255, 0.14)' },
    { id: 'cyan',   label: 'シアン',   hex: '#39c5cf', bg: 'rgba(57, 197, 207, 0.14)' },
  ]);

  const ALLOWED_QUIZ_STAMPS = Object.freeze([
    '💭 考え中…',
    '⚡ 分かった！',
    '😱 お手つき…',
    '👏 ナイス！',
    '👑 GG!',
  ]);

  const NO_BUZZ_LIMIT_MS = 20000;     // 誰も押さない場合 20秒でタイムアップ
  const ROUND_BUZZ_BUDGET_MS = 30000; // 1問の早押し受付累積予算 30秒
  const ANSWER_READY_MS = 3000;       // 早押し → 「答える」自動移行 3秒
  const ANSWER_CHOICE_MS = 7000;      // 選択肢表示 → タイムアップ 7秒
  const ROUND_RESULT_MS = 4500;       // 問題結果表示 4.5秒

  function generateUUID() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) {
      return crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function clampNumber(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function sanitizeName(name, fallback, maxLen = 20) {
    const s = String(name || '').trim().replace(/\s+/g, ' ');
    return s ? s.slice(0, maxLen) : fallback;
  }

  function shuffleArray(arr, rng = Math.random) {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function roundScore(n) {
    return Math.round(n * 100) / 100;
  }

  function detectChoiceQuestion(q) {
    if (!q) return false;
    const text = String(q.question || '');
    return Boolean(
      q.kind === 'variety' && (
        q.forceChoice ||
        /^次のうち|次の.*うち|間違っているのは|正しいのは/.test(text)
      )
    );
  }

  class QuizRoomManager {
    constructor(options = {}) {
      this.rooms = new Map();
      this.now = options.now || (() => Date.now());
      this.random = options.random || Math.random;
      this.questionGenerator = options.questionGenerator || (() => null);
      this.answerChecker = options.answerChecker || ((q, ans) => q && ans === q.answer);
      this._eventId = 1;
    }

    createRoom({ hostName, rules }) {
      const normalizedRules = this.normalizeRules(rules);
      const host = this.createPlayer({
        name: sanitizeName(hostName, 'プレイヤー1'),
        teamIndex: 0,
        isHost: true,
      });

      const teams = Array.from({ length: 6 }, (_, i) => ({
        index: i,
        name: `チーム${i + 1}`,
        color: QUIZ_TEAM_COLORS[i],
        score: 0,
      }));

      const room = {
        code: this.generateRoomCode(),
        rules: normalizedRules,
        status: 'lobby',
        phase: 'lobby',
        teams,
        players: [host],
        hostKey: host.key,

        roundNumber: 0,
        isSuddenDeath: false,
        suddenDeathTeamIndices: [],
        usedQuestionKeys: new Set(),

        currentQuestion: null,
        lockedTeamIndex: null,
        buzzPlayerKey: null,
        buzzTeamIndex: null,

        roundBuzzBudgetMs: ROUND_BUZZ_BUDGET_MS,
        roundBuzzElapsedMs: 0,
        buzzSegmentStartedAt: null,
        lastBuzzTimeSec: null,

        revealBaseCount: 0,
        revealCharsPerSec: 9,
        revealSegmentStartedAt: null,

        phaseEndsAt: null,
        lastTimerSecond: null,
        roundResult: null,
        history: [],
        stamps: [],
        winnerTeamIndex: null,

        createdAt: this.now(),
        updatedAt: this.now(),
        lastAction: { id: this.nextEventId(), type: 'room_created', at: this.now() },
      };

      this.rooms.set(room.code, room);
      return { room, playerKey: host.key, isHost: true };
    }

    joinRoom({ code, playerName, playerKey }) {
      const room = this.requireRoom(code);

      if (playerKey) {
        const existing = room.players.find(p => p.key === playerKey);
        if (existing) {
          existing.connected = true;
          if (playerName) existing.name = sanitizeName(playerName, existing.name);
          room.updatedAt = this.now();
          room.lastAction = { id: this.nextEventId(), type: 'player_rejoined', at: this.now(), playerKey: existing.key };
          return { room, playerKey: existing.key, isHost: existing.isHost, rejoined: true };
        }
      }

      if (room.status !== 'lobby') {
        throw new Error('現在ゲーム進行中のため参加できません。終了後に再度お試しください。');
      }

      const activeTeamCount = room.rules.teamCount;
      const counts = Array.from({ length: activeTeamCount }, (_, idx) => ({
        idx,
        count: room.players.filter(p => p.teamIndex === idx).length,
      }));
      counts.sort((a, b) => a.count - b.count || a.idx - b.idx);
      const assignedTeam = counts[0].idx;

      const defaultName = `プレイヤー${room.players.length + 1}`;
      const guest = this.createPlayer({
        name: sanitizeName(playerName, defaultName),
        teamIndex: assignedTeam,
        isHost: false,
      });

      room.players.push(guest);
      room.updatedAt = this.now();
      room.lastAction = { id: this.nextEventId(), type: 'player_joined', at: this.now(), playerName: guest.name };
      return { room, playerKey: guest.key, isHost: false, rejoined: false };
    }

    leaveRoom({ code, playerKey }) {
      const room = this.getRoom(code);
      if (!room) return { deleted: false, room: null };
      const idx = room.players.findIndex(p => p.key === playerKey);
      if (idx < 0) return { deleted: false, room };

      const player = room.players[idx];
      if (player.isHost) {
        this.rooms.delete(room.code);
        return { deleted: true, room: null };
      }

      if (room.status === 'lobby') {
        room.players.splice(idx, 1);
      } else {
        player.connected = false;
        if (room.status === 'playing' && room.buzzPlayerKey === player.key) {
          this.handleMissOrTimeout(room, player, 'left');
        }
      }

      room.updatedAt = this.now();
      room.lastAction = { id: this.nextEventId(), type: 'player_left', at: this.now(), playerName: player.name };
      return { deleted: false, room };
    }

    disconnectPlayer({ code, playerKey }) {
      const room = this.getRoom(code);
      if (!room) return null;
      const player = room.players.find(p => p.key === playerKey);
      if (!player) return null;
      player.connected = false;
      if (room.status === 'lobby' && !player.isHost) {
        room.players = room.players.filter(p => p.key !== playerKey);
      } else if (room.status === 'playing' && room.buzzPlayerKey === player.key) {
        this.handleMissOrTimeout(room, player, 'left');
      }
      room.updatedAt = this.now();
      room.lastAction = { id: this.nextEventId(), type: 'player_disconnected', at: this.now(), playerName: player.name };
      return room;
    }

    renamePlayer({ code, playerKey, name }) {
      const room = this.requireRoom(code);
      const player = this.requirePlayer(room, playerKey);
      const nextName = sanitizeName(name, player.name);
      player.name = nextName;
      room.updatedAt = this.now();
      room.lastAction = { id: this.nextEventId(), type: 'player_renamed', at: this.now(), playerKey, name: nextName };
      return room;
    }

    renameTeam({ code, playerKey, teamIndex, name }) {
      const room = this.requireRoom(code);
      const player = this.requirePlayer(room, playerKey);
      const tIdx = Number(teamIndex);
      if (!Number.isInteger(tIdx) || tIdx < 0 || tIdx >= room.rules.teamCount) {
        throw new Error('無効なチームです。');
      }
      if (!player.isHost && player.teamIndex !== tIdx) {
        throw new Error('自分の所属チーム名のみ変更できます。');
      }
      const nextName = sanitizeName(name, `チーム${tIdx + 1}`, 16);
      room.teams[tIdx].name = nextName;
      room.updatedAt = this.now();
      room.lastAction = { id: this.nextEventId(), type: 'team_renamed', at: this.now(), teamIndex: tIdx, name: nextName };
      return room;
    }

    moveTeam({ code, playerKey, targetTeamIndex }) {
      const room = this.requireRoom(code);
      if (room.status !== 'lobby') {
        throw new Error('チーム移動はロビー待機中のみ可能です。');
      }
      const player = this.requirePlayer(room, playerKey);
      const tIdx = Number(targetTeamIndex);
      if (!Number.isInteger(tIdx) || tIdx < -1 || tIdx >= room.rules.teamCount) {
        throw new Error('移動先のチームが無効です。');
      }
      player.teamIndex = tIdx;
      room.updatedAt = this.now();
      room.lastAction = { id: this.nextEventId(), type: 'team_moved', at: this.now(), playerKey, teamIndex: tIdx };
      return room;
    }

    updateRules({ code, playerKey, rules }) {
      const room = this.requireRoom(code);
      const player = this.requirePlayer(room, playerKey);
      if (!player.isHost) throw new Error('ルール設定を変更できるのはホストのみです。');
      if (room.status !== 'lobby') throw new Error('ゲーム中はルールを変更できません。');

      room.rules = this.normalizeRules({ ...room.rules, ...rules });

      const maxTeam = room.rules.teamCount;
      room.players.forEach(p => {
        if (p.teamIndex >= maxTeam) {
          const counts = Array.from({ length: maxTeam }, (_, idx) => ({
            idx,
            count: room.players.filter(m => m.teamIndex === idx).length,
          }));
          counts.sort((a, b) => a.count - b.count || a.idx - b.idx);
          p.teamIndex = counts[0].idx;
        }
      });

      room.updatedAt = this.now();
      room.lastAction = { id: this.nextEventId(), type: 'rules_updated', at: this.now() };
      return room;
    }

    shuffleTeams({ code, playerKey }) {
      const room = this.requireRoom(code);
      const player = this.requirePlayer(room, playerKey);
      if (!player.isHost) throw new Error('シャッフルできるのはホストのみです。');
      if (room.status !== 'lobby') throw new Error('ロビー待機中のみシャッフルできます。');

      const participants = room.players.filter(p => p.teamIndex >= 0);
      if (participants.length < room.rules.teamCount) {
        throw new Error(`チーム分けには観戦以外の参加者が最低${room.rules.teamCount}人必要です。`);
      }

      const shuffled = shuffleArray(participants, this.random);
      shuffled.forEach((p, i) => {
        p.teamIndex = i % room.rules.teamCount;
      });

      room.updatedAt = this.now();
      room.lastAction = { id: this.nextEventId(), type: 'teams_shuffled', at: this.now() };
      return room;
    }

    startGame({ code, playerKey }) {
      const room = this.requireRoom(code);
      const player = this.requirePlayer(room, playerKey);
      if (!player.isHost) throw new Error('ゲームを開始できるのはホストのみです。');
      if (room.status !== 'lobby') throw new Error('すでに開始されています。');

      for (let t = 0; t < room.rules.teamCount; t++) {
        const count = room.players.filter(p => p.teamIndex === t && p.connected).length;
        if (count < 1) {
          throw new Error(`「${room.teams[t].name}」に最低1人の参加者が必要です。`);
        }
      }

      room.status = 'playing';
      room.roundNumber = 0;
      room.isSuddenDeath = false;
      room.suddenDeathTeamIndices = [];
      room.usedQuestionKeys = new Set();
      room.history = [];
      room.winnerTeamIndex = null;

      room.teams.forEach(t => { t.score = 0; });
      room.players.forEach(p => {
        p.score = 0;
        p.correctCount = 0;
        p.missCount = 0;
      });

      this.startNextRound(room, 'game_started');
      return room;
    }

    returnToLobby({ code, playerKey }) {
      const room = this.requireRoom(code);
      const player = this.requirePlayer(room, playerKey);
      if (!player.isHost) throw new Error('ロビーへ戻せるのはホストのみです。');

      room.players = room.players.filter(p => p.isHost || p.connected);
      room.status = 'lobby';
      room.phase = 'lobby';
      room.currentQuestion = null;
      room.lockedTeamIndex = null;
      room.buzzPlayerKey = null;
      room.buzzTeamIndex = null;
      room.phaseEndsAt = null;
      room.lastTimerSecond = null;
      room.roundResult = null;
      room.isSuddenDeath = false;
      room.suddenDeathTeamIndices = [];
      room.winnerTeamIndex = null;
      room.updatedAt = this.now();
      room.lastAction = { id: this.nextEventId(), type: 'returned_to_lobby', at: this.now() };
      return room;
    }

    startNextRound(room, actionType = 'round_started') {
      const q = this.questionGenerator(room.rules, room.usedQuestionKeys);
      if (!q) throw new Error('問題の生成に失敗しました。');
      if (q.uniqueKey) room.usedQuestionKeys.add(q.uniqueKey);

      q.isChoiceQuestion = detectChoiceQuestion(q);

      const text = String(q.question || '');
      const charsPerSec = text.length > 70
        ? Math.min(20, Math.max(10, Math.ceil(text.length / 8)))
        : 9;

      const now = this.now();
      room.roundNumber += 1;
      room.currentQuestion = q;
      room.lockedTeamIndex = null;
      room.buzzPlayerKey = null;
      room.buzzTeamIndex = null;
      room.roundResult = null;

      room.roundBuzzBudgetMs = ROUND_BUZZ_BUDGET_MS;
      room.roundBuzzElapsedMs = 0;
      room.buzzSegmentStartedAt = now;
      room.lastBuzzTimeSec = null;

      room.revealBaseCount = room.rules.displayMode === 'instant' ? text.length : 1;
      room.revealCharsPerSec = charsPerSec;
      room.revealSegmentStartedAt = now;

      room.phase = 'buzzing';
      room.phaseEndsAt = now + Math.min(NO_BUZZ_LIMIT_MS, room.roundBuzzBudgetMs);
      room.lastTimerSecond = null;
      room.updatedAt = now;
      room.lastAction = {
        id: this.nextEventId(),
        type: actionType,
        at: now,
        roundNumber: room.roundNumber,
      };
    }

    submitBuzz({ code, playerKey }) {
      const room = this.requireRoom(code);
      if (room.status !== 'playing' || room.phase !== 'buzzing') {
        throw new Error('現在は早押し受付中ではありません。');
      }
      const player = this.requirePlayer(room, playerKey);
      if (player.teamIndex < 0 || player.teamIndex >= room.rules.teamCount) {
        throw new Error('観戦者は早押しに参加できません。');
      }
      if (room.isSuddenDeath && !room.suddenDeathTeamIndices.includes(player.teamIndex)) {
        throw new Error('サドンデス対象外のチームのため回答できません。');
      }
      if (room.lockedTeamIndex === player.teamIndex) {
        throw new Error('お手付き中のため、他チームが誤答するまで回答できません。');
      }

      const now = this.now();
      const segElapsedMs = Math.max(0, now - (room.buzzSegmentStartedAt || now));
      room.roundBuzzElapsedMs += segElapsedMs;
      room.roundBuzzBudgetMs = Math.max(0, room.roundBuzzBudgetMs - segElapsedMs);
      room.lastBuzzTimeSec = Number((room.roundBuzzElapsedMs / 1000).toFixed(2));

      const textLen = String(room.currentQuestion?.question || '').length;
      if (room.rules.displayMode === 'typewriter') {
        const progressed = Math.floor((Math.max(0, now - (room.revealSegmentStartedAt || now)) / 1000) * room.revealCharsPerSec);
        room.revealBaseCount = Math.min(textLen, Math.max(1, room.revealBaseCount + progressed));
      } else {
        room.revealBaseCount = textLen;
      }

      room.phase = 'answering_ready';
      room.buzzPlayerKey = player.key;
      room.buzzTeamIndex = player.teamIndex;
      room.phaseEndsAt = now + ANSWER_READY_MS;
      room.lastTimerSecond = null;
      room.updatedAt = now;
      room.lastAction = {
        id: this.nextEventId(),
        type: 'player_buzzed',
        at: now,
        playerKey: player.key,
        playerName: player.name,
        teamIndex: player.teamIndex,
      };
      return room;
    }

    confirmAnswerReady({ code, playerKey }) {
      const room = this.requireRoom(code);
      if (room.status !== 'playing' || room.phase !== 'answering_ready') {
        throw new Error('現在「答える」待機中ではありません。');
      }
      if (room.buzzPlayerKey !== playerKey) {
        throw new Error('解答権がありません。');
      }

      const now = this.now();
      room.phase = 'answering_choices';
      room.phaseEndsAt = now + ANSWER_CHOICE_MS;
      room.lastTimerSecond = null;
      room.updatedAt = now;
      room.lastAction = {
        id: this.nextEventId(),
        type: 'answer_choices_opened',
        at: now,
        playerKey,
      };
      return room;
    }

    submitAnswer({ code, playerKey, answerText }) {
      const room = this.requireRoom(code);
      if (room.status !== 'playing' || room.phase !== 'answering_choices') {
        throw new Error('現在は選択肢の解答受付中ではありません。');
      }
      if (room.buzzPlayerKey !== playerKey) {
        throw new Error('解答権がありません。');
      }
      const player = this.requirePlayer(room, playerKey);
      const trimmed = String(answerText || '').trim();
      if (!trimmed) throw new Error('選択肢を選んでください。');

      const isCorrect = this.answerChecker(room.currentQuestion, trimmed, 'easy');
      if (isCorrect) {
        room.teams[player.teamIndex].score = roundScore(room.teams[player.teamIndex].score + 1);
        player.score = roundScore(player.score + 1);
        player.correctCount += 1;

        this.completeRound(room, {
          winnerPlayerKey: player.key,
          winnerName: player.name,
          winnerTeamIndex: player.teamIndex,
          buzzTimeSec: room.lastBuzzTimeSec,
          reason: 'correct',
        });
      } else {
        this.handleMissOrTimeout(room, player, 'wrong');
      }
      return { room, isCorrect };
    }

    handleMissOrTimeout(room, player, missReason) {
      const now = this.now();
      const penalty = room.rules.missPenalty || 0;
      if (penalty > 0 && player.teamIndex >= 0) {
        room.teams[player.teamIndex].score = roundScore(room.teams[player.teamIndex].score - penalty);
        player.score = roundScore(player.score - penalty);
      }
      player.missCount += 1;

      room.lockedTeamIndex = player.teamIndex;
      room.buzzPlayerKey = null;
      room.buzzTeamIndex = null;

      if (room.roundBuzzBudgetMs <= 300) {
        this.completeRound(room, {
          winnerPlayerKey: null,
          winnerName: null,
          winnerTeamIndex: null,
          buzzTimeSec: null,
          reason: 'budget_exhausted',
        });
        return;
      }

      room.phase = 'buzzing';
      room.buzzSegmentStartedAt = now;
      room.revealSegmentStartedAt = now;
      room.phaseEndsAt = now + Math.min(NO_BUZZ_LIMIT_MS, room.roundBuzzBudgetMs);
      room.lastTimerSecond = null;
      room.updatedAt = now;
      room.lastAction = {
        id: this.nextEventId(),
        type: missReason === 'answer_timeout' ? 'answer_timeout' : 'player_wrong',
        at: now,
        playerName: player.name,
        teamIndex: player.teamIndex,
      };
    }

    completeRound(room, info) {
      const now = this.now();
      const q = room.currentQuestion;
      const resultRecord = {
        roundNumber: room.roundNumber,
        isSuddenDeath: room.isSuddenDeath,
        question: q.question,
        answer: q.answer,
        explanation: q.explanation || `正解は「${q.answer}」です。`,
        winnerTeamIndex: info.winnerTeamIndex ?? null,
        winnerTeamName: info.winnerTeamIndex !== null && info.winnerTeamIndex !== undefined
          ? room.teams[info.winnerTeamIndex].name
          : null,
        winnerName: info.winnerName || null,
        buzzTimeSec: info.buzzTimeSec ?? null,
        reason: info.reason,
      };

      room.history.push(resultRecord);
      room.roundResult = resultRecord;
      room.buzzPlayerKey = null;
      room.buzzTeamIndex = null;
      room.phase = 'round_result';
      room.phaseEndsAt = now + ROUND_RESULT_MS;
      room.lastTimerSecond = null;
      room.updatedAt = now;
      room.lastAction = {
        id: this.nextEventId(),
        type: 'round_ended',
        at: now,
        reason: info.reason,
        winnerTeamIndex: resultRecord.winnerTeamIndex,
      };
    }

    advanceAfterResult({ code, playerKey }) {
      const room = this.requireRoom(code);
      if (playerKey) {
        const player = this.requirePlayer(room, playerKey);
        if (!player.isHost) throw new Error('次の問題へ手動スキップできるのはホストのみです。');
      }
      if (room.status !== 'playing' || room.phase !== 'round_result') return room;

      const eligibleIndices = room.isSuddenDeath
        ? [...room.suddenDeathTeamIndices]
        : Array.from({ length: room.rules.teamCount }, (_, i) => i);

      if (room.roundNumber >= room.rules.questionCount) {
        const maxScore = Math.max(...eligibleIndices.map(i => room.teams[i].score));
        const topTeams = eligibleIndices.filter(i => room.teams[i].score === maxScore);

        if (topTeams.length === 1) {
          this.finishGame(room, topTeams[0]);
          return room;
        }

        room.isSuddenDeath = true;
        room.suddenDeathTeamIndices = topTeams;
        this.startNextRound(room, 'sudden_death_started');
        return room;
      }

      this.startNextRound(room, 'round_started');
      return room;
    }

    finishGame(room, winnerTeamIndex) {
      room.status = 'finished';
      room.phase = 'finished';
      room.winnerTeamIndex = winnerTeamIndex;
      room.phaseEndsAt = null;
      room.lastTimerSecond = null;
      room.updatedAt = this.now();
      room.lastAction = {
        id: this.nextEventId(),
        type: 'game_ended',
        at: this.now(),
        winnerTeamIndex,
      };
    }

    tick(code) {
      const room = this.getRoom(code);
      if (!room || room.status !== 'playing') {
        return { changed: false, timerChanged: false, remainingSeconds: null, room };
      }

      const now = this.now();
      const remainingSeconds = this.getRemainingSeconds(room);
      let timerChanged = false;
      if (room.lastTimerSecond !== remainingSeconds) {
        room.lastTimerSecond = remainingSeconds;
        timerChanged = true;
      }

      if (!room.phaseEndsAt || now < room.phaseEndsAt) {
        return { changed: false, timerChanged, remainingSeconds, room };
      }

      if (room.phase === 'buzzing') {
        const segElapsedMs = Math.max(0, now - (room.buzzSegmentStartedAt || now));
        room.roundBuzzElapsedMs += segElapsedMs;
        room.roundBuzzBudgetMs = Math.max(0, room.roundBuzzBudgetMs - segElapsedMs);
        this.completeRound(room, {
          winnerPlayerKey: null,
          winnerName: null,
          winnerTeamIndex: null,
          buzzTimeSec: null,
          reason: 'timeout',
        });
        return { changed: true, timerChanged: true, remainingSeconds: this.getRemainingSeconds(room), room };
      }

      if (room.phase === 'answering_ready') {
        if (room.buzzPlayerKey) {
          this.confirmAnswerReady({ code: room.code, playerKey: room.buzzPlayerKey });
        } else {
          this.completeRound(room, { reason: 'timeout' });
        }
        return { changed: true, timerChanged: true, remainingSeconds: this.getRemainingSeconds(room), room };
      }

      if (room.phase === 'answering_choices') {
        const player = room.players.find(p => p.key === room.buzzPlayerKey);
        if (player) {
          this.handleMissOrTimeout(room, player, 'answer_timeout');
        } else {
          this.completeRound(room, { reason: 'timeout' });
        }
        return { changed: true, timerChanged: true, remainingSeconds: this.getRemainingSeconds(room), room };
      }

      if (room.phase === 'round_result') {
        this.advanceAfterResult({ code: room.code });
        return { changed: true, timerChanged: true, remainingSeconds: this.getRemainingSeconds(room), room };
      }

      return { changed: false, timerChanged, remainingSeconds, room };
    }

    sendStamp({ code, playerKey, stamp }) {
      const room = this.requireRoom(code);
      const player = this.requirePlayer(room, playerKey);
      if (!ALLOWED_QUIZ_STAMPS.includes(stamp)) throw new Error('無効なスタンプです。');

      const entry = {
        id: this.nextEventId(),
        playerName: player.name,
        teamIndex: player.teamIndex,
        teamName: player.teamIndex >= 0 ? room.teams[player.teamIndex].name : '観戦',
        stamp,
        createdAt: this.now(),
      };
      room.stamps.push(entry);
      room.stamps = room.stamps.slice(-25);
      room.updatedAt = this.now();
      return { room, entry };
    }

    buildSnapshot(codeOrRoom, viewerPlayerKey) {
      const room = typeof codeOrRoom === 'string' ? this.requireRoom(codeOrRoom) : codeOrRoom;
      const now = this.now();
      const viewer = room.players.find(p => p.key === viewerPlayerKey) || null;
      const isSpectator = viewer ? viewer.teamIndex === -1 : false;
      const isAnsweringPhase = room.phase === 'answering_ready' || room.phase === 'answering_choices';
      const isAnsweringSelf = room.phase === 'answering_choices' && room.buzzPlayerKey === viewerPlayerKey;
      const isChoiceQuestion = Boolean(room.currentQuestion && room.currentQuestion.isChoiceQuestion);

      // 観戦者 および 「次のうち〜」等の選択問題では、早押し後も問題文を隠さない
      const hideQuestionNow = Boolean(
        room.rules.hideQuestionOnBuzz && isAnsweringPhase && !isSpectator && !isChoiceQuestion
      );

      // 選択肢を渡す対象：解答者本人、観戦者（解答フェイズ）、または選択問題出題中
      const canReceiveChoices =
        isAnsweringSelf ||
        (isSpectator && isAnsweringPhase) ||
        (isChoiceQuestion && (room.phase === 'buzzing' || isAnsweringPhase));

      let publicQuestion = null;
      if (room.currentQuestion && room.status === 'playing') {
        const q = room.currentQuestion;
        publicQuestion = {
          question: hideQuestionNow ? '' : q.question,
          hiddenByRule: hideQuestionNow,
          isChoiceQuestion,
          totalChars: String(q.question || '').length,
          revealBaseCount: room.revealBaseCount,
          revealCharsPerSec: room.revealCharsPerSec,
          revealElapsedMs: room.phase === 'buzzing'
            ? Math.max(0, now - (room.revealSegmentStartedAt || now))
            : 0,
          hintIcons: hideQuestionNow ? [] : (q.hintIcons || []),
          choices: canReceiveChoices ? [...(q.choices || [])] : [],
          choiceDetails: canReceiveChoices ? (q.choiceDetails || []).map(c => ({ ...c })) : [],
        };
      }

      const activeTeams = room.teams.slice(0, room.rules.teamCount).map(t => ({
        index: t.index,
        name: t.name,
        color: t.color,
        score: t.score,
        memberCount: room.players.filter(p => p.teamIndex === t.index).length,
      }));

      const buzzPlayer = room.players.find(p => p.key === room.buzzPlayerKey) || null;

      return {
        roomCode: room.code,
        status: room.status,
        phase: room.phase,
        rules: { ...room.rules },
        roundNumber: room.roundNumber,
        isSuddenDeath: room.isSuddenDeath,
        suddenDeathTeamIndices: [...room.suddenDeathTeamIndices],
        teams: activeTeams,
        players: room.players.map(p => ({
          id: p.id,
          name: p.name,
          teamIndex: p.teamIndex,
          isHost: p.isHost,
          connected: p.connected,
          score: p.score,
          correctCount: p.correctCount,
          missCount: p.missCount,
          isSelf: p.key === viewerPlayerKey,
        })),
        self: viewer ? {
          id: viewer.id,
          name: viewer.name,
          teamIndex: viewer.teamIndex,
          isHost: viewer.isHost,
          isBuzzing: room.buzzPlayerKey === viewer.key,
        } : null,
        lockedTeamIndex: room.lockedTeamIndex,
        buzzTeamIndex: room.buzzTeamIndex,
        buzzPlayerName: buzzPlayer ? buzzPlayer.name : null,
        remainingSeconds: room.status === 'playing' ? this.getRemainingSeconds(room) : null,
        remainingMs: room.phaseEndsAt ? Math.max(0, room.phaseEndsAt - now) : 0,
        roundBuzzBudgetSeconds: Math.ceil(room.roundBuzzBudgetMs / 1000),
        question: publicQuestion,
        roundResult: room.phase === 'round_result' ? room.roundResult : null,
        winnerTeamIndex: room.winnerTeamIndex,
        history: room.status === 'finished' ? room.history : [],
        stamps: room.stamps,
        lastAction: room.lastAction,
      };
    }

    getRemainingSeconds(room) {
      if (!room.phaseEndsAt) return 0;
      return Math.max(0, Math.ceil((room.phaseEndsAt - this.now()) / 1000));
    }

    normalizeRules(rules) {
      const r = rules || {};
      const teamCount = Math.round(clampNumber(r.teamCount, 2, 6, DEFAULT_QUIZ_RULES.teamCount));
      const validKinds = ['all', 'data_mix', 'data_char', 'data_weapon', 'variety', 'bgm'];
      const kind = validKinds.includes(r.kind) ? r.kind : DEFAULT_QUIZ_RULES.kind;
      const questionCount = Math.round(clampNumber(r.questionCount, 1, 100, DEFAULT_QUIZ_RULES.questionCount));
      const displayMode = r.displayMode === 'instant' ? 'instant' : 'typewriter';
      const hideQuestionOnBuzz = r.hideQuestionOnBuzz === undefined ? true : Boolean(r.hideQuestionOnBuzz);
      const missPenalty = roundScore(clampNumber(r.missPenalty, 0, 100, DEFAULT_QUIZ_RULES.missPenalty));

      return { teamCount, kind, questionCount, displayMode, hideQuestionOnBuzz, missPenalty };
    }

    createPlayer({ name, teamIndex, isHost }) {
      const key = generateUUID();
      return {
        id: key.slice(0, 8),
        key,
        name,
        teamIndex,
        isHost: !!isHost,
        connected: true,
        score: 0,
        correctCount: 0,
        missCount: 0,
      };
    }

    generateRoomCode() {
      for (let attempt = 0; attempt < 20; attempt++) {
        let code = '';
        for (let i = 0; i < 6; i++) {
          code += CODE_ALPHABET[Math.floor(this.random() * CODE_ALPHABET.length)];
        }
        if (!this.rooms.has(code)) return code;
      }
      return generateUUID().replace(/-/g, '').slice(0, 6).toUpperCase();
    }

    getRoom(code) {
      if (!code) return null;
      return this.rooms.get(String(code).trim().toUpperCase()) || null;
    }

    requireRoom(code) {
      const room = this.getRoom(code);
      if (!room) throw new Error('ルームが見つかりません。コードを確認してください。');
      return room;
    }

    requirePlayer(room, playerKey) {
      const p = room.players.find(entry => entry.key === playerKey);
      if (!p) throw new Error('プレイヤー情報が見つかりません。');
      return p;
    }

    nextEventId() {
      return this._eventId++;
    }
  }

  return {
    QuizRoomManager,
    ALLOWED_QUIZ_STAMPS,
    DEFAULT_QUIZ_RULES,
    QUIZ_TEAM_COLORS,
  };
});
