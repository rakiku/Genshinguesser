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
    kind: 'all',               // 'all' | 'data_mix' | 'data_char' | 'data_weapon' | 'variety' | 'bgm'
    questionCount: 10,         // 1〜100
    displayMode: 'typewriter', // 'typewriter' | 'instant'
    hideQuestionOnBuzz: true,  // true | false
    missPenalty: 0,            // 0〜100
    lifeLimit: 0,              // 0 = 無制限, 1〜20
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

  const NO_BUZZ_LIMIT_MS = 20000;
  const ROUND_BUZZ_BUDGET_MS = 30000;
  const MEDIA_PRELOAD_TIMEOUT_MS = 5000;
  const BGM_START_DELAY_MS = 3000;
  const BGM_SYNC_LEAD_MS = 350;
  const ANSWER_READY_MS = 3000;
  const ANSWER_CHOICE_MS = 7000;
  const ROUND_RESULT_MS = 5000;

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
    if (q.showChoicesBeforeBuzz) return true;
    if (q.kind !== 'variety' && q.kind !== 'bgm') return false;
    const text = String(q.question || '');
    return /(^次のうち|次の.*うち|間違っているのは|正しいのは)/.test(text);
  }

  function isBgmQuestion(q) {
    return Boolean(q && (q.kind === 'bgm' || (q.media && q.media.audioUrl)));
  }

  function hasQuestionMediaAssets(q) {
    return Boolean(q && q.media && (q.media.imageUrl || q.media.audioUrl || q.media.videoUrl));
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
        joinedOrder: 1,
      });

      const teams = Array.from({ length: 6 }, (_, i) => ({
        index: i,
        name: `チーム${i + 1}`,
        color: QUIZ_TEAM_COLORS[i],
        score: 0,
        life: null,
        eliminated: false,
        handicapScore: 0,
        handicapLife: 0,
        scoreMultiplier: 1,
      }));

      const room = {
        code: this.generateRoomCode(),
        epoch: 1,
        rules: normalizedRules,
        status: 'lobby',
        phase: 'lobby',
        teams,
        players: [host],
        hostKey: host.key,
        _nextJoinOrder: 2,

        roundNumber: 0,
        isSuddenDeath: false,
        suddenDeathTeamIndices: [],
        usedQuestionKeys: new Set(),

        currentQuestion: null,
        readyPlayerKeys: new Set(),
        lockedTeamIndex: null,
        wrongChoicesByTeam: {},
        roundMissLog: [],
        buzzRecordsByTeam: {},
        buzzPhaseId: 1,
        currentPhaseWinnerTimeSec: null,
        currentPhaseFirstBuzzAt: null,

        buzzPlayerKey: null,
        buzzTeamIndex: null,

        roundBuzzBudgetMs: ROUND_BUZZ_BUDGET_MS,
        roundBuzzElapsedMs: 0,
        buzzSegmentStartedAt: null,
        bgmDelayEndsAt: null,
        bgmPlayStartAt: null,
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
        count: room.players.filter(p => p.teamIndex === idx && p.connected).length,
      }));
      counts.sort((a, b) => a.count - b.count || a.idx - b.idx);
      const assignedTeam = counts[0].idx;

      const defaultName = `プレイヤー${room.players.length + 1}`;
      const guest = this.createPlayer({
        name: sanitizeName(playerName, defaultName),
        teamIndex: assignedTeam,
        isHost: false,
        joinedOrder: room._nextJoinOrder++,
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
      room.readyPlayerKeys?.delete(playerKey);

      if (room.status === 'lobby') {
        room.players.splice(idx, 1);
      } else {
        player.connected = false;
        if (room.status === 'playing' && room.buzzPlayerKey === player.key) {
          this.handleMissOrTimeout(room, player, 'left', null);
        } else if (room.status === 'playing' && room.phase === 'preparing') {
          this.checkAndActivateBuzzingIfReady(room);
        }
      }

      if (room.players.filter(p => p.connected).length === 0) {
        this.rooms.delete(room.code);
        return { deleted: true, room: null };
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
      room.readyPlayerKeys?.delete(playerKey);

      if (room.status === 'lobby' && !player.isHost) {
        room.players = room.players.filter(p => p.key !== playerKey);
      } else if (room.status === 'playing' && room.buzzPlayerKey === player.key) {
        this.handleMissOrTimeout(room, player, 'left', null);
      } else if (room.status === 'playing' && room.phase === 'preparing') {
        this.checkAndActivateBuzzingIfReady(room);
      }
      room.updatedAt = this.now();
      room.lastAction = { id: this.nextEventId(), type: 'player_disconnected', at: this.now(), playerName: player.name };
      return room;
    }

    kickPlayer({ code, playerKey, targetPlayerId }) {
      const room = this.requireRoom(code);
      const host = this.requirePlayer(room, playerKey);
      if (!host.isHost) throw new Error('プレイヤーをキックできるのはホストのみです。');

      const idx = room.players.findIndex(p => p.id === targetPlayerId);
      if (idx < 0) throw new Error('対象のプレイヤーが見つかりません。');
      const target = room.players[idx];
      if (target.key === host.key) throw new Error('自分自身はキックできません。');

      room.readyPlayerKeys?.delete(target.key);

      if (room.status === 'playing' && room.buzzPlayerKey === target.key) {
        const now = this.now();
        const isBgm = isBgmQuestion(room.currentQuestion);
        const waitMs = (room.bgmDelayEndsAt && now < room.bgmDelayEndsAt) ? (room.bgmDelayEndsAt - now) : 0;
        room.buzzPlayerKey = null;
        room.buzzTeamIndex = null;
        room.buzzPhaseId = (room.buzzPhaseId || 1) + 1;
        room.currentPhaseWinnerTimeSec = null;
        room.currentPhaseFirstBuzzAt = null;
        room.phase = 'buzzing';
        room.buzzSegmentStartedAt = waitMs > 0 ? room.bgmDelayEndsAt : now;
        room.revealSegmentStartedAt = now;
        room.phaseEndsAt = waitMs > 0
          ? (room.bgmDelayEndsAt + room.roundBuzzBudgetMs)
          : (now + (isBgm ? room.roundBuzzBudgetMs : Math.min(NO_BUZZ_LIMIT_MS, room.roundBuzzBudgetMs)));
        room.lastTimerSecond = null;
      }

      room.players.splice(idx, 1);
      if (room.status === 'playing' && room.phase === 'preparing') {
        this.checkAndActivateBuzzingIfReady(room);
      }

      room.updatedAt = this.now();
      room.lastAction = {
        id: this.nextEventId(),
        type: 'player_kicked',
        at: this.now(),
        targetName: target.name,
      };
      return { room, kickedPlayerKey: target.key, kickedPlayerName: target.name };
    }

    pickNextHost(room, excludeKey) {
      const candidates = room.players.filter(p => p.key !== excludeKey && p.connected);
      if (candidates.length === 0) return null;
      candidates.sort((a, b) => {
        const aPlay = a.teamIndex >= 0 ? 0 : 1;
        const bPlay = b.teamIndex >= 0 ? 0 : 1;
        if (aPlay !== bPlay) return aPlay - bPlay;
        return (a.joinedOrder || 0) - (b.joinedOrder || 0);
      });
      return candidates[0];
    }

    transferHost({ code, playerKey, targetPlayerId }) {
      const room = this.requireRoom(code);
      const currentHost = this.requirePlayer(room, playerKey);
      if (!currentHost.isHost) throw new Error('ホスト権限を譲れるのは現在のホストのみです。');

      const target = room.players.find(p => p.id === targetPlayerId && p.connected);
      if (!target) throw new Error('譲渡先のプレイヤーが見つかりません（接続中のプレイヤーを選択してください）。');
      if (target.key === currentHost.key) throw new Error('自分自身には譲渡できません。');

      currentHost.isHost = false;
      target.isHost = true;
      room.hostKey = target.key;
      room.epoch = (room.epoch || 1) + 1;
      room.updatedAt = this.now();
      room.lastAction = {
        id: this.nextEventId(),
        type: 'host_transferred',
        at: this.now(),
        newHostName: target.name,
      };
      return { room, newHostKey: target.key, newHostId: target.id, newEpoch: room.epoch };
    }

    exportRoomState(code) {
      const room = this.requireRoom(code);
      const now = this.now();
      return {
        code: room.code,
        epoch: room.epoch || 1,
        rules: { ...room.rules },
        status: room.status,
        phase: room.phase,
        teams: room.teams.map(t => ({ ...t, color: { ...t.color } })),
        players: room.players.map(p => ({ ...p })),
        hostKey: room.hostKey,
        _nextJoinOrder: room._nextJoinOrder,

        roundNumber: room.roundNumber,
        isSuddenDeath: room.isSuddenDeath,
        suddenDeathTeamIndices: [...room.suddenDeathTeamIndices],
        usedQuestionKeys: Array.from(room.usedQuestionKeys || []),

        currentQuestion: room.currentQuestion ? JSON.parse(JSON.stringify(room.currentQuestion)) : null,
        readyPlayerKeys: Array.from(room.readyPlayerKeys || []),
        lockedTeamIndex: room.lockedTeamIndex,
        wrongChoicesByTeam: JSON.parse(JSON.stringify(room.wrongChoicesByTeam || {})),
        roundMissLog: [...(room.roundMissLog || [])],
        buzzRecordsByTeam: JSON.parse(JSON.stringify(room.buzzRecordsByTeam || {})),
        buzzPhaseId: room.buzzPhaseId || 1,
        currentPhaseWinnerTimeSec: room.currentPhaseWinnerTimeSec,
        firstBuzzElapsedMs: room.currentPhaseFirstBuzzAt ? Math.max(0, now - room.currentPhaseFirstBuzzAt) : 0,

        buzzPlayerKey: room.buzzPlayerKey,
        buzzTeamIndex: room.buzzTeamIndex,

        roundBuzzBudgetMs: room.roundBuzzBudgetMs,
        roundBuzzElapsedMs: room.roundBuzzElapsedMs,
        bgmDelayRemainingMs: room.bgmDelayEndsAt ? Math.max(0, room.bgmDelayEndsAt - now) : 0,
        bgmPlayStartOffsetMs: room.bgmPlayStartAt ? (room.bgmPlayStartAt - now) : null,
        buzzSegmentElapsedMs: (room.phase === 'buzzing' && (!room.bgmDelayEndsAt || now >= room.bgmDelayEndsAt))
          ? Math.max(0, now - (room.buzzSegmentStartedAt || now))
          : 0,
        lastBuzzTimeSec: room.lastBuzzTimeSec,

        revealBaseCount: room.revealBaseCount,
        revealCharsPerSec: room.revealCharsPerSec,
        revealSegmentElapsedMs: room.phase === 'buzzing' ? Math.max(0, now - (room.revealSegmentStartedAt || now)) : 0,

        remainingMs: room.phaseEndsAt ? Math.max(0, room.phaseEndsAt - now) : null,
        roundResult: room.roundResult ? { ...room.roundResult } : null,
        history: [...(room.history || [])],
        stamps: [...(room.stamps || [])],
        winnerTeamIndex: room.winnerTeamIndex,
        createdAt: room.createdAt,
      };
    }

    importRoomState(state, myPlayerKey, nextEpoch) {
      const now = this.now();
      const players = (state.players || []).map(p => ({
        ...p,
        isHost: p.key === myPlayerKey,
        connected: p.key === myPlayerKey ? true : p.connected,
      }));
      const bgmDelayEndsAt = (state.bgmDelayRemainingMs && state.bgmDelayRemainingMs > 0)
        ? now + state.bgmDelayRemainingMs
        : null;
      const bgmPlayStartAt = (state.bgmPlayStartOffsetMs !== null && state.bgmPlayStartOffsetMs !== undefined)
        ? (now + state.bgmPlayStartOffsetMs)
        : null;

      const room = {
        code: state.code,
        epoch: nextEpoch || state.epoch || 1,
        rules: this.normalizeRules(state.rules),
        status: state.status,
        phase: state.phase,
        teams: (state.teams || []).map(t => ({ ...t })),
        players,
        hostKey: myPlayerKey,
        _nextJoinOrder: state._nextJoinOrder || players.length + 1,

        roundNumber: state.roundNumber || 0,
        isSuddenDeath: Boolean(state.isSuddenDeath),
        suddenDeathTeamIndices: [...(state.suddenDeathTeamIndices || [])],
        usedQuestionKeys: new Set(state.usedQuestionKeys || []),

        currentQuestion: state.currentQuestion || null,
        readyPlayerKeys: new Set(state.readyPlayerKeys || []),
        lockedTeamIndex: state.lockedTeamIndex ?? null,
        wrongChoicesByTeam: state.wrongChoicesByTeam || {},
        roundMissLog: state.roundMissLog || [],
        buzzRecordsByTeam: state.buzzRecordsByTeam || {},
        buzzPhaseId: state.buzzPhaseId || 1,
        currentPhaseWinnerTimeSec: state.currentPhaseWinnerTimeSec ?? null,
        currentPhaseFirstBuzzAt: state.currentPhaseWinnerTimeSec !== null && state.currentPhaseWinnerTimeSec !== undefined
          ? now - (state.firstBuzzElapsedMs || 0)
          : null,

        buzzPlayerKey: state.buzzPlayerKey || null,
        buzzTeamIndex: state.buzzTeamIndex ?? null,

        roundBuzzBudgetMs: state.roundBuzzBudgetMs ?? ROUND_BUZZ_BUDGET_MS,
        roundBuzzElapsedMs: state.roundBuzzElapsedMs ?? 0,
        bgmDelayEndsAt,
        bgmPlayStartAt,
        buzzSegmentStartedAt: bgmDelayEndsAt || (now - (state.buzzSegmentElapsedMs || 0)),
        lastBuzzTimeSec: state.lastBuzzTimeSec ?? null,

        revealBaseCount: state.revealBaseCount || 1,
        revealCharsPerSec: state.revealCharsPerSec || 9,
        revealSegmentStartedAt: now - (state.revealSegmentElapsedMs || 0),

        phaseEndsAt: state.remainingMs !== null && state.remainingMs !== undefined
          ? now + Math.max(500, state.remainingMs)
          : null,
        lastTimerSecond: null,
        roundResult: state.roundResult || null,
        history: state.history || [],
        stamps: state.stamps || [],
        winnerTeamIndex: state.winnerTeamIndex ?? null,

        createdAt: state.createdAt || now,
        updatedAt: now,
        lastAction: { id: this.nextEventId(), type: 'host_migrated', at: now },
      };

      this.rooms.set(room.code, room);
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

    setTeamHandicap({ code, playerKey, teamIndex, handicapScore, handicapLife, scoreMultiplier }) {
      const room = this.requireRoom(code);
      const player = this.requirePlayer(room, playerKey);
      if (!player.isHost) throw new Error('ハンデを設定できるのはホストのみです。');
      if (room.status !== 'lobby') throw new Error('ハンデはロビー待機中のみ変更できます。');

      const tIdx = Number(teamIndex);
      if (!Number.isInteger(tIdx) || tIdx < 0 || tIdx >= room.rules.teamCount) {
        throw new Error('無効なチームです。');
      }

      const team = room.teams[tIdx];
      team.handicapScore = roundScore(clampNumber(handicapScore, -50, 50, team.handicapScore || 0));
      team.handicapLife = Math.round(clampNumber(handicapLife, -5, 10, team.handicapLife || 0));
      team.scoreMultiplier = roundScore(clampNumber(scoreMultiplier, 0.1, 10, team.scoreMultiplier || 1));

      room.updatedAt = this.now();
      room.lastAction = { id: this.nextEventId(), type: 'handicap_updated', at: this.now(), teamIndex: tIdx };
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
            count: room.players.filter(m => m.teamIndex === idx && m.connected).length,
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

      const participants = room.players.filter(p => p.teamIndex >= 0 && p.connected);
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

      room.teams.forEach(t => {
        t.score = t.handicapScore || 0;
        t.life = room.rules.lifeLimit > 0
          ? Math.max(1, room.rules.lifeLimit + (t.handicapLife || 0))
          : null;
        t.eliminated = false;
      });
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
      room.readyPlayerKeys = new Set();
      room.lockedTeamIndex = null;
      room.wrongChoicesByTeam = {};
      room.roundMissLog = [];
      room.buzzRecordsByTeam = {};
      room.buzzPhaseId = 1;
      room.currentPhaseWinnerTimeSec = null;
      room.currentPhaseFirstBuzzAt = null;
      room.buzzPlayerKey = null;
      room.buzzTeamIndex = null;
      room.bgmDelayEndsAt = null;
      room.bgmPlayStartAt = null;
      room.phaseEndsAt = null;
      room.lastTimerSecond = null;
      room.roundResult = null;
      room.isSuddenDeath = false;
      room.suddenDeathTeamIndices = [];
      room.winnerTeamIndex = null;
      room.teams.forEach(t => {
        t.eliminated = false;
        t.life = null;
      });
      room.updatedAt = this.now();
      room.lastAction = { id: this.nextEventId(), type: 'returned_to_lobby', at: this.now() };
      return room;
    }

    startNextRound(room, actionType = 'round_started') {
      const q = this.questionGenerator(room.rules, room.usedQuestionKeys);
      if (!q) throw new Error('問題の生成に失敗しました（選択中のジャンルの問題が不足している可能性があります）。');
      if (q.uniqueKey) room.usedQuestionKeys.add(q.uniqueKey);

      q.isChoiceQuestion = detectChoiceQuestion(q);

      const text = String(q.question || '');
      const charsPerSec = text.length > 70
        ? Math.min(20, Math.max(10, Math.ceil(text.length / 8)))
        : 9;

      const now = this.now();
      const isBgm = isBgmQuestion(q);
      const needsPreload = hasQuestionMediaAssets(q);

      room.roundNumber += 1;
      room.currentQuestion = q;
      room.readyPlayerKeys = new Set();
      room.lockedTeamIndex = null;
      room.wrongChoicesByTeam = {};
      room.roundMissLog = [];
      room.buzzRecordsByTeam = {};
      room.buzzPhaseId = 1;
      room.currentPhaseWinnerTimeSec = null;
      room.currentPhaseFirstBuzzAt = null;
      room.buzzPlayerKey = null;
      room.buzzTeamIndex = null;
      room.roundResult = null;

      room.roundBuzzBudgetMs = ROUND_BUZZ_BUDGET_MS;
      room.roundBuzzElapsedMs = 0;
      room.lastBuzzTimeSec = null;
      room.revealBaseCount = room.rules.displayMode === 'instant' ? text.length : 1;
      room.revealCharsPerSec = charsPerSec;
      room.lastTimerSecond = null;
      room.updatedAt = now;

      if (needsPreload) {
        room.phase = 'preparing';
        room.bgmDelayEndsAt = null;
        room.bgmPlayStartAt = null;
        room.buzzSegmentStartedAt = null;
        room.revealSegmentStartedAt = null;
        room.phaseEndsAt = now + MEDIA_PRELOAD_TIMEOUT_MS;
        room.lastAction = {
          id: this.nextEventId(),
          type: actionType,
          at: now,
          roundNumber: room.roundNumber,
        };
      } else {
        this.activateBuzzingPhase(room, now, isBgm, actionType);
      }
    }

    markMediaReady({ code, playerKey }) {
      const room = this.getRoom(code);
      if (!room || room.status !== 'playing') return { room, activated: false };
      if (!room.readyPlayerKeys) room.readyPlayerKeys = new Set();
      if (playerKey) room.readyPlayerKeys.add(playerKey);

      if (room.phase === 'preparing') {
        const activated = this.checkAndActivateBuzzingIfReady(room);
        return { room, activated };
      }
      return { room, activated: false };
    }

    checkAndActivateBuzzingIfReady(room) {
      if (!room || room.status !== 'playing' || room.phase !== 'preparing') return false;
      const connectedPlayers = room.players.filter(p => p.connected);
      if (connectedPlayers.length === 0) return false;
      const allReady = connectedPlayers.every(p => room.readyPlayerKeys && room.readyPlayerKeys.has(p.key));
      if (!allReady) return false;

      const now = this.now();
      const isBgm = isBgmQuestion(room.currentQuestion);
      this.activateBuzzingPhase(room, now, isBgm, 'buzzing_started');
      return true;
    }

    activateBuzzingPhase(room, now, isBgm, actionType = 'buzzing_started') {
      const bgmDelayEndsAt = isBgm ? (now + BGM_START_DELAY_MS) : null;
      const bgmPlayStartAt = isBgm ? (now + BGM_START_DELAY_MS + BGM_SYNC_LEAD_MS) : null;

      room.phase = 'buzzing';
      room.bgmDelayEndsAt = bgmDelayEndsAt;
      room.bgmPlayStartAt = bgmPlayStartAt;
      room.buzzSegmentStartedAt = isBgm ? (bgmPlayStartAt || bgmDelayEndsAt) : now;
      room.revealSegmentStartedAt = now;
      room.phaseEndsAt = isBgm
        ? ((bgmPlayStartAt || bgmDelayEndsAt) + ROUND_BUZZ_BUDGET_MS)
        : (now + Math.min(NO_BUZZ_LIMIT_MS, room.roundBuzzBudgetMs));
      room.lastTimerSecond = null;
      room.updatedAt = now;
      room.lastAction = {
        id: this.nextEventId(),
        type: actionType,
        at: now,
        roundNumber: room.roundNumber,
        bgmPlayStartAt,
      };
    }

    submitBuzz({ code, playerKey, clientBuzzPhaseId }) {
      const room = this.requireRoom(code);
      if (room.status !== 'playing') {
        throw new Error('現在はプレイ中ではありません。');
      }
      if (room.phase === 'preparing' || room.phase === 'round_result' || room.phase === 'finished') {
        return room;
      }

      const now = this.now();
      const bgmGateMs = room.bgmPlayStartAt || room.bgmDelayEndsAt;
      if (room.phase === 'buzzing' && bgmGateMs && now < bgmGateMs) {
        throw new Error('BGMの再生開始をお待ちください。');
      }

      const player = this.requirePlayer(room, playerKey);
      if (player.teamIndex < 0 || player.teamIndex >= room.rules.teamCount) {
        throw new Error('観戦者は早押しに参加できません。');
      }
      if (room.teams[player.teamIndex]?.eliminated) {
        throw new Error('ライフ0で脱落したため早押しできません。');
      }
      if (room.isSuddenDeath && !room.suddenDeathTeamIndices.includes(player.teamIndex)) {
        throw new Error('サドンデス対象外のチームのため回答できません。');
      }
      if (room.lockedTeamIndex === player.teamIndex) {
        throw new Error('お手付き中のため、他チームが誤答するまで回答できません。');
      }

      if (clientBuzzPhaseId && Number(clientBuzzPhaseId) !== room.buzzPhaseId) {
        return room;
      }

      if (room.phase === 'buzzing') {
        const segElapsedMs = Math.max(0, now - (room.buzzSegmentStartedAt || now));
        room.roundBuzzElapsedMs += segElapsedMs;
        room.roundBuzzBudgetMs = Math.max(0, room.roundBuzzBudgetMs - segElapsedMs);
        room.lastBuzzTimeSec = Number((room.roundBuzzElapsedMs / 1000).toFixed(2));

        room.currentPhaseWinnerTimeSec = room.lastBuzzTimeSec;
        room.currentPhaseFirstBuzzAt = now;
        room.buzzRecordsByTeam[player.teamIndex] = {
          playerName: player.name,
          timeSec: room.lastBuzzTimeSec,
          diffSec: 0,
          isWinner: true,
          buzzPhaseId: room.buzzPhaseId,
        };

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

      if (room.phase === 'answering_ready' || room.phase === 'answering_choices') {
        if (player.teamIndex === room.buzzTeamIndex) {
          return room;
        }
        const existing = room.buzzRecordsByTeam[player.teamIndex];
        if (existing && existing.buzzPhaseId === room.buzzPhaseId) {
          return room;
        }

        const winnerTime = room.currentPhaseWinnerTimeSec ?? room.lastBuzzTimeSec ?? 0;
        const diffSec = Number((Math.max(0, now - (room.currentPhaseFirstBuzzAt || now)) / 1000).toFixed(2));
        const timeSec = Number((winnerTime + diffSec).toFixed(2));

        room.buzzRecordsByTeam[player.teamIndex] = {
          playerName: player.name,
          timeSec,
          diffSec,
          isWinner: false,
          buzzPhaseId: room.buzzPhaseId,
        };
        room.updatedAt = now;
        room.lastAction = {
          id: this.nextEventId(),
          type: 'player_buzz_late',
          at: now,
          playerName: player.name,
          teamIndex: player.teamIndex,
          timeSec,
          diffSec,
        };
        return room;
      }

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

      const team = room.teams[player.teamIndex];
      const wrongList = room.wrongChoicesByTeam[player.teamIndex] || [];
      if (wrongList.includes(trimmed)) {
        throw new Error('この選択肢はすでにチーム内で誤答済みのため選べません。');
      }

      const isCorrect = this.answerChecker(room.currentQuestion, trimmed, 'easy');
      if (isCorrect) {
        const gain = roundScore(1 * (team.scoreMultiplier || 1));
        team.score = roundScore(team.score + gain);
        player.score = roundScore(player.score + gain);
        player.correctCount += 1;

        this.completeRound(room, {
          winnerPlayerKey: player.key,
          winnerName: player.name,
          winnerTeamIndex: player.teamIndex,
          buzzTimeSec: room.lastBuzzTimeSec,
          reason: 'correct',
        });
      } else {
        this.handleMissOrTimeout(room, player, 'wrong', trimmed);
      }
      return { room, isCorrect };
    }

    handleMissOrTimeout(room, player, missReason, selectedChoice = null) {
      const now = this.now();
      const tIdx = player.teamIndex;
      const team = tIdx >= 0 ? room.teams[tIdx] : null;
      const penalty = room.rules.missPenalty || 0;

      if (team && penalty > 0) {
        team.score = roundScore(team.score - penalty);
        player.score = roundScore(player.score - penalty);
      }
      player.missCount += 1;

      if (team && selectedChoice) {
        if (!room.wrongChoicesByTeam[tIdx]) room.wrongChoicesByTeam[tIdx] = [];
        if (!room.wrongChoicesByTeam[tIdx].includes(selectedChoice)) {
          room.wrongChoicesByTeam[tIdx].push(selectedChoice);
        }
      }

      if (team) {
        room.roundMissLog.push({
          teamIndex: tIdx,
          teamName: team.name,
          playerName: player.name,
          choice: selectedChoice || null,
          reason: missReason,
        });
      }

      let eliminatedNow = false;
      if (team && room.rules.lifeLimit > 0) {
        team.life = Math.max(0, (team.life ?? room.rules.lifeLimit) - 1);
        if (team.life === 0) {
          team.eliminated = true;
          eliminatedNow = true;
        }
      }

      room.lockedTeamIndex = tIdx;
      room.buzzPlayerKey = null;
      room.buzzTeamIndex = null;

      const activeTeams = room.teams.slice(0, room.rules.teamCount);
      const aliveTeams = activeTeams.filter(t => !t.eliminated);
      if (room.rules.lifeLimit > 0 && aliveTeams.length <= 1) {
        this.completeRound(room, {
          winnerPlayerKey: null,
          winnerName: null,
          winnerTeamIndex: null,
          buzzTimeSec: null,
          reason: 'elimination_end',
        });
        return;
      }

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

      room.buzzPhaseId = (room.buzzPhaseId || 1) + 1;
      room.currentPhaseWinnerTimeSec = null;
      room.currentPhaseFirstBuzzAt = null;
      room.bgmDelayEndsAt = null;

      const isBgm = isBgmQuestion(room.currentQuestion);
      room.phase = 'buzzing';
      room.buzzSegmentStartedAt = now;
      room.revealSegmentStartedAt = now;
      room.phaseEndsAt = now + (isBgm ? room.roundBuzzBudgetMs : Math.min(NO_BUZZ_LIMIT_MS, room.roundBuzzBudgetMs));
      room.lastTimerSecond = null;
      room.updatedAt = now;
      room.lastAction = {
        id: this.nextEventId(),
        type: missReason === 'answer_timeout' ? 'answer_timeout' : 'player_wrong',
        at: now,
        playerName: player.name,
        teamIndex: tIdx,
        eliminatedNow,
      };
    }

    completeRound(room, info) {
      const now = this.now();
      const q = room.currentQuestion;
      const isBgm = isBgmQuestion(q);
      const resultRecord = {
        roundNumber: room.roundNumber,
        isSuddenDeath: room.isSuddenDeath,
        question: q.question,
        answer: q.answer,
        explanation: q.explanation || `正解は「${q.answer}」です。`,
        media: q.media ? { ...q.media } : null,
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
      room.bgmDelayEndsAt = null;
      room.bgmPlayStartAt = null;
      room.phase = 'round_result';
      room.phaseEndsAt = isBgm ? null : (now + ROUND_RESULT_MS);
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

    startResultCountdown({ code, playerKey, reason }) {
      const room = this.requireRoom(code);
      const player = this.requirePlayer(room, playerKey);
      if (!player.isHost) throw new Error('次の問題への進行はホストのみ操作できます。');
      if (room.status !== 'playing' || room.phase !== 'round_result') return room;
      if (room.phaseEndsAt !== null) return room;

      const now = this.now();
      room.phaseEndsAt = now + ROUND_RESULT_MS;
      room.lastTimerSecond = null;
      room.updatedAt = now;
      room.lastAction = {
        id: this.nextEventId(),
        type: 'bgm_result_countdown_started',
        at: now,
        reason: reason || 'host',
      };
      return room;
    }

    advanceAfterResult({ code }) {
      const room = this.requireRoom(code);
      if (room.status !== 'playing' || room.phase !== 'round_result') return room;

      const activeTeams = room.teams.slice(0, room.rules.teamCount);
      if (room.rules.lifeLimit > 0) {
        const aliveTeams = activeTeams.filter(t => !t.eliminated);
        if (aliveTeams.length === 1) {
          this.finishGame(room, aliveTeams[0].index);
          return room;
        }
        if (aliveTeams.length === 0) {
          const sorted = [...activeTeams].sort((a, b) => b.score - a.score || a.index - b.index);
          this.finishGame(room, sorted[0].index);
          return room;
        }
      }

      const eligibleIndices = (room.isSuddenDeath
        ? [...room.suddenDeathTeamIndices]
        : Array.from({ length: room.rules.teamCount }, (_, i) => i)
      ).filter(i => !room.teams[i].eliminated);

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
      room.bgmDelayEndsAt = null;
      room.bgmPlayStartAt = null;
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

      if (room.phase === 'preparing' && room.phaseEndsAt && now >= room.phaseEndsAt) {
        const isBgm = isBgmQuestion(room.currentQuestion);
        this.activateBuzzingPhase(room, now, isBgm, 'buzzing_started');
        return { changed: true, timerChanged: true, remainingSeconds: this.getRemainingSeconds(room), room };
      }

      const bgmGateMs = room.bgmPlayStartAt || room.bgmDelayEndsAt;
      if (room.phase === 'buzzing' && bgmGateMs && now >= bgmGateMs) {
        room.bgmDelayEndsAt = null;
        room.lastTimerSecond = this.getRemainingSeconds(room);
        return { changed: true, timerChanged: true, remainingSeconds: room.lastTimerSecond, room };
      }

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
          this.handleMissOrTimeout(room, player, 'answer_timeout', null);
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
      const viewerTeam = viewer && viewer.teamIndex >= 0 ? room.teams[viewer.teamIndex] : null;
      const isSpectator = viewer ? (viewer.teamIndex === -1 || Boolean(room.status === 'playing' && viewerTeam?.eliminated)) : false;
      const isAnsweringPhase = room.phase === 'answering_ready' || room.phase === 'answering_choices';
      const isAnsweringSelf = room.phase === 'answering_choices' && room.buzzPlayerKey === viewerPlayerKey;
      const isChoiceQuestion = Boolean(room.currentQuestion && room.currentQuestion.isChoiceQuestion);
      const isBgm = Boolean(room.currentQuestion && isBgmQuestion(room.currentQuestion));
      const bgmGateMs = room.bgmPlayStartAt || room.bgmDelayEndsAt;
      const bgmWaiting = Boolean(room.phase === 'buzzing' && bgmGateMs && now < bgmGateMs);

      const hideQuestionNow = Boolean(
        room.rules.hideQuestionOnBuzz && isAnsweringPhase && !isSpectator && !isChoiceQuestion
      );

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
          media: q.media ? {
            imageUrl: hideQuestionNow ? '' : (q.media.imageUrl || ''),
            videoUrl: hideQuestionNow ? '' : (q.media.videoUrl || ''),
            audioUrl: q.media.audioUrl || '',
            isSilhouette: Boolean(q.media.isSilhouette),
          } : null,
          choices: canReceiveChoices ? [...(q.choices || [])] : [],
          choiceDetails: canReceiveChoices ? (q.choiceDetails || []).map(c => ({ ...c })) : [],
        };
      }

      const activeTeams = room.teams.slice(0, room.rules.teamCount).map(t => ({
        index: t.index,
        name: t.name,
        color: t.color,
        score: t.score,
        life: t.life,
        eliminated: Boolean(t.eliminated),
        handicapScore: t.handicapScore || 0,
        handicapLife: t.handicapLife || 0,
        scoreMultiplier: t.scoreMultiplier || 1,
        memberCount: room.players.filter(p => p.teamIndex === t.index && p.connected).length,
      }));

      const connectedPlayers = room.players.filter(p => p.connected);
      const readyCount = connectedPlayers.filter(p => room.readyPlayerKeys && room.readyPlayerKeys.has(p.key)).length;
      const buzzPlayer = room.players.find(p => p.key === room.buzzPlayerKey) || null;
      const myWrongChoices = viewer && viewer.teamIndex >= 0
        ? [...(room.wrongChoicesByTeam[viewer.teamIndex] || [])]
        : [];
      const nextAutoHost = this.pickNextHost(room, room.hostKey);

      return {
        serverNow: now,
        roomCode: room.code,
        epoch: room.epoch || 1,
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
          joinedOrder: p.joinedOrder || 0,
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
          isSpectator,
          isBuzzing: room.buzzPlayerKey === viewer.key,
          isMediaReady: Boolean(room.readyPlayerKeys && room.readyPlayerKeys.has(viewer.key)),
        } : null,
        preloadStatus: {
          isPreparing: room.phase === 'preparing',
          readyCount,
          totalCount: connectedPlayers.length,
        },
        nextAutoHostId: nextAutoHost ? nextAutoHost.id : null,
        lockedTeamIndex: room.lockedTeamIndex,
        myTeamWrongChoices: myWrongChoices,
        spectatorMissLog: (isSpectator || room.phase === 'round_result') ? [...room.roundMissLog] : [],
        buzzPhaseId: room.buzzPhaseId || 1,
        buzzRecordsByTeam: JSON.parse(JSON.stringify(room.buzzRecordsByTeam || {})),
        buzzTeamIndex: room.buzzTeamIndex,
        buzzPlayerName: buzzPlayer ? buzzPlayer.name : null,
        isBgmRound: isBgm,
        bgmWaiting,
        bgmWaitingSeconds: bgmWaiting ? Math.max(1, Math.ceil((bgmGateMs - now) / 1000)) : 0,
        bgmPlayStartAt: room.bgmPlayStartAt || null,
        resultWaitingHostOrAudio: Boolean(room.phase === 'round_result' && room.phaseEndsAt === null),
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
      const now = this.now();
      const bgmGateMs = room.bgmPlayStartAt || room.bgmDelayEndsAt;
      if (room.phase === 'buzzing' && bgmGateMs && now < bgmGateMs) {
        return Math.max(1, Math.ceil((bgmGateMs - now) / 1000));
      }
      if (!room.phaseEndsAt) return null;
      return Math.max(0, Math.ceil((room.phaseEndsAt - now) / 1000));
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
      const lifeLimit = Math.round(clampNumber(r.lifeLimit, 0, 20, DEFAULT_QUIZ_RULES.lifeLimit));

      const difficultyMode = r.difficultyMode === 'hard' ? 'hard' : 'normal';

      return { teamCount, kind, questionCount, displayMode, hideQuestionOnBuzz, missPenalty, lifeLimit, difficultyMode };
    }

    createPlayer({ name, teamIndex, isHost, joinedOrder }) {
      const key = generateUUID();
      return {
        id: key.slice(0, 8),
        key,
        name,
        teamIndex,
        isHost: !!isHost,
        connected: true,
        joinedOrder: joinedOrder || 1,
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
