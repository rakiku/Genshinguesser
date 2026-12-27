(function (root, factory) {
  'use strict';
  const mod = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = mod;
  }
  root.RoomManager = mod.RoomManager;
  if (typeof window !== 'undefined') {
    window.RoomManager = mod.RoomManager;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window, function () {
  'use strict';

  const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const ALLOWED_STAMPS = ['💭 考え中…', '🎯 分かった！', '😱 惜しい！', '👑 GG!'];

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

  function sanitizeName(name, fallback) {
    const s = String(name || '').trim().replace(/\s+/g, ' ');
    return s ? s.slice(0, 20) : fallback;
  }

  function getGameLogic() {
    if (typeof window !== 'undefined' && window.GenshinGameLogic) {
      return window.GenshinGameLogic;
    }
    if (typeof globalThis !== 'undefined' && globalThis.GenshinGameLogic) {
      return globalThis.GenshinGameLogic;
    }
    return null;
  }

  function getPool(genre, rarityFilter) {
    const logic = getGameLogic();
    if (logic && typeof logic.getPool === 'function') {
      return logic.getPool(genre, rarityFilter);
    }
    if (genre === 'weapon') {
      const list = typeof WEAPONS !== 'undefined' ? WEAPONS : [];
      return list.filter(w => {
        if (rarityFilter === '5') return w.rarity === 5;
        if (rarityFilter === '4') return w.rarity === 4;
        if (rarityFilter === '45') return w.rarity >= 4;
        return true;
      });
    }
    const chars = typeof CHARACTERS !== 'undefined' ? CHARACTERS : [];
    return chars.filter(c => c.enabled !== false);
  }

  function getHintFields(genre) {
    const logic = getGameLogic();
    if (logic && typeof logic.getHintFields === 'function') {
      return logic.getHintFields(genre);
    }
    if (genre === 'weapon') {
      return typeof WEAPON_HINT_FIELDS !== 'undefined' ? WEAPON_HINT_FIELDS : [];
    }
    return typeof HINT_FIELDS !== 'undefined' ? HINT_FIELDS : [];
  }

  function findItemById(genre, id, rarityFilter) {
    const logic = getGameLogic();
    if (logic && typeof logic.findItemById === 'function') {
      return logic.findItemById(genre, id, rarityFilter);
    }
    return getPool(genre, rarityFilter).find(x => x.id === id) || null;
  }

  function compareItems(guess, ans, fields) {
    const logic = getGameLogic();
    if (logic && typeof logic.compareItem === 'function') {
      return logic.compareItem(guess, ans, fields);
    }
    const out = {};
    fields.forEach(field => {
      const gVal = guess[field.key];
      const aVal = ans[field.key];
      if (field.type === 'numeric') {
        if (gVal === null || gVal === undefined || gVal === '' || aVal === null || aVal === undefined || aVal === '') {
          out[field.key] = { result: 'gray' };
        } else {
          const g = Number(gVal) || 0;
          const a = Number(aVal) || 0;
          out[field.key] = g === a ? { result: 'green' } : { result: 'gray', arrow: g > a ? 'down' : 'up' };
        }
      } else if (field.type === 'group') {
        if (!gVal || !aVal) out[field.key] = { result: 'gray' };
        else if (gVal === aVal) out[field.key] = { result: 'green' };
        else if (guess[field.group] && ans[field.group] && guess[field.group] === ans[field.group]) {
          out[field.key] = { result: 'yellow' };
        } else {
          out[field.key] = { result: 'gray' };
        }
      } else {
        out[field.key] = String(gVal) === String(aVal) ? { result: 'green' } : { result: 'gray' };
      }
    });
    return out;
  }

  class RoomManager {
    constructor(options = {}) {
      this.rooms = new Map();
      this.now = options.now || (() => Date.now());
      this.random = options.random || Math.random;
      this._eventId = 1;
    }

    nextEventId() {
      return this._eventId++;
    }

    generateRoomCode() {
      for (let attempt = 0; attempt < 30; attempt++) {
        let code = '';
        for (let i = 0; i < 6; i++) {
          code += CODE_ALPHABET[Math.floor(this.random() * CODE_ALPHABET.length)];
        }
        if (!this.rooms.has(code)) return code;
      }
      return generateUUID().replace(/-/g, '').slice(0, 6).toUpperCase();
    }

    normalizeRules(rules) {
      const sec = Number(rules && rules.turnTimeSeconds);
      return {
        turnTimeSeconds: [30, 60, 90].includes(sec) ? sec : 60,
      };
    }

    createRoom({ hostName, genre, rarityFilter, rules }) {
      const g = genre === 'weapon' ? 'weapon' : 'character';
      const r = ['5', '4', '45'].includes(rarityFilter) ? rarityFilter : 'all';
      const pool = getPool(g, r);
      if (!pool || pool.length === 0) {
        throw new Error('出題できるデータがありません。');
      }

      const answerItem = pool[Math.floor(this.random() * pool.length)];
      const hostKey = generateUUID();
      const code = this.generateRoomCode();

      const room = {
        code,
        genre: g,
        rarityFilter: r,
        rules: this.normalizeRules(rules),
        status: 'waiting',
        answerId: answerItem.id,
        players: [
          {
            seat: 0,
            key: hostKey,
            name: sanitizeName(hostName, 'プレイヤー1'),
            occupied: true,
            connected: true,
          },
          {
            seat: 1,
            key: null,
            name: 'プレイヤー2',
            occupied: false,
            connected: false,
          },
        ],
        currentTurnIndex: 0,
        turnEndsAt: null,
        lastTimerSecond: null,
        history: [],
        stamps: [],
        rematch: { readySeats: [] },
        winnerIndex: -1,
        lastAction: null,
      };

      this.rooms.set(code, room);
      return { room, playerKey: hostKey };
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
      const player = room.players.find(p => p.occupied && p.key === playerKey);
      if (!player) throw new Error('プレイヤー情報が見つかりません。');
      return player;
    }

    joinRoom({ code, guestName, playerKey }) {
      const room = this.requireRoom(code);

      if (playerKey) {
        const existing = room.players.find(p => p.occupied && p.key === playerKey);
        if (existing) {
          existing.connected = true;
          if (guestName) existing.name = sanitizeName(guestName, existing.name);
          return { room, playerKey: existing.key };
        }
      }

      if (room.players[1].occupied) {
        throw new Error('このルームはすでに満員です。');
      }

      const guestKey = generateUUID();
      room.players[1] = {
        seat: 1,
        key: guestKey,
        name: sanitizeName(guestName, 'プレイヤー2'),
        occupied: true,
        connected: true,
      };

      room.status = 'playing';
      room.currentTurnIndex = 0;
      room.turnEndsAt = this.now() + room.rules.turnTimeSeconds * 1000;
      room.lastTimerSecond = null;

      return { room, playerKey: guestKey };
    }

    getRemainingSeconds(room) {
      if (!room || room.status !== 'playing' || !room.turnEndsAt) {
        return room ? room.rules.turnTimeSeconds : 60;
      }
      return Math.max(0, Math.ceil((room.turnEndsAt - this.now()) / 1000));
    }

    submitGuess({ code, playerKey, guessId }) {
      const room = this.requireRoom(code);
      if (room.status !== 'playing') {
        throw new Error('現在は対戦中ではありません。');
      }

      const player = this.requirePlayer(room, playerKey);
      if (player.seat !== room.currentTurnIndex) {
        throw new Error('現在は相手のターンです。');
      }

      if (room.history.some(h => h.type === 'guess' && h.guessId === guessId)) {
        throw new Error('すでに入力済みです。');
      }

      const guessItem = findItemById(room.genre, guessId, room.rarityFilter);
      const answerItem = findItemById(room.genre, room.answerId, room.rarityFilter);
      if (!guessItem || !answerItem) {
        throw new Error('対象データが見つかりません。');
      }

      const fields = getHintFields(room.genre);
      const results = compareItems(guessItem, answerItem, fields);
      const entry = {
        type: 'guess',
        guessId: guessItem.id,
        results,
        actorIndex: player.seat,
        actorName: player.name,
      };
      room.history.push(entry);

      if (guessItem.id === answerItem.id) {
        this.finishGame(room, {
          winnerIndex: player.seat,
          reason: 'correct',
          actorIndex: player.seat,
        });
      } else {
        room.currentTurnIndex = player.seat === 0 ? 1 : 0;
        room.turnEndsAt = this.now() + room.rules.turnTimeSeconds * 1000;
        room.lastTimerSecond = null;
      }

      return { room, entry };
    }

    timeoutTurn(code) {
      const room = this.getRoom(code);
      if (!room || room.status !== 'playing') return null;
      if (this.getRemainingSeconds(room) > 0) return null;

      const actorIndex = room.currentTurnIndex;
      const actorName = room.players[actorIndex] ? room.players[actorIndex].name : `プレイヤー${actorIndex + 1}`;
      const entry = {
        type: 'timeout',
        actorIndex,
        actorName,
      };
      room.history.push(entry);

      room.currentTurnIndex = actorIndex === 0 ? 1 : 0;
      room.turnEndsAt = this.now() + room.rules.turnTimeSeconds * 1000;
      room.lastTimerSecond = null;

      return { room, entry };
    }

    giveUp({ code, playerKey }) {
      const room = this.requireRoom(code);
      if (room.status !== 'playing') {
        throw new Error('現在は対戦中ではありません。');
      }
      const player = this.requirePlayer(room, playerKey);
      this.finishGame(room, {
        winnerIndex: player.seat === 0 ? 1 : 0,
        reason: 'giveup',
        actorIndex: player.seat,
      });
      return room;
    }

    sendStamp({ code, playerKey, stamp }) {
      const room = this.requireRoom(code);
      const player = this.requirePlayer(room, playerKey);
      if (!ALLOWED_STAMPS.includes(stamp)) {
        throw new Error('無効なスタンプです。');
      }
      const entry = {
        id: this.nextEventId(),
        actorIndex: player.seat,
        actorName: player.name,
        stamp,
        createdAt: this.now(),
      };
      room.stamps.push(entry);
      if (room.stamps.length > 30) {
        room.stamps = room.stamps.slice(-30);
      }
      return { room, entry };
    }

    updateRules({ code, playerKey, rules }) {
      const room = this.requireRoom(code);
      const player = this.requirePlayer(room, playerKey);
      if (player.seat !== 0) {
        throw new Error('ルールを変更できるのはホストのみです。');
      }
      room.rules = this.normalizeRules(rules);
      return room;
    }

    requestRematch({ code, playerKey }) {
      const room = this.requireRoom(code);
      if (room.status !== 'finished') {
        throw new Error('対戦終了後のみ再戦をリクエストできます。');
      }
      const player = this.requirePlayer(room, playerKey);
      if (!room.rematch.readySeats.includes(player.seat)) {
        room.rematch.readySeats.push(player.seat);
      }

      const bothReady =
        room.players.every(p => p.occupied) &&
        room.rematch.readySeats.includes(0) &&
        room.rematch.readySeats.includes(1);

      if (!bothReady) {
        return { room, started: false };
      }

      const pool = getPool(room.genre, room.rarityFilter);
      const filtered = pool.filter(x => x.id !== room.answerId);
      const src = filtered.length > 0 ? filtered : pool;
      const nextAnswer = src[Math.floor(this.random() * src.length)];

      room.answerId = nextAnswer.id;
      room.status = 'playing';
      room.currentTurnIndex = 0;
      room.winnerIndex = -1;
      room.history = [];
      room.lastAction = null;
      room.rematch = { readySeats: [] };
      room.turnEndsAt = this.now() + room.rules.turnTimeSeconds * 1000;
      room.lastTimerSecond = null;

      return { room, started: true };
    }

    leaveRoom({ code, playerKey }) {
      const room = this.getRoom(code);
      if (!room) return null;
      const player = room.players.find(p => p.occupied && p.key === playerKey);
      if (!player) return room;

      player.connected = false;
      if (room.status === 'playing') {
        this.finishGame(room, {
          winnerIndex: player.seat === 0 ? 1 : 0,
          reason: 'left',
          actorIndex: player.seat,
        });
      }
      return room;
    }

    finishGame(room, { winnerIndex, reason, actorIndex }) {
      room.status = 'finished';
      room.winnerIndex = winnerIndex;
      room.turnEndsAt = null;
      room.lastTimerSecond = null;
      room.lastAction = {
        id: this.nextEventId(),
        reason,
        actorIndex,
      };
      return room;
    }

    buildSnapshot(room, viewerPlayerKey) {
      const viewer = room.players.find(p => p.occupied && p.key === viewerPlayerKey) || null;
      return {
        roomCode: room.code,
        genre: room.genre,
        rarityFilter: room.rarityFilter,
        status: room.status,
        rules: { ...room.rules },
        players: room.players.map(p => ({
          seat: p.seat,
          name: p.name,
          occupied: p.occupied,
          connected: p.connected,
        })),
        selfSeat: viewer ? viewer.seat : -1,
        currentTurnIndex: room.currentTurnIndex,
        remainingSeconds: room.status === 'playing' ? this.getRemainingSeconds(room) : room.rules.turnTimeSeconds,
        history: room.history.map(h => ({ ...h })),
        stamps: room.stamps.map(s => ({ ...s })),
        rematch: { readySeats: [...room.rematch.readySeats] },
        winnerIndex: room.winnerIndex,
        answerId: room.status === 'finished' ? room.answerId : null,
        lastAction: room.lastAction ? { ...room.lastAction } : null,
      };
    }
  }

  return { RoomManager, ALLOWED_STAMPS };
});
