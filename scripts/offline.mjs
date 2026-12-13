import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

// Package only the two assets referenced by the Vite entry. Never embed local settings.
const page = await readFile('dist/index.html', 'utf8');
const js = page.match(/<script[^>]+src="\/assets\/([\w.-]+\.js)"[^>]*><\/script>/);
const css = page.match(/<link[^>]+href="\/assets\/([\w.-]+\.css)"[^>]*>/);
if (!js || !css) throw Error('Expected a Vite JS and CSS entry');
const asset = name => readFile(resolve('dist/assets', name), 'utf8');
const code = await asset(js[1]);
const style = await asset(css[1]);
const standalone = page
  .replace(css[0], () => '<style>' + style + '</style>')
  .replace(js[0], () => '<script type="module">' + code.replace(/<\/script/gi, '<\\/script') + '</script>');
await writeFile('dist/NetLab-AI-v4.html', standalone);
