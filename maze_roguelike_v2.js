/**
 * ダーク探索ローグライク - Node.js完全版 v5.0
 * Original by TarKy / 移植・改善: Claude
 *
 * v5.0 変更点（v4.0 → v5.0）:
 *  [I] 探索ナレーション: 部屋タイプ・HP・周囲状況に応じた状況描写
 *  [I] 移動時の環境テキスト: ランダムな雰囲気メッセージ
 *  [I] 戦闘フレーバーテキスト: ダメージ量・ヒット・回避に応じた演出
 *  [I] HP緊急警告: 低HP時の切迫感テキスト
 *  [I] ボス戦強化: フェーズ移行台詞・特殊行動演出
 *  [I] 死亡演出強化: 状況に応じた最期のナレーション
 *  [I] アイテム取得・使用のフレーバー追加
 *  [I] レベルアップ演出強化
 *
 * v4.0 変更点（v3.0 → v4.0）:
 *  [U] 初回移動時のみ「静寂を裂くように…」を表示（起動時から移動時に移動）
 *  [U] 全コマンドにミニマップを右カラム常時表示（displayWithMiniMap）
 *  [U] buildMapLines() を分離し displayMap / displayWithMiniMap で共用
 *  [U] ANSI幅対応の padEndVisible でレイアウト崩れ防止（全角/半角考慮）
 *  [S] pathCache を let に修正（resetGame で再代入可能に）
 *  [S] loadGame でクラスインスタンスを復元（prototype喪失を修正）
 *  [S] saveGame/loadGame に maze・specialRooms・boss・walls を追加
 *  [A] moveEnemies() を実装し move() から毎ターン呼び出し
 *  [A] 戦闘の破損行（enemy.hp < enemy.maxHp ? ...）を削除・修正
 *  [A] SPD を戦闘に反映（ターン順・回避・電光一撃）
 *  [B] BFS の queue.shift() をヘッドポインタ方式に変更（O(n²)→O(n)）
 *  [B] displayMap で敵位置を Set でキャッシュ（O(敵数)→O(1)）
 *  [B] pathCache に上限を設け肥大化を防止
 *  [C] rl.close() の二重呼び出しを修正
 *  [C] 未使用の randomBytes インポートを削除
 *  [C] Enemy に maxHp フィールドを追加
 *  [+] 商人部屋を実装（購入メニュー）
 *  [+] 暗い部屋の効果を実装（敵が激怒し ATK+1）
 *  [+] ボス戦に guard/charge・フェーズ2を実装
 *  [+] 逃走成功率を SPD に連動
 */

"use strict";

const fs = require("fs");
const readline = require("readline");
const QRCode = require("qrcode");

// ─────────────────────────────────────────────────────────────
// カラー出力（ANSI）
// ─────────────────────────────────────────────────────────────
const colors = {
  reset: "\x1b[0m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  magenta: "\x1b[35m",
  cyan: "\x1b[36m",
  white: "\x1b[37m",
  brightRed: "\x1b[91m",
};

const colorNames = {
  WHITE: colors.white,
  RED: colors.red,
  GREEN: colors.green,
  YELLOW: colors.yellow,
  BLUE: colors.blue,
  MAGENTA: colors.magenta,
  CYAN: colors.cyan,
  BRIGHT_RED: colors.brightRed,
};

// ─────────────────────────────────────────────────────────────
// 定数
// ─────────────────────────────────────────────────────────────
const MAZE_SIZE = 15;
const CHASE_RADIUS = 4;
const LOSE_RADIUS = 7;
const INITIAL_HP = 12;
const INITIAL_ATK = 2;
const INITIAL_SPD = 3;
const BOSS_HP = 20;
const BOSS_ATK = 4;
const BOSS_SPD = 2;
const PATH_CACHE_MAX = 300; // [B] キャッシュ上限
const DODGE_PER_SPD = 7; // SPD差1につき回避率+7%
const MAX_DODGE = 35; // 最大回避率 35%

// ─────────────────────────────────────────────────────────────
// 没入感テキストテーブル
// ─────────────────────────────────────────────────────────────

// 移動時の環境ナレーション（ランダム）
const AMBIENT_TEXTS = [
  "遠くで水の滴る音が聞こえる。",
  "冷たい風が足元をなでていく。",
  "壁の向こうで何かが動く気配がした。",
  "松明の炎が揺らめき、影が踊る。",
  "石畳の隙間から、黴の匂いが漂う。",
  "微かな唸り声が、どこかから聞こえた。",
  "奥深くから、金属が擦れる音がする。",
  "静寂が耳を圧迫するような、深い闇の中。",
  "足音が迷宮の壁に反響して、自分の数が増えたように感じた。",
  "どこかで骨が踏み砕かれる音がした。前の探索者の成れの果てか。",
];

// HP状況別ナレーション
const HP_FLAVOR = {
  critical: [
    // 30%以下
    colors.brightRed + "── 血の味がする。まずい…" + colors.reset,
    colors.brightRed + "── 視界が霞む。限界が近い。" + colors.reset,
    colors.brightRed + "── 傷が深い。このままでは…" + colors.reset,
  ],
  low: [
    // 50%以下
    colors.red + "── 体が重い。慎重に行かなければ。" + colors.reset,
    colors.red + "── 傷が痛む。回復しておきたい。" + colors.reset,
  ],
  full: [
    // 90%以上
    colors.green + "── 体は万全だ。" + colors.reset,
  ],
};

// 攻撃ヒット時のフレーバー（ダメージ量別）
const ATTACK_FLAVOR_PLAYER = {
  high: ["会心の一撃！", "急所を捉えた！", "必殺の一撃が炸裂した！"],
  mid: ["手応えあり！", "まずまずの一撃。", "確かなダメージを与えた。"],
  low: ["浅い傷をつけた。", "かすり傷程度か…", "少しだけ削った。"],
};
const ATTACK_FLAVOR_ENEMY = {
  high: [
    "激しい打撃を受けた！",
    "ズシリと重い一撃！",
    "強烈な一撃が突き刺さる！",
  ],
  mid: ["鋭い爪が掠める。", "重い打撃を受けた。", "ダメージを受けた。"],
  low: ["軽い一撃。なんとか耐えた。", "掠り傷程度だ。", "小さなダメージ。"],
};

// 戦闘勝利フレーバー
const VICTORY_FLAVOR = [
  "息を整え、先へ進む。",
  "敵の屍を踏み越え、奥へと向かう。",
  "返り血を拭い、歩みを再開する。",
  "静寂が戻った。しかし、ここで気を緩めるわけにはいかない。",
];

// 部屋タイプ別入室テキスト
const ROOM_ENTER_FLAVOR = {
  merchant: [
    "燭台の光の中に、にこやかな人影が見えた。",
    "香辛料と革の匂い。商人がいるようだ。",
  ],
  spring: [
    "清らかな泉の音が耳に届く。疲れた体が癒されていく…",
    "冷たく透き通った水が、傷口をやさしく洗う。",
  ],
  shrine: [
    "古い祠が薄明かりの中に浮かび上がる。何かを感じた。",
    "祠の前に立つと、不思議な力が体に流れ込んできた。",
  ],
  dark: [
    "空気が重い。視界が歪む気がする……",
    "暗黒が渦を巻くように立ち込める。背筋が凍りつく。",
  ],
};

// ボスフェーズ2移行台詞
const BOSS_PHASE2_LINES = [
  "「ちぃ……小癪な！」",
  "「まだだ……まだ終わらんッ！！」",
  "「貴様……本気を出させるとは……！」",
];

// 逃走成功テキスト
const ESCAPE_SUCCESS = [
  "必死に走り、曲がり角を幾つも曲がった。追ってくる気配はない。",
  "全力で駆け、敵を撒くことができた。心臓が激しく打っている。",
  "間一髪、暗がりに身を潜め、やり過ごした。",
];

// 逃走失敗テキスト
const ESCAPE_FAIL = [
  "足がもつれ、逃げられなかった！",
  "出口を見つける前に、敵に追いつかれた！",
  "逃げ道がない！戦うしかない！",
];

// 死亡ナレーション（残りHP別）
const DEATH_FLAVOR = [
  "── 遠くに、光が見える気がした。",
  "── 迷宮の冷たい空気が、最期の呼吸を奪っていく……",
  "── あなたの名は、この迷宮に刻まれた。",
];

// ユーティリティ: 配列からランダム取得
function pickRandom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

// HP状態テキストを返す
function getHpFlavor() {
  const ratio = player.hp / player.maxHp;
  if (ratio <= 0.3) return pickRandom(HP_FLAVOR.critical);
  if (ratio <= 0.5) return pickRandom(HP_FLAVOR.low);
  if (ratio >= 0.9) return pickRandom(HP_FLAVOR.full);
  return null;
}

// ダメージ量に応じた攻撃フレーバーを返す
function getAttackFlavor(dmg, maxAtk, table) {
  const ratio = dmg / maxAtk;
  if (ratio >= 1.5) return pickRandom(table.high);
  if (ratio >= 0.8) return pickRandom(table.mid);
  return pickRandom(table.low);
}

// ─────────────────────────────────────────────────────────────
// UIテーマ
// ─────────────────────────────────────────────────────────────
const THEMES = {
  default: {
    wall: "#",
    enemy: "E",
    item: "I",
    player: "P",
    goal: "B",
    floor: ".",
    unknown: "?",
    explored: "·",
    special: "S",
  },
  fantasy: {
    wall: "■",
    enemy: "♞",
    item: "♦",
    player: "♖",
    goal: "◎",
    floor: "•",
    unknown: " ",
    explored: "·",
    special: "✦",
  },
  cyber: {
    wall: "▓",
    enemy: "∏",
    item: "¤",
    player: "λ",
    goal: "▲",
    floor: "·",
    unknown: "*",
    explored: "·",
    special: "©",
  },
};

const SYMBOL_COLORS = {
  wall: "WHITE",
  enemy: "RED",
  item: "GREEN",
  player: "YELLOW",
  goal: "MAGENTA",
  floor: "CYAN",
  unknown: "BLACK",
  explored: "BLUE",
  special: "MAGENTA",
};

class UIConfig {
  constructor(theme = "default", showColor = true) {
    this.theme = theme;
    this.showColor = showColor;
  }
  getSymbol(kind) {
    const sym = THEMES[this.theme]?.[kind] || "?";
    if (this.showColor) {
      const color = colorNames[SYMBOL_COLORS[kind]] || colors.white;
      return color + sym + colors.reset;
    }
    return sym;
  }
}

const ui = new UIConfig();

// ─────────────────────────────────────────────────────────────
// データクラス
// ─────────────────────────────────────────────────────────────
class StatusEffect {
  constructor(kind, turns) {
    this.kind = kind;
    this.turns = turns;
  }
}

class Item {
  constructor(name, display, effect, value, goldValue = 5, description = "") {
    this.name = name;
    this.display = display;
    this.effect = effect;
    this.value = value;
    this.goldValue = goldValue;
    this.description = description;
  }
}

const ITEM_TABLE = [
  new Item(
    "sword",
    "古びた剣|`sword`と入力",
    "atk",
    2,
    8,
    "ATK+2。重いが頼もしい。",
  ),
  new Item(
    "boots",
    "軽い靴|`boots`と入力",
    "spd",
    2,
    8,
    "SPD+2。足音が少し軽くなる。",
  ),
  new Item(
    "lantern",
    "灯火|`lantern`と入力",
    "vision",
    1,
    10,
    "視界+1。暗闇が少し晴れる。",
  ),
  new Item(
    "cursed",
    "呪いの爪|`cursed`と入力",
    "cursed",
    0,
    2,
    "HP-3, ATK+5。代償を払う力。",
  ),
  new Item("heal", "回復薬|`heal`と入力", "heal", 5, 4, "HP+5を回復する。"),
];

const ITEM_BY_NAME = Object.fromEntries(ITEM_TABLE.map((i) => [i.name, i]));

// 商人の販売リスト
const SHOP_CATALOG = [
  { item: ITEM_BY_NAME["heal"], price: 8 },
  { item: ITEM_BY_NAME["sword"], price: 15 },
  { item: ITEM_BY_NAME["boots"], price: 15 },
  { item: ITEM_BY_NAME["lantern"], price: 12 },
];

class Player {
  constructor() {
    this.hp = INITIAL_HP;
    this.maxHp = INITIAL_HP;
    this.atk = INITIAL_ATK;
    this.spd = INITIAL_SPD;
    this.pos = [0, 0];
    this.items = [];
    this.skills = [];
    this.exp = 0;
    this.gold = 5;
    this.status = [];
    this.guarding = false;
    this.charging = false;
    this.level = 1;
  }
}

class Enemy {
  constructor(pos, hp, atk, spd) {
    this.pos = pos;
    this.hp = hp;
    this.maxHp = hp; // [C] maxHp を追加
    this.atk = atk;
    this.spd = spd;
    this.state = "patrol";
    this.patrolTarget = null;
    this.patrolSteps = 0;
    this.status = [];
  }
}

// ─────────────────────────────────────────────────────────────
// グローバル状態
// ─────────────────────────────────────────────────────────────
let mazeSize = MAZE_SIZE;
let visionRadius = 1;
let history = [];
let visible = new Set();
let explored = new Set();
let player = new Player();
let maze = [];
let walls = new Set();
let goal = [mazeSize - 1, mazeSize - 1];
let items = {};
let enemies = [];
let specialRooms = {};
let boss = {};
let pathCache = {}; // [S] let に変更（resetGame で再代入）
let hasMoved = false; // 初回移動フラグ

// ─────────────────────────────────────────────────────────────
// ユーティリティ
// ─────────────────────────────────────────────────────────────
function random(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function posToKey(pos) {
  return `${pos[0]},${pos[1]}`;
}
function keyToPos(key) {
  const [x, y] = key.split(",").map(Number);
  return [x, y];
}

// ─────────────────────────────────────────────────────────────
// ANSI 幅計算ユーティリティ（サイドバイサイド表示用）
// ─────────────────────────────────────────────────────────────
function stripAnsi(str) {
  return str.replace(/\x1b\[[0-9;]*m/g, "");
}
function visibleLength(str) {
  // 全角文字（CJK等）は幅2としてカウント
  let len = 0;
  for (const ch of stripAnsi(str)) {
    const code = ch.codePointAt(0);
    // CJK Unified Ideographs, Halfwidth/Fullwidth Forms, etc.
    len +=
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0x303e) ||
      (code >= 0x3041 && code <= 0x33bf) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xff01 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6)
        ? 2
        : 1;
  }
  return len;
}
function padEndVisible(str, width, padChar = " ") {
  const vLen = visibleLength(str);
  return str + padChar.repeat(Math.max(0, width - vLen));
}

// ─────────────────────────────────────────────────────────────
// 迷路生成
// ─────────────────────────────────────────────────────────────
function generateMaze(size) {
  const m = Array(size)
    .fill()
    .map(() => Array(size).fill(1));
  function carve(x, y) {
    const dirs = shuffle([
      [0, -2],
      [0, 2],
      [-2, 0],
      [2, 0],
    ]);
    for (const [dx, dy] of dirs) {
      const nx = x + dx,
        ny = y + dy;
      if (nx >= 0 && nx < size && ny >= 0 && ny < size && m[ny][nx] === 1) {
        m[ny - Math.floor(dy / 2)][nx - Math.floor(dx / 2)] = 0;
        m[ny][nx] = 0;
        carve(nx, ny);
      }
    }
  }
  m[0][0] = 0;
  carve(0, 0);
  m[size - 1][size - 1] = 0;
  return m;
}

function mazeToWalls(m) {
  const w = new Set();
  for (let y = 0; y < m.length; y++)
    for (let x = 0; x < m[y].length; x++)
      if (m[y][x] === 1) w.add(posToKey([x, y]));
  return w;
}

// ─────────────────────────────────────────────────────────────
// 視界
// ─────────────────────────────────────────────────────────────
function updateVisibility(pos) {
  visible = new Set();
  const [x, y] = pos;
  for (let dy = -visionRadius; dy <= visionRadius; dy++) {
    for (let dx = -visionRadius; dx <= visionRadius; dx++) {
      const nx = x + dx,
        ny = y + dy;
      if (nx >= 0 && nx < mazeSize && ny >= 0 && ny < mazeSize) {
        const k = posToKey([nx, ny]);
        visible.add(k);
        explored.add(k);
      }
    }
  }
}

// ─────────────────────────────────────────────────────────────
// 移動ヘルパー
// ─────────────────────────────────────────────────────────────
const FOUR_DIRS = [
  [0, -1],
  [0, 1],
  [-1, 0],
  [1, 0],
];

function manhattan(a, b) {
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
}

function freeNeighbors(pos, excl = new Set()) {
  const [x, y] = pos;
  const result = [];
  for (const [dx, dy] of FOUR_DIRS) {
    const nx = x + dx,
      ny = y + dy;
    const nk = posToKey([nx, ny]);
    if (
      nx >= 0 &&
      nx < mazeSize &&
      ny >= 0 &&
      ny < mazeSize &&
      !walls.has(nk) &&
      !excl.has(nk)
    )
      result.push([nx, ny]);
  }
  return result;
}

// ─────────────────────────────────────────────────────────────
// 敵AI: 経路探索
// ─────────────────────────────────────────────────────────────

// 簡潔版: Manhattan ヒューリスティック
function stepTowardSimple(src, dst, excl = new Set()) {
  const nbrs = freeNeighbors(src, excl);
  if (nbrs.length === 0) return src;
  nbrs.sort((a, b) => manhattan(a, dst) - manhattan(b, dst));
  return nbrs[0];
}

// [B] 高性能版: BFS + ヘッドポインタ（queue.shift() を廃止）
function stepTowardOptimal(src, dst, excl = new Set()) {
  const cacheKey = `${posToKey(src)}→${posToKey(dst)}`;

  if (pathCache[cacheKey] && !excl.has(posToKey(pathCache[cacheKey]))) {
    return pathCache[cacheKey];
  }

  // [B] キャッシュ上限: FIFO 方式で古いエントリを削除
  const cacheKeys = Object.keys(pathCache);
  if (cacheKeys.length >= PATH_CACHE_MAX) {
    delete pathCache[cacheKeys[0]];
  }

  // BFS: ヘッドポインタ方式で O(n) に改善
  const queue = [[src[0], src[1], null]]; // [x, y, firstStep]
  let head = 0;
  const visited = new Set([posToKey(src)]);

  while (head < queue.length) {
    const [x, y, firstStep] = queue[head++];
    if (x === dst[0] && y === dst[1]) {
      const result = firstStep ?? src;
      pathCache[cacheKey] = result;
      return result;
    }
    for (const [dx, dy] of FOUR_DIRS) {
      const nx = x + dx,
        ny = y + dy;
      const nk = posToKey([nx, ny]);
      if (
        nx >= 0 &&
        nx < mazeSize &&
        ny >= 0 &&
        ny < mazeSize &&
        !walls.has(nk) &&
        !visited.has(nk) &&
        !excl.has(nk)
      ) {
        visited.add(nk);
        queue.push([nx, ny, firstStep ?? [nx, ny]]);
      }
    }
  }

  return stepTowardSimple(src, dst, excl);
}

function stepToward(src, dst, excl = new Set()) {
  return enemies.length >= 3
    ? stepTowardSimple(src, dst, excl)
    : stepTowardOptimal(src, dst, excl);
}

// ─────────────────────────────────────────────────────────────
// UI 表示
// ─────────────────────────────────────────────────────────────
const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

function askInput(prompt = "") {
  return new Promise((resolve) =>
    rl.question(prompt, (s) => resolve(s.trim().toLowerCase())),
  );
}

function printDivider(colorKey = "WHITE") {
  console.log(
    (colorNames[colorKey] || colors.white) + "─".repeat(50) + colors.reset,
  );
}

function printSection(title) {
  console.log();
  printDivider("MAGENTA");
  console.log(colors.magenta + `  ◆ ${title}` + colors.reset);
  printDivider("MAGENTA");
}

async function slowPrint(text, colorKey = "WHITE", delayMs = 50) {
  const color = colorNames[colorKey] || colors.white;
  for (const ch of text) {
    process.stdout.write(color + ch + colors.reset);
    await new Promise((r) => setTimeout(r, delayMs));
  }
  console.log();
}

function displayStatus() {
  const hpBar =
    "█".repeat(Math.max(0, Math.round((player.hp / player.maxHp) * 10))) +
    "░".repeat(Math.max(0, 10 - Math.round((player.hp / player.maxHp) * 10)));
  console.log(
    colors.cyan +
      `
    HP    : ${player.hp}/${player.maxHp}  [${hpBar}]
    ATK   : ${player.atk}
    SPD   : ${player.spd}  (回避率 ${Math.min(MAX_DODGE, 0)}% / 敵との差で変動)
    EXP   : ${player.exp}
    Level : ${player.level}
    Gold  : ${player.gold} G
    ` +
      colors.reset,
  );
}

function displayItems() {
  if (player.items.length === 0) {
    console.log("アイテムを持っていません。");
    return;
  }
  console.log("持ち物:");
  player.items.forEach((item, i) => {
    console.log(`  ${i + 1}. ${item.display} - ${item.description}`);
  });
}

// [B] buildMapLines: マップ行を配列として返す（displayMap / minimap 共用）
// 敵位置を Set でキャッシュして O(敵数)→O(1) に
function buildMapLines() {
  const enemySet = new Set(enemies.map((e) => posToKey(e.pos)));
  const lines = [];
  for (let y = 0; y < mazeSize; y++) {
    let line = "";
    for (let x = 0; x < mazeSize; x++) {
      const key = posToKey([x, y]);
      if (x === player.pos[0] && y === player.pos[1]) {
        line += ui.getSymbol("player");
      } else if (enemySet.has(key)) {
        line += ui.getSymbol("enemy");
      } else if (x === goal[0] && y === goal[1]) {
        line += ui.getSymbol("goal");
      } else if (items[key]) {
        line += ui.getSymbol("item");
      } else if (specialRooms[key]) {
        line += ui.getSymbol("special");
      } else if (walls.has(key)) {
        line += visible.has(key)
          ? ui.getSymbol("wall")
          : explored.has(key)
            ? ui.getSymbol("explored")
            : ui.getSymbol("unknown");
      } else {
        line += visible.has(key)
          ? ui.getSymbol("floor")
          : explored.has(key)
            ? ui.getSymbol("explored")
            : ui.getSymbol("unknown");
      }
    }
    lines.push(line);
  }
  return lines;
}

function displayMap() {
  console.log();
  for (const line of buildMapLines()) console.log(line);
  console.log();
}

// ─────────────────────────────────────────────────────────────
// ミニマップを右カラムに常時表示
// ─────────────────────────────────────────────────────────────
const MINI_LEFT_WIDTH = 38;
const MAP_WIDTH = 23;

function displayWithMiniMap(leftLines = []) {
  const mapLines = buildMapLines();

  const coordStr = `(${player.pos[0]},${player.pos[1]})`;

  const rawHeader = `┌─ ミニマップ ${coordStr} ─┐`;

  const mapHeader =
    colors.cyan + padEndVisible(rawHeader, MAP_WIDTH) + colors.reset;

  const mapFooter =
    colors.cyan + `└${"─".repeat(MAP_WIDTH - 2)}┘` + colors.reset;

  const rightLines = [
    mapHeader,
    ...mapLines.map((line) => padEndVisible(line, MAP_WIDTH)),
    mapFooter,
  ];

  const maxRows = Math.max(leftLines.length, rightLines.length);

  console.log();

  for (let i = 0; i < maxRows; i++) {
    const left = leftLines[i] ?? "";

    const right = rightLines[i] ?? "";

    console.log(padEndVisible(left, MINI_LEFT_WIDTH) + "  " + right);
  }

  console.log();
}

// ─────────────────────────────────────────────────────────────
// [A] 敵の移動（毎ターン呼び出し）
// ─────────────────────────────────────────────────────────────
function moveEnemies() {
  const occupied = new Set(enemies.map((e) => posToKey(e.pos)));

  for (const enemy of enemies) {
    const dist = manhattan(enemy.pos, player.pos);

    // 状態遷移
    if (dist <= CHASE_RADIUS) enemy.state = "chase";
    else if (dist > LOSE_RADIUS) {
      enemy.state = "patrol";
      enemy.patrolTarget = null;
    }

    // すでにプレイヤーと同じマス（戦闘中）はスキップ
    if (dist === 0) continue;

    occupied.delete(posToKey(enemy.pos));

    let newPos;
    if (enemy.state === "chase") {
      newPos = stepToward(enemy.pos, player.pos, occupied);
    } else {
      // パトロール: ランダムな隣接マスへ
      const nbrs = freeNeighbors(enemy.pos, occupied);
      newPos = nbrs.length > 0 ? nbrs[random(0, nbrs.length - 1)] : enemy.pos;
    }

    enemy.pos = newPos;
    occupied.add(posToKey(newPos));

    // 移動後にプレイヤーと重なった（奇襲）
    if (newPos[0] === player.pos[0] && newPos[1] === player.pos[1]) {
      return enemy;
    }
  }
  return null;
}

// ─────────────────────────────────────────────────────────────
// アイテム使用
// ─────────────────────────────────────────────────────────────
function useItem(itemName) {
  const idx = player.items.findIndex((i) => i.name === itemName);
  if (idx === -1)
    return colors.red + "そのアイテムを持っていません。" + colors.reset;

  const item = player.items[idx];
  player.items.splice(idx, 1);

  switch (item.effect) {
    case "atk":
      player.atk += item.value;
      return (
        colors.yellow +
        `剣を構えると、体に力が満ちていく。ATK が ${item.value} 上昇した！` +
        colors.reset
      );
    case "spd":
      player.spd += item.value;
      return (
        colors.yellow +
        `靴を履くと、足取りが軽くなった。SPD が ${item.value} 上昇した！` +
        colors.reset
      );
    case "vision":
      visionRadius += item.value;
      updateVisibility(player.pos);
      return (
        colors.yellow + `灯火が闇を押し広げる。視界が広がった！` + colors.reset
      );
    case "heal":
      player.hp = Math.min(player.hp + item.value, player.maxHp);
      return (
        colors.green +
        `薬を飲むと、傷が癒えていく。HP が ${item.value} 回復した！` +
        colors.reset
      );
    case "cursed":
      player.hp -= 3;
      player.atk += 5;
      return (
        colors.red +
        `禍々しい力が全身を駆け抜ける……！ HP-3 だが ATK+5!!` +
        colors.reset
      );
    default:
      player.items.splice(idx, 0, item);
      return colors.red + "アイテムが使用できません。" + colors.reset;
  }
}

// ─────────────────────────────────────────────────────────────
// [+] 特別な部屋の処理
// ─────────────────────────────────────────────────────────────
async function handleSpecialRoom(nkey, roomType) {
  if (roomType === "merchant") {
    return await handleMerchant();
  } else if (roomType === "spring") {
    const healed = Math.min(3, player.maxHp - player.hp);
    player.hp += healed;
    return colors.green + `泉の水で癒された… HP+${healed}` + colors.reset;
  } else if (roomType === "shrine") {
    player.exp += 10;
    checkLevelUp();
    return colors.magenta + "祠から祝福を受けた… EXP+10" + colors.reset;
  } else if (roomType === "dark") {
    // [+] 暗い部屋の効果を実装: 敵が激怒して ATK+1
    for (const e of enemies) e.atk++;
    return (
      colors.red +
      "奇妙な闇が立ち込める… 付近の敵が激怒した！(全敵 ATK+1)" +
      colors.reset
    );
  }
  return null;
}

// [+] 商人部屋の購入メニュー
async function handleMerchant() {
  printSection("🪙 商人の店");
  console.log(colors.yellow + `所持金: ${player.gold} G` + colors.reset + "\n");
  SHOP_CATALOG.forEach((s, i) => {
    console.log(
      `  ${i + 1}. ${s.item.display}  ${s.price}G  ─  ${s.item.description}`,
    );
  });
  console.log("  0. 店を出る");

  const choice = await askInput(colors.cyan + ">> " + colors.reset);
  const idx = parseInt(choice) - 1;

  if (idx >= 0 && idx < SHOP_CATALOG.length) {
    const { item, price } = SHOP_CATALOG[idx];
    if (player.gold >= price) {
      player.gold -= price;
      player.items.push(item);
      return (
        colors.green +
        `${item.display} を購入した！（残金 ${player.gold} G）` +
        colors.reset
      );
    } else {
      return (
        colors.red +
        `所持金が足りない。（必要: ${price}G / 所持: ${player.gold}G）` +
        colors.reset
      );
    }
  }
  return colors.cyan + "また来てくれ。" + colors.reset;
}

// ─────────────────────────────────────────────────────────────
// レベルアップ判定
// ─────────────────────────────────────────────────────────────
async function checkLevelUp() {
  if (player.exp >= 50 * player.level) {
    player.level++;
    player.maxHp += 5;
    player.hp = player.maxHp;
    player.atk++;
    console.log();
    await slowPrint("── 体の奥底から、新たな力が目覚めた……！", "MAGENTA", 35);
    await slowPrint(
      `★ レベルアップ！Lv.${player.level}  MaxHP+5 ATK+1 HP全回復`,
      "MAGENTA",
      40,
    );
  }
}

// ─────────────────────────────────────────────────────────────
// 移動
// ─────────────────────────────────────────────────────────────
async function move(direction) {
  const [x, y] = player.pos;
  let nx = x,
    ny = y;

  if (direction === "north") ny--;
  else if (direction === "south") ny++;
  else if (direction === "east") nx++;
  else if (direction === "west") nx--;

  const nkey = posToKey([nx, ny]);
  if (nx < 0 || nx >= mazeSize || ny < 0 || ny >= mazeSize || walls.has(nkey)) {
    return colors.red + "壁に邪魔されている…" + colors.reset;
  }

  player.pos = [nx, ny];
  history.push([nx, ny]);
  updateVisibility(player.pos);

  // 環境テキスト（10ターンに1回程度）
  if (Math.random() < 0.15) {
    await slowPrint(pickRandom(AMBIENT_TEXTS), "BLUE", 20);
  }

  let msg = colors.blue + `(${nx}, ${ny})` + colors.reset;

  // アイテムチェック
  if (items[nkey]) {
    const item = items[nkey];
    player.items.push(item);
    delete items[nkey];
    const itemFlavors = {
      sword: "冷たい鉄の感触が手に馴染む。",
      boots: "足取りが軽くなった気がする。",
      lantern: "灯りが闇をやわらかく押しのける。",
      cursed: "触れた瞬間、体に鋭い痛みが走った…！",
      heal: "ほのかに甘い香りがする。",
    };
    const flavor = itemFlavors[item.name] || "";
    msg =
      colors.green +
      `『${item.display}』を手に入れた！` +
      colors.reset +
      (flavor ? "\n" + colors.cyan + flavor + colors.reset : "");
  }

  // 特別な部屋チェック
  if (specialRooms[nkey]) {
    const roomType = specialRooms[nkey];
    const enterFlavor = ROOM_ENTER_FLAVOR[roomType];
    if (enterFlavor) {
      await slowPrint(pickRandom(enterFlavor), "CYAN", 28);
    }
    const roomResult = await handleSpecialRoom(nkey, roomType);
    if (roomResult) msg = roomResult;
  }

  // プレイヤーが踏み込んだ先に敵
  const enemyHere = enemies.find((e) => e.pos[0] === nx && e.pos[1] === ny);
  if (enemyHere) {
    return await fightEnemy(enemyHere);
  }

  // [A] 敵を動かす（移動後）
  const ambusher = moveEnemies();
  if (ambusher) {
    await slowPrint("─── 背後から気配が…！", "RED", 30);
    console.log(colors.red + "奇襲だ！" + colors.reset);
    return await fightEnemy(ambusher);
  }

  // HP状況テキスト
  const hpFlavor = getHpFlavor();
  if (hpFlavor) msg += "\n" + hpFlavor;

  return msg;
}

// ─────────────────────────────────────────────────────────────
// [A][A] 戦闘: 通常敵 — バグ修正 + SPD 実装
// ─────────────────────────────────────────────────────────────
async function fightEnemy(enemy) {
  console.clear();
  printSection("⚔  敵との戦闘  ⚔");

  // 出現フレーバー
  const encounterFlavors = [
    "暗がりから、唸り声とともに影が躍り出た！",
    "足音に気づいた敵が、こちらへ向かってくる！",
    "鋭い爪が松明の光に反射した。逃げ場はない。",
    "何かが動いた。次の瞬間、敵が目の前に立っていた！",
  ];
  await slowPrint(pickRandom(encounterFlavors), "RED", 28);
  await slowPrint(
    `敵 HP: ${enemy.hp}  ATK: ${enemy.atk}  SPD: ${enemy.spd}`,
    "RED",
    25,
  );

  // SPD: ターン順・回避率の計算
  const playerFirst = player.spd >= enemy.spd;
  const dodgeChance = Math.max(
    0,
    Math.min(MAX_DODGE, (player.spd - enemy.spd) * DODGE_PER_SPD),
  );
  const blitz = player.spd >= enemy.spd * 2; // 電光一撃: 敵の2倍以上 SPD なら追加ダメージ

  if (!playerFirst) {
    await slowPrint("敵の方が素早い！先手を取られた。", "RED", 25);
  }
  if (dodgeChance > 0) {
    console.log(
      colors.cyan + `回避率: ${dodgeChance}%（SPD 差による）` + colors.reset,
    );
  }
  if (blitz) {
    console.log(
      colors.magenta +
        "電光一撃が発動可能！（SPD が敵の2倍以上）" +
        colors.reset,
    );
  }

  let turn = 0;
  while (player.hp > 0 && enemy.hp > 0) {
    turn++;
    console.log(colors.yellow + `\n─ ターン ${turn} ─` + colors.reset);
    console.log(
      `あなた: HP ${player.hp}/${player.maxHp}  |  敵: HP ${enemy.hp}/${enemy.maxHp}`,
    );

    // HP警告
    if (player.hp / player.maxHp <= 0.3) {
      console.log(
        colors.brightRed + "  ⚠ HP危険！回復か逃走を検討せよ！" + colors.reset,
      );
    }

    // 敵が先手の場合、プレイヤー行動前に攻撃
    if (!playerFirst && turn === 1) {
      await applyEnemyAttack(enemy, dodgeChance);
      if (player.hp <= 0) break;
    }

    const cmd = await askInput(
      colors.cyan + "[attack/guard/charge/use/escape] >> " + colors.reset,
    );

    if (cmd === "attack") {
      let dmg = player.atk;
      if (player.charging) {
        dmg *= 2;
        player.charging = false;
      }
      if (blitz) {
        dmg = Math.floor(dmg * 1.5);
      }
      enemy.hp -= dmg;
      const blitzNote = blitz
        ? colors.magenta + " ⚡電光一撃！" + colors.reset
        : "";
      const flavor = getAttackFlavor(
        dmg,
        player.atk * (blitz ? 1.5 : 1),
        ATTACK_FLAVOR_PLAYER,
      );
      console.log(
        colors.yellow +
          `あなたの攻撃！敵に ${dmg} のダメージ。` +
          colors.reset +
          blitzNote +
          colors.cyan +
          ` ${flavor}` +
          colors.reset,
      );
      player.guarding = false;
    } else if (cmd === "guard") {
      player.guarding = true;
      const guardFlavors = [
        "息を整え、構える。次の一撃を迎え撃つ準備ができた。",
        "盾を前に、身を低くした。ダメージが半減されるだろう。",
      ];
      console.log(colors.cyan + pickRandom(guardFlavors) + colors.reset);
    } else if (cmd === "charge") {
      player.charging = true;
      const chargeFlavors = [
        "奥歯を噛み締め、全力を次の一撃に込める…",
        "深く息を吸い込み、力を凝縮させていく……",
      ];
      console.log(colors.magenta + pickRandom(chargeFlavors) + colors.reset);
    } else if (cmd === "use") {
      displayItems();
      if (player.items.length > 0) {
        const name = await askInput("使うアイテム: ");
        console.log(useItem(name));
      }
      continue;
    } else if (cmd === "escape") {
      // [+] SPD 差で逃走成功率が変わる
      const escapeChance = 0.4 + Math.max(0, (player.spd - enemy.spd) * 0.08);
      if (Math.random() < escapeChance) {
        player.guarding = false;
        player.charging = false;
        await slowPrint(pickRandom(ESCAPE_SUCCESS), "GREEN", 28);
        return colors.green + "敵から逃げおおせた。" + colors.reset;
      } else {
        await slowPrint(pickRandom(ESCAPE_FAIL), "RED", 28);
      }
    } else {
      console.log(colors.red + `その行動は無効です。` + colors.reset);
      continue;
    }

    if (enemy.hp <= 0) break;

    // [A] 敵のターン（破損行を削除し、正しく実装）
    if (playerFirst || turn > 1) {
      await applyEnemyAttack(enemy, dodgeChance);
    }

    player.guarding = false;
  }

  if (enemy.hp <= 0) {
    player.exp += 20;
    player.gold += 10;
    enemies = enemies.filter((e) => e !== enemy);
    player.guarding = false;
    player.charging = false;
    await slowPrint(pickRandom(VICTORY_FLAVOR), "CYAN", 28);
    await slowPrint("敵を倒した！EXP+20  Gold+10", "GREEN", 35);
    await checkLevelUp();
    return "";
  } else {
    await slowPrint(pickRandom(DEATH_FLAVOR), "RED", 45);
    return colors.red + "敗北した…" + colors.reset;
  }
}

// 敵の攻撃処理（回避判定つき）
async function applyEnemyAttack(enemy, dodgeChance) {
  if (Math.random() * 100 < dodgeChance) {
    const dodgeFlavors = [
      "紙一重で躱した！",
      "間一髪、踏み込んで回避！",
      "敵の爪が空を切った！",
    ];
    console.log(
      colors.cyan +
        `敵の攻撃を回避した！ ${pickRandom(dodgeFlavors)}` +
        colors.reset,
    );
    return;
  }
  let dmg = enemy.atk;
  if (player.guarding) dmg = Math.ceil(dmg / 2);
  player.hp -= dmg;
  const guardNote = player.guarding
    ? colors.cyan + "（ガード！）" + colors.reset
    : "";
  const flavor = getAttackFlavor(dmg, enemy.atk, ATTACK_FLAVOR_ENEMY);
  console.log(
    colors.red +
      `敵の攻撃！あなたに ${dmg} のダメージ。${flavor}` +
      colors.reset +
      guardNote,
  );
}

// ─────────────────────────────────────────────────────────────
// [+] 戦闘: ボス — guard/charge 実装 + フェーズ2
// ─────────────────────────────────────────────────────────────
async function fightBoss() {
  console.clear();
  printSection("👹  FINAL BOSS  👹");
  await slowPrint("迷宮の最深部。", "MAGENTA", 60);
  await new Promise((r) => setTimeout(r, 400));
  await slowPrint("地の底から響くような声が、空気を震わせた。", "MAGENTA", 50);
  await new Promise((r) => setTimeout(r, 300));
  await slowPrint(
    "「よくぞここまで辿り着いた……だが、ここが終わりだ。」",
    "BRIGHT_RED",
    45,
  );
  await new Promise((r) => setTimeout(r, 500));
  await slowPrint("暗黒の王が現れた…！", "MAGENTA", 50);

  const dodgeChance = Math.max(
    0,
    Math.min(MAX_DODGE, (player.spd - BOSS_SPD) * DODGE_PER_SPD),
  );

  let turn = 0;
  while (player.hp > 0 && boss.hp > 0) {
    turn++;

    // フェーズ2 突入
    if (boss.phase === 1 && boss.hp <= Math.floor(boss.maxHp / 2)) {
      boss.phase = 2;
      boss.atk += 2;
      console.log();
      await slowPrint(pickRandom(BOSS_PHASE2_LINES), "BRIGHT_RED", 55);
      await slowPrint("ボスの身体が禍々しい光に包まれた！", "BRIGHT_RED", 40);
      await slowPrint("ボスが激怒した！ATK が上昇した！！", "BRIGHT_RED", 40);
    }

    console.log(
      colors.magenta +
        `\n─ ターン ${turn}  [フェーズ ${boss.phase}] ─` +
        colors.reset,
    );
    console.log(
      `あなた: HP ${player.hp}/${player.maxHp}  |  暗黒の王: HP ${boss.hp}/${boss.maxHp}`,
    );

    // HP警告
    if (player.hp / player.maxHp <= 0.3) {
      console.log(
        colors.brightRed +
          "  ⚠ HP危険！もうあと少しも耐えられない…！" +
          colors.reset,
      );
    }

    const cmd = await askInput(
      colors.cyan + "[attack/guard/charge/use] >> " + colors.reset,
    );

    if (cmd === "attack") {
      let dmg = player.atk;
      if (player.charging) {
        dmg *= 2;
        player.charging = false;
      }
      boss.hp -= dmg;
      const flavor = getAttackFlavor(dmg, player.atk * 2, ATTACK_FLAVOR_PLAYER);
      console.log(
        colors.yellow +
          `攻撃！ボスに ${dmg} のダメージ。${flavor}` +
          colors.reset,
      );
      player.guarding = false;
    } else if (cmd === "guard") {
      player.guarding = true;
      const guardFlavors = [
        "全身に力を込め、来たる一撃に備える。",
        "足を踏み締め、防御の構えをとった。",
      ];
      console.log(colors.cyan + pickRandom(guardFlavors) + colors.reset);
    } else if (cmd === "charge") {
      player.charging = true;
      const chargeFlavors = [
        "渾身の力を次の一撃に込める……！",
        "魂の限界まで力を絞り出す……！",
      ];
      console.log(colors.magenta + pickRandom(chargeFlavors) + colors.reset);
    } else if (cmd === "use") {
      displayItems();
      if (player.items.length > 0) {
        const name = await askInput("使うアイテム: ");
        console.log(useItem(name));
      }
    } else {
      console.log(colors.red + `その行動は無効です。` + colors.reset);
      continue;
    }

    if (boss.hp <= 0) {
      await printEpilogue();
      return "";
    }

    // ボスの攻撃
    if (Math.random() * 100 < dodgeChance) {
      const dodgeFlavors = [
        "寸でのところで躱した！",
        "ボスの攻撃が空を切る！",
        "間一髪！",
      ];
      console.log(
        colors.cyan +
          `ボスの攻撃を回避した！ ${pickRandom(dodgeFlavors)}` +
          colors.reset,
      );
    } else {
      // フェーズ2: 暗黒の波動（確率で特殊攻撃）
      if (boss.phase === 2 && Math.random() < 0.3) {
        const waveDmg = 3;
        player.hp -= waveDmg;
        const waveLines = [
          `暗黒の波動が全身を貫く！${waveDmg} の固定ダメージ！（ガード不可）`,
          `「闇に飲まれろ！」呪いの波動が炸裂！${waveDmg} ダメージ！（ガード不可）`,
        ];
        console.log(colors.brightRed + pickRandom(waveLines) + colors.reset);
      } else {
        let dmg = boss.atk;
        if (player.guarding) dmg = Math.ceil(dmg / 2);
        player.hp -= dmg;
        const guardNote = player.guarding
          ? colors.cyan + "（ガード！）" + colors.reset
          : "";
        const flavor = getAttackFlavor(dmg, boss.atk, ATTACK_FLAVOR_ENEMY);
        console.log(
          colors.red +
            `ボスの攻撃！${dmg} のダメージ。${flavor}` +
            colors.reset +
            guardNote,
        );
      }
    }

    player.guarding = false;
  }

  if (player.hp <= 0) {
    await slowPrint("「ふはは……弱き者よ、永遠に眠れ。」", "BRIGHT_RED", 45);
    await slowPrint(pickRandom(DEATH_FLAVOR), "RED", 45);
  }

  return colors.red + "ボスに敗北してしまった…" + colors.reset;
}

// ─────────────────────────────────────────────────────────────
// [S] セーブ / ロード（完全版）
// ─────────────────────────────────────────────────────────────
function saveGame() {
  const saveData = {
    player,
    enemies,
    items,
    goal,
    history,
    explored: Array.from(explored),
    mazeSize,
    visionRadius,
    maze, // [S] 追加: walls 復元に必要
    specialRooms, // [S] 追加
    boss, // [S] 追加
  };
  try {
    fs.writeFileSync("savegame.json", JSON.stringify(saveData, null, 2));
    console.log(colors.green + "ゲームをセーブしました。" + colors.reset);
  } catch (e) {
    console.log(
      colors.red + "セーブに失敗しました: " + e.message + colors.reset,
    );
  }
}

function loadGame() {
  try {
    const data = JSON.parse(fs.readFileSync("savegame.json", "utf-8"));

    // [S] Player prototype を復元（plain object → Player インスタンス）
    player = Object.assign(new Player(), data.player);

    // [S] Enemy prototype を復元
    enemies = (data.enemies || []).map((e) =>
      Object.assign(new Enemy(e.pos, e.hp, e.atk, e.spd), e),
    );

    items = data.items || {};
    goal = data.goal || [mazeSize - 1, mazeSize - 1];
    history = data.history || [];
    explored = new Set(data.explored || []);
    mazeSize = data.mazeSize || MAZE_SIZE;
    visionRadius = data.visionRadius || 1;
    specialRooms = data.specialRooms || {};
    boss = data.boss || {
      hp: BOSS_HP,
      maxHp: BOSS_HP,
      atk: BOSS_ATK,
      spd: BOSS_SPD,
      phase: 1,
    };

    // [S] maze からwalls を再構築
    if (data.maze) {
      maze = data.maze;
      walls = mazeToWalls(maze);
    }

    pathCache = {}; // 古いキャッシュは無効
    updateVisibility(player.pos);
    console.log(colors.green + "ゲームをロードしました。" + colors.reset);
  } catch (e) {
    console.log(
      colors.red +
        "セーブデータがありません。（" +
        e.message +
        "）" +
        colors.reset,
    );
  }
}
// ─────────────────────────────────────────────────────────────
// QR コード ASCII アート生成ヘルパー
// ─────────────────────────────────────────────────────────────
async function generateQRAscii(url) {
  return new Promise((resolve, reject) => {
    QRCode.toString(
      url,
      { type: "terminal", small: true, errorCorrectionLevel: "M" },
      (err, str) => (err ? reject(err) : resolve(str)),
    );
  });
}

// ─────────────────────────────────────────────────────────────
// オープニング演出関数
// ─────────────────────────────────────────────────────────────
async function openingCredits() {
  console.clear();

  console.log(
    colors.magenta +
      `
██████╗  █████╗ ██████╗ ██╗  ██╗
██╔══██╗██╔══██╗██╔══██╗██║ ██╔╝
██║  ██║███████║██████╔╝█████╔╝
██║  ██║██╔══██║██╔══██╗██╔═██╗
██████╔╝██║  ██║██║  ██║██║  ██╗
╚═════╝ ╚═╝  ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝
` +
      colors.reset,
  );

  await new Promise((r) => setTimeout(r, 1200));
}

async function cinematicTitle() {
  console.clear();

  await slowPrint("DARK LABYRINTH", "BRIGHT_RED", 80);

  await new Promise((r) => setTimeout(r, 800));
}

async function showIntro() {
  console.log();

  await slowPrint("あなたは、闇に閉ざされた迷宮へ足を踏み入れた。", "CYAN", 35);

  await slowPrint("最深部には`暗黒の王`が潜むという。", "CYAN", 35);

  await slowPrint("生きて帰れる保証はない……。", "MAGENTA", 40);

  console.log();
}

// ─────────────────────────────────────────────────────────────
// オープニング / エピローグ
// ─────────────────────────────────────────────────────────────
async function printEpilogue() {
  console.clear();
  await new Promise((r) => setTimeout(r, 800));
  console.log(
    colors.brightRed +
      `
  ██████╗ ███████╗ █████╗ ██████╗ 
  ██╔══██╗██╔════╝██╔══██╗██╔══██╗
  ██║  ██║█████╗  ███████║██║  ██║
  ██║  ██║██╔══╝  ██╔══██║██║  ██║
  ██████╔╝███████╗██║  ██║██████╔╝
  ╚═════╝ ╚══════╝╚═╝  ╚═╝╚═════╝ 
  ` +
      colors.reset,
  );

  await slowPrint("死闘の末、魔物は地に伏した。", "RED", 50);
  await slowPrint("迷宮を覆っていた闇が、嘘のように晴れていく…", "CYAN", 50);
  console.log();
  await new Promise((r) => setTimeout(r, 500));

  await slowPrint("あなたは迷路を抜け出した。", "GREEN", 50);
  printDivider("YELLOW");
  await slowPrint(`  最終レベル : Lv.${player.level}`, "YELLOW", 35);
  await slowPrint(`  獲得EXP    : ${player.exp}`, "YELLOW", 35);
  await slowPrint(`  歩数       : ${history.length} 歩`, "YELLOW", 35);
  await slowPrint(`  所持金貨   : ${player.gold} G`, "YELLOW", 35);
  printDivider("YELLOW");

  console.log();
  await slowPrint("これからも、あなたの冒険が続きますように。", "CYAN", 40);
  console.log();
  await new Promise((r) => setTimeout(r, 1000));

  // ── クレジット ──────────────────────────────────────────────
  console.log(colors.magenta + "─── Thank you for playing ───" + colors.reset);
  await new Promise((r) => setTimeout(r, 400));
  console.log(colors.brightRed + "\nDARK LABYRINTH - v5.0" + colors.reset);
  console.log(colors.cyan + "Original by TarKy | v3.0 改善版" + colors.reset);
  console.log(colors.cyan + "プログラミング研究会 | Pken" + colors.reset);
  console.log(colors.cyan + "OkamotoTakaaki | tarky342.com" + colors.reset);
  console.log();
  await new Promise((r) => setTimeout(r, 600));

  // ── QR コード ───────────────────────────────────────────────
  try {
    const qr = await generateQRAscii("https://tarky342.com");
    console.log(colors.white + "  ▸ tarky342.com" + colors.reset);
    console.log(colors.white + qr + colors.reset);
  } catch (e) {
    console.log(colors.yellow + "  https://tarky342.com" + colors.reset);
  }

  console.log();
}

// ─────────────────────────────────────────────────────────────
// 初期化
// ─────────────────────────────────────────────────────────────
function resetGame() {
  mazeSize = MAZE_SIZE;
  player = new Player();
  visionRadius = 1;
  history = [];
  visible = new Set();
  explored = new Set();
  pathCache = {}; // [S] let なので再代入 OK
  hasMoved = false; // 初回移動フラグをリセット

  maze = generateMaze(mazeSize);
  walls = mazeToWalls(maze);
  goal = [mazeSize - 1, mazeSize - 1];

  const freeCells = [];
  for (let y = 0; y < mazeSize; y++) {
    for (let x = 0; x < mazeSize; x++) {
      const key = posToKey([x, y]);
      if (
        !walls.has(key) &&
        (x !== 0 || y !== 0) &&
        (x !== goal[0] || y !== goal[1])
      )
        freeCells.push([x, y]);
    }
  }
  shuffle(freeCells);

  const pickable = ITEM_TABLE.filter((i) => i.name !== "cursed");
  items = {};
  for (let i = 0; i < Math.min(4, freeCells.length); i++)
    items[posToKey(freeCells[i])] = pickable[random(0, pickable.length - 1)];
  if (freeCells.length > 4)
    items[posToKey(freeCells[4])] = ITEM_BY_NAME["cursed"];

  enemies = [];
  for (let i = 0; i < 3; i++) {
    if (5 + i < freeCells.length)
      enemies.push(
        new Enemy(freeCells[5 + i], random(4, 8), random(1, 3), random(1, 3)),
      );
  }

  const roomTypes = ["merchant", "spring", "shrine", "dark"];
  specialRooms = {};
  roomTypes.forEach((type, i) => {
    const idx = 8 + i;
    if (idx < freeCells.length) specialRooms[posToKey(freeCells[idx])] = type;
  });

  boss = {
    hp: BOSS_HP,
    maxHp: BOSS_HP,
    atk: BOSS_ATK,
    spd: BOSS_SPD,
    phase: 1,
  };

  updateVisibility(player.pos);
}

// ─────────────────────────────────────────────────────────────
// ヘルプテキスト / 方向マップ
// ─────────────────────────────────────────────────────────────
const HELP_TEXT =
  colors.magenta +
  `
    移動    : north / south / east / west  または  w / a / s / d
    map     : マップ表示
    status  : ステータス確認
    item    : 持ち物確認
    use     : アイテム使用
    save    : セーブ
    load    : ロード
    theme   : テーマ変更（default / fantasy / cyber）
    help    : ヘルプ表示
    exit    : 終了

    ─── 戦闘中のコマンド ───
    attack  : 通常攻撃（溜め中なら2倍、SPD差があれば電光一撃）
    guard   : 防御（次の被ダメージ半減）
    charge  : 溜め（次の攻撃2倍）
    use     : アイテム使用
    escape  : 逃走（SPD が高いほど成功しやすい）

    ─── SPD の効果 ───
    敵より SPD が高い → 先手・回避率上昇・逃走成功率上昇
    敵の2倍以上 SPD  → 電光一撃（ATK ×1.5）が自動発動
  ` +
  colors.reset;

const DIR_MAP = {
  w: "north",
  north: "north",
  s: "south",
  south: "south",
  d: "east",
  east: "east",
  a: "west",
  west: "west",
};

// ─────────────────────────────────────────────────────────────
// ゲームループ
// ─────────────────────────────────────────────────────────────
async function gameLoop() {
  resetGame();

  await openingCredits();
  await cinematicTitle();
  await showIntro();

  console.log(
    colors.cyan + "\n[w/a/s/d] 移動   [help] コマンド一覧\n" + colors.reset,
  );
  // 初回表示: ミニマップとともにオープニングメッセージを並べて表示
  displayWithMiniMap([
    colors.magenta + "── 静寂の迷宮へようこそ ──" + colors.reset,
    colors.cyan + `目標: ボスを倒して脱出せよ` + colors.reset,
    colors.cyan + `  HP  : ${player.hp}/${player.maxHp}` + colors.reset,
    colors.cyan + `  ATK : ${player.atk}  SPD : ${player.spd}` + colors.reset,
    colors.cyan + `  EXP : ${player.exp}  Gold: ${player.gold}G` + colors.reset,
  ]);

  while (true) {
    if (player.hp <= 0) {
      await slowPrint(pickRandom(DEATH_FLAVOR), "RED", 45);
      await slowPrint(
        "体が動かない…次はもっと準備して来てください。",
        "RED",
        40,
      );
      console.log(
        `最終 Lv.${player.level} / EXP:${player.exp} / ${history.length}歩`,
      );
      break;
    }

    if (player.pos[0] === goal[0] && player.pos[1] === goal[1]) {
      const result = await fightBoss();
      if (result) console.log(result);
      break;
    }

    const cmd = await askInput(">> ");

    if (DIR_MAP[cmd]) {
      // 初回移動時だけ演出メッセージを表示
      if (!hasMoved) {
        hasMoved = true;
        await slowPrint(
          "静寂を裂くように、あなたの足音が響いた。",
          "MAGENTA",
          35,
        );
      }
      const result = await move(DIR_MAP[cmd]);
      // 移動結果をミニマップと並べて表示
      const leftLines = [];
      if (result) leftLines.push(result);
      leftLines.push(
        colors.cyan +
          `  HP ${player.hp}/${player.maxHp}  ATK ${player.atk}  SPD ${player.spd}  Gold ${player.gold}G` +
          colors.reset,
      );
      displayWithMiniMap(leftLines);
    } else if (cmd === "map") {
      displayWithMiniMap([
        colors.cyan + `  HP  : ${player.hp}/${player.maxHp}` + colors.reset,
        colors.cyan +
          `  ATK : ${player.atk}  SPD : ${player.spd}` +
          colors.reset,
        colors.cyan +
          `  EXP : ${player.exp}  Gold: ${player.gold}G` +
          colors.reset,
      ]);
    } else if (cmd === "status") {
      displayStatus();
      displayWithMiniMap([]);
    } else if (cmd === "item") {
      displayItems();
      displayWithMiniMap([]);
    } else if (cmd === "use") {
      displayItems();
      if (player.items.length > 0) {
        const name = await askInput("使うアイテム: ");
        const result = useItem(name);
        displayWithMiniMap([result]);
      }
    } else if (cmd === "save") {
      saveGame();
      displayWithMiniMap([colors.green + "セーブしました。" + colors.reset]);
    } else if (cmd === "load") {
      loadGame();
      displayWithMiniMap([colors.green + "ロードしました。" + colors.reset]);
    } else if (cmd === "theme") {
      console.log("テーマ: default / fantasy / cyber");
      const t = await askInput(">> ");
      if (THEMES[t]) {
        ui.theme = t;
        displayWithMiniMap([
          colors.cyan + `テーマを「${t}」に変更しました。` + colors.reset,
        ]);
      } else {
        console.log("無効なテーマです。");
      }
    } else if (cmd === "help") {
      console.log(HELP_TEXT);
      printSection("現在位置");
      displayStatus();
      displayWithMiniMap([]);
    } else if (cmd === "exit") {
      console.log("またいつか。");
      break; // [C] rl.close() は一箇所に統一
    } else {
      console.log(
        colors.red +
          `『${cmd}』は無効です。help で一覧を確認できます。` +
          colors.reset,
      );
    }
  }

  rl.close(); // [C] ここだけで close（二重呼び出しを修正）
}

// ─────────────────────────────────────────────────────────────
// エントリーポイント
// ─────────────────────────────────────────────────────────────
gameLoop().catch(console.error);
