/* Copyright(c) 2025 Philip Mulcahy. */

const { execFileSync } = require('node:child_process');
const path = require('node:path');

const root = path.join(__dirname, '..');
const java = process.env.JAVA_HOME
  ? path.join(process.env.JAVA_HOME, 'bin', 'java')
  : 'java';

execFileSync(java, [
  '-jar', path.join(root, 'dev-lib', 'antlr-4.13.2-complete.jar'),
  '-Dlanguage=TypeScript',
  '-o', path.join(root, 'src', 'generated'),
  '-visitor', '-no-listener',
  path.join(root, 'src', 'grammar', 'transaction.g4'),
], { stdio: 'inherit' });
