'use strict';
// Copies the icons and node codex (*.node.json) files next to the compiled
// JavaScript, mirroring what `n8n-node build` does for the starter template.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');

function copyMatching(srcDir, test) {
	for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
		const src = path.join(srcDir, entry.name);
		if (entry.isDirectory()) {
			copyMatching(src, test);
		} else if (test(entry.name)) {
			const dest = path.join(dist, path.relative(root, src));
			fs.mkdirSync(path.dirname(dest), { recursive: true });
			fs.copyFileSync(src, dest);
		}
	}
}

copyMatching(path.join(root, 'icons'), (name) => name.endsWith('.svg'));
copyMatching(path.join(root, 'nodes'), (name) => name.endsWith('.svg') || name.endsWith('.node.json'));
