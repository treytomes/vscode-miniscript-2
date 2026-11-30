// notebook-markdown.js — a MiniScript notebook as one Markdown document, outputs and all.
//
// A `.msnb` file keeps only its cells' sources, so the outputs come from one of two places:
// the notebook open in the editor (notebook.js's export command hands over what each cell
// shows) or a fresh run of every code cell in one session (`runCells`, which
// export-notebook.js uses from the command line). Both arrive here as the same records:
//
//   cell:   { kind: "markdown" | "code", source, outputs: [output] }
//   output: { type: "stdout", text } | { type: "error", text } | { type: "draw", mime, text }
//
// Nothing here uses vscode, so the whole conversion is checked in
// test/notebook-markdown.test.js, and the run against the real interpreter.

const path = require("path");
const { NotebookSession } = require("./notebook-session");
const { readEnvValue } = require("./interpreter");

// VS Code's own mime types for what a cell prints and the error it ends with.
const STDOUT_MIMES = new Set([
	"application/vnd.code.notebook.stdout",
	"application/vnd.code.notebook.stderr",
	"text/plain",
]);
const ERROR_MIME = "application/vnd.code.notebook.error";
// What `notebook.draw(...)` hands over: a Mermaid diagram arrives as Markdown already.
const DRAW_MIMES = new Set(["text/markdown", "image/svg+xml"]);

// The cells of a `.msnb` file's text: the same reading notebook.js's deserializer makes, so
// an exported notebook is the notebook the editor opens. A cell's source may be one string
// or, as Jupyter writes it, a list of lines.
function readCells(text) {
	const trimmed = String(text).replace(/^﻿/, "").trim();
	if (!trimmed) return [];
	let raw;
	try {
		raw = JSON.parse(trimmed);
	} catch (error) {
		throw new Error(`Not a MiniScript notebook: ${error.message}`);
	}
	if (!raw || !Array.isArray(raw.cells)) {
		throw new Error("Not a MiniScript notebook: it has no cells.");
	}
	return raw.cells.map((cell) => {
		const source = Array.isArray(cell && cell.source)
			? cell.source.join("")
			: String((cell && cell.source) || "");
		const markdown = Boolean(cell && (cell.kind === "markdown" || cell.cell_type === "markdown"));
		return { kind: markdown ? "markdown" : "code", source };
	});
}

// One editor output's items as output records. An item is { mime, data } with data the
// bytes VS Code holds; an error item's bytes are the JSON of { name, message, stack }.
function outputsOf(items) {
	const found = [];
	for (const item of items) {
		const text = Buffer.from(item.data).toString("utf8");
		if (item.mime === ERROR_MIME) {
			let message = text;
			try {
				const error = JSON.parse(text);
				message = error.message || error.name || text;
			} catch {
				// Not the shape VS Code writes; the text is the best there is.
			}
			found.push({ type: "error", text: message });
		} else if (DRAW_MIMES.has(item.mime)) {
			found.push({ type: "draw", mime: item.mime, text });
		} else if (STDOUT_MIMES.has(item.mime)) {
			found.push({ type: "stdout", text });
		}
	}
	return found;
}

// A fence longer than any run of backticks in the text, so a cell whose source holds
// "```" - the notebook's own Mermaid helper does - cannot close its block early.
function fence(text, language = "") {
	const longest = Math.max(0, ...(text.match(/`+/g) || []).map((run) => run.length));
	const ticks = "`".repeat(Math.max(3, longest + 1));
	return `${ticks}${language}\n${text}\n${ticks}`;
}

function clean(text) {
	return String(text).replace(/\r\n/g, "\n");
}

// The notebook as Markdown. `name` is the document's base name, which the pictures a cell
// drew are named after: an SVG is a file of its own beside the document, linked from it,
// since a Markdown renderer such as GitHub's strips an <svg> written inline. Returns the
// text and the files to write beside it, each { name, text }.
function toMarkdown(cells, { name = "notebook" } = {}) {
	const blocks = [];
	const files = [];
	for (const cell of cells) {
		const source = clean(cell.source).replace(/\s+$/, "");
		if (cell.kind === "markdown") {
			if (source) blocks.push(source);
			continue;
		}
		const outputs = cell.outputs || [];
		if (!source && !outputs.length) continue;
		if (source) blocks.push(fence(source, "miniscript"));

		// Consecutive prints are one block, the way the editor shows them.
		let printed = "";
		const flush = () => {
			const text = printed.replace(/\n+$/, "");
			if (text) blocks.push(fence(text, "text"));
			printed = "";
		};
		for (const output of outputs) {
			if (output.type === "stdout") {
				printed += clean(output.text);
				continue;
			}
			flush();
			if (output.type === "error") {
				blocks.push(`**Error:**\n\n${fence(clean(output.text).trim(), "text")}`);
			} else if (output.mime === "image/svg+xml") {
				const file = `${name}-${files.length + 1}.svg`;
				files.push({ name: file, text: clean(output.text) });
				blocks.push(`![Figure ${files.length}](${encodeURI(file)})`);
			} else {
				blocks.push(clean(output.text).trim());
			}
		}
		flush();
	}
	return { markdown: `${blocks.join("\n\n")}\n`, files };
}

// The environment a notebook's session runs in: a cell imports the way the project's own
// programs do. The REPL has no script of its own, so the notebook's folder comes first,
// then the project's `src` and the project itself; MS_IMPORT_PATH in .env overrides all.
function notebookEnvironment(dir, notebookDir, baseEnv = process.env) {
	const configured = readEnvValue(dir, "MS_IMPORT_PATH");
	const importPath =
		configured || [...new Set([notebookDir, path.join(dir, "src"), dir])].join(path.delimiter);
	return { ...baseEnv, MS_IMPORT_PATH: importPath, NO_COLOR: "1" };
}

// Runs every code cell in order in one fresh session and returns the cells with their
// outputs. A cell that fails is recorded with its error and the run goes on, so the
// document shows every cell; `onCell(index, cell)` reports progress as each one ends, and
// `onInput(prompt)` answers a cell's `input` (without it, a cell that asks is stopped).
async function runCells(cells, { command, cwd, notebookPath, env, onCell, onInput } = {}) {
	const session = new NotebookSession({
		command,
		cwd,
		env: env || notebookEnvironment(cwd, path.dirname(notebookPath)),
		shellArgs: notebookPath ? [notebookPath] : undefined,
	});
	const done = [];
	try {
		for (let i = 0; i < cells.length; i += 1) {
			const cell = cells[i];
			if (cell.kind !== "code" || !cell.source.trim()) {
				done.push({ ...cell, outputs: [] });
				continue;
			}
			let printed = "";
			const result = await session.run(
				cell.source,
				(text) => {
					printed += text;
				},
				onInput
			);
			const outputs = [];
			if (printed) outputs.push({ type: "stdout", text: printed });
			for (const draw of result.draws || []) outputs.push({ type: "draw", ...draw });
			if (!result.success) outputs.push({ type: "error", text: result.error });
			const ran = { ...cell, outputs, success: result.success };
			done.push(ran);
			if (onCell) onCell(i, ran);
		}
	} finally {
		session.dispose();
	}
	return done;
}

module.exports = { readCells, outputsOf, toMarkdown, notebookEnvironment, runCells, fence };
