import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { URL } from 'node:url';

const guide = JSON.parse(readFileSync(new URL('./guide.json', import.meta.url), 'utf8'));
const output = new URL('./dist/', import.meta.url);
mkdirSync(output, { recursive: true });
writeFileSync(new URL('guide.json', output), JSON.stringify(guide) + '\n');
