// Where a MiniScript interpreter is, without any of VS Code: the project's `.env`, the same file
// `run.bat` reads, and the folders on PATH. extension.js takes these two looks after its own
// setting, and the tests that run the real interpreter take them too.

const fs = require("fs");
const path = require("path");

// Reads KEY=value from the project's .env, so the interpreter path only has to be configured in
// one place.
function readEnvValue(dir, key) {
	let text;
	try {
		text = fs.readFileSync(path.join(dir, ".env"), "utf8");
	} catch {
		return undefined;
	}
	for (const rawLine of text.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		const equals = line.indexOf("=");
		if (equals < 0) continue;
		if (line.slice(0, equals).trim() !== key) continue;
		let value = line.slice(equals + 1).trim();
		if (
			value.length >= 2 &&
			((value.startsWith('"') && value.endsWith('"')) ||
				(value.startsWith("'") && value.endsWith("'")))
		) {
			value = value.slice(1, -1);
		}
		return value || undefined;
	}
	return undefined;
}

// The first file of that name on PATH, spelled the way the platform spells an executable.
function findOnPath(name) {
	const dirs = String(process.env.PATH || "")
		.split(path.delimiter)
		.filter(Boolean);
	const candidates =
		process.platform === "win32"
			? [`${name}.exe`, `${name}.cmd`, `${name}.bat`, name]
			: [name];
	for (const dir of dirs) {
		for (const candidate of candidates) {
			const full = path.join(dir, candidate);
			try {
				if (fs.statSync(full).isFile()) return full;
			} catch {
				// Not in this directory; keep looking.
			}
		}
	}
	return undefined;
}

module.exports = { readEnvValue, findOnPath };
