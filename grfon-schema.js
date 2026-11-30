// grfon-schema.js — the clause lists the editor squiggles an unknown clause with, asked of the
// reader that owns them: src/services/describe.ms prints document.describe()'s rows, one level
// each, and this turns them into the level-to-clauses map grfon.js checks a document against. No
// clause and no level is named in this file.
//
//   const keys = read(dir, command);   // {level: [clause]}, or undefined
//
// The reader answers where it is: the probe stands beside it, at <dir>/src/services/describe.ms, so
// a folder without one - an editor open on another project - is answered undefined and grfon.js
// keeps to its references. A folder is asked once, and again when either file changes.

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

// Long enough for an interpreter to start; short enough that a hung one does not hold the editor.
const TIMEOUT = 5000;

// One row of the reader's table: `| `level` | what it is | `a`, `b` * |`. The level is the only
// thing in backticks in its own cell, which is how the header and its rule are passed over.
function parseRows(text) {
	const keys = {};
	for (const line of String(text).split(/\r?\n/)) {
		const cells = line.split("|");
		if (cells.length < 5) continue;
		const level = /^\s*`([^`]+)`\s*$/.exec(cells[1]);
		if (!level) continue;
		keys[level[1]] = cells[3]
			.split(",")
			.map((clause) => clause.replace(/[`*]/g, "").trim())
			.filter(Boolean);
	}
	return Object.keys(keys).length ? keys : undefined;
}

// What a folder's schema depends on: the probe and the reader it describes.
function stampOf(files) {
	const stamps = [];
	for (const file of files) {
		try {
			stamps.push(fs.statSync(file).mtimeMs);
		} catch {
			return undefined;
		}
	}
	return stamps.join(":");
}

const held = new Map();

function read(dir, command) {
	if (!dir || !command) return undefined;
	const probe = path.join(dir, "src", "services", "describe.ms");
	const reader = path.join(dir, "src", "services", "document.ms");
	const stamp = stampOf([probe, reader]);
	if (stamp === undefined) return undefined;

	const cached = held.get(dir);
	if (cached && cached.stamp === stamp && cached.command === command) return cached.schema;

	let schema;
	try {
		schema = parseRows(
			execFileSync(command, [probe], {
				cwd: dir,
				encoding: "utf8",
				timeout: TIMEOUT,
				stdio: ["ignore", "pipe", "ignore"],
			})
		);
	} catch {
		schema = undefined;
	}
	held.set(dir, { stamp, command, schema });
	return schema;
}

module.exports = { parseRows, read };
