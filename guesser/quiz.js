'use strict';

// ---------------------------------------------------------------------------
// 状態管理
// ---------------------------------------------------------------------------
let quizKind = 'data';      // 'data' | 'variety' | 'bgm'
let quizGenre = 'mix';      // 'mix' | 'character' | 'weapon' | 'silhouette'
const quizDiff = 'easy';    // 解答形式は4択で固定
let quizMode = 'normal';    // 'normal' | 'hard'（バラエティの出やすさ）
let quizRule = 'ten';       // 'ten' | 'endless' | 'challenge'

let varietyQuestions = [];
let namecardList = [];      // [{ name, fileName, imageUrl }]
let charSplashList = [];    // [{ name, fileName, imageUrl }]
let weaponSplashList = [];  // [{ name, fileName, imageUrl, acceptAnswers }]
let bgmList = [];           // [{ id, type, genre, title, vol, detail, characterName, fileName, audioUrl, question, answer, dummyChoices, explanation }]
let readingMap = new Map(); // キャラ名/回答 -> [読み仮名...]
let uniqueVarietyAnswerPool = [];
let varietyQueue = [];
let currentQuestion = null;
let questionNumber = 0;
let correctCount = 0;
let challengeLives = 3;
let answeredCurrent = false;
let sessionHistory = [];
let suggestItems = [];
let suggestIndex = -1;

// ソロBGM制御タイマー
let soloBgmDelayTimer = null;
let soloBgmRoundToken = 0;

// GitHub同期設定
const GITHUB_OWNER = 'rakiku';
const GITHUB_REPO  = 'Genshinguesser';
const VARIETY_JSON_PATH = 'guesser/variety-quiz.json';
const NAMECARD_REPO_DIR = 'files/Characters_Namecard';
const CHAR_SPLASH_REPO_DIR = 'files/Character_gacha splash';
const WEAPON_SPLASH_REPO_DIR = 'files/weapons__gacha splash';
const BGM_REPO_DIR = 'files/Characters_BGM';
const LS_VARIETY_KEY = 'genshin-guesser-variety-quiz-v1';
const LS_NAMECARD_KEY = 'genshin-guesser-namecard-list-v1';
const LS_CHAR_SPLASH_KEY = 'genshin-guesser-char-splash-v1';
const LS_WEAPON_SPLASH_KEY = 'genshin-guesser-weapon-splash-v1';
const LS_BGM_KEY = 'genshin-guesser-bgm-list-v2';
const LS_AUDIO_VOLUME_KEY = 'genshin-quiz-audio-volume';
const LS_AUDIO_MUTED_KEY = 'genshin-quiz-audio-muted';
const DEFAULT_AUDIO_VOLUME = 0.25;
const ASSET_CACHE_MS = 10 * 60 * 1000;
const SOLO_BGM_DELAY_MS = 3000;
const ADMIN_PASS = 'Liliavanrouge0101';
let adminClicks = 0;
let adminClickTimer = null;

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

// 122曲メタデータ（PV曲8曲は characterName: '' にして bgm_character 対象外）
const BGM_TRACK_META = [
  { title: 'Hot Spring Affection', vol: 'Vol.5', detail: 'ムアラニ（エピソード「最高の観光体験」）', characterName: 'ムアラニ' },
  { title: 'Lights on Me', vol: 'Vol.5', detail: 'シロネン（エピソード「燃え盛る歌」）', characterName: 'シロネン' },
  { title: 'お嬢様のお出まし', vol: 'Vol.5', detail: 'ナヴィア（エピソード「非公式の追捕」）', characterName: 'ナヴィア' },
  { title: 'そよ風の吐息', vol: 'Vol.5', detail: 'イベントPV「シムランカの祝福」', characterName: '' },
  { title: 'ついに止む雨', vol: 'Vol.4', detail: '白朮（実戦紹介「治病求本」）', characterName: '白朮' },
  { title: 'ほら！わたくしの夏の夜のガーデン', vol: 'Vol.1', detail: 'フィッシュル（実戦紹介「フィッシュルはまだ負けられない」）', characterName: 'フィッシュル' },
  { title: 'まだ陽は昇らない', vol: 'Vol.5', detail: 'クロリンデ（実戦紹介「燭影の夜巡り」）', characterName: 'クロリンデ' },
  { title: 'むじむじ大作戦', vol: 'Vol.2', detail: '早柚（実戦紹介「嗚呼流・影貉遁」）', characterName: '早柚' },
  { title: 'アビディアを巡る風', vol: 'Vol.3', detail: 'ティナリ（実戦紹介「芳しい荃を巡りて」）', characterName: 'ティナリ' },
  { title: 'アヤックスからの返信', vol: 'Vol.1', detail: 'タルタリヤ（エピソード「スネージナヤへの手紙」）', characterName: 'タルタリヤ' },
  { title: 'インフィニティ・コスモ', vol: 'Vol.5', detail: 'シトラリ（エピソード「彼女の色」）', characterName: 'シトラリ' },
  { title: 'エアリアル・ノート', vol: 'Vol.5', detail: 'エミリエ（実戦紹介「虹色の跡」）', characterName: 'エミリエ' },
  { title: 'スペシャルドリンク', vol: 'Vol.1', detail: 'ディオナ（実戦紹介「酒造業キラー」）', characterName: 'ディオナ' },
  { title: 'スラサタンナ幻想曲', vol: 'Vol.3', detail: 'ナヒーダ（実戦紹介「無垠無憂」）', characterName: 'ナヒーダ' },
  { title: 'ナキウサギのステップ', vol: 'Vol.5', detail: 'カチーナ（エピソード「輝く石のダンス」）', characterName: 'カチーナ' },
  { title: 'パルファンの内緒話', vol: 'Vol.5', detail: 'エミリエ（エピソード「証言」）', characterName: 'エミリエ' },
  { title: 'ホオラウナ・アロハ！', vol: 'Vol.5', detail: 'ムアラニ（実戦紹介「友達をたくさん作ろう」）', characterName: 'ムアラニ' },
  { title: 'ロマリ・タイム！', vol: 'Vol.5', detail: 'シグウィン（エピソード「甘く苦い癒し」）', characterName: 'シグウィン' },
  { title: '七つの帷の雨', vol: 'Vol.5', detail: 'オロルン（エピソード「測り難き色彩」）', characterName: 'オロルン' },
  { title: '七域の蓮華', vol: 'Vol.3', detail: 'ニィロウ（実戦紹介「蓮舞のすがた」）', characterName: 'ニィロウ' },
  { title: '万民の頌歌', vol: 'Vol.4', detail: 'フリーナ（実戦紹介「劇中人」）', characterName: 'フリーナ' },
  { title: '九弓の絃楽', vol: 'Vol.3', detail: 'セノ（エピソード「命により、罪を課す」）', characterName: 'セノ' },
  { title: '九徹の先見', vol: 'Vol.4', detail: '放浪者（実戦紹介「今昔孤独」）', characterName: '放浪者' },
  { title: '今宵、星の旅路へ', vol: 'Vol.3', detail: 'レイラ（実戦紹介「彼方に輝く星の軌跡」）', characterName: 'レイラ' },
  { title: '俺様に注目だぁ！', vol: 'Vol.3', detail: '荒瀧一斗（エピソード「どうせ演じるならこうでなくちゃなァッ！」）', characterName: '荒瀧一斗' },
  { title: '借風の奏', vol: 'Vol.5', detail: '閑雲（実戦紹介「逍遥、風の如く」）', characterName: '閑雲' },
  { title: '創生の霊智', vol: 'Vol.1', detail: 'アルベド（実戦紹介「スケッチと創生」）', characterName: 'アルベド' },
  { title: '力強い法、恐るべき神よ', vol: 'Vol.5', detail: 'クロリンデ（エピソード「最後の保険」）', characterName: 'クロリンデ' },
  { title: '千載の時を継ぐ想い', vol: 'Vol.4', detail: 'アルハイゼン（実戦紹介「三思後行」）', characterName: 'アルハイゼン' },
  { title: '古海が再び湧き上がる時', vol: 'Vol.4', detail: 'ヌヴィレット（実戦紹介「万水は一に帰す」）', characterName: 'ヌヴィレット' },
  { title: '夜明けの輝き', vol: 'Vol.4', detail: 'ディシア（エピソード「砂境の晨光」）', characterName: 'ディシア' },
  { title: '天狐の幻術', vol: 'Vol.3', detail: '八重神子（実戦紹介「仙狐宮司異聞録」）', characterName: '八重神子' },
  { title: '天路遥々', vol: 'Vol.4', detail: 'カーヴェ（実戦紹介「篤厚なる天穹の織り手」）', characterName: 'カーヴェ' },
  { title: '妄念と執念', vol: 'Vol.2', detail: '雷電将軍（実戦紹介「浄土裁断」）', characterName: '雷電将軍' },
  { title: '妙浄の心', vol: 'Vol.4', detail: '関連PV「本を閉じ、花を寄せる」', characterName: '' },
  { title: '寒晶の夢', vol: 'Vol.4', detail: 'フレミネ（エピソード「深潭に響く幽寂の音」）', characterName: 'フレミネ' },
  { title: '封じられし世の理', vol: 'Vol.4', detail: 'アルハイゼン（エピソード「疑問、そして沈黙」）', characterName: 'アルハイゼン' },
  { title: '小さな夢の冒険', vol: 'Vol.1', detail: 'クレー（エピソード「太陽が逃げた夜」）', characterName: 'クレー' },
  { title: '幻光のトリック', vol: 'Vol.4', detail: 'リネ（実戦紹介「ハットの影で」）', characterName: 'リネ' },
  { title: '度厄童子', vol: 'Vol.1', detail: '七七', characterName: '七七' },
  { title: '忠魂義胆', vol: 'Vol.2', detail: 'トーマ（実戦紹介「烈炎の守護」）', characterName: 'トーマ' },
  { title: '快意なる新章', vol: 'Vol.3', detail: '雲菫（実戦紹介「真意を綴りし虹章」）', characterName: '雲菫' },
  { title: '悽愴たる夢', vol: 'Vol.2', detail: '雷電将軍（エピソード「悪夢」）', characterName: '雷電将軍' },
  { title: '慈雨の麗姿', vol: 'Vol.3', detail: '夜蘭（実戦紹介「暗雨幽客行」）', characterName: '夜蘭' },
  { title: '捷疾の業', vol: 'Vol.2', detail: '魈（実戦紹介「劫を経りて、悪祟を祓う」）', characterName: '魈' },
  { title: '散らし絹織り', vol: 'Vol.4', detail: 'コスチュームPV「素晴らしき一幕」', characterName: '' },
  { title: '新世界のハンター', vol: 'Vol.2', detail: 'アーロイ（実戦紹介「奇妙な狩り」）', characterName: 'アーロイ' },
  { title: '旅への誘い', vol: 'Vol.4', detail: 'フリーナ（エピソード「世界はみな舞台」）', characterName: 'フリーナ' },
  { title: '旋藍の舞', vol: 'Vol.4', detail: 'ファルザン（実戦紹介「機巧通暁」）', characterName: 'ファルザン' },
  { title: '星天の予知', vol: 'Vol.1', detail: 'モナ', characterName: 'モナ' },
  { title: '星間遊行', vol: 'Vol.5', detail: 'シトラリ（実戦紹介「星の眼差し」）', characterName: 'シトラリ' },
  { title: '晴雲と雪の袂', vol: 'Vol.5', detail: 'コスチュームPV「月明かりの霓裳」', characterName: '' },
  { title: '暖かな雲と猫の痕跡', vol: 'Vol.4', detail: '綺良々（実戦紹介「万戸へ至る岐尾」）', characterName: '綺良々' },
  { title: '暗闇に現れし影', vol: 'Vol.2', detail: 'ロサリア（実戦紹介「残業はしない主義」）', characterName: 'ロサリア' },
  { title: '有効な解決策', vol: 'Vol.5', detail: 'キィニチ（実戦紹介「熾烈な狩り」）', characterName: 'キィニチ' },
  { title: '有智高才', vol: 'Vol.2', detail: '珊瑚宮心海（エピソード「蒼海の一意」）', characterName: '珊瑚宮心海' },
  { title: '未だ響かぬ奉献唱', vol: 'Vol.5', detail: 'アルレッキーノ（実戦紹介「子守唄」）', characterName: 'アルレッキーノ' },
  { title: '毎度ありですわ！', vol: 'Vol.3', detail: 'ドリー（実戦紹介「毎度ありですわ！」）', characterName: 'ドリー' },
  { title: '氷封のエムブレム', vol: 'Vol.2', detail: 'エウルア（エピソード「夜深き酒場での出会い」）', characterName: 'エウルア' },
  { title: '永夜の序曲', vol: 'Vol.1', detail: 'フィッシュル（エピソード「幽夜の光」）', characterName: 'フィッシュル' },
  { title: '法獣の歩み', vol: 'Vol.2', detail: '煙緋（実戦紹介「百法通暁」）', characterName: '煙緋' },
  { title: '波沫の舞', vol: 'Vol.2', detail: 'エウルア（実戦紹介「輝く燭光」）', characterName: 'エウルア' },
  { title: '流るる雲と華池を眺めて', vol: 'Vol.5', detail: '閑雲（エピソード「玄巧霊心」）', characterName: '閑雲' },
  { title: '流水盈盈', vol: 'Vol.3', detail: '神里綾人（実戦紹介「深き林に廻る流水」）', characterName: '神里綾人' },
  { title: '浮世閑歩', vol: 'Vol.1', detail: '鍾離（エピソード「見物人」）', characterName: '鍾離' },
  { title: '深き夢の祝福', vol: 'Vol.3', detail: 'ナヒーダ（誕生日動画「誕生日おめでとう」）', characterName: 'ナヒーダ' },
  { title: '深海の格律', vol: 'Vol.4', detail: 'リオセスリ（エピソード「必要な手順」）', characterName: 'リオセスリ' },
  { title: '清唳の響き', vol: 'Vol.3', detail: '申鶴（実戦紹介「野に響く鶴の音」）', characterName: '申鶴' },
  { title: '満開の焔硝', vol: 'Vol.2', detail: '宵宮（実戦紹介「真夏の飛焔」）', characterName: '宵宮' },
  { title: '潮音流奏の日', vol: 'Vol.4', detail: 'ヌヴィレット（エピソード「水面下の瞳」）', characterName: 'ヌヴィレット' },
  { title: '灼熱の陽光', vol: 'Vol.4', detail: 'ディシア（実戦紹介「灼爍たる炎獅」）', characterName: 'ディシア' },
  { title: '炎霧', vol: 'Vol.5', detail: 'マーヴィカ（エピソード「懐かしい日々」）', characterName: 'マーヴィカ' },
  { title: '烈火調理', vol: 'Vol.1', detail: '香菱', characterName: '香菱' },
  { title: '無余灰断', vol: 'Vol.4', detail: '放浪者（エピソード「灰燼」）', characterName: '放浪者' },
  { title: '犬将計略', vol: 'Vol.3', detail: 'ゴロー（実戦紹介「立ち耳の常勝将軍」）', characterName: 'ゴロー' },
  { title: '狙いをさだめて', vol: 'Vol.5', detail: 'シュヴルーズ（実戦紹介「百発百中」）', characterName: 'シュヴルーズ' },
  { title: '玉花映芯', vol: 'Vol.4', detail: 'ヨォーヨ（実戦紹介「仙桂清澄」）', characterName: 'ヨォーヨ' },
  { title: '理が集いし処', vol: 'Vol.2', detail: '胡桃（実戦紹介「生者、近寄るなかれ」）', characterName: '胡桃' },
  { title: '生と死の送迎者', vol: 'Vol.2', detail: '胡桃（エピソード「驚いた？」）', characterName: '胡桃' },
  { title: '疎にして失わず', vol: 'Vol.3', detail: '夜蘭（エピソード「天網恢々」）', characterName: '夜蘭' },
  { title: '疾雷快雨', vol: 'Vol.1', detail: '刻晴', characterName: '刻晴' },
  { title: '疾霆才捷', vol: 'Vol.3', detail: '久岐忍（実戦紹介「百業の通才」）', characterName: '久岐忍' },
  { title: '疾風追跡', vol: 'Vol.3', detail: '鹿野院平蔵（実戦紹介「暴風捜査線」）', characterName: '鹿野院平蔵' },
  { title: '白き羽根を隠して', vol: 'Vol.3', detail: '申鶴（エピソード「孤辰新夢」）', characterName: '申鶴' },
  { title: '百羽つづりの袖', vol: 'Vol.5', detail: '千織（エピソード「緋織一心」）', characterName: '千織' },
  { title: '真実を求めて', vol: 'Vol.4', detail: 'シャルロット（実戦紹介「特ダネよ！」）', characterName: 'シャルロット' },
  { title: '真紅の騎士、出発！', vol: 'Vol.1', detail: 'クレー（実戦紹介「たったた！」）', characterName: 'クレー' },
  { title: '睡竜の目覚め', vol: 'Vol.2', detail: '珊瑚宮心海（実戦紹介「月に触れる千の波」）', characterName: '珊瑚宮心海' },
  { title: '瞬きの永遠', vol: 'Vol.2', detail: '宵宮（エピソード「鳴神島の夏の象徴」）', characterName: '宵宮' },
  { title: '砂王の巡行', vol: 'Vol.5', detail: 'セトス（実戦紹介「寂砂の黙示」）', characterName: 'セトス' },
  { title: '神通変化', vol: 'Vol.3', detail: '八重神子（エピソード「狐の愛する物」）', characterName: '八重神子' },
  { title: '福もたらす春光', vol: 'Vol.5', detail: '嘉明（実戦紹介「吉兆の彩り浴びて」）', characterName: '嘉明' },
  { title: '秘めたる思い', vol: 'Vol.3', detail: '神里綾人（エピソード「夜を照らせし灯火」）', characterName: '神里綾人' },
  { title: '移り気な葉っぱたち', vol: 'Vol.3', detail: 'コレイ（実戦紹介「林藪の新芽」）', characterName: 'コレイ' },
  { title: '竜狩りの旅', vol: 'Vol.5', detail: 'キィニチ（エピソード「仕事」）', characterName: 'キィニチ' },
  { title: '約束のこちら側', vol: 'Vol.5', detail: 'チャスカ（エピソード「愛と平和」）', characterName: 'チャスカ' },
  { title: '純白での瞑想', vol: 'Vol.1', detail: 'アルベド（エピソード「純白での瞑想」）', characterName: 'アルベド' },
  { title: '紙に咲く梅', vol: 'Vol.5', detail: '関連PV「雪に覗く晴れ」', characterName: '' },
  { title: '緘秘の戒律', vol: 'Vol.3', detail: 'セノ（実戦紹介「諸罪へと渡す引導」）', characterName: 'セノ' },
  { title: '腕の見せ所', vol: 'Vol.3', detail: '荒瀧一斗（実戦紹介「堂々参上！」）', characterName: '荒瀧一斗' },
  { title: '荒波に漂う紅葉', vol: 'Vol.2', detail: '楓原万葉（エピソード「月下に風立つ」）', characterName: '楓原万葉' },
  { title: '薔薇色の風と共に', vol: 'Vol.5', detail: 'ナヴィア（実戦紹介「スペシャルゲスト」）', characterName: 'ナヴィア' },
  { title: '虚と実の秘言', vol: 'Vol.4', detail: 'リネ（エピソード「掌中の天穹」）', characterName: 'リネ' },
  { title: '虹色サマーデイ', vol: 'Vol.2', detail: 'コスチュームPV「海辺の歌」', characterName: '' },
  { title: '詩人の仕事', vol: 'Vol.1', detail: 'ウェンティ（実戦紹介「詩人の仕事」）', characterName: 'ウェンティ' },
  { title: '調停の詩', vol: 'Vol.5', detail: 'チャスカ（実戦紹介「調停の矢羽」）', characterName: 'チャスカ' },
  { title: '赤砂の賜玉', vol: 'Vol.3', detail: 'キャンディス（実戦紹介「守りを誓った盾」）', characterName: 'キャンディス' },
  { title: '軽やかに風を追う影', vol: 'Vol.4', detail: 'リネット（実戦紹介「箱の猫を覗いて」）', characterName: 'リネット' },
  { title: '轟雷の意志', vol: 'Vol.2', detail: '九条裟羅（実戦紹介「雷閃の志」）', characterName: '九条裟羅' },
  { title: '迸る烈焔', vol: 'Vol.1', detail: '辛炎（実戦紹介「最っ高にロックなチョイス」）', characterName: '辛炎' },
  { title: '遅すぎた哀傷歌', vol: 'Vol.5', detail: 'アルレッキーノ（エピソード「安らかに眠れ」）', characterName: 'アルレッキーノ' },
  { title: '遥夜のラグジュアリー', vol: 'Vol.3', detail: 'コスチュームPV「夜の帳はシルエットを映し出す」', characterName: '' },
  { title: '鋳る、古き名', vol: 'Vol.5', detail: 'シロネン（実戦紹介「名鋳りの責任」）', characterName: 'シロネン' },
  { title: '錦の如き紅を裁ちて', vol: 'Vol.5', detail: '千織（実戦紹介「千縫に綺意を込めて」）', characterName: '千織' },
  { title: '雪国より訪れし者', vol: 'Vol.1', detail: 'タルタリヤ（実戦紹介「禁忌滅却」）', characterName: 'タルタリヤ' },
  { title: '霜晴の風', vol: 'Vol.4', detail: 'ミカ（実戦紹介「羽根ペンの導き」）', characterName: 'ミカ' },
  { title: '霜烈の競争', vol: 'Vol.4', detail: 'リオセスリ（実戦紹介「即興演出」）', characterName: 'リオセスリ' },
  { title: '霞裳飄々', vol: 'Vol.3', detail: 'コスチュームPV「彩を纏い、なびく御衣」', characterName: '' },
  { title: '顛沛流浪', vol: 'Vol.2', detail: '楓原万葉（実戦紹介「風流韻事」）', characterName: '楓原万葉' },
  { title: '風に吹かれる野草', vol: 'Vol.4', detail: '白朮（実戦紹介「良方求め難し」）', characterName: '白朮' },
  { title: '風儀の舞', vol: 'Vol.2', detail: '神里綾華（実戦紹介「寒椿吹雪」）', characterName: '神里綾華' },
  { title: '麟躍幽岩', vol: 'Vol.1', detail: '甘雨（エピソード「夢中の麗しき光」）', characterName: '甘雨' },
];

function cleanBgmTitle(raw) {
  return String(raw || '')
    .replace(/\.(mp3|ogg|wav|m4a|flac|webm)$/i, '')
    .replace(/\s*\[[^\]]*\]?/g, '')
    .replace(/-360p$/i, '')
    .trim();
}

function findBgmMetaByFileName(fileName) {
  const cleaned = cleanBgmTitle(fileName).toLowerCase();
  if (!cleaned) return null;
  return BGM_TRACK_META.find(m => cleanBgmTitle(m.title).toLowerCase() === cleaned) || null;
}

// ---------------------------------------------------------------------------
// 初期化
// ---------------------------------------------------------------------------
document.addEventListener('DOMContentLoaded', async () => {
  parseQueryParams();
  await Promise.all([
    loadVarietyQuestions(),
    loadNamecardList(),
    loadSplashLists(),
    loadBgmList(),
  ]);
  rebuildVarietyHelpers();
  bindSetupUI();
  bindPlayUI();
  bindResultUI();
  bindAdminUI();
  syncSetupButtons();
});

function parseQueryParams() {
  const p = new URLSearchParams(location.search);
  const k = p.get('kind');
  const g = p.get('genre');
  const d = p.get('diff');
  const r = p.get('rule');
  if (k === 'data' || k === 'variety' || k === 'bgm') quizKind = k;
  if (g === 'character' || g === 'weapon' || g === 'mix') quizGenre = g;
  if (d === 'hard') quizMode = 'hard';
  if (r === 'ten' || r === 'endless' || r === 'challenge') quizRule = r;
}

// ---------------------------------------------------------------------------
// バラエティ問題 & 名刺・スプラッシュ・BGMファイル一覧ロード
// ---------------------------------------------------------------------------
async function loadVarietyQuestions() {
  try {
    const cached = localStorage.getItem(LS_VARIETY_KEY);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (Array.isArray(parsed)) varietyQuestions = parsed;
    }
  } catch (e) { /* noop */ }

  try {
    const res = await fetch(`variety-quiz.json?v=${Date.now()}`);
    if (res.ok) {
      const remote = await res.json();
      if (Array.isArray(remote)) {
        varietyQuestions = remote;
        localStorage.setItem(LS_VARIETY_KEY, JSON.stringify(varietyQuestions));
      }
    }
  } catch (e) {
    console.warn('variety-quiz.json の取得に失敗しました:', e);
  }
}

async function fetchRepoDirWithCache(repoDir, cacheKey) {
  let cachedItems = [];
  let cacheFresh = false;
  try {
    const raw = localStorage.getItem(cacheKey);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.items) && parsed.items.length > 0) {
        cachedItems = parsed.items;
        cacheFresh = (Date.now() - Number(parsed.fetchedAt || 0)) < ASSET_CACHE_MS;
      }
    }
  } catch (e) { /* noop */ }

  if (cacheFresh) {
    return cachedItems;
  }

  try {
    const apiUrl = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${repoDir}`;
    const res = await fetch(apiUrl);
    if (res.ok) {
      const files = await res.json();
      if (Array.isArray(files)) {
        return { files, cachedItems };
      }
    }
  } catch (e) {
    console.warn(`${repoDir} の一覧取得に失敗しました:`, e);
  }

  return { files: null, cachedItems };
}

async function loadNamecardList() {
  const result = await fetchRepoDirWithCache(NAMECARD_REPO_DIR, LS_NAMECARD_KEY);
  if (Array.isArray(result)) {
    namecardList = result;
    return;
  }

  const { files, cachedItems } = result;
  if (Array.isArray(files)) {
    const list = [];
    files.forEach(f => {
      if (!f || !f.name) return;
      const m = f.name.match(/^(.+?)名刺\.(png|jpe?g|webp)$/i);
      if (m) {
        list.push({
          name: m[1],
          fileName: f.name,
          imageUrl: `../${NAMECARD_REPO_DIR}/${encodeURIComponent(f.name)}`,
        });
      }
    });
    if (list.length > 0) {
      namecardList = list;
      localStorage.setItem(LS_NAMECARD_KEY, JSON.stringify({
        fetchedAt: Date.now(),
        items: list,
      }));
      return;
    }
  }

  if (cachedItems.length > 0) {
    namecardList = cachedItems;
  }
}

function parseCharSplashName(fileName) {
  return String(fileName || '')
    .replace(/\.(png|jpe?g|webp)$/i, '')
    .replace(/ガチャスプ.*$/i, '')
    .trim();
}

function parseWeaponSplashName(fileName) {
  const cleaned = String(fileName || '')
    .replace(/\.(png|jpe?g|webp)$/i, '')
    .replace(/\.+$/, '')
    .trim();
  const bracketMatch = cleaned.match(/^「(.+?)」$/);
  return bracketMatch ? bracketMatch[1].trim() : cleaned;
}

async function loadSplashLists() {
  const charRes = await fetchRepoDirWithCache(CHAR_SPLASH_REPO_DIR, LS_CHAR_SPLASH_KEY);
  if (Array.isArray(charRes)) {
    charSplashList = charRes;
  } else {
    const { files, cachedItems } = charRes;
    if (Array.isArray(files)) {
      const list = files
        .filter(f => f && f.type !== 'dir' && /\.(png|jpe?g|webp)$/i.test(f.name))
        .map(f => {
          const name = parseCharSplashName(f.name);
          return name ? {
            name,
            fileName: f.name,
            imageUrl: `../${CHAR_SPLASH_REPO_DIR}/${encodeURIComponent(f.name)}`,
          } : null;
        })
        .filter(Boolean);
      if (list.length > 0) {
        charSplashList = list;
        localStorage.setItem(LS_CHAR_SPLASH_KEY, JSON.stringify({
          fetchedAt: Date.now(),
          items: list,
        }));
      } else if (cachedItems.length > 0) {
        charSplashList = cachedItems;
      }
    } else if (cachedItems.length > 0) {
      charSplashList = cachedItems;
    }
  }

  const weaponsData = (typeof WEAPONS !== 'undefined' && Array.isArray(WEAPONS)) ? WEAPONS : [];
  const weaponRes = await fetchRepoDirWithCache(WEAPON_SPLASH_REPO_DIR, LS_WEAPON_SPLASH_KEY);
  if (Array.isArray(weaponRes)) {
    weaponSplashList = weaponRes;
  } else {
    const { files, cachedItems } = weaponRes;
    if (Array.isArray(files)) {
      const list = files
        .filter(f => f && f.type !== 'dir' && /\.(png|jpe?g|webp)$/i.test(f.name))
        .map(f => {
          const rawParsed = parseWeaponSplashName(f.name);
          if (!rawParsed) return null;
          const matchedWeapon = weaponsData.find(w =>
            w && w.name && (w.name === rawParsed || w.name === `「${rawParsed}」`)
          );
          const name = matchedWeapon ? matchedWeapon.name : rawParsed;
          const aliases = [...new Set([rawParsed, name].filter(Boolean))];
          return {
            name,
            fileName: f.name,
            imageUrl: `../${WEAPON_SPLASH_REPO_DIR}/${encodeURIComponent(f.name)}`,
            acceptAnswers: aliases,
          };
        })
        .filter(Boolean);
      if (list.length > 0) {
        weaponSplashList = list;
        localStorage.setItem(LS_WEAPON_SPLASH_KEY, JSON.stringify({
          fetchedAt: Date.now(),
          items: list,
        }));
      } else if (cachedItems.length > 0) {
        weaponSplashList = cachedItems;
      }
    } else if (cachedItems.length > 0) {
      weaponSplashList = cachedItems;
    }
  }
}

async function loadBgmList() {
  const result = await fetchRepoDirWithCache(BGM_REPO_DIR, LS_BGM_KEY);
  if (Array.isArray(result)) {
    bgmList = result.filter(item => item && item.answer && !/\[[^\]]*\]?/.test(item.answer));
    return;
  }

  const { files, cachedItems } = result;
  const chars = (typeof CHARACTERS !== 'undefined' && Array.isArray(CHARACTERS)) ? CHARACTERS : [];
  const allCharNames = chars.map(c => c && c.name).filter(Boolean);

  if (Array.isArray(files)) {
    const entries = [];
    files.forEach(f => {
      if (!f || f.type === 'dir' || !f.name) return;
      if (!/\.(mp3|ogg|wav|m4a|flac|webm)$/i.test(f.name)) return;

      const meta = findBgmMetaByFileName(f.name);
      const charName = meta ? meta.characterName : '';
      if (!charName) return;

      entries.push({
        id: `bgm_file_${f.name}`,
        type: 'bgm_character',
        genre: 'BGM',
        title: meta.title,
        vol: meta.vol,
        detail: meta.detail,
        characterName: charName,
        answer: charName,
        fileName: f.name,
        audioUrl: `../${BGM_REPO_DIR}/${encodeURIComponent(f.name)}`,
      });
    });

    const bgmCharPool = [...new Set(entries.map(x => x.answer).filter(Boolean))];
    const dummyPool = bgmCharPool.length >= 4 ? bgmCharPool : allCharNames;

    const list = entries.map(item => ({
      ...item,
      question: 'このBGMが使われたキャラクターは誰？',
      dummyChoices: shuffleArray(dummyPool.filter(n => n !== item.answer)).slice(0, 3),
      explanation: `曲名「${item.title}」（${item.vol} / ${item.detail}）`,
    }));

    if (list.length > 0) {
      bgmList = list;
      localStorage.setItem(LS_BGM_KEY, JSON.stringify({
        fetchedAt: Date.now(),
        items: list,
      }));
      return;
    }
  }

  if (cachedItems.length > 0) {
    bgmList = cachedItems.filter(item => item && item.answer && !/\[[^\]]*\]?/.test(item.answer));
  }
}

function katakanaToHiraganaLocal(src) {
  return String(src || '').replace(/[\u30a1-\u30f6]/g, m => String.fromCharCode(m.charCodeAt(0) - 0x60));
}

function rebuildVarietyHelpers() {
  readingMap = new Map();

  for (const v of varietyQuestions) {
    if (!v || !v.answer || v.type === 'namecard_who' || v.type === 'namecard_which' || v.type === 'splash_silhouette_who' || v.type === 'splash_who') continue;
    const list = readingMap.get(v.answer) || [];
    if (Array.isArray(v.acceptAnswers)) {
      v.acceptAnswers.forEach(a => {
        if (a && !list.includes(a)) list.push(a);
      });
    }
    readingMap.set(v.answer, list);
  }

  const chars = (typeof CHARACTERS !== 'undefined' && Array.isArray(CHARACTERS)) ? CHARACTERS : [];
  for (const c of chars) {
    if (!c || !c.name) continue;
    const list = readingMap.get(c.name) || [];
    const hira = katakanaToHiraganaLocal(c.name);
    if (hira !== c.name && !list.includes(hira)) list.push(hira);
    if (Array.isArray(c.displayNames)) {
      c.displayNames.forEach(dn => {
        if (dn && !list.includes(dn)) list.push(dn);
      });
    }
    readingMap.set(c.name, list);
  }

  const map = new Map();
  for (const v of [...getExpandedVarietyQuestions(), ...bgmList]) {
    if (!v || v.type === 'namecard_which') continue;
    const ans = v.type === 'namecard_who'
      ? v._namecardTarget?.name
      : ((v.type === 'splash_silhouette_who' || v.type === 'splash_who') ? v._splashTarget?.target?.name : v.answer);
    if (!ans) continue;
    if (!map.has(ans)) {
      map.set(ans, { answer: ans, acceptAnswers: getCharAcceptAnswers(ans) });
    }
  }
  uniqueVarietyAnswerPool = Array.from(map.values());
}

function getCharAcceptAnswers(charName) {
  const set = new Set(readingMap.get(charName) || []);
  const hira = katakanaToHiraganaLocal(charName);
  if (hira && hira !== charName) set.add(hira);
  return Array.from(set);
}

function buildSplashTargetEntry(splashKind, target, poolItems) {
  const defaultQ = splashKind === 'weapon' ? 'この武器の名前は？' : 'このキャラクターの名前は？';
  const dummies = shuffleArray(poolItems.filter(x => x.name !== target.name))
    .slice(0, 3)
    .map(x => x.name);

  return {
    splashKind,
    defaultQ,
    target,
    dummies,
  };
}

function pickRandomSplashTarget(poolMode = 'both') {
  const candidates = [];
  if ((poolMode === 'both' || poolMode === 'character') && charSplashList.length > 0) {
    charSplashList.forEach(item => candidates.push(buildSplashTargetEntry('character', item, charSplashList)));
  }
  if ((poolMode === 'both' || poolMode === 'weapon') && weaponSplashList.length > 0) {
    weaponSplashList.forEach(item => candidates.push(buildSplashTargetEntry('weapon', item, weaponSplashList)));
  }
  if (candidates.length === 0) return null;
  return candidates[Math.floor(Math.random() * candidates.length)];
}

// 通常問題・名刺・シルエット画像（キャラ／武器）をすべて「1問＝1枠」で展開
function getExpandedVarietyQuestions() {
  const expanded = [];
  for (const v of varietyQuestions) {
    if (!v) continue;

    if (v.type === 'namecard_who' || v.type === 'namecard_which') {
      if (namecardList.length >= 4) {
        for (const nc of namecardList) {
          expanded.push({
            ...v,
            id: `${v.id || v.type}_${nc.name}`,
            _namecardTarget: nc,
          });
        }
      }
    } else if (v.type === 'splash_silhouette_who' || v.type === 'splash_who') {
      const poolMode = v.poolMode || 'both';
      if ((poolMode === 'both' || poolMode === 'character') && charSplashList.length > 0) {
        for (const item of charSplashList) {
          expanded.push({
            ...v,
            id: `${v.id || 'splash'}_char_${item.fileName || item.name}`,
            _splashTarget: buildSplashTargetEntry('character', item, charSplashList),
          });
        }
      }
      if ((poolMode === 'both' || poolMode === 'weapon') && weaponSplashList.length > 0) {
        for (const item of weaponSplashList) {
          expanded.push({
            ...v,
            id: `${v.id || 'splash'}_weapon_${item.fileName || item.name}`,
            _splashTarget: buildSplashTargetEntry('weapon', item, weaponSplashList),
          });
        }
      }
    } else {
      expanded.push(v);
    }
  }
  return expanded;
}

function getBgmSourcePool() {
  const fromJson = getExpandedVarietyQuestions().filter(v => Boolean(v && v.audioUrl));
  const combined = [...bgmList, ...fromJson];
  const seen = new Set();
  return combined.filter(item => {
    const key = item.audioUrl || item.id;
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// バラエティ出題用：通常問題・名刺・シルエット（画像1枚＝1枠）・BGM（曲1曲＝1枠）を1つの同一プールに統合
function getVarietyCombinedPool() {
  const baseExpanded = getExpandedVarietyQuestions();
  const bgmPool = getBgmSourcePool();
  const seen = new Set();
  const merged = [];

  for (const item of [...baseExpanded, ...bgmPool]) {
    if (!item) continue;
    const key = item.id || item.audioUrl || `${item.type || 'v'}_${item.question}_${item.answer}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
  }
  return merged;
}

function buildVarietyQuestionObject(v, kindOverride = null) {
  const isBgmItem = Boolean(v && (v.type === 'bgm_character' || v.audioUrl));
  const targetKind = kindOverride || (quizKind === 'bgm' ? 'bgm' : (isBgmItem ? 'bgm' : 'variety'));

  // ① 名刺：この画像の名刺は誰の？
  if (v && v.type === 'namecard_who' && v._namecardTarget) {
    const target = v._namecardTarget;
    const dummies = shuffleArray(namecardList.filter(x => x.name !== target.name))
      .slice(0, 3)
      .map(x => x.name);
    const qText = (v.question || 'この画像の名刺は誰の？').replace(/\{name\}/g, target.name);
    const expText = (v.explanation || 'この名刺は「{name}」の名刺です。').replace(/\{name\}/g, target.name);
    return {
      kind: 'variety',
      question: qText,
      answer: target.name,
      forceChoice: false,
      showChoicesBeforeBuzz: Boolean(v.showChoicesBeforeBuzz),
      acceptAnswers: getCharAcceptAnswers(target.name),
      choices: shuffleArray([target.name, ...dummies]),
      choiceDetails: [],
      varietyAnswerPool: uniqueVarietyAnswerPool,
      hintIcons: [],
      media: {
        imageUrl: target.imageUrl,
        audioUrl: '',
        videoUrl: '',
        isSilhouette: false,
      },
      explanation: expText,
    };
  }

  // ② 名刺逆問：〇〇の名刺はどれ？
  if (v && v.type === 'namecard_which' && v._namecardTarget) {
    const target = v._namecardTarget;
    const others = shuffleArray(namecardList.filter(x => x.name !== target.name)).slice(0, 3);
    const picked4 = shuffleArray([target, ...others]);
    const correctIdx = picked4.findIndex(x => x.name === target.name);
    const answerLabel = String(correctIdx + 1);
    const fullWidthMap = { '1': '１', '2': '２', '3': '３', '4': '４' };
    const choiceDetails = picked4.map((item, idx) => ({
      label: String(idx + 1),
      iconUrl: item.imageUrl,
    }));
    const qText = (v.question || '「{name}」の名刺はどれ？').replace(/\{name\}/g, target.name);
    const expText = (v.explanation || '「{name}」の名刺は {answer} 番です。')
      .replace(/\{name\}/g, target.name)
      .replace(/\{answer\}/g, answerLabel);

    return {
      kind: 'variety',
      question: qText,
      answer: answerLabel,
      forceChoice: true,
      showChoicesBeforeBuzz: true,
      acceptAnswers: [answerLabel, fullWidthMap[answerLabel], `${answerLabel}番`].filter(Boolean),
      choices: choiceDetails.map(c => c.label),
      choiceDetails,
      varietyAnswerPool: [],
      hintIcons: [],
      media: null,
      explanation: expText,
    };
  }

  // ③ ガチャスプラッシュ（キャラ／武器）シルエット問題
  if (v && (v.type === 'splash_silhouette_who' || v.type === 'splash_who')) {
    const picked = v._splashTarget || pickRandomSplashTarget(v.poolMode || 'both');
    if (picked) {
      const { splashKind, defaultQ, target, dummies } = picked;
      const qTemplate = splashKind === 'weapon'
        ? (v.weaponQuestion || defaultQ)
        : (v.question || defaultQ);
      const qText = qTemplate.replace(/\{name\}/g, target.name);
      const expText = (v.explanation || '正解は「{name}」です。').replace(/\{name\}/g, target.name);
      const acceptList = splashKind === 'character'
        ? getCharAcceptAnswers(target.name)
        : (target.acceptAnswers || []);

      return {
        kind: 'variety',
        question: qText,
        answer: target.name,
        forceChoice: false,
        showChoicesBeforeBuzz: Boolean(v.showChoicesBeforeBuzz),
        acceptAnswers: acceptList,
        choices: shuffleArray([target.name, ...dummies]),
        choiceDetails: [],
        varietyAnswerPool: uniqueVarietyAnswerPool,
        hintIcons: [],
        media: {
          imageUrl: target.imageUrl,
          audioUrl: '',
          videoUrl: '',
          isSilhouette: typeof v.silhouette === 'boolean' ? v.silhouette : (v.type === 'splash_silhouette_who'),
        },
        explanation: expText,
      };
    }
  }

  // ④ 通常のバラエティ・BGM問題
  const isBgmChar = v.type === 'bgm_character' || targetKind === 'bgm' || Boolean(v.audioUrl);
  const matchedMeta = isBgmChar ? findBgmMetaByFileName(v.fileName || v.title || '') : null;
  const resolvedTitle = cleanBgmTitle(matchedMeta?.title || v.title || v.fileName || '');
  const resolvedVol = v.vol || matchedMeta?.vol || '';
  const resolvedDetail = v.detail || matchedMeta?.detail || '';
  const resolvedAnswer = isBgmChar
    ? cleanBgmTitle(matchedMeta?.characterName || v.characterName || v.answer || '')
    : (v.answer || '');

  let dummies = (v.dummyChoices || [])
    .filter(Boolean)
    .map(d => cleanBgmTitle(d))
    .filter(d => d && d !== resolvedAnswer)
    .slice(0, 3);

  if (isBgmChar && dummies.length < 3) {
    const pool = getBgmSourcePool()
      .map(x => cleanBgmTitle(x.characterName || x.answer || ''))
      .filter(a => a && a !== resolvedAnswer);
    for (const cand of shuffleArray(pool)) {
      if (!dummies.includes(cand)) dummies.push(cand);
      if (dummies.length >= 3) break;
    }
  }

  const resolvedQuestion = isBgmChar
    ? (v.question || 'このBGMが使われたキャラクターは誰？')
    : v.question;

  const rawExp = v.explanation || (isBgmChar
    ? '曲名「{title}」（{vol} / {detail}）'
    : `正解は「${resolvedAnswer}」です。`);

  const formattedExp = rawExp
    .replace(/\{title\}/g, resolvedTitle)
    .replace(/\{vol\}/g, resolvedVol)
    .replace(/\{detail\}/g, resolvedDetail);

  const isChoiceText = isBgmChar ? true : Boolean(
    v.showChoicesBeforeBuzz ||
    v.forceChoice ||
    dummies.length === 1 ||
    /(^次のうち|次の.*うち|間違っているのは|正しいのは)/.test(resolvedQuestion)
  );

  return {
    kind: targetKind,
    question: resolvedQuestion,
    answer: resolvedAnswer,
    forceChoice: isChoiceText,
    showChoicesBeforeBuzz: Boolean(v.showChoicesBeforeBuzz),
    acceptAnswers: v.acceptAnswers || getCharAcceptAnswers(resolvedAnswer),
    choices: shuffleArray([resolvedAnswer, ...dummies]),
    choiceDetails: [],
    varietyAnswerPool: uniqueVarietyAnswerPool,
    hintIcons: [],
    media: (v.imageUrl || v.audioUrl || v.videoUrl) ? {
      imageUrl: v.imageUrl || '',
      audioUrl: v.audioUrl || '',
      videoUrl: v.videoUrl || '',
      isSilhouette: Boolean(v.isSilhouette),
    } : null,
    explanation: formattedExp,
  };
}

function getGitHubToken() {
  let token = localStorage.getItem('github_pat');
  if (!token) {
    token = prompt('【初回設定】GitHubのアクセストークン（repo権限）を入力してください:');
    if (!token) return null;
    token = token.trim();
    localStorage.setItem('github_pat', token);
  }
  return token;
}

function b64EncodeUnicode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.byteLength; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

async function saveVarietyToGitHub() {
  localStorage.setItem(LS_VARIETY_KEY, JSON.stringify(varietyQuestions));
  rebuildVarietyHelpers();
  const token = getGitHubToken();
  if (!token) {
    alert('トークン未入力のため、このブラウザ内のみに一時保存しました。');
    return;
  }

  try {
    const url = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${VARIETY_JSON_PATH}`;
    let sha = undefined;
    const getRes = await fetch(url, { headers: { Authorization: `token ${token}` } });
    if (getRes.ok) {
      const data = await getRes.json();
      sha = data.sha;
    }

    const content = b64EncodeUnicode(JSON.stringify(varietyQuestions, null, 2));
    const putRes = await fetch(url, {
      method: 'PUT',
      headers: {
        Authorization: `token ${token}`,
        Accept: 'application/vnd.github.v3+json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: 'Update variety-quiz.json via Quiz Admin Panel',
        content,
        ...(sha ? { sha } : {}),
      }),
    });

    if (putRes.ok) {
      alert('GitHubへの保存が完了しました！数分後に全ユーザーへ反映されます。');
    } else {
      const err = await putRes.json();
      alert('GitHub保存に失敗しました: ' + (err.message || putRes.status));
      if (putRes.status === 401 || putRes.status === 403) localStorage.removeItem('github_pat');
    }
  } catch (e) {
    alert('通信エラーによりGitHubへ保存できませんでした。');
  }
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const idx = res.indexOf('base64,');
      resolve(idx >= 0 ? res.slice(idx + 7) : res);
    };
    reader.onerror = () => reject(new Error('ファイルの読み込みに失敗しました。'));
    reader.readAsDataURL(file);
  });
}

function sanitizeRepoFolder(raw) {
  let clean = String(raw || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  clean = clean.replace(/\.\.+/g, '').replace(/[^a-zA-Z0-9_\-\/]/g, '');
  return clean || 'guesser/media';
}

function sanitizeFileName(raw) {
  const base = String(raw || 'file').trim().replace(/\s+/g, '_');
  return base.replace(/[^a-zA-Z0-9._\-]/g, '') || `media_${Date.now()}`;
}

function toQuizRelativePath(repoPath) {
  if (repoPath.startsWith('guesser/')) return repoPath.slice('guesser/'.length);
  return '../' + repoPath;
}

async function uploadMediaFileToGitHub(fileInputId, targetUrlInputId, subDefault) {
  const fileEl = document.getElementById(fileInputId);
  const urlEl = document.getElementById(targetUrlInputId);
  const statusEl = document.getElementById('vMediaUploadStatus');
  const folderEl = document.getElementById('vMediaFolderInput');

  const file = fileEl?.files?.[0];
  if (!file) {
    alert('アップロードするファイルを選択してください。');
    return;
  }

  if (file.size > 25 * 1024 * 1024) {
    if (!confirm('ファイルサイズが25MBを超えています（GitHubの制限や読み込み遅延の原因になる可能性があります）。続行しますか？')) {
      return;
    }
  }

  const token = getGitHubToken();
  if (!token) return;

  const folder = sanitizeRepoFolder(folderEl?.value || `guesser/media/${subDefault}`);
  const safeName = `${Date.now()}_${sanitizeFileName(file.name)}`;
  const repoPath = `${folder}/${safeName}`;

  if (statusEl) {
    statusEl.textContent = `⏳ "${repoPath}" へアップロード中…`;
    statusEl.classList.remove('hidden');
  }

  try {
    const base64Content = await readFileAsBase64(file);
    const apiUrl = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${repoPath}`;
    let sha = undefined;
    const getRes = await fetch(apiUrl, { headers: { Authorization: `token ${token}` } });
    if (getRes.ok) {
      const data = await getRes.json();
      sha = data.sha;
    }

    const putRes = await fetch(apiUrl, {
      method: 'PUT',
      headers: {
        Authorization: `token ${token}`,
        Accept: 'application/vnd.github.v3+json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: `Upload quiz media: ${repoPath}`,
        content: base64Content,
        ...(sha ? { sha } : {}),
      }),
    });

    if (putRes.ok) {
      const relPath = toQuizRelativePath(repoPath);
      if (urlEl) urlEl.value = relPath;
      if (fileEl) fileEl.value = '';
      if (statusEl) {
        statusEl.textContent = `✅ アップロード完了: ${relPath}（※GitHub Pages反映まで1〜2分かかる場合があります）`;
      }
    } else {
      const err = await putRes.json();
      if (statusEl) statusEl.textContent = `❌ 失敗: ${err.message || putRes.status}`;
      if (putRes.status === 401 || putRes.status === 403) localStorage.removeItem('github_pat');
    }
  } catch (e) {
    if (statusEl) statusEl.textContent = `❌ アップロード中にエラーが発生しました: ${e.message}`;
  }
}

// ---------------------------------------------------------------------------
// セットアップUI
// ---------------------------------------------------------------------------
function bindSetupUI() {
  document.querySelectorAll('[data-kind]').forEach(btn => {
    btn.addEventListener('click', () => {
      quizKind = btn.dataset.kind;
      syncSetupButtons();
    });
  });
  document.querySelectorAll('[data-qgenre]').forEach(btn => {
    btn.addEventListener('click', () => {
      quizGenre = btn.dataset.qgenre;
      syncSetupButtons();
    });
  });
  document.querySelectorAll('[data-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      quizMode = btn.dataset.mode;
      syncSetupButtons();
    });
  });
  document.querySelectorAll('[data-rule]').forEach(btn => {
    btn.addEventListener('click', () => {
      quizRule = btn.dataset.rule;
      syncSetupButtons();
    });
  });
  document.getElementById('quizStartBtn')?.addEventListener('click', startQuizSession);
}

function syncSetupButtons() {
  document.querySelectorAll('[data-kind]').forEach(b => b.classList.toggle('active', b.dataset.kind === quizKind));
  document.querySelectorAll('[data-qgenre]').forEach(b => b.classList.toggle('active', b.dataset.qgenre === quizGenre));
  document.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('active', b.dataset.mode === quizMode));
  document.getElementById('quizDiffGroup')?.classList.toggle('hidden', quizKind !== 'variety');
  document.querySelectorAll('[data-rule]').forEach(b => b.classList.toggle('active', b.dataset.rule === quizRule));
  document.getElementById('quizGenreGroup')?.classList.toggle('hidden', quizKind !== 'data');
}

// ---------------------------------------------------------------------------
// クイズ進行
// ---------------------------------------------------------------------------
function getSoloSourcePool() {
  if (quizKind === 'bgm') {
    return getBgmSourcePool();
  }
  return getVarietyCombinedPool();
}

function startQuizSession() {
  const pool = getSoloSourcePool();
  if (quizKind === 'variety' && pool.length === 0) {
    alert('バラエティクイズの問題がまだ登録されていません。');
    return;
  }
  if (quizKind === 'bgm' && pool.length === 0) {
    alert('BGMクイズ（音声付き問題）がまだ登録されていません。files/Characters_BGM/ に音声を追加するか、管理画面（🔐）から音声URL付きの問題を追加してください。');
    return;
  }

  questionNumber = 0;
  correctCount = 0;
  challengeLives = 3;
  sessionHistory = [];
  varietyQueue = shuffleArray([...pool]);

  document.getElementById('quizSetupCard')?.classList.add('hidden');
  document.getElementById('quizResultCard')?.classList.add('hidden');
  document.getElementById('quizPlayCard')?.classList.remove('hidden');

  loadNextQuestion();
}

function shuffleArray(arr) {
  const c = [...arr];
  for (let i = c.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [c[i], c[j]] = [c[j], c[i]];
  }
  return c;
}

function buildNextQuestion() {
  if (quizKind === 'data') {
    return window.GenshinQuizEngine.generateDataQuestion(quizGenre, Math.random, '../files');
  }

  const pool = getSoloSourcePool();
  if (varietyQueue.length === 0) {
    varietyQueue = shuffleArray([...pool]);
  }
  const idx = quizKind === 'variety'
    ? window.GenshinQuizEngine.pickIndex(varietyQueue, quizMode)
    : varietyQueue.length - 1;
  const [v] = varietyQueue.splice(idx, 1);
  return buildVarietyQuestionObject(v);
}

function loadNextQuestion() {
  answeredCurrent = false;
  questionNumber++;
  soloBgmRoundToken++;
  currentQuestion = buildNextQuestion();

  if (!currentQuestion) {
    alert('問題の生成に失敗しました。');
    return;
  }

  updateHud();
  renderQuestionCard();
}

function updateHud() {
  const kindLabel = { data: 'データクイズ', variety: 'バラエティ', bgm: 'BGMクイズ' }[quizKind] || 'クイズ';
  const diffLabel = quizKind === 'variety' ? (quizMode === 'hard' ? 'ハード' : 'ノーマル') : '4択';
  document.getElementById('hudModeBadge').textContent = `${kindLabel} / ${diffLabel}`;

  const progressText = quizRule === 'ten' ? `第 ${questionNumber} / 10 問` : `第 ${questionNumber} 問`;
  document.getElementById('hudProgress').textContent = progressText;
  document.getElementById('hudScore').textContent = `正解: ${correctCount}`;

  const livesEl = document.getElementById('hudLives');
  if (quizRule === 'challenge') {
    livesEl.classList.remove('hidden');
    livesEl.textContent = '❤️'.repeat(Math.max(0, challengeLives)) + '🖤'.repeat(Math.max(0, 3 - challengeLives));
  } else {
    livesEl.classList.add('hidden');
  }
}

function isNamecardUrl(url) {
  return String(url || '').includes('Characters_Namecard');
}

function clearSoloBgmDelayTimer() {
  if (soloBgmDelayTimer) {
    clearTimeout(soloBgmDelayTimer);
    soloBgmDelayTimer = null;
  }
}

function renderSoloMedia(media) {
  const box = document.getElementById('quizMediaBox');
  if (!box) return;
  stopSoloMedia();
  box.innerHTML = '';

  if (!media || (!media.imageUrl && !media.audioUrl && !media.videoUrl)) {
    box.classList.add('hidden');
    return;
  }

  const isBgmAudio = Boolean(media.audioUrl && (quizKind === 'bgm' || currentQuestion?.kind === 'bgm'));

  if (media.imageUrl) {
    const img = document.createElement('img');
    img.alt = '問題画像';
    const ncClass = isNamecardUrl(media.imageUrl) ? ' is-namecard-img' : '';
    const silClass = media.isSilhouette ? ' is-silhouette' : '';
    img.className = `quiz-media-img${ncClass}${silClass}`;
    img.id = 'soloMediaImg';
    img.dataset.originalSrc = media.imageUrl;
    img.onerror = () => img.remove();
    box.appendChild(img);
    img.src = media.imageUrl;
    if (media.isSilhouette) {
      applyQuizSilhouette(img);
    }
  }
  if (media.audioUrl) {
    const badge = document.createElement('span');
    badge.className = 'quiz-bgm-badge';
    badge.id = 'soloBgmBadge';
    badge.textContent = isBgmAudio ? '⏳ 3秒後にBGM再生開始…' : '🎶 BGM再生中';

    const audio = document.createElement('audio');
    audio.src = media.audioUrl;
    audio.volume = getSavedAudioVolume();
    audio.muted = getSavedAudioMuted();
    audio.controls = true;
    audio.loop = isBgmAudio;
    audio.autoplay = !isBgmAudio;
    audio.className = 'quiz-media-audio';
    audio.id = 'soloMediaAudio';
    audio.addEventListener('volumechange', () => {
      try {
        localStorage.setItem(LS_AUDIO_VOLUME_KEY, String(audio.volume));
        localStorage.setItem(LS_AUDIO_MUTED_KEY, audio.muted ? '1' : '0');
      } catch (e) { /* noop */ }
    });
    box.append(badge, audio);

    if (isBgmAudio) {
      const token = soloBgmRoundToken;
      soloBgmDelayTimer = setTimeout(() => {
        if (token !== soloBgmRoundToken) return;
        badge.textContent = '🎶 BGMループ再生中';
        audio.loop = true;
        audio.play().catch(() => {});
      }, SOLO_BGM_DELAY_MS);
    } else {
      audio.play().catch(() => {});
    }
  }
  if (media.videoUrl) {
    const video = document.createElement('video');
    video.src = media.videoUrl;
    video.controls = true;
    video.playsInline = true;
    video.className = 'quiz-media-video';
    video.id = 'soloMediaVideo';
    box.appendChild(video);
  }
  box.classList.remove('hidden');
}

function stopSoloMedia() {
  clearSoloBgmDelayTimer();
  const audio = document.getElementById('soloMediaAudio');
  if (audio) {
    try {
      audio.pause();
      audio.currentTime = 0;
    } catch (e) { /* noop */ }
  }
  const video = document.getElementById('soloMediaVideo');
  if (video) { try { video.pause(); } catch (e) { /* noop */ } }
}

function renderQuestionCard() {
  document.getElementById('quizQuestionText').textContent = currentQuestion.question;
  renderSoloMedia(currentQuestion.media);

  const hasChoiceImages = Boolean(
    currentQuestion.choiceDetails &&
    currentQuestion.choiceDetails.some(c => isNamecardUrl(c.iconUrl))
  );

  const textChoicesEl = document.getElementById('quizTextChoices');
  if (textChoicesEl) {
    textChoicesEl.innerHTML = '';
    textChoicesEl.classList.remove('is-namecard-preview-grid');
    if (quizDiff !== 'easy' && currentQuestion.forceChoice && Array.isArray(currentQuestion.choices)) {
      if (hasChoiceImages) {
        textChoicesEl.classList.add('is-namecard-preview-grid');
        currentQuestion.choiceDetails.forEach(c => {
          const div = document.createElement('div');
          div.className = 'quiz-text-choice-item is-namecard-preview-item';
          const num = document.createElement('strong');
          num.textContent = `${c.label}.`;
          const img = document.createElement('img');
          img.src = c.iconUrl;
          img.alt = `選択肢 ${c.label}`;
          img.className = 'quiz-text-choice-img';
          img.onerror = () => img.remove();
          div.append(num, img);
          textChoicesEl.appendChild(div);
        });
      } else {
        currentQuestion.choices.forEach((choice, idx) => {
          const div = document.createElement('div');
          div.className = 'quiz-text-choice-item';
          div.textContent = `${idx + 1}. ${choice}`;
          textChoicesEl.appendChild(div);
        });
      }
      textChoicesEl.classList.remove('hidden');
    } else {
      textChoicesEl.classList.add('hidden');
    }
  }

  const iconsRow = document.getElementById('quizIconsRow');
  iconsRow.innerHTML = '';
  if (currentQuestion.hintIcons && currentQuestion.hintIcons.length > 0) {
    currentQuestion.hintIcons.forEach(icon => {
      const chip = document.createElement('div');
      chip.className = 'quiz-hint-chip';
      const img = document.createElement('img');
      img.src = icon.url;
      img.alt = icon.label;
      img.onerror = () => chip.remove();
      const span = document.createElement('span');
      span.textContent = icon.label;
      chip.append(img, span);
      iconsRow.appendChild(chip);
    });
    iconsRow.classList.remove('hidden');
  } else {
    iconsRow.classList.add('hidden');
  }

  const fb = document.getElementById('quizFeedback');
  fb.classList.add('hidden');
  fb.textContent = '';
  document.getElementById('quizNextBtn').classList.add('hidden');

  const choicesGrid = document.getElementById('quizChoicesGrid');
  const inputWrap = document.getElementById('quizInputWrap');

  if (quizDiff === 'easy') {
    inputWrap.classList.add('hidden');
    choicesGrid.classList.remove('hidden');
    choicesGrid.classList.toggle('is-namecard-grid', hasChoiceImages);
    choicesGrid.innerHTML = '';

    const items = (currentQuestion.choiceDetails && currentQuestion.choiceDetails.length > 0)
      ? currentQuestion.choiceDetails
      : currentQuestion.choices.map(c => ({ label: c, iconUrl: '' }));

    items.forEach(choiceObj => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'quiz-choice-btn';
      btn.dataset.value = choiceObj.label;

      const isNc = isNamecardUrl(choiceObj.iconUrl);
      if (choiceObj.iconUrl) {
        btn.classList.add('has-icon');
        if (isNc) btn.classList.add('is-namecard-choice');
        const img = document.createElement('img');
        img.src = choiceObj.iconUrl;
        img.alt = choiceObj.label;
        img.className = 'quiz-choice-icon';
        img.onerror = () => {
          img.remove();
          btn.classList.remove('has-icon', 'is-namecard-choice');
        };
        btn.appendChild(img);
      }

      const span = document.createElement('span');
      span.textContent = choiceObj.label;
      btn.appendChild(span);

      btn.addEventListener('click', () => submitAnswer(choiceObj.label, btn));
      choicesGrid.appendChild(btn);
    });
  } else {
    choicesGrid.classList.add('hidden');
    choicesGrid.classList.remove('is-namecard-grid');
    inputWrap.classList.remove('hidden');
    const input = document.getElementById('quizAnswerInput');
    const submitBtn = document.getElementById('quizAnswerSubmit');
    const hint = document.getElementById('quizInputHint');
    input.value = '';
    input.disabled = false;
    submitBtn.disabled = false;
    closeQuizSuggest();

    if (hasChoiceImages) {
      hint.textContent = '💡 正解だと思う名刺の番号（1〜4）を入力してください。';
    } else if (quizDiff === 'normal') {
      hint.textContent = '💡 入力すると候補（サジェスト）が表示されます。';
    } else {
      hint.textContent = currentQuestion.answerType === 'entity'
        ? '🔥 ハード：愛称不可・正式名称のみで解答してください。'
        : '🔥 ハード：サジェストなし（漢字またはひらがな読みで解答）。';
    }
    setTimeout(() => input.focus(), 50);
  }
}

// ---------------------------------------------------------------------------
// プレイ画面イベント（入力・サジェスト・次へ）
// ---------------------------------------------------------------------------
function bindPlayUI() {
  const input = document.getElementById('quizAnswerInput');
  input?.addEventListener('input', () => {
    if (quizDiff !== 'normal' || answeredCurrent) return;
    const q = input.value.trim();
    if (!q) { closeQuizSuggest(); return; }
    const results = window.GenshinQuizEngine.searchQuizSuggestions(currentQuestion, q);
    renderQuizSuggest(results);
  });

  input?.addEventListener('keydown', e => {
    const list = document.getElementById('quizSuggestList');
    const isOpen = list && !list.classList.contains('hidden');
    if (e.key === 'ArrowDown' && isOpen) {
      e.preventDefault();
      suggestIndex = Math.min(suggestIndex + 1, suggestItems.length - 1);
      highlightSuggest();
    } else if (e.key === 'ArrowUp' && isOpen) {
      e.preventDefault();
      suggestIndex = Math.max(suggestIndex - 1, -1);
      highlightSuggest();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (isOpen && suggestIndex >= 0 && suggestItems[suggestIndex]) {
        selectQuizSuggest(suggestItems[suggestIndex].name);
      } else {
        submitAnswer(input.value);
      }
    } else if (e.key === 'Escape') {
      closeQuizSuggest();
    }
  });

  document.getElementById('quizAnswerSubmit')?.addEventListener('click', () => {
    submitAnswer(document.getElementById('quizAnswerInput').value);
  });

  document.addEventListener('click', e => {
    if (!e.target.closest('.quiz-input-wrap')) closeQuizSuggest();
  });

  document.getElementById('quizNextBtn')?.addEventListener('click', () => {
    stopSoloMedia();
    if (shouldEndSession()) {
      showFinalResult();
    } else {
      loadNextQuestion();
    }
  });

  document.getElementById('quizQuitBtn')?.addEventListener('click', () => {
    stopSoloMedia();
    if (sessionHistory.length > 0 && confirm('現在の結果を終了して結果画面を見ますか？')) {
      showFinalResult();
    } else if (sessionHistory.length === 0 || confirm('設定画面に戻りますか？')) {
      document.getElementById('quizPlayCard').classList.add('hidden');
      document.getElementById('quizSetupCard').classList.remove('hidden');
    }
  });
}

function renderQuizSuggest(items) {
  const list = document.getElementById('quizSuggestList');
  suggestItems = items;
  suggestIndex = -1;
  if (!items || items.length === 0) { closeQuizSuggest(); return; }

  list.innerHTML = '';
  items.forEach(entry => {
    const row = document.createElement('div');
    row.className = 'suggest-item';
    if (entry.iconUrl) {
      const img = document.createElement('img');
      img.src = entry.iconUrl;
      img.className = 'suggest-icon';
      img.onerror = () => img.remove();
      row.appendChild(img);
    }
    const span = document.createElement('span');
    span.textContent = entry.sub ? `${entry.name} (${entry.sub})` : entry.name;
    row.appendChild(span);
    row.addEventListener('mousedown', e => {
      e.preventDefault();
      selectQuizSuggest(entry.name);
    });
    list.appendChild(row);
  });
  list.classList.remove('hidden');
}

function highlightSuggest() {
  const rows = document.querySelectorAll('#quizSuggestList .suggest-item');
  rows.forEach((r, i) => r.classList.toggle('highlighted', i === suggestIndex));
}

function selectQuizSuggest(name) {
  document.getElementById('quizAnswerInput').value = name;
  closeQuizSuggest();
  submitAnswer(name);
}

function closeQuizSuggest() {
  document.getElementById('quizSuggestList')?.classList.add('hidden');
  suggestIndex = -1;
}

function submitAnswer(value, clickedBtn = null) {
  if (answeredCurrent) return;
  let trimmed = String(value || '').trim();
  if (!trimmed) return;

  if (currentQuestion?.choiceDetails?.some(c => isNamecardUrl(c.iconUrl))) {
    trimmed = trimmed
      .replace(/[１２３４]/g, s => String.fromCharCode(s.charCodeAt(0) - 0xFEE0))
      .replace(/番$/, '');
  }

  answeredCurrent = true;
  closeQuizSuggest();
  clearSoloBgmDelayTimer();

  const soloImg = document.getElementById('soloMediaImg');
  if (soloImg && soloImg.classList.contains('is-silhouette')) {
    revealQuizSilhouette(soloImg);
  }
  const audio = document.getElementById('soloMediaAudio');
  if (audio) {
    if (quizKind === 'bgm' || currentQuestion?.kind === 'bgm') {
      audio.loop = true;
      if (audio.paused) audio.play().catch(() => {});
      const badge = document.getElementById('soloBgmBadge');
      if (badge) badge.textContent = '🎶 解説中もBGMループ再生中（「次の問題へ」まで継続）';
    } else {
      try { audio.pause(); } catch (e) { /* noop */ }
    }
  }
  const video = document.getElementById('soloMediaVideo');
  if (video) { try { video.pause(); } catch (e) { /* noop */ } }

  const isCorrect = window.GenshinQuizEngine.checkQuizAnswer(currentQuestion, trimmed, quizDiff);
  if (isCorrect) {
    correctCount++;
  } else if (quizRule === 'challenge') {
    challengeLives--;
  }

  sessionHistory.push({
    question: currentQuestion.question,
    answer: currentQuestion.answer,
    userAnswer: trimmed,
    isCorrect,
  });

  if (quizDiff === 'easy') {
    document.querySelectorAll('#quizChoicesGrid .quiz-choice-btn').forEach(btn => {
      btn.disabled = true;
      const val = btn.dataset.value || btn.textContent;
      if (val === currentQuestion.answer) btn.classList.add('is-correct');
      else if (btn === clickedBtn && !isCorrect) btn.classList.add('is-wrong');
    });
  } else {
    document.getElementById('quizAnswerInput').disabled = true;
    document.getElementById('quizAnswerSubmit').disabled = true;
  }

  updateHud();

  const fb = document.getElementById('quizFeedback');
  fb.className = `quiz-feedback ${isCorrect ? 'correct' : 'wrong'}`;
  fb.innerHTML = isCorrect
    ? `<strong>⭕ 正解！</strong><br>${escapeHtml(currentQuestion.explanation)}`
    : `<strong>❌ 不正解… 正解は「${escapeHtml(currentQuestion.answer)}」</strong><br>${escapeHtml(currentQuestion.explanation)}`;
  fb.classList.remove('hidden');

  const nextBtn = document.getElementById('quizNextBtn');
  nextBtn.textContent = shouldEndSession() ? '結果を見る →' : '次の問題へ →';
  nextBtn.classList.remove('hidden');
}

function shouldEndSession() {
  if (quizRule === 'ten' && questionNumber >= 10) return true;
  if (quizRule === 'challenge' && challengeLives <= 0) return true;
  return false;
}

// ---------------------------------------------------------------------------
// 結果画面 & 共有
// ---------------------------------------------------------------------------
function showFinalResult() {
  stopSoloMedia();
  document.getElementById('quizPlayCard').classList.add('hidden');
  document.getElementById('quizResultCard').classList.remove('hidden');

  const total = sessionHistory.length;
  document.getElementById('quizFinalScore').textContent = `${correctCount} / ${total} 問正解`;
  const rate = total > 0 ? Math.round((correctCount / total) * 100) : 0;
  const ruleLabel = { ten: '10問モード', endless: 'エンドレスモード', challenge: 'チャレンジモード' }[quizRule];
  document.getElementById('quizResultSub').textContent = `${ruleLabel}（正答率 ${rate}%）`;

  const list = document.getElementById('quizHistoryList');
  list.innerHTML = '';
  sessionHistory.forEach((h, i) => {
    const div = document.createElement('div');
    div.className = `quiz-history-item ${h.isCorrect ? 'ok' : 'ng'}`;
    div.innerHTML = `<b>Q${i + 1}.</b> ${escapeHtml(h.question)}<br>
      <span>${h.isCorrect ? '⭕' : '❌'} あなた: ${escapeHtml(h.userAnswer)} / 正解: <b>${escapeHtml(h.answer)}</b></span>`;
    list.appendChild(div);
  });
}

function bindResultUI() {
  document.getElementById('quizRetryBtn')?.addEventListener('click', startQuizSession);
  document.getElementById('quizBackSetupBtn')?.addEventListener('click', () => {
    document.getElementById('quizResultCard').classList.add('hidden');
    document.getElementById('quizSetupCard').classList.remove('hidden');
  });
  document.getElementById('quizShareBtn')?.addEventListener('click', () => {
    const text = buildQuizShareText();
    window.open(`https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
  });
  document.getElementById('quizCopyBtn')?.addEventListener('click', () => {
    navigator.clipboard.writeText(buildQuizShareText()).then(() => alert('結果をコピーしました！'));
  });
}

function buildQuizShareText() {
  const kindLabel = { data: 'データクイズ', variety: 'バラエティクイズ', bgm: 'BGMクイズ' }[quizKind] || 'クイズ';
  const diffLabel = quizKind === 'variety' ? (quizMode === 'hard' ? 'ハード' : 'ノーマル') : '4択';
  const ruleLabel = { ten: '10問', endless: 'エンドレス', challenge: 'チャレンジ' }[quizRule];
  const marks = sessionHistory.map(h => (h.isCorrect ? '⭕' : '❌')).join('');
  return `#GenshinGuesser ${kindLabel} [${diffLabel}/${ruleLabel}]\n結果: ${correctCount}/${sessionHistory.length} 問正解！\n${marks}\nhttps://rakiku.github.io/Genshinguesser/guesser/quiz.html`;
}

// ---------------------------------------------------------------------------
// バラエティクイズ管理者モーダル
// ---------------------------------------------------------------------------
function bindAdminUI() {
  document.getElementById('varietyAdminTrigger')?.addEventListener('click', () => {
    adminClicks++;
    clearTimeout(adminClickTimer);
    adminClickTimer = setTimeout(() => { adminClicks = 0; }, 10000);
    if (adminClicks >= 10) {
      adminClicks = 0;
      clearTimeout(adminClickTimer);
      document.getElementById('vAdminPassInput').value = '';
      document.getElementById('vAuthError').classList.add('hidden');
      document.getElementById('vAuthOverlay').classList.remove('hidden');
      document.getElementById('vAuthModal').classList.remove('hidden');
    }
  });

  document.getElementById('vAuthClose')?.addEventListener('click', closeVAuth);
  document.getElementById('vAuthOverlay')?.addEventListener('click', closeVAuth);
  document.getElementById('vAuthSubmit')?.addEventListener('click', handleVAuth);
  document.getElementById('vAdminPassInput')?.addEventListener('keydown', e => { if (e.key === 'Enter') handleVAuth(); });

  document.getElementById('vManageClose')?.addEventListener('click', closeVManage);
  document.getElementById('vManageOverlay')?.addEventListener('click', closeVManage);
  document.getElementById('vSaveBtn')?.addEventListener('click', handleSaveVarietyQuestion);
  document.getElementById('vCancelEditBtn')?.addEventListener('click', resetVarietyForm);

  document.getElementById('vUploadImageBtn')?.addEventListener('click', () => uploadMediaFileToGitHub('vImageFileInput', 'vImageUrlInput', 'images'));
  document.getElementById('vUploadAudioBtn')?.addEventListener('click', () => uploadMediaFileToGitHub('vAudioFileInput', 'vAudioUrlInput', 'audio'));
  document.getElementById('vUploadVideoBtn')?.addEventListener('click', () => uploadMediaFileToGitHub('vVideoFileInput', 'vVideoUrlInput', 'video'));
}

function closeVAuth() {
  document.getElementById('vAuthOverlay').classList.add('hidden');
  document.getElementById('vAuthModal').classList.add('hidden');
}

function handleVAuth() {
  if (document.getElementById('vAdminPassInput').value === ADMIN_PASS) {
    closeVAuth();
    resetVarietyForm();
    renderVarietyAdminList();
    document.getElementById('vManageOverlay').classList.remove('hidden');
    document.getElementById('vManageModal').classList.remove('hidden');
  } else {
    document.getElementById('vAuthError').classList.remove('hidden');
  }
}

function closeVManage() {
  document.getElementById('vManageOverlay').classList.add('hidden');
  document.getElementById('vManageModal').classList.add('hidden');
}

function resetVarietyForm() {
  document.getElementById('vDifficultyInput').value = '';
  document.getElementById('vEditIndex').value = '';
  document.getElementById('vQuestionInput').value = '';
  document.getElementById('vAnswerInput').value = '';
  document.getElementById('vAcceptInput').value = '';
  document.getElementById('vDummy1').value = '';
  document.getElementById('vDummy2').value = '';
  document.getElementById('vDummy3').value = '';
  document.getElementById('vShowChoicesInput').checked = false;
  document.getElementById('vImageUrlInput').value = '';
  document.getElementById('vAudioUrlInput').value = '';
  document.getElementById('vVideoUrlInput').value = '';
  document.getElementById('vExplanationInput').value = '';
  document.getElementById('vMediaUploadStatus')?.classList.add('hidden');
  document.getElementById('vSaveBtn').textContent = '追加してGitHubへ保存';
  document.getElementById('vCancelEditBtn').classList.add('hidden');
}

async function handleSaveVarietyQuestion() {
  const question = document.getElementById('vQuestionInput').value.trim();
  const answer = document.getElementById('vAnswerInput').value.trim();
  const dummies = [
    document.getElementById('vDummy1').value.trim(),
    document.getElementById('vDummy2').value.trim(),
    document.getElementById('vDummy3').value.trim(),
  ].filter(Boolean);
  const acceptRaw = document.getElementById('vAcceptInput').value.trim();
  const showChoicesBeforeBuzz = document.getElementById('vShowChoicesInput').checked;
  const imageUrl = document.getElementById('vImageUrlInput').value.trim();
  const audioUrl = document.getElementById('vAudioUrlInput').value.trim();
  const videoUrl = document.getElementById('vVideoUrlInput').value.trim();
  const explanation = document.getElementById('vExplanationInput').value.trim();

  if (!question || !answer || dummies.length < 1) {
    alert('問題文・正解・ダミー選択肢（最低1つ、通常3つ）を入力してください。');
    return;
  }

  const entry = {
    id: 'v_' + Date.now(),
    question,
    answer,
    acceptAnswers: acceptRaw ? acceptRaw.split(/[,、]/).map(s => s.trim()).filter(Boolean) : [],
    dummyChoices: dummies,
    explanation,
  };
  const difficulty = Number(document.getElementById('vDifficultyInput').value);
  if (difficulty) entry.difficulty = difficulty;
  if (showChoicesBeforeBuzz) entry.showChoicesBeforeBuzz = true;
  if (imageUrl) entry.imageUrl = imageUrl;
  if (audioUrl) entry.audioUrl = audioUrl;
  if (videoUrl) entry.videoUrl = videoUrl;

  const editIdx = document.getElementById('vEditIndex').value;
  if (editIdx !== '') {
    const prev = varietyQuestions[Number(editIdx)];
    entry.id = prev.id || entry.id;
    if (prev.type) entry.type = prev.type;
    if (prev.genre) entry.genre = prev.genre;
    varietyQuestions[Number(editIdx)] = entry;
  } else {
    varietyQuestions.unshift(entry);
  }

  resetVarietyForm();
  renderVarietyAdminList();
  await saveVarietyToGitHub();
}

function renderVarietyAdminList() {
  document.getElementById('vCountLabel').textContent = varietyQuestions.length;
  const list = document.getElementById('vAdminList');
  list.innerHTML = '';

  varietyQuestions.forEach((q, idx) => {
    const tags = [];
    if (q.type) tags.push(`自動展開:${q.type}`);
    if (q.showChoicesBeforeBuzz) tags.push('選択強制');
    if (q.imageUrl) tags.push('画像');
    if (q.audioUrl) tags.push('BGM');
    if (q.videoUrl) tags.push('動画');
    const tagStr = tags.length ? ` <span style="color:var(--accent);">[${tags.join('・')}]</span>` : '';

    const card = document.createElement('div');
    card.className = 'variety-item-card';
    card.innerHTML = `
      <div><strong>Q:</strong> ${escapeHtml(q.question)}${tagStr}</div>
      <div><strong>A:</strong> ${escapeHtml(q.answer || '(自動)')} <span style="opacity:.75;">（他択: ${(q.dummyChoices || []).map(escapeHtml).join(', ')}）</span></div>
    `;

    const actions = document.createElement('div');
    actions.className = 'variety-item-actions';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'icon-btn';
    editBtn.textContent = '編集';
    editBtn.onclick = () => {
      document.getElementById('vEditIndex').value = String(idx);
      document.getElementById('vQuestionInput').value = q.question;
      document.getElementById('vAnswerInput').value = q.answer || '';
      document.getElementById('vAcceptInput').value = (q.acceptAnswers || []).join(', ');
      document.getElementById('vDummy1').value = (q.dummyChoices || [])[0] || '';
      document.getElementById('vDummy2').value = (q.dummyChoices || [])[1] || '';
      document.getElementById('vDummy3').value = (q.dummyChoices || [])[2] || '';
      document.getElementById('vShowChoicesInput').checked = Boolean(q.showChoicesBeforeBuzz);
      document.getElementById('vDifficultyInput').value = q.difficulty || '';
      document.getElementById('vImageUrlInput').value = q.imageUrl || '';
      document.getElementById('vAudioUrlInput').value = q.audioUrl || '';
      document.getElementById('vVideoUrlInput').value = q.videoUrl || '';
      document.getElementById('vExplanationInput').value = q.explanation || '';
      document.getElementById('vSaveBtn').textContent = '更新してGitHubへ保存';
      document.getElementById('vCancelEditBtn').classList.remove('hidden');
    };

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'icon-btn';
    delBtn.textContent = '削除';
    delBtn.onclick = async () => {
      if (!confirm('この問題を削除しますか？')) return;
      varietyQuestions.splice(idx, 1);
      renderVarietyAdminList();
      await saveVarietyToGitHub();
    };

    actions.append(editBtn, delBtn);
    card.appendChild(actions);
    list.appendChild(card);
  });
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

window.getQuizVarietyQuestions = () => getVarietyCombinedPool();
window.buildGenshinVarietyQuestion = buildVarietyQuestionObject;
window.getQuizBgmQuestions = () => getBgmSourcePool();

function applyQuizSilhouette(imgEl) {
  if (!imgEl || imgEl.dataset.silApplied === '1' || imgEl.dataset.silProcessing === '1') return;
  if (!imgEl.dataset.originalSrc) imgEl.dataset.originalSrc = imgEl.src;

  imgEl.classList.add('is-silhouette');
  imgEl.classList.remove('is-revealed', 'is-sil-ready', 'is-sil-fallback');

  const process = () => {
    if (!imgEl.classList.contains('is-silhouette')) return;
    if (imgEl.dataset.silApplied === '1') return;
    imgEl.dataset.silProcessing = '1';

    try {
      const natW = imgEl.naturalWidth;
      const natH = imgEl.naturalHeight;
      if (!natW || !natH) throw new Error('empty image');

      const maxDim = 480;
      const scale = Math.min(1, maxDim / Math.max(natW, natH));
      const w = Math.max(1, Math.round(natW * scale));
      const h = Math.max(1, Math.round(natH * scale));

      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(imgEl, 0, 0, w, h);

      const imgData = ctx.getImageData(0, 0, w, h);
      const data = imgData.data;

      const corners = [
        0,
        (w - 1) * 4,
        (h - 1) * w * 4,
        ((h - 1) * w + (w - 1)) * 4,
      ];
      let bgR = 0, bgG = 0, bgB = 0, bgCount = 0;
      for (const idx of corners) {
        if (data[idx + 3] >= 30) {
          bgR += data[idx];
          bgG += data[idx + 1];
          bgB += data[idx + 2];
          bgCount++;
        }
      }

      const total = w * h;
      const isBg = new Uint8Array(total);

      if (bgCount > 0) {
        bgR = Math.round(bgR / bgCount);
        bgG = Math.round(bgG / bgCount);
        bgB = Math.round(bgB / bgCount);

        const matchBg = (pIdx) => {
          const i = pIdx * 4;
          const a = data[i + 3];
          if (a < 30) return true;
          return (
            Math.abs(data[i] - bgR) <= 24 &&
            Math.abs(data[i + 1] - bgG) <= 24 &&
            Math.abs(data[i + 2] - bgB) <= 24
          );
        };

        const queue = new Int32Array(total);
        let head = 0;
        let tail = 0;

        const pushIfBg = (pIdx) => {
          if (!isBg[pIdx] && matchBg(pIdx)) {
            isBg[pIdx] = 1;
            queue[tail++] = pIdx;
          }
        };

        for (let x = 0; x < w; x++) {
          pushIfBg(x);
          pushIfBg((h - 1) * w + x);
        }
        for (let y = 0; y < h; y++) {
          pushIfBg(y * w);
          pushIfBg(y * w + (w - 1));
        }

        while (head < tail) {
          const cur = queue[head++];
          const cx = cur % w;
          const cy = (cur - cx) / w;
          if (cx > 0) pushIfBg(cur - 1);
          if (cx < w - 1) pushIfBg(cur + 1);
          if (cy > 0) pushIfBg(cur - w);
          if (cy < h - 1) pushIfBg(cur + w);
        }
      }

      for (let p = 0; p < total; p++) {
        const i = p * 4;
        if (isBg[p] || data[i + 3] < 30) {
          data[i + 3] = 0;
        } else {
          data[i] = 17;
          data[i + 1] = 17;
          data[i + 2] = 17;
        }
      }

      ctx.putImageData(imgData, 0, 0);
      const silUrl = canvas.toDataURL('image/png');
      imgEl.dataset.silApplied = '1';
      delete imgEl.dataset.silProcessing;
      imgEl.src = silUrl;
      imgEl.classList.add('is-sil-ready');
    } catch (e) {
      delete imgEl.dataset.silProcessing;
      imgEl.classList.add('is-sil-fallback', 'is-sil-ready');
    }
  };

  if (imgEl.complete && imgEl.naturalWidth > 0) {
    process();
  } else {
    imgEl.addEventListener('load', process, { once: true });
    imgEl.addEventListener('error', () => {
      delete imgEl.dataset.silProcessing;
    }, { once: true });
  }
}

function revealQuizSilhouette(imgEl) {
  if (!imgEl) return;
  imgEl.classList.remove('is-silhouette', 'is-sil-ready', 'is-sil-fallback');
  imgEl.classList.add('is-revealed');
  delete imgEl.dataset.silProcessing;
  delete imgEl.dataset.silApplied;
  const orig = imgEl.dataset.originalSrc;
  if (orig && imgEl.src !== orig) {
    imgEl.src = orig;
  }
}

window.applyQuizSilhouette = applyQuizSilhouette;
window.revealQuizSilhouette = revealQuizSilhouette;
