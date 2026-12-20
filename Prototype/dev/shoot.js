// Screenshots of every page: `node dev/shoot.js [outDir] [filter]` (default outDir: exports/)
const { execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const CHROME = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome'].find((p) => p && fs.existsSync(p));
const OUT = path.resolve(process.argv[2] || path.join(__dirname, '..', 'exports'));
const filter = process.argv[3];
const APP = 'file:///' + path.resolve(__dirname, '..', 'app', 'index.html').replace(/\\/g, '/');

// [file, query, hash]
const SHOTS = [
  ['01-chat', '', '#/chat/main'],
  ['01b-chat-trace', 'ctx=ask-decide', '#/chat/main'],
  ['01c-chat-strip', 'panel=0', '#/chat/main'],
  ['02-new-session', '', '#/sessions/new'],
  ['02b-bot-main', '', '#/bot/main'],
  ['02g-channel-research', '', '#/chat/notes'],
  ['02h-bot-research', '', '#/bot/notes'],
  ['02i-new-project', 'open=newProject', '#/chat/main'],
  ['05-review-block', '', '#/review/129'],
  ['05b-review-ok', '', '#/review/128'],
  ['05c-review-merged', '', '#/review/126'],
  ['02c-bot-channel', '', '#/bot/mobile'],
  ['02d-new-channel', 'open=newChannel', '#/chat/main'],
  ['02e-chat-add-menu', 'open=chatAdd', '#/chat/main'],
  ['02f-channel', '', '#/chat/admin'],
  ['03-palette', 'open=palette', '#/chat/main'],
  ['04-thread', '', '#/task/T-142'],
  ['04b-thread-locate', 'jump=ask-decide', '#/task/T-142'],
  ['04c-thread-direct', '', '#/task/T-141'],
  ['04d-thread-ci', '', '#/task/T-139'],
  ['04e-ci-log', 'open=ciRun&id=128&n=1', '#/task/T-139'],
  ['05-tasks-list', '', '#/tasks'],
  ['06-tasks-board', 'board=1', '#/tasks'],
  ['07-tasks-inbox', '', '#/tasks/inbox'],
  ['08-tasks-issue', '', '#/tasks/i/DYN-129'],
  ['09-tasks-new', 'open=newIssue', '#/tasks'],
  ['10-sessions', '', '#/sessions/S-198'],
  ['10b-sessions-handoff', 'jump=brief', '#/sessions/S-204'],
  ['10c-sessions-locate', 'jump=ask-decide', '#/sessions/S-204'],
  ['10d-sessions-io', 'view=io', '#/sessions/S-198'],
  ['10e-sessions-full', 'view=full', '#/sessions/S-204'],
  ['10f-sessions-viewmenu', 'open=menu:sessView:S-198', '#/sessions/S-198'],
  ['11-sessions-jump', 'scrub=1', '#/sessions/S-198'],
  ['12-sessions-menu', 'open=menu:sessCtx:S-204', '#/sessions/S-198'],
  ['13-proto-canvas', '', '#/proto'],
  ['14-proto-focus', '', '#/proto/p/login'],
  ['15-proto-issue', '', '#/proto/p/orders'],
  ['16-proto-dev', 'protoDev=1', '#/proto/p/login'],
  ['17-proto-web', '', '#/proto/p/orders-admin'],
  ['18-ds-library', '', '#/proto/ds'],
  ['19-ds-detail', '', '#/proto/ds/ds-shop'],
  ['20-handoff', 'open=handoff', '#/task/T-140'],
  ['21-devices', '', '#/devices/mac-mini'],
  ['22-integrations', '', '#/integrations/all'],
  ['22b-integrations-ci', '', '#/integrations/ci'],
  ['23-usage-log', '', '#/usage/log'],
  ['24-usage-quota', '', '#/usage/quota'],
  ['25-usage-dev', 'dev=1', '#/usage/dev'],
  ['26-settings-projects', '', '#/settings/projects'],
  ['27-settings-route', '', '#/settings/route'],
  ['28-settings-approval', '', '#/settings/approval'],
  ['28b-settings-release', '', '#/settings/release'],
  ['28c-settings-list', '', '#/settings/route'],
  ['29-dark-chat', 'theme=dark', '#/chat/main'],
  ['30-dark-tasks', 'theme=dark', '#/tasks'],
  ['31-dark-proto', 'theme=dark', '#/proto'],
];
fs.mkdirSync(OUT, { recursive: true });
for (const [name, q, hash] of SHOTS) {
  if (filter && !name.includes(filter)) continue;
  const file = path.join(OUT, name + '.png');
  execFileSync(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--window-size=1440,900', '--virtual-time-budget=2500', `--screenshot=${file}`,
    `${APP}?static=1${q ? '&' + q : ''}${hash}`], { stdio: 'ignore', timeout: 60000 });
  console.log('  ', name);
}
