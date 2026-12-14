const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile, execFileSync } = require('child_process');
const { createHash, randomBytes } = require('node:crypto');
const internationalDestinations = require('./assets/international-destinations');
const appVersion = require('./package.json').version || '0.0.0';
const appUserAgent = `FlyWhere/${appVersion}`;
const opencodeSessionId = `ses_${randomBytes(12).toString('hex')}`;

loadEnv();
const defaultPort = Number(process.env.PORT || 4173);
const defaultHost = process.env.HOST || '127.0.0.1';
const desktopMode = process.env.FLYWHERE_DESKTOP === '1';
const bundledFlyaiPath = process.env.FLYAI_CLI_PATH || '';
const configPath = process.env.FLYWHERE_CONFIG_PATH ? path.resolve(process.env.FLYWHERE_CONFIG_PATH) : path.join(__dirname, '.flymap-config.json');
const defaultUserStatePath = process.env.FLYWHERE_USER_STATE_PATH
  ? path.resolve(process.env.FLYWHERE_USER_STATE_PATH)
  : (process.env.FLYWHERE_CONFIG_PATH
      ? path.join(path.dirname(configPath), 'user-state.json')
      : path.join(__dirname, '.flymap-user-state.json'));
const USER_HISTORY_LIMIT = 12;
const USER_STATE_MAX_BYTES = 8 * 1024 * 1024;
const encryptedValuePrefix = 'safe-storage:';
let localConfig = loadLocalConfig();
const feePolicy = { airportConstruction: 50, shortHaulFuelSurcharge: 80, longHaulFuelSurcharge: 140, thresholdKm: 800, updatedAt: '2026-11-05', source: '按航段大圆距离估算；FlyAI 返回实际费用时以接口为准' };
const airportCoordinates = {
  CAN: [113.30, 23.39], SZX: [113.81, 22.64], ZUH: [113.38, 22.01], FUO: [113.07, 23.08], HKG: [113.92, 22.31], MFM: [113.59, 22.15],
  PEK: [116.60, 40.08], PKX: [116.41, 39.51], BJS: [116.40, 39.90], SHA: [121.34, 31.20], PVG: [121.80, 31.14],
  CTU: [103.95, 30.58], TFU: [104.44, 30.31], CKG: [106.64, 29.72], XIY: [108.75, 34.45], KMG: [102.93, 25.10],
  XMN: [118.13, 24.54], FOC: [119.66, 25.93], HAK: [110.46, 19.94], SYX: [109.41, 18.30], HGH: [120.43, 30.23],
  NKG: [118.86, 31.74], WUH: [114.21, 30.78], CSX: [113.22, 28.19], CGO: [113.84, 34.52], TAO: [120.37, 36.27],
  DLC: [121.54, 38.97], SHE: [123.48, 41.64], HRB: [126.25, 45.62], URC: [87.47, 43.91], KHG: [76.02, 39.54],
  LHW: [103.62, 36.51], XNN: [101.45, 36.53], LXA: [90.91, 29.30], NNG: [108.17, 22.61], KWE: [106.80, 26.54],
  LYG: [119.18, 34.62], TSN: [117.35, 39.12]
};
const cityCoordinates = { 喀什: airportCoordinates.KHG, 北京: airportCoordinates.BJS, 广州: airportCoordinates.CAN, 上海: airportCoordinates.SHA, 成都: airportCoordinates.CTU, 深圳: airportCoordinates.SZX, 连云港: airportCoordinates.LYG };
// FlyAI can resolve these codes as cities, so use unambiguous airport names.
const airportSearchNames = { SHA: '上海虹桥', CTU: '成都双流国际机场' };
const domesticExplorationCities = [
  '北京', '上海', '成都', '重庆', '昆明', '西安', '厦门', '福州', '泉州', '海口', '三亚', '杭州', '南京', '宁波', '温州', '武汉', '长沙', '郑州', '青岛', '济南',
  '大连', '沈阳', '长春', '哈尔滨', '贵阳', '桂林', '南宁', '北海', '珠海', '兰州', '西宁', '银川', '乌鲁木齐', '喀什', '拉萨', '大理', '丽江', '西双版纳',
  '南昌', '合肥', '太原', '石家庄', '呼和浩特', '烟台', '威海', '张家界', '宜昌', '徐州', '无锡', '常州', '扬州', '台州', '揭阳', '湛江', '惠州',
  '天津', '香港', '澳门', '台北', '高雄'
];
const domesticCitySet = new Set(['广州', '深圳', ...domesticExplorationCities]);
const foreignDestinationCities = internationalDestinations.filter(city => city.region !== '港澳台');
const foreignCityNameSet = new Set(foreignDestinationCities.map(city => normalizedDomesticCityName(city.name)));
const foreignCityCodeSet = new Set(foreignDestinationCities.flatMap(city => [city.code, city.cityCode, ...(city.airports || [])].filter(Boolean)));
const regionalAirportCodes = new Set(['HKG', 'MFM', 'TPE', 'TSA', 'KHH', 'RMQ', 'TNN', 'TTT', 'HUN', 'MZG', 'KNH', 'CYI']);
const explorationDestinationLimit = 10;
const minimumExplorationDestinations = 6;
const explorationFallbackAttempts = 12;
const chinaMapUrl = 'https://geo.datav.aliyun.com/areas_v3/bound/100000_full.json';
const echartsUrl = 'https://cdn.jsdelivr.net/npm/echarts@6.1.0/dist/echarts.min.js';
const echartsSha256 = 'b66b25aeb4df84e33199dc21694014d336d222cbd9deb0e5a7c14bd6aa0d0fd0';
const brandLogoUrl = 'https://gitee.com/ayingsxcw/gameimg/raw/master/img/20260811074953392.webp';
let chinaMapCache = { expiresAt: 0, data: null };
let echartsSourceCache = '';
let brandLogoCache = { expiresAt: 0, contentType: 'image/webp', data: null };
const flyaiCache = new Map();
const flyaiInflight = new Map();
let flyaiRunner = null;
let flyaiQueue = Promise.resolve();
let flyaiNextRunAt = 0;
const searchCache = new Map();
const searchInflight = new Map();
const weatherCache = new Map();
const geocodeCache = new Map();
const hotelCache = new Map();
const securityHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
};

function loadEnv() {
  if (process.env.FLYWHERE_DESKTOP === '1') return;
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
}

function loadLocalConfig() {
  if (!fs.existsSync(configPath)) return {};
  try { return JSON.parse(fs.readFileSync(configPath, 'utf8')); }
  catch { return {}; }
}

function effective(name) {
  const mapping = { FLYAI_API_KEY: 'flyaiApiKey', AI_BASE_URL: 'aiBaseUrl', AI_API_KEY: 'aiApiKey', MODEL_NAME: 'model' };
  const key = mapping[name];
  if (!Object.prototype.hasOwnProperty.call(localConfig, key)) return process.env[name] || '';
  return ['flyaiApiKey', 'aiApiKey'].includes(key) ? decryptStoredSecret(localConfig[key]) : localConfig[key];
}

function safeStorage() {
  if (!desktopMode) return null;
  const storage = require('electron').safeStorage;
  if (!storage.isEncryptionAvailable()) throw new Error('系统密钥存储当前不可用，无法安全保存 API Key');
  return storage;
}

function decryptStoredSecret(value) {
  const stored = String(value || '');
  if (!stored.startsWith(encryptedValuePrefix)) return stored;
  try {
    return safeStorage().decryptString(Buffer.from(stored.slice(encryptedValuePrefix.length), 'base64'));
  } catch {
    return '';
  }
}

function encryptSecret(value) {
  const plain = decryptStoredSecret(value);
  if (!plain || !desktopMode) return plain;
  return `${encryptedValuePrefix}${safeStorage().encryptString(plain).toString('base64')}`;
}

function writeLocalConfig(next) {
  const stored = { ...next };
  for (const key of ['flyaiApiKey', 'aiApiKey']) {
    if (Object.prototype.hasOwnProperty.call(stored, key)) stored[key] = encryptSecret(stored[key]);
  }
  localConfig = stored;
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, `${JSON.stringify(stored, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(configPath, 0o600);
  modelsCache = { expiresAt: 0, models: [] };
}

function emptyUserState() {
  return { history: [], visited: [], origin: '', passengers: '', scope: '' };
}

function sanitizeUserState(input, base = emptyUserState()) {
  const { exists: _ignored, ...baseFields } = base && typeof base === 'object' ? base : {};
  const next = { ...emptyUserState(), ...baseFields };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return next;
  if (Object.prototype.hasOwnProperty.call(input, 'history') && Array.isArray(input.history)) {
    next.history = input.history
      .filter(record => record && typeof record.id === 'string' && record.query && Array.isArray(record.results))
      .slice(0, USER_HISTORY_LIMIT);
  }
  if (Object.prototype.hasOwnProperty.call(input, 'visited') && Array.isArray(input.visited)) {
    next.visited = [...new Set(input.visited.map(code => String(code || '').trim()).filter(Boolean))].slice(0, 500);
  }
  if (Object.prototype.hasOwnProperty.call(input, 'origin') && typeof input.origin === 'string') {
    next.origin = input.origin.trim().slice(0, 120);
  }
  if (Object.prototype.hasOwnProperty.call(input, 'passengers')) {
    const p = String(input.passengers ?? '').trim();
    next.passengers = /^[1-6]$/.test(p) ? p : '';
  }
  if (Object.prototype.hasOwnProperty.call(input, 'scope')) {
    next.scope = ['domestic', 'international'].includes(input.scope) ? input.scope : '';
  }
  return next;
}

function readUserState(filePath) {
  if (!fs.existsSync(filePath)) return { ...emptyUserState(), exists: false };
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return { ...sanitizeUserState(parsed), exists: true };
  } catch {
    return { ...emptyUserState(), exists: true };
  }
}

function writeUserState(filePath, patch) {
  const current = readUserState(filePath);
  const merged = sanitizeUserState(patch, current);
  const directory = path.dirname(filePath);
  fs.mkdirSync(directory, { recursive: true });
  const tempPath = path.join(directory, `${path.basename(filePath)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tempPath, `${JSON.stringify(merged)}\n`, { mode: 0o600, flag: 'wx' });
    fs.renameSync(tempPath, filePath);
  } catch (error) {
    if (error.code !== 'EEXIST') fs.rmSync(tempPath, { force: true });
    throw error;
  }
  return { ...merged, exists: true };
}

function safeExecCwd() {
  if (!String(__dirname || '').includes('.asar')) {
    try { if (fs.statSync(__dirname).isDirectory()) return __dirname; } catch {}
  }
  const configDir = path.dirname(configPath);
  try { if (fs.statSync(configDir).isDirectory()) return configDir; } catch {}
  return os.homedir();
}

let shellPathLoaded = false;
function versionedBinDirs(baseDir) {
  try {
    return fs.readdirSync(baseDir)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map(entry => path.join(baseDir, entry, 'bin'));
  } catch { return []; }
}

function ensureCliPath() {
  if (process.platform === 'win32') return;
  const home = os.homedir();
  const extraPaths = [];
  if (!shellPathLoaded && typeof execFileSync === 'function') {
    shellPathLoaded = true;
    try {
      const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh');
      const shellPath = execFileSync(shell, ['-lc', 'printf %s "$PATH"'], {
        timeout: 2500, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']
      }).trim();
      if (shellPath) extraPaths.push(...shellPath.split(path.delimiter).filter(Boolean));
    } catch {}
  }
  extraPaths.push(
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    '/usr/local/sbin',
    '/opt/local/bin',
    path.join(home, '.local', 'bin'),
    path.join(home, '.npm-global', 'bin'),
    path.join(home, '.volta', 'bin'),
    path.join(home, '.asdf', 'shims'),
    path.join(home, '.local', 'share', 'mise', 'shims'),
    path.join(home, '.nodenv', 'shims'),
    path.join(home, 'Library', 'pnpm'),
    path.join(home, '.local', 'share', 'pnpm'),
    path.join(home, '.yarn', 'bin'),
    path.join(home, '.config', 'yarn', 'global', 'node_modules', '.bin'),
    path.join(home, '.opencode', 'bin'),
    path.join(home, '.bun', 'bin'),
    path.join(home, '.cargo', 'bin'),
    path.join(home, '.pyenv', 'shims'),
    ...versionedBinDirs(path.join(home, '.nvm', 'versions', 'node')),
    ...versionedBinDirs(path.join(home, '.local', 'share', 'fnm', 'node-versions')).map(dir => path.join(path.dirname(dir), 'installation', 'bin')),
    ...versionedBinDirs(path.join(home, 'Library', 'Application Support', 'fnm', 'node-versions')).map(dir => path.join(path.dirname(dir), 'installation', 'bin')),
    '/Applications/ChatGPT.app/Contents/Resources'
  );
  const currentEntries = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const seen = new Set(currentEntries);
  const additions = [];
  for (const dir of extraPaths) {
    if (!dir || seen.has(dir)) continue;
    try {
      if (fs.statSync(dir).isDirectory()) {
        seen.add(dir);
        additions.push(dir);
      }
    } catch {}
  }
  if (additions.length) {
    process.env.PATH = [...currentEntries, ...additions].join(path.delimiter);
  }
}

function execCapture(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const shellCommand = options.shell ? [command, ...args].map(arg => {
      if (typeof arg !== 'string' || /[\x00-\x1f"%!^&|<>]/.test(arg)) throw new Error('CLI 参数包含不支持的命令行字符');
      return `"${arg.replace(/(\\+)$/, '$1$1')}"`;
    }).join(' ') : command;
    const child = execFile(shellCommand, options.shell ? [] : args, { timeout: options.timeout || 10000, maxBuffer: options.maxBuffer || 4 * 1024 * 1024, env: options.env || process.env, cwd: options.cwd || safeExecCwd(), shell: options.shell }, (error, stdout, stderr) => {
      if (error) {
        const output = String(stderr || stdout || '').trim();
        if (output) return reject(new Error(output));
        if (error.killed || error.code === 'ETIMEDOUT') return reject(new Error(`${command} 执行超时（timed out）`));
        const reason = error.signal ? `信号 ${error.signal}` : error.code ? `错误码 ${error.code}` : '未知错误';
        return reject(new Error(`${command} 执行失败（${reason}）`));
      }
      resolve(String(stdout || stderr).trim());
    });
    if (options.input !== undefined) child?.stdin?.end(options.input);
    else child?.stdin?.end();
  });
}

const pathLocator = process.platform === 'win32' ? 'where' : 'which';
const cliSpawnShell = process.platform === 'win32';

async function installFlyaiCli() {
  if (desktopMode && bundledFlyaiPath) return;
  try {
    await execCapture('npm', ['--version'], { shell: cliSpawnShell });
  } catch {
    throw new Error('没有找到 Node.js/npm，暂时无法自动安装。请先安装 Node.js 20 或更高版本后重试。');
  }
  try {
    await execCapture('npm', ['install', '-g', '@fly-ai/flyai-cli', '--no-fund', '--no-audit'], { shell: cliSpawnShell, timeout: 180000, maxBuffer: 8 * 1024 * 1024 });
  } catch (error) {
    const message = String(error.message || '');
    if (/EACCES|permission denied/i.test(message)) throw new Error('当前用户没有全局安装权限。请用拥有 Node.js 安装权限的账户重试，或联系设备管理员。');
    if (/ENOTFOUND|network|fetch failed|timed out/i.test(message)) throw new Error('无法下载飞猪查询组件，请检查网络后重试。');
    throw new Error('安装飞猪查询组件失败，请稍后重试。');
  }
  try { await execCapture(pathLocator, ['flyai']); }
  catch { throw new Error('组件已下载，但当前服务还未找到 flyai。请关闭并重新打开本应用后再次检测。'); }
}

const cliDefinitions = {
  codex: { label: 'Codex CLI', command: 'codex', loginCommand: 'codex login' },
  claude: { label: 'Claude Code', command: 'claude', loginCommand: 'claude auth login' },
  gemini: { label: 'Gemini CLI', command: 'gemini', loginCommand: 'gemini' },
  pi: { label: 'Pi', command: 'pi', loginCommand: 'pi' },
  kimi: { label: 'Kimi Code', command: 'kimi', loginCommand: 'kimi' },
  opencode: { label: 'OpenCode', command: 'opencode', loginCommand: 'opencode auth login' }
};

function hasFileContent(filePath) {
  try { return fs.statSync(filePath).size > 2; } catch { return false; }
}

function hasCredentialFile(directory) {
  try { return fs.readdirSync(directory).some(name => hasFileContent(path.join(directory, name))); } catch { return false; }
}

function hasEnvironmentCredential(names) {
  return names.some(name => Boolean(String(process.env[name] || '').trim()));
}

async function cliAuthorization(id) {
  const home = os.homedir();
  if (id === 'codex') {
    try {
      const output = await execCapture('codex', ['login', 'status'], { shell: cliSpawnShell });
      const authenticated = /logged in/i.test(output);
      return { authenticated, authDetail: authenticated ? output.replace(/^Logged in using\s*/i, '已通过 ') : '尚未登录' };
    } catch {
      const authenticated = hasFileContent(path.join(home, '.codex', 'auth.json'));
      return { authenticated, authDetail: authenticated ? '已发现本地授权凭据' : '尚未登录' };
    }
  }
  if (id === 'claude') {
    const output = await execCapture('claude', ['auth', 'status'], { shell: cliSpawnShell });
    const status = JSON.parse(output);
    const authenticated = Boolean(status.loggedIn);
    return { authenticated, authDetail: authenticated ? `已授权 · ${status.apiProvider || status.authMethod || '本地账户'}` : '尚未登录' };
  }
  if (id === 'gemini') {
    const authenticated = hasEnvironmentCredential(['GEMINI_API_KEY', 'GOOGLE_API_KEY']) || hasFileContent(path.join(home, '.gemini', 'oauth_creds.json')) || hasFileContent(path.join(home, '.config', 'gemini', 'oauth_creds.json'));
    return { authenticated, authDetail: authenticated ? '已发现本地授权凭据' : '已安装，请先在终端完成登录' };
  }
  if (id === 'pi') {
    const authenticated = hasEnvironmentCredential(['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_API_KEY', 'OPENROUTER_API_KEY', 'XAI_API_KEY', 'DEEPSEEK_API_KEY', 'OPENCODE_API_KEY', 'KIMI_API_KEY', 'MOONSHOT_API_KEY', 'ZAI_API_KEY', 'MINIMAX_API_KEY']) || hasFileContent(path.join(home, '.pi', 'agent', 'auth.json'));
    return { authenticated, authDetail: authenticated ? '已发现本地授权凭据' : '已安装，请在 Pi 中执行 /login' };
  }
  if (id === 'kimi') {
    const kimiHome = process.env.KIMI_CODE_HOME || path.join(home, '.kimi-code');
    const authenticated = hasCredentialFile(path.join(kimiHome, 'credentials')) || /(?:^|\n)\s*(?:api_key|oauth)\s*=/m.test(fs.existsSync(path.join(kimiHome, 'config.toml')) ? fs.readFileSync(path.join(kimiHome, 'config.toml'), 'utf8') : '');
    return { authenticated, authDetail: authenticated ? '已发现本地授权凭据' : '已安装，请在 Kimi Code 中执行 /login' };
  }
  if (id === 'opencode') {
    const output = await execCapture('opencode', ['auth', 'list'], { shell: cliSpawnShell });
    const matched = output.match(/(\d+)\s+credentials?/i);
    const authenticated = Number(matched?.[1] || 0) > 0 || hasFileContent(path.join(home, '.local', 'share', 'opencode', 'auth.json'));
    return { authenticated, authDetail: authenticated ? '已发现本地授权凭据' : '已安装，请运行 opencode auth login' };
  }
  return { authenticated: false, authDetail: '已安装，尚未确认授权' };
}

async function detectCli(id) {
  ensureCliPath();
  const definition = cliDefinitions[id];
  let executable = '';
  let version = '';
  try {
    executable = (await execCapture(pathLocator, [definition.command])).split(/\r?\n/)[0].trim();
  } catch {
    return { id, label: definition.label, installed: false, authenticated: false, version: '', path: '', authDetail: '未安装', loginCommand: definition.loginCommand };
  }
  if (!executable) {
    return { id, label: definition.label, installed: false, authenticated: false, version: '', path: '', authDetail: '未安装', loginCommand: definition.loginCommand };
  }
  try {
    version = (await execCapture(definition.command, ['--version'], { timeout: 5000, shell: cliSpawnShell })).split(/\r?\n/)[0].trim();
  } catch {}
  try {
    const { authenticated, authDetail } = await cliAuthorization(id);
    return { id, label: definition.label, installed: true, authenticated, version, path: executable, authDetail, loginCommand: definition.loginCommand };
  } catch {
    return { id, label: definition.label, installed: true, authenticated: false, version, path: executable, authDetail: '已安装，尚未登录', loginCommand: definition.loginCommand };
  }
}

async function publicSettings() {
  ensureCliPath();
  const detectedCli = await Promise.all(Object.keys(cliDefinitions).map(detectCli));
  const cli = detectedCli.map(({ path: _localPath, ...status }) => status);
  let flyaiCliInstalled = Boolean(bundledFlyaiPath && fs.existsSync(bundledFlyaiPath));
  if (!flyaiCliInstalled) try { flyaiCliInstalled = Boolean(await execCapture(pathLocator, ['flyai'])); } catch {}
  const aiApiKey = effective('AI_API_KEY');
  const flyaiApiKey = effective('FLYAI_API_KEY');
  return {
    desktopApp: desktopMode,
    aiMode: localConfig.aiMode || 'api',
    aiCli: localConfig.aiCli || 'codex',
    aiBaseUrl: effective('AI_BASE_URL'),
    model: effective('MODEL_NAME'),
    hasAiApiKey: Boolean(aiApiKey),
    hasFlyaiApiKey: Boolean(flyaiApiKey),
    aiApiKeyMask: aiApiKey ? '••••••••' : '',
    flyaiApiKeyMask: flyaiApiKey ? '••••••••' : '',
    flyaiCliInstalled,
    cli
  };
}

function normalizedAiBaseUrl(value) {
  let url;
  try { url = new URL(String(value || '').trim()); }
  catch { throw new Error('请输入有效的 OpenAI 兼容接口地址'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('接口地址需使用 HTTP 或 HTTPS，且只包含域名、端口和路径');
  }
  const base = url.href.replace(/\/+$/, '').replace(/\/(?:chat\/completions|responses|models)$/i, '');
  return /\/v\d+$/i.test(base) ? base : `${base}/v1`;
}

function sameAiEndpoint(first, second) {
  if (!first || !second) return false;
  try { return normalizedAiBaseUrl(first) === normalizedAiBaseUrl(second); }
  catch { return false; }
}

function saveSettings(payload) {
  const next = { ...localConfig };
  if (payload.aiMode === 'api' || payload.aiMode === 'cli') next.aiMode = payload.aiMode;
  if (cliDefinitions[payload.aiCli]) next.aiCli = payload.aiCli;
  if (typeof payload.aiBaseUrl === 'string') {
    const aiBaseUrl = payload.aiBaseUrl.trim();
    if (aiBaseUrl) normalizedAiBaseUrl(aiBaseUrl);
    if (aiBaseUrl !== effective('AI_BASE_URL') && !sameAiEndpoint(aiBaseUrl, effective('AI_BASE_URL'))) {
      next.aiApiKey = '';
    }
    next.aiBaseUrl = aiBaseUrl.replace(/\/+$/, '');
  }
  if (typeof payload.model === 'string') next.model = payload.model.trim();
  if (typeof payload.aiApiKey === 'string' && payload.aiApiKey.trim()) next.aiApiKey = payload.aiApiKey.trim();
  if (typeof payload.flyaiApiKey === 'string' && payload.flyaiApiKey.trim()) next.flyaiApiKey = payload.flyaiApiKey.trim();
  if (payload.clearAiApiKey) next.aiApiKey = '';
  if (payload.clearFlyaiApiKey) next.flyaiApiKey = '';
  writeLocalConfig(next);
}

async function getChinaMap() {
  if (chinaMapCache.data && chinaMapCache.expiresAt > Date.now()) return chinaMapCache.data;
  const response = await fetch(chinaMapUrl, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`地图数据读取失败（HTTP ${response.status}）`);
  const data = await response.json();
  chinaMapCache = { expiresAt: Date.now() + 24 * 60 * 60 * 1000, data };
  return data;
}

async function getEchartsSource() {
  if (echartsSourceCache) return echartsSourceCache;
  const response = await fetch(echartsUrl, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`地图组件读取失败（HTTP ${response.status}）`);
  const source = await response.text();
  if (createHash('sha256').update(source).digest('hex') !== echartsSha256) {
    throw new Error('地图组件完整性校验失败');
  }
  echartsSourceCache = source;
  return echartsSourceCache;
}

async function getBrandLogo() {
  if (brandLogoCache.data && brandLogoCache.expiresAt > Date.now()) return brandLogoCache;
  const response = await fetch(brandLogoUrl, { redirect: 'follow', signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`Logo 读取失败（HTTP ${response.status}）`);
  const contentType = String(response.headers.get('content-type') || 'image/webp').split(';')[0];
  if (!contentType.startsWith('image/')) throw new Error('Logo 源文件不是图片');
  const data = Buffer.from(await response.arrayBuffer());
  brandLogoCache = { expiresAt: Date.now() + 24 * 60 * 60 * 1000, contentType, data };
  return brandLogoCache;
}

function wait(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

function isoDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

async function resolveWeatherLocation(location) {
  const latitude = Number(location.latitude); const longitude = Number(location.longitude);
  if (Number.isFinite(latitude) && Number.isFinite(longitude)) return { ...location, latitude, longitude };
  const city = String(location.city || '').trim();
  if (!city) return null;
  if (geocodeCache.has(city)) return { ...location, ...geocodeCache.get(city) };
  async function geocode(term) {
    const params = new URLSearchParams({ name: term, count: '5', language: 'zh', countryCode: 'CN' });
    const response = await fetch(`https://geocoding-api.open-meteo.com/v1/search?${params}`, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) return [];
    return (await response.json())?.results || [];
  }
  const fullCityName = /(?:市|自治州|地区|盟)$/.test(city) ? city : `${city}市`;
  let matches = await geocode(fullCityName);
  if (!matches.length) matches = await geocode(city);
  const match = matches.sort((a, b) => Number(b.name === fullCityName) - Number(a.name === fullCityName) || Number(/^PPLA\d?$/.test(b.feature_code)) - Number(/^PPLA\d?$/.test(a.feature_code)) || Number(b.population || 0) - Number(a.population || 0))[0];
  if (!match) return null;
  const resolved = { latitude: Number(match.latitude), longitude: Number(match.longitude) };
  geocodeCache.set(city, resolved);
  return { ...location, ...resolved };
}

async function weatherForecast(payload) {
  const locations = (Array.isArray(payload.locations) ? payload.locations : []).filter(item => item?.code && item?.city).slice(0, 20);
  if (!locations.length) return { weather: {}, available: false, reason: '没有可查询的目的地' };
  const resolved = (await Promise.all(locations.map(resolveWeatherLocation))).filter(Boolean);
  const coordinates = Object.fromEntries(resolved.map(location => [location.code, { latitude: location.latitude, longitude: location.longitude }]));
  if (!resolved.length) return { weather: {}, coordinates, available: false, reason: '暂时无法定位目的地' };
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const lastForecastDay = new Date(today); lastForecastDay.setDate(lastForecastDay.getDate() + 15);
  const requestedStart = new Date(`${payload.startDate}T00:00:00`);
  const requestedEnd = new Date(`${payload.endDate || payload.startDate}T00:00:00`);
  if (!Number.isFinite(requestedStart.getTime()) || requestedStart > lastForecastDay || requestedEnd < today) return { weather: {}, coordinates, available: false, reason: '目的地天气仅在出发前 16 天内提供' };
  const startDate = isoDate(requestedStart < today ? today : requestedStart);
  const endDate = isoDate(requestedEnd > lastForecastDay ? lastForecastDay : requestedEnd);
  const cacheKey = JSON.stringify({ locations: locations.map(item => [item.code, item.city, item.latitude, item.longitude]), startDate, endDate });
  const cached = weatherCache.get(cacheKey);
  if (cached?.expiresAt > Date.now()) return cached.data;
  const params = new URLSearchParams({
    latitude: resolved.map(item => item.latitude).join(','),
    longitude: resolved.map(item => item.longitude).join(','),
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
    timezone: 'Asia/Shanghai',
    start_date: startDate,
    end_date: endDate
  });
  const response = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`, { signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error(`天气服务暂不可用（HTTP ${response.status}）`);
  const raw = await response.json(); const forecasts = Array.isArray(raw) ? raw : [raw]; const weather = {};
  resolved.forEach((location, index) => {
    const daily = forecasts[index]?.daily || {}; const minValues = (daily.temperature_2m_min || []).map(Number).filter(Number.isFinite); const maxValues = (daily.temperature_2m_max || []).map(Number).filter(Number.isFinite); const rainValues = (daily.precipitation_probability_max || []).map(Number).filter(Number.isFinite);
    if (!minValues.length || !maxValues.length) return;
    const dailyByDate = {};
    const times = Array.isArray(daily.time) ? daily.time : [];
    times.forEach((dateStr, dayIndex) => {
      const tMin = Number(daily.temperature_2m_min?.[dayIndex]);
      const tMax = Number(daily.temperature_2m_max?.[dayIndex]);
      if (!dateStr || !Number.isFinite(tMin) || !Number.isFinite(tMax)) return;
      const tCode = Number(daily.weather_code?.[dayIndex] ?? -1);
      const rawRain = daily.precipitation_probability_max?.[dayIndex];
      const tRain = rawRain === null || rawRain === undefined || rawRain === '' ? NaN : Number(rawRain);
      dailyByDate[dateStr] = {
        code: Number.isFinite(tCode) ? tCode : -1,
        min: Math.round(tMin),
        max: Math.round(tMax),
        rain: Number.isFinite(tRain) ? Math.round(tRain) : null
      };
    });
    weather[location.code] = { city: location.city, latitude: location.latitude, longitude: location.longitude, code: Number(daily.weather_code?.[0] ?? -1), min: Math.round(Math.min(...minValues)), max: Math.round(Math.max(...maxValues)), rain: rainValues.length ? Math.round(Math.max(...rainValues)) : null, startDate, endDate, daily: dailyByDate, provider: 'Open-Meteo' };
  });
  const data = { weather, coordinates, available: Boolean(Object.keys(weather).length), startDate, endDate };
  weatherCache.set(cacheKey, { data, expiresAt: Date.now() + 30 * 60 * 1000 });
  if (weatherCache.size > 40) weatherCache.delete(weatherCache.keys().next().value);
  return data;
}

async function runFlyaiOnce(args, model, timeout = 90000, subcommand = 'search-flight') {
  const apiKey = effective('FLYAI_API_KEY');
  if (flyaiRunner) {
    return flyaiRunner(subcommand === 'search-flight'
      ? { args, model, apiKey, timeout }
      : { command: subcommand, args, model, apiKey, timeout });
  }
  const env = { ...process.env, FLYAI_API_KEY: apiKey };
  if (model) env.MODEL_NAME = model;
  const command = bundledFlyaiPath ? process.execPath : 'flyai';
  const commandArgs = bundledFlyaiPath ? [bundledFlyaiPath, subcommand, ...args] : [subcommand, ...args];
  if (bundledFlyaiPath && process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
  const stdout = await execCapture(command, commandArgs, {
    env, timeout, maxBuffer: 12 * 1024 * 1024, shell: !bundledFlyaiPath && cliSpawnShell
  });
  try { return JSON.parse(stdout); } catch { throw new Error('FlyAI 返回了无法解析的数据'); }
}

function flyaiCacheKey(args, model, strict, subcommand = 'search-flight') {
  return JSON.stringify({ subcommand, args, model: model || '', strict });
}
function isRateLimited(error) { return /\b429\b|rate limit|too many requests/i.test(String(error?.message || error)); }

function runFlyai(args, model, { deadline, strict = false, subcommand = 'search-flight' } = {}) {
  const key = flyaiCacheKey(args, model, strict, subcommand);
  const cached = flyaiCache.get(key);
  if (cached?.expiresAt > Date.now()) return Promise.resolve(cached.data);
  if (flyaiInflight.has(key)) return flyaiInflight.get(key);

  const task = flyaiQueue.then(async () => {
    const cooldown = Math.max(0, flyaiNextRunAt - Date.now());
    if (cooldown) await wait(cooldown);
    let lastError;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const remaining = deadline ? deadline - Date.now() : 90000;
        if (remaining <= 0) throw new Error('FlyAI 查询超时');
        const timeout = strict ? Math.min(remaining, 12000) : remaining;
        const data = await runFlyaiOnce(args, model, timeout, subcommand);
        if (subcommand === 'search-flight' && data?.status != null && Number(data.status) !== 0) {
          throw new Error(String(data.message || '航班查询未完成'));
        }
        flyaiNextRunAt = Date.now() + 450;
        const okStatus = data?.status == null || Number(data.status) === 0;
        const hasPayload = subcommand !== 'search-flight' || data?.data?.itemList?.length > 0;
        if (okStatus && hasPayload) {
          flyaiCache.set(key, { data, expiresAt: Date.now() + 10 * 60 * 1000 });
          if (flyaiCache.size > 120) flyaiCache.delete(flyaiCache.keys().next().value);
        }
        return data;
      } catch (error) {
        lastError = error;
        flyaiNextRunAt = Date.now() + 450;
        if (!isRateLimited(error) || attempt === 2) throw error;
        const delay = 1000 * (attempt + 1);
        flyaiNextRunAt = Date.now() + delay;
        await wait(delay);
      }
    }
    throw lastError;
  });
  flyaiQueue = task.catch(() => undefined);
  flyaiInflight.set(key, task);
  task.finally(() => flyaiInflight.delete(key)).catch(() => undefined);
  return task;
}

let modelsCache = { expiresAt: 0, models: [] };
function openAiCompatibleUrl(pathname, overrideBaseUrl) {
  const baseUrl = String(overrideBaseUrl === undefined ? effective('AI_BASE_URL') : overrideBaseUrl).trim();
  if (!baseUrl) throw new Error('未配置 OpenAI 兼容接口地址');
  return `${normalizedAiBaseUrl(baseUrl)}/${pathname}`;
}

function isOpenCodeUrl(targetUrl) {
  try {
    const { hostname, pathname } = new URL(targetUrl);
    const host = hostname.toLowerCase();
    return host === 'opencode.ai' || host.endsWith('.opencode.ai') || /\/(?:zen|inference)\/go(?:\/|$)/i.test(pathname);
  } catch { return false; }
}

function openAiHeaders(targetUrl, apiKey, options = {}) {
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    'User-Agent': appUserAgent
  };
  if (options.json) headers['Content-Type'] = 'application/json';
  if (options.includeOpenCodeSession || isOpenCodeUrl(targetUrl)) {
    headers['x-opencode-session'] = opencodeSessionId;
  }
  return headers;
}

async function extractApiErrorDetail(response) {
  try {
    const raw = (await response.text()).trim();
    if (!raw) return '';
    try {
      const parsed = JSON.parse(raw);
      const message = parsed?.error?.message || parsed?.message || parsed?.error || '';
      if (typeof message === 'string' && message.trim()) return message.replace(/\s+/g, ' ').trim().slice(0, 220);
    } catch {}
    return raw.replace(/\s+/g, ' ').trim().slice(0, 220);
  } catch { return ''; }
}

async function listModels(options = {}) {
  const useConfigured = options.baseUrl === undefined && options.apiKey === undefined;
  if (useConfigured && modelsCache.expiresAt > Date.now()) return modelsCache.models;
  const apiKey = String(useConfigured ? effective('AI_API_KEY') : options.apiKey || '').trim();
  if (!apiKey) throw new Error('未配置 AI API Key');
  const targetUrl = openAiCompatibleUrl('models', useConfigured ? undefined : options.baseUrl);
  const response = await fetch(targetUrl, {
    headers: openAiHeaders(targetUrl, apiKey), redirect: 'error', signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) {
    const detail = await extractApiErrorDetail(response);
    throw new Error(detail ? `模型列表请求失败（HTTP ${response.status}：${detail}）` : `模型列表请求失败（HTTP ${response.status}）`);
  }
  const payload = await response.json();
  const models = (Array.isArray(payload?.data) ? payload.data : [])
    .filter(model => model?.id)
    .map(model => ({ id: String(model.id), ownedBy: model.owned_by || '', endpoints: model.supported_endpoint_types || [] }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const configured = useConfigured ? effective('MODEL_NAME').split(',').map(item => item.trim()).filter(item => item && item !== '*') : [];
  for (const id of configured) if (!models.some(model => model.id === id)) models.unshift({ id, ownedBy: 'env', endpoints: [] });
  if (useConfigured) modelsCache = { expiresAt: Date.now() + 5 * 60 * 1000, models };
  return models;
}

function value(item, keys) {
  for (const key of keys) {
    const raw = item?.[key];
    if (raw !== undefined && raw !== null && raw !== '') {
      const cleaned = String(raw).replace(/[^0-9.]/g, '');
      if (!cleaned || !/^\d+(?:\.\d+)?$/.test(cleaned)) continue;
      const number = Number(cleaned);
      if (Number.isFinite(number)) return number;
    }
  }
  return null;
}

function durationMinutes(raw) {
  const minutes = Number(String(raw ?? '').replace(/[^0-9.]/g, ''));
  return Number.isFinite(minutes) ? minutes : 0;
}

function segmentCoordinate(segment, side) {
  const stationCode = String(segment?.[`${side}StationCode`] || '').toUpperCase();
  const cityCode = String(segment?.[`${side}CityCode`] || '').toUpperCase();
  const cityName = String(segment?.[`${side}CityName`] || '').trim();
  return airportCoordinates[stationCode] || airportCoordinates[cityCode] || cityCoordinates[cityName] || null;
}

function greatCircleDistanceKm(from, to) {
  if (!from || !to) return null;
  const radians = value => value * Math.PI / 180;
  const [fromLongitude, fromLatitude] = from, [toLongitude, toLatitude] = to;
  const latitudeDelta = radians(toLatitude - fromLatitude);
  const longitudeDelta = radians(toLongitude - fromLongitude);
  const arc = Math.sin(latitudeDelta / 2) ** 2 + Math.cos(radians(fromLatitude)) * Math.cos(radians(toLatitude)) * Math.sin(longitudeDelta / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(arc), Math.sqrt(1 - arc));
}

function estimatedSegmentFeeForDistance(distanceKm) {
  if (!Number.isFinite(distanceKm)) return null;
  const fuelSurcharge = distanceKm <= feePolicy.thresholdKm ? feePolicy.shortHaulFuelSurcharge : feePolicy.longHaulFuelSurcharge;
  return { distanceKm: Math.round(distanceKm), amount: feePolicy.airportConstruction + fuelSurcharge };
}

function estimatedSegmentFee(segment) {
  return estimatedSegmentFeeForDistance(greatCircleDistanceKm(segmentCoordinate(segment, 'dep'), segmentCoordinate(segment, 'arr')));
}

function estimatedJourneyFee(segments) {
  const fees = segments.map(estimatedSegmentFee);
  if (!fees.length || fees.some(fee => !fee)) return null;
  return { amount: fees.reduce((total, fee) => total + fee.amount, 0), distanceKm: fees.reduce((total, fee) => total + fee.distanceKm, 0), segments: fees };
}

function segmentAirport(segment, side) {
  const code = String(segment?.[`${side}StationCode`] || '').trim().toUpperCase();
  if (!code) return null;
  const name = segment[`${side}StationShortName`] || segment[`${side}StationName`] || code;
  return { code, name };
}

function normalizeJourney(journey, fallbackDuration) {
  const segments = journey?.segments;
  if (!Array.isArray(segments) || !segments.length || segments.some(segment => !segment)) return null;
  const first = segments[0], last = segments.at(-1);
  if (!last.arrCityName || !last.arrCityCode || typeof first.depDateTime !== 'string') return null;
  const flightMinutes = segments.reduce((total, segment) => total + durationMinutes(segment.duration), 0);
  const elapsedMinutes = durationMinutes(journey.totalDuration || fallbackDuration) || flightMinutes;
  const airlines = [...new Set(segments.map(segment => segment.marketingTransportName).filter(Boolean))].join(' / ');
  const flightKey = JSON.stringify(segments.map(segment => [
    segment.depStationCode || segment.depCityCode, segment.depDateTime,
    segment.arrStationCode || segment.arrCityCode, segment.arrDateTime,
    segment.marketingTransportNo || segment.marketingTransportName
  ]));
  const international = segments.some(segment =>
    segment.depCityAbroad === true || segment.arrCityAbroad === true ||
    [segment.depCityCode, segment.arrCityCode, segment.depStationCode, segment.arrStationCode].some(code => regionalAirportCodes.has(code))
  );
  return {
    flightKey, city: last.arrCityName, code: last.arrCityCode, departureCityCode: first.depCityCode,
    departureAirport: segmentAirport(first, 'dep'), arrivalAirport: segmentAirport(last, 'arr'),
    date: first.depDateTime.slice(0, 10), time: first.depDateTime.slice(11, 16),
    arrivalDate: last.arrDateTime?.slice(0, 10), arrivalTime: last.arrDateTime?.slice(11, 16),
    airline: airlines, flightMinutes, elapsedMinutes, international, segments,
    layoverMinutes: durationMinutes(journey.transferDuration) || Math.max(0, elapsedMinutes - flightMinutes),
    duration: Number((flightMinutes / 60).toFixed(1)), direct: journey.journeyType === '直达'
  };
}

function normalize(data) {
  const items = data?.data?.itemList || [];
  return items.flatMap(item => {
    if (item?.journeys?.length !== 1) return [];
    const flight = normalizeJourney(item.journeys[0], item.totalDuration);
    const fare = value(item, ['ticketPrice', 'adultPrice', 'price']);
    if (!flight || !flight.time || fare === null || fare <= 0) return [];
    return [{
      ...flight, fare, fee: value(item, ['taxFee', 'tax']),
      estimatedFee: flight.international ? null : estimatedJourneyFee(flight.segments), jumpUrl: item.jumpUrl
    }];
  });
}
function inTime(time, start, end) { return !start || !end || time >= start && time <= end; }
function reasonableItinerary(flight) { return flight.direct || flight.layoverMinutes <= 4 * 60; }
function matchesDomesticPreferences(flight, query) {
  if (query.maxFlightHours && (!flight.flightMinutes || flight.flightMinutes > query.maxFlightHours * 60)) return false;
  return !query.avoidRedeye || !flight.segments.some(segment =>
    [segment.depDateTime, segment.arrDateTime].some(time => /^0[0-5]:/.test(String(time || '').slice(11, 16)))
  );
}
function addDaysIso(iso, days) {
  const [year, month, day] = String(iso).split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return date.toISOString().slice(0, 10);
}

function diffDaysIso(startIso, endIso) {
  const [sy, sm, sd] = String(startIso).split('-').map(Number);
  const [ey, em, ed] = String(endIso).split('-').map(Number);
  return Math.round((Date.UTC(ey, em - 1, ed) - Date.UTC(sy, sm - 1, sd)) / 86400000);
}

function upcomingWeekends(count = 4, stayDays = 3, now = new Date()) {
  const total = Math.max(2, Math.min(6, Number(count) || 4));
  const twoDay = Number(stayDays) === 2;
  const targetDow = twoDay ? 6 : 5;
  const base = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  base.setUTCDate(base.getUTCDate() + 1);
  const offset = (targetDow - base.getUTCDay() + 7) % 7;
  base.setUTCDate(base.getUTCDate() + offset);
  const windows = [];
  for (let i = 0; i < total; i++) {
    const dep = new Date(base.getTime());
    dep.setUTCDate(dep.getUTCDate() + i * 7);
    const depDate = dep.toISOString().slice(0, 10);
    const backDate = addDaysIso(depDate, twoDay ? 1 : 2);
    const label = `${Number(depDate.slice(5, 7))}/${Number(depDate.slice(8, 10))}${twoDay ? '周六' : '周五'}–${Number(backDate.slice(5, 7))}/${Number(backDate.slice(8, 10))}周日`;
    windows.push({ depDate, backDate, label });
  }
  return windows;
}

function sliceDateRange(startIso, endIso, maxDays = 7, maxSlices = 7) {
  const totalDays = Math.max(0, diffDaysIso(startIso, endIso)) + 1;
  if (totalDays <= maxDays) return [{ start: startIso, end: endIso }];
  if (totalDays <= maxDays * maxSlices) {
    const sliceCount = Math.ceil(totalDays / maxDays);
    const baseLen = Math.floor(totalDays / sliceCount);
    const remainder = totalDays % sliceCount;
    const slices = [];
    let offset = 0;
    for (let i = 0; i < sliceCount; i++) {
      const len = baseLen + (i < remainder ? 1 : 0);
      const start = addDaysIso(startIso, offset);
      const end = addDaysIso(startIso, offset + len - 1);
      slices.push({ start, end });
      offset += len;
    }
    return slices;
  }
  if (maxSlices <= 1) return [{ start: startIso, end: addDaysIso(startIso, maxDays - 1) }];
  const slices = [];
  for (let i = 0; i < maxSlices; i++) {
    const startOffset = Math.round((i * (totalDays - maxDays)) / (maxSlices - 1));
    const start = addDaysIso(startIso, startOffset);
    const end = addDaysIso(startIso, startOffset + maxDays - 1);
    slices.push({ start, end });
  }
  return slices;
}

function dateArgs(query, prefix) {
  const fixedDate = query[`${prefix}Date`];
  if (fixedDate) return ['--dep-date', fixedDate];
  const start = query[`${prefix}DateStart`], end = query[`${prefix}DateEnd`];
  if (start && end) return ['--dep-date-start', start, '--dep-date-end', end];
  throw new Error(prefix === 'dep' ? '请选择出发日期' : '请选择回程日期');
}
function validateTripDates(query) {
  const mode = query.dateMode || 'fixed';
  if (mode === 'weekend') {
    const count = Number(query.weekendCount ?? 4);
    const stay = Number(query.stayDays ?? 3);
    if (!Number.isInteger(count) || count < 2 || count > 6) {
      const error = new Error('周末数量需在 2 到 6 个之间'); error.statusCode = 400; throw error;
    }
    if (![2, 3].includes(stay)) {
      const error = new Error('周末出行天数仅支持 2 天或 3 天'); error.statusCode = 400; throw error;
    }
    return;
  }
  if (mode === 'flexible') {
    const start = String(query.windowStart || '');
    const end = String(query.windowEnd || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) {
      const error = new Error('请选择有效的弹性日期范围'); error.statusCode = 400; throw error;
    }
    if (end < start) {
      const error = new Error('结束日期不能早于开始日期'); error.statusCode = 400; throw error;
    }
    if (diffDaysIso(start, end) > 45) {
      const error = new Error('弹性日期范围最多支持 45 天'); error.statusCode = 400; throw error;
    }
    if (query.trip !== 'oneway') {
      const stay = Number(query.stayDays ?? 4);
      if (!Number.isInteger(stay) || stay < 1 || stay > 14) {
        const error = new Error('停留天数需在 1 到 14 天之间'); error.statusCode = 400; throw error;
      }
    }
    return;
  }
  const depDate = String(query.depDate || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(depDate)) {
    const error = new Error('请选择有效的出发日期'); error.statusCode = 400; throw error;
  }
  if (query.trip === 'oneway') return;
  const backDate = String(query.backDate || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(backDate)) {
    const error = new Error('请选择有效的回程日期'); error.statusCode = 400; throw error;
  }
  if (backDate < depDate) {
    const error = new Error('回程日期不能早于出发日期'); error.statusCode = 400; throw error;
  }
}
function airportFee(item) {
  if (item.fee !== null) return { amount: item.fee, source: '接口', distanceKm: null };
  if (item.international) return { amount: 0, source: '', distanceKm: null, pending: true };
  if (item.estimatedFee) return { amount: item.estimatedFee.amount, source: '航程估算', distanceKm: item.estimatedFee.distanceKm, segments: item.estimatedFee.segments };
  return { amount: feePolicy.airportConstruction + feePolicy.longHaulFuelSurcharge, source: '兜底估算', distanceKm: null };
}
function uniqueFlights(flights) {
  const byFlight = new Map();
  for (const flight of flights) {
    const previous = byFlight.get(flight.flightKey);
    if (!previous || flight.fare + airportFee(flight).amount < previous.fare + airportFee(previous).amount) {
      byFlight.set(flight.flightKey, flight);
    }
  }
  return [...byFlight.values()];
}

function normalizedDomesticCityName(value) {
  return String(value || '').trim().replace(/^中国/, '').replace(/(?:特别行政区|市)$/, '');
}

function isDomesticDestination(item) {
  if (typeof item?.domestic === 'boolean') return item.domestic;
  const normalized = normalizedDomesticCityName(item?.city);
  const lastSegment = Array.isArray(item?.segments) ? item.segments.at(-1) : null;
  if (typeof lastSegment?.arrCityAbroad === 'boolean') {
    return !lastSegment.arrCityAbroad || domesticCitySet.has(normalized);
  }
  if (domesticCitySet.has(normalized)) return true;
  const code = String(item?.code || lastSegment?.arrCityCode || '').trim().toUpperCase();
  if (foreignCityNameSet.has(normalized) || foreignCityCodeSet.has(code)) return false;
  if (item?.international === true) return false;
  return Boolean(normalized || code);
}

function stableExplorationTargets(query, existingCities) {
  const origin = normalizedDomesticCityName(query.origin || '广州');
  const pool = domesticExplorationCities.filter(city => city !== origin && !existingCities.has(city));
  const seed = `${origin}|${query.depDate || ''}|${query.backDate || ''}`;
  const hash = [...seed].reduce((value, character) => ((value * 31) + character.charCodeAt(0)) >>> 0, 0);
  const offset = pool.length ? hash % pool.length : 0;
  return [...pool.slice(offset), ...pool.slice(0, offset)];
}

function domesticPriceSort(a, b) {
  return Number(!isDomesticDestination(a)) - Number(!isDomesticDestination(b)) || Number(a.totalPrice ?? a.fare) - Number(b.totalPrice ?? b.fare);
}

function isChronologicallyValidRoundTrip(out, back) {
  if (!back) return true;
  const outArrDate = out?.arrivalDate || out?.date || '';
  const backDepDate = back?.date || '';
  if (!outArrDate || !backDepDate) return true;
  if (outArrDate > backDepDate) return false;
  if (outArrDate === backDepDate) {
    const outArrTime = out?.arrivalTime || out?.time || '';
    const backDepTime = back?.time || '';
    if (outArrTime && backDepTime && outArrTime >= backDepTime) return false;
  }
  return true;
}

function roundTripCombinations(outboundOptions, inboundOptions, query) {
  const combinations = [];
  for (const out of outboundOptions) for (const back of inboundOptions) {
    if (!isChronologicallyValidRoundTrip(out, back)) continue;
    if (out.layoverMinutes + back.layoverMinutes <= 4 * 60) combinations.push(makeResult(out, back, query));
  }
  return combinations;
}

function searchCacheKey(query) {
  return JSON.stringify({
    scope: query.scope,
    dateMode: query.dateMode || 'fixed',
    weekendCount: query.weekendCount || '',
    windowStart: query.windowStart || '',
    windowEnd: query.windowEnd || '',
    stayDays: query.stayDays || '',
    origin: query.origin || '广州',
    originAirport: query.originAirport,
    passengers: query.passengers || 1,
    destination: query.destination || 'all',
    trip: query.trip || 'round',
    depDate: query.depDate,
    backDate: query.backDate || '',
    outTimeStart: query.outTimeStart || '',
    outTimeEnd: query.outTimeEnd || '',
    backTimeStart: query.backTimeStart || '',
    backTimeEnd: query.backTimeEnd || '',
    avoidRedeye: query.avoidRedeye,
    maxFlightHours: query.maxFlightHours,
    model: query.model || effective('MODEL_NAME')
  });
}

async function searchFresh(query) {
  const airport = query.originAirport;
  const origin = airport ? (airportSearchNames[airport] || airport) : (query.origin || '广州');
  const destination = query.destination && query.destination !== 'all' ? query.destination : null;
  const common = ['--origin', origin];
  if (query.outTimeStart) common.push('--dep-hour-start', String(Number(query.outTimeStart.slice(0, 2))));
  if (query.outTimeEnd) common.push('--dep-hour-end', String(Number(query.outTimeEnd.slice(0, 2))));
  const model = query.model || effective('MODEL_NAME');
  const inScope = flight => query.scope !== 'domestic' || !flight.international;
  const normalizeOutbound = data => normalize(data).filter(flight => inScope(flight) && (!airport || flight.departureAirport?.code === airport));
  const matches = (flight, start, end) => inTime(flight.time, start, end) &&
    reasonableItinerary(flight) && matchesDomesticPreferences(flight, query);
  const outboundMatches = flight => matches(flight, query.outTimeStart, query.outTimeEnd);
  async function returnFlights(from) {
    const args = ['--origin', from, '--destination', origin, '--sort-type', '3', ...dateArgs(query, 'back')];
    if (query.backTimeStart) args.push('--dep-hour-start', String(Number(query.backTimeStart.slice(0, 2))));
    if (query.backTimeEnd) args.push('--dep-hour-end', String(Number(query.backTimeEnd.slice(0, 2))));
    const data = await runFlyai(args, model);
    return uniqueFlights(normalize(data).filter(flight =>
      inScope(flight) && (!airport || flight.arrivalAirport?.code === airport) &&
      matches(flight, query.backTimeStart, query.backTimeEnd)
    ));
  }
  const sortTypes = ['3', '4', '2', '8'];
  const outboundSearches = await Promise.allSettled(sortTypes.map(sortType => runFlyai([...common, '--sort-type', sortType, ...(destination ? ['--destination', destination] : []), ...dateArgs(query, 'dep')], model)));
  const successful = outboundSearches.filter(item => item.status === 'fulfilled').map(item => item.value);
  if (!successful.length) throw outboundSearches[0]?.reason || new Error('航班查询没有返回结果');
  let hasFailures = outboundSearches.some(item => item.status === 'rejected');
  const outboundNormalized = successful.flatMap(normalizeOutbound);
  const attemptedDomesticCities = new Set(outboundNormalized.filter(isDomesticDestination).map(item => normalizedDomesticCityName(item.city)));
  if (!destination) {
    const eligibleCities = new Set(outboundNormalized.filter(flight => isDomesticDestination(flight) && outboundMatches(flight))
      .map(flight => normalizedDomesticCityName(flight.city)));
    const needed = Math.max(0, explorationDestinationLimit - eligibleCities.size);
    const targets = stableExplorationTargets(query, attemptedDomesticCities).slice(0, needed);
    targets.forEach(city => attemptedDomesticCities.add(city));
    const supplements = await Promise.allSettled(targets.map(city => runFlyai([...common, '--sort-type', '3', '--destination', city, ...dateArgs(query, 'dep')], model)));
    if (supplements.some(item => item.status === 'rejected')) hasFailures = true;
    outboundNormalized.push(...supplements.filter(item => item.status === 'fulfilled').flatMap(item => normalizeOutbound(item.value)));
  }
  const outbound = outboundNormalized.filter(outboundMatches);
  const groups = new Map();
  outbound.forEach(f => {
    if (!groups.has(f.code)) groups.set(f.code, []);
    groups.get(f.code).push(f);
  });
  const destinations = [...groups.values()].sort((a, b) => Number(!isDomesticDestination(a[0])) - Number(!isDomesticDestination(b[0])) || Math.min(...a.map(item => item.fare)) - Math.min(...b.map(item => item.fare)) || Math.min(...a.map(item => item.duration)) - Math.min(...b.map(item => item.duration))).map(uniqueFlights);
  if (query.trip === 'oneway') {
    const results = destinations.flat().map(f => makeResult(f, null, query)).sort(domesticPriceSort).map((item, index) => ({ ...item, rank: index + 1 }));
    return { results, incomplete: hasFailures };
  }
  const results = [];
  let returnFailures = 0;
  let lastReturnError = null;
  for (const outboundOptions of destinations) {
    try {
      const inboundOptions = await returnFlights(outboundOptions[0].code);
      results.push(...roundTripCombinations(outboundOptions, inboundOptions, query));
    } catch (error) {
      returnFailures++;
      hasFailures = true;
      lastReturnError ||= error;
      continue;
    }
  }
  if (!destination) {
    const matchedDestinations = new Set(results.map(item => item.code));
    const fallbackTargets = stableExplorationTargets(query, attemptedDomesticCities);
    let fallbackAttempts = 0;
    for (const city of fallbackTargets) {
      if (matchedDestinations.size >= minimumExplorationDestinations || fallbackAttempts >= explorationFallbackAttempts) break;
      fallbackAttempts++;
      try {
        const outboundData = await runFlyai([...common, '--sort-type', '3', '--destination', city, ...dateArgs(query, 'dep')], model);
        const outboundOptions = uniqueFlights(normalizeOutbound(outboundData).filter(outboundMatches));
        if (!outboundOptions.length) continue;
        const fallbackAirport = outboundOptions[0];
        const fallbackOutboundOptions = outboundOptions.filter(item => item.code === fallbackAirport.code);
        const inboundOptions = await returnFlights(fallbackAirport.code);
        const combinations = roundTripCombinations(fallbackOutboundOptions, inboundOptions, query);
        if (combinations.length) {
          results.push(...combinations);
          matchedDestinations.add(fallbackAirport.code);
        }
      } catch (error) {
        hasFailures = true;
        lastReturnError ||= error;
        continue;
      }
    }
  }
  if (!results.length && returnFailures > 0 && lastReturnError) {
    throw lastReturnError;
  }
  const sortedResults = results.filter(Boolean).sort(domesticPriceSort).map((item, index) => ({ ...item, rank: index + 1 }));
  return { results: sortedResults, incomplete: hasFailures };
}

function yuanAmount(item, fields) {
  for (const field of fields) {
    const raw = String(item?.[field] ?? '').trim().replace(/^(?:CNY|RMB|[¥￥])\s*/i, '').replace(/[,，]/g, '');
    if (/^\d+(?:\.\d+)?$/.test(raw) && Number.isFinite(Number(raw))) return Number(raw);
  }
  return null;
}

function specifiedAirport(value, cityCode) {
  const code = String(value || '').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) && code !== cityCode ? code : '';
}

function internationalQuote(item) {
  const currency = String(item?.currencyCode || item?.currency || 'CNY').trim().toUpperCase();
  if (!['CNY', 'RMB', '¥', '￥'].includes(currency)) return null;
  const fare = yuanAmount(item, ['ticketPrice', 'adultPrice', 'price']);
  if (fare === null) return null;
  return { fare, fee: yuanAmount(item, ['taxFee', 'tax']), jumpUrl: item.jumpUrl };
}

function matchingInternationalLegs(out, back, query) {
  if (!out?.time || out.date !== query.depDate || !inTime(out.time, query.outTimeStart, query.outTimeEnd)) return false;
  if (query.trip !== 'oneway' && (!back?.time || back.date !== query.backDate ||
    !inTime(back.time, query.backTimeStart, query.backTimeEnd))) return false;
  const fromAirport = query.originAirport || specifiedAirport(query.origin, out.departureCityCode);
  if (fromAirport && (out.departureAirport?.code !== fromAirport ||
    (back && back.arrivalAirport?.code !== fromAirport))) return false;
  const toAirport = query.destination === 'all' ? '' : specifiedAirport(query.destination, out.code);
  if (toAirport && (out.arrivalAirport?.code !== toAirport ||
    (back && back.departureAirport?.code !== toAirport))) return false;
  if (back && (out.code !== back.departureCityCode || out.departureCityCode !== back.code)) return false;
  return isChronologicallyValidRoundTrip(out, back);
}

function internationalItinerary(item, query) {
  const round = query.trip !== 'oneway';
  if (item?.journeys?.length !== (round ? 2 : 1)) return null;
  const quote = internationalQuote(item);
  if (!quote) return null;
  const out = normalizeJourney(item.journeys[0], round ? null : item.totalDuration);
  const back = round ? normalizeJourney(item.journeys[1]) : null;
  return matchingInternationalLegs(out, back, query) ? makeResult(out, back, query, quote) : null;
}

async function internationalItems(args, model, deadline) {
  const response = await runFlyai(args, model, { deadline, strict: true });
  const items = response?.data?.itemList;
  if (!Array.isArray(items)) throw new Error('航班数据源未返回有效结果');
  return items;
}

function internationalFlightArgs(origin, destination, date, start, end, sort = '3') {
  const args = ['--origin', origin, '--destination', destination, '--dep-date', date, '--sort-type', sort];
  if (start && start !== '00:00') args.push('--dep-hour-start', String(Number(start.slice(0, 2))));
  if (end && end !== '23:59') args.push('--dep-hour-end', String(Number(end.slice(0, 2))));
  return args;
}

async function searchSeparateInternationalTickets(query, origin, model, deadline) {
  const loadLegs = async args => {
    const items = await internationalItems(args, model, deadline);
    return items.flatMap(item => {
      if (item?.journeys?.length !== 1) return [];
      const quote = internationalQuote(item);
      const flight = normalizeJourney(item.journeys[0], item.totalDuration);
      return quote && flight ? [{ flight, quote }] : [];
    });
  };
  const outbound = await loadLegs(internationalFlightArgs(
    origin, query.destination, query.depDate, query.outTimeStart, query.outTimeEnd
  ));
  if (!outbound.length) return [];
  const inbound = await loadLegs(internationalFlightArgs(
    query.destination, origin, query.backDate, query.backTimeStart, query.backTimeEnd
  ));
  const results = [];
  for (const out of outbound) {
    for (const back of inbound) {
      if (!matchingInternationalLegs(out.flight, back.flight, query)) continue;
      results.push(makeResult(out.flight, back.flight, query, {
        fare: out.quote.fare + back.quote.fare,
        fee: (out.quote.fee ?? 0) + (back.quote.fee ?? 0),
        feesPending: out.quote.fee === null || back.quote.fee === null,
        jumpUrl: out.quote.jumpUrl, backJumpUrl: back.quote.jumpUrl, separateTickets: true
      }));
    }
  }
  return results;
}

function compareQuotedPrice(a, b) {
  return Number(Boolean(a.feesPending)) - Number(Boolean(b.feesPending)) || a.totalPrice - b.totalPrice;
}

function medianNumber(values) {
  const nums = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!nums.length) return 0;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 ? nums[mid] : Math.round((nums[mid - 1] + nums[mid]) / 2);
}

function annotateDeals(results) {
  if (!Array.isArray(results) || !results.length) return [];
  const byCity = new Map();
  const cityMinPrices = new Map();
  for (const item of results) {
    if (item.feesPending || !Number.isFinite(item.totalPrice)) continue;
    if (!byCity.has(item.code)) byCity.set(item.code, new Map());
    const dateMap = byCity.get(item.code);
    const prevDate = dateMap.get(item.date);
    if (prevDate === undefined || item.totalPrice < prevDate) dateMap.set(item.date, item.totalPrice);
    const prevMin = cityMinPrices.get(item.code);
    if (prevMin === undefined || item.totalPrice < prevMin) cityMinPrices.set(item.code, item.totalPrice);
  }
  const overallMedian = medianNumber([...cityMinPrices.values()]);
  const cityMedians = new Map();
  for (const [code, dateMap] of byCity) {
    if (dateMap.size >= 2) cityMedians.set(code, medianNumber([...dateMap.values()]));
  }
  return results.map(item => {
    if (item.feesPending || !Number.isFinite(item.totalPrice)) return { ...item, deal: null };
    const cityMedian = cityMedians.get(item.code);
    if (cityMedian && item.totalPrice <= cityMedian * 0.88) {
      const savingsPct = Math.max(1, Math.round((1 - item.totalPrice / cityMedian) * 100));
      return { ...item, deal: { level: 'steal', label: '近期低谷', savingsPct } };
    }
    if (overallMedian > 0 && item.totalPrice <= overallMedian * 0.82) {
      const savingsPct = Math.max(1, Math.round((1 - item.totalPrice / overallMedian) * 100));
      return { ...item, deal: { level: 'great', label: '捡漏好价', savingsPct } };
    }
    if (overallMedian > 0 && item.totalPrice <= overallMedian * 1.15) {
      return { ...item, deal: { level: 'fair', label: '常规价', savingsPct: 0 } };
    }
    return { ...item, deal: { level: 'high', label: '偏高', savingsPct: 0 } };
  });
}

function summarizeDates(results) {
  const byDate = new Map();
  for (const item of results) {
    if (!item.date) continue;
    const key = `${item.date}|${item.backDate || ''}`;
    let group = byDate.get(key);
    if (!group) {
      group = {
        depDate: item.date,
        backDate: item.backDate || '',
        minPrice: item.totalPrice,
        cheapestCity: item.city,
        cheapestCode: item.code,
        dealLevel: item.deal?.level || null,
        cities: new Set([item.code])
      };
      byDate.set(key, group);
    } else {
      group.cities.add(item.code);
      if (item.totalPrice < group.minPrice) {
        group.minPrice = item.totalPrice;
        group.cheapestCity = item.city;
        group.cheapestCode = item.code;
        group.dealLevel = item.deal?.level || group.dealLevel;
      }
    }
  }
  return [...byDate.values()]
    .map(({ cities, ...rest }) => ({ ...rest, cityCount: cities.size }))
    .sort((a, b) => a.depDate.localeCompare(b.depDate) || a.backDate.localeCompare(b.backDate));
}

function finalizeExplorationResults(rawResults, query) {
  const sortFn = query.scope === 'international' ? compareQuotedPrice : domesticPriceSort;
  const deduped = new Map();
  for (const item of rawResults) {
    const prev = deduped.get(item.id);
    if (!prev || sortFn(item, prev) < 0) deduped.set(item.id, item);
  }
  const sorted = [...deduped.values()].sort(sortFn).map((item, index) => ({ ...item, rank: index + 1 }));
  return annotateDeals(sorted);
}

async function searchDomesticWindow(query, windowQuery, { maxCities = 8 } = {}) {
  const airport = windowQuery.originAirport;
  const origin = airport ? (airportSearchNames[airport] || airport) : (windowQuery.origin || '广州');
  const destination = windowQuery.destination && windowQuery.destination !== 'all' ? windowQuery.destination : null;
  const common = ['--origin', origin];
  if (windowQuery.outTimeStart) common.push('--dep-hour-start', String(Number(windowQuery.outTimeStart.slice(0, 2))));
  if (windowQuery.outTimeEnd) common.push('--dep-hour-end', String(Number(windowQuery.outTimeEnd.slice(0, 2))));
  const model = windowQuery.model || effective('MODEL_NAME');
  const inScope = flight => windowQuery.scope !== 'domestic' || !flight.international;
  const normalizeOutbound = data => normalize(data).filter(flight => inScope(flight) && (!airport || flight.departureAirport?.code === airport));
  const matches = (flight, start, end) => inTime(flight.time, start, end) &&
    reasonableItinerary(flight) && matchesDomesticPreferences(flight, windowQuery);
  const outboundMatches = flight => matches(flight, windowQuery.outTimeStart, windowQuery.outTimeEnd);
  const sortTypes = destination ? ['3', '8'] : ['3'];
  const outboundSearches = await Promise.allSettled(sortTypes.map(sortType =>
    runFlyai([...common, '--sort-type', sortType, ...(destination ? ['--destination', destination] : []), ...dateArgs(windowQuery, 'dep')], model)
  ));
  const successful = outboundSearches.filter(item => item.status === 'fulfilled').map(item => item.value);
  if (!successful.length) throw outboundSearches[0]?.reason || new Error('航班查询没有返回结果');
  const outboundFailed = outboundSearches.some(item => item.status === 'rejected');
  const outbound = successful.flatMap(normalizeOutbound).filter(outboundMatches);
  const groups = new Map();
  for (const flight of outbound) {
    if (!groups.has(flight.code)) groups.set(flight.code, []);
    groups.get(flight.code).push(flight);
  }
  const destinations = [...groups.values()]
    .sort((a, b) => Number(!isDomesticDestination(a[0])) - Number(!isDomesticDestination(b[0])) || Math.min(...a.map(item => item.fare)) - Math.min(...b.map(item => item.fare)))
    .slice(0, destination ? groups.size : maxCities)
    .map(uniqueFlights);
  if (windowQuery.trip === 'oneway') {
    return { results: destinations.flat().map(flight => makeResult(flight, null, query)), incomplete: outboundFailed };
  }
  const results = [];
  let failedReturns = 0;
  let lastReturnError = null;
  for (const outboundOptions of destinations) {
    try {
      const args = ['--origin', outboundOptions[0].code, '--destination', origin, '--sort-type', '3', ...dateArgs(windowQuery, 'back')];
      if (windowQuery.backTimeStart) args.push('--dep-hour-start', String(Number(windowQuery.backTimeStart.slice(0, 2))));
      if (windowQuery.backTimeEnd) args.push('--dep-hour-end', String(Number(windowQuery.backTimeEnd.slice(0, 2))));
      const data = await runFlyai(args, model);
      const inboundOptions = uniqueFlights(normalize(data).filter(flight =>
        inScope(flight) && (!airport || flight.arrivalAirport?.code === airport) &&
        matches(flight, windowQuery.backTimeStart, windowQuery.backTimeEnd)
      ));
      results.push(...roundTripCombinations(outboundOptions, inboundOptions, query));
    } catch (error) {
      failedReturns++;
      lastReturnError ||= error;
      continue;
    }
  }
  if (!results.length && failedReturns > 0 && failedReturns === destinations.length && lastReturnError) {
    throw lastReturnError;
  }
  return { results, incomplete: outboundFailed || failedReturns > 0 };
}

async function searchWeekend(query, onProgress) {
  const windows = upcomingWeekends(query.weekendCount, query.stayDays);
  const rawResults = [];
  const matchedCities = new Set();
  const international = query.scope === 'international';
  const deadline = Date.now() + 45000;
  let lastError = null;
  let completedWindows = 0;
  let windowsWithResult = 0;
  let hasFailures = false;

  for (let i = 0; i < windows.length; i++) {
    if (Date.now() >= deadline) {
      hasFailures = true;
      break;
    }
    const w = windows[i];
    if (onProgress) {
      onProgress({ phase: 'weekend', completed: i, planned: windows.length, matched: matchedCities.size, currentLabel: w.label });
    }
    const windowQuery = {
      ...query,
      dateMode: 'fixed',
      depDate: w.depDate,
      backDate: query.trip === 'oneway' ? '' : w.backDate
    };
    try {
      const response = international
        ? await searchInternational(windowQuery, () => {}, deadline)
        : await searchDomesticWindow(query, windowQuery, { maxCities: 8 });
      const windowIncomplete = Boolean(response.incomplete || (response.coverage && response.coverage.completed < response.coverage.planned));
      if (windowIncomplete) hasFailures = true;
      else completedWindows++;
      windowsWithResult++;
      for (const item of response.results || []) {
        rawResults.push(item);
        matchedCities.add(item.code);
      }
    } catch (error) {
      hasFailures = true;
      lastError = error;
    }
  }
  if (!windowsWithResult && !rawResults.length && lastError) throw lastError;
  const results = finalizeExplorationResults(rawResults, query);
  const dateSummary = summarizeDates(results);
  const coverage = { phase: 'weekend', completed: completedWindows, planned: windows.length, matched: new Set(results.map(item => item.code)).size };
  if (onProgress) onProgress(coverage);
  return { results, dateSummary, coverage, incomplete: hasFailures || completedWindows < windows.length };
}

async function searchFlexible(query, onProgress) {
  const stayDays = Math.max(1, Math.min(14, Number(query.stayDays ?? 4)));
  const international = query.scope === 'international';
  const rawResults = [];
  const matchedCities = new Set();
  const deadline = Date.now() + 45000;
  let lastError = null;

  if (international) {
    const span = Math.max(0, diffDaysIso(query.windowStart, query.windowEnd));
    const sampleCount = Math.min(4, span + 1);
    const sampleDates = [];
    for (let i = 0; i < sampleCount; i++) {
      const offset = sampleCount === 1 ? 0 : Math.round((i * span) / (sampleCount - 1));
      sampleDates.push(addDaysIso(query.windowStart, offset));
    }
    let completed = 0;
    let datesWithResult = 0;
    let hasFailures = false;
    for (let i = 0; i < sampleDates.length; i++) {
      if (Date.now() >= deadline) {
        hasFailures = true;
        break;
      }
      const depDate = sampleDates[i];
      const backDate = query.trip === 'oneway' ? '' : addDaysIso(depDate, stayDays);
      if (onProgress) {
        onProgress({ phase: 'flexible', completed, planned: sampleDates.length, matched: matchedCities.size, currentLabel: `${Number(depDate.slice(5, 7))}/${Number(depDate.slice(8, 10))}` });
      }
      try {
        const res = await searchInternational({ ...query, dateMode: 'fixed', depDate, backDate }, () => {}, deadline);
        const dateIncomplete = Boolean(res.coverage && res.coverage.completed < res.coverage.planned);
        if (dateIncomplete) hasFailures = true;
        else completed++;
        datesWithResult++;
        for (const item of res.results || []) {
          rawResults.push(item);
          matchedCities.add(item.code);
        }
      } catch (error) {
        hasFailures = true;
        lastError = error;
      }
    }
    if (!datesWithResult && !rawResults.length && lastError) throw lastError;
    const results = finalizeExplorationResults(rawResults, query);
    const dateSummary = summarizeDates(results);
    const coverage = { phase: 'flexible', completed, planned: sampleDates.length, matched: new Set(results.map(item => item.code)).size };
    if (onProgress) onProgress(coverage);
    return { results, dateSummary, coverage, incomplete: hasFailures || completed < sampleDates.length };
  }

  const slices = sliceDateRange(query.windowStart, query.windowEnd, 7, 7);
  const airport = query.originAirport;
  const origin = airport ? (airportSearchNames[airport] || airport) : (query.origin || '广州');
  const destination = query.destination && query.destination !== 'all' ? query.destination : null;
  const common = ['--origin', origin];
  if (query.outTimeStart) common.push('--dep-hour-start', String(Number(query.outTimeStart.slice(0, 2))));
  if (query.outTimeEnd) common.push('--dep-hour-end', String(Number(query.outTimeEnd.slice(0, 2))));
  const model = query.model || effective('MODEL_NAME');
  const inScope = flight => query.scope !== 'domestic' || !flight.international;
  const normalizeOutbound = data => normalize(data).filter(flight => inScope(flight) && (!airport || flight.departureAirport?.code === airport));
  const matches = (flight, start, end) => inTime(flight.time, start, end) &&
    reasonableItinerary(flight) && matchesDomesticPreferences(flight, query);
  const outboundMatches = flight => matches(flight, query.outTimeStart, query.outTimeEnd) &&
    flight.date >= query.windowStart && flight.date <= query.windowEnd;

  const outboundNormalized = [];
  let sliceSuccess = 0;
  let anyOutboundSucceeded = false;
  let failedSlices = 0;
  let timedOut = false;
  for (let i = 0; i < slices.length; i++) {
    if (Date.now() >= deadline) {
      timedOut = true;
      break;
    }
    const slice = slices[i];
    if (onProgress) {
      onProgress({ phase: 'flexible', completed: i, planned: slices.length + 1, matched: matchedCities.size, currentLabel: `${slice.start.slice(5)}–${slice.end.slice(5)}` });
    }
    const sortTypes = destination && slices.length <= 4 ? ['3', '8'] : ['3'];
    const responses = await Promise.allSettled(sortTypes.map(sortType =>
      runFlyai([...common, '--sort-type', sortType, ...(destination ? ['--destination', destination] : []), '--dep-date-start', slice.start, '--dep-date-end', slice.end], model)
    ));
    const ok = responses.filter(item => item.status === 'fulfilled').map(item => item.value);
    if (ok.length) {
      anyOutboundSucceeded = true;
      outboundNormalized.push(...ok.flatMap(normalizeOutbound));
    }
    if (ok.length === responses.length) {
      sliceSuccess++;
    } else {
      failedSlices++;
      lastError ||= responses.find(item => item.status === 'rejected')?.reason;
    }
  }
  if (!anyOutboundSucceeded && lastError) throw lastError;

  const outbound = outboundNormalized.filter(outboundMatches);
  let failedReturns = 0;
  let lastReturnError = null;
  let selectedPairsCount = 0;
  if (query.trip === 'oneway') {
    for (const f of uniqueFlights(outbound)) rawResults.push(makeResult(f, null, query));
  } else {
    const bucketsByCityDate = new Map();
    for (const f of outbound) {
      const key = `${f.code}|${f.date}`;
      if (!bucketsByCityDate.has(key)) bucketsByCityDate.set(key, []);
      bucketsByCityDate.get(key).push(f);
    }
    const cityBuckets = new Map();
    for (const [key, list] of bucketsByCityDate) {
      const flights = uniqueFlights(list).sort((a, b) => a.fare - b.fare);
      const code = flights[0].code;
      if (!cityBuckets.has(code)) cityBuckets.set(code, []);
      cityBuckets.get(code).push({ key, code, depDate: flights[0].date, minFare: flights[0].fare, flights });
    }
    const orderedCities = [...cityBuckets.values()]
      .map(entries => entries.sort((a, b) => a.minFare - b.minFare))
      .sort((a, b) => Number(!isDomesticDestination(a[0].flights[0])) - Number(!isDomesticDestination(b[0].flights[0])) || a[0].minFare - b[0].minFare);
    // Round-robin across top cities first, then add extra dates per city so both city breadth and date-deal comparisons appear.
    const selectedPairs = [];
    const maxPairs = destination ? 8 : 12;
    let roundIdx = 0;
    while (selectedPairs.length < maxPairs) {
      let added = false;
      for (const entries of orderedCities) {
        if (roundIdx < entries.length) {
          selectedPairs.push(entries[roundIdx]);
          added = true;
          if (selectedPairs.length >= maxPairs) break;
        }
      }
      if (!added) break;
      roundIdx++;
    }
    selectedPairsCount = selectedPairs.length;
    const inboundCache = new Map();
    for (let i = 0; i < selectedPairs.length; i++) {
      if (Date.now() >= deadline) {
        timedOut = true;
        break;
      }
      const pair = selectedPairs[i];
      const backDate = addDaysIso(pair.depDate, stayDays);
      const inboundKey = `${pair.code}|${backDate}`;
      let inboundOptions = inboundCache.get(inboundKey);
      if (!inboundOptions) {
        try {
          const args = ['--origin', pair.code, '--destination', origin, '--dep-date', backDate, '--sort-type', '3'];
          if (query.backTimeStart) args.push('--dep-hour-start', String(Number(query.backTimeStart.slice(0, 2))));
          if (query.backTimeEnd) args.push('--dep-hour-end', String(Number(query.backTimeEnd.slice(0, 2))));
          const data = await runFlyai(args, model);
          inboundOptions = uniqueFlights(normalize(data).filter(flight =>
            inScope(flight) && (!airport || flight.arrivalAirport?.code === airport) &&
            matches(flight, query.backTimeStart, query.backTimeEnd)
          ));
          inboundCache.set(inboundKey, inboundOptions);
        } catch (error) {
          failedReturns++;
          lastReturnError ||= error;
          inboundOptions = [];
        }
      }
      const combined = roundTripCombinations(pair.flights, inboundOptions, query);
      for (const item of combined) {
        rawResults.push(item);
        matchedCities.add(item.code);
      }
    }
  }
  if (!rawResults.length && failedReturns > 0 && failedReturns === selectedPairsCount && lastReturnError) {
    throw lastReturnError;
  }
  const results = finalizeExplorationResults(rawResults, query);
  const dateSummary = summarizeDates(results);
  const inboundPhaseDone = query.trip === 'oneway' || (!timedOut && failedReturns === 0);
  const coverage = {
    phase: 'flexible',
    completed: sliceSuccess + (inboundPhaseDone ? 1 : 0),
    planned: slices.length + 1,
    failed: failedSlices + failedReturns,
    matched: new Set(results.map(item => item.code)).size
  };
  if (onProgress) onProgress(coverage);
  return { results, dateSummary, coverage, incomplete: failedSlices > 0 || failedReturns > 0 || timedOut };
}

async function searchInternational(query, reportProgress, deadlineOverride) {
  const airport = query.originAirport;
  const origin = airport ? (airportSearchNames[airport] || airport) : (query.origin || '广州');
  const exploring = !query.destination || query.destination === 'all';
  const round = query.trip !== 'oneway';
  const targets = exploring
    ? internationalDestinations.filter(city => !city.directedOnly &&
      ![city.code, city.cityCode, city.name, ...(city.airports || [])].includes(origin.toUpperCase())).map(city => city.code)
    : [query.destination];
  const deadline = deadlineOverride || (Date.now() + (exploring ? 35000 : 22000));
  const firstPassDeadline = exploring && round ? deadline - 12000 : deadline;
  const model = query.model || effective('MODEL_NAME');
  const statuses = new Map(targets.map(code => [code, 'unqueried']));
  function summarizeCoverage() {
    const counts = { quoted: 0, empty: 0, failed: 0, unqueried: 0 };
    for (const status of statuses.values()) counts[status]++;
    return {
      attempted: targets.length - counts.unqueried, completed: counts.quoted + counts.empty,
      failed: counts.failed, planned: targets.length
    };
  }
  const flightArgs = (target, sort) => internationalFlightArgs(
    origin, target, query.depDate, query.outTimeStart, query.outTimeEnd, sort
  );

  const byItinerary = new Map();
  const foundCities = new Set();
  function publish(phase, details) {
    if (exploring) reportProgress({ ...summarizeCoverage(), matched: foundCities.size, phase, ...details });
  }
  function addResult(result) {
    foundCities.add(result.code);
    const previous = byItinerary.get(result.id);
    if (!previous || compareQuotedPrice(result, previous) < 0) byItinerary.set(result.id, result);
  }
  let failure, accessRestricted = false;
  function recordFailure(error) {
    if (/risk control|风控/i.test(error.message)) {
      accessRestricted = true;
      failure = error;
    } else {
      failure ||= error;
    }
  }
  publish('search');
  for (const target of targets) {
    if (Date.now() >= firstPassDeadline) break;
    let completed = false, matched = false;
    for (const sort of exploring ? ['3'] : ['3', '8']) {
      if (Date.now() >= firstPassDeadline) break;
      try {
        const args = flightArgs(target, sort);
        if (round) args.push('--back-date', query.backDate);
        const items = await internationalItems(args, model, firstPassDeadline);
        completed = true;
        for (const item of items) {
          const result = internationalItinerary(item, query);
          if (!result) continue;
          if (exploring && result.code !== target && result.outArrivalAirport?.code !== target) continue;
          addResult(result);
          matched = true;
        }
      } catch (error) {
        recordFailure(error);
        if (accessRestricted) break;
      }
    }
    statuses.set(target, matched ? 'quoted' : completed ? 'empty' : 'failed');
    publish('search');
    if (accessRestricted) break;
  }
  // Use the remaining time to recover sparse or heavily interrupted searches.
  const firstPass = summarizeCoverage();
  if (exploring && !accessRestricted && (foundCities.size < 4 || firstPass.failed > firstPass.completed) && Date.now() < deadline) {
    const recoveryRoutes = ['failed', 'empty', ...(round ? ['unqueried'] : [])]
      .flatMap(status => targets.filter(target => statuses.get(target) === status))
      .slice(0, round ? targets.length : 4);
    let rechecked = 0;
    const publishRecovery = () => publish('recovery', { rechecked, toRecheck: recoveryRoutes.length });
    if (recoveryRoutes.length) publishRecovery();
    for (const target of recoveryRoutes) {
      if (Date.now() >= deadline) break;
      const routeQuery = { ...query, destination: target };
      try {
        const recovered = round
          ? await searchSeparateInternationalTickets(routeQuery, origin, model, deadline)
          : (await internationalItems(flightArgs(target, '8'), model, deadline))
            .map(item => internationalItinerary(item, routeQuery)).filter(Boolean);
        recovered.forEach(addResult);
        statuses.set(target, recovered.length ? 'quoted' : 'empty');
      } catch (error) {
        recordFailure(error);
        if (statuses.get(target) === 'unqueried') statuses.set(target, 'failed');
      }
      rechecked++;
      publishRecovery();
      if (accessRestricted) break;
    }
  }
  if (!exploring && round && !accessRestricted && !byItinerary.size && Date.now() < deadline) {
    try {
      const separate = await searchSeparateInternationalTickets(query, origin, model, deadline);
      separate.forEach(addResult);
      statuses.set(query.destination, separate.length ? 'quoted' : 'empty');
    } catch (error) {
      recordFailure(error);
    }
  }
  const coverage = summarizeCoverage();
  if (exploring) coverage.destinations = targets.map(code => ({ code, status: statuses.get(code) }));
  if (!coverage.completed && failure) {
    if (exploring) failure.coverage = coverage;
    throw failure;
  }
  const results = [...byItinerary.values()].sort(compareQuotedPrice).map((item, index) => ({ ...item, rank: index + 1 }));
  return { results, coverage };
}

async function search(query, onProgress) {
  validateTripDates(query);
  const originAirport = String(query.originAirport || '').trim().toUpperCase();
  if (originAirport && !/^[A-Z]{3}$/.test(originAirport)) {
    const error = new Error('请选择有效的出发机场');
    error.statusCode = 400;
    throw error;
  }
  const maxFlightHours = Number(query.maxFlightHours);
  query = {
    ...query, originAirport,
    maxFlightHours: query.scope !== 'international' && Number.isFinite(maxFlightHours) && maxFlightHours > 0 ? maxFlightHours : 0,
    avoidRedeye: query.scope !== 'international' && query.avoidRedeye === true
  };
  const key = searchCacheKey(query);
  const cached = searchCache.get(key);
  if (cached?.expiresAt > Date.now()) return cached.response;
  let job = searchInflight.get(key);
  if (!job) {
    job = { listeners: new Set(), progress: null };
    const publish = progress => {
      job.progress = progress;
      for (const listener of job.listeners) listener(progress);
    };
    const mode = query.dateMode || 'fixed';
    const load = mode === 'weekend'
      ? searchWeekend(query, publish)
      : mode === 'flexible'
        ? searchFlexible(query, publish)
        : (query.scope === 'international'
            ? searchInternational(query, publish)
            : searchFresh(query)
          ).then(response => ({ ...response, results: annotateDeals(response.results || []) }));
    job.task = load.then(response => {
      const { incomplete, ...rest } = response;
      const isComplete = !incomplete &&
        (!rest.coverage || rest.coverage.completed === rest.coverage.planned);
      const publicResponse = !isComplete && !rest.coverage ? { ...rest, incomplete: true } : rest;
      const hasResults = Array.isArray(publicResponse.results) && publicResponse.results.length > 0;
      if (hasResults && isComplete) {
        searchCache.set(key, { response: publicResponse, expiresAt: Date.now() + 30 * 60 * 1000 });
        if (searchCache.size > 16) searchCache.delete(searchCache.keys().next().value);
      }
      return publicResponse;
    });
    searchInflight.set(key, job);
    job.task.finally(() => searchInflight.delete(key)).catch(() => undefined);
  }
  if (onProgress) {
    job.listeners.add(onProgress);
    if (job.progress) onProgress(job.progress);
  }
  try {
    return await job.task;
  } finally {
    if (onProgress) job.listeners.delete(onProgress);
  }
}
const ADVICE_LABELS = ['优先考虑', '最省钱', '少折腾'];
const structuredOutputUnsupported = new Set();

function weatherLabel(rawCode) {
  if (rawCode === null || rawCode === undefined || rawCode === '') return '';
  const code = Number(rawCode);
  if (!Number.isFinite(code) || code < 0) return '';
  if (code === 0) return '晴';
  if (code === 1) return '晴间多云';
  if (code === 2) return '多云';
  if (code === 3) return '阴';
  if (code === 45 || code === 48) return '有雾';
  if (code >= 51 && code <= 57) return '毛毛雨';
  if (code >= 61 && code <= 67) return '有雨';
  if (code >= 71 && code <= 77) return '有雪';
  if (code >= 80 && code <= 82) return '阵雨';
  if (code >= 85 && code <= 86) return '阵雪';
  if (code >= 95) return '雷雨';
  return '天气变化';
}

function parseIsoDateUtc(iso) {
  const text = String(iso || '').trim();
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date;
}

function weekdayLabel(iso) {
  const date = parseIsoDateUtc(iso);
  if (!date) return undefined;
  return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][date.getUTCDay()];
}

function diffDaysUtc(startIso, endIso) {
  const start = parseIsoDateUtc(startIso);
  const end = parseIsoDateUtc(endIso);
  if (!start || !end) return undefined;
  const days = Math.round((end.getTime() - start.getTime()) / 86400000);
  return days >= 0 ? days : undefined;
}

function weekdaysSpanned(startIso, endIso) {
  const start = parseIsoDateUtc(startIso);
  const end = parseIsoDateUtc(endIso);
  if (!start || !end) return undefined;
  const totalDays = Math.round((end.getTime() - start.getTime()) / 86400000);
  if (totalDays < 0 || totalDays > 60) return undefined;
  let count = 0;
  for (let offset = 0; offset <= totalDays; offset++) {
    const day = new Date(start.getTime() + offset * 86400000).getUTCDay();
    if (day >= 1 && day <= 5) count++;
  }
  return count;
}

function clockMinutes(raw) {
  const match = String(raw || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hour = Number(match[1]), minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

function isEarlyOrLateFlight(item) {
  for (const dep of [item?.out, item?.back]) {
    const mins = clockMinutes(dep);
    if (mins !== null && mins < 7 * 60) return true;
  }
  for (const arr of [item?.outArr, item?.backArr]) {
    const mins = clockMinutes(arr);
    if (mins !== null && (mins >= 23 * 60 || mins < 5 * 60)) return true;
  }
  return undefined;
}

function parseAiJson(content) {
  const clean = String(content || '').replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  const start = clean.indexOf('{'); const end = clean.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('AI 未返回有效建议');
  return JSON.parse(clean.slice(start, end + 1));
}

async function runAiCli(prompt, cli, model) {
  const status = await detectCli(cli);
  if (!status.installed) throw new Error(`${status.label} 未安装`);
  if (!status.authenticated) throw new Error(`${status.label} 尚未授权，请先运行 ${status.loginCommand}`);
  // Windows 需经 shell 启动 npm shim（.cmd）；参数由 execCapture 校验，prompt 走 stdin 避免长度上限
  const promptViaStdin = process.platform === 'win32';
  const spawnCli = args => execCapture(cli, args, { timeout: 90000, shell: cliSpawnShell, input: promptViaStdin ? prompt : undefined });
  if (cli === 'codex') {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flymap-ai-'));
    const outputPath = path.join(tempDir, 'answer.txt');
    const args = ['exec', '--ephemeral', '--skip-git-repo-check', '--ignore-rules', '-s', 'read-only', '--color', 'never', '-o', outputPath];
    if (model) args.push('-m', model);
    if (!promptViaStdin) args.push(prompt);
    try { await spawnCli(args); return fs.readFileSync(outputPath, 'utf8'); }
    finally { fs.rmSync(tempDir, { recursive: true, force: true }); }
  }
  if (cli === 'claude') {
    const args = ['-p', '--output-format', 'text', '--disable-slash-commands'];
    if (model) args.push('--model', model);
    if (!promptViaStdin) args.push(prompt);
    return spawnCli(args);
  }
  if (cli === 'gemini') {
    const args = promptViaStdin ? ['--output-format', 'text', '--approval-mode', 'plan'] : ['-p', prompt, '--output-format', 'text', '--approval-mode', 'plan'];
    if (model) args.push('--model', model);
    return spawnCli(args);
  }
  if (cli === 'pi') {
    const args = ['--print', '--no-session', '--no-tools'];
    if (model) args.push('--model', model);
    return execCapture(cli, args, { timeout: 90000, shell: cliSpawnShell, input: prompt });
  }
  if (cli === 'kimi') {
    const args = promptViaStdin ? ['--print', '--plan', '--output-format', 'text'] : ['--plan', '--prompt', prompt, '--output-format', 'text'];
    if (model) args.unshift('--model', model);
    return spawnCli(args);
  }
  if (cli === 'opencode') {
    const args = ['run'];
    if (model) args.push('--model', model);
    if (!promptViaStdin) args.push(prompt);
    return spawnCli(args);
  }
  throw new Error(`暂不支持通过 ${status.label} 调用 AI`);
}

function normalizeAiAdvice(result, candidates) {
  const availableIds = new Set((candidates || []).map(item => item.id));
  const seenLabels = new Set();
  const advice = [];
  const validItems = (Array.isArray(result?.advice) ? result.advice : [])
    .filter(item => item && availableIds.has(item.id));
  validItems.forEach((item, index) => {
    if (advice.length >= 3) return;
    const rawLabel = String(item.label || '').trim();
    const label = (ADVICE_LABELS.includes(rawLabel) ? rawLabel : (ADVICE_LABELS[index] || '建议')).slice(0, 12);
    if (seenLabels.has(label)) return;
    seenLabels.add(label);
    const tradeoff = String(item.tradeoff || '').trim().replace(/^取舍[：:]\s*/, '').slice(0, 60);
    advice.push({
      id: item.id,
      label,
      reason: String(item.reason || '').slice(0, 80),
      ...(tradeoff ? { tradeoff } : {}),
      source: 'ai'
    });
  });
  return { summary: String(result?.summary || '').slice(0, 120), advice };
}

function rawWeekdaysSpanned(item) {
  return weekdaysSpanned(item?.date, item?.backArrivalDate || item?.backDate || item?.outArrivalDate || item?.date);
}

function resolveWeatherForTrip(weatherEntry, depDate, backDate) {
  if (!weatherEntry) return null;
  if (weatherEntry.daily && typeof weatherEntry.daily === 'object') {
    if (!depDate) return weatherEntry;
    if (!weatherEntry.daily[depDate]) return null;
    const endTarget = backDate && backDate >= depDate ? backDate : depDate;
    const matched = [];
    let current = depDate;
    let lastMatchedDate = depDate;
    for (let i = 0; i < 31; i++) {
      const dayWeather = weatherEntry.daily[current];
      if (dayWeather) {
        matched.push(dayWeather);
        lastMatchedDate = current;
      }
      if (current >= endTarget) break;
      current = addDaysIso(current, 1);
    }
    if (!matched.length) return null;
    const mins = matched.map(day => Number(day.min)).filter(Number.isFinite);
    const maxs = matched.map(day => Number(day.max)).filter(Number.isFinite);
    if (!mins.length || !maxs.length) return null;
    const rains = matched.map(day => (day.rain === null || day.rain === undefined || day.rain === '' ? NaN : Number(day.rain))).filter(Number.isFinite);
    return {
      code: Number(weatherEntry.daily[depDate].code ?? -1),
      min: Math.round(Math.min(...mins)),
      max: Math.round(Math.max(...maxs)),
      rain: rains.length ? Math.round(Math.max(...rains)) : null,
      startDate: depDate,
      endDate: lastMatchedDate
    };
  }
  if (weatherEntry.startDate && weatherEntry.endDate && depDate) {
    if (depDate < weatherEntry.startDate || depDate > weatherEntry.endDate) return null;
  }
  return weatherEntry;
}

function compactAiCandidate(item, weatherByCode) {
  const weather = resolveWeatherForTrip(weatherByCode?.[item.code], item.date, item.backDate);
  let weatherSummary;
  if (weather) {
    const sky = weatherLabel(weather.code) || undefined;
    const hasRain = weather.rain !== null && weather.rain !== undefined && weather.rain !== '';
    const rainNum = hasRain ? Number(weather.rain) : NaN;
    const rain = Number.isFinite(rainNum) ? Math.round(rainNum) : undefined;
    weatherSummary = {
      temp: `${weather.min}–${weather.max}°C`,
      ...(sky ? { sky } : {}),
      ...(rain !== undefined ? { rain } : {})
    };
  }
  const nights = item.backDate ? diffDaysUtc(item.date, item.backDate) : undefined;
  return {
    id: item.id,
    city: item.city,
    date: item.date,
    backDate: item.backDate || undefined,
    outWeekday: weekdayLabel(item.date),
    backWeekday: item.backDate ? weekdayLabel(item.backDate) : undefined,
    nights,
    weekdaysSpanned: rawWeekdaysSpanned(item),
    earlyOrLate: isEarlyOrLateFlight(item),
    totalPrice: item.totalPrice,
    perPerson: item.perPerson,
    fare: item.fare,
    fees: item.fees,
    feesPending: Boolean(item.feesPending),
    deal: item.deal?.label || undefined,
    weather: weatherSummary,
    direct: Boolean(item.direct),
    outboundDirect: item.outboundDirect,
    inboundDirect: item.inboundDirect,
    duration: item.duration,
    journeyDuration: item.journeyDuration,
    transferWait: item.transferWait,
    airline: item.airline,
    out: item.out,
    outArr: item.outArr,
    back: item.back,
    backArr: item.backArr,
    outDepartureAirport: item.outDepartureAirport?.code || item.outDepartureAirport?.name || undefined,
    backArrivalAirport: item.backArrivalAirport?.code || item.backArrivalAirport?.name || undefined,
    rank: item.rank
  };
}

function numericCandidatePrice(item) {
  if (item?.totalPrice === null || item?.totalPrice === undefined || item?.totalPrice === '') return null;
  const value = Number(item.totalPrice);
  return Number.isFinite(value) ? value : null;
}

function numericCandidateJourney(item) {
  const raw = item?.journeyDuration !== null && item?.journeyDuration !== undefined && item?.journeyDuration !== ''
    ? item.journeyDuration
    : item?.duration;
  if (raw === null || raw === undefined || raw === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function paretoFlags(list) {
  const items = Array.isArray(list) ? list : [];
  const prices = items.map(numericCandidatePrice);
  const journeys = items.map(numericCandidateJourney);
  const directs = items.map(item => Boolean(item?.direct));
  return items.map((_, index) => {
    const price = prices[index];
    const journey = journeys[index];
    if (price === null || journey === null) return false;
    const direct = directs[index] ? 1 : 0;
    for (let other = 0; other < items.length; other++) {
      if (other === index) continue;
      const otherPrice = prices[other];
      const otherJourney = journeys[other];
      if (otherPrice === null || otherJourney === null) continue;
      const otherDirect = directs[other] ? 1 : 0;
      const noWorse = otherPrice <= price && otherJourney <= journey && otherDirect >= direct;
      const strictlyBetter = otherPrice < price || otherJourney < journey || otherDirect > direct;
      if (noWorse && strictlyBetter) return false;
    }
    return true;
  });
}

function enrichAiCandidates(candidates, weatherByCode) {
  const list = Array.isArray(candidates) ? candidates : [];
  const prices = list.map(numericCandidatePrice);
  const journeys = list.map(numericCandidateJourney);
  const finitePrices = prices.filter(value => value !== null);
  const minPrice = finitePrices.length ? Math.min(...finitePrices) : null;
  const pareto = paretoFlags(list);

  const durationRanks = new Array(list.length).fill(undefined);
  const journeyEntries = journeys
    .map((value, index) => ({ value, index }))
    .filter(entry => entry.value !== null)
    .sort((a, b) => a.value - b.value);
  let prevJourney = null;
  let prevRank = 0;
  journeyEntries.forEach((entry, position) => {
    const rank = prevJourney !== null && entry.value === prevJourney ? prevRank : position + 1;
    durationRanks[entry.index] = rank;
    prevJourney = entry.value;
    prevRank = rank;
  });

  return list.map((item, index) => {
    const compacted = compactAiCandidate(item, weatherByCode);
    const price = prices[index];
    return {
      ...compacted,
      priceDeltaVsCheapest: price !== null && minPrice !== null ? Math.round(price - minPrice) : undefined,
      durationRank: durationRanks[index],
      paretoOptimal: pareto[index]
    };
  });
}

function selectAiCandidates(candidates, limit = 30, focus = '') {
  if (candidates.length <= limit) return candidates;
  const focusText = String(focus || '').trim();
  const quotas = {
    pareto: 6,
    cheapestPerCity: 15,
    directPerCity: 6,
    shortest: 5,
    deal: 4,
    fewestWeekdays: 0
  };
  if (/直飞|家人|老人|孩子|轻松|少折腾/.test(focusText)) {
    quotas.directPerCity = 10;
    quotas.cheapestPerCity = Math.min(quotas.cheapestPerCity, 11);
  }
  if (/周末|请假|短行程|短途/.test(focusText)) {
    quotas.fewestWeekdays = 5;
    quotas.cheapestPerCity = Math.min(quotas.cheapestPerCity, 10);
  }

  const safePrice = item => numericCandidatePrice(item) ?? Infinity;
  const safeJourney = item => numericCandidateJourney(item) ?? Infinity;
  const entries = candidates.map((item, index) => ({ item, index }));
  const comparePrice = (a, b) => safePrice(a.item) - safePrice(b.item) || safeJourney(a.item) - safeJourney(b.item) || a.index - b.index;
  const compareJourney = (a, b) => safeJourney(a.item) - safeJourney(b.item) || safePrice(a.item) - safePrice(b.item) || a.index - b.index;

  const selected = [];
  const seenKeys = new Set();
  const takeBucket = (bucket, quota) => {
    let added = 0;
    for (const entry of bucket) {
      if (selected.length >= limit || added >= quota) break;
      const key = entry.item.id ?? entry.index;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      selected.push(entry);
      added++;
    }
  };

  const pareto = paretoFlags(candidates);
  takeBucket(entries.filter(entry => pareto[entry.index]).sort(comparePrice), quotas.pareto);

  const cheapestByCity = new Map();
  const directByCity = new Map();
  for (const entry of entries) {
    const cityKey = entry.item.code || entry.item.city || entry.index;
    const prevCheapest = cheapestByCity.get(cityKey);
    if (!prevCheapest || comparePrice(entry, prevCheapest) < 0) cheapestByCity.set(cityKey, entry);
    if (entry.item.direct) {
      const prevDirect = directByCity.get(cityKey);
      if (!prevDirect || comparePrice(entry, prevDirect) < 0) directByCity.set(cityKey, entry);
    }
  }

  takeBucket([...cheapestByCity.values()].sort(comparePrice), quotas.cheapestPerCity);
  takeBucket([...directByCity.values()].sort(comparePrice), quotas.directPerCity);
  takeBucket([...entries].sort(compareJourney), quotas.shortest);
  takeBucket(
    entries.filter(entry => ['steal', 'great'].includes(entry.item.deal?.level)).sort(comparePrice),
    quotas.deal
  );
  if (quotas.fewestWeekdays > 0) {
    takeBucket(
      [...entries].sort((a, b) =>
        (rawWeekdaysSpanned(a.item) ?? Infinity) - (rawWeekdaysSpanned(b.item) ?? Infinity) ||
        comparePrice(a, b)
      ),
      quotas.fewestWeekdays
    );
  }
  takeBucket([...entries].sort(comparePrice), limit);

  return selected.sort((a, b) => a.index - b.index).map(entry => entry.item);
}

function extractResponsesText(data) {
  if (typeof data?.output_text === 'string' && data.output_text.trim()) return data.output_text;
  const outputs = Array.isArray(data?.output) ? data.output : [];
  for (const entry of outputs) {
    const parts = Array.isArray(entry?.content) ? entry.content : [];
    for (const part of parts) {
      if (typeof part?.text === 'string' && part.text.trim()) return part.text;
    }
  }
  return '';
}

function adviceResponseFormat(ids) {
  const idEnum = [...new Set((ids || []).map(String))];
  return {
    type: 'json_schema',
    json_schema: {
      name: 'flight_advice',
      strict: true,
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['summary', 'advice'],
        properties: {
          summary: { type: 'string' },
          advice: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['label', 'id', 'reason', 'tradeoff'],
              properties: {
                label: { type: 'string', enum: ADVICE_LABELS },
                id: { type: 'string', enum: idEnum },
                reason: { type: 'string' },
                tradeoff: { type: 'string' }
              }
            }
          }
        }
      }
    }
  };
}

function formatRuleHours(hours) {
  if (!Number.isFinite(hours)) return '—';
  return String(Number(hours.toFixed(1)));
}

function easySet(candidates) {
  const list = Array.isArray(candidates) ? candidates : [];
  const directs = list.filter(item => Boolean(item?.direct));
  const pool = directs.length ? directs : list;
  const safePrice = item => numericCandidatePrice(item) ?? Infinity;
  const safeJourney = item => numericCandidateJourney(item) ?? Infinity;
  return [...pool]
    .sort((a, b) => safeJourney(a) - safeJourney(b) || safePrice(a) - safePrice(b))
    .slice(0, 5)
    .map(item => item.id);
}

function ruleContext(candidates) {
  const list = Array.isArray(candidates) ? candidates : [];
  const finitePrices = list.map(numericCandidatePrice).filter(value => value !== null);
  const finiteJourneys = list.map(numericCandidateJourney).filter(value => value !== null);
  return {
    minPrice: finitePrices.length ? Math.min(...finitePrices) : 0,
    minJourney: finiteJourneys.length ? Math.min(...finiteJourneys) : 0
  };
}

function ruleText(label, item, ctx) {
  const priceVal = numericCandidatePrice(item);
  const price = priceVal !== null ? Math.round(priceVal) : 0;
  const journeyVal = numericCandidateJourney(item);
  const hasJourney = journeyVal !== null;
  const hours = formatRuleHours(journeyVal ?? Infinity);
  if (label === '最省钱') {
    const reason = item?.feesPending
      ? `报价较低 ¥${price}（税费待确认）`
      : `全组总价最低 ¥${price}`;
    const tradeoff = item?.direct
      ? '直飞且最便宜，无明显取舍'
      : (hasJourney ? `需中转，总行程约 ${hours} 小时` : '需中转');
    return { reason: reason.slice(0, 40), tradeoff: tradeoff.slice(0, 30) };
  }
  if (label === '少折腾') {
    const reason = item?.direct
      ? (hasJourney ? `直飞，总行程约 ${hours} 小时` : '直飞航班，减少中转折腾')
      : (hasJourney ? `无直飞，总行程最短约 ${hours} 小时` : '候选行程中转较少');
    const delta = priceVal !== null ? Math.max(0, Math.round(priceVal - ctx.minPrice)) : 0;
    const tradeoff = delta > 0
      ? `比最低价贵 ¥${delta}，换来${item?.direct ? '直飞' : '更短行程'}`
      : '同时也是最低价';
    return { reason: reason.slice(0, 40), tradeoff: tradeoff.slice(0, 30) };
  }
  const reason = `价格与时长较均衡：¥${price}${hasJourney ? ` · 约 ${hours} 小时` : ''}${item?.direct ? ' · 直飞' : ''}`;
  const deltaPrice = priceVal !== null ? Math.max(0, Math.round(priceVal - ctx.minPrice)) : 0;
  const deltaHours = hasJourney && Number.isFinite(ctx.minJourney)
    ? Math.max(0, Number((journeyVal - ctx.minJourney).toFixed(1)))
    : 0;
  let tradeoff;
  if (deltaPrice <= 0 && deltaHours <= 0) {
    tradeoff = '价格与时长均为最优';
  } else if (deltaPrice > 0 && deltaHours <= 0) {
    tradeoff = `比最低价贵 ¥${deltaPrice}，换来最快行程`;
  } else if (deltaPrice <= 0 && deltaHours > 0) {
    tradeoff = `总价最低，比最快多约 ${formatRuleHours(deltaHours)} 小时`;
  } else {
    tradeoff = `比最低价贵 ¥${deltaPrice}，比最快多约 ${formatRuleHours(deltaHours)} 小时`;
  }
  return { reason: reason.slice(0, 40), tradeoff: tradeoff.slice(0, 30) };
}

function ruleBasedAdvice(candidates) {
  const list = Array.isArray(candidates) ? candidates : [];
  if (!list.length) return { summary: '', advice: [] };
  const safePrice = item => numericCandidatePrice(item) ?? Infinity;
  const safeJourney = item => numericCandidateJourney(item) ?? Infinity;

  const cheapest = [...list].sort((a, b) =>
    safePrice(a) - safePrice(b) ||
    (a.feesPending ? 1 : 0) - (b.feesPending ? 1 : 0) ||
    safeJourney(a) - safeJourney(b)
  )[0];

  const easiest = [...list].sort((a, b) =>
    (b.direct ? 1 : 0) - (a.direct ? 1 : 0) ||
    safeJourney(a) - safeJourney(b) ||
    safePrice(a) - safePrice(b)
  )[0];

  const finitePrices = list.map(numericCandidatePrice).filter(value => value !== null);
  const finiteJourneys = list.map(numericCandidateJourney).filter(value => value !== null);
  const minPrice = finitePrices.length ? Math.min(...finitePrices) : 0;
  const maxPrice = finitePrices.length ? Math.max(...finitePrices) : 0;
  const minTime = finiteJourneys.length ? Math.min(...finiteJourneys) : 0;
  const maxTime = finiteJourneys.length ? Math.max(...finiteJourneys) : 0;
  const priceDenom = (maxPrice - minPrice) || 1;
  const timeDenom = (maxTime - minTime) || 1;
  const balanceScore = item => {
    const p = numericCandidatePrice(item);
    const t = numericCandidateJourney(item);
    const priceNorm = p !== null ? (p - minPrice) / priceDenom : 1;
    const timeNorm = t !== null ? (t - minTime) / timeDenom : 1;
    return 0.5 * priceNorm + 0.3 * timeNorm + 0.2 * (item.direct ? 0 : 1);
  };
  const balanced = [...list].sort((a, b) =>
    balanceScore(a) - balanceScore(b) ||
    safePrice(a) - safePrice(b) ||
    safeJourney(a) - safeJourney(b)
  )[0];

  const ctx = { minPrice, minJourney: minTime };
  return {
    summary: '以下为按价格、总行程与直飞规则选出的三种取舍。',
    advice: [
      { label: '优先考虑', id: balanced.id, ...ruleText('优先考虑', balanced, ctx), source: 'rule' },
      { label: '最省钱', id: cheapest.id, ...ruleText('最省钱', cheapest, ctx), source: 'rule' },
      { label: '少折腾', id: easiest.id, ...ruleText('少折腾', easiest, ctx), source: 'rule' }
    ]
  };
}

function validateAdviceNumbers(text, item, candidates) {
  const sourceText = String(text || '');
  if (!sourceText.trim()) return true;
  const itemPrice = numericCandidatePrice(item);
  const numOrNull = v => (v === null || v === undefined || v === '' ? null : Number(v));
  const toFinite = list => list.map(numOrNull).filter(v => v !== null && Number.isFinite(v));
  const totalPrices = toFinite([item?.totalPrice]);
  const perPersonPrices = toFinite([item?.perPerson]);
  const componentPrices = toFinite([item?.fare, item?.fees]);
  const comparisonPrices = [];
  for (const other of candidates || []) {
    const otherPrice = numericCandidatePrice(other);
    if (otherPrice === null) continue;
    comparisonPrices.push(otherPrice);
    if (itemPrice !== null) comparisonPrices.push(Math.abs(itemPrice - otherPrice));
  }
  for (const pattern of [/[¥￥]\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)/g, /(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*元/g]) {
    let match;
    while ((match = pattern.exec(sourceText)) !== null) {
      const num = Number(match[1].replace(/,/g, ''));
      const before = sourceText.slice(0, match.index);
      const clauseStart = Math.max(
        before.lastIndexOf(','), before.lastIndexOf('，'), before.lastIndexOf('。'),
        before.lastIndexOf(';'), before.lastIndexOf('；'), before.lastIndexOf('、'),
        before.lastIndexOf('('), before.lastIndexOf('（'), before.lastIndexOf(')'), before.lastIndexOf('）'),
        before.lastIndexOf('\n')
      );
      const prefix = before.slice(clauseStart + 1);
      const comparisonPrefix = prefix.replace(/性价比/g, '');
      const isComparison = /(?:比|较|贵|省|多花|少花|多出|少出|差价|高出|低于|高于|低了|高了|便宜了|另加|加价)/.test(comparisonPrefix);
      const isExplicitTotal = /(?:总价|合计|共需|总共|总计|全员)/.test(prefix);
      const isPerPerson = /(?:人均|每人|单人|每位|每张|单张)/.test(prefix);
      const isComponent = !isExplicitTotal && /(?:票面|票价|裸票|不含税|税费|机建|基建|燃油|附加费|其他费用)/.test(prefix);
      const pool = [];
      if (isPerPerson && !isExplicitTotal && perPersonPrices.length) {
        pool.push(...perPersonPrices);
      } else {
        pool.push(...totalPrices);
        if (isPerPerson) pool.push(...perPersonPrices);
      }
      if (isComponent) pool.push(...componentPrices);
      if (isComparison) pool.push(...comparisonPrices);
      if (!pool.length) pool.push(...totalPrices, ...perPersonPrices, ...componentPrices, ...comparisonPrices);
      if (!pool.some(a => Math.abs(num - a) <= Math.max(2, 0.01 * a))) return false;
    }
  }

  const itemJourney = numericCandidateJourney(item);
  const allowedHours = [item?.journeyDuration, item?.duration, item?.transferWait]
    .map(v => (v === null || v === undefined || v === '' ? null : Number(v)))
    .filter(v => v !== null && Number.isFinite(v));
  for (const other of candidates || []) {
    const otherJourney = numericCandidateJourney(other);
    if (otherJourney === null || itemJourney === null) continue;
    allowedHours.push(Math.abs(itemJourney - otherJourney));
  }
  const hourPattern = /(\d+(?:\.\d+)?)\s*(?:个)?小时/g;
  let hourMatch;
  while ((hourMatch = hourPattern.exec(sourceText)) !== null) {
    const num = Number(hourMatch[1]);
    if (!allowedHours.some(a => Math.abs(num - a) <= 0.5)) return false;
  }
  return true;
}

function anchorAdvice(aiItems, candidates, enriched, { focus = '' } = {}) {
  const list = Array.isArray(candidates) ? candidates : [];
  const candidatesById = new Map(list.map(item => [item.id, item]));
  const enrichedById = new Map((Array.isArray(enriched) ? enriched : []).map(item => [item.id, item]));
  const ruleByLabel = new Map(ruleBasedAdvice(list).advice.map(item => [item.label, item]));
  const easyIds = new Set(easySet(list));
  const ctx = ruleContext(list);
  const focusText = String(focus || '').trim();
  const corrections = [];

  const advice = (Array.isArray(aiItems) ? aiItems : []).map(entry => {
    if (!entry || entry.source === 'rule') return entry;
    const picked = candidatesById.get(entry.id);
    const ruleItem = ruleByLabel.get(entry.label);
    if (!picked) {
      if (!ruleItem) return entry;
      corrections.push({ label: entry.label, kind: 'pick' });
      return { ...ruleItem };
    }

    let overridePick = false;
    if (entry.label === '最省钱' && ruleItem) {
      const pickedPrice = numericCandidatePrice(picked);
      const rulePrice = numericCandidatePrice(candidatesById.get(ruleItem.id));
      if (rulePrice !== null && (pickedPrice === null || pickedPrice > rulePrice + 0.5)) overridePick = true;
    } else if (entry.label === '少折腾' && ruleItem) {
      if (!easyIds.has(entry.id)) overridePick = true;
    } else if (entry.label === '优先考虑' && !focusText && ruleItem) {
      if (!enrichedById.get(entry.id)?.paretoOptimal && enrichedById.get(ruleItem.id)?.paretoOptimal) overridePick = true;
    }
    if (overridePick && ruleItem) {
      corrections.push({ label: entry.label, kind: 'pick' });
      return { ...ruleItem };
    }

    const fallbackText = ruleText(entry.label, picked, ctx);
    let reason = entry.reason;
    let tradeoff = entry.tradeoff;
    let reasonCorrected = false;
    if (!validateAdviceNumbers(reason, picked, list)) {
      reason = fallbackText.reason;
      reasonCorrected = true;
    }
    if (tradeoff && !validateAdviceNumbers(tradeoff, picked, list)) {
      tradeoff = fallbackText.tradeoff;
      reasonCorrected = true;
    }
    if (reasonCorrected) corrections.push({ label: entry.label, kind: 'reason' });
    return {
      ...entry,
      reason,
      ...(tradeoff ? { tradeoff } : {})
    };
  });

  return { advice, corrections };
}

function fillMissingAdvice(aiItems, ruleItems) {
  const aiByLabel = new Map((Array.isArray(aiItems) ? aiItems : []).map(item => [item.label, item]));
  const ruleByLabel = new Map((Array.isArray(ruleItems) ? ruleItems : []).map(item => [item.label, item]));
  return ADVICE_LABELS.map(label => aiByLabel.get(label) || ruleByLabel.get(label)).filter(Boolean);
}

async function requestApiAdvice(messages, model, responseFormat) {
  const apiKey = effective('AI_API_KEY');
  if (!apiKey) throw new Error('未配置 OpenAI 兼容接口地址或 API Key');
  if (!model) throw new Error('请选择一个 AI 模型');
  const chatUrl = openAiCompatibleUrl('chat/completions');
  let includeOpenCodeSession = isOpenCodeUrl(chatUrl);
  const postAi = (url, body) => fetch(url, {
    method: 'POST',
    headers: openAiHeaders(url, apiKey, { json: true, includeOpenCodeSession }),
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(90000)
  });
  const formatKey = `${chatUrl}|${model}`;
  let useResponseFormat = Boolean(responseFormat) && !structuredOutputUnsupported.has(formatKey);
  const buildChatBody = () => {
    const body = { model, messages };
    if (useResponseFormat) body.response_format = responseFormat;
    return body;
  };
  let response = await postAi(chatUrl, buildChatBody());
  if (response.ok) {
    const data = await response.json();
    return data?.choices?.[0]?.message?.content || extractResponsesText(data);
  }
  let detail = await extractApiErrorDetail(response);
  if (response.status === 400 && !includeOpenCodeSession && /x-opencode-session/i.test(detail)) {
    includeOpenCodeSession = true;
    response = await postAi(chatUrl, buildChatBody());
    if (response.ok) {
      const data = await response.json();
      return data?.choices?.[0]?.message?.content || extractResponsesText(data);
    }
    detail = await extractApiErrorDetail(response);
  }
  if ((response.status === 400 || response.status === 422) && useResponseFormat && /response_format|json_schema|structured output|schema/i.test(detail)) {
    structuredOutputUnsupported.add(formatKey);
    useResponseFormat = false;
    response = await postAi(chatUrl, buildChatBody());
    if (response.ok) {
      const data = await response.json();
      return data?.choices?.[0]?.message?.content || extractResponsesText(data);
    }
    detail = await extractApiErrorDetail(response);
  }
  if ((response.status === 400 || response.status === 404) && /responses|not a chat model|chat\/completions/i.test(detail)) {
    const responsesUrl = openAiCompatibleUrl('responses');
    const combinedInput = messages.map(entry => entry.content).join('\n\n');
    let respApi = await postAi(responsesUrl, { model, input: combinedInput });
    if (!respApi.ok) {
      let respDetail = await extractApiErrorDetail(respApi);
      if (respApi.status === 400 && !includeOpenCodeSession && /x-opencode-session/i.test(respDetail)) {
        includeOpenCodeSession = true;
        respApi = await postAi(responsesUrl, { model, input: combinedInput });
        if (!respApi.ok) respDetail = await extractApiErrorDetail(respApi);
      }
      if (!respApi.ok) {
        throw new Error(respDetail ? `AI 建议请求失败（HTTP ${respApi.status}：${respDetail}）` : `AI 建议请求失败（HTTP ${respApi.status}）`);
      }
    }
    return extractResponsesText(await respApi.json());
  }
  throw new Error(detail ? `AI 建议请求失败（HTTP ${response.status}：${detail}）` : `AI 建议请求失败（HTTP ${response.status}）`);
}

async function aiAdvice(payload) {
  const mode = localConfig.aiMode || 'api';
  const model = payload.model || effective('MODEL_NAME');
  const rawCandidates = Array.isArray(payload.results) ? payload.results : [];
  if (!rawCandidates.length) throw new Error('没有可供 AI 分析的航班组合');
  const focus = String(payload.focus || '').trim().slice(0, 60);
  const candidates = selectAiCandidates(rawCandidates, 30, focus);
  const weatherByCode = payload.weather && typeof payload.weather === 'object' ? payload.weather : null;
  const enriched = enrichAiCandidates(candidates, weatherByCode);
  const easyIds = easySet(candidates);
  const fareGuidance = candidates.some(item => item.feesPending)
    ? ' feesPending 为 true 时，价格是税费待确认的报价。最低价建议写作“报价较低”，理由中注明税费待确认。'
    : '';
  const focusGuidance = focus ? `用户本次偏好侧重：${focus}。` : '';
  const fieldLegend = '字段说明：totalPrice 为全部乘客总价；priceDeltaVsCheapest 为比本组最低总价贵多少元；journeyDuration 为含中转的总行程小时数，durationRank 为其排名（1 最短）；paretoOptimal 为 true 表示在总价、总行程、直飞三方面未被其他候选同时超越，“优先考虑”应尽量从中选择；outWeekday/backWeekday 为出发/返程星期；nights 为在外晚数；weekdaysSpanned 为行程覆盖的周一至周五天数（未计法定节假日和调休）；earlyOrLate 为 true 表示含 7 点前起飞或 23 点后到达的航班；weather.temp 为出行期间最低–最高气温，weather.sky 为首日天气，weather.rain 为最大降水概率（%）。理由请优先引用这些字段中的具体差值。';
  const systemPrompt = `你是机票决策助手。请分析真实航班候选，为用户给出可并列比较的建议。不要筛选、不要修改排序、不要创造或推测航班数据；航班数据（价格、时长、时刻、直飞、天气）只能引用候选中的值；城市特色（美食、气候体验、景点）可基于常识判断，但理由中须写明“常识”；不要把“已配对”当作理由。请从候选中分别选择：优先考虑（平衡总价、总行程、直飞；无用户偏好时应从 paretoOptimal 为 true 的候选中选）、最省钱（总价最低）、少折腾（优先直飞和较短总行程；须从用户消息给出的“少折腾候选 id”中选；没有直飞时说明取舍）。仅返回 JSON：{"summary":"一句不超过50字的整体建议","advice":[{"label":"优先考虑","id":"候选id","reason":"不超过40字，说明选择理由，优先引用具体差值","tradeoff":"不超过30字，说明放弃了什么、换来了什么"},{"label":"最省钱","id":"候选id","reason":"不超过40字","tradeoff":"不超过30字"},{"label":"少折腾","id":"候选id","reason":"不超过40字","tradeoff":"不超过30字"}]}。id 必须原样复制候选中的 id；候选不足三个时允许复用。${fieldLegend}示例（id 为虚构，仅示意写法）：{"label":"少折腾","id":"示例id","reason":"直飞往返，总行程 5 小时，比最省钱方案少 3 小时","tradeoff":"比最低价贵 ¥300，换来免中转"}。`;
  const userPrompt = `${focusGuidance}${fareGuidance}少折腾候选 id：${JSON.stringify(easyIds)}。候选：${JSON.stringify(enriched)}。`;
  const cli = localConfig.aiCli || 'codex';
  const responseFormat = adviceResponseFormat(candidates.map(item => item.id));
  const generate = userText => {
    const messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userText }
    ];
    return mode === 'cli'
      ? runAiCli(`${systemPrompt}\n\n${userText}`, cli, model)
      : requestApiAdvice(messages, model, responseFormat);
  };
  const attempt = content => {
    try {
      const parsed = normalizeAiAdvice(parseAiJson(content), candidates);
      return parsed.advice.length ? { result: parsed } : { failure: '返回的 id 均不在候选中' };
    } catch (error) {
      return { failure: error.message || '无法解析 JSON' };
    }
  };
  let outcome = attempt(await generate(userPrompt));
  if (outcome.failure) {
    try {
      outcome = attempt(await generate(`${userPrompt}\n上一次输出无效（${outcome.failure}）。请只返回符合要求的 JSON，id 必须从候选 id 中原样复制。`));
    } catch {
      // Treat retry failures as invalid output so rule fallback can still answer cleanly.
    }
  }
  const resolvedModel = mode === 'cli' ? (model || cliDefinitions[cli].label) : model;
  const resolvedChannel = mode === 'cli' ? cli : 'api';
  const fallbackAdvice = ruleBasedAdvice(candidates);
  if (!outcome.result) {
    return { ...fallbackAdvice, corrections: [], fallback: true, model: resolvedModel, channel: resolvedChannel };
  }
  const filled = fillMissingAdvice(outcome.result.advice, fallbackAdvice.advice);
  const anchored = anchorAdvice(filled, candidates, enriched, { focus });
  return {
    ...outcome.result,
    advice: anchored.advice,
    corrections: anchored.corrections,
    model: resolvedModel,
    channel: resolvedChannel
  };
}
function segmentDetails(flight) {
  return flight?.segments.map(segment => ({
    from: segmentAirport(segment, 'dep'), to: segmentAirport(segment, 'arr'),
    departure: segment.depDateTime, arrival: segment.arrDateTime,
    airline: segment.marketingTransportName, number: segment.marketingTransportNo
  }));
}

function makeResult(outbound, inbound, query, quote) {
  const people = Math.max(1, Number(query.passengers || 1));
  const outboundFee = quote ? { amount: quote.fee ?? 0, source: '接口', pending: quote.feesPending ?? quote.fee === null } : airportFee(outbound);
  const inboundFee = inbound && !quote ? airportFee(inbound) : { amount: 0 };
  const feeItems = [outboundFee, inboundFee].filter(item => item.amount > 0 || (item.source === '接口' && !item.pending));
  const feeSources = [...new Set(feeItems.map(item => item.source))];
  const feeDistanceKm = feeItems.every(item => Number.isFinite(item.distanceKm)) ? feeItems.reduce((total, item) => total + item.distanceKm, 0) : null;
  const fare = quote?.fare ?? (outbound.fare + (inbound?.fare || 0));
  const fees = outboundFee.amount + inboundFee.amount;
  const feesPending = Boolean(outboundFee.pending || inboundFee.pending);
  const perPerson = fare + fees;
  const flightKeys = [outbound.flightKey, inbound?.flightKey];
  if (quote?.separateTickets) flightKeys.push('separate');
  const id = createHash('sha256').update(JSON.stringify(flightKeys)).digest('base64url');
  const flightMinutes = outbound.flightMinutes + (inbound?.flightMinutes || 0);
  const journeyMinutes = outbound.elapsedMinutes + (inbound?.elapsedMinutes || 0);
  const transferWaitMinutes = outbound.layoverMinutes + (inbound?.layoverMinutes || 0);
  const backJumpUrl = quote ? quote.backJumpUrl : (inbound?.jumpUrl || '');
  return {
    id, city: outbound.city, code: outbound.code, domestic: isDomesticDestination(outbound),
    feesPending, ...(quote ? {
      providerQuote: true, separateTickets: Boolean(quote.separateTickets),
      outSegments: segmentDetails(outbound), backSegments: segmentDetails(inbound)
    } : {}),
    ...(backJumpUrl ? { backJumpUrl } : {}),
    date: outbound.date, outArrivalDate: outbound.arrivalDate, backDate: inbound?.date, backArrivalDate: inbound?.arrivalDate,
    outDepartureAirport: outbound.departureAirport, outArrivalAirport: outbound.arrivalAirport,
    backDepartureAirport: inbound?.departureAirport, backArrivalAirport: inbound?.arrivalAirport,
    outboundAirline: outbound.airline, inboundAirline: inbound?.airline || '',
    airline: inbound ? `${outbound.airline} / ${inbound.airline}` : outbound.airline,
    out: outbound.time, outArr: outbound.arrivalTime || '—', back: inbound?.time || '—', backArr: inbound?.arrivalTime || '—',
    outboundDirect: outbound.direct, inboundDirect: inbound?.direct ?? true,
    duration: Number((flightMinutes / 60).toFixed(1)), journeyDuration: Number((journeyMinutes / 60).toFixed(1)),
    transferWait: Number((transferWaitMinutes / 60).toFixed(1)), direct: outbound.direct && (!inbound || inbound.direct),
    fare, fees,
    feeSource: feeSources.join(' + '), feeDistanceKm,
    perPerson: quote ? Math.round(perPerson * 100) / 100 : Math.round(perPerson),
    totalPrice: quote ? Math.round(perPerson * people * 100) / 100 : Math.round(perPerson * people),
    jumpUrl: quote?.jumpUrl || outbound.jumpUrl
  };
}

function parseMaskedHotelPrice(raw) {
  const text = String(raw || '').replace(/,/g, '').trim();
  const exact = text.match(/(\d+(?:\.\d+)?)$/);
  if (exact && !/[xX*]/.test(text)) {
    const val = Math.round(Number(exact[1]));
    return val > 0 ? { min: val, max: val, mid: val } : null;
  }
  const masked = text.match(/(\d+)([xX*]+)/);
  if (!masked) return null;
  const prefix = masked[1];
  const maskLen = masked[2].length;
  const min = Number(prefix + '0'.repeat(maskLen));
  const max = Number(prefix + '9'.repeat(maskLen));
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= 0) return null;
  return { min, max, mid: Math.round((min + max) / 2) };
}

function safeFliggyUrl(value) {
  try {
    const url = new URL(value);
    const host = url.hostname;
    if (url.protocol !== 'https:' || !['feizhu.com', 'fliggy.com', 'alitrip.com'].some(domain => host === domain || host.endsWith('.' + domain))) return '';
    return url.href;
  } catch { return ''; }
}

async function hotelEstimate(payload) {
  const city = String(payload?.city || '').trim();
  const checkIn = String(payload?.checkIn || '').trim();
  const checkOut = String(payload?.checkOut || '').trim();
  if (!city) { const err = new Error('缺少目的地城市'); err.statusCode = 400; throw err; }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(checkIn) || !/^\d{4}-\d{2}-\d{2}$/.test(checkOut) || checkOut <= checkIn) {
    const err = new Error('入住和退房日期无效'); err.statusCode = 400; throw err;
  }
  const nights = diffDaysIso(checkIn, checkOut);
  if (nights <= 0 || nights > 30) {
    const err = new Error('住宿天数需在 1 到 30 晚之间'); err.statusCode = 400; throw err;
  }
  const cacheKey = `${city}|${checkIn}|${checkOut}`;
  const cached = hotelCache.get(cacheKey);
  if (cached?.expiresAt > Date.now()) return cached.data;
  const model = effective('MODEL_NAME');
  let res = await runFlyai(
    ['--dest-name', city, '--check-in-date', checkIn, '--check-out-date', checkOut, '--hotel-types', 'hotel', '--hotel-stars', '3,4', '--sort', 'rate_desc'],
    model,
    { subcommand: 'search-hotel', strict: false }
  );
  let items = Array.isArray(res?.data?.itemList) ? res.data.itemList : [];
  if (!items.length) {
    res = await runFlyai(
      ['--dest-name', city, '--check-in-date', checkIn, '--check-out-date', checkOut, '--sort', 'price_asc'],
      model,
      { subcommand: 'search-hotel', strict: false }
    );
    items = Array.isArray(res?.data?.itemList) ? res.data.itemList : [];
  }
  const parsed = items.map(item => ({ item, price: parseMaskedHotelPrice(item?.price) })).filter(entry => entry.price);
  if (!parsed.length) {
    return {
      city, checkIn, checkOut, nights, nightlyEstimate: null, nightlyRange: null,
      totalHotelEstimate: null, sampleCount: 0, samples: [],
      note: '暂未查询到同期住宿参考价'
    };
  }
  const nightlyEstimate = medianNumber(parsed.map(entry => entry.price.mid));
  const minNightly = Math.min(...parsed.map(entry => entry.price.min));
  const maxNightly = Math.max(...parsed.map(entry => entry.price.max));
  const samples = parsed.slice(0, 3).map(({ item }) => ({
    name: String(item.name || '').trim(),
    price: String(item.price || '').trim(),
    star: String(item.star || '').trim(),
    interestsPoi: String(item.interestsPoi || '').trim(),
    detailUrl: safeFliggyUrl(item.detailUrl)
  }));
  const result = {
    city, checkIn, checkOut, nights,
    nightlyEstimate,
    nightlyRange: [minNightly, maxNightly],
    totalHotelEstimate: nightlyEstimate * nights,
    sampleCount: parsed.length,
    samples,
    note: `参考同期 ${parsed.length} 家舒适/高档酒店报价估算`
  };
  hotelCache.set(cacheKey, { data: result, expiresAt: Date.now() + 30 * 60 * 1000 });
  if (hotelCache.size > 60) hotelCache.delete(hotelCache.keys().next().value);
  return result;
}

function requestAllowed(request) {
  if (request.headers['sec-fetch-site'] === 'cross-site') return false;
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return true;
  const contentType = String(request.headers['content-type'] || '').toLowerCase();
  if (!contentType.startsWith('application/json')) return false;
  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    const url = new URL(origin);
    const requestHost = String(request.headers.host || '');
    return url.host === requestHost && ['http:', 'https:'].includes(url.protocol);
  } catch { return false; }
}

function createServer(listenHost, options = {}) {
  const userStatePath = options.userStatePath ? path.resolve(options.userStatePath) : defaultUserStatePath;
  const userStateMaxBytes = Number.isFinite(options.userStateMaxBytes) && options.userStateMaxBytes > 0 ? options.userStateMaxBytes : USER_STATE_MAX_BYTES;
  return http.createServer(async (request, response) => {
  if (['127.0.0.1', 'localhost', '::1'].includes(listenHost)) {
    const port = request.socket.localPort;
    if (![listenHost, 'localhost', '127.0.0.1', '[::1]'].some(host => request.headers.host === `${host}:${port}`)) {
      return send(response, 403, { error: '请通过本机服务地址访问' });
    }
  }
  if (!requestAllowed(request)) return send(response, 403, { error: '仅接受来自当前页面的 JSON 请求' });
  if (request.url === '/api/fee-policy') return send(response, 200, feePolicy);
  if (request.url === '/api/china-map' && request.method === 'GET') {
    try { return send(response, 200, await getChinaMap()); }
    catch (error) { return send(response, 502, { error: error.message }); }
  }
  if (request.url === '/api/world-map' && request.method === 'GET') {
    try {
      const map = await fs.promises.readFile(path.join(__dirname, 'assets', 'world-land.geojson'));
      response.writeHead(200, { ...securityHeaders, 'Content-Type': 'application/geo+json', 'Cache-Control': 'public, max-age=86400' });
      return response.end(map);
    } catch {
      return send(response, 500, { error: '世界地图底图读取失败' });
    }
  }
  if (request.url === '/assets/international-destinations.js' && request.method === 'GET') {
    try {
      const catalog = await fs.promises.readFile(path.join(__dirname, 'assets', 'international-destinations.js'));
      response.writeHead(200, { ...securityHeaders, 'Content-Type': 'application/javascript; charset=utf-8' });
      return response.end(catalog);
    } catch {
      return send(response, 500, { error: '目的地目录读取失败' });
    }
  }
  if (request.url === '/api/airport-coordinates' && request.method === 'GET') {
    try {
      const coordinates = await fs.promises.readFile(path.join(__dirname, 'assets', 'airport-coordinates.json'));
      response.writeHead(200, { ...securityHeaders, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=86400' });
      return response.end(coordinates);
    } catch {
      return send(response, 500, { error: '机场坐标读取失败' });
    }
  }
  if (request.url?.split('?')[0] === '/vendor/echarts.min.js' && request.method === 'GET') {
    try {
      const source = await getEchartsSource();
      response.writeHead(200, { ...securityHeaders, 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=86400' });
      return response.end(source);
    } catch (error) {
      return send(response, 502, { error: error.message });
    }
  }
  if (request.url === '/assets/departure-map.webp' && request.method === 'GET') {
    const illustration = path.join(__dirname, 'assets', 'departure-map.webp');
    if (!fs.existsSync(illustration)) return send(response, 404, { error: 'Not found' });
    response.writeHead(200, { ...securityHeaders, 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=86400' });
    return fs.createReadStream(illustration).pipe(response);
  }
  if (request.url === '/assets/brand-logo' && request.method === 'GET') {
    try {
      const logo = await getBrandLogo();
      response.writeHead(200, { ...securityHeaders, 'Content-Type': logo.contentType, 'Cache-Control': 'public, max-age=86400' });
      return response.end(logo.data);
    } catch (error) { return send(response, 502, { error: error.message }); }
  }
  if (request.url === '/api/settings' && request.method === 'GET') {
    try { return send(response, 200, await publicSettings()); }
    catch (error) { return send(response, 500, { error: error.message }); }
  }
  if (request.url === '/api/settings' && request.method === 'POST') {
    let body = ''; request.on('data', chunk => body += chunk); request.on('end', async () => {
      try { saveSettings(JSON.parse(body)); return send(response, 200, await publicSettings()); }
      catch (error) { return send(response, 400, { error: error.message }); }
    }); return;
  }
  if (request.url === '/api/user-state' && request.method === 'GET') {
    try { return send(response, 200, readUserState(userStatePath)); }
    catch (error) { return send(response, 500, { error: error.message }); }
  }
  if (request.url === '/api/user-state' && request.method === 'POST') {
    const chunks = [];
    let totalBytes = 0;
    let tooLarge = false;
    request.on('data', chunk => {
      if (tooLarge) return;
      totalBytes += chunk.length;
      if (totalBytes > userStateMaxBytes) {
        tooLarge = true;
        send(response, 413, { error: '用户记录数据过大' });
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (tooLarge || response.writableEnded) return;
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return send(response, 400, { error: '无效的用户状态格式' });
        }
        return send(response, 200, writeUserState(userStatePath, parsed));
      } catch (error) {
        return send(response, 400, { error: error.message });
      }
    });
    return;
  }
  if (request.url === '/api/flyai/install' && request.method === 'POST') {
    try {
      await installFlyaiCli();
      return send(response, 200, { installed: true, message: '飞猪查询组件已安装，可以开始搜索航班。' });
    } catch (error) { return send(response, 502, { installed: false, error: error.message }); }
  }
  if (request.url === '/api/models' && request.method === 'GET') {
    try { return send(response, 200, { models: await listModels(), configured: effective('MODEL_NAME') }); }
    catch (error) { return send(response, 502, { error: redactError(error), models: [] }); }
  }
  if (request.url === '/api/models' && request.method === 'POST') {
    let body = ''; request.on('data', chunk => body += chunk); request.on('end', async () => {
      try {
        const payload = JSON.parse(body);
        let apiKey = String(payload.apiKey || '').trim();
        if (!apiKey && payload.useSavedKey) {
          if (!sameAiEndpoint(payload.baseUrl, effective('AI_BASE_URL'))) {
            return send(response, 400, { error: '接口地址已变更，请填写该地址的 API Key', models: [] });
          }
          apiKey = effective('AI_API_KEY');
        }
        const models = await listModels({ baseUrl: payload.baseUrl, apiKey });
        return send(response, 200, { models, configured: effective('MODEL_NAME') });
      } catch (error) { return send(response, 502, { error: redactError(error), models: [] }); }
    }); return;
  }
  if (request.url === '/api/weather' && request.method === 'POST') {
    let body = ''; request.on('data', chunk => body += chunk); request.on('end', async () => { try { send(response, 200, await weatherForecast(JSON.parse(body))); } catch (error) { send(response, 502, { error: error.message, weather: {} }); } }); return;
  }
  if (request.url === '/api/geocode' && request.method === 'POST') {
    let body = ''; request.on('data', chunk => body += chunk); request.on('end', async () => {
      try {
        const city = String(JSON.parse(body).city || '').trim();
        const location = await resolveWeatherLocation({ city });
        if (!location) return send(response, 404, { error: '暂时无法定位该出发地' });
        return send(response, 200, { city, longitude: location.longitude, latitude: location.latitude });
      } catch (error) { return send(response, 502, { error: error.message }); }
    }); return;
  }
  if (request.url === '/api/ai-advice' && request.method === 'POST') {
    let body = ''; request.on('data', chunk => body += chunk); request.on('end', async () => { try { send(response, 200, await aiAdvice(JSON.parse(body))); } catch (error) { send(response, 502, { error: redactError(error) }); } }); return;
  }
  if (request.url === '/api/hotel-estimate' && request.method === 'POST') {
    let body = ''; request.on('data', chunk => body += chunk); request.on('end', async () => {
      try { send(response, 200, await hotelEstimate(JSON.parse(body))); }
      catch (error) { send(response, error.statusCode || 502, { error: redactError(error) }); }
    }); return;
  }
  if (request.url === '/api/search' && request.method === 'POST') {
    let body = '';
    request.on('data', chunk => body += chunk);
    request.on('end', async () => {
      try {
        const query = JSON.parse(body);
        const stream = request.headers.accept === 'application/x-ndjson' && (
          query.dateMode === 'weekend' || query.dateMode === 'flexible' ||
          (query.scope === 'international' && (!query.destination || query.destination === 'all'))
        );
        if (!stream) return send(response, 200, await search(query));
        response.writeHead(200, {
          ...securityHeaders, 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store'
        });
        response.flushHeaders();
        const write = event => {
          if (!response.destroyed) response.write(JSON.stringify(event) + '\n');
        };
        try {
          const result = await search(query, coverage => write({ type: 'progress', coverage }));
          write({ type: 'result', ...result });
        } catch (error) {
          write({ type: 'error', error: redactError(error), coverage: error.coverage });
        }
        return response.end();
      } catch (error) {
        return send(response, error.statusCode || 502, { error: redactError(error), coverage: error.coverage });
      }
    });
    return;
  }
  if ((request.url === '/' || request.url === '/index.html') && request.method === 'GET') {
    response.writeHead(200, { ...securityHeaders, 'Content-Type': 'text/html; charset=utf-8' });
    return fs.createReadStream(path.join(__dirname, 'index.html')).pipe(response);
  }
  send(response, 404, { error: 'Not found' });
}); }
function redactError(error) {
  let message = String(error.message || '请求未完成');
  for (const key of [effective('AI_API_KEY'), effective('FLYAI_API_KEY')]) {
    if (key) message = message.replaceAll(key, '[已隐藏]');
  }
  return message;
}

function send(response, status, data) { response.writeHead(status, { ...securityHeaders, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); response.end(JSON.stringify(data)); }

function startServer(options = {}) {
  const host = options.host || defaultHost;
  const port = Number.isFinite(options.port) ? options.port : defaultPort;
  flyaiRunner = typeof options.flyaiRunner === 'function' ? options.flyaiRunner : null;
  const server = createServer(host, { userStatePath: options.userStatePath, userStateMaxBytes: options.userStateMaxBytes });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      const address = server.address();
      const url = `http://${host}:${address.port}`;
      console.log(`飞哪里 FlyWhere running at ${url}`);
      resolve({ server, url });
    });
  });
}

if (require.main === module) {
  startServer().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { startServer, estimatedSegmentFeeForDistance, parseMaskedHotelPrice, annotateDeals, upcomingWeekends, isOpenCodeUrl, enrichAiCandidates, ruleBasedAdvice, normalizeAiAdvice, selectAiCandidates, anchorAdvice, isChronologicallyValidRoundTrip, sliceDateRange, isDomesticDestination, resolveWeatherForTrip };
