#!/usr/bin/env node
// export-notebook.js — runs a MiniScript notebook from top to bottom, in one fresh session,
// and writes it as Markdown with every cell's output. VS Code is not needed, so an export
// can be made from a terminal or a build; the editor's own Export command writes the same
// document from the outputs the open notebook shows instead.
//
//   node export-notebook.js <notebook.msnb> [out.md] [--interpreter <path>] [--project <dir>]
//
// The project is the folder the session runs in, as the editor's workspace folder is: by
// default the nearest folder above the notebook that holds a .env, else the notebook's own.
// The interpreter is found the way the extension finds it, after --interpreter: the
// MINISCRIPT_EXE_PATH variable, the project's .env, then `miniscript` on PATH.
//
// A cell's `input` is answered by the --answer lines in order, then by the terminal when
// the export runs in one; a cell asking for more than that is stopped.
//
// Every cell runs, a failing one included, and the document shows its error; the exit
// code is 1 when any cell failed, so a build notices.

const fs = require("fs");
const path = require("path");
const { readEnvValue, findOnPath } = require("./interpreter");
const { readCells, toMarkdown, runCells } = require("./notebook-markdown");

const USAGE =
	"Usage: node export-notebook.js <notebook.msnb> [out.md] [--interpreter <path>] [--project <dir>] [--answer <line>]...";

function parseArgs(argv) {
	const options = { positional: [], answers: [] };
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "-h" || arg === "--help") options.help = true;
		else if (arg === "--interpreter" || arg === "--project" || arg === "--answer") {
			const value = argv[i + 1];
			if (value === undefined) throw new Error(`${arg} needs a value.`);
			if (arg === "--answer") options.answers.push(value);
			else options[arg.slice(2)] = value;
			i += 1;
		} else if (arg.startsWith("--")) throw new Error(`Unknown option ${arg}.`);
		else options.positional.push(arg);
	}
	return options;
}

// A cell's `input`: the --answer lines in order, then - when the export is run from a
// terminal - the terminal itself. With neither, the cell is stopped and says why.
function answerer(answers, { interactive = process.stdin.isTTY } = {}) {
	const queue = [...answers];
	return async (prompt) => {
		if (queue.length) return queue.shift();
		if (!interactive) return undefined;
		const readline = require("readline");
		const terminal = readline.createInterface({ input: process.stdin, output: process.stderr });
		try {
			return await new Promise((resolve) => {
				terminal.on("close", () => resolve(undefined));
				terminal.question(prompt, resolve);
			});
		} finally {
			terminal.close();
		}
	};
}

// The nearest folder at or above `start` that holds a .env, else `start` itself.
function projectFor(start) {
	for (let dir = start; ; ) {
		if (fs.existsSync(path.join(dir, ".env"))) return dir;
		const parent = path.dirname(dir);
		if (parent === dir) return start;
		dir = parent;
	}
}

function interpreterFor(dir, given, env = process.env) {
	const named = [
		[given, "--interpreter"],
		[env.MINISCRIPT_EXE_PATH, "MINISCRIPT_EXE_PATH"],
		[readEnvValue(dir, "MINISCRIPT_EXE_PATH"), `MINISCRIPT_EXE_PATH in ${path.join(dir, ".env")}`],
	];
	for (const [value, source] of named) {
		if (!value) continue;
		const resolved = path.resolve(dir, value);
		if (fs.existsSync(resolved)) return resolved;
		throw new Error(`${source} names ${value}, which does not exist.`);
	}
	const onPath = findOnPath("miniscript");
	if (onPath) return onPath;
	throw new Error(
		"No MiniScript interpreter found: pass --interpreter, set MINISCRIPT_EXE_PATH, or add it to the project's .env."
	);
}

// Exports one notebook. Returns what was written and whether every cell succeeded.
async function exportNotebook({ notebook, out, interpreter, project, onInput, log = () => {} }) {
	const notebookPath = path.resolve(notebook);
	const target = path.resolve(out || notebookPath.replace(/\.msnb$/i, "") + ".md");
	const dir = path.resolve(project || projectFor(path.dirname(notebookPath)));
	const command = interpreterFor(dir, interpreter);

	const cells = readCells(fs.readFileSync(notebookPath, "utf8"));
	let failed = 0;
	const ran = await runCells(cells, {
		command,
		cwd: dir,
		notebookPath,
		onInput,
		onCell(index, cell) {
			if (!cell.success) failed += 1;
			log(`cell ${index + 1}: ${cell.success ? "ok" : "failed"}`);
		},
	});

	const name = path.basename(target).replace(/\.md$/i, "");
	const { markdown, files } = toMarkdown(ran, { name });
	fs.mkdirSync(path.dirname(target), { recursive: true });
	fs.writeFileSync(target, markdown, "utf8");
	const written = [target];
	for (const file of files) {
		const full = path.join(path.dirname(target), file.name);
		fs.writeFileSync(full, file.text, "utf8");
		written.push(full);
	}
	return { written, failed };
}

async function main(argv) {
	let options;
	try {
		options = parseArgs(argv);
	} catch (error) {
		console.error(`${error.message}\n${USAGE}`);
		return 2;
	}
	if (options.help) {
		console.log(USAGE);
		return 0;
	}
	if (options.positional.length < 1 || options.positional.length > 2) {
		console.error(USAGE);
		return 2;
	}
	try {
		const { written, failed } = await exportNotebook({
			notebook: options.positional[0],
			out: options.positional[1],
			interpreter: options.interpreter,
			project: options.project,
			onInput: answerer(options.answers),
			log: (line) => console.error(line),
		});
		for (const file of written) console.log(`wrote ${file}`);
		if (failed) console.error(`${failed} cell${failed === 1 ? "" : "s"} failed; the document shows the error.`);
		return failed ? 1 : 0;
	} catch (error) {
		console.error(error.message);
		return 2;
	}
}

if (require.main === module) {
	main(process.argv.slice(2)).then((code) => {
		process.exitCode = code;
	});
}

module.exports = { exportNotebook, projectFor, interpreterFor, parseArgs, answerer };
