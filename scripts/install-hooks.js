#!/usr/bin/env node
// PC Deck: adds (or removes) the Claude Code hooks that show "Claude finished / is waiting" on the device.
// Run ONLY after the user has agreed. It:
//   - backs up ~/.claude/settings.json first (settings.json.bak-pcdeck-<timestamp>), only when something changes;
//   - keeps every existing setting and hook; it only adds one PC Deck entry per event
//     (Stop, Notification, UserPromptSubmit), or updates the path of an existing PC Deck entry;
//   - --uninstall removes only commands that run deck-notify.js.
// The hooks apply to Claude Code sessions started AFTER this runs.
//
//   node install-hooks.js --app <AppDir> [--settings <file>] [--dry-run]
//   node install-hooks.js --uninstall [--settings <file>] [--dry-run]
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const args = process.argv.slice(2);
const arg = n => { const i = args.indexOf('--' + n); return i >= 0 ? args[i + 1] : undefined; };
const flag = n => args.includes('--' + n);
const settingsFile = path.resolve(arg('settings') || path.join(os.homedir(), '.claude', 'settings.json'));
const uninstall = flag('uninstall');
const dry = flag('dry-run');
const EVENTS = ['Stop', 'Notification', 'UserPromptSubmit'];
const MARK = 'deck-notify.js';

function fail(msg) { console.error('install-hooks: ' + msg); process.exit(1); }

let script = null;
if (!uninstall) {
  const app = arg('app');
  if (!app) fail('--app <folder where PC Deck is installed> is required');
  script = path.resolve(app, 'hooks', MARK);
  if (!fs.existsSync(script)) fail('not found: ' + script);
}
// Forward slashes: valid on Windows and no JSON/shell escaping surprises.
const command = script ? `node "${script.replace(/\\/g, '/')}"` : null;

let raw = null, settings = {};
if (fs.existsSync(settingsFile)) {
  raw = fs.readFileSync(settingsFile, 'utf8');
  try { settings = raw.trim() ? JSON.parse(raw.replace(/^﻿/, '')) : {}; }
  catch (e) { fail(`${settingsFile} is not valid JSON (${e.message}); nothing was changed`); }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) fail(`${settingsFile} is not a JSON object; nothing was changed`);
}

const isOurs = h => h && typeof h.command === 'string' && h.command.includes(MARK);
const report = [];
settings.hooks = settings.hooks && typeof settings.hooks === 'object' ? settings.hooks : {};

for (const ev of EVENTS) {
  const groups = Array.isArray(settings.hooks[ev]) ? settings.hooks[ev] : [];
  if (uninstall) {
    let removed = 0;
    const kept = [];
    for (const g of groups) {
      const hooks = Array.isArray(g && g.hooks) ? g.hooks : [];
      const rest = hooks.filter(h => !isOurs(h));
      removed += hooks.length - rest.length;
      if (rest.length || !hooks.length) kept.push(rest.length === hooks.length ? g : { ...g, hooks: rest });
    }
    if (removed) { report.push(`${ev}: removed PC Deck hook`); if (kept.length) settings.hooks[ev] = kept; else delete settings.hooks[ev]; }
    continue;
  }
  let found = false;
  for (const g of groups) {
    for (const h of Array.isArray(g && g.hooks) ? g.hooks : []) {
      if (!isOurs(h)) continue;
      found = true;
      if (h.command !== command) { report.push(`${ev}: updated PC Deck hook path`); h.command = command; }
    }
  }
  if (!found) {
    groups.push({ hooks: [{ type: 'command', command, timeout: 5 }] });
    report.push(`${ev}: added PC Deck hook`);
  }
  settings.hooks[ev] = groups;
}
if (uninstall && !Object.keys(settings.hooks).length) delete settings.hooks;

if (!report.length) { console.log('Nothing to change: ' + (uninstall ? 'no PC Deck hooks found.' : 'PC Deck hooks are already installed.')); process.exit(0); }
const json = JSON.stringify(settings, null, 2) + '\n';
if (dry) { console.log(report.join('\n') + '\n--- dry run, nothing written. New ' + settingsFile + ':\n' + json); process.exit(0); }

let backup = null;
if (raw != null) {
  const ts = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  backup = `${settingsFile}.bak-pcdeck-${ts}`;
  for (let n = 2; fs.existsSync(backup); n++) backup = `${settingsFile}.bak-pcdeck-${ts}-${n}`; // never overwrite a backup
  fs.writeFileSync(backup, raw, { flag: 'wx' });
}
fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
const tmp = settingsFile + '.tmp-pcdeck';
fs.writeFileSync(tmp, json);
fs.renameSync(tmp, settingsFile);
console.log(report.join('\n'));
console.log(backup ? 'Backup: ' + backup : 'Created ' + settingsFile);
console.log('Applies to Claude Code sessions started from now on.');
