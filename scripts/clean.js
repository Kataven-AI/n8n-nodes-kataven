'use strict';
// Removes build output so stale files never ship or get tested.
//   node scripts/clean.js              # dist/ and .test-dist/
//   node scripts/clean.js .test-dist   # just the named directories
const fs = require('fs');
const path = require('path');

const dirs = process.argv.length > 2 ? process.argv.slice(2) : ['dist', '.test-dist'];
for (const dir of dirs) {
	if (!['dist', '.test-dist'].includes(dir)) throw new Error(`refusing to delete ${dir}`);
	fs.rmSync(path.join(__dirname, '..', dir), { recursive: true, force: true });
}
