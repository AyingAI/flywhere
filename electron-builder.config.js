const path = require('path');
const { execFileSync } = require('node:child_process');

const shouldSign = Boolean(process.env.APPLE_TEAM_ID);
const shouldNotarize = shouldSign && Boolean(process.env.APPLE_ID && process.env.APPLE_APP_PASSWORD);
const flyaiDirectory = path.join(__dirname, 'node_modules', '@fly-ai', 'flyai-cli');
const commanderDirectory = path.dirname(require.resolve('commander', { paths: [flyaiDirectory] }));

module.exports = {
  appId: 'com.ayingai.flywhere',
  productName: '飞哪里 FlyWhere',
  asar: true,
  directories: { output: 'out' },
  files: [
    'desktop/main.js',
    'server.js',
    'index.html',
    'assets/app-icon.*',
    'assets/airport-coordinates.json',
    'assets/departure-map.webp',
    'assets/international-destinations.js',
    'assets/world-land.geojson',
    'package.json',
    'LICENSE',
    '!node_modules/**/*'
  ],
  extraResources: [
    {
      from: path.join(flyaiDirectory, 'dist', 'flyai-bundle.cjs'),
      to: 'flyai-bundle.cjs'
    },
    {
      from: path.join(commanderDirectory, 'LICENSE'),
      to: 'licenses/commander.txt'
    },
    {
      from: path.join(__dirname, 'node_modules', 'electron', 'LICENSE'),
      to: 'licenses/electron.txt'
    },
    {
      from: path.join(__dirname, 'desktop', 'flyai-runner.js'),
      to: 'flyai-runner.cjs'
    }
  ],
  mac: {
    category: 'public.app-category.travel',
    icon: 'assets/app-icon.icns',
    target: 'dmg',
    hardenedRuntime: shouldSign,
    gatekeeperAssess: false,
    identity: shouldSign ? 'Developer ID Application' : '-',
    // Sign the final app (including both architectures) before building the DMG.
    sign: shouldSign ? undefined : async ({ app }) => {
      execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
      execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app], { stdio: 'inherit' });
    },
    timestamp: shouldSign ? undefined : 'none',
    notarize: shouldNotarize ? {
      appleId: process.env.APPLE_ID,
      appleIdPassword: process.env.APPLE_APP_PASSWORD,
      teamId: process.env.APPLE_TEAM_ID
    } : false
  },
  dmg: {
    title: '飞哪里 FlyWhere ${version}',
    icon: 'assets/app-icon.icns',
    backgroundColor: '#fffdf8',
    contents: [
      { x: 180, y: 190, type: 'file' },
      { x: 480, y: 190, type: 'link', path: '/Applications' }
    ]
  },
  win: {
    icon: 'assets/app-icon.png',
    target: 'nsis'
  },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: 'always',
    createStartMenuShortcut: true,
    shortcutName: 'FlyWhere'
  },
  artifactName: 'FlyWhere-${version}-${arch}.${ext}'
};
